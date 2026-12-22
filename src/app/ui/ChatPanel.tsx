import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { bridge } from '../bridge';
import { chooseText, choice, choose, engines, live, loadEngines, sendMessage, stopChat, talking, type EngineId, type EngineInfo } from '../chat';
import { t, type Key } from '../i18n';
import type { ChatMessage } from '../project';
import { openComments, project, say } from '../store';
import { Button, Copy } from './bits';
import { shrinkPicture } from './LogPanel';

/** Bold, code, lists and paragraphs. Everything becomes text nodes; links stay plain text on purpose. */
function Prose({ text }: { text: string }) {
  const inline = (s: string): ComponentChildren[] => s.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((x, i) => (i % 2 ? (x[0] === '`' ? <code key={i}>{x.slice(1, -1)}</code> : <strong key={i}>{x.slice(2, -2)}</strong>) : x));
  const out: ComponentChildren[] = [];
  text.split(/(```[\s\S]*?(?:```|$))/g).forEach((block, b) => {
    if (b % 2) return void out.push(<pre key={b}>{block.replace(/^```\w*\n?/, '').replace(/\n?```$/, '')}</pre>);
    block.split(/\n{2,}/).forEach((para, i) => {
      const lines = para.split('\n').filter((l) => l.trim());
      if (!lines.length) return;
      if (lines.every((l) => /^\s*([-*•]|\d+[.)])\s+/.test(l))) out.push(<ul key={`${b}-${i}`}>{lines.map((l, k) => <li key={k}>{inline(l.replace(/^\s*([-*•]|\d+[.)])\s+/, ''))}</li>)}</ul>);
      else out.push(<p key={`${b}-${i}`}>{lines.flatMap((l, k) => [...(k ? [<br key={`br${k}`} />] : []), ...inline(l.replace(/^#{1,4}\s+/, ''))])}</p>);
    });
  });
  return <>{out}</>;
}

const PROBLEMS = ['not-installed', 'signin', 'no-key', 'key', 'limit', 'network', 'engine', 'unsafe', 'busy', 'long', 'cut', 'stopped'];

function Message({ m, running }: { m: ChatMessage; running: boolean }) {
  const steps = m.tools.filter((x) => x.name);
  const now = running ? m.tools.findLast((x) => x.state === 'start') : undefined;
  return (
    <li class={`msg ${m.role}`}>
      <span class="sr">{m.role === 'user' ? t('log.you') : t('log.ai')}</span>
      {m.role === 'user' ? <p>{m.text}</p> : <Prose text={m.text} />}
      {!!m.pictures.length && <p class="hint">{t('chat.withPictures', { names: m.pictures.join(', ') })}</p>}
      {!!steps.length && !running && (
        <details class="steps"><summary>{t('chat.steps', { n: steps.length })}</summary>
          <ul>{steps.map((x) => <li key={x.id} class={x.state}>{toolName(x.name)}{x.state === 'failed' ? ` (${t('chat.failed')})` : ''}</li>)}</ul>
        </details>
      )}
      {running && <p class="working"><span class="spin" />{now ? toolName(now.name) : t('chat.thinking')}</p>}
      {m.problem && (
        <p class={m.problem.code === 'stopped' ? 'hint' : 'alert'}>
          {t(`chat.problem.${PROBLEMS.includes(m.problem.code) ? m.problem.code : 'engine'}` as Key, { engine: m.engine ? t(`chat.engine.${m.engine}` as Key) : '' })}
          {m.problem.message && <small>{m.problem.message}</small>}
        </p>
      )}
    </li>
  );
}
const TOOLS = ['get_project', 'write_model', 'edit_model', 'set_parameters', 'view_model', 'check_printability', 'simulate_motion', 'stress_test', 'get_comments', 'resolve_comment', 'get_references', 'list_versions', 'restore_version', 'modelling_guide'];
const toolName = (name: string) => (TOOLS.includes(name) ? t(`chat.tool.${name}` as Key) : name.replace(/_/g, ' '));

function Setup({ list }: { list: EngineInfo[] }) {
  const has = (id: EngineId) => list.find((e) => e.id === id);
  const cli = (id: 'claude-code' | 'codex', install: string, login: string) => {
    const e = has(id);
    if (!e) return null;
    return (
      <li key={id}><strong>{t(`chat.engine.${id}`)}</strong>
        {e.ready ? <p class="hint">{t('chat.ready')}</p> : <>
          <p>{t(e.problem === 'unsafe' ? 'chat.setup.update' : e.problem === 'signin' ? 'chat.setup.signin' : 'chat.setup.install')}</p>
          <Copy label={t(`chat.engine.${id}`)} text={e.problem === 'signin' ? login : install} />
        </>}
      </li>
    );
  };
  return (
    <ul class="setup">
      {cli('claude-code', 'npm install -g @anthropic-ai/claude-code', 'claude')}
      {cli('codex', 'npm install -g @openai/codex', 'codex login')}
      {!has('claude-code') && !has('codex') && <li><p class="hint">{t('chat.setup.remote')}</p></li>}
      {(['anthropic', 'openai'] as const).map((id) => {
        const e = has(id);
        return e && <li key={id}><strong>{t(`chat.engine.${id}`)}</strong>{e.ready ? <p class="hint">{t('chat.ready')}</p> : <p>{e.problem === 'network' ? t('chat.setup.unreachable', { host: e.detail ?? '' }) : t(`chat.setup.${id}`)}</p>}</li>;
      })}
      <li><Button onClick={() => loadEngines(true)}>{t('chat.setup.again')}</Button></li>
    </ul>
  );
}

export function ChatPanel() {
  const p = project.value, list = engines.value, c = choice.value;
  const [draft, setDraft] = useState('');
  const [pictures, setPictures] = useState<{ name: string; mime: string; bytes: Uint8Array }[]>([]);
  const [setup, setSetup] = useState(false);
  const end = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null);
  const busy = talking.value !== null, writing = live.value;
  useEffect(() => { if (!list) void loadEngines(); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [setup, p?.chat.length, writing?.text, writing?.tools.length, writing?.problem]);
  if (!p) return null;
  const ready = list?.filter((e) => e.ready) ?? [];
  const off = !c || !ready.length || bridge.value.state === 'replaced';
  const go = (text: string) => {
    if (!text.trim() || off || busy) return;
    setDraft('');
    setPictures([]);
    void sendMessage(text.trim(), pictures);
  };
  const add = async (files: Iterable<File>) => {
    for (const f of files) if (f.type.startsWith('image/')) await shrinkPicture(f).then((x) => setPictures((l) => [...l, x].slice(0, 6))).catch(() => say(t('import.type'), true));
  };
  return (
    <div class="chat">
      <div class="messages">
        {!p.chat.length && ready.length > 0 && (
          <div class="start"><h2>{t('chat.startTitle')}</h2>
            {(['hook', 'change', 'check'] as const).map((k) => (k === 'hook' || p.code) && <button key={k} type="button" onClick={() => { setDraft(t(`chat.idea.${k}`)); box.current?.focus(); }}>{t(`chat.idea.${k}`)}</button>)}
          </div>
        )}
        <ol aria-live="polite">{p.chat.map((m) => (writing?.id === m.id ? <Message key={m.id} m={writing} running={!writing.problem} /> : <Message key={m.id} m={m} running={false} />))}</ol>
        {list && (!ready.length || setup) && <><h2>{t(ready.length ? 'chat.setup.title' : 'chat.setup.none')}</h2><Setup list={list} /></>}
        <div ref={end} />
      </div>
      <form class="composer" onSubmit={(e) => { e.preventDefault(); go(draft); }}>
        {openComments.value.length > 0 && !off && !busy && <Button onClick={() => go(t('chat.workComments'))}>{t('chat.sendComments', { n: openComments.value.length })}</Button>}
        {!!pictures.length && <ul class="attached">{pictures.map((x, i) => <li key={i}>{x.name}<Button kind="quiet" aria-label={`${t('log.remove')}: ${x.name}`} onClick={() => setPictures(pictures.filter((_, k) => k !== i))}>×</Button></li>)}</ul>}
        <textarea ref={box} rows={3} value={draft} disabled={off} aria-label={t('chat.label')} placeholder={t(off ? 'chat.offPlaceholder' : 'chat.placeholder')} onInput={(e) => setDraft(e.currentTarget.value)}
          onPaste={(e) => { const f = [...(e.clipboardData?.files ?? [])]; if (f.length) (e.preventDefault(), void add(f)); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(draft); } }} />
        <div class="row">
          <label class="btn file icon" title={t('chat.attach')}>+<input type="file" accept="image/*" multiple aria-label={t('chat.attach')} disabled={off} onChange={(e) => { void add([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ''; }} /></label>
          <select aria-label={t('chat.pick')} value={c ? `${c.engine}|${c.model}` : ''} disabled={busy} onChange={(e) => {
            const v = e.currentTarget.value;
            if (v === 'setup') { e.currentTarget.value = c ? `${c.engine}|${c.model}` : ''; return setSetup(true); }
            const i = v.indexOf('|');
            choose(v.slice(0, i) as EngineId, v.slice(i + 1));
            setSetup(false);
          }}>
            {!c && <option value="">{t(list ? 'chat.noEngine' : 'chat.looking')}</option>}
            {ready.map((e) => <optgroup key={e.id} label={t(`chat.engine.${e.id}`)}>{e.models.map((m) => <option key={m} value={`${e.id}|${m}`}>{chooseText(e.id, m)}</option>)}</optgroup>)}
            <option value="setup">{t('chat.more')}</option>
          </select>
          {busy ? <Button kind="main" onClick={stopChat}>{t('chat.stop')}</Button> : <button type="submit" class="btn main" disabled={off || !draft.trim()}>{t('chat.send')}</button>}
        </div>
      </form>
    </div>
  );
}
