// Rebuilds and restarts the server on every change and runs Vite for the page, on every platform.
import { spawn, spawnSync } from 'node:child_process';
const vite = 'node_modules/vite/bin/vite.js';
const build = [vite, 'build', '--config', 'vite.server.config.ts'];
if (spawnSync(process.execPath, build, { stdio: 'inherit' }).status) process.exit(1);
const run = (args) => spawn(process.execPath, args, { stdio: 'inherit' }).on('exit', (c) => process.exit(c ?? 0));
run([...build, '--watch', '--logLevel', 'warn']);
run(['--watch', '--env-file-if-exists=.env', 'dist-server/index.js']);
run([vite]);
