import * as acorn from 'acorn';
import { LIMITS } from '../config';

/**
 * Counts the plain objects, arrays and strings that model code creates, and stops it at a limit.
 *
 * Browsers share one heap between a page and its workers and give a worker no way to read how full it is. When it is
 * full, the whole tab ends, before the time limit is reached. So the places in the code that create something are
 * wrapped in a call that adds up an estimate. Like the guard for buffers it counts everything ever created, also what
 * is free again, and it is a guard against accidents and simple abuse: code can find ways around it.
 */
const NAME = '__partsmithHeap';
let used = 0;

const sizeOf = (v: unknown) => (Array.isArray(v) ? 32 + 8 * v.length : typeof v === 'string' ? 32 + v.length : typeof v === 'number' ? 0 : 32);

/** Adds the bytes, or the size of the value when none are given, and hands the value on. */
function count(v: unknown, bytes = sizeOf(v)): unknown {
  if ((used += bytes) > LIMITS.userHeapBytes) {
    const e = new RangeError('The model code uses too much memory.');
    // Without this the first line of the stack would be here and not in the model code.
    (Error as any).captureStackTrace?.(e, count);
    throw e;
  }
  return v;
}
Object.defineProperty(globalThis, NAME, { value: count, configurable: false, writable: false });

export const resetHeapCount = (): void => void (used = 0);

/** Methods whose result can be large. */
const MAKERS = new Set(['map', 'filter', 'slice', 'concat', 'flat', 'flatMap', 'splice', 'toSorted', 'toReversed', 'toSpliced', 'with', 'from', 'of', 'fill', 'split', 'join', 'repeat', 'padStart', 'padEnd', 'replaceAll', 'keys', 'values', 'entries', 'stringify', 'parse']);
/** Methods that store what they are given. */
const KEEPERS = new Set(['push', 'unshift', 'add', 'set']);

export interface Counted {
  code: string;
  /** Turns a column of the counted code into the column of the original. Lines stay the same. Both start at 1. */
  column(line: number, column: number): number;
}

/** The same code with every known allocation counted. */
export function countAllocations(code: string, ast: acorn.Program): Counted {
  const edits: { at: number; text: string }[] = [];
  const visit = (n: any, parent?: any): void => {
    const bytes = cost(n, parent);
    // The call starts with a name and a space, so it can follow "return" and never continues the line above.
    if (bytes !== undefined) edits.push({ at: n.start, text: ` ${NAME}(` });
    for (const [key, v] of Object.entries(n)) {
      // In { a } the key and the value are the same piece of code.
      if (key === 'key' && n.shorthand) continue;
      if (Array.isArray(v)) for (const x of v) x && typeof x.type === 'string' && visit(x, n);
      else if (v && typeof (v as any).type === 'string') visit(v, n);
    }
    if (bytes !== undefined) edits.push({ at: n.end, text: bytes ? `,${bytes})` : ')' });
  };
  visit(ast);
  // Sorting keeps the order of edits at the same place, so nested calls stay nested.
  edits.sort((a, b) => a.at - b.at);

  let out = '', from = 0;
  const lines = new Map<number, { column: number; length: number }[]>();
  let line = 1, start = 0;
  for (const e of edits) {
    for (let next; (next = nextLine(code, start)) !== -1 && next <= e.at; start = next) line++;
    if (!lines.has(line)) lines.set(line, []);
    lines.get(line)!.push({ column: e.at - start + 1, length: e.text.length });
    out += code.slice(from, e.at) + e.text;
    from = e.at;
  }
  return {
    code: out + code.slice(from),
    column(l, column) {
      let added = 0;
      for (const e of lines.get(l) ?? []) {
        if (column < e.column + added) break;
        // Inside of what was added: the place where it was added.
        if (column < e.column + added + e.length) return e.column;
        added += e.length;
      }
      return column - added;
    },
  };
}

/** Where the line after the one that holds this position starts, or -1. */
function nextLine(code: string, at: number): number {
  const end = /\r\n|[\n\r\u2028\u2029]/g;
  end.lastIndex = at;
  return end.exec(code) ? end.lastIndex : -1;
}

/** Bytes of what this piece of code creates, 0 when only the value can tell, undefined when it is not counted. */
function cost(n: any, parent: any): number | undefined {
  const isText = (x: any) => x.type === 'TemplateLiteral' || (x.type === 'Literal' && typeof x.value === 'string');
  if (parent?.type === 'CallExpression' && parent.callee !== n && KEEPERS.has(method(parent.callee))) {
    if (n.type !== 'SpreadElement' && !CREATES.has(n.type)) return 16;
  }
  if (parent?.type === 'SpreadElement') return 0;
  // Adding to a text keeps every step alive.
  if (parent?.type === 'AssignmentExpression' && parent.operator === '+=' && parent.right === n) return 0;
  if (parent?.type === 'BinaryExpression' && parent.operator === '+' && n.type === 'Literal' && isText(n)) return 32 + n.value.length;
  switch (n.type) {
    case 'ObjectExpression': return 32 + 16 * n.properties.length;
    case 'ArrayExpression': return n.elements.some((x: any) => x?.type === 'SpreadElement') ? 0 : 32 + 8 * n.elements.length;
    case 'TemplateLiteral': return parent?.type === 'TaggedTemplateExpression' ? undefined : 0;
    // A function elsewhere may take its name from its place, and a call around it would lose that.
    case 'ArrowFunctionExpression':
    case 'FunctionExpression': return (parent?.type === 'CallExpression' && parent.callee !== n) || parent?.type === 'ArrayExpression' ? 64 : undefined;
    case 'NewExpression': return 0;
    // Around a part of a?.b() a call would end the chain too early, so the whole chain is counted.
    case 'ChainExpression': return n.expression.type === 'CallExpression' ? 0 : undefined;
    case 'CallExpression': return !n.optional && !inChain(n) && (MAKERS.has(method(n.callee)) || (n.callee.type === 'Identifier' && n.callee.name === 'Array')) ? 0 : undefined;
  }
  return undefined;
}
const CREATES = new Set(['ObjectExpression', 'ArrayExpression', 'TemplateLiteral', 'ArrowFunctionExpression', 'FunctionExpression', 'NewExpression']);
const method = (callee: any): string => (callee.type === 'MemberExpression' && !callee.computed ? callee.property.name : '');

/** Whether there is a ?. to the left of this call that decides about it. */
function inChain(n: any): boolean {
  for (let x = n; x; x = x.type === 'CallExpression' ? x.callee : x.type === 'MemberExpression' ? x.object : undefined) if (x.optional) return true;
  return false;
}
