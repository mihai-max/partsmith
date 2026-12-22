import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { MATERIALS } from '../../core/materials';
import { faceTriangles } from '../../core/pick';
import { stopAnalysis } from '../analysis';
import { n, t, type Key } from '../i18n';
import { forceOf, goodFactor, load, loadBusy, loadError, loadKey, loadRun, OVER_CSS, paint, ramp, runLoad, scaleOf, startSettings, type LoadSettings, type Shown } from '../load';
import { model, pickMode, selection, stage } from '../store';
import { Button, Choice, Rule, Section, token } from './bits';
import { LevelIcon } from './CheckPanel';
import { Check, CircleAlert, Play, TriangleAlert } from './icons';

function Legend({ top, unit, digits, over }: { top: number; unit: string; digits: number; over: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!.getContext('2d')!;
    for (let x = 0; x < 256; x++) {
      c.fillStyle = `rgb(${ramp(x / 255).map(Math.round).join()})`;
      c.fillRect(x, 0, 1, 1);
    }
  }, []);
  return (
    <div class="legend">
      <canvas ref={ref} width={256} height={1} aria-hidden="true" />
      <div class="ends num"><span>0</span><span>{n(top / 2, digits)}</span><span>{n(top, digits)} {unit}</span></div>
      {over && <div class="over"><span class="chip" ref={(el) => { if (el) el.style.background = OVER_CSS; }} />{t('load.over')}</div>}
    </div>
  );
}

const ERRORS = ['no-support', 'no-load', 'load-on-support', 'no-solution', 'no-volume'];

/** One step of the way to a result. The number becomes a tick when the step is complete. */
function Step(p: { k: number; done: boolean; title: string; children: ComponentChildren }) {
  return (
    <li class={p.done ? 'done' : ''}>
      <span class="number" aria-hidden="true">{p.done ? <Check class="icon-svg" /> : p.k}</span>
      <h2>{p.title}<span class="sr">, {t(p.done ? 'load.stepDone' : 'load.stepOpen')}</span></h2>
      <div>{p.children}</div>
    </li>
  );
}

