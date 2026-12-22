// Builds the installers for this system into release/. More options go to electron-builder: npm run desktop:dist -- --x64 --arm64
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = ['--config', 'electron-builder.yml', '--publish', 'never', ...process.argv.slice(2)];
// The workflow passes secrets that are not set as empty texts.
for (const k of Object.keys(process.env)) if (/^(WIN_)?CSC_|^APPLE_/.test(k) && !process.env[k]) delete process.env[k];
// Macs with an Apple chip start only signed programs. Without a certificate the app gets a signature that names nobody;
// the hardened runtime would then refuse to load Electron's own libraries.
if (!process.env.CSC_LINK && !process.env.CSC_NAME) args.push('-c.mac.identity=-', '-c.mac.hardenedRuntime=false', '-c.mac.notarize=false');
process.exit(spawnSync(process.execPath, ['node_modules/electron-builder/cli.js', ...args], { cwd: root, stdio: 'inherit' }).status ?? 1);
