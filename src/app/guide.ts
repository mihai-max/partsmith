import { fillFactor, guessMaterial } from '../core/materials';
import { assemblySteps, groupParts } from '../core/guide';
import { Pdf } from '../core/pdf';
import { templatePages, templateSvg, type Outline } from '../core/templates';
import type { AssemblyStep, ModelData, PartData, Vec3 } from '../shared/types';
import { analyse, checks, checkKey, runCheck } from './analysis';
import { saveFile } from './files';
import { n, t } from './i18n';
import { model, project, stage } from './store';
import { direction } from './ui/CheckPanel';

export const steps = (m: ModelData): AssemblyStep[] => assemblySteps(m, (part, parent) => (parent ? { title: t('make.guide.add', { part }), text: t('make.guide.addTo', { part, parent }) } : { title: t('make.guide.place', { part }), text: '' }));

/** Shows step `k`: earlier parts in place, new parts lifted by `lift` (0..1), later parts hidden. */
export function showStep(m: ModelData, k: number | null, lift = 0): void {
  if (k === null) return void stage.viewer?.showStep(null);
  const list = steps(m), size = Math.hypot(...m.parts.reduce((s, p) => s.map((v, i) => Math.max(v, p.max[i] - p.min[i])), [0, 0, 0]));
  stage.viewer?.showStep(m.parts.map((p) => {
    const at = list.findIndex((s) => s.parts.includes(p.name));
    const from: Vec3 = list[at]?.from ?? [0, 0, size * 0.5];
    // The first step has nothing to come towards, unless it says so.
    const move = at === k && (k > 0 || list[at].from) && !(k === 0 && p.name === list[0].parts[0]);
    if (move) stage.viewer?.include(p.min.map((v, i) => v + Math.min(0, from[i])) as Vec3, p.max.map((v, i) => v + Math.max(0, from[i])) as Vec3);
    return { visible: at >= 0 && at <= k, offset: move ? (from.map((v) => v * lift) as Vec3) : undefined };
  }));
}

export function weight(p: PartData): number {
  const mat = guessMaterial(p.material, p.process);
  return (p.volume / 1000) * mat.density * (mat.printed ? fillFactor(p.volume, p.area, 0.9, 0.2) : 1);
}

export function howTo(m: ModelData, i: number): string {
  const p = m.parts[i], out: string[] = [];
  const c = checks.value?.key === checkKey() ? checks.value.result.parts[i] : undefined;
  if (p.process === 'print') {
    if (c) out.push(t('check.orientation', { how: direction(c.best.up) }) + '.', c.best.overhang < 5 ? t('check.noSupport') + '.' : t('check.support', { area: n(c.best.overhang / 100, 1) }) + '.');
    out.push(t('make.guide.weight', { g: n(weight(p), 0) }));
  } else if (p.process === 'cut') out.push(t('make.guide.cut', { material: p.material }));
  else out.push(t('make.guide.buy'));
  if (p.note) out.push(p.note);
  return out.join(' ');
}

const plates = (m: ModelData) => groupParts(m).filter((g) => g.first.process === 'cut');
const outline = (p: PartData) => analyse<Outline>('outline', { positions: p.mesh.positions, indices: p.mesh.indices });
const labels = () => ({ check: t('make.guide.scale'), page: t('make.guide.page'), glue: t('make.guide.glue') });

export async function saveSvg(part: PartData): Promise<void> {
  saveFile(`${project.value!.name} ${part.name}.svg`, templateSvg(await outline(part), part.name, t('make.guide.scale')), 'image/svg+xml');
}

export async function buildPdf(page: 'a4' | 'letter', what: 'guide' | 'templates'): Promise<Uint8Array> {
  const m = model.value!, title = project.value!.name;
  const pdf = new Pdf();
  const [W, H] = page === 'a4' ? [210, 297] : [215.9, 279.4], M = 18, width = W - 2 * M;
  if (what === 'guide') {
    if (m.parts.some((p) => p.process === 'print')) await runCheck();
    let y = 0;
    const fresh = () => (pdf.addPage(W, H), (y = M));
    const need = (h: number) => { if (y + h > H - M) fresh(); };
    const para = (s: string, x = M, size = 10.5, bold = false, w = width) => {
      for (const l of pdf.wrap(s, w, size, bold)) (need(size * 0.5), (y += size * 0.47), pdf.text(x, y, l, size, { bold }));
    };
    const picture = (w: number, h: number) => {
      const px = Math.round(w * 9), py = Math.round(h * 9), url = stage.viewer!.snapshot('iso', px, py, 'image/jpeg');
      const bytes = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
      need(h + 4);
      pdf.jpeg(M, y, w, h, bytes, px, py);
      y += h + 4;
    };
    fresh();
    para(title, M, 22, true);
    y += 4;
    const lift = (stage.viewer as any).explode as number;
    stage.viewer!.setExplode(0);
    stage.viewer!.showStep(null);
    picture(width, 100);
    para(t('make.guide.parts'), M, 15, true);
    y += 2;
    for (const g of groupParts(m)) {
      need(16);
      para(`${g.parts.length} × ${g.parts.length > 1 ? g.parts.map((i) => m.parts[i].name).join(', ') : g.first.name}`, M, 11, true);
      para(`${g.first.max.map((v, k) => n(v - g.first.min[k], 1)).join(' × ')} mm${g.first.material ? `, ${g.first.material}` : ''}. ${howTo(m, g.parts[0])}`, M + 6, 10, false, width - 6);
      y += 2.5;
    }
    for (const b of m.buy) (para(`${b.qty} × ${b.name}`, M, 11, true), b.note && para(b.note, M + 6, 10, false, width - 6), (y += 2.5));
    fresh();
    para(t('make.guide.steps'), M, 15, true);
    steps(m).forEach((s, k) => {
      y += 4;
      need(s.parts.length ? 92 : 20);
      para(`${k + 1}. ${s.title}`, M, 12, true);
      if (s.text) para(s.text);
      y += 2;
      if (s.parts.length) (showStep(m, k, 1), picture(110, 68));
    });
    stage.viewer!.showStep(null);
    stage.viewer!.setExplode(lift);
  }
  for (const g of plates(m)) {
    const name = g.parts.length > 1 ? `${g.parts.length} × ${g.parts.map((i) => m.parts[i].name).join(', ')}` : g.first.name;
    templatePages(pdf, await outline(g.first), { name, page, labels: labels() });
  }
  return pdf.output(title);
}

export async function savePdf(page: 'a4' | 'letter', what: 'guide' | 'templates'): Promise<void> {
  saveFile(`${project.value!.name} ${t(what === 'guide' ? 'make.guide.title' : 'make.guide.templates')}.pdf`, await buildPdf(page, what), 'application/pdf');
}
