import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect, type Page } from '@playwright/test';

export async function ready(page: Page, path = '/'): Promise<void> {
  await page.goto(path);
  await settled(page);
}
export async function settled(page: Page): Promise<void> {
  await expect(page.locator('.notice .spin')).toHaveCount(0, { timeout: 90_000 });
}

export async function token(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Connect an AI' }).click();
  const header = await page.locator('code', { hasText: /^Authorization: Bearer psm_/ }).textContent();
  await page.getByRole('button', { name: 'Close' }).click();
  return header!.replace('Authorization: Bearer ', '');
}

export interface Answer { isError?: boolean; text: string; images: { data: string; mimeType: string }[] }

/** A real MCP client that stands in for the AI: the test supplies what the AI would write. */
export async function aiClient(page: Page, base: string, name = 'test-ai') {
  const client = new Client({ name, version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), { requestInit: { headers: { Authorization: `Bearer ${await token(page)}` } } }));
  return {
    client,
    async call(tool: string, args: Record<string, unknown> = {}): Promise<Answer> {
      const r: any = await client.callTool({ name: tool, arguments: args }, { timeout: 200_000 } as any);
      return { isError: r.isError, text: r.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n'), images: r.content.filter((c: any) => c.type === 'image') };
    },
  };
}
