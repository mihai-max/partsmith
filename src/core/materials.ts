export interface Material {
  id: string;
  /** g/cm3 */
  density: number;
  /** Stiffness in MPa (N/mm2). */
  E: number;
  nu: number;
  /** Yield or, for brittle materials, breaking stress in MPa. */
  strength: number;
  /** Share of the strength that remains between printed layers. 1 for material that is not printed. */
  layer: number;
  printed: boolean;
}

/** Typical catalogue values, rounded. Real parts vary with brand, moisture, temperature and printer settings. */
export const MATERIALS: Material[] = [
  { id: 'PLA', density: 1.24, E: 2800, nu: 0.35, strength: 48, layer: 0.55, printed: true },
  { id: 'PETG', density: 1.27, E: 1900, nu: 0.38, strength: 42, layer: 0.6, printed: true },
  { id: 'ABS', density: 1.04, E: 1950, nu: 0.36, strength: 34, layer: 0.5, printed: true },
  { id: 'ASA', density: 1.07, E: 1950, nu: 0.36, strength: 36, layer: 0.5, printed: true },
  { id: 'PA12', density: 1.01, E: 1450, nu: 0.39, strength: 40, layer: 0.65, printed: true },
  { id: 'TPU', density: 1.21, E: 40, nu: 0.45, strength: 9, layer: 0.8, printed: true },
  { id: 'Plywood', density: 0.68, E: 7000, nu: 0.3, strength: 30, layer: 1, printed: false },
  { id: 'MDF', density: 0.75, E: 2800, nu: 0.25, strength: 18, layer: 1, printed: false },
  { id: 'Beech', density: 0.71, E: 12000, nu: 0.35, strength: 60, layer: 1, printed: false },
  { id: 'Acrylic', density: 1.19, E: 3100, nu: 0.37, strength: 65, layer: 1, printed: false },
  { id: 'Cardboard', density: 0.15, E: 400, nu: 0.3, strength: 2, layer: 1, printed: false },
  { id: 'Aluminium', density: 2.7, E: 69000, nu: 0.33, strength: 215, layer: 1, printed: false },
  { id: 'Steel', density: 7.85, E: 210000, nu: 0.3, strength: 235, layer: 1, printed: false },
];

/** Finds a material in free text such as "4 mm plywood" or "Steel rod". */
export function guessMaterial(text: string, process: string): Material {
  const s = text.toLowerCase();
  const alias: [RegExp, string][] = [
    [/petg/, 'PETG'], [/\bpla/, 'PLA'], [/\babs/, 'ABS'], [/\basa/, 'ASA'], [/nylon|pa ?12|pa6|polyamid/, 'PA12'], [/tpu|flex|rubber|gummi/, 'TPU'],
    [/ply|sperrholz|multiplex/, 'Plywood'], [/mdf/, 'MDF'], [/beech|buche|dowel|wood|holz|d[üu]bel/, 'Beech'], [/acryl|plexi|pmma/, 'Acrylic'],
    [/cardboard|karton|pappe|carton/, 'Cardboard'], [/alu/, 'Aluminium'], [/steel|stahl|metal|screw|bolt|rod/, 'Steel'],
  ];
  const id = alias.find(([re]) => re.test(s))?.[1] ?? (process === 'cut' ? 'Plywood' : process === 'buy' ? 'Steel' : 'PLA');
  return MATERIALS.find((m) => m.id === id)!;
}

/** Share of the volume that is really filled: solid skin plus sparse core. */
export function fillFactor(volume: number, area: number, skin: number, infill: number): number {
  if (volume <= 0) return 1;
  const shell = Math.min(volume, area * skin);
  return Math.min(1, (shell + (volume - shell) * infill) / volume);
}
