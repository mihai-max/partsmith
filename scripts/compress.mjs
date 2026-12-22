// Writes .br and .gz next to large text and WASM files. The geometry kernel shrinks to about a quarter.
import { fileURLToPath } from 'node:url';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const quality = Number(process.env.BROTLI_QUALITY ?? 9);
const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
let before = 0, after = 0;
for (const f of walk(fileURLToPath(new URL('../dist', import.meta.url)))) {
  if (!/\.(js|css|html|wasm|svg|txt|json)$/.test(f) || statSync(f).size < 2000) continue;
  const data = readFileSync(f);
  const br = brotliCompressSync(data, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: data.length } });
  writeFileSync(`${f}.br`, br);
  writeFileSync(`${f}.gz`, gzipSync(data, { level: 9 }));
  before += data.length;
  after += br.length;
}
console.log(`compressed ${(before / 1e6).toFixed(1)} MB to ${(after / 1e6).toFixed(1)} MB`);
