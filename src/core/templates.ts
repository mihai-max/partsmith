/** Full-size paper templates (PDF) and cutting outlines (SVG) of plate-like parts. */
import type { Vec3 } from '../shared/types';
import { turnUp } from './checks';
import { qRot } from './kinematics';
import { weld } from './mesh';
import { wrapText, type Pdf, type Rgb } from './pdf';

/** Rings in mm, outer ones and holes, seen from above with Y up; the box starts at 0,0. */
export interface Outline { rings: [number, number][][]; width: number; height: number; thickness: number }

function thinDirection(p: Float32Array, ix: Uint32Array): Vec3 {
  const bins: { n: Vec3; area: number }[] = [];
  for (let t = 0; t < ix.length; t += 3) {
    const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z);
    if (l < 1e-9) continue;
    const bin = bins.find((o) => Math.abs(o.n[0] * x + o.n[1] * y + o.n[2] * z) > 0.99999 * l);
    // The sum of parallel faces gives a steadier normal than one small triangle.
    if (bin) { const s = bin.n[0] * x + bin.n[1] * y + bin.n[2] * z < 0 ? -1 : 1; if (l > bin.area) bin.n = [(s * x) / l, (s * y) / l, (s * z) / l]; bin.area += l; }
    else if (bins.length < 600) bins.push({ n: [x / l, y / l, z / l], area: l });
  }
  const dirs: Vec3[] = [[0, 0, 1], [0, 1, 0], [1, 0, 0], ...bins.sort((a, b) => b.area - a.area).slice(0, 12).map((b) => b.n)];
  let best = dirs[0], least = Infinity;
  for (const d of dirs) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < p.length; i += 3) { const h = p[i] * d[0] + p[i + 1] * d[1] + p[i + 2] * d[2]; if (h < lo) lo = h; if (h > hi) hi = h; }
    if (hi - lo < least - 1e-4) { least = hi - lo; best = d; }
  }
  // Look at the part from the side its largest component points to.
  const big = best.reduce((a, b) => (Math.abs(b) > Math.abs(a) + 1e-6 ? b : a));
  return big < 0 ? [-best[0], -best[1], -best[2]] : best;
}

const box = (pts: [number, number][], a = 0) => {
  const c = Math.cos(a), s = Math.sin(a);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { const u = x * c + y * s, v = y * c - x * s; x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
  return { x0, y0, w: x1 - x0, h: y1 - y0 };
};

export function flatOutline(mesh: { positions: Float32Array; indices: Uint32Array }, manifold: any): Outline {
  const q = turnUp(thinDirection(mesh.positions, mesh.indices));
  // Faces are meshed one by one; join their shared edges to a closed solid.
  const solid = weld(mesh, 1e-3);
  const vert = new Float32Array(solid.positions.length);
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < vert.length; i += 3) {
    const v = qRot(q, [solid.positions[i], solid.positions[i + 1], solid.positions[i + 2]]);
    vert.set(v, i);
    lo = Math.min(lo, v[2]); hi = Math.max(hi, v[2]);
  }
  const m = new manifold.Mesh({ numProp: 3, vertProperties: vert, triVerts: new Uint32Array(solid.indices) });
  m.merge();
  const trash: { delete(): void }[] = [];
  const keep = <T extends { delete(): void }>(o: T): T => { trash.push(o); return o; };
  try {
    const cut: any = keep(keep(keep(new manifold.Manifold(m) as any).slice((lo + hi) / 2) as any).simplify(0.01) as any);
    const rings = cut.toPolygons() as [number, number][][];
    if (!rings.length) throw new Error('The part has no material at half its thickness, so it has no flat outline.');
    // Turn the smallest box around the part straight, but only when that saves paper.
    const hull = (keep(cut.hull() as any).toPolygons() as [number, number][][]).flat();
    const straight = box(hull);
    let angle = 0, area = straight.w * straight.h * (1 - 1e-4);
    hull.forEach(([x, y], i) => {
      const [u, v] = hull[(i + 1) % hull.length], a = Math.atan2(v - y, u - x), b = box(hull, a);
      if (b.w * b.h < area) { area = b.w * b.h; angle = a; }
    });
    if (angle) { const b = box(hull, angle); if (b.h > b.w) angle += Math.PI / 2; }
    const b = box(rings.flat(), angle), c = Math.cos(angle), s = Math.sin(angle);
    return { rings: rings.map((r) => r.map(([x, y]): [number, number] => [x * c + y * s - b.x0, y * c - x * s - b.y0])), width: b.w, height: b.h, thickness: hi - lo };
  } finally { for (const t of trash) t.delete(); }
}

