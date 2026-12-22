import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/**
 * Stand-ins for the model APIs, for tests without accounts. They speak the wire formats of the Anthropic
 * Messages API, the OpenAI Chat Completions API and the OpenAI Responses API (which Codex uses).
 * Behaviour: the first turn calls write_model with CUBE, a turn after a tool result answers in text.
 */
export const CUBE = "export const params = { size: { label: 'Size', value: 30, min: 10, max: 60, step: 1 } };\nexport default (p, k) => ({ parts: [{ name: 'Chat cube', shape: k.box({ size: [p.size, p.size, p.size] }), color: '#35608F' }] });";
const ARGS = { code: CUBE, message: 'A cube from the chat', project_name: 'Chat cube' };

/** Real models never repeat an id, and Claude Code relies on that. */
let calls = 0;

export interface Seen { path: string; headers: IncomingMessage['headers']; body: any }

export function mockModels(port = 0): Promise<{ server: Server; url: string; seen: Seen[] }> {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c);
    let body: any = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* not JSON */ }
    const path = req.url!.split('?')[0];
    seen.push({ path, headers: req.headers, body });
    if (path.endsWith('/messages/count_tokens')) return json(res, { input_tokens: 10 });
    if (path.endsWith('/messages')) return anthropic(res, body);
    if (path.endsWith('/chat/completions')) return completions(res, body);
    if (path.endsWith('/responses')) return responses(res, body);
    if (path.endsWith('/models')) return json(res, { object: 'list', data: [{ id: 'mock-model', object: 'model' }], models: [] });
    res.writeHead(404).end('{}');
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, seen, url: `http://127.0.0.1:${(server.address() as any).port}` })));
}

const json = (res: ServerResponse, v: unknown) => void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(v));
const sse = (res: ServerResponse) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  return (v: any, name = v.type) => res.write(`${name ? `event: ${name}\n` : ''}data: ${typeof v === 'string' ? v : JSON.stringify(v)}\n\n`);
};
const toolName = (tools: any[] = []) => tools.map((t) => t.name ?? t.function?.name ?? '').find((n: string) => /write_model$/.test(n));
const answer = (text: string) => (/denied|not allowed|cancel|error|fail|No browser/i.test(text) ? `Tool problem: ${text.slice(0, 300)}` : 'I built a cube of 30 mm. You can change its size with the slider.');

function anthropic(res: ServerResponse, body: any): void {
  const last = body.messages?.at(-1)?.content;
  const result = Array.isArray(last) ? last.find((c: any) => c.type === 'tool_result') : undefined;
  const name = toolName(body.tools);
  const send = body.stream ? sse(res) : null;
  const text = result ? answer(JSON.stringify(result.content)) : name ? 'I will build that.' : 'Hello from the mock model.';
  const call = !result && name;
  const content: any[] = [{ type: 'text', text }, ...(call ? [{ type: 'tool_use', id: `toolu_${++calls}`, name, input: ARGS }] : [])];
  const base = { id: `msg_${++calls}`, type: 'message', role: 'assistant', model: body.model, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
  if (!send) return json(res, { ...base, content, stop_reason: call ? 'tool_use' : 'end_turn' });
  send({ type: 'message_start', message: { ...base, content: [], stop_reason: null } });
  content.forEach((c, index) => {
    if (c.type === 'text') {
      send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      for (const part of c.text.match(/.{1,12}/gs)!) send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: part } });
    } else {
      send({ type: 'content_block_start', index, content_block: { ...c, input: {} } });
      for (const part of JSON.stringify(c.input).match(/.{1,60}/gs)!) send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: part } });
    }
    send({ type: 'content_block_stop', index });
  });
  send({ type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } });
  send({ type: 'message_stop' });
  res.end();
}

function completions(res: ServerResponse, body: any): void {
  const last = body.messages?.at(-1);
  const done = last?.role === 'tool' || JSON.stringify(last?.content ?? '').includes('Pictures from the tools');
  const name = toolName(body.tools), send = sse(res);
  const chunk = (delta: any, finish_reason: string | null = null) => send({ id: 'c1', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] }, '');
  const result = done ? JSON.stringify(body.messages.filter((m: any) => m.role === 'tool').at(-1)?.content ?? '') : '';
  const call = !done && name;
  for (const part of (done ? answer(result) : call ? 'I will build that.' : 'Hello from the mock model.').match(/.{1,12}/gs)!) chunk({ content: part });
  if (call) {
    chunk({ tool_calls: [{ index: 0, id: `call_${++calls}`, type: 'function', function: { name, arguments: '' } }] });
    for (const part of JSON.stringify(ARGS).match(/.{1,60}/gs)!) chunk({ tool_calls: [{ index: 0, function: { arguments: part } }] });
  }
  chunk({}, call ? 'tool_calls' : 'stop');
  send('[DONE]', '');
  res.end();
}

function responses(res: ServerResponse, body: any): void {
  const input: any[] = Array.isArray(body.input) ? body.input : [];
  const lastUser = input.findLastIndex((i) => i.role === 'user');
  const output = input.slice(lastUser + 1).find((i) => /_output$/.test(i.type ?? ''));
  const all = (body.tools ?? []).flatMap((t: any) => (t.type === 'namespace' ? (t.tools ?? []).map((x: any) => ({ ...x, namespace: t.name })) : [t]));
  const tool = all.find((t: any) => /write_model$/.test(t.name ?? ''));
  const send = sse(res);
  const id = `resp_${Date.now()}`;
  send({ type: 'response.created', response: { id, object: 'response', status: 'in_progress', output: [] } });
  const items: any[] = [];
  if (!output && tool) items.push({ type: 'function_call', id: 'fc_1', call_id: `call_${Date.now()}`, name: tool.name, ...(tool.namespace ? { namespace: tool.namespace } : {}), arguments: JSON.stringify(ARGS), status: 'completed' });
  else items.push({ type: 'message', id: 'msg_1', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: output ? answer(JSON.stringify(output.output)) : 'Hello from the mock model.', annotations: [] }] });
  items.forEach((item, output_index) => {
    send({ type: 'response.output_item.added', output_index, item: { ...item, status: 'in_progress' } });
    if (item.type === 'message') for (const delta of item.content[0].text.match(/.{1,12}/gs)!) send({ type: 'response.output_text.delta', output_index, content_index: 0, item_id: item.id, delta });
    send({ type: 'response.output_item.done', output_index, item });
  });
  send({ type: 'response.completed', response: { id, object: 'response', status: 'completed', output: items, usage: { input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 } } });
  res.end();
}
