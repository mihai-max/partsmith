import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { choice, choose, engines, loadEngines, unreachable, type EngineId, type EngineInfo } from '../chat';
import { n, t, type Key } from '../i18n';
import { begin, cancel, dismiss, flows, inTerminal, look, openKeys, poll, running, type Flow, type Job, type LocalId, type Offer } from '../setup';
import { settingsPage } from '../store';
import { Button, Copy } from './bits';
import { CircleCheck, ExternalLink, Terminal, TriangleAlert } from './icons';

const NAME: Record<LocalId, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };
const MAKER: Record<LocalId, string> = { 'claude-code': 'Anthropic', codex: 'OpenAI' };
const TERMS: Record<LocalId, string> = { 'claude-code': 'https://www.anthropic.com/legal/commercial-terms', codex: 'https://openai.com/policies/' };
const ACCOUNTS = ['max', 'pro', 'team', 'enterprise', 'subscription', 'console', 'api-key', 'token', 'third-party', 'chatgpt'];
const mb = (bytes: number) => `${n(bytes / 1e6, bytes < 1e7 ? 1 : 0)} MB`;

export function Trouble(p: { children: ComponentChildren; detail?: string }) {
  return <div class="alert with-icon" role="alert"><TriangleAlert class="icon-svg" /><div>{p.children}{p.detail && <small>{p.detail}</small>}</div></div>;
}

/** The server does not answer, so nothing about the AIs is known. */
export function NoServer() {
  const [busy, setBusy] = useState(false);
  return (
    <Trouble>
      <p>{t('setup.noServer')}</p>
      <Button disabled={busy} onClick={async () => { setBusy(true); await loadEngines(true); setBusy(false); }}>{t('setup.again')}</Button>
    </Trouble>
  );
}

/** One row per way to get an AI into the chat. Used in the chat while nothing is set up, and always in the settings. */
export function Engines() {
  const list = engines.value;
  useEffect(() => void poll(), []);
  if (!list) return unreachable.value ? <NoServer /> : <p class="working" role="status"><span class="spin" />{t('setup.looking')}</p>;
  const find = (id: EngineId) => list.find((e) => e.id === id);
  const local = (['claude-code', 'codex'] as const).filter(find);
  return (
    <ul class="ways">
      {local.map((id) => <Program key={id} id={id} e={find(id)!} />)}
      {!local.length && <li><h3>{NAME['claude-code']}, {NAME.codex}</h3><p class="hint">{t('setup.remote')}</p></li>}
      <Keys anthropic={find('anthropic')} openai={find('openai')} local={!!local.length} />
      <li>
        <h3>{t('setup.apps')}</h3>
        <p class="hint">{t('setup.appsText')}</p>
        <div class="row"><Button onClick={() => (settingsPage.value = 'apps')}>{t('setup.appsOpen')}</Button></div>
      </li>
    </ul>
  );
}

function Ready(p: { children: ComponentChildren }) {
  return <span class="way-ready"><CircleCheck class="icon-svg" />{p.children}</span>;
}
/** Says which AI answers in the chat, or makes this one answer. */
function Use({ id }: { id: EngineId }) {
  return choice.value?.engine === id ? <span class="hint">{t('setup.inUse')}</span> : <Button onClick={() => choose(id)}>{t('setup.use')}</Button>;
}

function Program({ id, e }: { id: LocalId; e: EngineInfo }) {
  const f = flows.value[id], name = NAME[id];
  const [ask, setAsk] = useState<'' | 'signout' | 'remove'>('');
  const row = useRef<HTMLLIElement>(null), used = useRef(false);
  const step = [f.offer === 'looking' ? 'looking' : f.offer ? 'offer' : '', running(f.job) ? f.job!.action : '', e.ready, e.problem, ask, f.trouble?.kind].join();
  // The pressed button goes away with its step. Whoever works with the keyboard should stay in this row.
  useEffect(() => {
    if (!used.current) return;
    if (document.activeElement === document.body || !document.activeElement) row.current?.focus({ preventScroll: true });
    row.current?.querySelector('.ask, .alert')?.scrollIntoView({ block: 'nearest' });
  }, [step]);
  const account = e.account && ACCOUNTS.includes(e.account) ? t(`setup.account.${e.account}` as Key) : '';
  return (
    <li ref={row} tabIndex={-1} onClick={() => (used.current = true)} aria-label={name}>
      <header><h3>{name}</h3>{e.ready && !running(f.job) && <Ready>{t('setup.ready')}</Ready>}</header>
      {e.ready ? <p class="hint num">{[e.version && t('setup.version', { version: e.version }), account].filter(Boolean).join(', ')}</p> : <p class="hint">{t(`setup.${id}`)}</p>}
      {f.trouble && <Trouble detail={f.trouble.detail}>{t(`setup.trouble.${f.trouble.kind}`, { name })}</Trouble>}
      {f.job?.phase === 'cancelled' && <p role="status">{t(f.job.action === 'install' ? 'setup.cancelledInstall' : 'setup.cancelled')}</p>}
      {f.current && <p role="status">{t('setup.current', { name })}</p>}
      <Step id={id} e={e} f={f} ask={ask} setAsk={setAsk} />
    </li>
  );
}

