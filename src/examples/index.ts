import hingedBox from './hinged-box.js?raw';
import pencilBox from './pencil-box.js?raw';
import phoneStand from './phone-stand.js?raw';
import pushSnail from './push-snail.js?raw';
import wallBracket from './wall-bracket.js?raw';

/** Titles and descriptions live in the language files under `examples.<id>`. */
export const EXAMPLES = [
  { id: 'push-snail', code: pushSnail },
  { id: 'hinged-box', code: hingedBox },
  { id: 'wall-bracket', code: wallBracket },
  { id: 'phone-stand', code: phoneStand },
  { id: 'pencil-box', code: pencilBox },
] as const;
export type ExampleId = (typeof EXAMPLES)[number]['id'];
