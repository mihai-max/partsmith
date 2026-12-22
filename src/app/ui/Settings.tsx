import type { ComponentChildren, ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { APP_NAME, APP_SLUG, APP_VERSION } from '../../config';
import { app, bridge, loadApp, newKey, reconnect, token, workspaceSecret } from '../bridge';
import { choice, engines, loadEngines, showChat } from '../chat';
import { lang, LANGUAGES, setLang, t, type Lang } from '../i18n';
import { screen, settingsPage, type SettingsPage } from '../store';
import { Button, Choice, Copy, Dialog } from './bits';
import { Engines, Trouble } from './Engines';
import { Bot, CircleHelp, Mark, Plug, SlidersHorizontal } from './icons';
import { applyViewerColors } from './Stage';

function AiPage() {
  useEffect(() => { if (!engines.value) void loadEngines(); }, []);
  return (
    <>
      <p>{t('setup.intro')}</p>
      <Engines />
      {choice.value && screen.value === 'work' && <div class="row"><Button kind="main" onClick={showChat}>{t('settings.toChat')}</Button></div>}
    </>
  );
}

function AppsPage() {
  const [renewed, setRenewed] = useState(false);
  const [asked, setAsked] = useState(!!app.value);
  const load = () => loadApp().then(() => setAsked(true));
  useEffect(() => { void workspaceSecret(); void load(); }, []);
  const info = app.value, key = token.value, b = bridge.value;
  if (!info) return asked ? <Trouble><p>{t('chat.offline')}</p><Button onClick={load}>{t('setup.again')}</Button></Trouble> : <p class="working"><span class="spin" />{t('ai.connecting')}</p>;
  const connectors = !info.desktop && info.mcp.startsWith('https://');
  return (
    <>
      <p>{t(info.desktop ? 'ai.introDesktop' : 'ai.intro')}</p>
      {b.state === 'replaced' ? <div class="row"><p role="status">{t('ai.replaced')}</p><Button onClick={reconnect}>{t('ai.takeover')}</Button></div>
        : b.client && b.state === 'linked' && <p role="status">{t('ai.linked', { client: b.client })}</p>}
      <section>
        <h3>{t('ai.claudeCode')}</h3>
        <p class="hint">{t('ai.claudeCodeText')}</p>
        <Copy text={`claude mcp add --transport http ${APP_SLUG} ${info.mcp} --header "Authorization: Bearer ${key}"`} label={t('ai.claudeCode')} />
      </section>
      <section>
        <h3>{t('ai.other')}</h3>
        <p class="hint">{t('ai.otherText')}</p>
        <Copy text={info.mcp} label={t('ai.url')} />
        <Copy text={`Authorization: Bearer ${key}`} label={t('ai.key')} />
      </section>
      {!info.desktop && <section>
        <h3>{t('ai.apps')}</h3>
        <p class="hint">{t(connectors ? 'ai.appsText' : 'ai.appsHttp')}</p>
        {connectors && <Copy text={info.mcp} label={t('ai.apps')} />}
      </section>}
      <section>
        <h3>{t('ai.key')}</h3>
        <p class="hint">{t('ai.keyWarn')}</p>
        <div class="row"><Button onClick={async () => { await newKey(); setRenewed(true); }}>{t('ai.newKey')}</Button><span class="hint" role="status">{t(renewed ? 'ai.newKeyDone' : 'ai.newKeyHint')}</span></div>
      </section>
      <section>
        <h3>{t('ai.then')}</h3>
        <p>{t('ai.sample')}</p>
      </section>
    </>
  );
}

type Theme = 'system' | 'light' | 'dark';
function GeneralPage() {
  const set = document.documentElement.dataset.theme;
  const [theme, setTheme] = useState<Theme>(set === 'dark' || set === 'light' ? set : 'system');
  const change = (v: Theme) => {
    setTheme(v);
    if (v === 'system') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = v;
    try { if (v === 'system') localStorage.removeItem('theme'); else localStorage.setItem('theme', v); } catch { /* storage is off */ }
    applyViewerColors();
  };
  return (
    <div>
      <Choice label={t('settings.language')} value={lang.value} options={Object.entries(LANGUAGES).map(([k, v]) => ({ value: k as Lang, label: v.label }))} onChange={setLang} />
      <Choice label={t('settings.theme')} value={theme} options={(['system', 'light', 'dark'] as const).map((v) => ({ value: v, label: t(`settings.themes.${v}`) }))} onChange={change} />
    </div>
  );
}

function HelpPage() {
  const keys: [string[], string][] = [
    [['←', '→', '↑', '↓'], t('help.turn')], [['+', '−'], t('help.zoom')], [['0'], t('help.fit')], [['N', 'P'], t('help.pick')], [['C'], t('help.comment')], [['1', '–', '6'], t('help.tabs')], [['Esc'], t('help.escape')],
  ];
  return (
    <>
      <section><h3>{t('help.keys')}</h3><p class="hint">{t('help.keysText')}</p>
        <dl class="shortcuts">{keys.map(([k, v]) => <div key={v}><dt>{k.map((x) => (x === '–' ? <span key={x}>{x}</span> : <kbd key={x}>{x}</kbd>))}</dt><dd>{v}</dd></div>)}</dl>
      </section>
      <section>
        <h3>{t('help.aboutTitle')}</h3>
        <p>{t('help.about', { version: APP_VERSION })}</p>
        <p>{t('help.private')}</p>
        <p><a href="/licences.txt" target="_blank" rel="noopener">{t('help.licences')}</a></p>
      </section>
    </>
  );
}

const PAGES: { id: SettingsPage; page: ComponentType; icon: ComponentType<{ class?: string }> }[] = [
  { id: 'ai', page: AiPage, icon: Bot }, { id: 'apps', page: AppsPage, icon: Plug }, { id: 'general', page: GeneralPage, icon: SlidersHorizontal }, { id: 'help', page: HelpPage, icon: CircleHelp },
];

export function SettingsDialog() {
  const at = Math.max(0, PAGES.findIndex((x) => x.id === settingsPage.value)), { id, page: Page } = PAGES[at];
  const tabs = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  useEffect(() => { body.current!.scrollTop = 0; }, [id]);
  const move = (e: KeyboardEvent) => {
    const by = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (at + by + PAGES.length) % PAGES.length;
    settingsPage.value = PAGES[next].id;
    (tabs.current!.children[next] as HTMLElement).focus();
  };
  return (
    <Dialog title={t('nav.settings')} onClose={() => (settingsPage.value = '')} wide>
      <div class="settings">
        <div class="pages" role="tablist" aria-label={t('settings.pages')} ref={tabs} onKeyDown={move}>
          {PAGES.map(({ id: x, icon: Icon }) => <button key={x} type="button" role="tab" id={`settings-${x}`} aria-controls="settings-page" aria-selected={x === id} tabIndex={x === id ? 0 : -1} onClick={() => (settingsPage.value = x)}><Icon class="icon-svg" />{t(`settings.page.${x}`)}</button>)}
        </div>
        <div class="page" id="settings-page" role="tabpanel" aria-labelledby={`settings-${id}`} tabIndex={-1} ref={body}><h2>{t(`settings.title.${id}`)}</h2><Page /></div>
      </div>
    </Dialog>
  );
}

function Sheet(p: { children: ComponentChildren }) {
  return <main class="consent"><div><p class="brand"><Mark /><span>{APP_NAME}</span></p><h1>{t('ai.allowTitle')}</h1>{p.children}</div></main>;
}

/** The page an AI app sends the user to when it wants to connect. */
export function Consent() {
  const [info, setInfo] = useState<{ name: string; host: string } | 'bad' | null>(null);
  const request = Object.fromEntries(new URLSearchParams(location.search));
  useEffect(() => {
    fetch('/oauth/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) })
      .then(async (r) => setInfo(r.ok ? await r.json() : 'bad'))
      .catch(() => setInfo('bad'));
  }, []);
  const allow = async () => {
    const r = await fetch('/oauth/approve', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await workspaceSecret()}` }, body: JSON.stringify(request) }).catch(() => null);
    const u = r?.ok ? new URL((await r.json()).redirect) : null;
    if (u && (u.protocol === 'https:' || u.protocol === 'http:')) location.assign(u.href);
    else setInfo('bad');
  };
  if (!info) return <Sheet><p class="working" role="status"><span class="spin" />{t('ai.connecting')}</p></Sheet>;
  if (info === 'bad') return <Sheet><Trouble>{t('ai.allowBad')}</Trouble></Sheet>;
  return (
    <Sheet>
      <p>{t('ai.allowText', { name: info.name })}</p>
      <dl class="facts"><div><dt>{t('ai.allowHost')}</dt><dd class="host">{info.host}</dd></div></dl>
      <p class="hint">{t('ai.allowCare')}</p>
      <div class="row"><Button kind="main" onClick={allow}>{t('ai.allow')}</Button><Button onClick={() => location.assign('/')}>{t('ai.deny')}</Button></div>
    </Sheet>
  );
}
