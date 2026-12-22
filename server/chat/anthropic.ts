import { events, failed, parseArgs, post, ROUNDS, SCHEMAS } from './api.ts';
import { FULL_PROMPT, retell } from './prompt.ts';
import { ChatProblem, type ChatEvent, type Context, type Engine, type EngineInfo, type Memory, type Request } from './types.ts';

/** Anthropic's Messages API with the user's key from the server environment. */
export class Anthropic implements Engine {
  readonly id = 'anthropic' as const;
  constructor(private readonly o: { key?: string; baseUrl: string; models: string[] }) {}

  async info(): Promise<EngineInfo> {
    return { id: this.id, models: this.o.models, ready: !!this.o.key, ...(this.o.key ? {} : { problem: 'no-key' as const }) };
  }

  async *run(r: Request, memory: Memory, c: Context): AsyncGenerator<ChatEvent> {
    if (!this.o.key) return yield { type: 'error', code: 'no-key', message: '' };
    const messages = ((memory.data as any[]) ?? []).slice();
    messages.push({ role: 'user', content: [...r.pictures.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mime, data: p.data } })), { type: 'text', text: messages.length ? r.text : retell(r.history, r.text) }] });
    // Stopped before the first round was complete: remember at least what was asked.
    const before = memory.data, asked = messages.slice();
    c.signal.addEventListener('abort', () => { if (memory.data === before) memory.data = asked; }, { once: true });
    let spoke = false;
    for (let round = 0; round < ROUNDS; round++) {
      forgetPictures(messages);
      const res = await post(`${this.o.baseUrl}/v1/messages`, { 'x-api-key': this.o.key, 'anthropic-version': '2023-06-01' }, {
        model: r.model, max_tokens: 32_000, stream: true, messages,
        system: [{ type: 'text', text: FULL_PROMPT, cache_control: { type: 'ephemeral' } }],
        tools: SCHEMAS.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })),
      }, c.signal, this.o.key);
      const blocks: any[] = [];
      let stop = '';
      for await (const e of events(res)) {
        if (e.type === 'error') throw new ChatProblem(e.error?.type === 'overloaded_error' ? 'limit' : 'engine', String(e.error?.message ?? ''));
        if (e.type === 'content_block_start') {
          blocks[e.index] = { ...e.content_block, ...(e.content_block.type === 'tool_use' ? { input: '' } : {}) };
          if (e.content_block.type === 'text' && spoke) yield { type: 'text', text: '\n\n' };
          if (e.content_block.type === 'tool_use') yield { type: 'tool', id: e.content_block.id, name: e.content_block.name, state: 'start' };
        } else if (e.type === 'content_block_delta') {
          const b = blocks[e.index], d = e.delta;
          if (!b) continue;
          if (d.type === 'text_delta') (b.text += d.text), (spoke = true), yield { type: 'text', text: d.text };
          else if (d.type === 'input_json_delta') b.input += d.partial_json;
          // Thinking has to go back to the API exactly as it came, or the next request is refused.
          else if (d.type === 'thinking_delta') b.thinking = (b.thinking ?? '') + d.thinking;
          else if (d.type === 'signature_delta') b.signature = d.signature;
        } else if (e.type === 'message_delta' && e.delta?.stop_reason) stop = e.delta.stop_reason;
      }
      const calls = blocks.filter((b) => b?.type === 'tool_use');
      const raw = new Map(calls.map((b) => [b.id, b.input]));
      for (const b of calls) try { b.input = JSON.parse(b.input || '{}'); } catch { b.input = {}; }
      messages.push({ role: 'assistant', content: blocks.filter((b) => b && (b.type !== 'text' || b.text)) });
      if (stop === 'refusal') {
        yield { type: 'end', reason: 'done' };
        return;
      }
      if (!calls.length) {
        memory.data = messages;
        return yield { type: 'end', reason: stop === 'max_tokens' ? 'limit' : 'done' };
      }
      const results = [];
      for (const b of calls) {
        const a = stop === 'max_tokens' ? { ok: false as const, message: 'The call was cut off. Send a shorter one, for example with edit_model.' } : parseArgs(b.name, raw.get(b.id));
        const out = a.ok ? await c.tool(b.name, a.args) : failed(a.message);
        c.signal.throwIfAborted();
        yield { type: 'tool', id: b.id, name: b.name, state: out.isError ? 'failed' : 'done' };
        results.push({ type: 'tool_result', tool_use_id: b.id, ...(out.isError ? { is_error: true } : {}), content: out.content.map((x) => (x.type === 'text' ? x : { type: 'image', source: { type: 'base64', media_type: x.mimeType, data: x.data } })) });
      }
      messages.push({ role: 'user', content: results });
      memory.data = messages;
    }
    yield { type: 'end', reason: 'limit' };
  }
}

/** Pictures are large. Only the latest few stay in the conversation. */
export function forgetPictures(messages: any[], keep = 4): void {
  let left = keep;
  const walk = (list: any[]) => {
    for (let i = list.length - 1; i >= 0; i--) {
      const x = list[i];
      if (Array.isArray(x?.content)) walk(x.content);
      else if ((x?.type === 'image' || x?.type === 'image_url') && left-- <= 0) list[i] = { type: 'text', text: '[an earlier picture]' };
    }
  };
  walk(messages);
}