export function LoadPanel() {
  const m = model.value, key = loadKey();
  const [shown, setShown] = useState<Shown>('use');
  const [zoom, setZoom] = useState(0);
  useEffect(() => {
    load.value = m ? startSettings(m) : null;
    return () => {
      pickMode.value = 'none';
      stage.viewer?.showFields(null);
      stage.viewer?.markFaces([]);
      stage.viewer?.arrow(null);
    };
  }, [key]);
  const s = load.value;
  const top = useRef<HTMLDivElement>(null);
  const run = loadRun.value?.key === key ? loadRun.value : null;
  const set = (c: Partial<LoadSettings>) => {
    load.value = { ...load.value!, ...c };
    loadRun.value = null;
  };

  // A click on the model adds or removes a face while picking.
  const sel = selection.value, mode = pickMode.value;
  useEffect(() => {
    if (!sel || !s || (mode !== 'held' && mode !== 'loaded')) return;
    const list = s[mode], has = list.some((f) => f.part === sel.part && f.face === sel.face);
    const other = mode === 'held' ? 'loaded' : 'held';
    set({
      [mode]: has ? list.filter((f) => f.part !== sel.part || f.face !== sel.face) : [...list, { part: sel.part, face: sel.face }],
      [other]: s[other].filter((f) => f.part !== sel.part || f.face !== sel.face),
    });
    selection.value = null;
  }, [sel]);

  useEffect(() => {
    const v = stage.viewer;
    if (!v || !m || !s) return;
    if (run) {
      v.markFaces([]);
      paint(shown, zoom);
    } else {
      v.showFields(null);
      v.markFaces([...s.held.map((f) => ({ part: f.part, faces: [f.face], color: token('--accent') })), ...s.loaded.map((f) => ({ part: f.part, faces: [f.face], color: token('--tag') }))]);
    }
    if (s.loaded.length) v.arrow(faceTriangles(m, s.loaded).centre, forceOf(m, s), token('--tag'));
    else v.arrow(null);
  }, [s, run, shown, m]);
  useEffect(() => { if (run) stage.viewer?.setExaggeration(zoom); }, [zoom]);

  if (!m || !s) return null;
  const mat = MATERIALS.find((x) => x.id === s.material)!;
  const touched = [...new Set([...s.held, ...s.loaded].map((f) => f.part))];
  const whole = s.whole || touched.length > 1;
  const go = () => {
    pickMode.value = 'none';
    runLoad(s).then((r) => { setZoom(goodFactor(r.result)); requestAnimationFrame(() => top.current?.scrollIntoView({ block: 'start' })); }).catch(() => {});
  };
  const faces = (kind: 'held' | 'loaded') => {
    const picking = mode === kind;
    return (
      <>
        <div class="faces">
          <span class={`chip ${kind}`} aria-hidden="true" />
          <span class="count">{s[kind].length ? t(s[kind].length === 1 ? 'load.oneFace' : 'load.count', { n: s[kind].length }) : t('load.noneYet')}</span>
          {!!s[kind].length && <Button kind="quiet" onClick={() => set({ [kind]: [] })}>{t('load.clear')}</Button>}
          <Button kind={picking || (!s[kind].length && (kind === 'held' || !!s.held.length)) ? 'main' : undefined} aria-label={picking ? undefined : t(kind === 'held' ? 'load.pickHeld' : 'load.pickLoaded')} onClick={() => { pickMode.value = picking ? 'none' : kind; selection.value = null; if (run) loadRun.value = null; }}>{t(picking ? 'load.donePicking' : s[kind].length ? 'load.change' : 'load.pick')}</Button>
        </div>
        {picking && <p class="hint" role="status">{t('load.picking')}</p>}
      </>
    );
  };
  const r = run?.result;
  const factor = r ? 1 / Math.max(1e-6, r.worst.use) : 0;
  const verdict = factor >= 3 ? 'good' : factor >= 1.5 ? 'ok' : factor >= 1 ? 'close' : 'bad';
  const e = loadError.value;
  const material = whole ? t('load.own') : `${t(`materials.${mat.id}` as Key)}${mat.printed ? `, ${t('load.infillShort', { v: n(s.infill, 0) })}` : ''}`;
  const busy = loadBusy.value !== null;
  return (
    <div class="panel" ref={top}>
      {r && run && (
        <Section title={t('load.result')}>
          <p class={`verdict ${verdict}`} role="status"><LevelIcon level={verdict === 'good' ? 'ok' : verdict === 'ok' ? 'warn' : 'bad'} /><strong>{t(`load.verdict.${verdict}`)}</strong></p>
          <dl class="pairs figures">
            <div><dt>{t('load.factor')}</dt><dd class="num">{factor > 99 ? '> 99' : n(factor, 1)}</dd></div>
            <div><dt>{t('load.maxLoad')}</dt><dd class="num">{n(factor * run.newton, factor * run.newton < 10 ? 1 : 0)} N</dd></div>
            <div><dt>{t('load.moves')}</dt><dd class="num">{n(r.maxShift, r.maxShift < 0.1 ? 3 : 2)} mm</dd></div>
            <div><dt>{t('load.peak')}</dt><dd class="num">{n(r.peak.stress, 1)} MPa</dd></div>
          </dl>
          <p>{t('load.where', { part: m.parts[run.parts[r.worst.body]].name, layer: r.worst.layer ? t('load.byLayer') : '' })}</p>
          <Choice label={t('load.show')} value={shown} onChange={(v) => setShown(v)} options={(['use', 'stress', 'shift'] as const).map((v) => ({ value: v, label: t(`load.${v}`) }))} />
          <Legend top={shown === 'use' ? scaleOf(r, shown) * 100 : scaleOf(r, shown)} unit={shown === 'stress' ? 'MPa' : shown === 'shift' ? 'mm' : '%'} digits={shown === 'shift' ? 3 : 1} over={shown !== 'shift' && r.worst.use >= 1} />
          <Rule id="exag" label={t('load.exaggerate')} value={zoom} min={0} max={Math.max(10, goodFactor(r) * 3)} step={1} unit={t('load.times')} onInput={(v) => setZoom(v)} />
          {(r.edgeUse > r.worst.use * 1.15 || r.across < 2.5) && <div class="notes"><TriangleAlert class="icon-svg" /><ul>
            {r.edgeUse > r.worst.use * 1.15 && <li>{t('load.edge', { u: n(r.edgeUse * 100, 0) })}</li>}
            {r.across < 2.5 && <li>{t('load.coarse', { c: n(r.across, 1) })}</li>}
          </ul></div>}
          <p class="hint">{t('load.agree', { d: n(run.agree, 0) })} {t('load.ignored')}</p>
        </Section>
      )}
      <ol class="flow">
        <Step k={1} done={!!s.held.length} title={t('load.held')}>
          {!s.held.length && <p class="hint">{t('load.heldHint')}</p>}
          {faces('held')}
        </Step>
        <Step k={2} done={!!s.loaded.length && s.newton > 0} title={t('load.loaded')}>
          {!s.loaded.length && <p class="hint">{t('load.loadedHint')}</p>}
          {faces('loaded')}
          <Rule id="newton" label={t('load.force')} value={s.newton} min={1} max={1000} step={1} unit="N" onInput={(v) => set({ newton: v })} />
          <p class="hint">{t('load.kg', { kg: n(s.newton / 9.81, 1) })}</p>
          <Choice label={t('load.direction')} value={s.direction} onChange={(v) => set({ direction: v })} options={[
            ...(s.direction === 'free' && s.vector ? [{ value: 'free' as const, label: `(${s.vector.map((v) => n(v, 1)).join('; ')})` }] : []),
            ...(['down', 'up', 'left', 'right', 'front', 'back', 'press', 'pull'] as const).map((d) => ({ value: d, label: t(`load.dir.${d}`) })),
          ]} />
        </Step>
        <Step k={3} done title={t('load.material')}>
          <details class="more">
            <summary><span>{material}</span><span class="btn quiet">{t('load.change')}</span></summary>
            {m.parts.length > 1 && <div class="stacked"><Choice label={t('load.scope')} value={whole ? 'all' : 'one'} onChange={(v) => set({ whole: v === 'all' })} options={[...(touched.length > 1 ? [] : [{ value: 'one', label: t('load.one', { part: m.parts[touched[0] ?? 0].name }) }]), { value: 'all', label: t('load.all') }]} /></div>}
            {!whole && <Choice label={t('load.material')} value={s.material} onChange={(v) => { const x = MATERIALS.find((q) => q.id === v)!; set({ material: v, layers: x.printed ? (s.layers === 'none' ? 'z' : s.layers) : 'none' }); }} options={MATERIALS.map((x) => ({ value: x.id, label: t(`materials.${x.id}` as Key) }))} />}
            {(whole || mat.printed) && <>
              <Rule id="infill" label={t('load.infill')} value={s.infill} min={5} max={100} step={5} unit="%" onInput={(v) => set({ infill: v })} />
              {s.infill < 100 && <Rule id="skin" label={t('load.walls')} value={s.skin} min={0.4} max={4} step={0.1} unit="mm" onInput={(v) => set({ skin: v })} />}
              <div class="stacked"><Choice label={t('load.layers')} value={s.layers} onChange={(v) => set({ layers: v })} options={(['z', 'best', 'x', 'y', 'none'] as const).map((v) => ({ value: v, label: t(`load.layer.${v}`) }))} /></div>
            </>}
          </details>
        </Step>
      </ol>
      <section class="section">
        <Choice label={t('load.detail')} value={s.detail} onChange={(v) => set({ detail: v })} options={(['quick', 'normal', 'fine'] as const).map((v) => ({ value: v, label: t(`load.${v}`) }))} />
        {!busy
          ? <div class="action"><Button kind="main" disabled={!s.held.length || !s.loaded.length} onClick={go}><Play class="icon-svg" />{t('load.run')}</Button></div>
          : <div class="progress"><p role="status">{t('load.running')}</p><span class="num">{Math.round(loadBusy.value! * 100)} %</span><progress value={loadBusy.value!} max={1} aria-label={t('load.running')} /><Button onClick={() => stopAnalysis()}>{t('load.stop')}</Button></div>}
        {(!s.held.length || !s.loaded.length) && <p class="hint">{t('load.missing')}</p>}
        {e && !busy && <div class="alert" role="alert"><CircleAlert class="icon-svg" /><p>{ERRORS.includes(e) ? t(`load.error.${e}` as Key) : e === 'Stopped.' ? t('load.stopped') : e}</p></div>}
      </section>
    </div>
  );
}
