import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { request, type OutgoingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { userInfo } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { Readable } from 'node:stream';
import type { ReadableStream as WebStream } from 'node:stream/web';
import { app, BrowserWindow, dialog, Menu, nativeTheme, protocol, screen, session, shell, type Session, type WebContents } from 'electron';
import { createApp } from '../server/index.ts';
import { readChatConfig } from '../server/chat/index.ts';
import { readConfig } from '../server/env.ts';
import { APP_NAME, APP_SLUG } from '../src/config.ts';
import { menu, words } from './menu.ts';

/**
 * The desktop app: the same server as in `server/`, started inside this process, and one window that shows its page.
 * The window loads partsmith://app/, never an http address, so its storage does not depend on the port.
 * Everything the page may do beyond a normal web page is decided in this file; there is no preload script.
 */
const ORIGIN = `${APP_SLUG}://app`;
/** Fixed, so that the MCP address you gave your AI stays the same. */
const PORT = 47821;
/** Files outside the archive: licences, and the LGPL part, which anyone may replace. */
const OUTSIDE = app.isPackaged ? process.resourcesPath : join(import.meta.dirname, '../outside');

protocol.registerSchemesAsPrivileged([{ scheme: APP_SLUG, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
// Without a graphics card, Chromium refuses WebGL unless this is set, because web pages could attack the software renderer.
// Only our own page and shaders run here, and without it the app shows nothing in a virtual machine.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// Chromium finds no host at all, so neither the page nor Chromium itself (it would fetch spelling dictionaries from Google)
// can contact anyone. The server's own requests to AI providers go through Node and are not affected.
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND');

const text = words(app.getPreferredSystemLanguages()[0] ?? app.getLocale());
if (app.isPackaged && debugged()) {
  console.error(text.noDebug);
  app.exit(1);
} else if (app.isPackaged && unprotected()) {
  console.error(text.noSandbox);
  void app.whenReady().then(() => (dialog.showErrorBox(APP_NAME, text.noSandbox), app.exit(1)));
} else if (!app.requestSingleInstanceLock()) app.exit(0);
else void start().catch((e: Error) => app.whenReady().then(() => (dialog.showErrorBox(APP_NAME, `${text.failed}\n\n${e.message}`), app.exit(1))));

/** Like Chrome: a debugger may look into an empty profile, but not into the one with your projects and keys. */
function debugged(): boolean {
  // The real paths, so that a link or other capital letters do not pass for another folder.
  const real = (p: string) => { try { return realpathSync.native(p); } catch { return p; } };
  const standard = relative(real(join(app.getPath('appData'), app.name)), real(app.getPath('userData'))) === '';
  return standard && ['remote-debugging-port', 'remote-debugging-pipe'].some((s) => app.commandLine.hasSwitch(s));
}

/**
 * Projects from strangers contain code, so the app does not run without Chromium's sandbox. The launcher in an AppImage
 * switches it off without a word where the system blocks it, as Ubuntu does.
 */
function unprotected(): boolean {
  if (app.commandLine.hasSwitch('no-sandbox')) return process.env.PARTSMITH_NO_SANDBOX !== '1';
  app.enableSandbox(); // for every process of the page; this also removes the option above, hence the order
  return false;
}

async function start(): Promise<void> {
  // A terminal that is gone must not end the app at the next line it prints.
  for (const s of [process.stdout, process.stderr]) s.on('error', () => {});
  const path = terminalPath();
  const cfg = readConfig({ ...process.env, PORT: process.env.PORT ?? String(PORT), HOST: '127.0.0.1', PUBLIC_URL: undefined });
  const windowKey = randomBytes(32).toString('base64url');
  const { server, workspaces, chat } = createApp(cfg, join(import.meta.dirname, 'page'), readChatConfig(process.env, cfg), { windowKey });
  const port = await listen(server, cfg.port).catch(() => listen(server, 0));
  await app.whenReady();

  lock(session.defaultSession);
  protocol.handle(APP_SLUG, async (req) => {
    const { pathname } = new URL(req.url);
    if (pathname.startsWith('/chat/')) await path;
    return forward(req, port, windowKey);
  });
  const stop = () => {
    chat.close();
    workspaces.closeAll();
    server.close();
    server.closeAllConnections();
  };
  const win = open(stop);
  app.on('second-instance', () => {
    if (win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  // One window is the whole app, also on a Mac: without the page an AI has nothing to work on.
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', stop);
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((ok, no) => {
    server.once('error', no);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', no);
      ok((server.address() as AddressInfo).port);
    });
  });
}

/** Passes a request of the page on to the server, both ways as a stream. The key goes only from this process to itself. */
async function forward(req: Request, port: number, windowKey: string): Promise<Response> {
  const url = new URL(req.url), origin = req.headers.get('origin');
  // The sandboxed frames have the origin "null". Their policy forbids requests already; this is the second lock.
  if (url.host !== 'app' || (origin !== null && origin !== ORIGIN)) return new Response(null, { status: 403 });
  const swap = /^\/vendor\/(replicad-opencascadejs\/(?:replicad_single\.(js|wasm)|LICENSE))$/.exec(url.pathname);
  if (swap && req.method === 'GET') return file(join(OUTSIDE, swap[1]), swap[2] === 'js' ? 'text/javascript' : swap[2] ? 'application/wasm' : 'text/plain');

  const headers: OutgoingHttpHeaders = {};
  for (const name of ['accept', 'authorization', 'content-type', 'range']) if (req.headers.has(name)) headers[name] = req.headers.get(name)!;
  headers['x-partsmith-window'] = windowKey;
  headers.origin = `http://127.0.0.1:${port}`;
  return new Promise((resolve, reject) => {
    // Without an agent every request has a connection of its own, so ending one tells the server that the page has gone away.
    const out = request({ host: '127.0.0.1', port, method: req.method, path: url.pathname + url.search, headers, agent: false }, (res) => {
      const h = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined && !/^(connection|keep-alive|transfer-encoding)$/.test(k)) h.set(k, String(v));
      const empty = req.method === 'HEAD' || [204, 304].includes(res.statusCode!);
      if (empty) res.resume();
      resolve(new Response(empty ? null : web(res), { status: res.statusCode, headers: h }));
    });
    out.on('error', reject);
    req.signal.addEventListener('abort', () => out.destroy());
    if (req.body) Readable.fromWeb(req.body as WebStream).on('error', () => out.destroy()).pipe(out);
    else out.end();
  });
}
const web = (r: Readable) => Readable.toWeb(r) as unknown as ReadableStream<Uint8Array>;
const file = (path: string, type: string): Promise<Response> => new Promise((ok) => {
  const r = createReadStream(path);
  r.once('open', () => ok(new Response(web(r), { headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } })));
  r.once('error', () => ok(new Response(null, { status: 404 })));
});

/** What the window may not do, whatever happens in the page. */
function lock(s: Session): void {
  const ours = (url: string) => url === ORIGIN || url.startsWith(`${ORIGIN}/`);
  const allowed = (permission: string, origin: string) => permission === 'clipboard-sanitized-write' && ours(origin);
  s.setPermissionRequestHandler((_, permission, done, details) => done(allowed(permission, details.requestingUrl)));
  s.setPermissionCheckHandler((_, permission, origin) => allowed(permission, origin));
  s.setDevicePermissionHandler(() => false);
  // The page's policy blocks foreign addresses already. This also holds where the policy does not reach.
  s.webRequest.onBeforeRequest((d, done) => done({ cancel: !(ours(d.url) || /^(blob|data|devtools):/.test(d.url)) }));
  s.on('will-download', (e, item) => {
    if (!item.getURL().startsWith(`blob:${ORIGIN}/`)) return e.preventDefault();
    item.setSaveDialogOptions({ title: item.getFilename(), defaultPath: join(app.getPath('downloads'), item.getFilename()) });
  });
  app.on('web-contents-created', (_, w: WebContents) => {
    // WebRTC is the one kind of connection that neither the page's policy nor the filter above covers.
    w.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    w.setWindowOpenHandler(({ url }) => {
      leave(url);
      return { action: 'deny' };
    });
    w.on('will-frame-navigate', (e) => {
      if (e.isMainFrame ? !ours(e.url) : e.url !== `${ORIGIN}/sandbox.html`) e.preventDefault();
    });
    w.on('will-redirect', (e) => e.preventDefault());
    w.on('will-attach-webview', (e) => e.preventDefault());
  });
}

/** Links open in the system's browser, and only https addresses: other schemes start programs. */
function leave(url: string): void {
  if (url === `${ORIGIN}/licences.txt`) return void shell.openPath(join(OUTSIDE, 'licences', 'third-party.txt'));
  if (URL.canParse(url) && new URL(url).protocol === 'https:') void shell.openExternal(new URL(url).href);
}

function open(stop: () => void): BrowserWindow {
  const stateFile = join(app.getPath('userData'), 'window.json');
  const { maximized, ...bounds } = place(stateFile);
  const win = new BrowserWindow({
    ...bounds, minWidth: 960, minHeight: 640, title: APP_NAME, show: false, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1a211e' : '#fbfcfb',
    ...(process.platform === 'linux' ? { icon: join(import.meta.dirname, 'icon.png') } : {}),
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
      webSecurity: true, webviewTag: false, spellcheck: false,
      // An AI works on the model while you look at another window.
      backgroundThrottling: false,
    },
  });
  if (maximized) win.maximize();
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu(text, leave, () => void shell.openPath(join(OUTSIDE, 'licences')))));
  app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion(), copyright: 'Apache-2.0', website: 'https://github.com/mihai-max/partsmith', iconPath: join(import.meta.dirname, 'icon.png') });
  win.once('ready-to-show', () => win.show());

  let saved = false;
  win.on('close', (e) => {
    try { writeFileSync(stateFile, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() })); } catch { /* the next start uses the default size */ }
    if (saved) return;
    // The page saves shortly after each change. Closing waits for the last one, but not for a page that hangs.
    e.preventDefault();
    saved = true;
    const flush = win.webContents.executeJavaScript('window.__partsmith?.flush?.()').catch(() => {});
    void Promise.race([flush, new Promise((ok) => setTimeout(ok, 3000))]).then(() => win.isDestroyed() || win.close());
  });
  let crashed = 0;
  win.webContents.on('render-process-gone', (_, d) => {
    if (d.reason === 'clean-exit' || win.isDestroyed()) return;
    // A model can exhaust the memory. Once is reloaded silently; twice in a minute would be a loop.
    const again = Date.now() - crashed < 60_000;
    crashed = Date.now();
    if (again && dialog.showMessageBoxSync(win, { type: 'warning', message: text.crashed, buttons: [text.reload, text.quit], cancelId: 1 }) === 1) return stop(), app.exit(1); // exit() skips will-quit
    win.webContents.reload();
  });
  // Without this, a page that cannot load would leave an app without a window.
  win.loadURL(`${ORIGIN}/`).catch(() => win.isDestroyed() || win.show());
  return win;
}