function Step({ id, e, f, ask, setAsk }: { id: LocalId; e: EngineInfo; f: Flow; ask: '' | 'signout' | 'remove'; setAsk(v: '' | 'signout' | 'remove'): void }) {
  const name = NAME[id];
  if (running(f.job) || f.job?.phase === 'done') return f.job!.action === 'signin' && f.job!.phase === 'waiting' ? <Waiting id={id} job={f.job!} f={f} /> : <Progress id={id} job={f.job!} sent={f.sent} />;
  if (f.offer === 'looking') return <div class="row"><p class="working" role="status"><span class="spin" />{t('setup.asking')}</p><Button kind="quiet" onClick={() => dismiss(id)}>{t('setup.cancel')}</Button></div>;
  if (f.offer) return <Question id={id} offer={f.offer} sent={f.sent} update={!!e.version} />;
  if (ask) return (
    <div class="ask" role="group" aria-label={t(`setup.${ask}`)}>
      <p>{t(`setup.${ask}Ask`, { name })}</p>
      <div class="row"><Button kind="danger" onClick={() => { setAsk(''); void begin(id, ask); }}>{t(`setup.${ask}`)}</Button><Button onClick={() => setAsk('')}>{t('setup.keep')}</Button></div>
    </div>
  );
  const remove = e.managed && <Button kind="quiet" onClick={() => setAsk('remove')}>{t('setup.remove')}</Button>;
  if (e.ready) return (
    <div class="row">
      <Use id={id} /><span class="gap" />
      {e.managed && <Button kind="quiet" onClick={() => look(id)}>{t('setup.update')}</Button>}
      <Button kind="quiet" onClick={() => setAsk('signout')}>{t('setup.signout')}</Button>{remove}
    </div>
  );
  if (e.problem === 'signin') return (
    <>
      <p>{t('setup.signedOut', { name })}</p>
      <div class="row">
        {id === 'codex' ? <Button kind="main" disabled={f.sent} onClick={() => begin(id, 'signin', { method: 'chatgpt' })}>{t('setup.signinChatgpt')}</Button>
          : (['subscription', 'console'] as const).map((method) => <Button key={method} disabled={f.sent} onClick={() => begin(id, 'signin', { method })}>{t(`setup.signin.${method}`)}</Button>)}
      </div>
      <p class="hint">{t('setup.noCodes', { maker: MAKER[id] })}</p>
      {remove && <div class="row">{remove}</div>}
    </>
  );
  return (
    <>
      {e.problem !== 'not-installed' && <p>{t(e.problem === 'unsafe' ? 'setup.unsafe' : 'setup.broken', { name })}{e.version && ` (${e.version})`}</p>}
      <div class="row"><Button disabled={f.sent} onClick={() => look(id)}>{t(e.problem === 'not-installed' ? 'setup.install' : 'setup.installNew')}</Button>{e.problem !== 'not-installed' && remove}</div>
    </>
  );
}

/** Before anything is downloaded: what, how much, from where and to where. */
function Question({ id, offer, sent, update }: { id: LocalId; offer: Offer; sent?: boolean; update: boolean }) {
  const facts: [string, string][] = [
    [t('setup.fact.version'), offer.version], [t('setup.fact.download'), mb(offer.downloadBytes)], [t('setup.fact.disk'), mb(offer.unpackedBytes)],
    [t('setup.fact.maker'), MAKER[id]], [t('setup.fact.from'), offer.host], [t('setup.fact.package'), offer.package], [t('setup.fact.folder'), offer.folder],
  ];
  return (
    <div class="ask" role="group" aria-label={t('setup.question', { name: NAME[id] })}>
      <h4>{t(update ? 'setup.questionUpdate' : 'setup.question', { name: NAME[id] })}</h4>
      <dl class="facts">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd class="num">{v}</dd></div>)}</dl>
      <p class="hint">{t('setup.terms', { maker: MAKER[id] })} <a href={TERMS[id]} target="_blank" rel="noopener noreferrer">{t('setup.termsLink', { maker: MAKER[id] })}</a></p>
      <p class="hint">{t('setup.undo')}</p>
      <div class="row decide"><Button kind="main" disabled={sent} onClick={() => begin(id, 'install', { version: offer.version })}>{t('setup.download')}</Button><Button disabled={sent} onClick={() => dismiss(id)}>{t('setup.cancel')}</Button></div>
    </div>
  );
}

