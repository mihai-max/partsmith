import { effect, signal } from '@preact/signals';
import { bridge, workspaceSecret } from './bridge';
import { chatHooks, chatOpen, flush, project, settingsPage, tab, update } from './store';
import type { ChatMessage } from './project';
import { uid } from './project';
import { toBase64 } from './tools';

export type EngineId = 'claude-code' | 'codex' | 'anthropic' | 'openai';
export interface EngineInfo { id: EngineId; models: string[]; ready: boolean; problem?: string; detail?: string; version?: string; managed?: boolean; account?: string }
export interface Picture { name: string; mime: string; bytes: Uint8Array }

export const engines = signal<EngineInfo[] | null>(null);
export const choice = signal<{ engine: EngineId; model: string } | null>(null);
/** The project whose chat is running, or null. */
export const talking = signal<string | null>(null);

/** The message being written. The start screen writes into it too, and it stays while an AI is being set up. */
export const draft = signal<{ text: string; pictures: Picture[] }>({ text: '', pictures: [] });
/** The server did not answer when it was asked which AIs there are. */
export const unreachable = signal(false);
/** Counts up whenever the chat field should get the focus. */
export const chatFocus = signal(0);

/** Leads to the chat from anywhere, also on a phone, where the chat is one of the tools. */
export function showChat(): void {
  settingsPage.value = '';
  chatOpen.value = true;
  if (matchMedia('(max-width: 760px)').matches) tab.value = 'chat';
  chatFocus.value++;
}

let abort: AbortController | undefined;
const remember = 'chat-engine';

export async function loadEngines(fresh = false): Promise<void> {
  try {
    const r = await fetch('/chat/engines', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await workspaceSecret()}` }, body: JSON.stringify({ fresh }) });
    engines.value = r.ok ? (await r.json()).engines : [];
    unreachable.value = false;
  } catch {
    unreachable.value = true;
    return;
  }
  const ready = engines.value!.filter((x) => x.ready);
  let saved: { engine?: string; model?: string } = {};
  try { saved = JSON.parse(localStorage.getItem(remember) ?? '{}'); } catch { /* storage is off */ }
  const e = ready.find((x) => x.id === (choice.value?.engine ?? saved.engine)) ?? ready[0];
  const model = choice.value?.model ?? saved.model ?? '';
  choice.value = e ? { engine: e.id, model: e.models.includes(model) ? model : (e.models[0] ?? '') } : null;
}
export function choose(engine: EngineId, model?: string): void {
  const e = engines.value?.find((x) => x.id === engine);
  choice.value = { engine, model: model ?? e?.models[0] ?? '' };
  try { localStorage.setItem(remember, JSON.stringify(choice.value)); } catch { /* storage is off */ }
}

/** The reply being written. It joins the project when it is complete, so that a word does not redraw the whole app. */
export const live = signal<ChatMessage | null>(null);
const put = (change: (m: ChatMessage) => ChatMessage) => {
  if (live.value) live.value = change(live.value);
};

const NAMES: Record<EngineId, string> = { 'claude-code': 'Claude Code', codex: 'Codex', anthropic: 'Anthropic', openai: '' };
/** What the closed picker shows: the engine first, then the model unless it is the engine's own default. */
export const chooseText = (engine: EngineId, model: string): string => [NAMES[engine], model === 'default' ? '' : model].filter(Boolean).join(': ') || model;

export async function sendMessage(text: string, pictures: Picture[] = []): Promise<void> {
  const p = project.value, c = choice.value;
  if (!p || !c || talking.value) return;
  const history = p.chat.filter((m) => m.text && !m.imported).slice(-20).map((m) => ({ role: m.role, text: m.text.slice(0, 6000) }));
  const mine: ChatMessage = { id: uid(), role: 'user', at: Date.now(), text, pictures: pictures.map((x) => x.name), tools: [] };
  const reply: ChatMessage = { id: uid(), role: 'ai', at: Date.now(), text: '', pictures: [], tools: [], engine: c.engine };
  update({
    chat: [...p.chat, mine, reply],
    references: [...p.references, ...pictures.map((x) => ({ ...x, id: uid(), note: '' }))],
  });
  live.value = reply;
  talking.value = p.chatId;
  abort = new AbortController();
  let ended = false;
  try {
    const r = await fetch('/chat/send', {
      method: 'POST', signal: abort.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await workspaceSecret()}` },
      body: JSON.stringify({ chat: p.chatId, engine: c.engine, model: c.model, text, history, pictures: pictures.map((x) => ({ mime: x.mime, data: toBase64(x.bytes) })) }),
    });
    if (!r.ok || !r.body) {
      const j = await r.json().catch(() => ({}));
      throw Object.assign(new Error(String(j.error ?? r.status)), { code: r.status === 409 ? 'busy' : 'engine' });
    }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const e = JSON.parse(line);
        if (e.type === 'text') put((m) => ({ ...m, text: m.text + e.text }));
        else if (e.type === 'tool') put((m) => ({ ...m, tools: m.tools.some((x) => x.id === e.id) ? m.tools.map((x) => (x.id === e.id ? { ...x, state: e.state } : x)) : [...m.tools, { id: String(e.id), name: String(e.name), state: e.state }] }));
        else if (e.type === 'error') (ended = true), put((m) => ({ ...m, problem: { code: String(e.code), message: String(e.message) } }));
        else if (e.type === 'end') (ended = true), e.reason === 'limit' && put((m) => ({ ...m, problem: { code: 'long', message: '' } }));
      }
    }
    if (!ended) put((m) => ({ ...m, problem: { code: 'cut', message: '' } }));
  } catch (e) {
    const stopped = abort.signal.aborted;
    put((m) => ({ ...m, problem: stopped ? { code: 'stopped', message: '' } : { code: String((e as any).code ?? 'network'), message: (e as any).code === 'busy' ? '' : (e as Error).message } }));
  } finally {
    put((m) => ({ ...m, tools: m.tools.map((x) => (x.state === 'start' ? { ...x, state: 'failed' as const } : x)) }));
    const last = live.value!;
    live.value = null;
    talking.value = null;
    if (project.value?.chatId === p.chatId) update({ chat: project.value.chat.map((m) => (m.id === last.id ? last : m)) });
    void flush();
    if (last.problem?.code === 'signin' || last.problem?.code === 'not-installed') void loadEngines();
  }
}

export const stopChat = (): void => abort?.abort();

/** When the AI starts a new project in the middle of a chat, the running exchange moves along with it. */
chatHooks.carry = () => {
  const p = project.value;
  if (!p || talking.value !== p.chatId) return null;
  const chat = p.chat.slice(-2);
  update({ chat: p.chat.slice(0, -2), chatId: uid() });
  return { chatId: talking.value, chat };
};
/** When the person opens another project, a running chat must not go on changing that one. */
chatHooks.leave = stopChat;
/** Tool calls go to the tab that connected last. Once that is another one, this chat would change the project open there. */
effect(() => { if (bridge.value.state === 'replaced') stopChat(); });
effect(() => { if (unreachable.value && (bridge.value.state === 'waiting' || bridge.value.state === 'linked')) void loadEngines(); });
