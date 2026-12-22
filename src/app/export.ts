import { zipSync } from 'fflate';
import { APP_NAME, APP_VERSION } from '../config';
import { write3mf, writeStl } from '../core/formats';
import { layOnPlate } from '../core/plate';
import { bedOf } from '../core/printers';
import { runCheck } from './analysis';
import { saveFile } from './files';
import { kernel, model, project } from './store';

export type ExportFormat = '3mf' | 'stl' | 'step';
export interface ExportJob { format: ExportFormat; parts: number[]; separate: boolean; plate: boolean }

const TYPE = { '3mf': 'model/3mf', stl: 'model/stl', step: 'model/step', zip: 'application/zip' };

/** Builds the file. `faceted` lists meshes that went into a STEP file as flat triangles. */
export async function exportFile(job: ExportJob): Promise<{ name: string; type: string; bytes: Uint8Array; faceted: string[] }> {
  const title = project.value!.name;
  if (!model.value || !job.parts.length) throw new Error('empty');
  if (job.format === 'step') {
    const { bytes, faceted } = await kernel.exportStep(job.parts);
    return { name: `${title}.step`, type: TYPE.step, bytes, faceted };
  }
  const all = await kernel.fineMeshes();
  let parts = job.parts.map((i) => all[i]).filter(Boolean);
  if (job.plate) {
    const c = await runCheck();
    parts = layOnPlate(parts, job.parts.map((i) => c.parts[i].best.quat), bedOf(project.value!.printer));
  }
  const make = (list: typeof parts, name: string) => (job.format === 'stl' ? writeStl(list.map((p) => p.mesh), name) : write3mf(list, name, `${APP_NAME} ${APP_VERSION}`));
  if (!job.separate || parts.length === 1) return { name: `${title}.${job.format}`, type: TYPE[job.format], bytes: make(parts, title), faceted: [] };
  const files: Record<string, Uint8Array> = {};
  for (const p of parts) {
    const base = p.name.replace(/[^\p{L}\p{N}._ -]/gu, '-');
    let name = `${base}.${job.format}`;
    for (let i = 2; files[name]; i++) name = `${base} ${i}.${job.format}`;
    files[name] = make([p], p.name);
  }
  return { name: `${title}.zip`, type: TYPE.zip, bytes: zipSync(files), faceted: [] };
}

export async function exportAndSave(job: ExportJob): Promise<string[]> {
  const f = await exportFile(job);
  saveFile(f.name, f.bytes, f.type);
  return f.faceted;
}
