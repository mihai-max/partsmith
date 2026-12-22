import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ready, settled } from './helpers';

const parts = (page: Page) => page.evaluate(() => (window as any).__partsmith.model()?.parts.map((p: any) => ({ name: p.name, volume: p.volume, kind: p.kind, color: p.color, size: p.max.map((v: number, i: number) => v - p.min[i]) })));
const home = (page: Page) => page.getByRole('button', { name: 'Partsmith: Start' }).click();
const file = (page: Page) => page.getByLabel('Open a file');

test('export every format, import it again, and use a project file', async ({ page }) => {
  await ready(page);
  await home(page);
  await page.getByRole('button', { name: /^Hinged box/ }).click();
  await page.waitForFunction(() => (window as any).__partsmith.model()?.parts.length === 3);
  await settled(page);
  const before = await parts(page);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await page.getByLabel('Parts', { exact: true }).selectOption('all');
  const files: { name: string; buffer: Buffer }[] = [];
  for (const f of ['3mf', 'stl', 'step']) {
    await page.getByRole('radio', { name: new RegExp(`^${f}`, 'i') }).check();
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: `Save ${f.toUpperCase()}` }).click()]);
    expect(d.suggestedFilename()).toBe(`Hinged box.${f}`);
    files.push({ name: d.suggestedFilename(), buffer: readFileSync(await d.path()) });
  }
  await home(page);
  const [pd] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save Hinged box as a file' }).click()]);
  expect(pd.suggestedFilename()).toBe('Hinged box.partsmith');
  files.push({ name: pd.suggestedFilename(), buffer: readFileSync(await pd.path()) });

  const total = (l: any[]) => l.reduce((s, p) => s + p.volume, 0);
  for (const f of files) {
    await file(page).setInputFiles({ name: f.name, mimeType: '', buffer: f.buffer });
    await expect(page.locator('.stage')).toBeVisible();
    await page.waitForFunction(() => (window as any).__partsmith.model());
    await settled(page);
    const after = await parts(page);
    expect(Math.abs(total(after) / total(before) - 1), f.name).toBeLessThan(f.name.endsWith('.step') || f.name.endsWith('.partsmith') ? 1e-6 : 2e-3);
    if (f.name.endsWith('.3mf')) expect(after.map((p: any) => [p.name, p.color.toUpperCase()])).toEqual(before.map((p: any) => [p.name, p.color.toUpperCase()]));
    if (f.name.endsWith('.step')) expect(after.map((p: any) => p.kind)).toEqual(['solid', 'solid', 'solid']);
    if (f.name.endsWith('.partsmith')) expect(await page.evaluate(() => (window as any).__partsmith.project().versions[0].message)).toBe('Example opened');
    await home(page);
  }
});

test('a broken file gives a clear message and keeps the app alive', async ({ page }) => {
  await page.goto('/');
  for (const [name, text, message] of [['bad.partsmith', 'zip?', 'not a project file'], ['bad.xyz', 'x', 'Use a STEP'], ['bad.stl', 'x'.repeat(300), 'could not be opened'], ['bad.step', 'not a step file', 'could not be opened']]) {
    await file(page).setInputFiles({ name, mimeType: '', buffer: Buffer.from(text) });
    await expect(page.locator('.toast.bad')).toContainText(message);
    await settled(page);
    if (await page.locator('.home').count() === 0) await home(page);
  }
  await page.getByRole('button', { name: /^Hinged box/ }).click();
  await page.waitForFunction(() => (window as any).__partsmith.model()?.parts.length === 3);
});
