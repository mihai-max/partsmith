import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// electron-builder calls this before it packs. "false" tells it that there is nothing to install or collect:
// main.js is one bundled file. Otherwise it would take every package from node_modules into the app.
export const beforeBuild = () => false;

/** Electron's template asks macOS for the camera, the microphone and Bluetooth. Without these texts macOS refuses them outright. */
export function afterPack({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'darwin') return;
  const file = join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents/Info.plist'), text = readFileSync(file, 'utf8');
  const less = text.replace(/\s*<key>NS\w+UsageDescription<\/key>\s*<string>[^<]*<\/string>/g, '');
  if (less === text || less.includes('UsageDescription')) throw new Error('Info.plist looks different from what scripts/desktop-hooks.mjs expects.');
  writeFileSync(file, less);
}
