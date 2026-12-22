import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ParamValue } from '../../shared/types';
import { n, t } from '../i18n';
import { applyCode, applyValues, chatOpen, model, problem, project, selection, setValue, stage, tab, update } from '../store';
import { Button, Fold, Param, Section, token } from './bits';
import { CircleAlert, MessageSquare, RotateCcw, TriangleAlert } from './icons';

/** Opens the chat and puts the cursor into it. On a phone the chat takes the place of the open tool. */
function askInChat(): void {
  chatOpen.value = true;
  if (matchMedia('(max-width: 1100px)').matches) tab.value = matchMedia('(max-width: 760px)').matches ? 'chat' : '';
  setTimeout(() => document.querySelector<HTMLElement>('.chat-side textarea')?.focus(), 50);
}

export function ShapePanel() {
  const p = project.value, m = model.value;
  const [code, setCode] = useState(p?.code ?? '');
  useEffect(() => setCode(p?.code ?? ''), [p?.code, p?.id]);
  // Sizes count as changed against the last version that was a new model, not a set of sizes.
  const start = useMemo(() => p?.versions.findLast((v) => v.kind !== 'sizes' && v.code === p.code)?.values ?? {}, [p?.versions, p?.code]) as Record<string, ParamValue | undefined>;
  if (!p) return null;
  const e = problem.value;
  const groups = [...new Set(m?.params.map((x) => x.group ?? ''))];
  const dirty = code !== p.code;
  return (
    <div class="panel">
      {e && (
        <div class="alert" role="alert">
          <CircleAlert class="icon-svg" />
          <div>
            <strong>{t('shape.problem')}</strong>
            <p>{e.line ? `${t('shape.line', { line: e.line })}: ` : ''}{e.message}</p>
            {m && <p class="hint">{t('shape.keptOld')}</p>}
          </div>
        </div>
      )}
      {m && (
        <Section>
          {!m.params.length && <div class="blank"><p>{t('shape.noParams')}</p><Button onClick={askInChat}><MessageSquare class="icon-svg" />{t('shape.ask')}</Button></div>}
          {groups.map((g) => (
            <fieldset key={g}>
              {g && <legend>{g}</legend>}
              {m.params.filter((x) => (x.group ?? '') === g).map((d) => <Param key={d.key} def={d} value={p.values[d.key] ?? d.value} start={start[d.key]} onChange={(v) => setValue(d.key, v)} />)}
            </fieldset>
          ))}
          {!!m.params.length && <Button kind="quiet" class="flush" onClick={() => { update({ values: {} }); void applyValues('you'); }}><RotateCcw class="icon-svg" />{t('shape.reset')}</Button>}
        </Section>
      )}
      {m && (
        <Section title={t('shape.parts')}>
          <ul class="parts">
            {m.parts.map((x, i) => (
              <li key={x.name}>
                <button type="button" aria-pressed={selection.value?.part === i} onClick={() => {
                  const on = selection.value?.part === i;
                  selection.value = on ? null : { part: i, face: 0, point: x.min, normal: [0, 0, 1] };
                  stage.viewer?.markFaces(on ? [] : [{ part: i, faces: [...new Set(x.mesh.faceOf)], color: token('--tag') }]);
                }}>
                  <span class="chip" ref={(el) => { if (el) el.style.background = x.color; }} />
                  <span class="name">{x.name}</span>
                  <span class="num soft">{x.max.map((v, k) => n(v - x.min[k], 1)).join(' × ')} mm</span>
                  <span class="num soft">{t('shape.volume', { v: n(x.volume / 1000, 1) })}</span>
                </button>
              </li>
            ))}
          </ul>
          {!!m.warnings.length && <div class="notes"><TriangleAlert class="icon-svg" /><div><strong>{t('shape.warnings')}</strong><ul>{m.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div></div>}
        </Section>
      )}
      <Fold title={t('shape.code')} class="code">
        <p class="hint">{t('shape.codeHint')}</p>
        <textarea spellcheck={false} autocapitalize="off" aria-label={t('shape.code')} rows={18} value={code} onInput={(ev) => setCode(ev.currentTarget.value)} />
        <div class="row">
          <Button kind="main" disabled={!dirty} onClick={() => applyCode(code, 'you', t('shape.manual'))}>{t('shape.build')}</Button>
          <Button disabled={!dirty} onClick={() => { setCode(p.code); problem.value = null; }}>{t('shape.revert')}</Button>
        </div>
      </Fold>
    </div>
  );
}
