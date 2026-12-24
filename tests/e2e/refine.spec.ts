import { readFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { expect, test, type Page } from '@playwright/test';
import { aiClient, ready, settled, token } from './helpers';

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

/** A small PNG made here, so the test needs no image file. */
function png(w: number, h: number): Buffer {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); } return ~c >>> 0; };
  const chunk = (t: string, d: Buffer) => { const b = Buffer.concat([Buffer.from(t), d]); const o = Buffer.alloc(b.length + 8); o.writeUInt32BE(d.length); b.copy(o, 4); o.writeUInt32BE(crc(b), b.length + 4); return o; };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h, 200);
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('text that is being typed survives when the AI changes the model', async ({ page, baseURL }) => {
  await ready(page);
  await example(page, 'Wall bracket');
  const ai = await aiClient(page, baseURL!);
  await tool(page, 'History');
  await page.locator('.log input[type=file]').setInputFiles({ name: 'sketch.png', mimeType: 'image/png', buffer: png(200, 100) });
  const note = page.getByPlaceholder('What should the AI know'), name = page.getByLabel('Project name');
  let reach = 130;
  for (const [field, text] of [[note, 'Rough idea of the hook'], [name, 'Hook for the shed']] as const) {
    await field.fill(text);
    // Both draw the page again while the field has the focus.
    await ai.call('set_parameters', { values: { reach: (reach += 5) } });
    await settled(page);
    await expect(field).toHaveValue(text);
    await page.keyboard.press('Tab');
    await expect(field).toHaveValue(text);
  }
  expect((await ai.call('get_references')).text).toContain('Rough idea of the hook');
  expect(await page.evaluate(() => (window as any).__partsmith.project().name)).toBe('Hook for the shed');
  // An empty name is replaced.
  await name.fill(' ');
  await page.keyboard.press('Tab');
  await expect(name).not.toHaveValue(/^\s*$/);
});

test('pin a comment, let the AI act on it, look at pictures, restore a version', async ({ page, baseURL }) => {
  await ready(page);
  await example(page, 'Wall bracket');
  const ai = await aiClient(page, baseURL!);

  // The AI waits for a comment while the user pins one.
  const waiting = ai.call('get_comments', { wait_seconds: 40 });
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  const c = (await page.locator('.stage canvas').boundingBox())!;
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await expect(page.locator('.pin-card')).toContainText('Comment on Bracket');
  await page.locator('.pin-card textarea').fill('Make this arm 20 mm longer.');
  await page.getByRole('button', { name: 'Pin comment' }).click();
  const got = await waiting;
  expect(got.text).toContain('Make this arm 20 mm longer.');
  expect(got.text).toMatch(/part "Bracket", flat face, facing \(-?0, -?0, 1\)/);
  await expect(page.locator('.pin')).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('comment.png') });

  const id = /id (\S+)/.exec(got.text)![1];
  const sized = await ai.call('set_parameters', { values: { reach: 140 } });
  expect(sized.text).toContain('40 x 140 x 90');
  expect(sized.text).toContain('1 open comment');
  await ai.call('resolve_comment', { id, reply: 'The arm is now 140 mm long.' });
  await expect(page.locator('.pin')).toHaveCount(0);
  await tool(page, 'History');
  await expect(page.locator('.comments .reply')).toContainText('The arm is now 140 mm long.');

  // A photo is shrunk and re-encoded before it is stored and shown to the AI.
  await page.locator('.log input[type=file]').setInputFiles({ name: 'sketch.png', mimeType: 'image/png', buffer: png(2400, 1200) });
  await page.getByPlaceholder('What should the AI know').fill('Rough idea of the hook');
  await page.keyboard.press('Tab');
  const refs = await ai.call('get_references');
  expect(refs.text).toContain('Rough idea of the hook');
  expect(refs.images[0].mimeType).toBe('image/jpeg');

  const versions = await ai.call('list_versions');
  const first = versions.text.trim().split('\n').at(-1)!;
  await ai.call('restore_version', { id: /id (\S+),/.exec(first)![1] });
  await expect(page.locator('.versions li').first()).toContainText('Restored');
  await tool(page, 'Sizes');
  await expect(page.locator('.parts li').first()).toContainText('40 × 120 × 90');
  await tool(page, 'History');
  // And back again with the button in the log.
  await page.locator('.versions li').nth(1).getByRole('button', { name: /^Restore/ }).click();
  await tool(page, 'Sizes');
  await expect(page.locator('.parts li').first()).toContainText('40 × 140 × 90');
});

