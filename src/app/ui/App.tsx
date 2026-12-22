import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { APP_NAME } from '../../config';
import { bridge } from '../bridge';
import { lang, LANGUAGES, setLang, t, type Lang } from '../i18n';
import { dialog, model, pickMode, project, selection, stage, tab, toast, update, type Tab } from '../store';
import { Button } from './bits';
import { CheckPanel } from './CheckPanel';
import { ConnectDialog, HelpDialog, openFile, ProjectsDialog } from './Dialogs';
import { LoadPanel } from './LoadPanel';
import { connectionText, SidePanel } from './LogPanel';
import { MakePanel } from './MakePanel';
import { MovePanel } from './MovePanel';
import { ShapePanel } from './ShapePanel';
import { applyViewerColors, Stage } from './Stage';

const PANELS: { id: Exclude<Tab, 'log'>; panel: ComponentType }[] = [
  { id: 'shape', panel: ShapePanel },
  { id: 'check', panel: CheckPanel },
  { id: 'move', panel: MovePanel },
  { id: 'load', panel: LoadPanel },
  { id: 'make', panel: MakePanel },
];

function theme(): 'light' | 'dark' {
  const set = document.documentElement.dataset.theme;
  return set === 'dark' || set === 'light' ? set : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function Header() {
  const flip = () => {
    const next = theme() === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch { /* storage is off */ }
    applyViewerColors();
  };
  return (
    <header class="top">
      <span class="brand">
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 1v9M12 14v9M1 12h9M14 12h9" /></svg>
        {APP_NAME}
      </span>
      {project.value && <input class="title" aria-label={t('top.rename')} value={project.value.name} maxLength={120} onChange={(e) => update({ name: e.currentTarget.value.trim() || t('project.untitled') })} />}
      <Button onClick={() => (dialog.value = 'projects')}>{t('top.projects')}</Button>
      <span class="gap" />
      <button type="button" class={`btn status ${bridge.value.state}`} onClick={() => (dialog.value = 'connect')}><span class="lamp" aria-hidden="true" /><span>{connectionText()}</span></button>
      <select aria-label={t('top.language')} value={lang.value} onChange={(e) => setLang(e.currentTarget.value as Lang)}>
        {Object.entries(LANGUAGES).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
      </select>
      <Button class="icon" aria-label={t('top.theme')} title={t('top.theme')} onClick={flip}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8" /><path d="M12 4a8 8 0 0 1 0 16z" class="fill" /></svg></Button>
      <Button class="icon" aria-label={t('top.help')} title={t('top.help')} onClick={() => (dialog.value = 'help')}>?</Button>
    </header>
  );
}

function stepFace(by: number): void {
  const m = model.value;
  if (!m) return;
  const part = selection.value?.part ?? 0;
  const mesh = m.parts[part].mesh;
  const count = m.parts[part].faceCount;
  const face = ((selection.value ? selection.value.face + by : 0) + count) % count;
  const tri = mesh.faceOf.indexOf(face);
  const [a, b, c] = [0, 1, 2].map((k) => mesh.indices[tri * 3 + k] * 3);
  const mid = [0, 1, 2].map((k) => (mesh.positions[a + k] + mesh.positions[b + k] + mesh.positions[c + k]) / 3) as [number, number, number];
  selection.value = { part, face, point: mid, normal: [mesh.normals[a], mesh.normals[a + 1], mesh.normals[a + 2]] };
  if (pickMode.value === 'none') stage.viewer?.markFaces([{ part, faces: [face], color: '#f2b705' }]);
}

export function App() {
  const [drag, setDrag] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === 'Escape' && !dialog.value) {
        pickMode.value = 'none';
        selection.value = null;
        stage.viewer?.markFaces([]);
      }
      if (e.ctrlKey || e.metaKey || e.altKey || dialog.value || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      const tabs: Tab[] = ['log', ...PANELS.map((p) => p.id)];
      if (tabs[Number(e.key) - 1] && el.tagName !== 'CANVAS') tab.value = tabs[Number(e.key) - 1];
      else if (tabs[Number(e.key) - 1]) tab.value = tabs[Number(e.key) - 1];
      else if (e.key === 'n' || e.key === 'p') stepFace(e.key === 'n' ? 1 : -1);
      else if (e.key === 'c' && model.value) {
        pickMode.value = 'comment';
        e.preventDefault();
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  const active = PANELS.find((p) => p.id === tab.value) ?? PANELS[0];
  const Panel = active.panel;
  const tabButton = (id: Tab) => (
    <button key={id} type="button" role="tab" id={`tab-${id}`} aria-selected={tab.value === id} aria-controls="tools" class={`${id} ${tab.value === id ? 'on' : ''} ${id === active.id ? 'keep' : ''}`} onClick={() => (tab.value = id)}>{t(`tabs.${id}`)}</button>
  );
  return (
    <div class={`app show-${tab.value === 'log' ? 'log' : 'tools'}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (!e.relatedTarget) setDrag(false); }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer?.files[0]; if (f) void openFile(f); }}>
      <Header />
      <main class="stage-wrap"><Stage /></main>
      <nav class="tabs" role="tablist" aria-label={t('top.main')}>{tabButton('log')}{PANELS.map((p) => tabButton(p.id))}</nav>
      <aside class="side log-side" aria-label={t('tabs.log')}><SidePanel /></aside>
      <div class="side tool-side" id="tools" role="tabpanel" aria-labelledby={`tab-${active.id}`}><Panel /></div>
      {dialog.value === 'projects' && <ProjectsDialog />}
      {dialog.value === 'connect' && <ConnectDialog />}
      {dialog.value === 'help' && <HelpDialog />}
      {toast.value && <div class={`toast ${toast.value.bad ? 'bad' : ''}`} role={toast.value.bad ? 'alert' : 'status'}>{toast.value.text}</div>}
      {drag && <div class="drop">{t('import.drop')}</div>}
    </div>
  );
}
