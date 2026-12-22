import { batch } from '@preact/signals';
import { useEffect, useRef, useState } from 'preact/hooks';
import { APP_NAME, PROJECT_EXT } from '../../config';
import { EXAMPLES, type ExampleId } from '../../examples';
import pictures from '../../examples/pictures.json';
import { bridge } from '../bridge';
import { chooseText, choice, draft, engines, loadEngines, sendMessage, talking } from '../chat';
import { db, type ProjectInfo } from '../db';
import { saveFile } from '../files';
import { date, n, t } from '../i18n';
import { attach, newPart, openFile, type Picture as Attached } from '../open-file';
import { newProject, packProject } from '../project';
import { chatOpen, flush, open, openExample, project, say, settingsPage, tab } from '../store';
import { Button } from './bits';
import { Box, Download, FolderOpen, Mark, Picture, Plus, Settings, Trash2, X } from './icons';

const CM = Array.from({ length: 60 }, (_, i) => i * 5);

/** The print of the mat. Its centimetres have the same scale as the parts that lie on it. */
function Print() {
  return (
    <div class="mat-print" aria-hidden="true">
      <div class="mat-grid" />
      <div class="mat-x">{CM.map((v) => <span key={v}>{v}</span>)}</div>
      <div class="mat-y">{CM.map((v) => <span key={v}>{v}</span>)}</div>
    </div>
  );
}

/** Projects get the first words of the request as their name, until the AI or the person picks another. */
function nameFrom(text: string): string {
  const line = text.split('\n')[0].replace(/\s+/g, ' ').trim();
  if (line.length <= 48) return line || t('project.untitled');
  return line.slice(0, 48).replace(/\s+\S*$/, '').replace(/[,;:.]$/, '');
}

const chatQuiet = () => new Promise<void>((ok) => {
  if (!talking.value) return ok();
  const off = talking.subscribe((v) => { if (!v) { ok(); queueMicrotask(() => off()); } });
});

/** Opens a new project and sends the text. If nothing can answer yet, the text waits in the field of the chat. */
async function build(text: string, attached: Attached[]): Promise<void> {
  if (!engines.value) await loadEngines();
  await open(newProject(nameFrom(text)));
  batch(() => {
    draft.value = { text, pictures: attached };
    newPart.value = { text: '', pictures: [] };
    chatOpen.value = true;
    if (matchMedia('(max-width: 760px)').matches) tab.value = 'chat';
    else if (matchMedia('(max-width: 1100px)').matches) tab.value = ''; // there an open tool covers the chat
  });
  // Opening a project stops the chat of the one before. Its end has to arrive first.
  await chatQuiet();
  const ready = choice.value && engines.value?.some((e) => e.ready && e.id === choice.value!.engine) && bridge.value.state !== 'replaced';
  if (!ready) return;
  draft.value = { text: '', pictures: [] };
  await sendMessage(text, attached);
}

function Thumb({ picture }: { picture: Attached }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(new Blob([picture.bytes as Uint8Array<ArrayBuffer>], { type: picture.mime }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [picture]);
  return url ? <img src={url} alt="" /> : null;
}

function Composer() {
  const { text, pictures: attached } = newPart.value, c = choice.value;
  const [opening, setOpening] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  // On a phone the keyboard would cover the parts.
  useEffect(() => { if (matchMedia('(min-width: 761px)').matches && !settingsPage.value) field.current?.focus({ preventScroll: true }); }, []);
  const go = async () => {
    if (!text.trim() || opening) return;
    setOpening(true);
    try { await build(text.trim(), attached); } finally { setOpening(false); }
  };
  return (
    <form class="new-part" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <h1>{t('start.title')}</h1>
      <textarea ref={field} rows={4} value={text} aria-label={t('start.label')} aria-describedby="who-answers" placeholder={t('start.placeholder')}
        onInput={(e) => (newPart.value = { ...newPart.value, text: e.currentTarget.value })}
        onPaste={(e) => { const f = [...(e.clipboardData?.files ?? [])]; if (f.length) (e.preventDefault(), void attach(f)); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); void go(); } }} />
      {!!attached.length && (
        <ul class="thumbs">
          {attached.map((x, i) => (
            <li key={i}><Thumb picture={x} />
              <button type="button" title={t('start.removePicture', { name: x.name })} aria-label={t('start.removePicture', { name: x.name })} onClick={() => { newPart.value = { ...newPart.value, pictures: newPart.value.pictures.filter((y) => y !== x) }; field.current?.focus(); }}><X class="icon-svg" /></button>
            </li>
          ))}
        </ul>
      )}
      <div class="row">
        <label class="btn file"><Picture class="icon-svg" />{t('start.picture')}<input type="file" accept="image/*" multiple onChange={(e) => { void attach([...(e.currentTarget.files ?? [])]); e.currentTarget.value = ''; }} /></label>
        <span class="gap" />
        <button type="submit" class="btn main" disabled={opening || !text.trim()}>{opening && <span class="spin" />}{t(opening ? 'start.opening' : 'start.build')}</button>
      </div>
      <p class="answers" id="who-answers" role="status">
        <span>{!engines.value ? t('start.looking') : c ? t('start.answers', { engine: chooseText(c.engine, c.model) }) : t('start.none')}</span>
        {engines.value && <Button kind="quiet" onClick={() => (settingsPage.value = 'ai')}>{t(c ? 'start.change' : 'start.setUp')}</Button>}
      </p>
    </form>
  );
}

