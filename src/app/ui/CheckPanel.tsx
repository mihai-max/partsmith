import { useEffect } from 'preact/hooks';
import type { PartCheck } from '../../core/checks';
import { bedOf, PRINTERS } from '../../core/printers';
import type { Vec3 } from '../../shared/types';
import { checkError, checking, checkKey, checks, checkSettings, runCheck } from '../analysis';
import { n, t } from '../i18n';
import { model, project, stage, update } from '../store';
import { Button, Choice, Rule, Section } from './bits';

export function direction(up: Vec3): string {
  const names: [Vec3, Parameters<typeof t>[0]][] = [[[0, 0, 1], 'check.dir.keep'], [[0, 0, -1], 'check.dir.flip'], [[1, 0, 0], 'check.dir.left'], [[-1, 0, 0], 'check.dir.right'], [[0, 1, 0], 'check.dir.front'], [[0, -1, 0], 'check.dir.back']];
  for (const [v, k] of names) if (v[0] * up[0] + v[1] * up[1] + v[2] * up[2] > 0.999) return t(k);
  return t('check.dir.slanted');
}

type Level = 'ok' | 'warn' | 'bad';
function Line(p: { level: Level; text: string; onShow?: () => void }) {
  return (
    <li class={`finding ${p.level}`}>
      <span class="mark" aria-label={t(`check.level.${p.level}`)}>{p.level === 'ok' ? '✓' : p.level === 'warn' ? '!' : '✕'}</span>
      <span>{p.text}</span>
      {p.onShow && <Button kind="quiet" onClick={p.onShow}>{t('check.show')}</Button>}
    </li>
  );
}

function PartFindings({ c, i }: { c: PartCheck; i: number }) {
  const s = checkSettings.value;
  const show = (faces: number[], color: string) => stage.viewer?.markFaces([{ part: i, faces, color }]);
  const thin = c.wall && c.wall.min < s.minWall - 0.01 && c.wall.share > 0.0005;
  const o = c.best;
  return (
    <details class="part-check" open>
      <summary><h3>{c.name}</h3></summary>
      <ul>
        <Line level={c.closed ? 'ok' : 'bad'} text={c.closed ? t('check.closed') : t('check.open', { count: c.openEdges })} />
        {c.wall && <Line level={thin ? (c.wall.share > 0.02 ? 'bad' : 'warn') : 'ok'} text={t(thin ? 'check.thin' : 'check.wall', { min: n(c.wall.min, 2), limit: n(s.minWall, 2) })} onShow={thin && c.wall.faces.length ? () => show(c.wall!.faces, '#d0342c') : undefined} />}
        <Line level={o.fits ? 'ok' : 'bad'} text={t(o.fits ? 'check.fits' : 'check.tooBig', { size: o.size.map((v) => n(v, 0)).join(' × ') })} />
        <Line level="ok" text={t('check.orientation', { how: direction(o.up) })} />
        <Line level={o.overhang < 5 ? 'ok' : 'warn'} text={o.overhang < 5 ? t('check.noSupport') : t('check.support', { area: n(o.overhang / 100, 1) })} onShow={o.overhang >= 5 ? () => show(c.overhangFaces, '#f2b705') : undefined} />
      </ul>
    </details>
  );
}

