import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { build } from './kernel-env';

const dir = 'src/examples';
const files = readdirSync(dir).filter((f) => f.endsWith('.js'));

describe('example projects', () => {
  it('has at least four', () => expect(files.length).toBeGreaterThanOrEqual(4));
  for (const f of files) {
    const code = readFileSync(`${dir}/${f}`, 'utf8');
    it(`${f} builds without warnings`, async () => {
      const m = await build(code);
      if (process.env.VERBOSE) console.log(f, m.buildMs.toFixed(0), 'ms', m.parts.map((p) => `${p.name} ${p.volume.toFixed(0)}mm3 ${p.mesh.indices.length / 3}t [${p.min.map((v) => v.toFixed(1))}]-[${p.max.map((v) => v.toFixed(1))}]`).join('\n  '), m.warnings);
      expect(m.warnings).toEqual([]);
      for (const p of m.parts) expect(p.volume).toBeGreaterThan(0);
    });
    it(`${f} builds at both ends of every slider`, async () => {
      const m = await build(code);
      for (const p of m.params) {
        const tries = p.type === 'number' ? [p.min!, p.max!] : p.type === 'boolean' ? [!p.value] : p.options!;
        for (const v of tries) {
          const r = await build(code, { [p.key]: v });
          expect(r.warnings, `${p.key} = ${v}`).toEqual([]);
        }
      }
    });
  }
});
