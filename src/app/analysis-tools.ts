import { bedOf } from '../core/printers';
import { checkSettings, runCheck } from './analysis';
import { faceNear } from '../core/pick';
import type { Vec3 } from '../shared/types';
import { goodFactor, load, paint, runLoad, startSettings } from './load';
import { defaults, rest, settings, showFrame, simulate } from './motion';
import { model, project, stage, tab } from './store';
import { image, registerTools, text, type ToolAnswer } from './tools';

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
  async simulate_motion({ motors = {}, hold_base = false, gravity = true, push, drop_mm = 0, seconds = 3 }): Promise<ToolAnswer> {
    const m = model.value;
    if (!m) return text('No model is open yet.', true);
    const known = m.joints.filter((j) => j.type === 'hinge' || j.type === 'slide').map((j) => j.name);
    const wrong = Object.keys(motors).filter((k) => !known.includes(k));
    if (wrong.length) return text(`No such joint: ${wrong.join(', ')}. Joints: ${known.join(', ') || 'none'}.`, true);
    tab.value = 'move';
    await new Promise((ok) => setTimeout(ok, 50));
    const d = defaults(m);
    const s = { ...d, hold: hold_base || m.ground.length > 0, gravity, seconds, drop: drop_mm, pushOn: !!push, pushDir: push?.direction ?? '-x', pushSpeed: push?.speed_mm_s ?? 300, motors: Object.fromEntries(known.map((k) => [k, { on: !!motors[k], speed: motors[k] ?? 0 }])) };
    settings.value = s;
    const res = await simulate(s);
    const shots = [0, 0.5, 1].map((f) => { showFrame(f * (res.frames - 1)); return image(stage.viewer!.snapshot('iso', 560, 420, 'image/jpeg')); });
    rest();
    const lines = [
      res.unstable ? 'The simulation became UNSTABLE, so do not trust it. Usual causes: overlapping parts or extreme speeds.' : '',
      ...res.traces.map((x) => `Joint "${x.joint}": from ${r(x.values[0], 1)} to ${r(x.values.at(-1)!, 1)} ${x.unit === '°' ? 'degrees' : 'mm'}, lowest ${r(Math.min(...x.values), 1)}, highest ${r(Math.max(...x.values), 1)}`),
      `Base: tilted by ${r(res.tilt, 0)} degrees at the end${res.tilt > 35 ? ' (IT FALLS OVER)' : ''}, moved by (${res.travel.map((v) => r(v, 0)).join(', ')}) mm.`,
      res.touches.length ? `Contacts between parts: ${res.touches.slice(0, 12).map((x) => `"${x.a}" and "${x.b}" after ${r(x.at, 2)} s`).join('; ')}` : 'No contacts between parts, apart from joints.',
      `Total mass ${r(res.masses.reduce((a, b) => a + b, 0), 0)} g. Pictures: start, middle, end. Rigid bodies and simplified contact shapes, so treat it as an estimate.`,
    ];
    return { content: [...shots, { type: 'text', text: lines.filter(Boolean).join('\n') }] };
  },
  async stress_test({ held_near, loaded_near, force, material, infill_percent, skin_mm, layers, whole_assembly = false, detail = 'normal' }): Promise<ToolAnswer> {
    const m = model.value;
    if (!m) return text('No model is open yet.', true);
    tab.value = 'load';
    await new Promise((ok) => setTimeout(ok, 50));
    const d = startSettings(m);
    const s = {
      ...d, held: held_near ? held_near.map((p: Vec3) => faceNear(m, p)) : d.held, loaded: loaded_near ? loaded_near.map((p: Vec3) => faceNear(m, p)) : d.loaded,
      ...(force ? { newton: Math.hypot(...(force as Vec3)), direction: 'free' as const, vector: force as Vec3 } : {}),
      material: material ?? d.material, infill: infill_percent ?? d.infill, skin: skin_mm ?? d.skin, layers: layers ?? d.layers, whole: whole_assembly, detail,
    };
    if (!s.held.length || !s.loaded.length) return text('The model has no loadCase. Give held_near, loaded_near and force.', true);
    load.value = s;
    const names = (f: { part: number; face: number }[]) => f.map((x) => `face ${x.face} of "${m.parts[x.part].name}"`).join(', ');
    let run;
    try {
      run = await runLoad(s);
    } catch (e) {
      const why: Record<string, string> = { 'no-support': 'the held faces do not touch the part', 'no-load': 'the loaded face is not connected to the held face, or the force is zero. Parts with play between them pass on no load', 'load-on-support': 'the force acts only on the held face', 'no-solution': 'the calculation found no stable result' };
      return text(`The stress test failed: ${why[(e as Error).message] ?? (e as Error).message}. Held: ${names(s.held)}. Loaded: ${names(s.loaded)}.`, true);
    }
    const q = run.result, sf = 1 / Math.max(1e-6, q.worst.use);
    paint('use', goodFactor(q));
    const shot = image(stage.viewer!.snapshot('iso', 800, 600));
    return { content: [shot, { type: 'text', text: [
      `Estimate for ${r(s.newton, 1)} N. Held: ${names(s.held)}. Loaded: ${names(s.loaded)}.`,
      `Safety factor ${r(sf, 1)} (${sf >= 3 ? 'holds with a good reserve' : sf >= 1.5 ? 'holds, with little reserve' : sf >= 1 ? 'close to the limit' : 'LIKELY TO BREAK or stay bent'}), so it carries about ${r(sf * s.newton, 0)} N.`,
      `Weakest spot: "${m.parts[run.parts[q.worst.body]].name}" at (${q.worst.at.map((v) => r(v, 1)).join(', ')})${q.worst.layer ? ', limited by the bond between printed layers' : ''}. Highest stress ${r(q.peak.stress, 1)} MPa at (${q.peak.at.map((v) => r(v, 1)).join(', ')}). Largest movement ${r(q.maxShift, 3)} mm.`,
      `Material ${s.material}, infill ${s.infill} %, skin ${s.skin} mm, layers ${s.layers}. ${q.cellCount} cells, about ${r(q.across, 1)} across the walls${q.across < 2.5 ? ' (coarse: use detail "fine")' : ''}. A coarser grid differs by ${r(run.agree, 0)} %.`,
      `Picture: colour shows the share of what the material holds, red is overloaded, movement exaggerated ${goodFactor(q)} times. Ignored: impacts, fatigue, heat, creep, loose joints, screw threads. Tell the user that this is an estimate.`,
    ].join('\n') }] };
  },
});
