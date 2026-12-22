import { batch, computed, signal } from '@preact/signals';
import { EXAMPLES, type ExampleId } from '../examples';
import type { AssetRef, ModelData, ModelError, ParamValue } from '../shared/types';
import { db } from './db';
import { t } from './i18n';
import { KernelClient } from './kernel-client';
import { newProject, uid, type Author, type Comment, type Project, type Reference, type Version } from './project';
import type { Pick, Viewer } from './viewer';

export type Tab = 'log' | 'shape' | 'check' | 'move' | 'load' | 'make';
export type PickMode = 'none' | 'comment' | 'held' | 'loaded';

export const kernel = new KernelClient();
export const project = signal<Project | null>(null);
export const model = signal<ModelData | null>(null);
export const busy = signal<'' | 'start' | 'build'>('start');
export const problem = signal<ModelError | null>(null);
export const tab = signal<Tab>('shape');
export const pickMode = signal<PickMode>('none');
export const selection = signal<Pick | null>(null);
export const toast = signal<{ text: string; bad?: boolean } | null>(null);
export const dialog = signal<'' | 'projects' | 'connect' | 'help'>('');
export const explode = signal(0);
/** Raised when someone clicks a pin, so the side panel can show the comment. */
export const pinned = signal(0);
/** Counts model builds, so results that belong to an older shape can be recognised. */
export const revision = signal(0);
/** Set once by the viewport component. */
export const stage: { viewer?: Viewer } = {};

/** Filled in by the chat, which depends on this file. */
export const chatHooks: { carry(): Carried | null; leave(): void } = { carry: () => null, leave: () => {} };
type Carried = { chat: Project['chat']; chatId: string };

export const openComments = computed(() => project.value?.comments.filter((c) => c.status === 'open') ?? []);

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function say(text: string, bad = false): void {
  clearTimeout(toastTimer);
  toast.value = { text, bad };
  toastTimer = setTimeout(() => (toast.value = null), bad ? 9000 : 4000);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
export function update(change: Partial<Project>): void {
  if (!project.value) return;
  project.value = { ...project.value, ...change, updatedAt: Date.now() };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 400);
}
export async function flush(): Promise<void> {
  clearTimeout(saveTimer);
  const p = project.value;
  if (!p?.code && !p?.references.length && !p?.chat.length) return;
  try {
    await db.save(p);
    await db.setSetting('last', p.id);
  } catch {
    say(t('error.save'), true);
  }
}

function show(m: ModelData, keepCamera: boolean): void {
  batch(() => {
    model.value = m;
    problem.value = null;
    revision.value++;
    selection.value = null;
  });
  const v = stage.viewer;
  if (v) {
    v.faceOf = m.parts.map((p) => p.mesh.faceOf);
    v.partColors = m.parts.map((p) => p.color);
    v.setModel(m, keepCamera);
  }
}

let runs = 0;
async function rebuild(code: string, values: Record<string, ParamValue>, assets: AssetRef[], scope: string) {
  const id = ++runs;
  busy.value = 'build';
  const r = await kernel.evaluate(scope, code, values, assets);
  if (id === runs) busy.value = '';
  return { r, current: id === runs };
}

const cleanValues = (m: ModelData) => Object.fromEntries(m.params.map((p) => [p.key, p.value]));

/** Builds new code. The open project changes only when the build works. */
export async function applyCode(code: string, by: Author, message: string, options: { values?: Record<string, ParamValue>; kind?: Version['kind']; assets?: AssetRef[] } = {}): Promise<{ ok: true; model: ModelData } | { ok: false; error: ModelError }> {
  const p = project.value!;
  const assets = options.assets ?? p.assets;
  const { r } = await rebuild(code, options.values ?? p.values, assets, p.id);
  if (project.value?.id !== p.id) return { ok: false, error: { phase: 'internal', message: 'Another project was opened in the meantime.' } };
  if (!r.ok) {
    problem.value = r.error;
    return r;
  }
  const values = cleanValues(r.model);
  const version: Version = { id: uid(), at: Date.now(), by, kind: options.kind ?? 'model', message, code, values };
  const first = !model.value;
  show(r.model, !first);
  update({ code, values, assets, versions: [...project.value!.versions, version] });
  return r;
}

let valueTimer: ReturnType<typeof setTimeout> | undefined;
export function setValue(key: string, value: ParamValue): void {
  const p = project.value;
  if (!p) return;
  update({ values: { ...p.values, [key]: value } });
  clearTimeout(valueTimer);
  valueTimer = setTimeout(() => void applyValues('you'), 120);
}

export async function applyValues(by: Author): Promise<{ ok: true; model: ModelData } | { ok: false; error: ModelError }> {
  const p = project.value!;
  const { r, current } = await rebuild(p.code, p.values, p.assets, p.id);
  if (!current || project.value?.id !== p.id) return r;
  if (!r.ok) {
    problem.value = r.error;
    return r;
  }
  show(r.model, true);
  const values = cleanValues(r.model);
  const versions = [...project.value!.versions];
  const last = versions.at(-1);
  const entry: Version = { id: uid(), at: Date.now(), by, kind: 'sizes', message: '', code: p.code, values };
  if (last?.kind === 'sizes' && last.by === by && last.code === p.code) versions[versions.length - 1] = { ...entry, id: last.id };
  else versions.push(entry);
  update({ values, versions });
  return r;
}

export async function restore(id: string, by: Author = 'you') {
  const v = project.value?.versions.find((x) => x.id === id);
  if (!v) return { ok: false as const, error: { phase: 'internal' as const, message: `There is no version "${id}".` } };
  return applyCode(v.code, by, v.message || t('log.sizes'), { values: v.values, kind: 'restore' });
}

