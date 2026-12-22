import { useEffect, useRef, useState } from 'preact/hooks';
import { isMove, withGears } from '../../core/kinematics';
import type { Trace } from '../../core/motion';
import { n, t } from '../i18n';
import { defaults, frame, motionKey, play, playing, pose, rest, run, runError, running, settings, showFrame, simulate, stop, type MotionSettings } from '../motion';
import { model } from '../store';
import { Button, Choice, Rule, Section, Switch } from './bits';
import { CircleAlert, Pause, Play } from './icons';

const W = 300, H = 64;
/** One small chart per joint, each with its own scale. The cursor line follows the playback and can be dragged. */
function TraceChart({ trace, fps }: { trace: Trace; fps: number }) {
  const v = trace.values;
  let lo = Math.min(0, ...v), hi = Math.max(0, ...v);
  if (hi - lo < 1e-3) (lo -= 1), (hi += 1);
  const x = (i: number) => (i / (v.length - 1)) * W, y = (a: number) => H - 4 - ((a - lo) / (hi - lo)) * (H - 8);
  const step = Math.max(1, Math.floor(v.length / 200));
  let d = '';
  for (let i = 0; i < v.length; i += step) d += `${d ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v[i]).toFixed(1)}`;
  const at = Math.min(frame.value, v.length - 1);
  const seek = (e: PointerEvent) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    stop();
    showFrame(((e.clientX - r.left) / r.width) * (v.length - 1));
  };
  return (
    <figure class="trace">
      <figcaption><span>{trace.joint}</span><span class="num">{n(v[at], 1)} {trace.unit}</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); seek(e); }} onPointerMove={(e) => e.buttons && seek(e)}>
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} class="base" />
        <path d={d} />
        <line x1={x(at)} x2={x(at)} y1="0" y2={H} class="cursor" />
      </svg>
      <div class="ends num"><span>{n(lo, 0)} … {n(hi, 0)} {trace.unit}</span><span>{n(at / fps, 2)} s</span></div>
    </figure>
  );
}

