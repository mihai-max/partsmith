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

export interface ProjectInfo { id: string; name: string; updatedAt: number }

export const db = {
  async list(): Promise<ProjectInfo[]> {
    const all = await run<Project[]>('projects', 'readonly', (s) => s.getAll());
    return all.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })).sort((a, b) => b.updatedAt - a.updatedAt);
  },
  load: (id: string) => run<Project | undefined>('projects', 'readonly', (s) => s.get(id)),
  save: (p: Project) => run('projects', 'readwrite', (s) => s.put(p)),
  remove: (id: string) => run('projects', 'readwrite', (s) => s.delete(id)),
  getSetting: <T>(key: string) => run<T | undefined>('settings', 'readonly', (s) => s.get(key)),
  setSetting: (key: string, value: unknown) => run('settings', 'readwrite', (s) => s.put(value, key)),
};
