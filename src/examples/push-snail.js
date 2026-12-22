// An original design: a snail on wheels. Its shell turns while it rolls.
export const params = {
  wheel: { label: 'Wheel radius', value: 19, min: 15, max: 26, step: 0.5, group: 'Wheels' },
  tread: { label: 'Wheel width', value: 9, min: 6, max: 14, step: 0.5, group: 'Wheels' },
  pinion: { label: 'Pinion teeth', value: 14, min: 10, max: 18, step: 1, unit: '', group: 'Gears' },
  shell: { label: 'Shell teeth', value: 40, min: 30, max: 48, step: 1, unit: '', group: 'Gears' },
  play: { label: 'Axle play', value: 0.35, min: 0.2, max: 0.7, step: 0.05, group: 'Fit' },
};

export default function build(p, k) {
  const m = 1.5; // gear module
  const half = 10; // half the body width
  const rod = 3; // axle radius
  const rear = [74, 0, p.wheel];
  const front = [14, 0, p.wheel];
  const reach = ((p.pinion + p.shell) * m) / 2;
  const centre = [rear[0] - 18, 0, rear[2] + Math.sqrt(reach * reach - 18 * 18)];
  const gearY = half + 1.5;
  const gearW = 7;
  const wheelY = gearY + gearW + 2.5;

  // Body: a foot, a hump that carries the shell, and a raised head.
  const slab = (size, at, round) => k.box({ size, at, center: 'y' }).fillet(round, (e) => e.inDirection('Y'));
  const post = k.prism({
    plane: 'XZ', h: 2 * half, at: [0, half, 0],
    points: [[centre[0] - 26, p.wheel], [centre[0] + 28, p.wheel], [centre[0] + 9, centre[2]], [centre[0] - 9, centre[2]]],
  });
  const head = k.fuse(
    slab([20, 2 * half, 46], [-16, 0, p.wheel - 9], 8),
    k.cylinder({ r: 13, h: 2 * half, at: [-8, -half, p.wheel + 38], axis: 'Y' }),
  );
  const horn = (y) => k.fuse(
    k.cylinder({ r: 2.2, h: 16, at: [-10, y, p.wheel + 47] }),
    k.makeSphere(3.8).translate([-10, y, p.wheel + 64]),
  );
  let body = k.fuse(
    slab([110, 2 * half, 18], [-16, 0, p.wheel - 9], 7),
    post, k.cylinder({ r: 10, h: 2 * half, at: [centre[0], -half, centre[2]], axis: 'Y' }),
    head, horn(-6), horn(6),
  );
  for (const c of [front, rear]) body = body.cut(k.cylinder({ r: rod + p.play, h: 60, at: [c[0], -30, c[2]], axis: 'Y' }));
  body = body.cut(k.cylinder({ r: 4 + p.play, h: 60, at: [centre[0], -30, centre[2]], axis: 'Y' }));

  const axle = (c) => k.cylinder({ r: rod, h: 2 * (wheelY + p.tread), at: [c[0], -(wheelY + p.tread), c[2]], axis: 'Y' });
  const wheel = (c, y) => {
    let s = k.tube({ r: p.wheel, inner: rod + 0.1, h: p.tread, at: [c[0], y, c[2]], axis: 'Y' });
    for (let i = 0; i < 5; i++) {
      const a = (i * 2 * Math.PI) / 5;
      const r = p.wheel * 0.62;
      s = s.cut(k.cylinder({ r: p.wheel * 0.17, h: 60, at: [c[0] + r * Math.cos(a), -30 + y, c[2] + r * Math.sin(a)], axis: 'Y' }));
    }
    return s;
  };

  // The pair is laid out from the rear axle to the shell centre, so the teeth mesh.
  const direction = (Math.atan2(-(centre[2] - rear[2]), centre[0] - rear[0]) * 180) / Math.PI;
  const pair = k.gearPair({ teeth: [p.pinion, p.shell], module: m, width: gearW, bore: [2 * rod + 0.2, 0], axis: 'Y', at: [rear[0], gearY, rear[2]], direction, backlash: 0.45 });

  // A spiral of growing holes makes the snail pattern.
  const spiral = (s) => {
    const R = (p.shell * m) / 2 - 3;
    for (let i = 0; i < 11; i++) {
      const a = i * 0.72;
      const r = 9.5 + ((R - 14.5) * i) / 10;
      s = s.cut(k.cylinder({ r: 1.4 + i * 0.22, h: 60, at: [centre[0] + r * Math.cos(a), -30, centre[2] + r * Math.sin(a)], axis: 'Y' }));
    }
    return s;
  };
  const shaft = k.cylinder({ r: 4, h: gearY + half + 1.5 + gearW, at: [centre[0], -(half + 1.5 + gearW), centre[2]], axis: 'Y' });
  const shellGear = k.fuse(spiral(pair.b), shaft);
  const disc = spiral(k.tube({ r: (p.shell * m) / 2, inner: 4.1, h: gearW, at: [centre[0], -gearY - gearW, centre[2]], axis: 'Y' }));

  const wheels = [
    ['Front wheel left', front, wheelY], ['Front wheel right', front, -wheelY - p.tread],
    ['Rear wheel left', rear, wheelY], ['Rear wheel right', rear, -wheelY - p.tread],
  ];
  return {
    parts: [
      { name: 'Body', shape: body, color: '#6E8F4E', collision: 'boxes', note: 'Print lying on its side.' },
      { name: 'Front axle', shape: axle(front), color: '#9AA5AD', process: 'buy', material: 'Beech dowel', note: `Dowel, 6 mm, ${(2 * (wheelY + p.tread)).toFixed(0)} mm long.` },
      { name: 'Rear axle', shape: axle(rear), color: '#9AA5AD', process: 'buy', material: 'Beech dowel', note: `Dowel, 6 mm, ${(2 * (wheelY + p.tread)).toFixed(0)} mm long.` },
      ...wheels.map(([name, c, y]) => ({ name, shape: wheel(c, y), color: '#B8574B', collision: 'hull' })),
      { name: 'Pinion', shape: pair.a, color: '#E0A030', collision: 'none', note: 'Print flat, 100 % infill.' },
      { name: 'Shell gear', shape: shellGear, color: '#D98B4A', collision: 'none', note: 'Print flat with the shaft pointing up.' },
      { name: 'Shell disc', shape: disc, color: '#D98B4A', collision: 'none' },
    ],
    joints: [
      { type: 'hinge', name: 'Front axle turns', parent: 'Body', child: 'Front axle', origin: front, axis: [0, 1, 0] },
      { type: 'hinge', name: 'Rear axle turns', parent: 'Body', child: 'Rear axle', origin: rear, axis: [0, 1, 0], speed: -60 },
      { type: 'hinge', name: 'Shell turns', parent: 'Body', child: 'Shell gear', origin: centre, axis: [0, 1, 0] },
      { type: 'gear', name: 'Shell drive', driver: 'Rear axle turns', driven: 'Shell turns', ratio: pair.ratio },
      { type: 'fixed', name: 'Wheel 1', parent: 'Front axle', child: 'Front wheel left' },
      { type: 'fixed', name: 'Wheel 2', parent: 'Front axle', child: 'Front wheel right' },
      { type: 'fixed', name: 'Wheel 3', parent: 'Rear axle', child: 'Rear wheel left' },
      { type: 'fixed', name: 'Wheel 4', parent: 'Rear axle', child: 'Rear wheel right' },
      { type: 'fixed', name: 'Pinion on axle', parent: 'Rear axle', child: 'Pinion' },
      { type: 'fixed', name: 'Disc on shaft', parent: 'Shell gear', child: 'Shell disc' },
    ],
    buy: [{ name: 'Wood glue', qty: 1, note: 'For the wheels, the pinion and the shell disc.' }],
    steps: [
      { title: 'Fit the shell', text: 'Push the shaft of the shell gear through the upper bore of the body. It must turn without rubbing.', parts: ['Body', 'Shell gear'], from: [0, 70, 0] },
      { title: 'Close the shell', text: 'Glue the shell disc onto the end of the shaft. Leave a gap of about 1.5 mm to the body.', parts: ['Shell disc'], from: [0, -70, 0] },
      { title: 'Add the rear axle', text: 'Glue the pinion onto the dowel, slide the dowel through the rear bore and let the teeth mesh with the shell.', parts: ['Rear axle', 'Pinion'], from: [0, 80, 0] },
      { title: 'Add the front axle', text: 'Slide the second dowel through the front bore.', parts: ['Front axle'], from: [0, 80, 0] },
      { title: 'Glue the wheels', text: 'Glue one wheel onto each end of both dowels. Keep glue away from the body.', parts: wheels.map((x) => x[0]), from: [0, 0, -45] },
    ],
  };
}
