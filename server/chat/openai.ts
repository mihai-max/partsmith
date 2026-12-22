import { forgetPictures } from './anthropic.ts';
import { events, failed, parseArgs, post, ROUNDS, SCHEMAS, textOf } from './api.ts';
import { FULL_PROMPT, retell } from './prompt.ts';
import { type ChatEvent, type Context, type Engine, type EngineInfo, type Memory, type Request } from './types.ts';

/** Any endpoint that speaks OpenAI's Chat Completions: OpenAI, Ollama, vLLM, LM Studio, proxies. */
export class OpenAiCompatible implements Engine {
  readonly id = 'openai' as const;
  private found?: { at: number; models: string[] };
  constructor(private readonly o: { key?: string; baseUrl?: string; models: string[]; vision: boolean }) {}

  private get headers(): Record<string, string> { return this.o.key ? { Authorization: `Bearer ${this.o.key}` } : {}; }

  async info(): Promise<EngineInfo> {
    const { baseUrl } = this.o;
    if (!baseUrl) return { id: this.id, models: [], ready: false, problem: 'no-key' };
    if (this.o.models.length) return { id: this.id, models: this.o.models, ready: true };
    // No list configured: ask the endpoint. Local servers answer with what is installed.
    if (!this.found || Date.now() - this.found.at > 60_000) {
      try {
        const r = await fetch(`${baseUrl}/models`, { headers: this.headers, signal: AbortSignal.timeout(5000), redirect: 'error' });
        const j: any = r.ok ? await r.json() : { data: [] };
        this.found = { at: Date.now(), models: (Array.isArray(j.data) ? j.data : []).map((m: any) => String(m?.id ?? '')).filter(Boolean).slice(0, 200) };
      } catch {
        return { id: this.id, models: [], ready: false, problem: 'network', detail: new URL(baseUrl).host };
      }
    }
    return { id: this.id, models: this.found.models, ready: this.found.models.length > 0, ...(this.found.models.length ? {} : { problem: 'network' as const, detail: new URL(baseUrl).host }) };
  }

  async *run(r: Request, memory: Memory, c: Context): AsyncGenerator<ChatEvent> {
    if (!this.o.baseUrl) return yield { type: 'error', code: 'no-key', message: '' };
    const messages = ((memory.data as any[]) ?? []).slice();
    const picture = (mime: string, data: string) => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } });
    const text = messages.length ? r.text : retell(r.history, r.text);
    messages.push({ role: 'user', content: this.o.vision && r.pictures.length ? [{ type: 'text', text }, ...r.pictures.map((p) => picture(p.mime, p.data))] : text });
    // Stopped before the first round was complete: remember at least what was asked.
    const before = memory.data, asked = messages.slice();
    c.signal.addEventListener('abort', () => { if (memory.data === before) memory.data = asked; }, { once: true });
    let spoke = false;
    for (let round = 0; round < ROUNDS; round++) {
      forgetPictures(messages);
      const res = await post(`${this.o.baseUrl}/chat/completions`, this.headers, {
        model: r.model, stream: true, messages: [{ role: 'system', content: FULL_PROMPT }, ...messages],
        tools: SCHEMAS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
      }, c.signal, this.o.key);
      let said = '', stop = '';
      const calls: { id: string; name: string; args: string }[] = [];
      for await (const e of events(res)) {
        const ch = e.choices?.[0];
        if (!ch) continue;
        if (typeof ch.delta?.content === 'string' && ch.delta.content) {
          if (!said && spoke) yield { type: 'text', text: '\n\n' };
          said += ch.delta.content;
          spoke = true;
          yield { type: 'text', text: ch.delta.content };
        }
        for (const t of ch.delta?.tool_calls ?? []) {
          const i = Number.isInteger(t.index) ? t.index : calls.length;
          if (i > 50) continue;
          if (!calls[i]) {
            calls[i] = { id: t.id || `call_${round}_${i}`, name: t.function?.name ?? '', args: '' };
            yield { type: 'tool', id: calls[i].id, name: calls[i].name, state: 'start' };
          }
          calls[i].args += typeof t.function?.arguments === 'string' ? t.function.arguments : t.function?.arguments ? JSON.stringify(t.function.arguments) : '';
        }
        if (ch.finish_reason) stop = ch.finish_reason;
      }
      const list = calls.filter(Boolean);
      messages.push({ role: 'assistant', content: said || null, ...(list.length ? { tool_calls: list.map((x) => ({ id: x.id, type: 'function', function: { name: x.name, arguments: x.args || '{}' } })) } : {}) });
      if (!list.length) {
        memory.data = messages;
        return yield { type: 'end', reason: stop === 'length' ? 'limit' : 'done' };
      }
      const pictures: any[] = [];
      for (const x of list) {
        const a = parseArgs(x.name, x.args);
        const out = a.ok ? await c.tool(x.name, a.args) : failed(a.message);
        c.signal.throwIfAborted();
        yield { type: 'tool', id: x.id, name: x.name, state: out.isError ? 'failed' : 'done' };
        const images = out.content.flatMap((p) => (p.type === 'image' ? [picture(p.mimeType, p.data)] : []));
        messages.push({ role: 'tool', tool_call_id: x.id, content: textOf(out) || (images.length ? 'See the picture below.' : 'Done.') });
        pictures.push(...images);
      }
      // Tool messages hold text only in this API, so pictures follow in a message of their own.
      if (pictures.length && this.o.vision) messages.push({ role: 'user', content: [{ type: 'text', text: 'Pictures from the tools above:' }, ...pictures] });
      memory.data = messages;
    }
    yield { type: 'end', reason: 'limit' };
  }
}
