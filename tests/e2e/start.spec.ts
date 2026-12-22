import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openExample } from './helpers';

const field = (page: Page) => page.getByLabel('Describe the part');
const home = (page: Page) => page.getByRole('button', { name: 'Partsmith: Start' }).click();
const project = (page: Page) => page.evaluate(() => { const p = (window as any).__partsmith.project(); return { name: p.name, chat: p.chat.map((m: any) => m.text), pictures: p.references.map((r: any) => r.name) }; });
const SKETCH = { name: 'idea.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="9" height="9"/></svg>') };
const pictures = JSON.parse(readFileSync('src/examples/pictures.json', 'utf8'));

test('a description with a picture opens a project and reaches the AI', async ({ page }) => {
  await page.goto('/');
  await expect(field(page)).toBeFocused();
  await expect(page.getByText('Claude Code will build it.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Build part' })).toBeDisabled();
  for (const name of ['idea.svg', 'second.svg']) await page.getByLabel('Add pictures').setInputFiles({ ...SKETCH, name });
  await expect(page.locator('.thumbs img')).toHaveCount(2);
  await page.getByRole('button', { name: 'Remove second.svg' }).click();
  await field(page).fill('Build a cube');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('30 mm wide');
  await expect(field(page)).toHaveValue('Build a cube\n30 mm wide');
  await page.keyboard.press('Enter');
  await expect(page.locator('.msg.ai').last()).toContainText('cube of 30 mm', { timeout: 90_000 });
  const p = await project(page);
  expect(p.chat[0]).toBe('Build a cube\n30 mm wide');
  expect(p.pictures).toEqual(['idea.svg']);
  await home(page);
  await expect(field(page)).toHaveValue('');
});

test('without an AI the text waits in the chat', async ({ page }) => {
  await page.route('**/chat/engines', (r) => r.fulfill({ json: { engines: [{ id: 'claude-code', models: [], ready: false, problem: 'signin' }] } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Set up an AI' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await field(page).fill('A hook for a 20 mm table edge');
  await page.getByRole('button', { name: 'Build part' }).click();
  await expect(page.getByLabel('Message to the AI')).toHaveValue('A hook for a 20 mm table edge');
  expect((await project(page)).name).toBe('A hook for a 20 mm table edge');
  expect((await project(page)).chat).toEqual([]);
});

test('a message that starts while another chat runs is sent, not dropped', async ({ page }) => {
  await page.route('**/chat/send', () => {});
  await page.goto('/');
  for (const text of ['First part', 'Second part']) {
    await field(page).fill(text);
    await page.keyboard.press('Enter');
    await expect(page.locator('.msg.user')).toHaveText([new RegExp(text)]);
    await home(page);
  }
});

test('the examples show the sizes that their models have', async ({ page }) => {
  await page.goto('/');
  for (const [id, name] of [['push-snail', 'Push-along snail'], ['hinged-box', 'Hinged box'], ['wall-bracket', 'Wall bracket'], ['phone-stand', 'Phone stand'], ['pencil-box', 'Plywood pencil box']]) {
    const card = page.getByRole('button', { name: new RegExp(`^${name}`) });
    await expect(card).toContainText(`${pictures[id].size.join(' × ')} mm`);
    expect(await card.locator('img').evaluate((i: HTMLImageElement) => i.decode().then(() => i.naturalWidth))).toBeGreaterThan(200);
    await openExample(page, name);
    const size = await page.evaluate(() => { const l = (window as any).__partsmith.model().parts; return [0, 1, 2].map((k) => Math.round(Math.max(...l.map((p: any) => p.max[k])) - Math.min(...l.map((p: any) => p.min[k])))); });
    expect(size, id).toEqual(pictures[id].size);
    await home(page);
  }
});

test('saved projects are listed, opened and deleted, also the open one', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('Your projects')).toHaveCount(0);
  for (const name of ['Phone stand', 'Wall bracket']) { await openExample(page, name); await home(page); }
  const saved = page.getByRole('region', { name: 'Your projects' }).getByRole('listitem');
  await expect(saved).toHaveText([/^Wall bracket/, /^Phone stand/]);
  await page.getByRole('button', { name: 'Open Phone stand' }).click();
  await expect(page.getByLabel('Project name')).toHaveValue('Phone stand');
  await home(page);
  const trash = page.getByRole('button', { name: 'Delete Phone stand' });
  await trash.click();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trash).toBeFocused();
  for (const name of ['Phone stand', 'Wall bracket']) {
    await page.getByRole('button', { name: `Delete ${name}` }).click();
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.locator('.toast')).toContainText(`“${name}” was deleted.`);
  }
  await expect(page.getByText('Your projects')).toHaveCount(0);
  await page.waitForTimeout(700);
  await page.reload();
  await expect(field(page)).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByText('Your projects')).toHaveCount(0);
});

test('projects of older versions appear in the list, with a picture when there is one', async ({ page }) => {
  await page.goto('/');
  await openExample(page, 'Phone stand');
  await page.evaluate(async () => {
    await (window as any).__partsmith.flush();
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('partsmith'); r.onsuccess = () => ok(r.result); });
    const p = (window as any).__partsmith.project(), c = document.createElement('canvas');
    const put = (id: string, thumb?: string) => tx.objectStore('projects').put({ ...p, id, name: id, updatedAt: 1e12, versions: [{ ...p.versions[0], thumb }] });
    const tx = db.transaction('projects', 'readwrite');
    put('With picture', c.toDataURL('image/jpeg'));
    put('With a foreign address', 'https://example.org/x.jpg');
    await new Promise((ok) => (tx.oncomplete = ok));
  });
  await home(page);
  await expect(page.getByRole('button', { name: 'Open With picture' }).locator('img')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Open With a foreign address' }).locator('img')).toHaveCount(0);
});

test('phone: nothing is wider than the screen, and the message is in sight after sending', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(field(page)).not.toBeFocused();
  expect(await page.locator('.home').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  const small = await page.locator('.home button, .home .btn').evaluateAll((l) => l.filter((e) => e.getBoundingClientRect().height < 44).map((e) => e.textContent));
  expect(small).toEqual([]);
  await field(page).fill('Build a cube');
  await page.getByRole('button', { name: 'Build part' }).click();
  await expect(page.locator('.msg.user')).toBeVisible();
});
