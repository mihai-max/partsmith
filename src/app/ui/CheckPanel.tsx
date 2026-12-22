import { useEffect, useState } from 'preact/hooks';
import { bedOf, PRINTERS } from '../../core/printers';
import type { Vec3 } from '../../shared/types';
import { checkError, checking, checkKey, checks, checkSettings, findings, runCheck, type Finding, type Level } from '../analysis';
import { n, t } from '../i18n';
import { busy, model, project, stage, update } from '../store';
import { Button, Choice, Fold, Rule, Section, token } from './bits';
import { CircleAlert, CircleCheck, TriangleAlert } from './icons';

export function direction(up: Vec3): string {
  const names: [Vec3, Parameters<typeof t>[0]][] = [[[0, 0, 1], 'check.dir.keep'], [[0, 0, -1], 'check.dir.flip'], [[1, 0, 0], 'check.dir.left'], [[-1, 0, 0], 'check.dir.right'], [[0, 1, 0], 'check.dir.front'], [[0, -1, 0], 'check.dir.back']];
  for (const [v, k] of names) if (v[0] * up[0] + v[1] * up[1] + v[2] * up[2] > 0.999) return t(k);
  return t('check.dir.slanted');
}

export const LevelIcon = ({ level }: { level: Level }) => {
  const Icon = level === 'ok' ? CircleCheck : level === 'warn' ? TriangleAlert : CircleAlert;
  return <span class={`level ${level}`} role="img" aria-label={t(`check.level.${level}`)}><Icon class="icon-svg" /></span>;
};

function say(f: Finding): string {
  const s = checkSettings.value;
  switch (f.kind) {
    case 'open': return t('check.open', { count: f.edges });
    case 'thin': case 'wall': return t(`check.${f.kind}`, { min: n(f.min, 2), limit: n(s.minWall, 2) });
    case 'fits': case 'tooBig': return t(`check.${f.kind}`, { size: f.size.map((v) => n(v, 0)).join(' × ') });
    case 'support': return t('check.overhangs', { area: n(f.area / 100, 1) });
    case 'overlap': return t('check.overlap', { a: f.a, b: f.b, v: n(f.volume, 1) });
    case 'tight': case 'touch': return t(`check.${f.kind}`, { a: f.a, b: f.b, gap: n(f.gap, 2), limit: n(s.minGap, 2) });
    case 'hits': return t('check.hits', { joint: f.joint, a: f.a, b: f.b, at: `${n(f.at, 0)}${model.value?.joints.find((j) => j.name === f.joint)?.type === 'slide' ? ' mm' : '°'}` });
    case 'play': return t('check.play', { gap: n(f.gap, 2) });
    default: return t(`check.${f.kind}`);
  }
}

/** What to colour on the model, if a finding has a place. */
function marksOf(f: Finding): Parameters<NonNullable<typeof stage.viewer>['markFaces']>[0] {
  const parts = model.value?.parts ?? [], all = (part: number) => [...new Set(parts[part].mesh.faceOf)];
  if (f.kind === 'thin' || f.kind === 'support') return f.faces.length ? [{ part: f.part, faces: f.faces, color: token(f.kind === 'thin' ? '--bad' : '--tag') }] : [];
  if (f.kind === 'open' || f.kind === 'tooBig') return [{ part: f.part, faces: all(f.part), color: token('--bad') }];
  if ('a' in f) return [f.a, f.b].map((name, k) => ({ name: parts.findIndex((x) => x.name === name), color: token(k ? '--tag' : '--bad') })).filter((x) => x.name >= 0).map((x) => ({ part: x.name, faces: all(x.name), color: x.color }));
  return [];
}