export function MovePanel() {
  const m = model.value;
  const key = motionKey();
  const [hand, setHand] = useState<Record<string, number>>({});
  useEffect(() => {
    settings.value = m ? defaults(m) : null;
    setHand({});
    rest();
    return rest;
  }, [key]);
  const s = settings.value;
  if (!m || !s) return null;
  const set = (c: Partial<MotionSettings>) => (settings.value = { ...s, ...c });
  const driven = new Set(m.joints.flatMap((j) => (j.type === 'gear' ? [j.driven] : [])));
  const moves = m.joints.filter(isMove);
  const r = run.value?.key === key ? run.value.result : null;
  const results = useRef<HTMLDivElement>(null);
  const go = () => simulate(s).then(() => {
    frame.value = 0;
    play();
    requestAnimationFrame(() => results.current?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  }).catch(() => {});
  const byHand = (name: string, v: number) => {
    const next = { ...hand, [name]: v };
    setHand(next);
    stop();
    pose(next);
  };
  const findings = r ? [
    r.unstable ? t('move.unstable') : '',
    !r.unstable && r.tilt > 35 ? t('move.falls', { a: n(r.tilt, 0) }) : '',
    !r.unstable && Math.hypot(r.travel[0], r.travel[1]) > 3 ? t('move.travels', { d: n(Math.hypot(r.travel[0], r.travel[1]), 0) }) : '',
    ...r.touches.slice(0, 6).map((x) => t('move.touch', { a: x.a, b: x.b, s: n(x.at, 1) })),
  ].filter(Boolean) : [];
  const own = moves.filter((j) => !driven.has(j.name));
  return (
    <div class="panel">
      {!!own.length && (
        <Section title={t('move.byHand')} aside={<Button kind="quiet" disabled={!Object.keys(hand).length && !frame.value} onClick={() => { setHand({}); rest(); }}>{t('move.reset')}</Button>}>
          {own.map((j) => (
            <Rule key={j.name} id={`h-${j.name}`} label={j.name} value={withGears(m.joints, hand)[j.name] ?? 0} min={j.range?.[0] ?? (j.type === 'hinge' ? -360 : -50)} max={j.range?.[1] ?? (j.type === 'hinge' ? 360 : 50)} step={1} unit={j.type === 'hinge' ? '°' : 'mm'} onInput={(v) => byHand(j.name, v)} />
          ))}
        </Section>
      )}
      <Section title={t('move.simulate')}>
        {!moves.length && <p class="hint">{t('move.noJoints')}</p>}
        <Switch label={t('move.gravity')} value={s.gravity} onChange={(v) => set({ gravity: v })} />
        <Switch label={t('move.hold')} hint={t('move.holdHint')} value={s.hold} onChange={(v) => set({ hold: v })} />
        {own.map((j) => {
          const c = s.motors[j.name] ?? { on: false, speed: 0 };
          return (
            <div key={j.name}>
              <Switch label={t('move.motor', { joint: j.name })} value={c.on} onChange={(on) => set({ motors: { ...s.motors, [j.name]: { ...c, on } } })} />
              {c.on && <div class="sub"><Rule id={`m-${j.name}`} label={t('move.speed')} value={c.speed} min={-200} max={200} step={1} unit={j.type === 'hinge' ? t('move.rpm') : 'mm/s'} onInput={(speed) => set({ motors: { ...s.motors, [j.name]: { ...c, speed } } })} /></div>}
            </div>
          );
        })}
        {!s.hold && <>
          <Switch label={t('move.push')} value={s.pushOn} onChange={(v) => set({ pushOn: v })} />
          {s.pushOn && <div class="sub">
            <Choice label={t('move.direction')} value={s.pushDir} onChange={(v) => set({ pushDir: v })} options={[{ value: '-x', label: t('move.dir.left') }, { value: '+x', label: t('move.dir.right') }, { value: '-y', label: t('move.dir.front') }, { value: '+y', label: t('move.dir.back') }]} />
            <Rule id="push" label={t('move.speed')} value={s.pushSpeed} min={20} max={1500} step={10} unit="mm/s" onInput={(v) => set({ pushSpeed: v })} />
          </div>}
          <Rule id="drop" label={t('move.drop')} value={s.drop} min={0} max={1000} step={10} unit="mm" onInput={(v) => set({ drop: v })} />
        </>}
        <Rule id="secs" label={t('move.seconds')} value={s.seconds} min={1} max={10} step={1} unit="s" onInput={(v) => set({ seconds: v })} />
        <div class="action"><Button kind="main" disabled={running.value} aria-busy={running.value} onClick={go}>{running.value ? <span class="spin" /> : <Play class="icon-svg" />}{running.value ? t('move.running') : t('move.run')}</Button></div>
        {runError.value && !running.value && <div class="alert" role="alert"><CircleAlert class="icon-svg" /><p>{t('move.failed', { reason: runError.value })}</p></div>}
      </Section>
      <div ref={results}>
        {r && (
          <Section title={t('move.result')}>
            <div class="player">
              <Button class="icon" aria-label={t(playing.value ? 'move.pause' : 'move.play')} title={t(playing.value ? 'move.pause' : 'move.play')} onClick={() => (playing.value ? stop() : play())}>{playing.value ? <Pause class="icon-svg" /> : <Play class="icon-svg" />}</Button>
              <input type="range" aria-label={t('move.time')} aria-valuetext={`${n(frame.value / r.fps, 2)} s`} min={0} max={r.frames - 1} value={frame.value} onInput={(e) => { stop(); showFrame(Number(e.currentTarget.value)); }} />
              <span class="num">{n(frame.value / r.fps, 2)} s</span>
            </div>
            {!!findings.length && <ul class="facts" role="status">{findings.map((f) => <li key={f}>{f}</li>)}</ul>}
            {r.traces.map((x) => <TraceChart key={x.joint} trace={x} fps={r.fps} />)}
            <p class="hint">{t('move.limits')}</p>
          </Section>
        )}
      </div>
    </div>
  );
}