function Part({ id }: { id: ExampleId }) {
  const p = pictures[id], ref = useRef<HTMLImageElement>(null);
  useEffect(() => { ref.current!.style.setProperty('--w', String(p.width)); }, [p]);
  return (
    <li>
      <button type="button" class="lying" title={t(`examples.${id}.text`)} onClick={() => openExample(id)}>
        <img ref={ref} src={`/examples/${id}.webp`} width={p.width} height={p.height} alt="" draggable={false} />
        <span class="printed"><strong>{t(`examples.${id}.title`)}</strong>{' '}<span class="num">{p.size.map((x) => n(x)).join(' × ')} mm</span></span>
      </button>
    </li>
  );
}

function Saved({ p, refresh }: { p: ProjectInfo; refresh(): Promise<void> }) {
  const [asking, setAsking] = useState(false);
  const trash = useRef<HTMLDivElement>(null), cancel = useRef<HTMLDivElement>(null), was = useRef(false);
  useEffect(() => {
    if (asking) cancel.current?.querySelector<HTMLElement>('button')?.focus();
    else if (was.current) trash.current?.querySelector<HTMLElement>('button:last-child')?.focus();
    was.current = asking;
  }, [asking]);
  const load = async () => {
    await flush();
    const x = await db.load(p.id).catch(() => undefined);
    if (!x) say(t('project.gone'), true);
    return x;
  };
  const remove = async () => {
    // The open project would be saved again with its next change, so an empty one takes its place.
    if (project.value?.id === p.id) await open(newProject(t('project.untitled')), false, false);
    await db.remove(p.id);
    say(t('project.deleted', { name: p.name }));
    await refresh();
    document.getElementById('saved')?.focus();
  };
  if (asking)
    return (
      <li class="asking"><p>{t('project.deleteAsk', { name: p.name })}</p>
        <div class="row" ref={cancel} onKeyDown={(e) => { if (e.key === 'Escape') setAsking(false); }}><Button onClick={() => setAsking(false)}>{t('project.keep')}</Button><Button kind="danger" onClick={remove}>{t('project.delete')}</Button></div>
      </li>
    );
  return (
    <li>
      <button type="button" class="open" aria-label={t('project.open', { name: p.name })} onClick={async () => { const x = await load(); if (x) await open(x); }}>
        <span class="shot">{p.thumb ? <img src={p.thumb} width={320} height={240} alt="" /> : <Box class="icon-svg" />}</span>
        <span class="what"><strong>{p.name}</strong><time dateTime={new Date(p.updatedAt).toISOString()}>{date(p.updatedAt)}</time></span>
      </button>
      <div class="row" ref={trash}>
        <Button class="icon" kind="quiet" title={t('project.download', { name: p.name })} aria-label={t('project.download', { name: p.name })} onClick={async () => { const x = await load(); if (x) saveFile(`${x.name}${PROJECT_EXT}`, packProject(x), 'application/zip'); }}><Download class="icon-svg" /></Button>
        <Button class="icon" kind="quiet" title={t('project.deleteName', { name: p.name })} aria-label={t('project.deleteName', { name: p.name })} onClick={() => setAsking(true)}><Trash2 class="icon-svg" /></Button>
      </div>
    </li>
  );
}

export function Start() {
  const [list, setList] = useState<ProjectInfo[]>([]);
  const refresh = () => flush().then(() => db.list()).then(setList).catch(() => setList([]));
  useEffect(() => void refresh(), []);
  return (
    <main class={`home ${list.length ? 'has-saved' : ''}`}>
      <div class="mat">
        <Print />
        <header>
          <span class="brand"><Mark /><span>{APP_NAME}</span></span>
          <button type="button" class="on-mat" onClick={() => (settingsPage.value = 'ai')}><Settings class="icon-svg" />{t('nav.settings')}</button>
        </header>
        <div class="bring">
          <Composer />
          <div class="row">
            <label class="btn file"><FolderOpen class="icon-svg" />{t('project.import')}<input type="file" aria-describedby="file-kinds" accept={`${PROJECT_EXT},.step,.stp,.stl,.3mf,.obj`} onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (f) void openFile(f); }} /></label>
            <Button onClick={() => open(newProject(t('project.untitled')))}><Plus class="icon-svg" />{t('project.new')}</Button>
          </div>
          <p class="printed" id="file-kinds">{t('project.importHint')}</p>
        </div>
        <ul class="parts-out" aria-label={t('start.examples')}>{EXAMPLES.map((e) => <Part key={e.id} id={e.id} />)}</ul>
      </div>
      {!!list.length && (
        <section class="saved" aria-labelledby="saved">
          <h2 id="saved" tabIndex={-1}>{t('project.saved')}</h2>
          <p class="hint">{t('project.savedHint')}</p>
          <ul>{list.map((p) => <Saved key={p.id} p={p} refresh={refresh} />)}</ul>
        </section>
      )}
    </main>
  );
}