export async function open(p: Project, byAi = false): Promise<void> {
  // Projects saved by version 0.1 have no chat yet.
  p = { ...p, chat: p.chat ?? [], chatId: p.chatId ?? uid() };
  if (byAi) p = { ...p, ...chatHooks.carry() };
  else chatHooks.leave();
  if (busy.value !== 'start') busy.value = 'build';
  await flush();
  batch(() => {
    project.value = p;
    model.value = null;
    problem.value = null;
    selection.value = null;
    pickMode.value = 'none';
    explode.value = 0;
    dialog.value = '';
  });
  stage.viewer?.setExplode(0);
  stage.viewer?.setModel(null, false);
  if (!p.code) return void (busy.value = '');
  const { r, current } = await rebuild(p.code, p.values, p.assets, p.id);
  if (!current) return;
  if (r.ok) {
    show(r.model, false);
    if (!Object.keys(p.values).length) {
      const values = cleanValues(r.model);
      update({ values, versions: p.versions.map((v, i) => (i === p.versions.length - 1 ? { ...v, values } : v)) });
    } else update({});
  } else problem.value = r.error;
}

export const openExample = (id: ExampleId) => {
  const e = EXAMPLES.find((x) => x.id === id)!;
  return open(newProject(t(`examples.${id}.title`), e.code, 'example', t('log.example')));
};

export async function start(): Promise<void> {
  try {
    const last = await db.getSetting<string>('last');
    const p = last ? await db.load(last) : undefined;
    if (p) return await open(p);
  } catch {
    say(t('error.storage'), true);
  }
  await openExample('push-snail');
}

const MODEL_FILES = /\.(step|stp|stl|3mf|obj)$/i;
export const canImport = (name: string) => MODEL_FILES.test(name);

/** Imported files become assets that model code can use through k.imported(). */
export async function importModel(name: string, bytes: Uint8Array, intoCurrent: boolean): Promise<boolean> {
  const safe = name.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(-100);
  const q = JSON.stringify(safe);
  const code = `// Imported from ${safe.replace(/[\r\n]/g, '')}
export const params = {
  scale: { label: ${JSON.stringify(t('import.scale'))}, value: 1, min: 0.1, max: 30, step: 0.1, unit: 'x' },
};

export default function build(p, k) {
  const parts = k.imported(${q});
  return {
    parts: parts.map((part, i) => ({
      ...part,
      name: parts.filter((x) => x.name === part.name).length > 1 ? \`\${part.name} \${i + 1}\` : part.name,
      shape: p.scale === 1 || !part.shape.scale ? part.shape : part.shape.scale(p.scale, [0, 0, 0]),
    })),
  };
}
`;
  if (!intoCurrent) await open(newProject(safe.replace(MODEL_FILES, '')));
  const assets = [...project.value!.assets.filter((a) => a.name !== safe), { name: safe, bytes }];
  if (intoCurrent) {
    update({ assets });
    say(t('import.added', { name: safe }));
    return true;
  }
  const r = await applyCode(code, 'import', t('import.log', { name: safe }), { assets, values: {} });
  if (!r.ok) say(t('import.failed', { reason: r.error.message }), true);
  return r.ok;
}

export function addComment(at: Pick, text: string): void {
  const m = model.value, p = project.value;
  if (!m || !p) return;
  const part = m.parts[at.part];
  const c: Comment = { id: uid(), at: Date.now(), part: part.name, face: at.face, faceInfo: faceInfo(m, at.part, at.face), point: at.point, normal: at.normal, text, status: 'open' };
  update({ comments: [...p.comments, c] });
}
export function changeComment(id: string, change: Partial<Comment> | null): void {
  const p = project.value;
  if (p) update({ comments: change ? p.comments.map((c) => (c.id === id ? { ...c, ...change } : c)) : p.comments.filter((c) => c.id !== id) });
}
export function addReference(r: Omit<Reference, 'id'>): void {
  if (project.value) update({ references: [...project.value.references, { ...r, id: uid() }] });
}

/** Describes a face in words an AI can use: flat or curved, direction, size, middle. */
export function faceInfo(m: ModelData, part: number, face: number): string {
  const { positions: p, indices: ix, faceOf, normals } = m.parts[part].mesh;
  let area = 0;
  const c = [0, 0, 0], nor = [0, 0, 0];
  let first: number[] | null = null, flat = true;
  for (let t = 0; t < faceOf.length; t++) {
    if (faceOf[t] !== face) continue;
    const [a, b, d] = [ix[t * 3] * 3, ix[t * 3 + 1] * 3, ix[t * 3 + 2] * 3];
    const u = [0, 1, 2].map((k) => p[b + k] - p[a + k]), v = [0, 1, 2].map((k) => p[d + k] - p[a + k]);
    const x = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const s = Math.hypot(x[0], x[1], x[2]) / 2;
    area += s;
    for (let k = 0; k < 3; k++) {
      c[k] += (s * (p[a + k] + p[b + k] + p[d + k])) / 3;
      nor[k] += x[k] / 2;
    }
    const nn = [normals[a], normals[a + 1], normals[a + 2]];
    first ??= nn;
    if (nn[0] * first[0] + nn[1] * first[1] + nn[2] * first[2] < 0.999) flat = false;
  }
  const r = (x: number) => Math.round(x * 10) / 10;
  if (!area) return 'face';
  const l = Math.hypot(...nor) || 1;
  const mid = c.map((x) => r(x / area)).join(', ');
  return flat ? `flat face, facing (${nor.map((x) => r(x / l)).join(', ')}), ${r(area)} mm2, middle (${mid})` : `curved face, ${r(area)} mm2, middle (${mid})`;
}
