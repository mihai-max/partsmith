import { deflateSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { aiClient, ready, settled } from './helpers';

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

test('pin a comment, let the AI act on it, look at pictures, restore a version', async ({ page, baseURL }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Projects' }).click();
  await page.getByRole('button', { name: /^Wall bracket/ }).click();
  await settled(page);
  const ai = await aiClient(page, baseURL!);

  // The AI waits for a comment while the user pins one.
  const waiting = ai.call('get_comments', { wait_seconds: 40 });
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await page.getByRole('button', { name: 'Top', exact: true }).click();
  const c = (await page.locator('.stage canvas').boundingBox())!;
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2);
  await expect(page.locator('.pin-form')).toContainText('Comment on Bracket');
  await page.locator('.pin-form textarea').fill('Make this arm 20 mm longer.');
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
  await expect(page.locator('.comments .reply')).toHaveText('The arm is now 140 mm long.');

  await page.getByRole('tab', { name: 'History' }).click();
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
  await expect(page.locator('.parts li').first()).toContainText('40 × 120 × 90');
  // And back again with the button in the log.
  await page.locator('.versions li').nth(1).getByRole('button', { name: 'Restore' }).click();
  await expect(page.locator('.parts li').first()).toContainText('40 × 140 × 90');
});

test('a face can be commented on with the keyboard alone', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: 'Projects' }).click();
  await page.getByRole('button', { name: /^Wall bracket/ }).click();
  await settled(page);
  await page.locator('.stage canvas').focus();
  await page.keyboard.press('n');
  await page.keyboard.press('n');
  await page.keyboard.press('c');
  await expect(page.locator('.pin-form textarea')).toBeFocused();
  await page.keyboard.type('Round this edge');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.comments li')).toContainText('Round this edge');
});

test('a second client of the older protocol works too, and a new key locks both out', async ({ page, baseURL }) => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  await ready(page);
  const ai = await aiClient(page, baseURL!);
  const { token } = await import('./helpers');
  const key = await token(page);
  const old = new Client({ name: 'older-client', version: '1' });
  await old.connect(new StreamableHTTPClientTransport(new URL('/mcp', baseURL), { requestInit: { headers: { Authorization: `Bearer ${key}` } } }));
  const r: any = await old.callTool({ name: 'get_project', arguments: { include_code: false } });
  expect(r.content[0].text).toContain('Push-along snail');
  await expect(page.locator('.status')).toContainText('older-client');

  await page.locator('.status').click();
  await page.getByRole('button', { name: 'New key' }).click();
  await expect(page.locator('.toast')).toContainText('New key created');
  const locked = await ai.call('get_project');
  expect(locked.isError).toBe(true);
  expect(locked.text).toContain('No browser tab is connected');
});
