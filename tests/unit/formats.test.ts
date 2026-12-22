import { strToU8, unzipSync, zipSync } from 'fflate';
import { beforeAll, describe, expect, it } from 'vitest';
import { read3mf, readObj, readStl, write3mf, writeStl } from '../../src/core/formats';
import { build, kernel } from './kernel-env';
import { measured } from './measure';

const CODE = `export default (p, k) => ({ parts: [
  { name: 'Plate & "Co"', color: '#AA3322', shape: k.box({ size: [40, 30, 8], round: 4 }).cut(k.cylinder({ r: 5, h: 20, at: [20, 15, -5] })) },
  { name: 'Stößel', color: '#2255CC', shape: k.cylinder({ r: 4.8, h: 25, at: [20, 15, 0] }) },
] })`;
const IMPORT = (f: string) => `export default (p, k) => ({ parts: k.imported('${f}') })`;
const exact = [(40 * 30 - (4 - Math.PI) * 16 - Math.PI * 25) * 8, Math.PI * 4.8 ** 2 * 25];
const files: Record<string, Uint8Array> = {};

beforeAll(async () => {
  const k = await kernel();
  await build(CODE);
  const fine = k.fineMeshes();
  files.stl = writeStl(fine.map((f) => f.mesh));
  files['3mf'] = write3mf(fine, 'Test <1>', 'test');
  files.step = (await k.exportStep([0, 1])).bytes;
  files.obj = strToU8(fine.map((f, i) => {
    const base = i ? fine[0].mesh.positions.length / 3 : 0;
    const p = f.mesh.positions, t = f.mesh.indices;
    return `o part${i}\n${Array.from({ length: p.length / 3 }, (_, v) => `v ${p[v * 3]} ${p[v * 3 + 1]} ${p[v * 3 + 2]}`).join('\n')}\n${Array.from({ length: t.length / 3 }, (_, v) => `f ${t[v * 3] + base + 1}/1/1 ${t[v * 3 + 1] + base + 1} ${t[v * 3 + 2] + base + 1}//2`).join('\n')}`;
  }).join('\n'));
});

const volumeError = (got: number, want: number) => Math.abs(got / want - 1);

describe('export, import again, compare', () => {
  for (const ext of ['step', 'stl', '3mf', 'obj'] as const) {
    it(ext, async () => {
      const k = await kernel();
      await k.setAssets([{ name: `x.${ext}`, bytes: files[ext] }]);
      const m = await build(IMPORT(`x.${ext}`));
      const total = m.parts.reduce((s, p) => s + p.volume, 0);
      const err = volumeError(total, exact[0] + exact[1]);
      measured(`Round trip ${ext}: volume error ${(err * 100).toExponential(2)} %, ${m.parts.length} part(s), ${files[ext].length} bytes`);
      // STEP keeps exact surfaces. Mesh formats replace curves by chords of at most 0.01 mm deviation.
      expect(err).toBeLessThan(ext === 'step' ? 1e-9 : 1.5e-3);
      const min = m.parts.reduce((a, p) => a.map((v, i) => Math.min(v, p.min[i])), [9, 9, 9]);
      const max = m.parts.reduce((a, p) => a.map((v, i) => Math.max(v, p.max[i])), [0, 0, 0]);
      min.forEach((v) => expect(v).toBeCloseTo(0, 3));
      [40, 30, 25].forEach((v, i) => expect(max[i]).toBeCloseTo(v, 3));
      expect(m.warnings).toEqual(ext === 'stl' ? [expect.stringContaining('2 separate bodies')] : []);
      if (ext !== 'stl') expect(m.parts.length).toBe(2);
      if (ext === 'step' || ext === '3mf') expect(m.parts.map((p) => p.name).slice(0, 1)).toEqual(['Plate & "Co"']);
      if (ext === '3mf') expect(m.parts.map((p) => p.color.toUpperCase())).toEqual(['#AA3322', '#2255CC']);
      if (ext === 'step') expect(m.parts[0].kind).toBe('solid');
    });
  }
  it('imported meshes can be cut by solids and exported again, also to STEP', async () => {
    const k = await kernel();
    await k.setAssets([{ name: 'x.3mf', bytes: files['3mf'] }]);
    const m = await build(`export default (p, k) => { const [plate] = k.imported('x.3mf'); return { parts: [{ name: 'Cut', shape: k.cut(plate.shape, k.box({ size: [10, 50, 50], at: [-1, -1, -1] })) }] }; }`);
    expect(m.parts[0].min[0]).toBeCloseTo(9, 3);
    const s = await k.exportStep([0]);
    expect(s.faceted).toEqual(['Cut']);
    await k.setAssets([{ name: 'y.step', bytes: s.bytes }]);
    const back = await build(IMPORT('y.step'));
    expect(volumeError(back.parts[0].volume, m.parts[0].volume)).toBeLessThan(1e-4);
  });
  it('the 3MF package has the parts a slicer needs', () => {
    const z = unzipSync(files['3mf']);
    expect(Object.keys(z).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
    const xml = new TextDecoder().decode(z['3D/3dmodel.model']);
    expect(xml).toContain('unit="millimeter"');
    expect(xml).toContain('displaycolor="#AA3322FF"');
    expect(xml).not.toMatch(/name="Plate & /);
  });
});

describe('hostile and unusual files', () => {
  it('reads ASCII STL', () => expect(readStl(strToU8('solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid a'), 'n')[0].name).toBe('a'));
  it('rejects broken STL', () => expect(() => readStl(new Uint8Array(200), 'n')).toThrow());
  it('reads OBJ with quads and negative indices', () => expect(readObj('v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\nf -4 -3 -2 -1', 'n')[0].mesh.indices.length).toBe(6));
  it('rejects indices out of range', () => expect(() => readObj('v 0 0 0\nf 1 2 99999', 'n')).toThrow('does not exist'));
  it('rejects a zip bomb by its declared size', () => {
    const big = zipSync({ '3D/3dmodel.model': new Uint8Array(450 * 1024 * 1024) });
    expect(big.length).toBeLessThan(2e6);
    expect(() => read3mf(big, 'n')).toThrow('too large');
  });
  it('stops component loops', () => {
    const xml = '<model unit="millimeter"><resources><object id="1"><components><component objectid="1"/><component objectid="1"/></components></object></resources><build><item objectid="1"/></build></model>';
    expect(() => read3mf(zipSync({ 'a.model': strToU8(xml) }), 'n')).toThrow('no printable objects');
  });
  it('reads units, transforms and nested components', () => {
    const xml = '<model unit="inch"><resources><object id="1" name="T"><mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices><triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh></object><object id="2"><components><component objectid="1" transform="1 0 0 0 1 0 0 0 1 1 0 0"/></components></object></resources><build><item objectid="2" transform="0 1 0 -1 0 0 0 0 1 0 0 2"/></build></model>';
    const m = read3mf(zipSync({ 'a.model': strToU8(xml) }), 'n')[0];
    expect(m.name).toBe('T');
    expect([...m.mesh.positions.slice(0, 3)].map((v) => Math.round(v * 10) / 10)).toEqual([0, 25.4, 50.8]);
  });
});
