#!/usr/bin/env node
// Behaves like `codex exec --json` as far as Partsmith uses it, including a real MCP call. The files that steer its sign-in are those of fake-claude.mjs.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const args = process.argv.slice(2), here = dirname(process.argv[1]);
if (args[0] === 'features') { console.log(`${existsSync(join(here, 'NO_SWITCH')) ? '' : 'shell_tool stable true\n'}apps stable true\nold_one removed false`); process.exit(0); }
const flag = (n) => (existsSync(join(here, n)) ? readFileSync(join(here, n), 'utf8').trim() || 'yes' : '');
if (args[0] === '--version') { console.log(`codex-cli ${flag('VERSION') || '0.179.0'}`); process.exit(0); }
if (args[0] === 'logout') { console.error(flag('SIGNED_OUT') ? 'Not logged in' : 'Successfully logged out'); writeFileSync(join(here, 'SIGNED_OUT'), ''); process.exit(0); }
if (args[0] === 'login' && args[1] === 'status') { const out = flag('SIGNED_OUT'); console.error(out ? 'Not logged in' : 'Logged in using ChatGPT'); process.exit(out ? 1 : 0); }
if (args[0] === 'login') {
  const how = flag('LOGIN'), pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  writeFileSync(join(here, 'login.json'), JSON.stringify({ args, env: Object.keys(process.env), pid: process.pid }));
  console.error(`Starting local login server on http://localhost:1455.\nIf your browser did not open, navigate to this URL to authenticate:\n\n${flag('LOGIN_URL') || 'https://auth.openai.com/oauth/authorize?response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback&state=fake-state-0123456789'}\n\nOn a remote or headless machine? Use \`codex login --device-auth\` instead.`);
  if (how === 'wait') { setInterval(() => {}, 1000); await new Promise(() => {}); }
  if (how === 'fail') { console.error('Error logging in: token exchange failed with status 403'); process.exit(1); }
  if (how === 'slow') while (!existsSync(join(here, 'FINISH'))) await pause(50);
  else await pause(1500);
  rmSync(join(here, 'SIGNED_OUT'), { force: true });
  if (how === 'code') await pause(600_000);
  console.error('Successfully logged in');
  process.exit(0);
}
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
