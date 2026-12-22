import { strFromU8, strToU8, zipSync } from 'fflate';
import { APP_SLUG, LIMITS } from '../config';
import { safeUnzip } from '../core/formats';
import type { AssetRef, ParamValue, Vec3 } from '../shared/types';

export type Author = 'ai' | 'you' | 'example' | 'import';
export interface Version {
  id: string;
  at: number;
  by: Author;
  /** 'sizes' entries are replaced while the user keeps dragging sliders. */
  kind: 'model' | 'sizes' | 'restore';
  message: string;
  code: string;
  values: Record<string, ParamValue>;
  /** A small picture for the history, see `pictureOk`. */
  thumb?: string;
}
export interface Comment {
  id: string;
  at: number;
  part: string;
  face: number;
  faceInfo: string;
  point: Vec3;
  normal: Vec3;
  text: string;
  status: 'open' | 'done';
  reply?: string;
}
export interface Reference { id: string; name: string; mime: string; bytes: Uint8Array; note: string }
export interface ChatMessage {
  id: string;
  role: 'user' | 'ai';
  at: number;
  text: string;
  /** Names of pictures sent along. */
  pictures: string[];
  tools: { id: string; name: string; state: 'start' | 'done' | 'failed' }[];
  engine?: string;
  problem?: { code: string; message: string };
  /** Came with a project file. It is shown, but never passed to an AI as something the user said. */
  imported?: true;
}
export interface Project {
  id: string;
  schema: 1;
  name: string;
  createdAt: number;
  updatedAt: number;
  code: string;
  values: Record<string, ParamValue>;
  versions: Version[];
  comments: Comment[];
  assets: AssetRef[];
  references: Reference[];
  printer: string;
  chat: ChatMessage[];
  /** Names the conversation towards the server. It never leaves this browser and changes when a project file is opened. */
  chatId: string;
}

export const uid = (): string => {
  const b = crypto.getRandomValues(new Uint8Array(9));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_');
};

export function newProject(name: string, code = '', by: Author = 'you', message = ''): Project {
  const now = Date.now();
  return {
    id: uid(), schema: 1, name, createdAt: now, updatedAt: now, code, values: {},
    versions: code ? [{ id: uid(), at: now, by, kind: 'model', message, code, values: {} }] : [],
    comments: [], assets: [], references: [], printer: 'bed-256', chat: [], chatId: uid(),
  };
}

/** One file with everything in it: JSON plus the imported files, zipped. */
export function packProject(p: Project): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  p.assets.forEach((a, i) => (files[`assets/${i}`] = a.bytes));
  p.references.forEach((r, i) => (files[`references/${i}`] = r.bytes));
  const { assets, references, chatId: _private, ...rest } = p;
  files['project.json'] = strToU8(JSON.stringify({
    format: APP_SLUG, ...rest,
    assets: assets.map((a) => a.name),
    references: references.map(({ id, name, mime, note }) => ({ id, name, mime, note })),
  }, null, 1));
  return zipSync(files, { level: 6 });
}

const PICTURE_CHARS = 60_000;
/** Only a small JPEG in base64 counts as a version picture. It may come from a file made by anyone. */
export const pictureOk = (v: unknown): v is string => typeof v === 'string' && v.length <= PICTURE_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

const IMAGE = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** A project file may come from anyone. Only known fields of the right type survive. */
export function unpackProject(bytes: Uint8Array): Project {
  const files = safeUnzip(bytes, (n) => n === 'project.json' || /^(assets|references)\/\d{1,4}$/.test(n));
  if (!files['project.json']) throw new Error('not-a-project');
  const j = JSON.parse(strFromU8(files['project.json']));
  if (j?.format !== APP_SLUG || j.schema !== 1) throw new Error('not-a-project');
  const now = Date.now();
  const s = (v: unknown, max: number, d = '') => (typeof v === 'string' ? v.slice(0, max) : d);
  const n = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  // Outside this range every date formatter throws, and the project could not be shown again.
  const when = (v: unknown) => (typeof v === 'number' && v >= 0 && v <= 8.64e15 ? v : now);
  const arr = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max) : []);
  const vec = (v: unknown): Vec3 => (Array.isArray(v) ? [n(v[0], 0), n(v[1], 0), n(v[2], 0)] : [0, 0, 0]);
  const values = (v: unknown): Record<string, ParamValue> =>
    Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).slice(0, 100).filter(([, x]) => ['string', 'boolean'].includes(typeof x) || Number.isFinite(x))) as Record<string, ParamValue>;
  return {
    id: uid(), schema: 1, name: s(j.name, 120, 'Project') || 'Project', createdAt: when(j.createdAt), updatedAt: now,
    code: s(j.code, LIMITS.codeChars), values: values(j.values), printer: s(j.printer, 40, 'bed-256'),
    versions: arr(j.versions, 500).map((v) => ({
      id: uid(), at: when(v?.at), by: (['ai', 'you', 'example', 'import'] as const).find((b) => b === v?.by) ?? 'you',
      kind: (['model', 'sizes', 'restore'] as const).find((b) => b === v?.kind) ?? 'model',
      message: s(v?.message, 2000), code: s(v?.code, LIMITS.codeChars), values: values(v?.values),
      ...(pictureOk(v?.thumb) ? { thumb: v.thumb } : {}),
    })),
    comments: arr(j.comments, 500).map((c) => ({
      id: uid(), at: when(c?.at), part: s(c?.part, 80), face: n(c?.face, 0), faceInfo: s(c?.faceInfo, 300), point: vec(c?.point), normal: vec(c?.normal),
      text: s(c?.text, 4000), status: c?.status === 'done' ? ('done' as const) : ('open' as const), reply: c?.reply === undefined ? undefined : s(c.reply, 4000),
    })),
    chatId: uid(),
    chat: arr(j.chat, 500).map((m) => ({
      id: uid(), imported: true as const, role: m?.role === 'ai' ? ('ai' as const) : ('user' as const), at: when(m?.at), text: s(m?.text, 60_000),
      pictures: arr(m?.pictures, 6).map((x) => s(x, 200)), engine: m?.engine === undefined ? undefined : s(m.engine, 20),
      tools: arr(m?.tools, 100).map((t) => ({ id: uid(), name: s(t?.name, 60), state: t?.state === 'failed' ? ('failed' as const) : ('done' as const) })),
      problem: m?.problem ? { code: s(m.problem.code, 20), message: s(m.problem.message, 600) } : undefined,
    })),
    assets: arr(j.assets, 100).map((name, i) => ({ name: s(name, 200, `file-${i}`), bytes: files[`assets/${i}`] ?? new Uint8Array() })),
    references: arr(j.references, 50).filter((r) => IMAGE.includes(r?.mime)).map((r, i) => ({ id: uid(), name: s(r.name, 200), mime: r.mime, note: s(r.note, 2000), bytes: files[`references/${i}`] ?? new Uint8Array() })),
  };
}
