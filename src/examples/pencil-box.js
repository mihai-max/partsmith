// Cut from flat sheet with a saw or a laser. The guide prints full-size templates.
export const params = {
  width: { label: 'Width', value: 100, min: 60, max: 260, step: 5 },
  depth: { label: 'Depth', value: 80, min: 50, max: 200, step: 5 },
  height: { label: 'Height', value: 100, min: 50, max: 200, step: 5 },
  sheet: { label: 'Sheet thickness', value: 4, min: 2, max: 10, step: 0.5 },
  fingers: { label: 'Fingers per corner', value: 5, min: 3, max: 9, step: 2, unit: '' },
};

export default function build(p, k) {
  const { width: w, depth: d, height: h, sheet: t, fingers: n } = p;
  const f = h / n;

  // A panel outline of size b x h. `odd` says which fingers stick out.
  const panel = (b, odd) => {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const x = (i % 2 === 0) === odd ? b : b - t;
      pts.push([x, i * f], [x, (i + 1) * f]);
    }
    for (let i = n - 1; i >= 0; i--) {
      const x = (i % 2 === 0) === odd ? 0 : t;
      pts.push([x, (i + 1) * f], [x, i * f]);
    }
    return pts.filter((q, i) => i === 0 || q[0] !== pts[i - 1][0] || q[1] !== pts[i - 1][1]);
  };
  const front = k.prism({ plane: 'XZ', h: t, points: panel(w, true), at: [0, t, 0] });
  const side = k.prism({ plane: 'YZ', h: t, points: panel(d, false) });
  const arch = k.cylinder({ r: Math.min(w * 0.22, 26), h: 4 * t, at: [w / 2, -2 * t, h], axis: 'Y' });

  const wood = { process: 'cut', material: `${t} mm plywood` };
  return {
    parts: [
      { name: 'Front', shape: front.cut(arch), color: '#D9B078', ...wood },
      { name: 'Back', shape: front.translate([0, d - t, 0]), color: '#D9B078', ...wood },
      { name: 'Left side', shape: side, color: '#C29555', ...wood },
      { name: 'Right side', shape: side.translate([w - t, 0, 0]), color: '#C29555', ...wood },
      { name: 'Bottom', shape: k.box({ size: [w - 2 * t, d - 2 * t, t], at: [t, t, 0] }), color: '#A87B42', ...wood },
    ],
    buy: [{ name: 'Wood glue', qty: 1, note: '' }, { name: 'Sandpaper, 180 grit', qty: 1, note: '' }],
    steps: [
      { title: 'Cut the panels', text: 'Stick the templates onto the sheet and cut along the lines. Cut on the waste side; a tight finger can be filed, a loose one cannot.', parts: [] },
      { title: 'Glue two sides to the bottom', text: 'Glue the left side and the back to the bottom panel. Check the corner with a square.', parts: ['Bottom', 'Left side', 'Back'], from: [-40, 40, 0] },
      { title: 'Close the box', text: 'Add the right side, then the front. Hold everything with tape until the glue is dry.', parts: ['Right side', 'Front'], from: [40, -40, 0] },
      { title: 'Sand the corners', text: 'Sand the fingers flush.', parts: [] },
    ],
  };
}
