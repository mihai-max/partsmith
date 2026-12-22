import { bedOf } from '../core/printers';
import { checkSettings, runCheck } from './analysis';
import { model, project } from './store';
import { registerTools, text } from './tools';

const r = (v: number, d = 2) => Number(v.toFixed(d));

registerTools({
  async check_printability({ min_wall = 1.2, min_gap = 0.2, overhang_degrees = 45 }) {
    if (!model.value) return text('No model is open yet.', true);
    checkSettings.value = { minWall: min_wall, minGap: min_gap, overhangDeg: overhang_degrees };
    const c = await runCheck();
    const out = [`Printer space ${bedOf(project.value!.printer).join(' x ')} mm.`];
    for (const p of c.parts.filter((x) => x.process === 'print')) {
      const thin = p.wall && p.wall.min < min_wall - 0.01 && p.wall.share > 0.0005;
      out.push(`"${p.name}": ${p.closed ? 'closed solid' : `NOT CLOSED (${p.openEdges} bad edges)`}; thinnest wall ${p.wall ? `${r(p.wall.min)} mm at (${p.wall.at.map((v) => r(v, 1)).join(', ')})${thin ? ` TOO THIN on ${r(p.wall.share * 100, 1)} % of the surface` : ''}` : 'unknown'}; best printed with ${p.best.up.map((v) => r(v)).join(', ')} pointing up, size ${p.best.size.map((v) => r(v, 0)).join(' x ')} mm${p.best.fits ? '' : ' DOES NOT FIT'}, needs support for ${r(p.best.overhang / 100, 1)} cm2 (as modelled: ${r(p.asModelled.overhang / 100, 1)} cm2).`);
    }
    const over = c.pairs.filter((x) => x.overlap > 0.5);
    out.push(over.length ? `OVERLAPS: ${over.map((x) => `"${x.a}" and "${x.b}" by ${r(x.overlap, 1)} mm3`).join('; ')}` : 'No parts overlap.');
    const tight = c.pairs.filter((x) => x.moving && x.overlap <= 0.5 && x.gap < min_gap - 0.005);
    if (tight.length) out.push(`Little play: ${tight.map((x) => `"${x.a}" and "${x.b}" ${x.gap < 0.005 ? 'touch (fine if one rests on the other)' : `${r(x.gap)} mm`}`).join('; ')}`);
    if (c.sweep.length) out.push(`COLLISIONS while moving: ${c.sweep.map((h) => `joint "${h.joint}" at ${r(h.at, 0)}: "${h.a}" hits "${h.b}"`).join('; ')}`);
    else if (c.swept.length) out.push(`No collisions over the range of: ${c.swept.join(', ')}.`);
    return text(out.join('\n'));
  },
});
