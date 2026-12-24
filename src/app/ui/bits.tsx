import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { ParamDef, ParamValue } from '../../shared/types';
import { n, t } from '../i18n';
import { ChevronRight, RotateCcw, X } from './icons';

/** The value of a colour token, for the 3D view. */
export const token = (name: `--${string}`): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export function Button(p: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'main' | 'quiet' | 'danger'; children?: ComponentChildren }) {
  const { kind, class: cls, ...rest } = p;
  return <button type="button" {...(rest as any)} class={`btn ${kind ?? ''} ${cls ?? ''}`} />;
}

export function Section(p: { title?: string; children?: ComponentChildren; aside?: ComponentChildren }) {
  return (
    <section class="section">
      {(p.title || p.aside) && <header>{p.title && <h2>{p.title}</h2>}{p.aside}</header>}
      {p.children}
    </section>
  );
}

/**
 * A field that is saved when the person leaves it. Until then what was typed is kept here: the page is drawn again whenever
 * an AI or a build changes something, and that would put the saved text back.
 */
export function Field({ as: Tag = 'input', value, save, ...rest }: { as?: 'input' | 'textarea'; value: string | number; save(v: string): void; [attribute: string]: unknown }) {
  const [draft, setDraft] = useState<string>();
  const T = Tag as any;
  return (
    <T {...rest} value={draft ?? value} onInput={(e: any) => setDraft(e.currentTarget.value)}
      onChange={(e: any) => { save(e.currentTarget.value); setDraft(undefined); }} onBlur={() => setDraft(undefined)} />
  );
}

/** A section that starts closed. `note` says what is inside without opening it. */
export function Fold(p: { title: string; note?: ComponentChildren; children?: ComponentChildren; class?: string }) {
  return (
    <details class={`section fold ${p.class ?? ''}`}>
      <summary><ChevronRight class="icon-svg" /><h2>{p.title}</h2>{p.note && <span class="note">{p.note}</span>}</summary>
      <div class="fold-body">{p.children}</div>
    </details>
  );
}

function Reset(p: { label: string; to: string; onClick(): void }) {
  const text = t('shape.backTo', { value: p.to });
  return <Button class="icon reset" kind="quiet" title={text} aria-label={`${p.label}: ${text}`} onClick={p.onClick}><RotateCcw class="icon-svg" /></Button>;
}

/** A slider that reads like a steel rule. With `start`, a mark shows where the value came from, and a button brings it back. */
export function Rule(p: { label: string; value: number; min: number; max: number; step: number; unit?: string; onInput(v: number): void; id?: string; start?: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const label = useId(); // names of joints have spaces, which an id must not have
  const digits = Math.min(4, (String(p.step).split('.')[1] ?? '').length);
  const commit = (raw: string) => {
    const v = parseFloat(raw.replace(',', '.'));
    setDraft(null);
    if (Number.isFinite(v)) p.onInput(Math.min(p.max, Math.max(p.min, v)));
  };
  const changed = p.start !== undefined && Math.abs(p.start - p.value) > 1e-9;
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const at = (v: number) => String(Math.min(1, Math.max(0, (v - p.min) / (p.max - p.min || 1))));
    ref.current?.style.setProperty('--at', at(p.value));
    ref.current?.style.setProperty('--from', at(p.start ?? p.min));
  }, [p.value, p.min, p.max, p.start]);
  return (
    <div class={`rule ${changed ? 'changed' : ''}`}>
      <span class="rule-label" id={label}>{p.label}</span>
      {changed && <Reset label={p.label} to={`${n(p.start!, digits)} ${p.unit ?? ''}`.trim()} onClick={() => p.onInput(p.start!)} />}
      <span class="rule-value">
        <input type="text" inputMode="decimal" aria-labelledby={label} value={draft ?? n(p.value, digits).replace(/[\s.](?=\d{3}(\D|$))/g, '')}
          onFocus={(e) => e.currentTarget.select()} onInput={(e) => setDraft(e.currentTarget.value)} onBlur={(e) => draft !== null && commit(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget.value); if (e.key === 'Escape') setDraft(null); }} />
        <span class="unit">{p.unit}</span>
      </span>
      <span class="rule-track" ref={ref}>
        <span class="end" aria-hidden="true">{n(p.min, digits)}</span>
        <span class="scale">
          <input type="range" aria-labelledby={label} aria-valuetext={`${n(p.value, digits)} ${p.unit ?? ''}`} min={p.min} max={p.max} step={p.step} value={p.value} onInput={(e) => p.onInput(Number(e.currentTarget.value))} />
          {changed && <span class="from" aria-hidden="true" />}
        </span>
        <span class="end" aria-hidden="true">{n(p.max, digits)}</span>
      </span>
    </div>
  );
}

export function Switch(p: { label: string; value: boolean; onChange(v: boolean): void; hint?: string }) {
  return (
    <label class="switch">
      <span>{p.label}{p.hint && <small>{p.hint}</small>}</span>
      <input type="checkbox" role="switch" checked={p.value} onChange={(e) => p.onChange(e.currentTarget.checked)} />
    </label>
  );
}

export function Choice<T extends string>(p: { label: string; value: T; options: { value: T; label: string }[]; onChange(v: T): void }) {
  return (
    <label class="choice">
      <span>{p.label}</span>
      <select aria-label={p.label} value={p.value} onChange={(e) => p.onChange(e.currentTarget.value as T)}>
        {p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** One size of the model. `start` is the value it had before the person changed it. */
export function Param(p: { def: ParamDef; value: ParamValue; onChange(v: ParamValue): void; start?: ParamValue }) {
  const { def, value, start } = p;
  if (def.type === 'number') return <Rule id={`p-${def.key}`} label={def.label} value={Number(value)} min={def.min!} max={def.max!} step={def.step!} unit={def.unit} onInput={p.onChange} start={typeof start === 'number' ? start : undefined} />;
  const changed = start !== undefined && start !== value;
  return (
    <div class={`param ${changed ? 'changed' : ''}`}>
      {def.type === 'boolean'
        ? <Switch label={def.label} value={value === true} onChange={p.onChange} />
        : <Choice label={def.label} value={String(value)} options={def.options!.map((o) => ({ value: o, label: o }))} onChange={p.onChange} />}
      {changed && <Reset label={def.label} to={typeof start === 'boolean' ? t(start ? 'shape.on' : 'shape.off') : String(start)} onClick={() => p.onChange(start)} />}
    </div>
  );
}

export function Dialog(p: { title: string; onClose(): void; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} class={p.wide ? 'wide' : ''} aria-label={p.title} onCancel={(e) => { e.preventDefault(); p.onClose(); }} onClick={(e) => e.target === ref.current && p.onClose()}>
      <div class="dialog-body">
        <header><h1>{p.title}</h1><Button class="icon" kind="quiet" aria-label={t('project.close')} title={t('project.close')} onClick={p.onClose}><X class="icon-svg" /></Button></header>
        {p.children}
      </div>
    </dialog>
  );
}

export function Copy(p: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const ref = useRef<HTMLElement>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(p.text);
    } catch {
      // The clipboard API needs https. Select the text and use the old command.
      const r = document.createRange();
      r.selectNodeContents(ref.current!);
      const s = getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
      document.execCommand('copy');
    }
    setDone(true);
    setTimeout(() => setDone(false), 1500);
  };
  return (
    <div class="copy">
      <code ref={ref} aria-label={p.label}>{p.text}</code>
      <Button onClick={copy}>{done ? t('ai.copied') : t('ai.copy')}</Button>
    </div>
  );
}