function Progress({ id, job, sent }: { id: LocalId; job: Job; sent?: boolean }) {
  const loading = job.phase === 'download' && !!job.total, name = NAME[id];
  const word = job.phase === 'done' ? t('setup.phase.done') : job.action === 'install' ? t(`setup.phase.${job.phase === 'download' || job.phase === 'unpack' ? job.phase : 'check'}`) : t(`setup.phase.${job.action === 'remove' ? 'remove' : 'signout'}`);
  return (
    <div class="ask">
      <p class="working"><span class="spin" /><span role="status">{word}</span>{loading && <span class="num">{t('setup.received', { received: mb(job.received ?? 0), total: mb(job.total!) })}</span>}</p>
      {loading && <progress aria-label={t('setup.progress', { name })} max={job.total} value={job.received ?? 0} />}
      {job.action === 'install' && job.phase !== 'done' && <div class="row"><Button disabled={sent} onClick={() => cancel(id)}>{t('setup.cancel')}</Button></div>}
    </div>
  );
}

function Waiting({ id, job, f }: { id: LocalId; job: Job; f: Flow }) {
  const maker = MAKER[id];
  const url = job.url && URL.canParse(job.url) && new URL(job.url).protocol === 'https:' ? job.url : undefined;
  return (
    <div class="ask">
      <p class="working"><span class="spin" /><strong role="status">{t('setup.waiting')}</strong></p>
      <p>{t(f.command ? 'setup.waitingCommand' : f.terminal ? 'setup.waitingTerminal' : 'setup.waitingText', { maker })}</p>
      {f.command && <Copy label={t('setup.command')} text={f.command} />}
      <div class="row">
        {url && <a class="btn" href={url} target="_blank" rel="noopener noreferrer"><ExternalLink class="icon-svg" />{t('setup.reopen')}</a>}
        <Button disabled={f.sent} onClick={() => cancel(id)}>{t('setup.cancel')}</Button>
      </div>
      {!f.command && !f.terminal && <>
        <p class="hint">{t('setup.terminalText')}</p>
        <div class="row"><Button kind="quiet" disabled={f.sent} onClick={() => inTerminal(id)}><Terminal class="icon-svg" />{t('setup.terminal')}</Button></div>
      </>}
      <p class="hint">{t('setup.noCodes', { maker })}</p>
    </div>
  );
}

function Keys({ anthropic, openai, local }: { anthropic?: EngineInfo; openai?: EngineInfo; local: boolean }) {
  const [file, setFile] = useState<{ path?: string; opened?: boolean; trouble?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!anthropic && !openai) return null;
  const work = async (f: () => Promise<void>) => { setBusy(true); await f(); setBusy(false); };
  const named = file?.trouble && ['server', 'many', 'away', 'install'].includes(file.trouble) ? (file.trouble as 'server') : undefined;
  return (
    <li>
      <h3>{t('setup.keys')}</h3>
      <p class="hint">{t('setup.keysText')}</p>
      {[anthropic, openai].map((e) => e && (e.ready ? <div key={e.id} class="row"><Ready>{t(`chat.engine.${e.id}`)}</Ready><span class="gap" /><Use id={e.id} /></div>
        : e.problem === 'network' && <Trouble key={e.id}>{t('setup.unreachable', { host: e.detail ?? '' })}</Trouble>))}
      {local ? <>
        {file?.trouble && <Trouble detail={named ? undefined : file.trouble}>{t(named && named !== ('install' as string) ? `setup.trouble.${named}` : 'setup.keysBad', { name: '' })}</Trouble>}
        {file?.path && <div role="status"><p>{t(file.opened ? 'setup.keysOpened' : 'setup.keysPath')}</p>{!file.opened && <Copy label={t('setup.keysFile')} text={file.path} />}</div>}
        <div class="row">
          <Button disabled={busy} onClick={() => work(async () => setFile(await openKeys()))}>{t('setup.keysOpen')}</Button>
          <Button kind={file?.path ? undefined : 'quiet'} disabled={busy} onClick={() => work(() => loadEngines(true))}>{t('setup.again')}</Button>
        </div>
      </> : <><p>{t('setup.keysServer')}</p><div class="row"><Button disabled={busy} onClick={() => work(() => loadEngines(true))}>{t('setup.again')}</Button></div></>}
    </li>
  );
}
