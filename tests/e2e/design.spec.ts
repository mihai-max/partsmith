import { writeFileSync } from 'node:fs';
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

const HOOK = `export const params = {
  table: { label: 'Table edge', value: 20, min: 12, max: 40, step: 1 },
  width: { label: 'Width', value: 30, min: 20, max: 60, step: 1 },
};
export default function build(p, k) {
  const t = 5, w = p.width;
  const profile = k.draw([0, 0]).lineTo([45, 0]).lineTo([45, t]).lineTo([t, t]).lineTo([t, t + p.table]).lineTo([40, t + p.table]).lineTo([40, 2 * t + p.table]).lineTo([0, 2 * t + p.table]).close();
  const clamp = profile.sketchOnPlane('XZ').extrude(w);
  const arm = k.fuse(k.box({ size: [t, w, 45], at: [0, -w, -45] }), k.box({ size: [40, w, t], at: [0, -w, -45] }), k.box({ size: [t, w, 14], at: [35, -w, -45] }));
  return { parts: [{ name: 'Hook', shape: k.fuse(clamp, arm).translate([0, 0, 45]), color: '#2E7D6B' }] };
}`;

test('an AI connects over MCP, fails, repairs and builds a model', async ({ page, baseURL }) => {
  await ready(page);
  const ai = await aiClient(page, baseURL!);
  expect(ai.client.getInstructions()).toContain('weapon');
  const tools = (await ai.client.listTools()).tools.map((x) => x.name);
  expect(tools).toEqual(expect.arrayContaining(['modelling_guide', 'write_model', 'edit_model', 'view_model', 'get_comments']));
  expect((await ai.call('modelling_guide')).text).toContain('export default function build(p, k)');

  // A syntax error, a wrong name and a rejected fillet: each comes back with a reason and, where possible, a line.
  const bad = await ai.call('write_model', { code: HOOK.replace('const t = 5, w', 'const t = 5 w'), message: 'Headphone hook', project_name: 'Headphone hook', new_project: true });
  expect(bad.isError).toBe(true);
  expect(bad.text).toMatch(/syntax.*[\s\S]*Line 6/);
  const typo = await ai.call('write_model', { code: HOOK.replace('k.fuse(clamp', 'k.fuze(clamp'), message: 'x' });
  expect(typo.text).toMatch(/k\.fuze is not a function[\s\S]*Line 10[\s\S]*attempt 2 of 4/);
  const fillet = await ai.call('write_model', { code: HOOK.replace('.translate([0, 0, 45])', '.fillet(20).translate([0, 0, 45])'), message: 'x' });
  expect(fillet.text).toContain('geometry kernel rejected');
  const last = await ai.call('write_model', { code: 'export default 5', message: 'x' });
  expect(last.text).toContain('Stop here and tell the user');

  const good = await ai.call('write_model', { code: HOOK, message: 'Hook for a 20 mm table edge', project_name: 'Headphone hook' });
  expect(good.isError).toBeFalsy();
  expect(good.text).toContain('"Hook"');
  await expect(page.getByLabel('Project name')).toHaveValue('Headphone hook');
  await tool(page, 'History');
  await expect(page.locator('.versions li')).toHaveCount(1);

  const picture = await ai.call('view_model', { view: 'iso' });
  expect(picture.images[0].mimeType).toBe('image/png');
  writeFileSync(test.info().outputPath('ai-view.png'), Buffer.from(picture.images[0].data, 'base64'));

  const edit = await ai.call('edit_model', { edits: [{ old_text: 'const t = 5', new_text: 'const t = 6' }], message: 'Thicker walls' });
  expect(edit.isError).toBeFalsy();
  expect((await ai.call('edit_model', { edits: [{ old_text: 'not there', new_text: '' }], message: 'x' })).text).toContain('does not occur');
  await expect(page.locator('.versions li')).toHaveCount(2);

  const sized = await ai.call('set_parameters', { values: { width: 50 } });
  expect(sized.text).toContain('45 x 50 x 77');
  await page.screenshot({ path: test.info().outputPath('hook.png') });
});

test('sliders rebuild the model without an AI, and the project survives a reload', async ({ page }) => {
  await ready(page);
  await example(page, 'Hinged box');
  await tool(page, 'Sizes');
  const lid = page.locator('.parts li', { hasText: 'Box' }).first();
  await expect(lid).toContainText('90 ×');
  await page.getByRole('textbox', { name: 'Width' }).fill('120');
  await page.keyboard.press('Enter');
  await expect(lid).toContainText('120 ×');
  // One changed size can go back on its own, and the button says to what.
  await expect(page.locator('.rule.changed')).toHaveCount(1);
  await page.getByRole('button', { name: 'Width: Back to 90 mm' }).click();
  await expect(lid).toContainText('90 ×');
  await expect(page.locator('.rule.changed')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Width' }).fill('120');
  await page.keyboard.press('Enter');
  await expect(lid).toContainText('120 ×');
  await tool(page, 'History');
  await expect(page.locator('.versions li').first()).toContainText('Changed sizes');
  await expect(page.locator('.versions li')).toHaveCount(2);
  // The picture is taken once the sizes have come to rest, and it survives the reload too.
  await expect(page.locator('.versions li').first().locator('img')).toBeVisible();
  await page.evaluate(() => (window as any).__partsmith.flush());
  await page.reload();
  await settled(page);
  await expect(page.getByLabel('Project name')).toHaveValue('Hinged box');
  await tool(page, 'Sizes');
  await expect(page.locator('.parts li').first()).toContainText('120 ×');
  await tool(page, 'History');
  await expect(page.locator('.versions li').first().locator('img')).toBeVisible();
});

test('every example opens', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await ready(page);
  for (const name of ['Push-along snail', 'Hinged box', 'Wall bracket', 'Phone stand', 'Plywood pencil box']) {
    await example(page, name);
    await expect(page.locator('.parts li').first()).toBeVisible();
    await expect(page.locator('.alert')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
