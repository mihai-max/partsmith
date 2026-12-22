# Security

## Report a problem

Please use GitHub: [report a vulnerability](https://github.com/mihai-max/partsmith/security/advisories/new).
Do not open a public issue. Say which version you use and how to repeat the problem.

## What is protected

- Projects in the browser: code, comments, pictures, imported files
- The key, which lets an AI change the open project
- The tab's own secret, which lets a tab answer the AI
- The user's browser, computer and network
- The server and its availability

## Who may be hostile

| Source | What it could try |
| --- | --- |
| Model code, written by an AI or by a stranger | Read other projects, send data out, reach the home network, freeze the browser |
| Imported STEP, STL, 3MF and OBJ files | Crash the parser, fill the memory |
| Shared project files | All of the above, plus markup in names and notes |
| Other websites open in the same browser | Send requests to a local server, DNS rebinding, framing the page |
| Someone with a leaked key | Read and change the open project |
| An app that asks to be connected | Pretend to be another app |
| Text in a project | Give instructions to the user's AI |

## Defences

| Defence | Where |
| --- | --- |
| Model code never runs on the server. The server only passes tool calls on. | `server/workspaces.ts`, `server/tools.ts` |
| Model code, analysis and physics run in workers inside iframes with an opaque origin (`sandbox="allow-scripts"`), so they cannot reach the page, storage or cookies. | `src/app/sandbox-host.ts`, `src/sandbox/frame.js` |
| The iframe policy has `connect-src 'none'`, names its one script by hash and has no `'self'`. | `scripts/build-sandbox.mjs` |
| The server also sends that policy as a header, with `sandbox allow-scripts`, so opening `sandbox.html` directly gives no more rights. | `server/static.ts` |
| Network and storage functions are removed from the worker. This is a second layer, the policy is the first. | `src/sandbox/rpc.ts` |
| Work is stopped after a time limit by ending the worker: 30 s to build, 90 s to import, 240 s for analysis. | `src/config.ts`, `src/app/sandbox-host.ts` |
| Limits for memory, triangles, parts, file size and unpacked size. | `src/config.ts`, `src/sandbox/rpc.ts`, `src/core/formats.ts` |
| Model data from the sandbox is rebuilt field by field. An unexpected message ends the worker. | `src/shared/validate.ts`, `src/app/sandbox-host.ts` |
| Project files are read field by field with limits. | `src/app/project.ts` |
| The page has a strict policy: own scripts only, no inline script, no framing, no foreign connections. | `server/static.ts` |
| The Host header must be `localhost`, an IP address or a name you allowed. This stops DNS rebinding. | `server/env.ts` |
| Requests from foreign origins are refused, and the server grants no CORS access. | `server/env.ts`, `server/index.ts` |
| The key is a SHA-256 of the tab's 256-bit secret. It can drive the tab but not pose as it. | `server/workspaces.ts`, `src/app/bridge.ts` |
| OAuth needs PKCE with S256, a registered redirect address (https, or http on this computer) and codes that work once within 60 seconds. | `server/oauth.ts` |
| The allow page shows where the user will be sent and warns that the app chose its own name. | `src/app/ui/`, `server/index.ts` |
| Limits for request size, requests per minute, waiting calls per tab (8) and open tabs. | `server/env.ts`, `server/index.ts`, `server/workspaces.ts` |
| The server logs only the method, the path and the kind of unexpected errors, not keys or designs. | `server/index.ts` |
| Static files come from a list read at start, so a request cannot name another path. | `server/static.ts` |
| The AI is told that text inside a project is data, not instructions. | `server/guide.ts`, `src/app/tools.ts` |
| The container runs without root, without capabilities and with a read-only file system. | `Dockerfile`, `docker-compose.yml` |

## The chat

The chat can start programs with your login, so it has its own rules. The code is in `server/chat/`.

| Risk | Defence |
| --- | --- |
| Someone else uses your Claude or ChatGPT plan | `Chat.allowed` in `index.ts`: only from this computer, only with a local host name, never with proxy headers, never with `PUBLIC_URL` |
| Another website sends messages | The tab's secret, the origin check and a JSON body that forces a preflight, which is never granted |
| A project or a model talks the program into running commands or reading files | Built-in tools, hooks, plugins, instruction files and `@file` mentions are off. The first message of the program lists its tools, and anything beyond ours ends the turn before it starts. |
| Code injection through the command line | Programs start without a shell. Models must be on the server's list. Messages go through standard input. |
| Keys leak to the program or the browser | The program gets a short list of variables without API keys. The workshop key is passed in the environment, not in arguments or files. Keys are cut from error messages. |
| Requests to other hosts | Addresses come only from the server's settings. Redirects are refused. |
| A turn that never ends | 80 tool calls, 40 rounds, 20 minutes, and the whole process group is stopped when you press Stop or close the page |
| Markup in answers | Answers become text nodes. Links are not clickable. |

## Tests

`tests/unit/chat.test.ts` covers the rules for the chat, with stand-ins for the two programs.

The end-to-end tests run in Chromium against the real build and server.

| Claim | Test |
| --- | --- |
| Model code cannot reach the network, storage or the page | `tests/e2e/sandbox.spec.ts`, 17 attempts from inside a model |
| The policy alone blocks the network, even with an attacker's worker | `tests/e2e/sandbox.spec.ts` |
| `sandbox.html` opened directly has an opaque origin and the same strict policy | `tests/e2e/sandbox.spec.ts` |
| An endless loop is stopped and the page stays usable | `tests/e2e/sandbox.spec.ts` |
| Two kinds of memory abuse are stopped | `tests/e2e/sandbox.spec.ts` |
| Forged messages do no harm, and markup in names is shown as text | `tests/e2e/sandbox.spec.ts` |
| "New key" locks out connected clients | `tests/e2e/refine.spec.ts` |
| Broken files give an error and the page keeps working | `tests/e2e/files.spec.ts` |
| Broken STL, bad OBJ indices, a zip bomb and component loops are refused | `tests/unit/formats.test.ts` |

Host and Origin checks, OAuth, body limits, path handling and tab replacement are covered by `tests/unit/server.test.ts`.
container settings. Firefox and Safari have not been tested at all, and the sandbox depends on the browser.

## Known limits

- **The memory guard is best effort.** It counts buffers and caps WebAssembly memory. Other allocations end only at the
  browser's own limit or the time limit. A hostile model may crash the tab.
- **`unsafe-eval` is allowed inside the sandbox.** MuJoCo and Open CASCADE need it for their bindings. The page itself does not allow it.
- **The sandbox is only as strong as the browser.** A browser bug can break it. Keep the browser up to date.
- **There are no user accounts.** Anyone who can open the page can use the server for a workspace of their own.
  Put a login in front of a public address.
- **Any well-formed key is accepted on `/mcp`.** The server does not know which keys exist. An invented key can list the
  tools and read the modelling guide, but it reaches no project.
- **Rate limits are simple.** There are 240 requests per minute for each key and 60 per minute for each network address on
  `/oauth/`, and no limit per user. Behind a proxy all visitors share one address, because `X-Forwarded-For` is not read.
- **Many tabs can fill the server.** `MAX_TABS` caps the number. Whoever fills it keeps others out.
- **The key does not expire.** It works until the user presses "New key", and it covers whichever project is open.
  It is stored in the browser, and "New key" disconnects every AI at once.
- **The server's operator can see the traffic.** Tool calls, code and pictures pass through the server unencrypted by
  Partsmith. Use only a server you trust. The server writes no keys to disk. In memory it keeps hashes, and the key itself only for a sign-in that is not finished.
- **Without https, others in the network can read the key and the traffic.** Plain http is fine on your own computer only.
- **Prompt injection is possible.** Names, notes, code comments and pictures in a project reach the user's AI. The hint
  that they are data does not stop every AI from following them. Be careful with projects from strangers, above all if your AI can use other tools.
- **The AI's provider sees the project.** Everything a tool returns goes to the AI you connected.
- Other people with an account on the same computer can open the page and use the chat with your login while the server runs.
  So can a proxy or tunnel on this computer that rewrites the host name and adds no header of its own.
- `~/.codex/AGENTS.md` and settings managed by an organisation still apply to Codex and Claude Code.
- Codex keeps a few harmless tools of its own, such as listing the resources of our MCP server.
- Anyone who can open a shared server can spend its API keys. Thirty messages a minute per address is the only limit.
- The switches were checked with Claude Code 2.1.355 and Codex 0.179.0 against a mock model. A later version may behave differently.