/** The last size and position, if a screen still shows enough of it to grab the title bar. */
function place(stateFile: string): { width: number; height: number; x?: number; y?: number; maximized?: boolean } {
  const standard = { width: 1440, height: 920 };
  try {
    const s = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (![s.x, s.y, s.width, s.height].every(Number.isInteger)) return standard;
    const { workArea: a } = screen.getDisplayMatching(s);
    const width = Math.min(Math.max(s.width, 960), a.width), height = Math.min(Math.max(s.height, 640), a.height);
    const seen = s.x + width > a.x + 100 && s.x < a.x + a.width - 100 && s.y >= a.y - 10 && s.y < a.y + a.height - 50;
    return { width, height, ...(seen ? { x: s.x, y: s.y } : {}), maximized: s.maximized === true };
  } catch {
    return standard;
  }
}

/**
 * An app started from the Dock or a menu gets a short PATH without Homebrew or nvm, so Claude Code and Codex would seem
 * missing. As code editors do, this asks your own login shell for the PATH you have in a terminal, and for nothing else.
 */
function terminalPath(): Promise<void> {
  if (process.platform === 'win32' || process.stdout.isTTY) return Promise.resolve();
  let sh = process.env.SHELL;
  try { sh ||= userInfo().shell ?? undefined; } catch { /* an account without an entry in the system's list */ }
  if (!sh) return Promise.resolve();
  return new Promise((ok) => {
    const mark = randomBytes(8).toString('hex');
    // In a session of its own, an interactive shell cannot stop this app over the terminal.
    const p = spawn(sh, ['-ilc', `printf %s ${mark} "$PATH" ${mark}`], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    const done = () => {
      clearTimeout(timer);
      const found = out.split(mark)[1]?.split(delimiter).filter((d) => d.startsWith('/')) ?? [];
      if (found.length) process.env.PATH = [...new Set([...found, ...(process.env.PATH ?? '').split(delimiter)])].filter(Boolean).join(delimiter);
      ok();
    };
    p.on('error', done);
    p.on('close', done);
    // A shell may hang, or leave a helper behind that keeps the output open. The chat must not wait for either.
    const timer = setTimeout(() => {
      try { process.kill(-p.pid!, 'SIGKILL'); } catch { /* it has ended */ }
      p.stdout.destroy();
      done();
    }, 5000);
  });
}
