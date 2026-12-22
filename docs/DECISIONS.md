# Decisions

Newest first. Each entry says what was decided, why, and what would change it.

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
