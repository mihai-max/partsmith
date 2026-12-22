import { expect, test, type Page } from '@playwright/test';
import { ready, settled } from './helpers';

const pick = (page: Page, v: string) => page.getByLabel('Engine and model').selectOption(v);
const say = async (page: Page, text: string) => {
  await page.getByLabel('Message to the AI').fill(text);
  await page.keyboard.press('Enter');
};
const SKETCH = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="9" height="9"/></svg>';
const last = (page: Page) => page.locator('.msg.ai').last();

for (const [name, value] of [['Claude Code', 'claude-code|default'], ['Codex', 'codex|default'], ['the Anthropic API', 'anthropic|claude-opus-5-6'], ['an OpenAI-compatible API', 'openai|mock-model']])
  test(`chat through ${name} builds a model in the tab`, async ({ page }) => {
    await ready(page);
    await expect(page.getByLabel('Engine and model')).toContainText('Claude Code');
    await pick(page, value);
    await say(page, 'Build a cube');
    await expect(last(page)).toContainText('cube of 30 mm', { timeout: 90_000 });
    await expect(page.locator('.parts li').first()).toContainText('Chat cube');
    await expect(page.locator('.parts li').first()).toContainText('30 × 30 × 30');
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
    await expect(page.locator('.attached')).toContainText('idea.svg');
    await say(page, 'Build it again like this');
    await expect(page.locator('.msg')).toHaveCount(4);
    await expect(last(page)).toContainText('cube of 30 mm', { timeout: 90_000 });
    await expect(last(page).locator('.alert')).toHaveCount(0);
  });

test('comments go to the AI with one button, and pictures can be attached', async ({ page }) => {
  await ready(page);
  await pick(page, 'anthropic|claude-opus-5-6');
  await page.locator('.stage canvas').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('c');
  await page.locator('.pin-form textarea').fill('Rounder, please');
  await page.keyboard.press('Control+Enter');
  await page.getByRole('tab', { name: 'Chat', exact: true }).first().click();
  await page.getByRole('button', { name: 'Send comments to the AI (1)' }).click();
  await expect(page.locator('.msg.user').last()).toContainText('work through my open comments');
  await expect(last(page)).toContainText('cube of 30 mm');
  await page.getByLabel('Add a photo or sketch').first().setInputFiles({ name: 'idea.svg', mimeType: 'image/svg+xml', buffer: Buffer.from(SKETCH) });
  await expect(page.locator('.attached')).toContainText('idea.svg');
  await say(page, 'Build it like this');
  await expect(page.locator('.msg.user').last()).toContainText('With: idea.svg');
});

test('markup from a model stays text, and a chat that hangs can be stopped', async ({ page }) => {
  await page.route('**/chat/send', (r) => r.fulfill({ status: 200, contentType: 'application/x-ndjson', body: `${JSON.stringify({ type: 'text', text: '<img src=x onerror=window.pwned=1> **bold** [x](javascript:alert(1))' })}\n{"type":"end","reason":"done"}\n` }));
  await ready(page);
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
