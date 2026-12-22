# Decisions

Newest first. Each entry says what was decided, why, and what would change it.

## The interface is a cutting mat with one open tool (22 December 2026)

Mihai asked for a complete redesign with Impeccable and Unslop. Three fixed columns with five equal tabs became a start screen, a chat, the model and
one tool at a time. The model lies on a mat printed true to scale, so its size can be read without a dimension line. DESIGN.md and PRODUCT.md hold the rules.
Impeccable gave the method and the check of the code; none of its text or code is in the repository.

## Partsmith installs Claude Code and Codex itself (22 December 2026)

Mihai asked for it: "if cc or codex is not installed ask whether to install and handle the login flow in the app". Partsmith downloads the vendor's own package for this
computer from npm, checks and unpacks it into its own folder. No npm, no Node, no administrator rights and no install scripts are needed, and the user's other
installations stay untouched. The alternatives were `npm install -g` (needs npm, runs scripts, changes the system) and the vendors' install scripts
(`curl | sh`, nothing to check beforehand). Our copy updates only when the user agrees again; Claude Code's own updater is off for it (`DISABLE_UPDATES`), except when someone pastes the shown command into a terminal of their own.

## The sign-in stays with the vendors

Anthropic's terms forbid others to collect or pass on logins. So Partsmith runs `claude auth login` and `codex login`, waits, and asks the program afterwards whether it worked.
Codes that must be pasted go into a real terminal, never into the page. What would change this: an official way for apps to offer the sign-in.

## A browser that a sign-in opened is never closed

On Linux it can belong to the process group of the program. For a sign-in on Linux, only the program itself and processes of its group that run the same file, Claude Code, Codex, Node or Bun are stopped.

## Electron for the desktop app
The app needs Node for the server and for Claude Code and Codex, and the sandbox was tested only in Chromium. Electron brings both, the same
on every system. A shell around the system's web view would be about 100 MB smaller but would mean three browser engines to test.

## The window loads partsmith://app/, not http://127.0.0.1
Storage belongs to an address. With http, a different port would be a different, empty workshop. It also keeps the window's key out of the page.

## A fixed port with a fallback
Port 47821 stays the same so that the address in other AI apps keeps working. If it is taken, a free port is better than no start.

## No start without the sandbox
The launcher in an AppImage quietly adds `--no-sandbox` where the system blocks the sandbox. Projects from strangers contain code, so the app stops and
names the .deb, which sets up the permission.

## No automatic updates
An updater needs signed builds and a connection that the user did not ask for.

## Drafts, not releases
The workflow never publishes. A person looks at the files first.

## The chat runs the user's own Claude Code and Codex (22 December 2026)

Mihai asked for a built-in chat that can use his Claude and ChatGPT plans on his own computer. The server starts the installed,
unmodified programs in their print modes and gives them the same MCP tools as any other client. There is no login screen and
no code that touches credentials, because Anthropic's terms do not allow an app to offer a Claude login or to route other
people's requests through a plan. For the same reason, the local programs are off as soon as the server listens on the network, has
a public address or sits behind a proxy. There is no setting to override this.

## The chat has a hard stop

A turn ends after 80 tool calls, 40 rounds with an API, or 20 minutes. In a test, Claude Code with a misbehaving model called one tool
without end.

## MCP is the way an AI connects (22 December 2026)

Mihai changed the original brief during the build: "it has to be with MCP". The server therefore holds no
API keys and calls no AI provider. It runs an MCP endpoint, and the AI the user already has (Claude, ChatGPT,
Claude Code, any MCP client) calls tools that run in the user's browser tab. This removes the key handling and
the SSRF risk of a provider proxy, and it works with every provider that has an MCP client.
Version 0.2 added a chat inside the app. It uses the same tools, so nothing here had to change except that the server can
now hold API keys. The addresses they are sent to come from the server's settings and never from the browser.

## Stress on voxels with incompatible-mode bricks

Plain 8-node bricks bend far too stiffly when a wall is one or two cells thick. Bricks with incompatible modes do not,
and they cost nothing extra because all cells share one matrix. Multigrid cuts the solver to about 10 iterations.
Peaks at holes come out up to about 10 % too low; the README says so.

## Joints carry the load between moving parts, not contacts

In the motion simulation, contacts between the two sides of a joint or a gear pair are off. Simplified contact shapes
would jam the bearing. Collisions of real shapes over the joint range are found by the print check instead.

## Pushing to GitHub

The repository held Mihai's README commit. He approved a push on 22 December 2026, but the build session had no write
access to it, so the code was handed over as a zip and a git bundle.

## Tool calls run in the browser tab

AI-written code never runs on the server. The tab keeps one HTTP stream open to the server, receives tool calls
over it and posts the results back. A plain stream was chosen over WebSockets because it passes reverse proxies
without extra configuration.

## The AI's key is derived one-way from the tab's secret

A tab holds a random 256-bit secret. The key for the AI is a SHA-256 of it. The AI can drive the tab but cannot
pose as the tab. The server is stateless: it keeps only a hash while a tab is connected.

## All computation sits in opaque-origin iframes

Geometry, analysis and simulation each get their own sandboxed iframe and worker. The iframe policy names its one
script by hash and has no `'self'`, because `'self'` would let code leak data to our own server through script URLs.
MuJoCo and Open CASCADE need `unsafe-eval` for their bindings; that is confined to these frames.

## Moves copy shapes

In replicad, moving a shape deletes the original. AI-written code uses shapes twice all the time, so the kernel
wrapper makes every move work on a copy.
