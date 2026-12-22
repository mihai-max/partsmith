// Puts together what the desktop app consists of, in dist-desktop/. Needs dist/, so run "npm run build" first.
// app/ becomes the archive inside the app. outside/ stays as plain files next to it.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = (...p) => join(root, ...p), app = at('dist-desktop/app'), outside = at('dist-desktop/outside');
if (!existsSync(at('dist/sandbox.html'))) throw new Error('Run "npm run build" first.');
rmSync(at('dist-desktop'), { recursive: true, force: true });
await build({ root, configFile: at('vite.desktop.config.ts'), logLevel: 'warn' });

// Installers are compressed as a whole, so the .br and .gz copies would only add weight.
const lgpl = at('dist/vendor/replicad-opencascadejs');
cpSync(at('dist'), join(app, 'page'), { recursive: true, filter: (f) => !/\.(br|gz|map)$/.test(f) && basename(f) !== basename(lgpl) });
// Under the LGPL everyone may put in a version of their own. The archive is checked at start, so these files are not in it.
cpSync(lgpl, join(outside, 'replicad-opencascadejs'), { recursive: true, filter: (f) => !/\.(br|gz)$/.test(f) });
cpSync(at('desktop/icon.png'), join(app, 'icon.png'));

const pkg = JSON.parse(readFileSync(at('package.json'), 'utf8'));
writeFileSync(join(app, 'package.json'), `${JSON.stringify({
  name: pkg.name, productName: 'Partsmith', version: pkg.version, description: pkg.description, license: pkg.license, type: 'module', main: 'main.js',
  homepage: 'https://github.com/mihai-max/partsmith', repository: pkg.repository, author: 'The Partsmith contributors', desktopName: 'partsmith.desktop',
}, null, 2)}\n`);

// Electron 45 loads its program on first use, not during "npm ci". Its two licence files come with it.
if (spawnSync(process.execPath, [at('node_modules/electron/install.js')], { stdio: 'inherit' }).status) throw new Error('Electron could not be downloaded.');
const licences = join(outside, 'licences');
mkdirSync(licences);
for (const [from, to] of [['LICENSE', 'partsmith.txt'], ['NOTICE', 'notice.txt'], ['dist/licences.txt', 'third-party.txt'], ['node_modules/electron/dist/LICENSE', 'electron.txt'], ['node_modules/electron/dist/LICENSES.chromium.html', 'chromium.html']]) cpSync(at(from), join(licences, to));
console.log('desktop app ready in dist-desktop/');
