import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { APP_NAME, APP_SLUG, APP_VERSION } from '../src/config.ts';
import { GUIDE, INSTRUCTIONS } from './guide.ts';
import { TOOLS } from './tools.ts';
import type { Workspaces } from './workspaces.ts';

export function mcpHandler(workspaces: Workspaces) {
  return createMcpHandler(
    (ctx) => {
      const token = ctx.authInfo!.token;
      const url = String(ctx.authInfo!.extra?.url ?? '');
      const server = new McpServer({ name: APP_SLUG, title: APP_NAME, version: APP_VERSION }, { instructions: INSTRUCTIONS });
      server.registerTool(
        'modelling_guide',
        { title: 'Modelling guide', description: 'How to write model code: structure, helpers, joints, steps, load cases and rules. Read it once before the first model.', annotations: { readOnlyHint: true, openWorldHint: false } },
        async () => ({ content: [{ type: 'text' as const, text: GUIDE }] }),
      );
      for (const t of TOOLS)
        server.registerTool(
          t.name,
          { title: t.title, description: t.description, inputSchema: t.input, annotations: { readOnlyHint: t.readOnly, destructiveHint: false, openWorldHint: false } },
          (async (args: unknown) => workspaces.call(token, t.name, args, t.timeoutMs, url)) as any,
        );
      return server;
    },
    { onerror: () => {}, maxRequestBodySize: 2 * 1024 * 1024 },
  );
}
