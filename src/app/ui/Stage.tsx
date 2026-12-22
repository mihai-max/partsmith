import { useEffect, useRef, useState } from 'preact/hooks';
import type { Vec3 } from '../../shared/types';
import { n, t } from '../i18n';
import { addComment, busy, changeComment, explode, model, openComments, pickMode, problem, project, screen, selection, stage, tab } from '../store';
import { Viewer, type ViewName } from '../viewer';
import { Button } from './bits';
import { Box, Check, Maximize, MessageSquarePlus, Ruler } from './icons';

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export function applyViewerColors(): void {
  stage.viewer?.setColors({ desk: css('--desk'), mat: css('--mat'), print: css('--mat-print'), edge: css('--edge') });
}

/** Overall sizes as drafting dimension lines, drawn over the canvas. */
function drawDimensions(svg: SVGSVGElement, v: Viewer): void {
  const b = v.bounds;
  if (!b) return svg.replaceChildren();
  const { min, max } = b;
  const gap = Math.hypot(...max.map((x, i) => x - min[i])) * 0.05;
  const dir = v.cameraDirection;
  const front = dir[1] > 0 ? min[1] : max[1];
  const near = dir[0] > 0 ? min[0] : max[0], far = dir[0] > 0 ? max[0] : min[0];
  const fy = dir[1] > 0 ? -gap : gap, sx = dir[0] > 0 ? gap : -gap;
  const rows: { a: Vec3; b: Vec3; len: number }[] = [
    { a: [min[0], front + fy, min[2]], b: [max[0], front + fy, min[2]], len: max[0] - min[0] },
    { a: [near - sx, min[1], min[2]], b: [near - sx, max[1], min[2]], len: max[1] - min[1] },
    { a: [far + sx, front, min[2]], b: [far + sx, front, max[2]], len: max[2] - min[2] },
  ];
  const ns = 'http://www.w3.org/2000/svg';
  const out: SVGElement[] = [];
  for (const r of rows) {
    const p = v.project(r.a), q = v.project(r.b);
    if (!p || !q) continue;
    const dx = q.x - p.x, dy = q.y - p.y, l = Math.hypot(dx, dy);
    if (l < 34) continue;
    const nx = (-dy / l) * 5, ny = (dx / l) * 5;
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', `M${p.x} ${p.y}L${q.x} ${q.y}M${p.x - nx} ${p.y - ny}L${p.x + nx} ${p.y + ny}M${q.x - nx} ${q.y - ny}L${q.x + nx} ${q.y + ny}`);
    const label = document.createElementNS(ns, 'text');
    label.setAttribute('x', String((p.x + q.x) / 2));
    label.setAttribute('y', String((p.y + q.y) / 2));
    label.textContent = n(r.len, 1);
    out.push(path, path.cloneNode() as SVGPathElement, label);
  }
  svg.replaceChildren(...out);
}

const focusOnce = (el: HTMLElement | null) => {
  if (el && !el.dataset.seen) {
    el.dataset.seen = '1';
    el.focus();
  }
};

