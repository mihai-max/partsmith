import { useEffect, useState } from 'preact/hooks';
import { n, t } from '../i18n';
import { applyCode, model, problem, project, selection, setValue, stage, update, applyValues } from '../store';
import { Button, Param, Section } from './bits';

export function ShapePanel() {
  const p = project.value, m = model.value;
  const [code, setCode] = useState(p?.code ?? '');
  useEffect(() => setCode(p?.code ?? ''), [p?.code, p?.id]);
  if (!p) return null;
  const e = problem.value;
  const groups = [...new Set(m?.params.map((x) => x.group ?? ''))];
  const dirty = code !== p.code;
  return (
    <div class="panel">
      {e && (
        <div class="alert" role="alert">
          <strong>{t('shape.problem')}</strong>
          <p>{e.line ? `${t('shape.line', { line: e.line })}: ` : ''}{e.message}</p>
          {m && <p class="hint">{t('shape.keptOld')}</p>}
        </div>
      )}
      <Section title={t('shape.sizes')} aside={!!m?.params.length && <Button kind="quiet" onClick={() => { update({ values: {} }); void applyValues('you'); }}>{t('shape.reset')}</Button>}>
        {m && !m.params.length && <p class="hint">{t('shape.noParams')}</p>}
        {groups.map((g) => (
          <fieldset key={g}>
            {g && <legend>{g}</legend>}
            {m!.params.filter((x) => (x.group ?? '') === g).map((d) => <Param key={d.key} def={d} value={p.values[d.key] ?? d.value} onChange={(v) => setValue(d.key, v)} />)}
          </fieldset>
        ))}
      </Section>
      {m && (
        <Section title={t('shape.parts')}>
          <ul class="parts">
            {m.parts.map((x, i) => (
              <li key={x.name}>
                <button type="button" aria-pressed={selection.value?.part === i} onClick={() => {
                  const on = selection.value?.part === i;
                  selection.value = on ? null : { part: i, face: 0, point: x.min, normal: [0, 0, 1] };
                  stage.viewer?.markFaces(on ? [] : [{ part: i, faces: [...new Set(x.mesh.faceOf)], color: '#f2b705' }]);
                }}>
                  <span class="chip" ref={(el) => { if (el) el.style.background = x.color; }} />
                  <span class="name">{x.name}</span>
                  <span class="num">{x.max.map((v, k) => n(v - x.min[k], 1)).join(' × ')}</span>
                  <span class="num soft">{t('shape.volume', { v: n(x.volume / 1000, 1) })}</span>
                </button>
              </li>
            ))}
          </ul>
          {!!m.warnings.length && <ul class="notes">{m.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        </Section>
      )}
      <details class="section code">
        <summary><h2>{t('shape.code')}</h2></summary>
        <p class="hint">{t('shape.codeHint')}</p>
        <textarea spellcheck={false} autocapitalize="off" aria-label={t('shape.code')} rows={18} value={code} onInput={(ev) => setCode(ev.currentTarget.value)} />
        <div class="row">
          <Button kind="main" disabled={!dirty} onClick={() => applyCode(code, 'you', t('shape.manual'))}>{t('shape.build')}</Button>
          <Button disabled={!dirty} onClick={() => { setCode(p.code); problem.value = null; }}>{t('shape.revert')}</Button>
        </div>
      </details>
    </div>
  );
}
