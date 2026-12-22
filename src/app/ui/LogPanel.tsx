import { useEffect, useState } from 'preact/hooks';
import { bridge, connect } from '../bridge';
import { date, t } from '../i18n';
import { addReference, changeComment, dialog, openComments, pinned, project, restore, say, update } from '../store';
import type { Version } from '../project';
import { Button, Section } from './bits';
import { ChatPanel } from './ChatPanel';

export function connectionText(): string {
  const b = bridge.value;
  const client = b.client || t('ai.someone');
  if (b.working) return t('ai.working', { client, tool: b.working.replace(/_/g, ' ') });
  if (b.state === 'linked') return t('ai.linked', { client });
  return t(`ai.${b.state}`);
}

const MAX_SIDE = 1600;
/** Shrinks the picture and re-encodes it, which also strips GPS data and other metadata. */
export async function shrinkPicture(file: File): Promise<{ name: string; mime: string; bytes: Uint8Array }> {
  // An image element also reads SVG sketches, and runs no scripts in them.
  const url = URL.createObjectURL(file), img = new Image();
  try {
    img.src = url;
    await img.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const vector = file.type === 'image/svg+xml', w = img.naturalWidth || 800, h = img.naturalHeight || 800;
  const s = Math.min(vector ? 4 : 1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error())), 'image/jpeg', 0.86));
  return { name: file.name.slice(0, 200), mime: 'image/jpeg', bytes: new Uint8Array(await blob.arrayBuffer()) };
}
export async function addPicture(file: File): Promise<void> {
  addReference({ ...(await shrinkPicture(file)), note: '' });
}

function Picture(p: { id: string; name: string; bytes: Uint8Array; mime: string; note: string }) {
  const [url] = useState(() => URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: p.mime })));
  const change = (f: (r: any) => any) => update({ references: project.value!.references.flatMap((r) => (r.id === p.id ? f(r) : [r])) });
  return (
    <li class="picture">
      <img src={url} alt={p.name} />
      <div>
        <textarea rows={2} aria-label={t('log.pictureNote')} placeholder={t('log.pictureNote')} value={p.note} onChange={(e) => change((r) => [{ ...r, note: e.currentTarget.value.slice(0, 2000) }])} />
        <Button kind="quiet" onClick={() => change(() => [])}>{t('log.remove')}</Button>
      </div>
    </li>
  );
}

const who = (v: Version) => (v.by === 'ai' ? t('log.ai') : v.by === 'you' ? t('log.you') : v.by === 'example' ? t('log.example') : t('log.import'));

/** Two views share the space: the chat, and what happened to the project. */
export function SidePanel() {
  const [view, setView] = useState<'chat' | 'log'>('chat');
  // A pin on the model leads to its comment.
  useEffect(() => { if (pinned.value) setView('log'); }, [pinned.value]);
  const waiting = openComments.value.length;
  return (
    <>
      <div class="switcher" role="tablist" aria-label={t('tabs.log')}>
        <button type="button" role="tab" aria-selected={view === 'chat'} onClick={() => setView('chat')}>{t('chat.title')}</button>
        <button type="button" role="tab" aria-selected={view === 'log'} onClick={() => { setView('log'); pinned.value = 0; }}>{t('chat.history')}{waiting > 0 && <span class="count">{waiting}</span>}</button>
      </div>
      <div class="view" hidden={view !== 'chat'}><ChatPanel /></div>
      <div class="view scroll" hidden={view !== 'log'}><LogPanel /></div>
    </>
  );
}

export function LogPanel() {
  const p = project.value;
  if (!p) return null;
  const versions = [...p.versions].reverse();
  const open = p.comments.filter((c) => c.status === 'open');
  const done = p.comments.filter((c) => c.status === 'done').slice(-5).reverse();
  return (
    <div class="panel log">
      <div class={`link ${bridge.value.state} ${bridge.value.working ? 'working' : ''}`}>
        {bridge.value.state !== 'waiting' && <><span class="lamp" aria-hidden="true" />
        <span role="status">{connectionText()}</span></>}
        {bridge.value.state === 'replaced' ? <Button onClick={() => { bridge.value = { state: 'connecting' }; void connect(); }}>{t('ai.takeover')}</Button> : <Button onClick={() => (dialog.value = 'connect')}>{t('ai.connect')}</Button>}
      </div>

      <Section title={t('log.comments')}>
        {!open.length && !done.length && <p class="hint">{t('log.noComments')}</p>}
        <ol class="comments">
          {open.map((c, i) => (
            <li key={c.id}>
              <span class="tag">{i + 1}</span>
              <div><strong>{c.part}</strong><p>{c.text}</p>
                <div class="row"><Button kind="quiet" onClick={() => changeComment(c.id, { status: 'done' })}>{t('log.done')}</Button><Button kind="quiet" onClick={() => changeComment(c.id, null)}>{t('log.remove')}</Button></div>
              </div>
            </li>
          ))}
          {done.map((c) => <li key={c.id} class="done"><span class="tag" aria-label={t('log.done')}>✓</span><div><p>{c.text}</p>{c.reply && <p class="reply">{c.reply}</p>}</div></li>)}
        </ol>
        {!!open.length && <p class="hint">{t('log.waitingChat')}</p>}
      </Section>

      <Section title={t('log.pictures')}>
        <ul class="pictures">{p.references.map((r) => <Picture key={r.id} {...r} />)}</ul>
        <label class="btn file">{t('log.addPicture')}<input type="file" accept="image/*" onChange={async (e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) await addPicture(f).catch(() => say(t('import.type'), true));
        }} /></label>
        <p class="hint">{t('log.picturesHint')}</p>
      </Section>

      <Section title={t('log.title')}>
        {!versions.length && <p class="hint">{t('log.empty')}</p>}
        <ol class="versions">
          {versions.map((v, i) => (
            <li key={v.id} class={v.by}>
              <div class="who"><span>{who(v)}</span><time dateTime={new Date(v.at).toISOString()}>{date(v.at)}</time></div>
              {v.by !== 'example' && <p>{v.kind === 'sizes' ? t('log.sizes') : v.kind === 'restore' ? t('log.restored', { text: v.message }) : v.message}</p>}
              {i === 0 ? <span class="now">{t('log.current')}</span> : <Button kind="quiet" onClick={() => restore(v.id)}>{t('log.restore')}</Button>}
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}
