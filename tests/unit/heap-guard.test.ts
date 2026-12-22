import * as acorn from 'acorn';
import { describe, expect, it } from 'vitest';
import { LIMITS } from '../../src/config';
import { countAllocations, resetHeapCount } from '../../src/sandbox/heap-guard';
import { kernel } from './kernel-env';

const counted = (code: string) => countAllocations(code, acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module' }));
/** Runs a function body as it is and counted. */
const both = (body: string) => {
  resetHeapCount();
  const code = `(function () {${body}\n})()`;
  return [code, counted(code).code].map((c) => (0, eval)(c));
};

describe('counting what model code creates', () => {
  it.each([
    ['literals', 'const b = 2; return [{ a: 1, b, c: [b, [3]] }, `x${b}y${[1, 2]}`, "a" + b + "c"];'],
    ['no semicolons', 'const a = []\nlet s = "x"\na.push(1)\na.push([2], { c: 3 })\ns += "y"\ns += 1\na.map((x) => x)\nreturn [a, s]'],
    ['words next to brackets', 'const f = (x) => { if (x) return[1].map((y) => y + 1);else[5].map((y) => a.push(y)); return{ a }.a }, a = [];return[f(1), f(0), typeof[1]]'],
    ['spread', 'const a = [1, 2]; const b = []; b.push(...a, 3); return [[...a, ...b], { ...a, z: [] }, Math.max(...a), new Set([...a]).size];'],
    ['optional chains', 'const a = { b: [1, 2] }, n = null; return [a?.b.map((x) => x * 2).slice(1), n?.b.map((x) => x).slice(1).length, a.b?.map?.((x) => x), (n?.b)?.slice()];'],
    ['patterns and defaults', 'const { a = [1], b: { c } = { c: {} } } = {}; let d, e; [d, e = [2]] = [1]; ({ d = 3 } = {}); return [a, c, d, e, (({ q = [4] }) => q)({})];'],
    ['names of functions', 'const f = () => {}, o = { g: function () {}, h: () => {} }, C = class {}; return [f.name, o.g.name, o.h.name, C.name];'],
    ['this and tags', 'const o = { v: 7, map() { return this.v; } }; return [o.map(), String.raw`a\\n${1}`, ((s) => s.length)`a${1}b`];'],
    ['classes and generators', 'class A { x = [1]; static y = { z: 1 }; *g() { yield[1]; yield* [2, 3].map((v) => v); } } return [new A().x, A.y, [...new A().g()], Array(3).fill(0), new Array(2).length];'],
    ['numbers', 'let n = 0; for (let i = 0; i < 10; i++) n += i; n += n; return n;'],
  ])('keeps the meaning: %s', (_, body) => {
    const [plain, guarded] = both(body);
    expect(guarded).toEqual(plain);
  });

  it('gives the column of the original', () => {
    const code = 'const a = 1;\nconst b = [{ c: [x] }, y];\r\nconst c = [z];', c = counted(code);
    const now = c.code.split('\n'), was = code.split('\n');
    expect(now).toHaveLength(3);
    for (const [line, name] of [[1, 'a ='], [2, 'x]'], [2, 'y]'], [2, 'c:'], [3, 'z]']] as const) {
      // The name is followed by what was added, so only its first letter is searched after the last thing that was added before it.
      const at = now[line - 1].search(new RegExp(`(?<![\\w])${name[0]}(?![\\w])`));
      expect(c.column(line, at + 1), name).toBe(was[line - 1].search(new RegExp(`(?<![\\w])${name[0]}(?![\\w])`)) + 1);
    }
  });

  it.each([
    ['objects', 'const a = []; for (;;) a.push({ x: [1, 2, 3, a.length], s: "x" + a.length });'],
    ['texts', 'const a = []; for (;;) a.push(`${a.length} and more`);'],
    ['copies', 'let a = [1]; const all = []; for (;;) { a = a.length < 1e6 ? a.concat(a) : a.slice(); all.push(a); }'],
    ['functions', 'const a = []; for (;;) a.push(() => a);'],
    ['maps', 'const m = new Map(); let i = 0; const all = []; for (;;) { all.push(m); m.set(i++ % 1000, new Map()); }'],
  ])('stops endless %s and works afterwards', async (_, body) => {
    const k = await kernel();
    const r = await k.evaluate(`export default function build() {\n  ${body}\n}`, {});
    expect(r).toMatchObject({ ok: false, error: { message: 'RangeError: The model code uses too much memory.', line: 2 } });
    expect((await k.evaluate('export default (p, k) => ({ parts: [{ name: "Cube", shape: k.box({ size: [10, 10, 10] }) }] })', {})).ok).toBe(true);
  }, 60_000);

  it('leaves room for large but reasonable models', () => {
    const [, n] = both('const a = []; for (let i = 0; i < 3e6; i++) a.push([i, i * 2, i * 3]); return a.length;');
    expect(n).toBe(3e6);
    expect(LIMITS.userHeapBytes).toBeLessThan(2 ** 31);
  });
});