export function CheckPanel() {
  const p = project.value, m = model.value;
  const key = checkKey();
  useEffect(() => {
    if (!m) return;
    const id = setTimeout(() => runCheck().catch(() => {}), 250);
    return () => clearTimeout(id);
  }, [key, !!m]);
  useEffect(() => () => stage.viewer?.markFaces([]), []);
  if (!p || !m) return null;
  const custom = p.printer.startsWith('custom:');
  const bed = bedOf(p.printer);
  const s = checkSettings.value;
  const r = checks.value?.key === key ? checks.value.result : null;
  const shown = r?.parts.map((c, i) => ({ c, i })).filter(({ c }) => c.process === 'print') ?? [];
  const collisions = r?.pairs.filter((x) => x.overlap > 0.5) ?? [];
  const tight = r?.pairs.filter((x) => x.moving && x.overlap <= 0.5 && x.gap < s.minGap - 0.005) ?? [];
  const markPair = (a: string, b: string) => stage.viewer?.markFaces([a, b].map((name, k) => {
    const part = m.parts.findIndex((x) => x.name === name);
    return { part, faces: [...new Set(m.parts[part].mesh.faceOf)], color: k ? '#f2b705' : '#d0342c' };
  }));
  return (
    <div class="panel">
      <Section title={t('check.title')}>
        <Choice label={t('check.printer')} value={custom ? 'custom' : p.printer} onChange={(v) => update({ printer: v === 'custom' ? `custom:${bed.join('x')}` : v })}
          options={[...PRINTERS.map((x) => ({ value: x.id, label: x.label })), { value: 'custom', label: t('check.custom') }]} />
        {custom && <div class="row triple">{(['x', 'y', 'z'] as const).map((a, i) => (
          <label key={a}><span>{a.toUpperCase()}</span><input type="number" min={50} max={2000} value={bed[i]} onChange={(e) => { const b = [...bed]; b[i] = Math.min(2000, Math.max(50, Math.round(+e.currentTarget.value || 50))); update({ printer: `custom:${b.join('x')}` }); }} /></label>
        ))}</div>}
        <Rule id="minwall" label={t('check.minWall')} value={s.minWall} min={0.4} max={4} step={0.1} unit="mm" onInput={(v) => (checkSettings.value = { ...s, minWall: v })} />
        <Rule id="mingap" label={t('check.minGap')} value={s.minGap} min={0} max={1} step={0.05} unit="mm" onInput={(v) => (checkSettings.value = { ...s, minGap: v })} />
        <Rule id="overhang" label={t('check.overhang')} value={s.overhangDeg} min={30} max={70} step={1} unit="°" onInput={(v) => (checkSettings.value = { ...s, overhangDeg: v })} />
      </Section>
      {checking.value && <p class="working" role="status"><span class="spin" />{t('check.running')}</p>}
      {checkError.value && !checking.value && <div class="alert" role="alert"><p>{checkError.value}</p><Button onClick={() => runCheck().catch(() => {})}>{t('check.again')}</Button></div>}
      {r && m.parts.length > 1 && (
        <Section title={t('check.together')}>
          <ul>
            {!collisions.length && <Line level="ok" text={t('check.noOverlap')} />}
            {collisions.map((x) => <Line key={x.a + x.b} level="bad" text={t('check.overlap', { a: x.a, b: x.b, v: n(x.overlap, 1) })} onShow={() => markPair(x.a, x.b)} />)}
            {tight.map((x) => <Line key={x.a + x.b} level="warn" text={t(x.gap < 0.005 ? 'check.touch' : 'check.tight', { a: x.a, b: x.b, gap: n(x.gap, 2), limit: n(s.minGap, 2) })} onShow={() => markPair(x.a, x.b)} />)}
            {!tight.length && r.pairs.some((x) => x.moving) && <Line level="ok" text={t('check.play', { gap: n(Math.min(...r.pairs.filter((x) => x.moving).map((x) => x.gap)), 2) })} />}
            {r.sweep.map((h) => <Line key={h.joint + h.a + h.b} level="bad" text={t('check.hits', { joint: h.joint, a: h.a, b: h.b, at: `${n(h.at, 0)}${m.joints.find((j) => j.name === h.joint)?.type === 'slide' ? ' mm' : '°'}` })} onShow={() => markPair(h.a, h.b)} />)}
            {!!r.swept.length && !r.sweep.length && <Line level="ok" text={t('check.sweepOk')} />}
          </ul>
        </Section>
      )}
      {!!shown.length && <Section title={t('check.parts')}>{shown.map(({ c, i }) => <PartFindings key={c.name} c={c} i={i} />)}</Section>}
      {r && !shown.length && <p class="hint">{t('check.nothingPrinted')}</p>}
    </div>
  );
}
