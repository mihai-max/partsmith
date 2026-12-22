import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { aiClient, ready, settled } from './helpers';

/** From the bench back to the start screen and on to an example. */
const example = async (page: Page, name: string) => {
  await page.locator('.top .brand').click();
  await page.getByRole('button', { name: new RegExp(name) }).first().click();
  await expect(page.getByLabel('Project name')).toHaveValue(name);
  await page.waitForFunction(() => (window as any).__partsmith.model(), null, { timeout: 90_000 });
  await settled(page);
};
/** Opens a tool from the rail, unless it is open already. */
const tool = async (page: Page, name: string) => {
  const tab = page.getByRole('tab', { name: new RegExp(`^${name}`) });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
};

test('check, move, load and make work for a person', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await ready(page);
  await example(page, 'Hinged box');
  await tool(page, 'Print check');
  await expect(page.locator('.verdict')).toContainText('Ready to print');
  await page.getByText('What is fine').click();
  await expect(page.locator('.part-check')).toHaveCount(2);
  await expect(page.locator('.tool-side')).toContainText('No parts overlap');
  await page.getByRole('button', { name: 'Show', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Show', exact: true }).first()).toHaveAttribute('aria-pressed', 'true');
  await tool(page, 'Motion');
  await page.getByRole('slider', { name: 'Lid hinge' }).fill('40');
  await expect(page.getByRole('button', { name: 'Back to start' })).toBeEnabled();
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await expect(page.locator('.trace figcaption')).toContainText('110 °');
  await example(page, 'Wall bracket');
  await tool(page, 'Strength');
  await expect(page.locator('.flow li.done')).toHaveCount(3);
  await page.getByLabel('Detail').selectOption('quick');
  await page.getByRole('button', { name: 'Run load test' }).click();
  await expect(page.locator('.verdict')).toContainText('Holds');
  await example(page, 'Plywood pencil box');
  await tool(page, 'Build guide');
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

test('a model with problems is counted on the rail without opening the print check', async ({ page, baseURL }) => {
  await ready(page);
  const ai = await aiClient(page, baseURL!);
  const box = (name: string, x: number, size: number) => `{ name: '${name}', shape: k.box({ size: [${size}, 20, 20], at: [${x}, 0, 0] }) }`;
  // Two parts inside each other, and one longer than the printer.
  await ai.call('write_model', { code: `export default (p, k) => ({ parts: [${box('A', 0, 20)}, ${box('B', 10, 20)}, ${box('Long', 40, 900)}] })`, message: 'bad', new_project: true });
  const rail = page.getByRole('tab', { name: /^Print check/ });
  await expect(rail.locator('.badge')).toHaveText('2');
  await tool(page, 'Print check');
  await expect(page.locator('.verdict')).toContainText('2 problems before printing');
  await expect(page.locator('.finding').first()).toContainText('overlap by');
  await tool(page, 'Sizes');
  await expect(page.locator('.tool-side')).toContainText('no sizes to adjust');
  await page.getByRole('button', { name: 'Ask in the chat' }).click();
  await expect(page.locator('.chat-side textarea').first()).toBeFocused();
  await example(page, 'Wall bracket');
  await expect(rail.locator('.badge')).toHaveCount(0);
});

test('German, and a phone screen', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'de-DE' });
  await page.goto('/');
  await page.getByRole('button', { name: /Klappbox/ }).first().click();
  await page.waitForFunction(() => (window as any).__partsmith.model(), null, { timeout: 90_000 });
  await settled(page);
  for (const name of ['Maße', 'Druckprüfung', 'Bewegung', 'Festigkeit', 'Bauanleitung', 'Verlauf']) {
    await tool(page, name);
    await expect(page.locator('.tool-side h2').first()).toHaveText(name);
    expect(await page.evaluate(() => { const b = document.querySelector('.tool-body')!; return document.documentElement.scrollWidth <= innerWidth && b.scrollWidth <= b.clientWidth; }), name).toBe(true);
  }
  // A slicer file is one click away once the export is open, also on a small screen.
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('button', { name: '3MF speichern' })).toBeInViewport({ ratio: 1 });
  await page.close();
});
