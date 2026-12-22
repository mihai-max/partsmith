import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { bridge, reconnect } from '../bridge';
import { chatFocus, chooseText, choice, choose, draft, engines, live, loadEngines, sendMessage, stopChat, talking, unreachable, type EngineId, type Picture } from '../chat';
import { t, type Key } from '../i18n';
import { shrinkPicture } from '../open-file';
import type { ChatMessage, Project, Version } from '../project';
import { openComments, project, restore, say, settingsPage } from '../store';
import { Button } from './bits';
import { Engines, NoServer } from './Engines';
import { ArrowUp, ChevronDown, Picture as PictureIcon, Square, X } from './icons';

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
/** These end when something changes in the settings. */
const SETTINGS = ['not-installed', 'signin', 'no-key', 'key', 'unsafe'];
const TOOLS = ['get_project', 'write_model', 'edit_model', 'set_parameters', 'view_model', 'check_printability', 'simulate_motion', 'stress_test', 'get_comments', 'resolve_comment', 'get_references', 'list_versions', 'restore_version', 'modelling_guide'];
const CHANGES = ['write_model', 'edit_model', 'set_parameters', 'restore_version'];
const toolName = (name: string) => (TOOLS.includes(name) ? t(`chat.tool.${name}` as Key) : name.replace(/_/g, ' '));
const stepOf = (m: ChatMessage) => {
  const now = m.tools.findLast((x) => x.state === 'start');
  return now ? toolName(now.name) : t('chat.thinking');
};

/** The version that a reply led to: made by an AI before the next message, and not more of them than this reply made. */
function versionOf(p: Project, i: number): (Version & { thumb?: string }) | undefined {
  const m = p.chat[i], made = m.tools.filter((x) => x.state === 'done' && CHANGES.includes(x.name)).length;
  if (m.role !== 'ai' || !made) return undefined;
  const until = p.chat.slice(i + 1).find((x) => x.role === 'user')?.at ?? Infinity;
  return p.versions.filter((v) => v.by === 'ai' && v.at >= m.at && v.at < until).slice(0, made).at(-1);
}

function Result({ v, p }: { v: Version & { thumb?: string }; p: Project }) {
  const now = v.code === p.code && JSON.stringify(v.values) === JSON.stringify(p.values);
  return (
    <div class="made">
      {v.thumb?.startsWith('data:image/jpeg') && <img src={v.thumb} alt="" />}
      <p>{(v.kind !== 'sizes' && v.message) || t('chat.version.sizes')}</p>
      {now ? <span class="hint">{t('chat.version.current')}</span> : <Button kind="quiet" disabled={talking.value !== null} onClick={() => restore(v.id)}>{t('chat.version.restore')}</Button>}
    </div>
  );
}

function Message({ m, running, result }: { m: ChatMessage; running: boolean; result?: ComponentChildren }) {
  const steps = m.tools.filter((x) => x.name);
  return (
    <li class={`msg ${m.role}`}>
      <span class="sr">{t(m.role === 'user' ? 'chat.you' : 'chat.ai')}</span>
      {m.role === 'user' ? <p>{m.text}</p> : <Prose text={m.text} />}
      {!!m.pictures.length && <p class="hint">{t('chat.withPictures', { names: m.pictures.join(', ') })}</p>}
      {running && <p class="working"><span class="spin" />{stepOf(m)}</p>}
      {m.problem && (
        <div class={m.problem.code === 'stopped' ? 'hint' : 'alert'}>
          <p>{t(`chat.problem.${PROBLEMS.includes(m.problem.code) ? m.problem.code : 'engine'}` as Key, { engine: m.engine ? t(`chat.engine.${m.engine}` as Key) : t('ai.someone') })}</p>
          {m.problem.message && <small>{m.problem.message}</small>}
          {SETTINGS.includes(m.problem.code) && !m.imported && <Button onClick={() => (settingsPage.value = 'ai')}>{t('chat.openSettings')}</Button>}
        </div>
      )}
      {result}
      {!!steps.length && !running && (
        <details class="steps"><summary>{t('chat.steps', { n: steps.length })}</summary>
          <ul>{steps.map((x) => <li key={x.id} class={x.state}>{toolName(x.name)}{x.state === 'failed' ? ` (${t('chat.failed')})` : ''}</li>)}</ul>
        </details>
      )}
    </li>
  );
}