test('a face can be commented on with the keyboard alone', async ({ page }) => {
  await ready(page);
  await example(page, 'Wall bracket');
  await page.locator('.stage canvas').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('n');
  await page.keyboard.press('c');
  await expect(page.locator('.pin-card textarea')).toBeFocused();
  await page.keyboard.type('Round this edge');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('tab', { name: 'History' }).locator('.badge')).toHaveText('1');
  await tool(page, 'History');
  await expect(page.locator('.comments li')).toContainText('Round this edge');
});

test('a second client of the older protocol works too, and a new key locks both out', async ({ page, baseURL }) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  await ready(page);
  const ai = await aiClient(page, baseURL!);
  const key = await token(page);
  const old = new Client({ name: 'older-client', version: '1' });
  await old.connect(new StreamableHTTPClientTransport(new URL('/mcp', baseURL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  const r: any = await old.callTool({ name: 'get_project', arguments: { include_code: false } });
  expect(r.content[0].text).toContain('Push-along snail');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('tab', { name: 'Other apps' }).click();
  await expect(dialog).toContainText('older-client is connected');
  await dialog.getByRole('button', { name: 'New key' }).click();
  await expect(dialog).toContainText('New key created');
  const locked = await ai.call('get_project');
  expect(locked.isError).toBe(true);
  expect(locked.text).toContain('No browser tab is connected');
});

test('a project file keeps the version pictures, and only real ones come back in', async ({ page, baseURL }) => {
  await ready(page);
  await example(page, 'Wall bracket');
  await tool(page, 'History');
  await expect(page.locator('.versions img')).toHaveCount(1);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Save project as file' }).click()]);
  const files = unzipSync(readFileSync(await d.path()));
  const saved = JSON.parse(strFromU8(files['project.json']));
  const good: string = saved.versions[0].thumb;
  expect(good).toMatch(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/);
  expect(good.length).toBeLessThanOrEqual(60_000);

  const v = saved.versions[0], bad = ['https://example.org/x.jpg', 'data:image/svg+xml;base64,PHN2Zy8+', `${good}"><b>`, `data:image/jpeg;base64,${'A'.repeat(60_001)}`, 7, undefined];
  // The last entry is the current version. Without a picture, as in files of version 0.2, it gets a new one.
  const file = { ...saved, versions: [{ ...v, message: 'good' }, ...bad.map((thumb) => ({ ...v, by: 'you', thumb }))] };
  await page.locator('.top .brand').click();
  await page.getByLabel('Open a file').setInputFiles({ name: 'x.partsmith', mimeType: '', buffer: Buffer.from(zipSync({ ...files, 'project.json': strToU8(JSON.stringify(file)) })) });
  await expect(page.locator('.bench')).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__partsmith.project().versions.length)).toBe(7);
  await page.waitForFunction(() => (window as any).__partsmith.model(), null, { timeout: 90_000 });
  const thumbs = () => page.evaluate(() => (window as any).__partsmith.project().versions.map((x: any) => x.thumb ?? null));
  await expect.poll(async () => (await thumbs()).filter(Boolean).length).toBe(2);
  const now = await thumbs();
  expect(now[0]).toBe(good);
  expect(now.slice(1, 6)).toEqual([null, null, null, null, null]);

  // An AI gets the list of versions without the pictures.
  const ai = await aiClient(page, baseURL!);
  for (const name of ['list_versions', 'get_project']) expect((await ai.call(name)).text).not.toContain('base64');
});
