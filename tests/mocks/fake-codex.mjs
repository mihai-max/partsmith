#!/usr/bin/env node
// Behaves like `codex exec --json` as far as Partsmith uses it, including a real MCP call.
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const args = process.argv.slice(2), here = dirname(process.argv[1]);
if (args[0] === 'features') { console.log(`${existsSync(join(here, 'NO_SWITCH')) ? '' : 'shell_tool stable true\n'}apps stable true\nold_one removed false`); process.exit(0); }
if (args[0] === 'login') { console.log(existsSync(join(here, 'SIGNED_OUT')) ? 'Not logged in' : 'Logged in using ChatGPT'); process.exit(0); }
let text = '';
for await (const c of process.stdin) text += c;
writeFileSync(join(here, 'last.json'), JSON.stringify({ args, env: Object.keys(process.env), text }));
if (existsSync(join(here, 'SIGNED_OUT'))) { console.error('Error: Not logged in. Run `codex login` or set CODEX_API_KEY.'); process.exit(1); }
const out = (v) => console.log(JSON.stringify(v));
out({ type: 'thread.started', thread_id: args[1] === 'resume' ? args.at(-2) : crypto.randomUUID() });
const url = /url="([^"]+)"/.exec(args.find((a) => a.startsWith('mcp_servers.')))[1];
const item = { id: 'item_1', type: 'mcp_tool_call', server: 'partsmith', tool: 'write_model' };
out({ type: 'item.started', item: { ...item, status: 'in_progress' } });
const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${process.env.WORKSHOP_KEY}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write_model', arguments: { code: "export default (p, k) => ({ parts: [{ name: 'Chat cube', shape: k.box({ size: [30, 30, 30] }) }] });", message: 'A cube' } } }) });
const body = await r.text();
const result = JSON.parse(body.includes('data:') ? body.split('\n').find((l) => l.startsWith('data:')).slice(5) : body).result;
out({ type: 'item.completed', item: { ...item, status: result.isError ? 'failed' : 'completed', result } });
out({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: 'Done. A cube of 30 mm.' } });
out({ type: 'turn.completed', usage: {} });
