import { signal } from '@preact/signals';
import { LIMITS, PROJECT_EXT } from '../config';
import { db } from './db';
import { t } from './i18n';
import { unpackProject } from './project';
import { addReference, canImport, importModel, open, say, screen, settingsPage } from './store';

const MAX_SIDE = 1600;
/** Shrinks the picture and re-encodes it, which also strips GPS data and other metadata. */
export async function shrinkPicture(file: File): Promise<{ name: string; mime: string; bytes: Uint8Array }> {
  // An image element also reads SVG sketches, and runs no scripts in them.
  const url = URL.createObjectURL(file), img = new Image();
  try {
    img.src = url;
    await img.decode();
  } finally {
    URL.revokeObjectURL(url);
  }
  const vector = file.type === 'image/svg+xml', w = img.naturalWidth || 800, h = img.naturalHeight || 800;
  const s = Math.min(vector ? 4 : 1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error())), 'image/jpeg', 0.86));
  return { name: file.name.slice(0, 200), mime: 'image/jpeg', bytes: new Uint8Array(await blob.arrayBuffer()) };
}
export async function addPicture(file: File): Promise<void> {
  addReference({ ...(await shrinkPicture(file)), note: '' });
}

export type Picture = { name: string; mime: string; bytes: Uint8Array };
const MAX_PICTURES = 6;
/** What the start screen has in its field. It lives here, so that a look at an example does not lose it and dropped pictures reach it. */
export const newPart = signal<{ text: string; pictures: Picture[] }>({ text: '', pictures: [] });
export async function attach(files: Iterable<File>): Promise<void> {
  for (const f of files) {
    try {
      if (!f.type.startsWith('image/')) throw new Error();
      const x = await shrinkPicture(f);
      if (newPart.value.pictures.length >= MAX_PICTURES) return say(t('start.manyPictures', { n: MAX_PICTURES }), true);
      newPart.value = { ...newPart.value, pictures: [...newPart.value.pictures, x] };
    } catch {
      say(t('start.badPicture', { name: f.name }), true);
    }
  }
}

export async function openFile(f: File, intoCurrent = false): Promise<void> {
  if (f.size > LIMITS.importBytes) return say(t('import.big', { mb: LIMITS.importBytes / 1024 / 1024 }), true);
  if (f.type.startsWith('image/') && screen.value === 'start') return attach([f]);
  if (f.type.startsWith('image/')) return addPicture(f).catch(() => say(t('import.type'), true));
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (f.name.endsWith(PROJECT_EXT)) {
    try {
      const p = unpackProject(bytes);
      await db.save(p).catch(() => {});
      return await open(p);
    } catch {
      return say(t('project.bad'), true);
    }
  }
  if (!canImport(f.name)) return say(t('import.type'), true);
  settingsPage.value = '';
  await importModel(f.name, bytes, intoCurrent);
}

