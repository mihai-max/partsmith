import { useEffect, useState } from 'preact/hooks';
import { date, t } from '../i18n';
import { addPicture } from '../open-file';
import type { Comment, Version } from '../project';
import { changeComment, project, restore, say, update } from '../store';
import { Button, Section } from './bits';
import { Box, Check, Picture as PictureIcon, Trash2 } from './icons';

function Picture(p: { id: string; name: string; bytes: Uint8Array; mime: string; note: string }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: p.mime }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [p.id]);
  const change = (f: (r: any) => any) => update({ references: project.value!.references.flatMap((r) => (r.id === p.id ? f(r) : [r])) });
  return (
    <li class="picture">
      {url && <img src={url} alt={p.name} />}
      <textarea rows={3} aria-label={`${t('log.pictureNote')} (${p.name})`} placeholder={t('log.pictureNote')} value={p.note} onChange={(e) => change((r) => [{ ...r, note: e.currentTarget.value.slice(0, 2000) }])} />
      <Button class="icon" kind="quiet" title={t('log.remove')} aria-label={`${p.name}: ${t('log.remove')}`} onClick={() => change(() => [])}><Trash2 class="icon-svg" /></Button>
    </li>
  );
}

const who = (v: Version) => (v.by === 'ai' ? t('log.ai') : v.by === 'import' ? t('log.import') : t('log.you'));
const what = (v: Version) => (v.kind === 'sizes' ? t('log.sizes') : v.kind === 'restore' ? t('log.restored', { text: v.message }) : v.by === 'example' ? t('log.example') : v.message || t('log.changed'));
const Time = (p: { at: number }) => <time dateTime={new Date(p.at).toISOString()}>{date(p.at)}</time>;
const FIRST = 8;

function OpenComments({ list }: { list: Comment[] }) {
  return (
    <ol class="comments">
      {list.map((c, i) => (
        <li key={c.id}>
          <span class="tag">{i + 1}</span>
          <div>
            <strong>{c.part}</strong><p>{c.text}</p>
            <div class="row"><Button kind="quiet" class="flush" onClick={() => changeComment(c.id, { status: 'done' })}>{t('log.done')}</Button><Button kind="quiet" onClick={() => changeComment(c.id, null)}>{t('log.remove')}</Button></div>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function HistoryPanel() {
  const p = project.value;
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState('');
  useEffect(() => setAll(false), [p?.id]);
  if (!p) return null;
  const versions = [...p.versions].reverse();
  const open = p.comments.filter((c) => c.status === 'open');
  const done = p.comments.filter((c) => c.status === 'done').reverse();
  const bring = async (v: Version) => {
    setBusy(v.id);
    const r = await restore(v.id);
    setBusy('');
    if (!r.ok) say(t('log.restoreFailed', { reason: r.error.message }), true);
  };
  return (
    <div class="panel log">
      {/* The number on the rail counts these, so they come first while there are any. */}
      {!!open.length && (
        <Section title={t('log.openComments')}>
          <OpenComments list={open} />
          <p class="hint">{t('log.waitingChat')}</p>
        </Section>
      )}
      <Section title={t('log.versions')}>
        {!versions.length && <p class="hint">{t('log.empty')}</p>}
        <ol class="versions">
          {(all ? versions : versions.slice(0, FIRST)).map((v, i) => (
            <li key={v.id} aria-current={i === 0 ? 'true' : undefined}>
              {v.thumb ? <img src={v.thumb} alt="" width={320} height={240} /> : <span class="no-picture"><Box class="icon-svg" /></span>}
              <div>
                <p title={what(v)}>{what(v)}</p>
                <span class="who">{who(v)}, <Time at={v.at} /></span>
                {i === 0 ? <span class="now"><Check class="icon-svg" />{t('log.current')}</span> : <Button kind="quiet" class="flush" disabled={!!busy} aria-label={`${t('log.restore')}: ${what(v)}`} onClick={() => bring(v)}>{busy === v.id && <span class="spin" />}{t('log.restore')}</Button>}
              </div>
            </li>
          ))}
        </ol>
        {!all && versions.length > FIRST && <Button onClick={() => setAll(true)}>{t('log.showAll', { count: versions.length })}</Button>}
      </Section>
      {(!open.length || !!done.length) && (
        <Section title={t(done.length ? 'log.doneComments' : 'log.comments')}>
          {!done.length && <p class="hint">{t('log.noComments')}</p>}
          <ul class="comments done">
            {done.map((c) => <li key={c.id}><Check class="icon-svg" /><div><p>{c.text}</p>{c.reply && <p class="reply"><strong>{t('log.ai')}</strong> <span>{c.reply}</span></p>}</div></li>)}
          </ul>
        </Section>
      )}
      <Section title={t('log.pictures')}>
        <p class="hint">{t('log.picturesHint')}</p>
        <ul class="pictures">{p.references.map((r) => <Picture key={r.id} {...r} />)}</ul>
        <label class="btn file"><PictureIcon class="icon-svg" />{t('log.addPicture')}<input type="file" accept="image/*" onChange={async (e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (f) await addPicture(f).catch(() => say(t('import.type'), true));
        }} /></label>
      </Section>
    </div>
  );
}
