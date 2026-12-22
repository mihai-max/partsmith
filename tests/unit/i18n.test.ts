import { expect, it } from 'vitest';
import de from '../../src/i18n/de.json';
import en from '../../src/i18n/en.json';
const flat = (o: any, p = ''): Record<string, string> => Object.fromEntries(Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[p + k, v]] : Object.entries(flat(v, `${p}${k}.`)))));
it('every language has the same keys and placeholders', () => {
  const a = flat(en), b = flat(de);
  expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
  const vars = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  for (const k in a) expect(vars(b[k]), k).toEqual(vars(a[k]));
});
