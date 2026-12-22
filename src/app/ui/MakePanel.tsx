import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { exportAndSave, type ExportFormat } from '../export';
import { model, say } from '../store';
import { GuideSection } from './GuideSection';
import { Button, Choice, Section, Switch } from './bits';

export function MakePanel() {
  const m = model.value;
  const [format, setFormat] = useState<ExportFormat>('3mf');
  const [which, setWhich] = useState('print');
  const [separate, setSeparate] = useState(false);
  const [plate, setPlate] = useState(true);
  const [working, setWorking] = useState(false);
  if (!m) return null;
  const printable = m.parts.map((p, i) => (p.process === 'print' ? i : -1)).filter((i) => i >= 0);
  const choice = which === 'print' && !printable.length ? 'all' : which;
  const parts = choice === 'all' ? m.parts.map((_, i) => i) : choice === 'print' ? printable : [Number(choice)].filter((i) => i < m.parts.length);
  const save = async () => {
    setWorking(true);
    try {
      const faceted = await exportAndSave({ format, parts, separate: format !== 'step' && separate, plate: format !== 'step' && choice !== 'all' && plate });
      if (faceted.length) say(t('make.faceted', { parts: faceted.join(', ') }));
    } catch (e) {
      say(t('make.exportFailed', { reason: (e as Error).message }), true);
    }
    setWorking(false);
  };
  return (
    <div class="panel">
      <Section title={t('make.files')}>
        <Choice label={t('make.format')} value={format} onChange={(v) => setFormat(v)} options={(['3mf', 'stl', 'step'] as const).map((v) => ({ value: v, label: v.toUpperCase() }))} />
        <p class="hint">{t(`make.about.${format}`)}</p>
        <Choice label={t('make.which')} value={choice} onChange={(v) => setWhich(v)} options={[
          ...(printable.length ? [{ value: 'print', label: t('make.printed') }] : []), { value: 'all', label: t('make.all') },
          ...(m.parts.length > 1 ? m.parts.map((p, i) => ({ value: String(i), label: p.name })) : []),
        ]} />
        {format !== 'step' && parts.length > 1 && <Switch label={t('make.separate')} value={separate} onChange={(v) => setSeparate(v)} />}
        {format !== 'step' && choice !== 'all' && <Switch label={t('make.plate')} hint={t('make.plateHint')} value={plate} onChange={(v) => setPlate(v)} />}
        <Button kind="main" disabled={working || !parts.length} onClick={save}>{working ? t('make.saving') : t('make.save', { format: format.toUpperCase() })}</Button>
      </Section>
      <GuideSection />
    </div>
  );
}