export function CheckPanel() {
  const p = project.value, m = model.value;
  const key = checkKey(), building = !!busy.value; // the shape on screen is about to be replaced
  const [shown, setShown] = useState(-1);
  useEffect(() => {
    setShown(-1);
    stage.viewer?.markFaces([]);
    if (!m || building) return;
    const id = setTimeout(() => runCheck().catch(() => {}), 250);
    return () => clearTimeout(id);
  }, [key, !!m, building]);
  useEffect(() => () => stage.viewer?.markFaces([]), []);
  if (!p || !m) return null;
  const custom = p.printer.startsWith('custom:');
  const bed = bedOf(p.printer);
  const s = checkSettings.value;
  const r = !building && checks.value?.key === key ? checks.value.result : null;
  const list = r ? findings(r) : [];
  const open = list.filter((f) => f.level !== 'ok'), fine = list.filter((f) => f.level === 'ok');
  const bad = open.filter((f) => f.level === 'bad').length, look = open.length - bad;
  const printed = r?.parts.filter((c) => c.process === 'print') ?? [];
  const level: Level = bad ? 'bad' : 'ok';
  const lay = new Map<string, string[]>();
  for (const c of printed) lay.set(direction(c.best.up), [...(lay.get(direction(c.best.up)) ?? []), c.name]);
  const text = (f: Finding) => ('name' in f ? <><strong>{f.name}</strong> {say(f)}</> : say(f));
  return (
    <div class="panel">
      <Section>
        <div role="status">
          {r ? (
            <div class={`verdict ${bad ? 'bad' : printed.length ? 'good' : ''}`}>
              {(!!bad || !!printed.length) && <LevelIcon level={level} />}
              <p><strong>{bad ? t(bad === 1 ? 'check.oneProblem' : 'check.problems', { count: bad }) : printed.length ? t('check.ready') : t('check.nothingPrinted')}</strong>
                {!!look && <span>{t(look === 1 ? 'check.oneLook' : 'check.look', { count: look })}</span>}</p>
            </div>
          ) : !checkError.value || checking.value ? <p class="verdict working"><span class="spin" />{t('check.running')}</p> : null}
        </div>
        {checkError.value && !checking.value && !r && <div class="alert" role="alert"><CircleAlert class="icon-svg" /><div><p>{t('check.failed', { reason: checkError.value })}</p><Button onClick={() => runCheck().catch(() => {})}>{t('check.again')}</Button></div></div>}
        {!!open.length && (
          <ul class="findings">
            {open.map((f, i) => {
              const marks = marksOf(f);
              return (
                <li key={i} class="finding">
                  <LevelIcon level={f.level} />
                  <span>{text(f)}</span>
                  {!!marks.length && <Button aria-pressed={shown === i} onClick={() => { setShown(shown === i ? -1 : i); stage.viewer?.markFaces(shown === i ? [] : marks); }}>{t('check.show')}</Button>}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      {!!fine.length && (
        <Fold title={t('check.fine')} note={fine.length} class="fine">
          <ul>{fine.filter((f) => !('name' in f)).map((f) => <li key={f.kind}>{say(f)}</li>)}</ul>
          {printed.map((c) => {
            const own = fine.filter((f) => 'name' in f && f.name === c.name);
            return !!own.length && <div key={c.name} class="part-check"><h3>{c.name}</h3><ul>{own.map((f) => <li key={f.kind}>{say(f)}</li>)}</ul></div>;
          })}
        </Fold>
      )}
      {!!lay.size && (
        <Section title={t('check.lay')}>
          <dl class="pairs">{[...lay].map(([how, names]) => <div key={how}><dt>{how}</dt><dd>{names.join(', ')}</dd></div>)}</dl>
          <p class="hint">{t('check.layHint')}</p>
        </Section>
      )}
      <Section title={t('check.limits')}>
        <div class="stacked"><Choice label={t('check.printer')} value={custom ? 'custom' : p.printer} onChange={(v) => update({ printer: v === 'custom' ? `custom:${bed.join('x')}` : v })}
          options={[...PRINTERS.map((x) => ({ value: x.id, label: x.label })), { value: 'custom', label: t('check.custom') }]} /></div>
        {custom && <div class="triple">{(['x', 'y', 'z'] as const).map((a, i) => (
          <label key={a}><span>{a.toUpperCase()}</span><input type="number" min={50} max={2000} value={bed[i]} onChange={(e) => { const b = [...bed]; b[i] = Math.min(2000, Math.max(50, Math.round(+e.currentTarget.value || 50))); update({ printer: `custom:${b.join('x')}` }); }} /></label>
        ))}<span class="unit">mm</span></div>}
        <Rule id="minwall" label={t('check.minWall')} value={s.minWall} min={0.4} max={4} step={0.1} unit="mm" onInput={(v) => (checkSettings.value = { ...s, minWall: v })} />
        <Rule id="mingap" label={t('check.minGap')} value={s.minGap} min={0} max={1} step={0.05} unit="mm" onInput={(v) => (checkSettings.value = { ...s, minGap: v })} />
        <Rule id="overhang" label={t('check.overhang')} value={s.overhangDeg} min={30} max={70} step={1} unit="°" onInput={(v) => (checkSettings.value = { ...s, overhangDeg: v })} />
      </Section>
    </div>
  );
}
