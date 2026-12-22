#!/usr/bin/env node
// Behaves like `claude -p` with stream-json as far as Partsmith uses it, including a real MCP call. Files next to it steer it:
// SIGNED_OUT (no login; "auth login" removes it, "auth logout" creates it), LOGIN (wait = never ends, slow = after FINISH exists,
// code = keeps running after the login, fail), LOGIN_URL (another address), VERSION, and those that flag() asks for below.
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
const args = process.argv.slice(2), here = dirname(process.argv[1]);
const flag = (n) => (existsSync(join(here, n)) ? readFileSync(join(here, n), 'utf8').trim() || 'yes' : '');
if (args[0] === '--version') { console.log(`${flag('VERSION') || '2.1.355'} (Claude Code)`); process.exit(0); }
if (args[1] === 'status') { const loggedIn = !flag('SIGNED_OUT'); console.log(JSON.stringify(loggedIn ? { loggedIn, authMethod: 'claude.ai', email: 'someone@example.org', subscriptionType: flag('PLAN') || 'max' } : { loggedIn, authMethod: 'none' })); process.exit(loggedIn ? 0 : 1); }
if (args[1] === 'logout') { writeFileSync(join(here, 'SIGNED_OUT'), ''); console.log('Successfully logged out from your Anthropic account.'); process.exit(0); }
if (args[1] === 'login') {
  const how = flag('LOGIN'), pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  writeFileSync(join(here, 'login.json'), JSON.stringify({ args, env: Object.keys(process.env), pid: process.pid }));
  // Like the real one, this names the address whose page shows a code. The one it opens in the browser is another.
  console.log(`Opening browser to sign in…\nIf the browser didn't open, visit: ${flag('LOGIN_URL') || 'https://claude.com/cai/oauth/authorize?code=true&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=fake-state-0123456789'}\n\nPaste code here if prompted > `);
  if (how === 'wait') { setInterval(() => {}, 1000); await new Promise(() => {}); }
  if (how === 'fail') { console.error('Login failed: Request failed with status code 400 for someone@example.org code=Zx81-abcdef0123456789abcdef'); process.exit(1); }
  if (how === 'slow') while (!existsSync(join(here, 'FINISH'))) await pause(50);
  else await pause(1500);
  rmSync(join(here, 'SIGNED_OUT'), { force: true });
  if (how === 'code') await pause(600_000);
  console.log('Login successful.');
  process.exit(0);
}
const opt = (n) => args[args.indexOf(n) + 1];
const out = (v) => console.log(JSON.stringify(v));
let input = '';
for await (const c of process.stdin) input += c;
const text = JSON.parse(input).message.content.find((c) => c.type === 'text').text;
writeFileSync(join(here, 'last.json'), JSON.stringify({ args, env: Object.keys(process.env), text, cwd: process.cwd(), prompt: readFileSync(opt('--system-prompt-file'), 'utf8').slice(0, 200) }));
const session_id = args.includes('--resume') ? opt('--resume') : crypto.randomUUID();
if (args.includes('--resume') && flag('FORGET')) { console.error(`No conversation found with session ID: ${session_id}`); process.exit(1); }
if (flag('SIGNED_OUT')) { out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login', session_id }); process.exit(1); }
out({ type: 'system', subtype: 'init', session_id, tools: ['mcp__partsmith__write_model', ...(flag('EXTRA_TOOL') ? ['Bash'] : [])] });
if (flag('HANG') || flag('LOOP')) writeFileSync(join(here, 'pid'), String(process.pid));
if (flag('HANG')) { setInterval(() => {}, 1000); await new Promise(() => {}); }
if (flag('LOOP')) for (let i = 0; ; i++) { out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `x${i}`, name: 'mcp__partsmith__get_project' } } }); await new Promise((ok) => setTimeout(ok, 5)); }
const say = (t) => { out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } }); for (const p of t.match(/.{1,10}/gs)) out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: p } } }); };
if (/build|cube|haken|hook/i.test(text)) {
  say('I will build that.');
  const server = Object.values(JSON.parse(readFileSync(opt('--mcp-config'), 'utf8')).mcpServers)[0];
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: server.headers.Authorization.replace(/\$\{(\w+)\}/g, (_, v) => process.env[v]) };
  const code = "export default (p, k) => ({ parts: [{ name: 'Chat cube', shape: k.box({ size: [30, 30, 30] }) }] });";
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 't1', name: 'mcp__partsmith__write_model', input: {} } } });
  const r = await fetch(server.url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'write_model', arguments: { code, message: 'A cube', project_name: 'Chat cube', new_project: /new/i.test(text) } } }) });
  const body = await r.text();
  const result = JSON.parse(body.includes('data:') ? body.split('\n').find((l) => l.startsWith('data:')).slice(5) : body).result;
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: !!result.isError, content: result.content }] } });
  say(result.isError ? `Failed: ${result.content[0].text}` : 'Done. A cube of 30 mm.');
} else say(`You said: ${text}`);
out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', session_id });
