import { useEffect, useRef, useState } from 'preact/hooks';
import { MATERIALS } from '../../core/materials';
import { faceTriangles } from '../../core/pick';
import { stopAnalysis } from '../analysis';
import { n, t, type Key } from '../i18n';
import { forceOf, goodFactor, load, loadBusy, loadError, loadKey, loadRun, paint, ramp, runLoad, scaleOf, startSettings, type LoadSettings, type Shown } from '../load';
import { model, pickMode, selection, stage } from '../store';
import { Button, Choice, Rule, Section } from './bits';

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
      <div class="rule-ends"><span>0</span><span>{n(top / 2, digits)}</span><span>{n(top, digits)} {unit}</span></div>
      {over && <div class="over"><span class="chip" />{t('load.over')}</div>}
    </div>
  );
}

const ERRORS = ['no-support', 'no-load', 'load-on-support', 'no-solution', 'no-volume'];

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
      const css = (x: string) => getComputedStyle(document.documentElement).getPropertyValue(x).trim();
      v.markFaces([...s.held.map((f) => ({ part: f.part, faces: [f.face], color: css('--blue') })), ...s.loaded.map((f) => ({ part: f.part, faces: [f.face], color: '#f2b705' }))]);
    }
    if (s.loaded.length) v.arrow(faceTriangles(m, s.loaded).centre, forceOf(m, s));
    else v.arrow(null);
  }, [s, run, shown, m]);
  useEffect(() => { if (run) stage.viewer?.setExaggeration(zoom); }, [zoom]);

  if (!m || !s) return null;
  const mat = MATERIALS.find((x) => x.id === s.material)!;
  const touched = [...new Set([...s.held, ...s.loaded].map((f) => f.part))];
  const whole = s.whole || touched.length > 1;
  const go = () => {
    pickMode.value = 'none';
    runLoad(s).then((r) => setZoom(goodFactor(r.result))).catch(() => {});
  };
  const faces = (kind: 'held' | 'loaded') => (
    <div class="faces">
      <span class={`chip ${kind}`} aria-hidden="true" />
      <span>{t(`load.${kind}`)} <span class="soft">{s[kind].length ? t('load.count', { n: s[kind].length }) : t('load.noneYet')}</span></span>
      {s[kind].length ? <Button kind="quiet" onClick={() => set({ [kind]: [] })}>{t('load.clear')}</Button> : <span />}
      <Button aria-pressed={mode === kind} aria-label={t(kind === 'held' ? 'load.pickHeld' : 'load.pickLoaded')} onClick={() => { pickMode.value = mode === kind ? 'none' : kind; selection.value = null; if (run) loadRun.value = null; }}>{mode === kind ? t('load.donePicking') : '+'}</Button>
    </div>
  );
  const r = run?.result;
  const factor = r ? 1 / Math.max(1e-6, r.worst.use) : 0;
  const verdict = factor >= 3 ? 'good' : factor >= 1.5 ? 'ok' : factor >= 1 ? 'close' : 'bad';
  const e = loadError.value;
  return (
    <div class="panel">
      {r && run && (
        <Section title={t('load.result')}>
          <p class={`verdict ${verdict}`} role="status">{t(`load.verdict.${verdict}`)}</p>
          <dl class="figures">
            <div><dt>{t('load.factor')}</dt><dd class="num">{factor > 99 ? '> 99' : n(factor, 1)}</dd></div>
            <div><dt>{t('load.maxLoad')}</dt><dd class="num">{n(factor * run.newton, factor * run.newton < 10 ? 1 : 0)} N</dd></div>
            <div><dt>{t('load.moves')}</dt><dd class="num">{n(r.maxShift, r.maxShift < 0.1 ? 3 : 2)} mm</dd></div>
            <div><dt>{t('load.peak')}</dt><dd class="num">{n(r.peak.stress, 1)} MPa</dd></div>
          </dl>
          <p>{t('load.where', { part: m.parts[run.parts[r.worst.body]].name, layer: r.worst.layer ? t('load.byLayer') : '' })}</p>
          <Choice label={t('load.show')} value={shown} onChange={(v) => setShown(v)} options={(['use', 'stress', 'shift'] as const).map((v) => ({ value: v, label: t(`load.${v}`) }))} />
          <Legend top={shown === 'use' ? scaleOf(r, shown) * 100 : scaleOf(r, shown)} unit={shown === 'stress' ? 'MPa' : shown === 'shift' ? 'mm' : '%'} digits={shown === 'shift' ? 3 : 1} over={shown !== 'shift' && r.worst.use >= 1} />
          <Rule id="exag" label={t('load.exaggerate')} value={zoom} min={0} max={Math.max(10, goodFactor(r) * 3)} step={1} unit={t('load.times')} onInput={(v) => setZoom(v)} />
          <ul class="notes">
            {r.edgeUse > r.worst.use * 1.15 && <li>{t('load.edge', { u: n(r.edgeUse * 100, 0) })}</li>}
            {r.across < 2.5 && <li>{t('load.coarse', { c: n(r.across, 1) })}</li>}
            <li>{t('load.agree', { d: n(run.agree, 0) })}</li>
            <li>{t('load.ignored')}</li>
          </ul>
        </Section>
      )}
      <Section title={t('load.setup')}>
        {faces('held')}
        {faces('loaded')}
        {(mode === 'held' || mode === 'loaded') && <p class="hint" role="status">{t('load.picking')}</p>}
        <Rule id="newton" label={t('load.force')} value={s.newton} min={1} max={1000} step={1} unit="N" onInput={(v) => set({ newton: v })} />
        <p class="hint">{t('load.kg', { kg: n(s.newton / 9.81, 1) })}</p>
        <Choice label={t('load.direction')} value={s.direction} onChange={(v) => set({ direction: v })} options={[
          ...(s.direction === 'free' && s.vector ? [{ value: 'free' as const, label: `(${s.vector.map((v) => n(v, 1)).join('; ')})` }] : []),
          ...(['down', 'up', 'left', 'right', 'front', 'back', 'press', 'pull'] as const).map((d) => ({ value: d, label: t(`load.dir.${d}`) })),
        ]} />
      </Section>
      <Section title={t('load.material')}>
        {m.parts.length > 1 && <Choice label={t('load.scope')} value={whole ? 'all' : 'one'} onChange={(v) => set({ whole: v === 'all' })} options={[...(touched.length > 1 ? [] : [{ value: 'one', label: t('load.one', { part: m.parts[touched[0] ?? 0].name }) }]), { value: 'all', label: t('load.all') }]} />}
        {!whole && <Choice label={t('load.material')} value={s.material} onChange={(v) => { const x = MATERIALS.find((q) => q.id === v)!; set({ material: v, layers: x.printed ? (s.layers === 'none' ? 'z' : s.layers) : 'none' }); }} options={MATERIALS.map((x) => ({ value: x.id, label: t(`materials.${x.id}` as Key) }))} />}
        {(whole || mat.printed) && <>
          <Rule id="infill" label={t('load.infill')} value={s.infill} min={5} max={100} step={5} unit="%" onInput={(v) => set({ infill: v })} />
          {s.infill < 100 && <Rule id="skin" label={t('load.walls')} value={s.skin} min={0.4} max={4} step={0.1} unit="mm" onInput={(v) => set({ skin: v })} />}
          <Choice label={t('load.layers')} value={s.layers} onChange={(v) => set({ layers: v })} options={(['z', 'best', 'x', 'y', 'none'] as const).map((v) => ({ value: v, label: t(`load.layer.${v}`) }))} />
        </>}
        <Choice label={t('load.detail')} value={s.detail} onChange={(v) => set({ detail: v })} options={(['quick', 'normal', 'fine'] as const).map((v) => ({ value: v, label: t(`load.${v}`) }))} />
        {loadBusy.value === null
          ? <Button kind="main" disabled={!s.held.length || !s.loaded.length} onClick={go}>{t('load.run')}</Button>
          : <div role="status"><p>{t('load.running', { p: Math.round(loadBusy.value * 100) })}</p><progress value={loadBusy.value} max={1} /><Button onClick={() => stopAnalysis()}>{t('load.stop')}</Button></div>}
        {e && loadBusy.value === null && <p class="alert" role="alert">{ERRORS.includes(e) ? t(`load.error.${e}` as Key) : e}</p>}
      </Section>
    </div>
  );
}
