export const params = {
  reach: { label: 'Reach', value: 120, min: 60, max: 220, step: 5 },
  height: { label: 'Plate height', value: 90, min: 50, max: 160, step: 5 },
  width: { label: 'Width', value: 40, min: 24, max: 80, step: 1 },
  thick: { label: 'Thickness', value: 6, min: 3, max: 12, step: 0.5 },
  rib: { label: 'Rib', value: true },
  screw: { label: 'Screw', value: 'M5', options: ['M4', 'M5', 'M6'] },
};

export default function build(p, k) {
  const { reach: l, height: h, width: w, thick: t } = p;
  const d = { M4: 4.5, M5: 5.5, M6: 6.6 }[p.screw];

  const plate = k.box({ size: [w, t, h], center: 'x' });
  const arm = k.box({ size: [w, l, t], at: [0, 0, h - t], center: 'x' }).fillet(Math.min(10, w / 4), (e) => e.inDirection('Z').inPlane('XZ', -l));
  let body = k.fuse(plate, arm);
  if (p.rib) body = k.fuse(body, k.prism({ plane: 'YZ', h: t, at: [-t / 2, 0, 0], points: [[t / 2, h * 0.14], [t / 2, h - t / 2], [l * 0.82, h - t / 2]] }));

  // Countersunk screw holes, left and right of the rib.
  const x = w / 2 - Math.max(d, w * 0.2);
  for (const sx of [-x, x])
    for (const z of [h * 0.2, h * 0.72]) {
      body = body.cut(k.cylinder({ r: d / 2, h: t * 3, at: [sx, -t, z], axis: 'Y' }));
      body = body.cut(k.cone({ r1: d / 2, r2: d, h: d / 2, at: [sx, t - d / 2 + 0.01, z], axis: 'Y' }));
    }

  return {
    parts: [{ name: 'Bracket', shape: body, color: '#8A5A9E', material: 'PETG', note: 'Strongest when printed on its side, with support below the rib. Upside down it needs no support, but the layers of the plate are then pulled apart by the load.' }],
    buy: [
      { name: `Countersunk screw ${p.screw} x 40`, qty: 4, note: 'Match the length to your wall.' },
      { name: 'Wall plug', qty: 4, note: 'To suit the screw and the wall.' },
    ],
    steps: [
      { title: 'Mark the holes', text: 'Hold the bracket against the wall, level the arm and mark the four holes.', parts: ['Bracket'] },
      { title: 'Drill and fix', text: 'Drill, insert the plugs and tighten the screws crosswise. Load the arm only after all four screws are tight.', parts: [] },
    ],
    ground: ['Bracket'],
    loadCase: { part: 'Bracket', fixedNear: [0, 0, h / 2], loadedNear: [0, l * 0.9, h], force: [0, 0, -50] },
  };
}
