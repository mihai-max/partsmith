import type { Vec3 } from '../shared/types';

/** Usable build space in mm. Labels name common printers of that size as orientation, not as endorsement. */
export const PRINTERS: { id: string; label: string; bed: Vec3 }[] = [
  { id: 'bed-180', label: '180 × 180 × 180 (A1 mini, Prusa Mini)', bed: [180, 180, 180] },
  { id: 'bed-220', label: '220 × 220 × 250 (Ender 3)', bed: [220, 220, 250] },
  { id: 'bed-250', label: '250 × 210 × 220 (Prusa MK4)', bed: [250, 210, 220] },
  { id: 'bed-256', label: '256 × 256 × 256 (Bambu P1, X1, A1)', bed: [256, 256, 256] },
  { id: 'bed-350', label: '350 × 350 × 350 (Voron 350)', bed: [350, 350, 350] },
];

export function bedOf(id: string): Vec3 {
  const custom = /^custom:(\d{2,4})x(\d{2,4})x(\d{2,4})$/.exec(id);
  if (custom) return [+custom[1], +custom[2], +custom[3]];
  return (PRINTERS.find((p) => p.id === id) ?? PRINTERS[3]).bed;
}
