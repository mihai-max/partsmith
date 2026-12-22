# Partsmith

An open source workshop for parametric 3D models that runs on your own computer. Describe an object in the chat, and the
AI writes the model while Partsmith builds it on your computer. It comes as an app for macOS, Windows and Linux, or as a small server for
the browser. The chat works with your own Claude Code or Codex, which Partsmith can install for you, or with an API key or a local model. Other AI apps can connect over [MCP](https://modelcontextprotocol.io).

It:

- builds real solids with Open CASCADE, with sliders for the sizes
- checks printability: closed solids, wall thickness, overhangs, printer size, overlaps, play and collisions
- simulates motion with rigid body physics: hinges, slides, gears, motors, pushes and drops
- estimates stress and movement under a load
- writes 3MF, STL and STEP files
- writes a build guide: grouped parts list, how to make each part, assembly steps with an exploded view, and a PDF with
  full-size (1:1) cutting templates and a 50 mm check square. Templates are also available as SVG.

Partsmith is an independent alternative to Claude 3D Builds and is not affiliated with Anthropic.

![The start screen: a cutting mat with example parts and a field for a new one](docs/images/start.png)

![The print check of a hinged box](docs/images/check.png)

| Strength | Phone |
| --- | --- |
| ![Strength test](docs/images/load.png) | ![Partsmith at phone size](docs/images/phone.png) |

## Install the desktop app

Download the file for your system from the [releases](https://github.com/mihai-max/partsmith/releases).

| System | File |
| --- | --- |
| Mac with an Apple chip, macOS 13 or later | `Partsmith-0.3.0-macos-arm64.dmg` |
| Mac with an Intel chip, macOS 13 or later | `Partsmith-0.3.0-macos-x64.dmg` |
| Windows 10 and 11 | `Partsmith-0.3.0-windows-x64.exe` |
| Ubuntu and Debian | `Partsmith-0.3.0-linux-amd64.deb` |
| Other Linux systems | `Partsmith-0.3.0-linux-x86_64.AppImage` |

The app is not signed with a paid certificate, so macOS and Windows warn you the first time. To check that your file is the one
from the release, compare its SHA-256 with the line in `SHA256SUMS`:
`shasum -a 256 <file>` (Mac), `sha256sum <file>` (Linux), `Get-FileHash <file>` (Windows PowerShell).

**macOS.** Open the .dmg and drag Partsmith to Applications.
1. Open Partsmith. macOS says that it could not verify the app. Press **Done**, not "Move to Trash".
2. Open System Settings, then Privacy & Security, and scroll down to Security. Next to the line about Partsmith, press **Open Anyway**.
   The button is there for about an hour after step 1.
3. Confirm with **Open Anyway** and your password. macOS asks only once per version.

On macOS 13 and 14, a right-click on the app and **Open** does the same.

**Windows.** Start the .exe.
1. If Edge holds back the download, choose **…** next to the file, **Keep**, **Show more**, **Keep anyway**.
2. At "Windows protected your PC", press **More info**, then **Run anyway**.
3. Choose "Only for me". This needs no administrator rights.

If Smart App Control is on (some new Windows 11 computers), it blocks unsigned apps and has no exception for a single app. Use the
version in the browser there.

**Ubuntu and Debian.** `sudo apt install ./Partsmith-0.3.0-linux-amd64.deb`

**AppImage.** `chmod +x` the file and start it. On Ubuntu 23.10 and later it refuses to start, because the system blocks the sandbox
for programs that were not installed. Use the .deb there.

Your projects are in the app's own storage, not in the browser's. To move one over, save it as a file and open it in the other.
Uninstalling keeps them. They are in `~/Library/Application Support/Partsmith`, `%APPDATA%\Partsmith` or `~/.config/Partsmith`.

Other AI apps connect to `http://127.0.0.1:47821/mcp` with the key from the settings. If another program uses that port, the app takes
a free one for this start and shows the new address. OAuth does not work in the desktop app, so clients need the key. Set `PORT` to change the port.

There are no automatic updates. Install a newer version over the old one.

## Run it in the browser

You need Node 22.18 or newer.

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:8080, try an example, or write in the chat.

With Docker:

```sh
docker compose up
```

This builds the image and opens the same address, on this computer only. Claude Code and Codex are not available in the
chat this way, because they are not in the container. For those, start Partsmith with `npm start`.

## Chat

Choose the AI under the message field. Settings, AI shows what is ready, and installs or signs in what is missing.

| Engine | What it needs | Who pays |
| --- | --- | --- |
| Claude Code | can be installed and signed in from the chat | your Claude plan, or whatever you signed in with |
| Codex | can be installed and signed in from the chat | your ChatGPT plan, or whatever you signed in with |
| Anthropic API | `ANTHROPIC_API_KEY` in `~/.partsmith/keys.env` or `.env` | your API account |
| OpenAI-compatible API | `OPENAI_BASE_URL` in `~/.partsmith/keys.env` or `.env`, for example `http://127.0.0.1:11434/v1` for Ollama, or `OPENAI_API_KEY` | the endpoint you chose |

**How the local programs are used.** Partsmith starts your own, unmodified `claude` or `codex`, once per message. It never asks
for, reads or stores your login: signing in happens in the vendor's program and on the vendor's page. The program can only use the workshop tools below. Its shell,
file and web tools are switched off, your settings and hooks are not loaded, and if a version offers a tool that cannot be
switched off, the chat refuses to use it. Your API keys are hidden from it, so it uses the login and not the key.

**Installing.** Claude Code and Codex: if they are missing, the chat offers to install them. Before that it shows the package, the version, the size (about 165 MB to download, 330 to 510 MB on disk) and the folder.
  They go into `~/.partsmith/programs`, not into your system, and "Remove" deletes them again. Your settings and login in `~/.claude` and `~/.codex` stay.

An own installation of Claude Code or Codex is found and used as it is, unless Partsmith has installed a copy: then the copy is used. `CLAUDE_BIN` and `CODEX_BIN` always win.

Signing in happens in the vendor's program and on the vendor's page. Partsmith never sees a password, code or token.

Proxy: downloads use `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` with Node 22.21 or later, or 24.5 or later. Older versions connect directly. SOCKS proxies are not supported.
  A company certificate can be added with `NODE_EXTRA_CA_CERTS` when you run Partsmith with Node.

API keys can stand in `~/.partsmith/keys.env`. The environment and `.env` win. It is read only when Partsmith runs for your own computer, not on a shared server.

The programs are offered only to a browser on the same computer, without a proxy in front and without `PUBLIC_URL`. Anthropic's
[terms](https://code.claude.com/docs/en/legal-and-compliance) let you use your plan in the unmodified Claude Code, but do not let
an app route other people's requests through a plan. For anything shared, use an API key.

The engine sees the open project, pictures you attach and pictures of the model. With a local model, nothing leaves your network.
Conversations are saved with the project in your browser. Claude Code and Codex also keep their own session files.

## Connect another AI app

Any AI app that speaks MCP can use the workshop too. Open Settings, Other apps. It shows the address and your key. Keep Partsmith open while you work:
the model is built in its window or tab, not on the server. Whoever has the key can change the open project,
so treat it like a password. **New key** disconnects every AI that uses the old one.

**Claude Code.** Copy the command from the page. It looks like this:

```sh
claude mcp add --transport http partsmith http://127.0.0.1:8080/mcp --header "Authorization: Bearer psm_..."
```

**Apps with custom connectors** (server only, not the desktop app). Add a connector with the address `https://your-address/mcp`. The app opens a page on your
server where you allow the access. Open it in the browser that holds your projects. The app must be able to reach the
address over https, and `PUBLIC_URL` must be set.

**Any other MCP client.** Choose "Streamable HTTP", enter the address and send the header `Authorization: Bearer psm_...`.

## MCP tools

| Tool | What it does |
| --- | --- |
| `modelling_guide` | Explains how to write model code. Answered by the server. |
| `get_project` | Reads code, sizes, parts, joints, imported files, open comments and recent versions |
| `write_model` | Replaces the model code and builds it |
| `edit_model` | Changes parts of the code by exact text replacement and builds it |
| `set_parameters` | Sets sizes like the sliders do |
| `view_model` | Returns a picture of the model |
| `check_printability` | Checks the printed parts and how all parts fit |
| `simulate_motion` | Runs the physics and reports joint travel, tipping and contacts, with pictures |
| `stress_test` | Estimates safety factor, movement and the weakest spot, with a picture |
| `get_comments` | Reads the comments you pinned to the model |
| `resolve_comment` | Closes a comment with a short reply |
| `get_references` | Returns the photos and sketches in the project |
| `list_versions` | Lists the version history |
| `restore_version` | Brings back an earlier version |

All tools except `modelling_guide` run in your browser tab.

## Settings

Environment variables, all optional. [.env.example](.env.example) lists them too.

| Name | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Address to listen on. The Docker image uses `0.0.0.0`. |
| `PORT` | `8080` | Port to listen on |
| `PUBLIC_URL` | none | The address people open, such as `https://parts.example.org`, without a path. Needed behind a proxy. |
| `ALLOWED_HOSTS` | none | More host names to answer to, separated by commas. `localhost`, the name in `PUBLIC_URL` and IP addresses always work. |
| `ALLOWED_ORIGINS` | none | More web origins whose requests pass the origin check. The server sends no CORS headers, so this alone does not let a web page on another site read the answers. |
| `MAX_TABS` | `200` | Most browser tabs connected at the same time |
| `CHAT_ENGINES` | all | Which engines to offer: `claude-code`, `codex`, `anthropic`, `openai`, or `none` |
| `CLAUDE_BIN`, `CODEX_BIN` | found on the path | Where the programs are |
| `CLAUDE_CODE_MODELS` | `default,opus,sonnet,haiku` | Choices for Claude Code. `default` keeps the setting of the program. |
| `CODEX_MODELS` | `default` | Choices for Codex |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | none, `https://api.anthropic.com` | Key and address for the Anthropic API |
| `ANTHROPIC_MODELS` | `claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5` | Choices for the Anthropic API |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | none | Key and address of any endpoint with OpenAI's Chat Completions |
| `OPENAI_MODELS` | asked from the endpoint | Choices for it |
| `OPENAI_VISION` | `1` | `0` for models that cannot read pictures |

`npm start` reads these from a file named `.env` in the project folder.

## Behind a reverse proxy

Partsmith has no user accounts. If the address is public, put a login in front of it: otherwise anyone who opens the page
can spend your API keys through the chat. This works with a proxy such as
Nginx Proxy Manager and a login by Authentik forward auth, or anything similar. That setup has not been tested yet.

1. Set `PUBLIC_URL` to the https address. Without it, the sign-in for connectors hands out `http://` links.
2. Let these paths bypass the login, because AI clients cannot pass it:
   - `/mcp`
   - `/.well-known/`
   - `/oauth/register`
   - `/oauth/token`
3. Send everything else through the login, including `/chat/`, `/bridge/`, `/oauth/authorize`, `/oauth/check` and `/oauth/approve`.
4. Turn buffering off for `/bridge/`, `/chat/` and `/mcp`. The server sends `X-Accel-Buffering: no`, which nginx follows by default.
5. Pass the `Authorization` header on unchanged. Both the tab and the AI use it.
6. Allow request bodies of 16 MB for `/bridge/`, and at least 300 seconds of read timeout for `/mcp`. A stress test can take that long.

The key protects your project on `/mcp`. The other three open paths hold no project data: a connector gets a key only
after you press Allow on a page behind the login. More in [docs/SECURITY.md](docs/SECURITY.md).

Extra lines for nginx, inside the locations for `/mcp` and `/bridge/`:

```nginx
proxy_buffering off;
proxy_read_timeout 300s;
client_max_body_size 16m;
```

## What is estimated and what is ignored

**Stress** uses linear finite elements on a grid of small cells. It takes material, infill, solid skin and the weaker bond
between printed layers into account. It ignores impacts, fatigue, heat, creep, tipping, loose joints and screw threads.
It is meant for slow, one-time loads.

**Motion** treats parts as rigid, with simplified contact shapes and typical friction. Printed parts are weighed with 20 % infill.

**Printability** looks at the shape only. It does not slice the model and does not know your printer's settings.

These are estimates. Test the real part before anything depends on it. If people's safety depends on a part, a qualified
person must test it.

## File formats

| Format | Open | Save |
| --- | --- | --- |
| STEP | yes | yes, exact surfaces. Parts that are meshes are written as flat facets. |
| 3MF | yes | yes, with part names and colours |
| STL | yes | yes, shape only |
| OBJ | yes | no |
| `.partsmith` | yes | yes, the whole project |

Files up to 120 MB can be opened. Projects are saved in your browser, not on the server. Save important ones as a file.

## Tested and not tested

Tested, in Chromium only:

- scripted MCP clients, with the current SDK and with the older SDK for the 2025 protocol. The test supplies what an AI would write.
- the sandbox, the examples, and saving and opening files
- installing and signing in from the chat, with a stand-in registry and stand-in programs. The real packages of both programs were
  also downloaded, checked, unpacked and started with `--version` on Linux.
- the desktop app on Linux, as .deb and AppImage
- the chat with stand-ins for all four engines. The real Claude Code 2.1.355 and Codex 0.179.0 were also run through it, on Linux,
  but with a mock model behind them: starting, tool calls, pictures and resuming work, the quality of the answers is unknown.

**Not** tested:

- with a live AI model, and with a real Claude or ChatGPT plan
- a completed real sign-in started from Partsmith
- on Windows. The installer was built on Linux and installs under Wine, but the app has not been seen running on Windows.
- on macOS. The .dmg can only be built on a Mac. The release workflow does that and has not run yet.
- the Docker image
- with the connectors of Claude or ChatGPT
- in Firefox or Safari
- on a physical phone
- on a real printer

If you try one of these, please open an issue and say how it went.

## Measured accuracy

These numbers come from `npm test` (written to `test-results/measurements.txt`).

| Check | Compared with | Error |
| --- | --- | --- |
| Cantilever 200 x 10 x 10 mm, tip movement, 12 cells over the height | F L^3 / (3 E I) | -0.17 % |
| Same beam, 4 cells over the height | F L^3 / (3 E I) | -0.32 % |
| Same beam, bending stress at half length | M c / I | below 0.01 % |
| Cantilever turned 27 degrees against the grid | F L^3 / (3 E I) | 1.4 % |
| Square and round bar in tension, stress | F / A | 0.00 % and 0.23 % |
| Plate with a hole, peak stress, 0.78 mm cells | Heywood formula | -8.8 % (too low) |
| Pendulum period | theory for a physical pendulum | 0.001 % |
| Gear pair 14:40, simulated ratio | tooth counts | below 0.001 % |
| STEP round trip, volume | exact value | below 1e-9 % |
| STL, 3MF and OBJ round trip, volume | exact value | 0.005 % |

Local stress peaks at holes and corners come out too low on this kind of grid. Read the safety factor with that in mind.

## Add a language

Copy `src/i18n/en.json`, translate the values and add one line to `LANGUAGES` in `src/app/i18n.ts`. English and German are included.

## Build and release

`npm ci`, then `npm run desktop` starts the app, and `npm run desktop:dist` makes the installers for your system in `release/`.
Linux can also build the Windows installer with `node scripts/desktop-dist.mjs --win --x64` if Wine with its 32-bit part is installed.
A .dmg needs a Mac. Test a packed app with `node tests/desktop/smoke.mjs <program>`.
After a change of `public/icon.svg`, run `node scripts/icon.mjs`.

Push a tag such as `v0.3.0` that matches `package.json`. The Release workflow builds and starts the app on all four systems and creates
a **draft** release with `SHA256SUMS`. Check it and publish it by hand. Secrets for signing, all optional, are named at the top of
`.github/workflows/release.yml`.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Design decisions are in [docs/DECISIONS.md](docs/DECISIONS.md).

## Licence

[Apache License 2.0](LICENSE). Partsmith ships other open source software, among it Open CASCADE under the LGPL 2.1.
See [NOTICE](NOTICE) and [THIRD_PARTY_LICENSES](THIRD_PARTY_LICENSES).
