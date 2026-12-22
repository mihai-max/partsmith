import { expect, test, type Page } from '@playwright/test';
import { aiClient, openExample, settled } from './helpers';

const pick = (page: Page, v: string) => page.getByLabel('AI and model').selectOption(v);
const say = async (page: Page, text: string) => {
  await page.getByLabel('Message to the AI').fill(text);
  await page.keyboard.press('Enter');
};
const SKETCH = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="9" height="9"/></svg>';
const last = (page: Page) => page.locator('.msg.ai').last();
/** Any model will do here, so the one that is built fastest. */
const start = async (page: Page) => { await page.goto('/'); await openExample(page, 'Phone stand'); };
const part = (page: Page) => page.evaluate(() => (window as any).__partsmith.model()?.parts[0].name);

for (const [name, value] of [['Claude Code', 'claude-code|default'], ['Codex', 'codex|default'], ['the Anthropic API', 'anthropic|claude-opus-5-6'], ['an OpenAI-compatible API', 'openai|mock-model']])
  test(`chat through ${name} builds a model in the tab`, async ({ page }) => {
    await start(page);
    await expect(page.getByLabel('AI and model')).toContainText('Claude Code');
    await pick(page, value);
    await say(page, 'Build a cube');
    await expect(last(page)).toContainText('cube of 30 mm', { timeout: 90_000 });
    expect(await part(page)).toBe('Chat cube');
    // The version it made stands under the reply, and going back is one click away.
    await expect(last(page).locator('.made')).toContainText('A cube');
    await expect(last(page).locator('.made')).toContainText('Current version');
    await expect(last(page).locator('.alert')).toHaveCount(0);
    await last(page).locator('summary').click();
    await expect(last(page).locator('.steps li')).toContainText(['Building the model']);
    await page.screenshot({ path: test.info().outputPath('chat.png') });
    await page.waitForTimeout(700);
    await page.reload();
    await settled(page);
    await expect(last(page)).toContainText('cube of 30 mm');
    // A second turn resumes the conversation, this time with a picture.
    await pick(page, value);
    await page.locator('.composer input[type=file]').setInputFiles({ name: 'idea.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SKETCH) });
    await expect(page.locator('.attached').getByRole('img', { name: 'idea.svg' })).toBeVisible();
    await say(page, 'Build it again like this');
    await expect(page.locator('.msg')).toHaveCount(4);
    await expect(last(page)).toContainText('cube of 30 mm', { timeout: 90_000 });
    await expect(last(page).locator('.alert')).toHaveCount(0);
  });

test('comments go to the AI with one button, and pictures can be attached', async ({ page }) => {
  await start(page);
  await pick(page, 'anthropic|claude-opus-5-6');
  await page.locator('.stage canvas').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('c');
  await page.locator('.pin-card textarea').fill('Rounder, please');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('region', { name: 'Open comments' }).getByRole('listitem')).toHaveText('1Rounder, please');
  await page.getByLabel('Message to the AI').fill('Not sent yet');
  await page.getByRole('button', { name: 'Ask the AI to work on this' }).click();
  await expect(page.locator('.msg.user').last()).toContainText('work through my open comments');
  await expect(page.getByLabel('Message to the AI')).toHaveValue('Not sent yet');
  await expect(last(page)).toContainText('cube of 30 mm');
  await page.getByLabel('Add a photo or sketch').setInputFiles({ name: 'idea.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SKETCH) });
  await expect(page.locator('.attached').getByRole('img', { name: 'idea.svg' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove the picture idea.svg' }).click();
  await expect(page.locator('.attached')).toHaveCount(0);
  await page.getByLabel('Add a photo or sketch').setInputFiles({ name: 'idea.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SKETCH) });
  await expect(page.locator('.attached li')).toHaveCount(1);
  await say(page, 'Build it like this');
  await expect(page.locator('.msg.user').last()).toContainText('With: idea.svg');
});

test('markup from a model stays text, and a chat that hangs can be stopped', async ({ page }) => {
  await page.route('**/chat/send', (r) => r.fulfill({ status: 200, contentType: 'application/x-ndjson', body: `${JSON.stringify({ type: 'text', text: '<img src=x onerror=window.pwned=1> **bold** [x](javascript:alert(1))' })}\n{"type":"end","reason":"done"}\n` }));
  await start(page);
  await say(page, 'Hi');
  await expect(last(page)).toContainText('<img src=x onerror=window.pwned=1> bold [x](javascript:alert(1))');
  expect(await page.evaluate(() => (window as any).pwned)).toBeUndefined();
  await expect(last(page).locator('a, img')).toHaveCount(0);
  await page.unroute('**/chat/send');
  await page.route('**/chat/send', () => {});
  await say(page, 'Hang');
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(last(page)).toContainText('Stopped.');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeVisible();
});

test('a version can be restored from the chat, and reading further up is not disturbed', async ({ page }) => {
  await start(page);
  await say(page, 'Build a cube');
  await expect(last(page).locator('.made')).toContainText('Current version', { timeout: 90_000 });
  await page.evaluate(async () => (window as any).__partsmith.flush());
  await page.getByRole('tab', { name: 'History' }).click();
  await page.locator('#tool').getByRole('button', { name: 'Restore' }).last().click();
  await expect.poll(() => part(page), { timeout: 90_000 }).not.toBe('Chat cube');
  await last(page).getByRole('button', { name: 'Restore' }).click();
  await expect.poll(() => part(page), { timeout: 90_000 }).toBe('Chat cube');
  await expect(last(page).locator('.made')).toContainText('Current version');

  const long = Array.from({ length: 80 }, (_, i) => `Line ${i}`).join('\n\n');
  const reply = (text: string) => ({ status: 200, contentType: 'application/x-ndjson', body: `${JSON.stringify({ type: 'text', text })}\n{"type":"end","reason":"done"}\n` });
  let go = () => {};
  await page.route('**/chat/send', (r) => r.fulfill(reply(long)));
  await say(page, 'Tell me more');
  const box = page.locator('.messages'), top = () => box.evaluate((e) => e.scrollTop), rest = () => box.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
  await expect(last(page)).toContainText('Line 79');
  await expect.poll(rest).toBeLessThan(5);
  await page.unroute('**/chat/send');
  await page.route('**/chat/send', async (r) => { await new Promise<void>((ok) => (go = ok)); await r.fulfill(reply('And this.')); });
  await say(page, 'More');
  await expect(last(page)).toContainText('Thinking');
  await box.evaluate((e) => (e.scrollTop = 100));
  await expect(page.getByRole('button', { name: 'Latest message' })).toBeVisible();
  go();
  await expect(last(page)).toContainText('And this.');
  expect(await top()).toBe(100);
  await page.getByRole('button', { name: 'Latest message' }).click();
  await expect.poll(rest).toBeLessThan(5);
});

test('a second tab, a server that is gone and an AI from outside are named in the chat', async ({ page, context, baseURL }) => {
  await start(page);
  const ai = await aiClient(page, baseURL!);
  await ai.call('write_model', { code: "export default (p, k) => ({ parts: [{ name: 'Cube', shape: k.box({ size: [30, 30, 30] }) }] });", message: 'A cube' });
  await expect(page.locator('.composer .line')).toContainText('test-ai is working on this model');
  await ai.client.close();

  const other = await context.newPage();
  await other.goto('/');
  await expect(page.locator('.composer .line')).toContainText('is open in another tab');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Use this tab' }).click();
  await expect(page.locator('.composer .line')).toHaveCount(0);
  await other.close();

  let tries = 0;
  await page.route('**/chat/engines', (r) => (tries++, r.abort()));
  await page.reload();
  // The app tries again by itself once its connection is up. The button is for the case that this fails as well.
  await expect.poll(() => tries).toBeGreaterThan(1);
  await expect(page.locator('.composer')).toContainText('server does not answer');
  await page.unroute('**/chat/engines');
  await page.locator('.composer').getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByLabel('AI and model')).toHaveValue('claude-code|default');
});

test('settings: pages with the arrow keys, theme, language and help', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'AI', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('tab', { name: 'Other apps' })).toBeFocused();
  await expect(dialog.locator('code').first()).toContainText('/mcp');
  await page.keyboard.press('ArrowDown');
  await dialog.getByLabel('Appearance').selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await dialog.getByRole('tab', { name: 'General' }).click();
  await dialog.getByLabel('Appearance').selectOption('system');
  await expect(page.locator('html')).not.toHaveAttribute('data-theme');
  await dialog.getByLabel('Language').selectOption('de');
  await expect(dialog.getByRole('heading', { name: 'Einstellungen' })).toBeVisible();
  await dialog.getByRole('tab', { name: 'Hilfe' }).click();
  await expect(dialog.getByRole('link', { name: 'Lizenzen' })).toHaveAttribute('href', '/licences.txt');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