function Thumb({ x, onRemove }: { x: Picture; onRemove(): void }) {
  const img = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const url = URL.createObjectURL(new Blob([x.bytes as BlobPart], { type: x.mime }));
    img.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [x]);
  return <li><img ref={img} alt={x.name} title={x.name} /><button type="button" aria-label={t('chat.removePicture', { name: x.name })} onClick={onRemove}><X class="icon-svg" /></button></li>;
}

/** An AI app outside of this chat that is changing the model. Stays for a moment between two of its steps. */
function useOutside(): string {
  const [text, setText] = useState('');
  const { working, client } = bridge.value, own = talking.value !== null;
  useEffect(() => {
    if (own) return setText('');
    if (working) return setText(t('chat.outside', { client: client || t('ai.someone'), step: toolName(working) }));
    const timer = setTimeout(setText, 4000, '');
    return () => clearTimeout(timer);
  }, [working, client, own]);
  return text;
}

const MOST_PICTURES = 6;

export function ChatPanel() {
  const p = project.value, list = engines.value, c = choice.value, { text, pictures } = draft.value;
  const [away, setAway] = useState(false);
  const scroller = useRef<HTMLDivElement>(null), box = useRef<HTMLTextAreaElement>(null), setup = useRef<HTMLElement>(null);
  const outside = useOutside();
  const busy = talking.value !== null, writing = live.value, link = bridge.value.state;
  const ready = list?.filter((e) => e.ready) ?? [];
  const missing = !!list && !ready.length;
  useEffect(() => { if (!list) void loadEngines(); }, []);

  // Follows the text, but never pulls someone down who has scrolled up to read.
  const toEnd = () => { const s = scroller.current; if (s) s.scrollTop = s.scrollHeight; };
  useLayoutEffect(() => { if (!away && p?.chat.length && !missing) toEnd(); }, [p?.chat.length, writing, !writing && p?.versions.length]);
  useLayoutEffect(() => { setAway(false); toEnd(); }, [p?.id]);
  useEffect(() => { if (missing && p?.chat.length) setup.current?.scrollIntoView({ block: 'start' }); }, [missing]);

  const heard = useRef(false);
  if (writing) heard.current = true;
  const last = p?.chat.at(-1), spoken = heard.current && last?.role === 'ai' ? last.text : '';

  const wanted = chatFocus.value;
  useEffect(() => {
    if (!wanted) return;
    const frame = requestAnimationFrame(() => {
      const at = document.activeElement;
      if (!settingsPage.value && !(at?.matches('input, textarea, select') && !at.closest('.talk'))) box.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [wanted]);

  if (!p) return null;
  const off = !c || !ready.length || link === 'replaced' || unreachable.value;
  const set = (change: Partial<typeof draft.value>) => { draft.value = { ...draft.value, ...change }; };
  const go = (message: string, withDraft = true) => {
    if (!message.trim() || off || busy) return;
    setAway(false);
    if (withDraft) draft.value = { text: '', pictures: [] };
    void sendMessage(message.trim(), withDraft ? pictures : []);
  };
  const add = async (files: Iterable<File>) => {
    for (const f of files) {
      if (draft.value.pictures.length >= MOST_PICTURES) return say(t('chat.manyPictures', { n: MOST_PICTURES }), true);
      const x = f.type.startsWith('image/') ? await shrinkPicture(f).catch(() => null) : null;
      if (x) set({ pictures: [...draft.value.pictures, x] });
      else say(t('chat.badPicture'), true);
    }
  };
  const comments = openComments.value;
  return (
    <div class="talk">
      <div class="messages" ref={scroller} onScroll={(e) => { const s = e.currentTarget; setAway(s.scrollHeight - s.scrollTop - s.clientHeight > 80); }}>
        {!p.chat.length && ready.length > 0 && (
          <div class="ideas"><h2>{t(p.code ? 'chat.ideas.changeTitle' : 'chat.ideas.newTitle')}</h2>
            {(p.code ? (['change', 'check', 'explain'] as const) : (['hook', 'box', 'knob'] as const)).map((k) => <Button key={k} onClick={() => { set({ text: t(`chat.ideas.${k}`) }); box.current?.focus(); }}>{t(`chat.ideas.${k}`)}</Button>)}
          </div>
        )}
        {!!p.chat.length && <ol>{p.chat.map((m, i) => {
          if (writing?.id === m.id) return <Message key={m.id} m={writing} running={!writing.problem} />;
          const v = versionOf(p, i);
          return <Message key={m.id} m={m} running={false} result={v && <Result v={v} p={p} />} />;
        })}</ol>}
        {!list && !unreachable.value && <p class="working"><span class="spin" />{t('setup.looking')}</p>}
        {missing && !unreachable.value && <section class="first-setup" ref={setup}><h2>{t('setup.title')}</h2><p>{t('setup.intro')}</p><Engines /></section>}
      </div>
      {/* One place for screen readers: the step while the AI works, then the whole answer. Word by word would be noise. */}
      <p class="sr" aria-live="polite">{writing ? stepOf(writing) : spoken}</p>
      {away && !missing && !!p.chat.length && <div class="to-end"><Button onClick={() => { setAway(false); toEnd(); }}><ChevronDown class="icon-svg" />{t('chat.toEnd')}</Button></div>}

      <form class="composer" onSubmit={(e) => { e.preventDefault(); go(text); }}>
        {link === 'replaced' ? <div class="line" role="status"><p>{t('chat.replaced')}</p><Button onClick={reconnect}>{t('ai.takeover')}</Button></div>
          : link === 'offline' ? <div class="line" role="status"><p>{t('chat.offline')}</p><Button onClick={() => { reconnect(); void loadEngines(true); }}>{t('setup.again')}</Button></div>
          : unreachable.value ? <NoServer />
          : outside ? <p class="line working" role="status"><span class="spin" />{outside}</p> : null}
        {comments.length > 0 && !busy && (
          <section class="open-comments" aria-label={t('chat.comments')}>
            <ol>{comments.map((x, i) => <li key={x.id}><span class="tag">{i + 1}</span><span>{x.text}</span></li>)}</ol>
            <Button disabled={off} onClick={() => go(t('chat.workComments'), false)}>{t(comments.length === 1 ? 'chat.sendComment' : 'chat.sendComments', { n: comments.length })}</Button>
          </section>
        )}
        <div class="field">
          {!!pictures.length && <ul class="attached">{pictures.map((x, i) => <Thumb key={`${i}-${x.name}`} x={x} onRemove={() => { set({ pictures: pictures.filter((y) => y !== x) }); box.current?.focus(); }} />)}</ul>}
          <textarea ref={box} rows={2} value={text} aria-label={t('chat.label')} placeholder={t(missing ? 'chat.offPlaceholder' : p.code ? 'chat.placeholder' : 'chat.newPlaceholder')} onInput={(e) => set({ text: e.currentTarget.value })}
            onPaste={(e) => { const f = [...(e.clipboardData?.files ?? [])]; if (f.length) (e.preventDefault(), void add(f)); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go(text); } }} />
          <div class="tools">
            <label class="btn quiet file icon" title={t('chat.attach')}><PictureIcon class="icon-svg" /><input type="file" accept="image/*" multiple aria-label={t('chat.attach')} onChange={(e) => { void add([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ''; }} /></label>
            {c && ready.length > 0 && (
              <select aria-label={t('chat.pick')} value={`${c.engine}|${c.model}`} disabled={busy} onChange={(e) => {
                const v = e.currentTarget.value, i = v.indexOf('|');
                if (i >= 0) return choose(v.slice(0, i) as EngineId, v.slice(i + 1));
                e.currentTarget.value = `${c.engine}|${c.model}`;
                settingsPage.value = 'ai';
              }}>
                {ready.map((e) => <optgroup key={e.id} label={t(`chat.engine.${e.id}`)}>{e.models.map((m) => <option key={m} value={`${e.id}|${m}`}>{chooseText(e.id, m)}</option>)}</optgroup>)}
                <option value="setup">{t('chat.more')}</option>
              </select>
            )}
            <span class="gap" />
            {busy ? <Button kind="main" class="icon" aria-label={t('chat.stop')} title={t('chat.stop')} onClick={() => { stopChat(); box.current?.focus(); }}><Square class="icon-svg stop" /></Button>
              : <button type="submit" class="btn main icon" aria-label={t('chat.send')} title={t('chat.send')} disabled={off || !text.trim()}><ArrowUp class="icon-svg" /></button>}
          </div>
        </div>
      </form>
    </div>
  );
}
