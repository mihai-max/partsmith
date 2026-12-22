// Collects the licence texts of everything that is shipped into dist/licences.txt and THIRD_PARTY_LICENSES.
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const seen = new Map();
const add = (name, from) => {
  let dir = from;
  while (dir.length >= root.length - 1 && !existsSync(join(dir, 'node_modules', name))) dir = join(dir, '..');
  const at = join(dir, 'node_modules', name);
  if (!existsSync(join(at, 'package.json')) || seen.has(at)) return;
  const p = read(join(at, 'package.json'));
  const files = readdirSync(at).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f));
  seen.set(at, { name, version: p.version, licence: typeof p.license === 'string' ? p.license : p.license?.type ?? 'see text', url: p.homepage || p.repository?.url || p.repository || '', texts: files.map((f) => readFileSync(join(at, f), 'utf8').trim()) });
  for (const d of Object.keys(p.dependencies ?? {})) add(d, at);
};
const pkg = read(join(root, 'package.json'));
for (const d of Object.keys(pkg.dependencies)) add(d, root);
for (const d of ['@fontsource/barlow', '@fontsource/barlow-semi-condensed']) add(d, root);
const list = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
const intro = `Third-party software shipped with this project\n\n${list.map((l) => `${l.name} ${l.version}: ${l.licence}`).join('\n')}\n
replicad-opencascadejs is a WebAssembly build of Open CASCADE Technology under the LGPL 2.1. It is shipped unmodified as the
separate files vendor/replicad-opencascadejs/replicad_single.js and replicad_single.wasm. You may replace both files with your
own build. Source: https://github.com/sgenoud/replicad (packages/replicad-opencascadejs) and https://dev.opencascade.org\n`;
const out = [intro, ...list.map((l) => `${'='.repeat(100)}\n${l.name} ${l.version} (${l.licence})\n${typeof l.url === 'string' ? l.url : ''}\n\n${l.texts.join('\n\n') || `Licence: ${l.licence}. The package contains no licence file.`}\n`)].join('\n');
writeFileSync(join(root, 'THIRD_PARTY_LICENSES'), out);
if (existsSync(join(root, 'dist'))) writeFileSync(join(root, 'dist/licences.txt'), out);
console.log(`${list.length} packages: ${[...new Set(list.map((l) => l.licence))].join(', ')}`);
