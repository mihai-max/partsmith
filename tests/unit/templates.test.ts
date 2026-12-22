import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { qAxis, qRot } from '../../src/core/kinematics';
import { Pdf, winAnsi } from '../../src/core/pdf';
import { flatOutline, templatePages, templateSvg, type Outline } from '../../src/core/templates';
import type { Vec3 } from '../../src/shared/types';
import { build, manifoldModule } from './kernel-env';

const plate = async () => (await build('export default (p, k) => ({ parts: [{ name: "A", shape: k.box({ size: [100, 60, 4] }).cut(k.cylinder({ r: 10, h: 4, at: [70, 20, 0] })) }] })')).parts[0].mesh;
const area = (o: Outline) => o.rings.reduce((s, r) => s + r.reduce((a, [x, y], i) => { const [u, v] = r[(i + 1) % r.length]; return a + (x * v - u * y) / 2; }, 0), 0);
const rectangle = (w: number, h: number): Outline => ({ rings: [[[0, 0], [w, 0], [w, h], [0, h]]], width: w, height: h, thickness: 4 });
const labels = { check: 'Prüfmaß: 50 × 50 mm', page: 'Blatt', glue: 'kleben' };
const has = (cmd: string) => { try { execFileSync(cmd, ['-v'], { stdio: 'ignore' }); return true; } catch { return false; } };
function withFile<T>(bytes: Uint8Array, run: (file: string, dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'templates-'));
  try { const file = join(dir, 't.pdf'); writeFileSync(file, bytes); return run(file, dir); } finally { rmSync(dir, { recursive: true }); }
}

describe('flat outline', () => {
  const same = (o: Outline) => {
    expect(o.width).toBeCloseTo(100, 2);
    expect(o.height).toBeCloseTo(60, 2);
    expect(o.thickness).toBeCloseTo(4, 3);
    expect(o.rings).toHaveLength(2);
    expect(Math.abs(area(o) - (6000 - Math.PI * 100))).toBeLessThan(2);
    const xs = o.rings.flat().map((p) => p[0]), ys = o.rings.flat().map((p) => p[1]);
    expect(Math.min(...xs)).toBeCloseTo(0, 6);
    expect(Math.min(...ys)).toBeCloseTo(0, 6);
  };
  it('finds size, thickness and hole of a plate', async () => {
    const o = flatOutline(await plate(), manifoldModule);
    same(o);
    // Not mirrored and not turned: the hole stays where it was modelled.
    const hole = o.rings.find((r) => r.length !== 4)!;
    expect((Math.min(...hole.map((p) => p[0])) + Math.max(...hole.map((p) => p[0]))) / 2).toBeCloseTo(70, 1);
    expect((Math.min(...hole.map((p) => p[1])) + Math.max(...hole.map((p) => p[1]))) / 2).toBeCloseTo(20, 1);
  });
  it('does the same for a plate at an odd angle', async () => {
    const m = await plate(), l = Math.hypot(1, 2, 3), positions = new Float32Array(m.positions.length);
    for (const deg of [37, 141]) {
      const q = qAxis([1 / l, 2 / l, 3 / l], (deg * Math.PI) / 180);
      for (let i = 0; i < positions.length; i += 3) positions.set(qRot(q, [...m.positions.slice(i, i + 3)] as Vec3), i);
      same(flatOutline({ positions, indices: m.indices }, manifoldModule));
    }
  });
});

describe('template files', () => {
  it('writes an SVG in real millimetres', () => {
    const s = templateSvg(rectangle(100, 60), 'A <b> & "c"', '50 mm');
    expect(s).toContain('width="162mm" height="62mm" viewBox="-1 -1 162 62"');
    expect(s).toContain('d="M0 60L100 60L100 0L0 0Z"');
    expect(s).toContain('<rect x="110" y="0" width="50" height="50"');
    expect(s).not.toContain('<b>');
  });
  it('tiles large parts', () => {
    const count = (w: number, h: number, page: 'a4' | 'letter') => { const pdf = new Pdf(); const n = templatePages(pdf, rectangle(w, h), { name: 'Platte', page, labels }); expect(pdf.pageCount).toBe(n); return n; };
    for (const page of ['a4', 'letter'] as const) {
      expect(count(100, 60, page)).toBe(1);
      expect(count(180, 250, page)).toBe(2);
      expect(count(400, 300, page)).toBeGreaterThan(3);
    }
  });
  it('encodes text and writes a correct xref table', () => {
    expect(winAnsi('ß€„“–×°²³•ășțł漢')).toEqual([0xdf, 0x80, 0x84, 0x93, 0x96, 0xd7, 0xb0, 0xb2, 0xb3, 0x95, 97, 115, 116, 108, 63]);
    const pdf = new Pdf();
    pdf.addPage(210, 297);
    pdf.text(10, 10, 'a) \\ (Größe', 12);
    expect(pdf.textWidth('Hello', 10)).toBeCloseTo((2.278 * 10 * 25.4) / 72, 6);
    const wrapped = pdf.wrap('one two three Donaudampfschifffahrtsgesellschaft', 20, 12);
    expect(wrapped.join('').replaceAll(' ', '')).toBe('onetwothreeDonaudampfschifffahrtsgesellschaft');
    for (const l of wrapped) expect(pdf.textWidth(l, 12)).toBeLessThanOrEqual(20.001);
    const s = Buffer.from(pdf.output('Tür')).toString('latin1');
    expect(s).toContain('(a\\) \\\\ \\(Gr\\366\\337e)');
    expect(s).toContain('/PrintScaling /None');
    const at = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(at, at + 4)).toBe('xref');
    [...s.slice(at).matchAll(/^(\d{10}) 00000 n $/gm)].forEach((m, i) => expect(s.slice(Number(m[1])).startsWith(`${i + 1} 0 obj`)).toBe(true));
  });
  it.skipIf(!has('pdftoppm'))('prints the check square at 50 mm', () => {
    const pdf = new Pdf();
    templatePages(pdf, rectangle(100, 60), { name: 'Platte', page: 'a4', labels });
    withFile(pdf.output('Platte'), (file, dir) => {
      execFileSync('pdftoppm', ['-r', '254', '-gray', '-singlefile', file, join(dir, 'p')]);
      const b = readFileSync(join(dir, 'p.pgm'));
      const head = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(b.subarray(0, 40).toString('latin1'))!;
      const w = Number(head[1]), h = Number(head[2]), px = b.subarray(head[0].length);
      expect(Math.abs(w - 2100)).toBeLessThanOrEqual(1);
      // The rows and columns with one dark run of about 50 mm are the sides of the square.
      const sides = (n: number, len: number, at: (i: number, j: number) => number) => {
        const hit: number[] = [];
        for (let i = 0; i < n; i++) { let run = 0, found = false; for (let j = 0; j < len; j++) { if (at(i, j) < 160) run++; else { found ||= run > 480 && run < 520; run = 0; } } if (found) hit.push(i); }
        const mid = (hit[0] + hit.at(-1)!) / 2, mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
        return mean(hit.filter((i) => i > mid)) - mean(hit.filter((i) => i < mid));
      };
      expect(Math.abs(sides(h, w, (i, j) => px[i * w + j]) - 500)).toBeLessThanOrEqual(2);
      expect(Math.abs(sides(w, h, (i, j) => px[j * w + i]) - 500)).toBeLessThanOrEqual(2);
    });
  });
});
