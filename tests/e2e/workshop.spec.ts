import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { aiClient, ready, settled } from './helpers';

const example = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Projects' }).click();
  await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  await settled(page);
};

test('check, move, load and make work for a person', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  await example(page, 'Hinged box');
  await page.getByRole('tab', { name: 'Check' }).click();
  await expect(page.locator('.part-check')).toHaveCount(2);
  await expect(page.locator('.tool-side')).toContainText('No parts overlap');
  await page.getByRole('tab', { name: 'Move' }).click();
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await expect(page.locator('.trace figcaption')).toContainText('110 °');
  await example(page, 'Wall bracket');
  await page.getByRole('tab', { name: 'Load' }).click();
  await page.getByLabel('Detail').selectOption('quick');
  await page.getByRole('button', { name: 'Run load test' }).click();
  await expect(page.locator('.verdict')).toContainText('Holds');
  await example(page, 'Plywood pencil box');
  await page.getByRole('tab', { name: 'Make' }).click();
  await page.getByRole('button', { name: /^Show the 4 steps/ }).click();
  await page.getByRole('button', { name: 'Next step' }).click();
  await expect(page.locator('.step')).toContainText('2. Glue two sides');
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save guide as PDF' }).click()]);
  const file = test.info().outputPath('guide.pdf');
  await d.saveAs(file);
  expect(readFileSync(file).subarray(0, 5).toString()).toBe('%PDF-');
  try { console.log(execFileSync('pdfinfo', [file]).toString().split('\n').filter((l) => /Pages|Page size/.test(l)).join(' ')); } catch { /* pdfinfo is optional */ }
  expect(errors).toEqual([]);
});

test('the AI can check, simulate and stress-test', async ({ page, baseURL }) => {
  await ready(page);
  await example(page, 'Wall bracket');
  const ai = await aiClient(page, baseURL!);
  expect((await ai.call('check_printability')).text).toContain('closed solid');
  const s = await ai.call('stress_test', { detail: 'quick' });
  expect(s.text).toMatch(/Safety factor [\d.]+/);
  expect(s.images).toHaveLength(1);
  await example(page, 'Push-along snail');
  const m = await ai.call('simulate_motion', { push: { direction: '-x', speed_mm_s: 400 }, seconds: 1.5 });
  expect(m.text).toContain('Shell turns');
  expect(m.images).toHaveLength(3);
});

test('an app connects through the consent page', async ({ page, baseURL, request }) => {
  await ready(page);
  const reg = await (await request.post('/oauth/register', { data: { client_name: 'Test app', redirect_uris: ['http://127.0.0.1:9/cb'] } })).json();
  const { createHash, randomBytes } = await import('node:crypto');
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 's1' });
  let back = '';
  page.on('request', (r) => { if (r.url().startsWith('http://127.0.0.1:9/')) back = r.url(); });
  await page.goto(`/oauth/authorize?${q}`);
  await expect(page.locator('.consent')).toContainText('Test app');
  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect.poll(() => back).toContain('state=s1');
  const code = new URL(back).searchParams.get('code')!;
  const tok = await (await request.post('/oauth/token', { form: { grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: 'http://127.0.0.1:9/cb', code_verifier: verifier } })).json();
  expect(tok.access_token).toMatch(/^psm_/);
});

test('German, and a phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.getByLabel('Language').selectOption('de');
  await expect(page.getByRole('tab', { name: 'Bauen' })).toBeVisible();
  for (const name of ['Chat', 'Prüfen', 'Bewegen', 'Belasten', 'Bauen']) {
    await page.locator('.tabs').getByRole('tab', { name }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name).toBe(true);
  }
});
