import { useEffect, useState } from 'preact/hooks';
import { groupParts } from '../../core/guide';
import { checking, checks, runCheck } from '../analysis';
import { howTo, savePdf, saveSvg, showStep, steps } from '../guide';
import { n, t } from '../i18n';
import { model, revision, say } from '../store';
import { Button, Choice, Section } from './bits';

export function GuideSection() {
  const m = model.value, rev = revision.value;
  const [k, setK] = useState<number | null>(null);
  const [page, setPage] = useState<'a4' | 'letter'>('a4');
  const [working, setWorking] = useState('');
  const [lift, setLift] = useState(1);
  useEffect(() => {
    setK(null);
    if (m?.parts.some((p) => p.process === 'print')) runCheck().catch(() => {});
    return () => { if (model.value) showStep(model.value, null); };
  }, [rev, !!m]);
  useEffect(() => { if (m) showStep(m, k, lift); }, [k, lift]);
  void checks.value, checking.value;
  if (!m) return null;
  const list = steps(m), cut = groupParts(m).filter((g) => g.first.process === 'cut');
  const go = (id: string, fn: () => Promise<void>) => {
    setWorking(id);
    setK(null);
    fn().catch((e) => say(t('make.exportFailed', { reason: (e as Error).message }), true)).finally(() => setWorking(''));
  };
  // The new parts glide into place, which shows where they come from.
  const place = () => {
    const t0 = performance.now();
    const tick = () => { const f = Math.min(1, (performance.now() - t0) / 700); setLift(1 - f); if (f < 1) requestAnimationFrame(tick); };
    tick();
  };
  const step = (v: number | null) => { setLift(1); setK(v); };
  const s = k === null ? null : list[k];
  return (
    <>
      <Section title={t('make.guide.title')}>
        <Choice label={t('make.guide.paper')} value={page} onChange={(v) => setPage(v)} options={[{ value: 'a4', label: 'A4' }, { value: 'letter', label: 'Letter' }]} />
        <div class="row">
          <Button kind="main" disabled={!!working} onClick={() => go('guide', () => savePdf(page, 'guide'))}>{working === 'guide' ? t('make.saving') : t('make.guide.savePdf')}</Button>
          {!!cut.length && <Button disabled={!!working} onClick={() => go('templates', () => savePdf(page, 'templates'))}>{working === 'templates' ? t('make.saving') : t('make.guide.saveTemplates')}</Button>}
        </div>
        {!!cut.length && <p class="hint">{t('make.guide.printHint')}</p>}
      </Section>
      <Section title={t('make.guide.steps')}>
        {s ? (
          <div class="step">
            <h3>{k! + 1}. {s.title}</h3>
            {s.text && <p>{s.text}</p>}
            <div class="row">
              <Button disabled={!k} onClick={() => step(k! - 1)}>{t('make.guide.back')}</Button>
              {!!s.parts.length && <Button onClick={place}>{t('make.guide.fit')}</Button>}
              <Button kind="main" onClick={() => step(k! + 1 < list.length ? k! + 1 : null)}>{k! + 1 < list.length ? t('make.guide.next') : t('make.guide.finish')}</Button>
            </div>
          </div>
        ) : <Button onClick={() => step(0)}>{t('make.guide.start', { count: list.length })}</Button>}
      </Section>
      <Section title={t('make.guide.parts')}>
        <ul class="bom">
          {groupParts(m).map((g) => (
            <li key={g.parts[0]}>
              <strong>{g.parts.length} × {g.parts.length > 1 ? g.parts.map((i) => m.parts[i].name).join(', ') : g.first.name}</strong>
              <span class="num soft">{g.first.max.map((v, i) => n(v - g.first.min[i], 1)).join(' × ')} mm{g.first.material ? `, ${g.first.material}` : ''}</span>
              <p>{howTo(m, g.parts[0])}</p>
              {g.first.process === 'cut' && <Button kind="quiet" onClick={() => go('svg', () => saveSvg(g.first))}>{t('make.guide.saveSvg')}</Button>}
            </li>
          ))}
          {m.buy.map((b) => <li key={b.name}><strong>{b.qty} × {b.name}</strong>{b.note && <p>{b.note}</p>}</li>)}
        </ul>
      </Section>
    </>
  );
}
