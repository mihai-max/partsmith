import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { ready, settled } from './helpers';

const parts = (page: Page) => page.evaluate(() => (window as any).__partsmith.model()?.parts.map((p: any) => ({ name: p.name, volume: p.volume, kind: p.kind, color: p.color, size: p.max.map((v: number, i: number) => v - p.min[i]) })));

test('export every format, import it again, and use a project file', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Projects' }).click();
  await page.getByRole('button', { name: /^Hinged box/ }).click();
  await settled(page);
  const before = await parts(page);
  await page.getByRole('tab', { name: 'Make' }).click();
  await page.getByLabel('Parts', { exact: true }).selectOption('all');
  const files: { name: string; buffer: Buffer }[] = [];
  for (const f of ['3mf', 'stl', 'step']) {
    await page.getByLabel('Format').selectOption(f);
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: `Save ${f.toUpperCase()}` }).click()]);
    expect(d.suggestedFilename()).toBe(`Hinged box.${f}`);
    files.push({ name: d.suggestedFilename(), buffer: readFileSync(await d.path()) });
  }
  await page.getByRole('button', { name: 'Projects' }).click();
  const [pd] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save as a file' }).click()]);
  files.push({ name: pd.suggestedFilename(), buffer: readFileSync(await pd.path()) });
  await page.getByRole('button', { name: 'Close' }).click();

  const total = (l: any[]) => l.reduce((s, p) => s + p.volume, 0);
  for (const f of files) {
    await page.getByRole('button', { name: 'Projects' }).click();
    await page.getByRole('dialog').locator('input[type=file]').setInputFiles({ name: f.name, mimeType: '', buffer: f.buffer });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await settled(page);
    const after = await parts(page);
    expect(Math.abs(total(after) / total(before) - 1), f.name).toBeLessThan(f.name.endsWith('.step') || f.name.endsWith('.partsmith') ? 1e-6 : 2e-3);
    if (f.name.endsWith('.3mf')) expect(after.map((p: any) => [p.name, p.color.toUpperCase()])).toEqual(before.map((p: any) => [p.name, p.color.toUpperCase()]));
    if (f.name.endsWith('.step')) expect(after.map((p: any) => p.kind)).toEqual(['solid', 'solid', 'solid']);
    if (f.name.endsWith('.partsmith')) await expect(page.locator('.versions li').first()).toContainText('Example opened');
  }
});

test('a broken file gives a clear message and keeps the app alive', async ({ page }) => {
  await ready(page);
  for (const [name, text] of [['bad.stl', 'x'.repeat(300)], ['bad.step', 'not a step file'], ['bad.partsmith', 'zip?']]) {
    await page.getByRole('button', { name: 'Projects' }).click();
    await page.getByRole('dialog').locator('input[type=file]').setInputFiles({ name, mimeType: '', buffer: Buffer.from(text) });
    await expect(page.locator('.toast.bad')).toBeVisible();
    await settled(page);
    if (await page.getByRole('dialog').count()) await page.getByRole('button', { name: 'Close' }).click();
  }
});
