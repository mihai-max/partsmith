import { signal } from '@preact/signals';
import de from '../i18n/de.json';
import en from '../i18n/en.json';
import { APP_NAME } from '../config';

/** To add a language, copy en.json, translate the values and add one line here. */
export const LANGUAGES = { en: { label: 'English', strings: en }, de: { label: 'Deutsch', strings: de as typeof en } } as const;
export type Lang = keyof typeof LANGUAGES;

type Leaves<T, P extends string = ''> = { [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`> }[keyof T & string];
export type Key = Leaves<typeof en>;

const remember = 'lang';
function initial(): Lang {
  let saved: string | null = null;
  try { saved = localStorage.getItem(remember); } catch { /* storage is off */ }
  for (const c of [saved, ...navigator.languages]) {
    const l = c?.slice(0, 2).toLowerCase();
    if (l && l in LANGUAGES) return l as Lang;
  }
  return 'en';
}

export const lang = signal<Lang>(initial());
export function setLang(l: Lang): void {
  lang.value = l;
  document.documentElement.lang = l;
  try { localStorage.setItem(remember, l); } catch { /* storage is off */ }
}

function find(strings: unknown, key: string): string | undefined {
  let v: any = strings;
  for (const k of key.split('.')) v = v?.[k];
  return typeof v === 'string' ? v : undefined;
}

export function t(key: Key, vars: Record<string, string | number> = {}): string {
  const text = find(LANGUAGES[lang.value].strings, key) ?? find(en, key) ?? key;
  return text.replace(/\{(\w+)\}/g, (_, k) => (k === 'app' ? APP_NAME : String(vars[k] ?? `{${k}}`)));
}

/** Numbers follow the interface language: 1.5 or 1,5. */
export function n(value: number, digits = 1): string {
  return new Intl.NumberFormat(lang.value, { maximumFractionDigits: digits }).format(value);
}
export function date(at: number): string {
  const today = new Date(at).toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(lang.value, today ? { timeStyle: 'short' } : { dateStyle: 'medium' }).format(at);
}
