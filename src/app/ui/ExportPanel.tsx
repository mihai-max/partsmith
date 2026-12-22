import { useState } from 'preact/hooks';
import { PROJECT_EXT } from '../../config';
import { problemCount } from '../analysis';
import { exportAndSave, type ExportFormat } from '../export';
import { saveFile } from '../files';
import { t } from '../i18n';
import { packProject } from '../project';
import { model, project, say, tab } from '../store';
import { Button, Choice, Section, Switch } from './bits';
import { LevelIcon } from './CheckPanel';
import { Download, Save } from './icons';

export function ExportPanel() {
  const m = model.value;
  const [format, setFormat] = useState<ExportFormat>('3mf');
  const [which, setWhich] = useState('print');
  const [separate, setSeparate] = useState(false);
  const [plate, setPlate] = useState(true);
  const [working, setWorking] = useState(false);
  if (!m) return null;
  const printable = m.parts.map((p, i) => (p.process === 'print' ? i : -1)).filter((i) => i >= 0);
  const choice = (which === 'print' && !printable.length) || Number(which) >= m.parts.length ? 'all' : which;
  const parts = choice === 'all' ? m.parts.map((_, i) => i) : choice === 'print' ? printable : [Number(choice)];
  const problems = problemCount();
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
      <Section>
        <fieldset class="formats" aria-label={t('make.format')}>
          {(['3mf', 'stl', 'step'] as const).map((v) => (
            <label key={v}>
              <input type="radio" name="format" value={v} checked={format === v} onChange={() => setFormat(v)} />
              <span><strong>{v.toUpperCase()}</strong><small>{t(`make.about.${v}`)}</small></span>
            </label>
          ))}
        </fieldset>
        <Choice label={t('make.which')} value={choice} onChange={(v) => setWhich(v)} options={[
          ...(printable.length ? [{ value: 'print', label: t('make.printed') }] : []), { value: 'all', label: t('make.all') },
          ...(m.parts.length > 1 ? m.parts.map((p, i) => ({ value: String(i), label: p.name })) : []),
        ]} />
        {format !== 'step' && parts.length > 1 && <Switch label={t('make.separate')} value={separate} onChange={(v) => setSeparate(v)} />}
        {format !== 'step' && choice !== 'all' && <Switch label={t('make.plate')} hint={t('make.plateHint')} value={plate} onChange={(v) => setPlate(v)} />}
        {!!problems && <p class="finding"><LevelIcon level="bad" /><span>{t(problems === 1 ? 'check.oneProblem' : 'check.problems', { count: problems })}</span><Button onClick={() => (tab.value = 'check')}>{t('make.seeCheck')}</Button></p>}
        <div class="action"><Button kind="main" disabled={working || !parts.length} aria-busy={working} onClick={save}>{working ? <span class="spin" /> : <Download class="icon-svg" />}{working ? t('make.saving') : t('make.save', { format: format.toUpperCase() })}</Button></div>
      </Section>
      <Section title={t('make.project')}>
        <p class="hint">{t('make.projectHint')}</p>
        <Button onClick={() => saveFile(`${project.value!.name}${PROJECT_EXT}`, packProject(project.value!), 'application/zip')}><Save class="icon-svg" />{t('make.saveProject')}</Button>
      </Section>
    </div>
  );
}
