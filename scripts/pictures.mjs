// Photographs the example parts for the start screen with the app's own viewer. Run it after a change to an example:
//   npm run sandbox && node scripts/pictures.mjs
// It writes public/examples/<id>.webp and src/examples/pictures.json with the measured sizes.
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
/** Every picture has the same scale, so that the parts keep their true size next to each other. */
const PX_PER_MM = 4;
/** Direction from the part to the camera: steep, because the mat on the start screen is seen from above. */
const CAMERA = { 'push-snail': [-0.5, -1, 1.05], 'hinged-box': [0.45, -1, 1.1], 'wall-bracket': [-1, -0.55, 0.95], 'phone-stand': [0.4, -1, 1], 'pencil-box': [-0.4, -1, 1.25] };

const cache = mkdtempSync(join(tmpdir(), 'pictures-'));
const server = await createServer({
  root, configFile: false, cacheDir: cache, logLevel: 'error',
  oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } }, server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
});
await server.listen();
const browser = await chromium.launch();
const list = {};
let total = 0;
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, colorScheme: 'light', locale: 'en-GB' });
  page.on('pageerror', (e) => console.error(e.message));
  await page.goto(server.resolvedUrls.local[0]);
  mkdirSync(join(root, 'public/examples'), { recursive: true });
  for (const [id, camera] of Object.entries(CAMERA)) {
    await page.evaluate(async (id) => {
      // The development server hands out the same modules that the app itself runs on.
      const s = await import('/src/app/store.ts');
      while (s.busy.value) await new Promise((r) => setTimeout(r, 100));
      await s.openExample(id);
      if (!s.model.value) throw new Error(`${id} was not built: ${s.problem.value?.message}`);
    }, id);
    const shot = await page.evaluate(async ({ camera, pxPerMm }) => {
      const { stage } = await import('/src/app/store.ts');
      const v = stage.viewer, { min, max } = v.bounds;
      const size = max.map((x, i) => x - min[i]);
      // Room for the shadow. The next model gets a new box.
      v.box.expandByScalar(Math.hypot(...size) * 0.2);
      const room = v.bounds.max.map((x, i) => x - v.bounds.min[i]);
      // The distance the viewer picks for a square picture, turned into a picture size that gives the wanted scale at the middle of the part.
      const half = (v.camera.fov * Math.PI) / 360, distance = (Math.hypot(...room) / 2) * 1.12 / Math.sin(half);
      const px = Math.round(2 * distance * Math.tan(half) * pxPerMm), over = 2;
      const [mat, shade] = v.helpers.children, sun = v.sun.position.clone(), background = v.scene.background;
      mat.visible = false;
      shade.material.opacity = 0.62;
      const lamps = v.scene.children.filter((o) => o.isLight && o !== v.sun);
      for (const l of lamps) l.intensity *= 1.35;
      // The suns turn with the camera, so that every shadow on the mat falls to the same side.
      const turn = Math.atan2(camera[0], -camera[1]);
      const target = v.sun.target.position, r = sun.distanceTo(target);
      const read = async (url) => {
        const img = new Image();
        img.src = url;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = c.height = px;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, px, px);
        return g.getImageData(0, 0, px, px).data;
      };
      // Many weak suns around the real one give a soft shadow that is darkest where the part touches the mat.
      const suns = 40, dark = new Float64Array(px * px * 4), light = new Float64Array(px * px * 4);
      for (let i = 0; i < suns; i++) {
        const a = i * 2.39996, d = Math.sqrt((i + 0.5) / suns) * 0.4;
        const x = -0.3 + Math.cos(a) * d, y = 0.05 + Math.sin(a) * d;
        v.sun.position.copy(target).add({ x: (x * Math.cos(turn) - y * Math.sin(turn)) * r, y: (x * Math.sin(turn) + y * Math.cos(turn)) * r, z: 0.9 * r });
        // The same picture on black and on white tells how much of the ground shows through each pixel.
        for (const [sum, ground] of [[dark, '#000000'], [light, '#ffffff']]) {
          v.scene.background = background.clone().set(ground);
          const data = await read(v.snapshot(camera, px * over, px * over));
          for (let k = 0; k < data.length; k++) sum[k] += data[k] / suns;
        }
      }
      v.sun.position.copy(sun);
      v.scene.background = background;
      mat.visible = true;
      for (const l of lamps) l.intensity /= 1.35;
      const out = new ImageData(px, px);
      let x0 = px, y0 = px, x1 = 0, y1 = 0;
      for (let k = 0; k < dark.length; k += 4) {
        const alpha = Math.min(1, Math.max(0, 1 - (light[k] + light[k + 1] + light[k + 2] - dark[k] - dark[k + 1] - dark[k + 2]) / 765));
        if (alpha < 0.012) continue;
        for (let c = 0; c < 3; c++) out.data[k + c] = dark[k + c] / alpha;
        out.data[k + 3] = alpha * 255;
        const x = (k / 4) % px, y = Math.floor(k / 4 / px);
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      }
      const c = document.createElement('canvas');
      c.width = x1 - x0 + 1;
      c.height = y1 - y0 + 1;
      c.getContext('2d').putImageData(out, -x0, -y0);
      return { url: c.toDataURL('image/webp', 0.82), width: c.width, height: c.height, size: size.map((x) => Math.round(x)), cut: x0 === 0 || y0 === 0 || x1 === px - 1 || y1 === px - 1 };
    }, { camera, pxPerMm: PX_PER_MM });
    if (shot.cut) throw new Error(`${id}: the shadow does not fit into the picture.`);
    const file = Buffer.from(shot.url.split(',')[1], 'base64');
    writeFileSync(join(root, `public/examples/${id}.webp`), file);
    list[id] = { width: Math.round((shot.width / PX_PER_MM) * 10) / 10, height: Math.round((shot.height / PX_PER_MM) * 10) / 10, size: shot.size };
    total += file.length;
    console.log(`${id}: ${shot.size.join(' x ')} mm, ${shot.width} x ${shot.height} pixels, ${Math.round(file.length / 1024)} KB`);
  }
  // `width` and `height` are what the picture covers on the mat, `size` is the model, all in millimetres.
  writeFileSync(join(root, 'src/examples/pictures.json'), `${JSON.stringify(list, null, 1)}\n`);
  console.log(`${Math.round(total / 1024)} KB in all`);
} finally {
  await browser.close();
  await server.close();
  rmSync(cache, { recursive: true, force: true });
}
