export const params = {
  width: { label: 'Width', value: 90, min: 50, max: 180, step: 1, group: 'Box' },
  depth: { label: 'Depth', value: 60, min: 40, max: 140, step: 1, group: 'Box' },
  height: { label: 'Height', value: 35, min: 20, max: 100, step: 1, group: 'Box' },
  wall: { label: 'Wall', value: 2.4, min: 1.2, max: 5, step: 0.2, group: 'Box' },
  pin: { label: 'Pin diameter', value: 3, min: 2, max: 5, step: 0.5, group: 'Hinge' },
  gap: { label: 'Hinge play', value: 0.4, min: 0.2, max: 0.8, step: 0.05, group: 'Hinge' },
  open: { label: 'Opens to', value: 110, min: 60, max: 170, step: 5, unit: '°', group: 'Hinge' },
};

export default function build(p, k) {
  const { width: w, depth: d, height: h, wall: t, gap } = p;
  const lidT = Math.max(t, 2);
  const R = p.pin / 2 + 2.2;
  const axis = { y: d + R + gap, z: h };
  const inner = w * 0.4; // the lid knuckle sits between two box knuckles
  const side = w * 0.18;

  const knuckle = (x0, length, up) => {
    const barrel = k.cylinder({ r: R, h: length, at: [x0, axis.y, axis.z], axis: 'X' });
    const web = up
      ? k.box({ size: [length, axis.y - d + 4, lidT], at: [x0, d - 4, h] })
      : k.prism({ plane: 'YZ', h: length, at: [x0, 0, 0], points: [[d - t / 2, h - R * 3], [d - t / 2, h - 0.4], [axis.y, h - 0.4], [axis.y + R * 0.6, h - R * 0.8]] });
    return k.fuse(barrel, web);
  };
  const bore = (r) => k.cylinder({ r, h: w + 20, at: [-10, axis.y, axis.z], axis: 'X' });

  let box = k.box({ size: [w, d, h], round: 4 });
  box = box.cut(k.box({ size: [w - 2 * t, d - 2 * t, h], at: [t, t, t], round: Math.max(0.6, 4 - t) }));
  const x1 = (w - inner) / 2 - gap - side;
  const x2 = (w + inner) / 2 + gap;
  box = k.fuse(box, knuckle(x1, side, false), knuckle(x2, side, false)).cut(bore(p.pin / 2 + 0.05));

  let lid = k.box({ size: [w, d, lidT], at: [0, 0, h], round: 4 });
  const tab = k.box({ size: [22, 10, lidT], at: [w / 2, -5, h], center: 'x', round: 3 });
  lid = k.fuse(lid, tab, knuckle((w - inner) / 2, inner, true)).cut(bore(p.pin / 2 + gap / 2));

  const length = x2 + side - x1;
  const pin = k.cylinder({ r: p.pin / 2, h: length, at: [x1, axis.y, axis.z], axis: 'X' });

  return {
    parts: [
      { name: 'Box', shape: box, color: '#35608F', note: 'Print with the opening up. The hinge webs slope, so they need no support.' },
      { name: 'Lid', shape: lid, color: '#E0A030', note: 'Print upside down, with the outer face on the bed.' },
      { name: 'Pin', shape: pin, color: '#9AA5AD', process: 'buy', material: 'Steel rod', note: `Steel rod, ${p.pin} mm, cut to ${length.toFixed(0)} mm.` },
    ],
    joints: [
      { type: 'hinge', name: 'Lid hinge', parent: 'Box', child: 'Lid', origin: [w / 2, axis.y, axis.z], axis: [-1, 0, 0], range: [0, p.open], speed: 12 },
      { type: 'fixed', name: 'Pin in box', parent: 'Box', child: 'Pin' },
    ],
    steps: [
      { title: 'Clean the bores', text: `Run a ${p.pin} mm drill through the three hinge bores by hand. The lid must turn freely, the box should hold the pin.`, parts: ['Box'] },
      { title: 'Set the lid in place', text: 'Lower the lid so that its hinge barrel drops between the two barrels of the box.', parts: ['Lid'], from: [0, 0, 40] },
      { title: 'Push in the pin', text: 'Push the pin in from one side until it is flush at both ends. A drop of glue at the outer end keeps it there.', parts: ['Pin'], from: [90, 0, 0] },
    ],
  };
}
