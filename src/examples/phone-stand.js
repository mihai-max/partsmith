export const params = {
  width: { label: 'Width', value: 72, min: 50, max: 120, step: 1 },
  angle: { label: 'Lean', value: 66, min: 50, max: 80, step: 1, unit: '°' },
  height: { label: 'Back height', value: 95, min: 60, max: 150, step: 1 },
  pocket: { label: 'Phone thickness', value: 13, min: 8, max: 25, step: 0.5 },
  wall: { label: 'Wall', value: 5, min: 3, max: 9, step: 0.5 },
  cable: { label: 'Cable slot', value: true },
};

export default function build(p, k) {
  const { width: w, wall: t, pocket } = p;
  const lean = ((90 - p.angle) * Math.PI) / 180;
  const reach = p.height * Math.sin(lean);
  const depth = t + pocket + reach + t * 3;

  const base = k.box({ size: [w, depth, t], center: 'x', round: 4 });
  const lip = k.box({ size: [w, t, t + 14], center: 'x' }).fillet(Math.min(1.5, t * 0.4), (e) => e.inDirection('X').inPlane('XY', t + 14));
  const back = k
    .box({ size: [w, t, p.height], center: 'x' })
    .fillet(6, (e) => e.inDirection('Y').inPlane('XY', p.height))
    .rotate(-(90 - p.angle), [0, 0, 0], [1, 0, 0])
    .translate([0, t + pocket, t * 0.6]);

  // Two ribs carry the back plate, so a tap on the screen does not make it swing.
  const top = p.height * 0.62;
  const rib = k.prism({
    plane: 'YZ',
    h: t,
    points: [
      [t + pocket + 2, t / 2],
      [depth - 4, t / 2],
      [t + pocket + top * Math.sin(lean) + t / 2, t + top * Math.cos(lean)],
    ],
  });
  let body = k.fuse(base, lip, back, rib.translate([-w * 0.3 - t / 2, 0, 0]), rib.translate([w * 0.3 - t / 2, 0, 0]));

  if (p.cable) body = body.cut(k.box({ size: [14, t + pocket + 2, 40], at: [0, -1, t], center: 'x' }));

  return {
    parts: [{ name: 'Stand', shape: body, color: '#3E7C8C', material: 'PLA', note: 'Print it lying on one side: the layers then run along the back plate and it needs no support.' }],
    steps: [{ title: 'Print and use', text: 'Remove any strings from the cable slot. Pass the cable through the slot from below and set the phone on the ledge.', parts: ['Stand'] }],
    loadCase: { part: 'Stand', fixedNear: [0, depth / 2 + 10, 0], loadedNear: [0, t + pocket + (p.height / 2) * Math.sin(lean), t * 0.6 + (p.height / 2) * Math.cos(lean)], force: [0, 6, -4] },
  };
}