const CHECK = 50, GAP = 10;
const f = (v: number) => String(+v.toFixed(4));
const xml = (s: string) => s.replace(/[^\t\n\r\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Paper and SVG count Y downwards; without the flip the template would be a mirror image. */
const flip = (o: Outline, dx = 0, dy = 0) => o.rings.map((r) => r.map(([x, y]): [number, number] => [x + dx, o.height - y + dy]));

/** Part from 0,0 and the check square to its right, with a 1 mm border for the line width. */
export function templateSvg(o: Outline, name: string, scaleLabel: string): string {
  const w = f(o.width + GAP + CHECK + 2), h = f(Math.max(o.height, CHECK) + 2), x = o.width + GAP;
  const d = flip(o).map((r) => `M${r.map(([a, b]) => `${f(a)} ${f(b)}`).join('L')}Z`).join('');
  const lines = [...wrapText(name, CHECK - 6, 10, true).slice(0, 4), ...wrapText(scaleLabel, CHECK - 6, 10).slice(0, 5)];
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}mm" height="${h}mm" viewBox="-1 -1 ${w} ${h}">
<title>${xml(name)}</title>
<path id="part" d="${d}" fill="none" fill-rule="evenodd" stroke="#000" stroke-width="0.1"/>
<g id="scale-check"><rect x="${f(x)}" y="0" width="${CHECK}" height="${CHECK}" fill="none" stroke="#00f" stroke-width="0.1"/>
<g font-family="Helvetica, Arial, sans-serif" font-size="3.5" fill="#00f">${lines.map((l, i) => `<text x="${f(x + 3)}" y="${f(6 + i * 4.8)}">${xml(l)}</text>`).join('')}</g></g>
</svg>
`;
}

const PAGE = { a4: [210, 297], letter: [215.9, 279.4] } as const;
const MARGIN = 10, OVERLAP = 10, FOOT = 8, PAD = 0.5;
const GREY: Rgb = [0.45, 0.45, 0.45];
const tiles = (len: number, tile: number) => (len <= tile ? 1 : Math.ceil((len - OVERLAP) / (tile - OVERLAP) - 1e-9));
const letters = (n: number): string => (n < 26 ? '' : letters(Math.floor(n / 26) - 1)) + String.fromCharCode(65 + (n % 26));

/** Rows are letters, columns are numbers. Returns the number of pages added. */
export function templatePages(pdf: Pdf, o: Outline, opts: { name: string; page: 'a4' | 'letter'; labels: { check: string; page: string; glue: string } }): number {
  const [short, long] = PAGE[opts.page], W = o.width + 2 * PAD, H = o.height + 2 * PAD;
  const plan = ([[short, long], [long, short]] as const).map(([pw, ph]) => {
    const tw = pw - 2 * MARGIN, th = ph - 2 * MARGIN - FOOT, cols = tiles(W, tw), rows = tiles(H, th);
    // Room for the check square on the first tile, below the part or to its right.
    const spot = H + GAP + CHECK + PAD <= th ? [PAD, H + GAP] : W + GAP + CHECK + PAD <= tw ? [W + GAP, PAD] : undefined;
    return { pw, ph, tw, th, cols, rows, spot, pages: cols * rows + (spot ? 0 : 1) };
  }).reduce((a, b) => (b.pages < a.pages ? b : a));
  const { pw, ph, tw, th, cols, rows, spot } = plan;
  const total = cols * rows;

  const footer = (label: string) => {
    const y = ph - MARGIN - 2, right = tw - 6 - pdf.textWidth(label, 9, true);
    pdf.text(MARGIN + 3, y, pdf.wrap(opts.name, right - 6, 9)[0], 9);
    pdf.text(pw - MARGIN - 3, y, label, 9, { bold: true, align: 'right' });
  };
  const square = (x: number, y: number) => {
    pdf.rect(x, y, CHECK, CHECK, { width: 0.2 });
    pdf.wrap(opts.labels.check, CHECK - 8, 9).slice(0, 9).forEach((l, i) => pdf.text(x + CHECK / 2, y + 8 + i * 4.2, l, 9, { align: 'center' }));
  };

  if (!spot) {
    pdf.addPage(pw, ph);
    square(MARGIN + PAD, MARGIN + PAD);
    footer(`${opts.labels.page} 0/${total}`);
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pdf.addPage(pw, ph);
      const x0 = MARGIN, y0 = MARGIN, x1 = x0 + tw, y1 = y0 + th;
      pdf.clip(x0, y0, tw, th);
      pdf.polygons(flip(o, x0 + PAD - c * (tw - OVERLAP), y0 + PAD - r * (th - OVERLAP)), { width: 0.25 });
      pdf.unclip();
      if (spot && !r && !c) square(x0 + spot[0], y0 + spot[1]);
      // Cut at the crop marks, then lay the edge on the dashed line of the next sheet.
      for (const x of [x0, x1]) for (const y of [y0, y1]) {
        const sx = x === x0 ? -1 : 1, sy = y === y0 ? -1 : 1;
        pdf.line(x + sx, y, x + sx * 6, y, { width: 0.15 });
        pdf.line(x, y + sy, x, y + sy * 6, { width: 0.15 });
      }
      const dash = { width: 0.15, color: GREY, dash: [2, 1.5] };
      if (c) pdf.line(x0 + OVERLAP, y0, x0 + OVERLAP, y1, dash);
      if (r) pdf.line(x0, y0 + OVERLAP, x1, y0 + OVERLAP, dash);
      if (c < cols - 1) {
        pdf.line(x1 - OVERLAP, y0, x1 - OVERLAP, y1, dash);
        // Shrink a long word a little before breaking it.
        const size = Math.max(3.5, Math.min(5, ...opts.labels.glue.split(/\s+/).filter(Boolean).map((t) => (5 * (OVERLAP - 1)) / pdf.textWidth(t, 5))));
        pdf.wrap(opts.labels.glue, OVERLAP - 1, size).forEach((l, i) => pdf.text(x1 - OVERLAP / 2, y0 + th / 2 + i * 2.2, l, size, { align: 'center', color: GREY }));
      }
      if (r < rows - 1) {
        pdf.line(x0, y1 - OVERLAP, x1, y1 - OVERLAP, dash);
        pdf.text(x0 + tw / 2, y1 - OVERLAP / 2 + 0.6, opts.labels.glue, 5, { align: 'center', color: GREY });
      }
      footer(`${opts.labels.page} ${letters(r)}${c + 1} (${r * cols + c + 1}/${total})`);
    }
  }
  return plan.pages;
}
