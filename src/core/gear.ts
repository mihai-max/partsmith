export interface GearSpec {
  teeth: number;
  module: number;
  pressureAngle?: number;
  /** Total play between two meshing flanks, in mm. Half is taken from each gear. */
  backlash?: number;
}

export interface GearOutline {
  pitchRadius: number;
  tipRadius: number;
  rootRadius: number;
  /** One tooth centred on angle 0: root start, flank start, flank mid, flank end (upper side). Angles in radians. */
  flank: { r: number; a: number }[];
  toothAngle: number;
}

const inv = (phi: number) => Math.tan(phi) - phi;

export function gearOutline({ teeth, module, pressureAngle = 20, backlash = 0.15 }: GearSpec): GearOutline {
  if (!(teeth >= 8 && teeth <= 400) || !Number.isInteger(teeth)) throw new Error('A gear needs a whole number of teeth between 8 and 400.');
  if (!(module >= 0.3 && module <= 50)) throw new Error('The gear module must be between 0.3 and 50 mm.');
  const alpha = (pressureAngle * Math.PI) / 180;
  const rp = (teeth * module) / 2;
  const rb = rp * Math.cos(alpha);
  const ra = rp + module;
  const rf = Math.max(rp - 1.25 * module, module * 0.5);
  const half = Math.PI / (2 * teeth) - backlash / 2 / (2 * rp);
  const at = (r: number) => half + inv(alpha) - inv(Math.acos(Math.min(1, rb / r)));
  // Never let the tip come to a point.
  let tip = ra;
  while (at(tip) * tip < 0.12 * module && tip > rp) tip -= module * 0.02;
  const start = Math.max(rb, rf);
  const mid = (start + tip) / 2;
  const flank = [
    { r: rf, a: Math.min(at(start), Math.PI / teeth - 0.02 / teeth) },
    { r: start, a: at(start) },
    { r: mid, a: at(mid) },
    { r: tip, a: at(tip) },
  ];
  return { pitchRadius: rp, tipRadius: tip, rootRadius: rf, flank, toothAngle: (2 * Math.PI) / teeth };
}