export function Stage() {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const dims = useRef<SVGSVGElement>(null);
  const pins = useRef<HTMLDivElement>(null);
  const [showDims, setShowDims] = useState(true);
  const [draft, setDraft] = useState('');
  const [shown, setShown] = useState('');
  const [noGl, setNoGl] = useState(false);
  const showDimsRef = useRef(showDims);
  showDimsRef.current = showDims;

  useEffect(() => {
    let v: Viewer;
    try {
      v = new Viewer(canvas.current!);
    } catch {
      setNoGl(true);
      return;
    }
    stage.viewer = v;
    applyViewerColors();
    if (model.value) {
      v.faceOf = model.value.parts.map((p) => p.mesh.faceOf);
      v.partColors = model.value.parts.map((p) => p.color);
      v.setModel(model.value, false);
    }
    v.onPick = (p) => {
      selection.value = p;
      if (p && pickMode.value === 'comment') setDraft('');
    };
    v.onFrame = () => {
      if (showDimsRef.current && explode.value === 0 && tab.value !== 'move') drawDimensions(dims.current!, v);
      else dims.current!.replaceChildren();
      for (const el of pins.current!.querySelectorAll<HTMLElement>('[data-at]')) {
        const [x, y, z, part] = el.dataset.at!.split(',').map(Number);
        const s = v.project([x, y, z], part >= 0 ? part : undefined);
        el.hidden = !s;
        if (s) el.style.transform = `translate(${s.x}px, ${s.y}px)`;
      }
    };
  }, []);

  useEffect(() => { stage.viewer?.invalidate(); });
  const m = model.value;
  const sel = selection.value;
  const commenting = pickMode.value === 'comment';
  useEffect(() => {
    if (commenting) stage.viewer?.markFaces(sel ? [{ part: sel.part, faces: [sel.face], color: '#ff9a3d' }] : []);
  }, [sel, commenting, m]);
  const stop = () => {
    pickMode.value = 'none';
    selection.value = null;
    stage.viewer?.markFaces([]);
  };
  const partIndex = (name: string) => m?.parts.findIndex((p) => p.name === name) ?? -1;
  const view = (name: ViewName) => stage.viewer?.view(name);

  return (
    <div class={`stage ${commenting ? 'commenting' : ''}`} ref={host}>
      <canvas ref={canvas} tabIndex={0} role="application" aria-label={t('stage.label')} />
      <svg ref={dims} class="dims" aria-hidden="true" />
      <div class="pins" ref={pins}>
        {m && openComments.value.map((c, i) => (
          <button key={c.id} class="pin" type="button" data-at={[...c.point, partIndex(c.part)].join()} title={c.text} onClick={() => { stop(); setShown(shown === c.id ? '' : c.id); }} aria-expanded={shown === c.id} aria-label={`${t('stage.comment')} ${i + 1}: ${c.text}`}>{i + 1}</button>
        ))}
        {m && openComments.value.filter((c) => c.id === shown).map((c) => (
          <div key={`card-${c.id}`} class="pin-card" data-at={[...c.point, partIndex(c.part)].join()}>
            <label><span>{c.part}</span><textarea rows={3} value={c.text} onChange={(e) => e.currentTarget.value.trim() && changeComment(c.id, { text: e.currentTarget.value.trim() })} /></label>
            <div class="row"><Button onClick={() => { changeComment(c.id, { status: 'done' }); setShown(''); }}><Check class="icon-svg" />{t('log.done')}</Button><Button kind="danger" onClick={() => { changeComment(c.id, null); setShown(''); }}>{t('log.remove')}</Button></div>
          </div>
        ))}
        {commenting && sel && m && (
          <form class="pin-card" data-at={[...sel.point, sel.part].join()} onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim()) return;
            addComment(sel, draft.trim());
            setDraft('');
            stop();
          }}>
            <label>
              <span>{t('stage.commentHere', { part: m.parts[sel.part].name })}</span>
              <textarea rows={3} value={draft} placeholder={t('stage.commentText')} ref={focusOnce} onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') stop(); if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) e.currentTarget.form!.requestSubmit(); }} />
            </label>
            <div class="row"><button type="submit" class="btn main" disabled={!draft.trim()}>{t('stage.pin')}</button><Button onClick={stop}>{t('stage.cancel')}</Button></div>
          </form>
        )}
      </div>

      {noGl && <div class="notice bad">{t('error.webgl')}</div>}
      {busy.value && <div class="notice" role="status"><span class="spin" />{busy.value === 'start' || !m ? t('stage.starting') : t('stage.building')}</div>}
      {commenting && !sel && !busy.value && <div class="notice">{t('stage.commentHint')} <Button kind="quiet" onClick={stop}>{t('stage.cancel')}</Button></div>}
      {!m && !busy.value && !problem.value && project.value && (
        <div class="empty">
          <h2>{t('stage.emptyTitle')}</h2>
          <p>{t('stage.emptyText')}</p>
          <div class="row"><Button onClick={() => (screen.value = 'start')}>{t('nav.home')}</Button></div>
        </div>
      )}

      {m && (
        <div class="stage-bar">
          <Button aria-pressed={commenting} title={t('stage.comment')} onClick={() => { setShown(''); if (commenting) stop(); else { pickMode.value = 'comment'; selection.value = null; } }}><MessageSquarePlus class="icon-svg" /><span class="word">{t('stage.comment')}</span></Button>
          <Button aria-pressed={showDims} title={t('stage.sizes')} onClick={() => setShowDims(!showDims)}><Ruler class="icon-svg" /><span class="word">{t('stage.sizes')}</span></Button>
          <hr />
          <Button aria-label={t('stage.iso')} title={t('stage.iso')} class="icon" onClick={() => view('iso')}><Box class="icon-svg" /></Button>
          {(['front', 'right', 'top'] as const).map((v) => <Button key={v} onClick={() => view(v)}>{t(`stage.${v}`)}</Button>)}
          <Button class="icon" aria-label={t('stage.fit')} title={t('stage.fit')} onClick={() => stage.viewer?.fit()}><Maximize class="icon-svg" /></Button>
          {m.parts.length > 1 && <hr />}
          {m.parts.length > 1 && (
            <label class="explode"><span>{t('stage.explode')}</span>
              <input type="range" min={0} max={1} step={0.02} value={explode.value} onInput={(e) => { explode.value = Number(e.currentTarget.value); stage.viewer?.setExplode(explode.value); }} />
            </label>
          )}
        </div>
      )}
    </div>
  );
}
