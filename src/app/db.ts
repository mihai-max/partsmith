import { APP_SLUG } from '../config';
import type { Project } from './project';

let handle: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  return (handle ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(APP_SLUG, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('projects', { keyPath: 'id' });
      r.result.createObjectStore('settings');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
  });
}

/** What the start screen shows of a project. `thumb` is a small JPEG as a data URL. */
export interface ProjectInfo { id: string; name: string; updatedAt: number; thumb?: string }

const info = (p: Project): ProjectInfo => {
  const thumb = (p.versions.at(-1) as { thumb?: string } | undefined)?.thumb;
  return { id: p.id, name: p.name, updatedAt: p.updatedAt, ...(thumb?.startsWith('data:image/jpeg;base64,') ? { thumb } : {}) };
};
const cardKey = (id: string) => `card:${id}`;

/** Changes a project and its card together. Cards live among the settings, so that older databases need no upgrade. */
async function both(change: (projects: IDBObjectStore, settings: IDBObjectStore) => void): Promise<void> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['projects', 'settings'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
    change(tx.objectStore('projects'), tx.objectStore('settings'));
  });
}

export const db = {
  /** Reads the cards only. Whole projects can hold imported files of many megabytes. */
  async list(): Promise<ProjectInfo[]> {
    const ids = await run('projects', 'readonly', (s) => s.getAllKeys());
    const cards = new Map((await run<ProjectInfo[]>('settings', 'readonly', (s) => s.getAll(IDBKeyRange.bound('card:', 'card;')))).map((c) => [c.id, c]));
    const out: ProjectInfo[] = [];
    for (const id of ids as string[]) {
      let card = cards.get(id);
      if (!card) {
        // Saved by version 0.2 or older.
        const p = await db.load(id);
        if (!p) continue;
        card = info(p);
        await db.setSetting(cardKey(id), card);
      }
      out.push(card);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  },
  load: (id: string) => run<Project | undefined>('projects', 'readonly', (s) => s.get(id)),
  save: (p: Project) => both((projects, settings) => { projects.put(p); settings.put(info(p), cardKey(p.id)); }),
  remove: (id: string) => both((projects, settings) => { projects.delete(id); settings.delete(cardKey(id)); }),
  getSetting: <T>(key: string) => run<T | undefined>('settings', 'readonly', (s) => s.get(key)),
  setSetting: (key: string, value: unknown) => run('settings', 'readwrite', (s) => s.put(value, key)),
};
