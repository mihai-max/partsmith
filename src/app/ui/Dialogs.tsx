import { useEffect, useState } from 'preact/hooks';
import { APP_SLUG, APP_VERSION, LIMITS, PROJECT_EXT } from '../../config';
import { EXAMPLES } from '../../examples';
import { newKey, token, workspaceSecret } from '../bridge';
import { db, type ProjectInfo } from '../db';
import { saveFile } from '../files';
import { date, t } from '../i18n';
import { newProject, packProject, unpackProject } from '../project';
import { canImport, dialog, importModel, open, openExample, project, say } from '../store';
import { Button, Copy, Dialog } from './bits';
import { addPicture } from './LogPanel';

export async function openFile(f: File, intoCurrent = false): Promise<void> {
  if (f.size > LIMITS.importBytes) return say(t('import.big', { mb: LIMITS.importBytes / 1024 / 1024 }), true);
  if (f.type.startsWith('image/') && !f.name.endsWith('.svg')) return addPicture(f).catch(() => say(t('import.type'), true));
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (f.name.endsWith(PROJECT_EXT)) {
    try {
      const p = unpackProject(bytes);
      await db.save(p).catch(() => {});
      return await open(p);
    } catch {
      return say(t('project.bad'), true);
    }
  }
  if (!canImport(f.name)) return say(t('import.type'), true);
  dialog.value = '';
  await importModel(f.name, bytes, intoCurrent);
}

export function ProjectsDialog() {
  const [list, setList] = useState<ProjectInfo[]>([]);
  const refresh = () => db.list().then(setList).catch(() => setList([]));
  useEffect(() => void refresh(), []);
  const close = () => (dialog.value = '');
  return (
    <Dialog title={t('project.title')} onClose={close} wide>
      <div class="row">
        <label class="btn main file">{t('project.import')}<input type="file" accept={`${PROJECT_EXT},.step,.stp,.stl,.3mf,.obj`} onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void openFile(f); }} /></label>
        <Button onClick={() => open(newProject(t('project.untitled')))}>{t('project.new')}</Button>
        {project.value?.code && <Button onClick={() => saveFile(`${project.value!.name}${PROJECT_EXT}`, packProject(project.value!), 'application/zip')}>{t('project.download')}</Button>}
      </div>
      <p class="hint">{t('project.importHint')}</p>
      <h2>{t('project.examples')}</h2>
      <ul class="cards">
        {EXAMPLES.map((e) => (
          <li key={e.id}><button type="button" onClick={() => openExample(e.id)}><strong>{t(`examples.${e.id}.title`)}</strong><span>{t(`examples.${e.id}.text`)}</span></button></li>
        ))}
      </ul>
      <h2>{t('project.saved')}</h2>
      {!list.length && <p class="hint">{t('project.none')}</p>}
      <ul class="saved">
        {list.map((p) => (
          <li key={p.id}>
            <span><strong>{p.name}</strong><time>{date(p.updatedAt)}</time></span>
            <Button onClick={async () => { const x = await db.load(p.id); if (x) await open(x); }}>{t('project.open')}</Button>
            <Button kind="danger" disabled={p.id === project.value?.id} onClick={async () => { if (confirm(t('project.deleteAsk', { name: p.name }))) { await db.remove(p.id); await refresh(); } }}>{t('project.delete')}</Button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

export function ConnectDialog() {
  useEffect(() => void workspaceSecret(), []);
  const url = `${location.origin}/mcp`;
  const key = token.value;
  return (
    <Dialog title={t('ai.title')} onClose={() => (dialog.value = '')} wide>
      <p>{t('ai.intro')}</p>
      <h2>{t('ai.url')}</h2>
      <Copy text={url} label={t('ai.url')} />
      <h2>{t('ai.apps')}</h2>
      <p>{t('ai.appsText')}</p>
      <h2>{t('ai.claudeCode')}</h2>
      <p>{t('ai.claudeCodeText')}</p>
      <Copy text={`claude mcp add --transport http ${APP_SLUG} ${url} --header "Authorization: Bearer ${key}"`} label={t('ai.claudeCode')} />
      <h2>{t('ai.other')}</h2>
      <p>{t('ai.otherText')}</p>
      <Copy text={`Authorization: Bearer ${key}`} label={t('ai.key')} />
      <p class="hint">{t('ai.keyWarn')}</p>
      <div class="row"><Button onClick={async () => { await newKey(); say(t('ai.newKeyDone')); }}>{t('ai.newKey')}</Button><span class="hint">{t('ai.newKeyHint')}</span></div>
      <h2>{t('ai.then')}</h2>
      <blockquote>{t('ai.sample')}</blockquote>
    </Dialog>
  );
}

export function HelpDialog() {
  const keys: [string, string][] = [
    ['← → ↑ ↓', t('help.turn')], ['+  −', t('help.zoom')], ['0', t('help.fit')], ['N  P', t('help.pick')], ['C', t('help.comment')], ['1 – 6', t('help.tabs')], ['Esc', t('help.escape')],
  ];
  return (
    <Dialog title={t('help.title')} onClose={() => (dialog.value = '')}>
      <dl class="keys">{keys.map(([k, v]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{v}</dd></div>)}</dl>
      <p>{t('help.about', { version: APP_VERSION })}</p>
      <p><a href="/licences.txt" target="_blank" rel="noopener">{t('help.licences')}</a></p>
    </Dialog>
  );
}

/** The page an AI app sends the user to when it wants to connect. */
export function Consent() {
  const [info, setInfo] = useState<{ name: string; host: string } | 'bad' | null>(null);
  const request = Object.fromEntries(new URLSearchParams(location.search));
  useEffect(() => {
    fetch('/oauth/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
      .then(async (r) => setInfo(r.ok ? await r.json() : 'bad'))
      .catch(() => setInfo('bad'));
  }, []);
  const allow = async () => {
    const r = await fetch('/oauth/approve', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await workspaceSecret()}` }, body: JSON.stringify(request) });
    const u = r.ok ? new URL((await r.json()).redirect) : null;
    if (u && (u.protocol === 'https:' || u.protocol === 'http:')) location.assign(u.href);
    else setInfo('bad');
  };
  return (
    <main class="consent">
      <h1>{t('ai.allowTitle')}</h1>
      {info === 'bad' && <p class="alert">{t('ai.allowBad')}</p>}
      {info && info !== 'bad' && (
        <>
          <p>{t('ai.allowText', { name: info.name })}</p>
          <p>{t('ai.allowHost')}<br /><strong class="host">{info.host}</strong></p>
          <p class="hint">{t('ai.allowCare')}</p>
          <div class="row"><Button kind="main" onClick={allow}>{t('ai.allow')}</Button><Button onClick={() => location.assign('/')}>{t('ai.deny')}</Button></div>
        </>
      )}
    </main>
  );
}
