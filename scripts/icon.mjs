// Draws public/icon.svg as the pictures the desktop packages need. Run it again after every change of the SVG.
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('..', import.meta.url));
const svg = `data:image/svg+xml;base64,${readFileSync(`${root}public/icon.svg`).toString('base64')}`;
// Apple's grid puts a shape of 824 points on a canvas of 1024. Without the margin the icon looks larger than its neighbours in the Dock.
// Linux menus look only for the sizes that the icon theme lists, and 1024 is not one of them.
const files = [['desktop/icon.png', 1024, 1024], ['desktop/icon-mac.png', 1024, 824], ...[16, 24, 32, 48, 64, 128, 256, 512].map((n) => [`desktop/icons/${n}x${n}.png`, n, n])];
mkdirSync(`${root}desktop/icons`, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [file, canvas, size] of files) {
  await page.setViewportSize({ width: canvas, height: canvas });
  await page.setContent(`<style>body{margin:0;height:100vh;display:grid;place-items:center}</style><img width="${size}" height="${size}" src="${svg}">`);
  await page.locator('img').evaluate((i) => i.decode());
  await page.screenshot({ path: root + file, omitBackground: true });
  console.log(`${file}: ${size} of ${canvas} pixels`);
}
await browser.close();
