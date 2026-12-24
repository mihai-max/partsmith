import type { ComponentType } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { APP_NAME } from '../../config';
import { problemCount } from '../analysis';
import { t } from '../i18n';
import { openFile } from '../open-file';
import { chatOpen, model, openComments, pickMode, project, screen, selection, settingsPage, stage, tab, toast, update, type Tab } from '../store';
import { Button, Field } from './bits';
import { ChatPanel } from './ChatPanel';
import { CheckPanel } from './CheckPanel';
import { ExportPanel } from './ExportPanel';
import { HistoryPanel } from './HistoryPanel';
import { Hammer, History, Mark, MessageSquare, Printer, Rotate3d, Settings, Share, SlidersHorizontal, Weight, X } from './icons';
import { LoadPanel } from './LoadPanel';
import { MakePanel } from './MakePanel';
import { MovePanel } from './MovePanel';
import { SettingsDialog } from './Settings';
import { ShapePanel } from './ShapePanel';
import { Stage } from './Stage';
import { Start } from './Start';

type Tool = Exclude<Tab, '' | 'chat'>;
const TOOLS: { id: Tool; panel: ComponentType; icon: ComponentType<{ class?: string }> }[] = [
  { id: 'shape', panel: ShapePanel, icon: SlidersHorizontal },
  { id: 'check', panel: CheckPanel, icon: Printer },
  { id: 'move', panel: MovePanel, icon: Rotate3d },
  { id: 'load', panel: LoadPanel, icon: Weight },
  { id: 'make', panel: MakePanel, icon: Hammer },
  { id: 'log', panel: HistoryPanel, icon: History },
];
const EXPORT = { id: 'export' as const, panel: ExportPanel, icon: Share };
const toggle = (id: Tab) => (tab.value = tab.value === id ? '' : id);

function TopBar() {
  return (
    <header class="top">
      <button type="button" class="brand" title={t('nav.home')} aria-label={`${APP_NAME}: ${t('nav.home')}`} onClick={() => (screen.value = 'start')}><Mark /><span>{APP_NAME}</span></button>
      {project.value && <Field key={project.value.id} type="text" class="title" aria-label={t('top.rename')} value={project.value.name} maxLength={120} save={(v) => update({ name: v.trim() || t('project.untitled') })} />}
      <span class="gap" />
      <Button class="wide-only" kind="quiet" onClick={() => (chatOpen.value = !chatOpen.value)}><MessageSquare class="icon-svg" />{t(chatOpen.value ? 'nav.hideChat' : 'nav.showChat')}</Button>
      <Button class="icon" kind="quiet" aria-label={t('nav.settings')} title={t('nav.settings')} onClick={() => (settingsPage.value = 'ai')}><Settings class="icon-svg" /></Button>
      <Button kind="main" disabled={!model.value} aria-expanded={tab.value === 'export'} onClick={() => toggle('export')}><Share class="icon-svg" />{t('nav.export')}</Button>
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
  if (pickMode.value === 'none') stage.viewer?.markFaces([{ part, faces: [face], color: '#ff9a3d' }]);
}

export function App() {
  const [drag, setDrag] = useState(false);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (screen.value !== 'work' || settingsPage.value) return;
      if (e.key === 'Escape') {
        pickMode.value = 'none';
        selection.value = null;
        stage.viewer?.markFaces([]);
      }
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
      const tool = TOOLS[Number(e.key) - 1];
      if (tool) toggle(tool.id);
      else if (e.key === 'n' || e.key === 'p') stepFace(e.key === 'n' ? 1 : -1);
      else if (e.key === 'c' && model.value) {
        pickMode.value = 'comment';
        e.preventDefault();
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  const active = [...TOOLS, EXPORT].find((x) => x.id === tab.value);
  const work = screen.value === 'work', chat = tab.value === 'chat';
  const badge = { check: problemCount(), log: openComments.value.length } as Partial<Record<Tool, number>>;
  return (
    <div class={`app ${work ? 'work' : ''} ${active || chat ? 'has-tool' : ''} ${chat ? 'show-chat' : ''} ${chatOpen.value ? '' : 'no-chat'}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={(e) => { if (!e.relatedTarget) setDrag(false); }}
      onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer?.files[0]; if (f) void openFile(f); }}>
      {!work && <Start />}
      {/* The workbench stays mounted behind the start screen: the 3D view also draws the pictures that an AI asks for. */}
      <div class="bench" hidden={!work}>
        <TopBar />
        <aside class="chat-side" aria-label={t('nav.chat')}><ChatPanel /></aside>
        <main class="stage-wrap"><Stage /></main>
        {active && (
          <section class="tool-side" id="tool" role="tabpanel" aria-labelledby={`tool-${active.id}`}>
            <header><h2 id="tool-title">{t(`nav.${active.id}`)}</h2><Button class="icon" kind="quiet" aria-label={t('nav.closeTool', { tool: t(`nav.${active.id}`) })} onClick={() => (tab.value = '')}><X class="icon-svg" /></Button></header>
            <div class="tool-body"><active.panel /></div>
          </section>
        )}
        <nav class="rail" role="tablist" aria-orientation="vertical" aria-label={t('nav.tools')}>
          <button type="button" role="tab" class="chat" aria-selected={chat} onClick={() => toggle('chat')}><MessageSquare class="icon-svg" />{t('nav.chat')}</button>
          {TOOLS.map(({ id, icon: Icon }) => (
            <button key={id} type="button" role="tab" id={`tool-${id}`} aria-controls="tool" aria-selected={tab.value === id} class={id === 'log' ? 'last' : ''} onClick={() => toggle(id)}>
              <Icon class="icon-svg" />{t(`nav.${id}`)}{!!badge[id] && <span class="badge">{badge[id]}</span>}
            </button>
          ))}
        </nav>
      </div>
      {settingsPage.value && <SettingsDialog />}
      {toast.value && <div class={`toast ${toast.value.bad ? 'bad' : ''}`} role={toast.value.bad ? 'alert' : 'status'}>{toast.value.text}</div>}
      {drag && <div class="drop">{t('import.drop')}</div>}
    </div>
  );
}
