import type { ButtonHTMLAttributes, ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ParamDef, ParamValue } from '../../shared/types';
import { n, t } from '../i18n';

export function Button(p: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: 'main' | 'quiet' | 'danger'; children?: ComponentChildren }) {
  const { kind, class: cls, ...rest } = p;
  return <button type="button" {...(rest as any)} class={`btn ${kind ?? ''} ${cls ?? ''}`} />;
}

export function Section(p: { title: string; children?: ComponentChildren; aside?: ComponentChildren }) {
  return (
    <section class="section">
      <header><h2>{p.title}</h2>{p.aside}</header>
      {p.children}
    </section>
  );
}

/** A slider that looks and reads like a steel rule. */
export function Rule(p: { label: string; value: number; min: number; max: number; step: number; unit?: string; onInput(v: number): void; id?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const digits = Math.min(4, (String(p.step).split('.')[1] ?? '').length);
  const commit = (raw: string) => {
    const v = parseFloat(raw.replace(',', '.'));
    setDraft(null);
    if (Number.isFinite(v)) p.onInput(Math.min(p.max, Math.max(p.min, v)));
  };
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.style.setProperty('--at', String((p.value - p.min) / (p.max - p.min || 1))); }, [p.value, p.min, p.max]);
  return (
    <div class="rule">
      <span class="rule-label" id={`${p.id}-l`}>{p.label}</span>
      <span class="rule-value">
        <input type="text" inputMode="decimal" aria-labelledby={`${p.id}-l`} value={draft ?? n(p.value, digits).replace(/[\s.](?=\d{3}(\D|$))/g, '')}
          onInput={(e) => setDraft(e.currentTarget.value)} onBlur={(e) => draft !== null && commit(e.currentTarget.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget.value); if (e.key === 'Escape') setDraft(null); }} />
        <span class="unit">{p.unit}</span>
      </span>
      <input ref={ref} type="range" aria-labelledby={`${p.id}-l`} aria-valuetext={`${n(p.value, digits)} ${p.unit ?? ''}`} min={p.min} max={p.max} step={p.step} value={p.value} onInput={(e) => p.onInput(Number(e.currentTarget.value))} />
      <span class="rule-ends" aria-hidden="true"><span>{n(p.min, digits)}</span><span>{n(p.max, digits)}</span></span>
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

export function Param(p: { def: ParamDef; value: ParamValue; onChange(v: ParamValue): void }) {
  const { def, value } = p;
  if (def.type === 'boolean') return <Switch label={def.label} value={value === true} onChange={p.onChange} />;
  if (def.type === 'choice') return <Choice label={def.label} value={String(value)} options={def.options!.map((o) => ({ value: o, label: o }))} onChange={p.onChange} />;
  return <Rule id={`p-${def.key}`} label={def.label} value={Number(value)} min={def.min!} max={def.max!} step={def.step!} unit={def.unit} onInput={p.onChange} />;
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
        <header><h1>{p.title}</h1><Button kind="quiet" onClick={p.onClose}>{t('project.close')}</Button></header>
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
