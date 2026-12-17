// Service worker: conecta nas notificações do Genesys Cloud e envia a saudação
// assim que uma interação de mensagem/chat é conectada a você.
import { DEFAULT_CONFIG, REPLIES_KEY, analyzeConversation, firstName, isFresh, normalizeRepliesStore, renderTemplate } from './lib.js';

const WATCHDOG_ALARM = 'watchdog';
const KEEPALIVE_MS = 20_000; // mantém o service worker vivo enquanto o WebSocket estiver aberto
const OPEN_TIMEOUT_MS = 15_000;
const SILENT_RETRY_MS = 10 * 60_000; // intervalo mínimo entre tentativas de login automático que falharam
const REFRESH_BEFORE_MS = 15 * 60_000; // renova o token quando faltar menos que isso
const HANDLED_TTL_MS = 3 * 24 * 3600_000;
const MAX_LOG = 30;

let socket = null;
let keepAliveTimer = null;
let reconnectTimer = null;
let backoffMs = 2_000;
let runChain = Promise.resolve();
let silentAuthChain = Promise.resolve();
let logChain = Promise.resolve();
let interactiveLogin = false;
let clockSkewMs = 0; // relógio do servidor - relógio do PC
const inFlight = new Set();
const alertingSeen = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- armazenamento

async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  return { ...DEFAULT_CONFIG, ...(config || {}) };
}

async function getAuth() {
  const { auth } = await chrome.storage.session.get('auth');
  return auth || null;
}

const sameAccount = (auth, cfg) => auth.region === cfg.region && auth.clientId === cfg.clientId.trim();

const handledKey = (id) => `h:${id}`;

async function isHandled(id) {
  const key = handledKey(id);
  return Boolean((await chrome.storage.local.get(key))[key]);
}

async function markHandled(id) {
  await chrome.storage.local.set({ [handledKey(id)]: Date.now() });
}

async function pruneHandled() {
  const all = await chrome.storage.local.get(null);
  // h: conversa já cumprimentada · k: resposta por palavra-chave já sugerida naquela conversa
  const old = Object.keys(all).filter((k) => /^[hsk]:/.test(k) && Date.now() - all[k] > HANDLED_TTL_MS);
  if (old.length) await chrome.storage.local.remove(old);
}

function addLog(entry) {
  logChain = logChain
    .then(async () => {
      const { log = [] } = await chrome.storage.local.get('log');
      log.unshift({ at: Date.now(), ...entry });
      await chrome.storage.local.set({ log: log.slice(0, MAX_LOG) });
    })
    .catch((e) => console.error('[saudação] log', e));
  return logChain;
}

// ---------------------------------------------------------------- status / avisos

const BADGES = {
  listening: ['ON', '#15803d'],
  screen: ['ON', '#15803d'],
  paused: ['OFF', '#6b7280'],
  connecting: ['…', '#b45309'],
  error: ['!', '#dc2626'],
  needs_auth: ['!', '#dc2626'],
  not_configured: ['!', '#dc2626'],
};

async function setStatus(state, detail = '') {
  await chrome.storage.session.set({ status: { state, detail, at: Date.now() } });
  const [text, color] = BADGES[state] || ['', '#000000'];
  await chrome.action.setBadgeText({ text });
  if (text) await chrome.action.setBadgeBackgroundColor({ color });
}

async function notify(id, title, message) {
  try {
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon128.png'),
      title,
      message,
      priority: 1,
    });
  } catch (e) {
    console.warn('[saudação] notificação', e);
  }
}

async function needsAuth(detail = 'Clique em "Conectar" para entrar no Genesys.') {
  await setStatus('needs_auth', detail);
  const { notifiedNeedsAuth } = await chrome.storage.session.get('notifiedNeedsAuth');
  if (!notifiedNeedsAuth) {
    await chrome.storage.session.set({ notifiedNeedsAuth: true });
    await notify('needs-auth', 'Saudação automática parada', 'Conecte-se ao Genesys para voltar a enviar as saudações. Clique aqui.');
  }
}

// ---------------------------------------------------------------- API do Genesys

class ApiError extends Error {
  constructor(message, status = 0, retryAfter = 0) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

const STATUS_TEXT = {
  400: 'requisição recusada',
  401: 'sessão expirada',
  403: 'sem permissão',
  404: 'não encontrado',
  429: 'muitas requisições',
};

async function api(auth, method, path, body) {
  let res;
  try {
    res = await fetch(`https://api.${auth.region}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${auth.token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('sem conexão com o Genesys');
  }
  const serverDate = Date.parse(res.headers.get('date') || '');
  if (!Number.isNaN(serverDate)) clockSkewMs = serverDate - Date.now();

  const raw = await res.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const detail = data?.message || '';
    const label = STATUS_TEXT[res.status] || 'erro';
    throw new ApiError(
      `HTTP ${res.status} – ${label}${detail ? `: ${detail}` : ''}`,
      res.status,
      Number(res.headers.get('retry-after')) || 0,
    );
  }
  return data;
}

// ---------------------------------------------------------------- login (OAuth implicit grant)

function authenticate(interactive, { force = false } = {}) {
  if (interactive) return doAuthenticate(true, force);
  silentAuthChain = silentAuthChain.catch(() => {}).then(() => doAuthenticate(false, force));
  return silentAuthChain;
}

async function doAuthenticate(interactive, force) {
  const cfg = await getConfig();
  const clientId = cfg.clientId.trim();
  if (!cfg.region || !clientId) throw new Error('Escolha a região e informe o Client ID.');

  if (!interactive) {
    const current = await getAuth();
    if (!force && current && sameAccount(current, cfg) && current.expiresAt - Date.now() > REFRESH_BEFORE_MS) {
      return current;
    }
    const { signedOut } = await chrome.storage.local.get('signedOut');
    if (signedOut) throw new Error('Desconectado pelo usuário.');
    const { lastSilentFail = 0 } = await chrome.storage.session.get('lastSilentFail');
    if (Date.now() - lastSilentFail < SILENT_RETRY_MS) throw new Error('Login automático indisponível agora.');
  }

  const state = crypto.randomUUID();
  const url =
    `https://login.${cfg.region}/oauth/authorize?` +
    new URLSearchParams({
      response_type: 'token',
      client_id: clientId,
      redirect_uri: chrome.identity.getRedirectURL(),
      state,
    });
  const details = { url, interactive };
  if (!interactive) Object.assign(details, { abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: 10_000 });

  let responseUrl;
  try {
    responseUrl = await chrome.identity.launchWebAuthFlow(details);
  } catch (e) {
    if (!interactive) {
      await chrome.storage.session.set({ lastSilentFail: Date.now() });
      throw e;
    }
    throw new Error(
      `O login não foi concluído (${e.message}). Confira a região, o Client ID e se a URL de redirecionamento está cadastrada no cliente OAuth.`,
    );
  }

  const parsed = new URL(responseUrl);
  const params = new URLSearchParams(parsed.hash.replace(/^#/, ''));
  const error = params.get('error') || parsed.searchParams.get('error');
  if (error) {
    const description = params.get('error_description') || parsed.searchParams.get('error_description') || '';
    throw new Error(`O Genesys recusou o login: ${error}${description ? ` – ${description}` : ''}`);
  }
  if (params.get('state') !== state) throw new Error('Resposta de login inválida (state).');
  const token = params.get('access_token');
  if (!token) throw new Error('O Genesys não devolveu um token de acesso.');

  const expiresIn = Number(params.get('expires_in')) || 3600;
  const partial = { token, region: cfg.region, clientId, expiresAt: Date.now() + expiresIn * 1000 };
  const me = await api(partial, 'GET', '/api/v2/users/me');
  const auth = { ...partial, userId: me.id, userName: me.name || '' };
  await chrome.storage.session.set({ auth });
  await chrome.storage.session.remove(['lastSilentFail', 'notifiedNeedsAuth']);
  return auth;
}

// ---------------------------------------------------------------- conexão de notificações

function ensureRunning(opts) {
  runChain = runChain
    .then(() => doEnsureRunning(opts))
    .catch((e) => console.error('[saudação]', e));
  return runChain;
}

async function doEnsureRunning({ restart = false } = {}) {
  if (restart) closeSocket();
  const cfg = await getConfig();
  if (!cfg.enabled) {
    closeSocket();
    return setStatus('paused');
  }
  if (cfg.mode !== 'api') {
    closeSocket(); // modos pela tela: quem trabalha é o genesys.js dentro da aba do Genesys
    return setStatus('screen');
  }
  if (!cfg.region || !cfg.clientId.trim()) {
    closeSocket();
    return setStatus('not_configured');
  }
  if (interactiveLogin) return; // o popup está fazendo o login; ele chama ensureRunning ao terminar

  let auth = await getAuth();
  if (auth && !sameAccount(auth, cfg)) {
    closeSocket();
    await chrome.storage.session.remove('auth');
    auth = null;
  }
  if (!auth || auth.expiresAt - Date.now() < REFRESH_BEFORE_MS) {
    try {
      auth = await authenticate(false);
    } catch {
      if (!auth || auth.expiresAt - Date.now() < 60_000) {
        closeSocket();
        await chrome.storage.session.remove('auth');
        const { signedOut } = await chrome.storage.local.get('signedOut');
        return signedOut ? setStatus('needs_auth', 'Desconectado.') : needsAuth();
      }
      // o token atual ainda vale alguns minutos: segue com ele e tenta renovar depois
    }
  }

  if (socket) return; // já conectado (ou conectando)

  try {
    await openSocket(auth);
  } catch (e) {
    closeSocket();
    if (e.status === 401) await chrome.storage.session.remove('auth');
    await setStatus('error', `${e.message}. Tentando de novo…`);
    scheduleReconnect();
  }
}

async function openSocket(auth) {
  await setStatus('connecting', 'Conectando ao Genesys…');
  const channel = await api(auth, 'POST', '/api/v2/notifications/channels');
  await api(auth, 'PUT', `/api/v2/notifications/channels/${encodeURIComponent(channel.id)}/subscriptions`, [
    { id: `v2.users.${auth.userId}.conversations` },
  ]);

  await new Promise((resolve, reject) => {
    const ws = new WebSocket(channel.connectUri);
    socket = ws;
    let opened = false;
    const timer = setTimeout(() => {
      if (opened) return;
      ws.onclose = null;
      try {
        ws.close();
      } catch {}
      if (socket === ws) socket = null;
      reject(new Error('tempo esgotado ao abrir a conexão de notificações'));
    }, OPEN_TIMEOUT_MS);

    ws.onopen = () => {
      opened = true;
      clearTimeout(timer);
      backoffMs = 2_000;
      startKeepAlive(ws);
      resolve();
    };
    ws.onmessage = (ev) => {
      onSocketMessage(ev.data).catch((e) => console.error('[saudação] evento', e));
    };
    ws.onclose = () => {
      clearTimeout(timer);
      if (socket === ws) {
        socket = null;
        stopKeepAlive();
      }
      if (!opened) {
        reject(new Error('não foi possível abrir a conexão de notificações'));
      } else {
        setStatus('connecting', 'Conexão caiu, reconectando…');
        scheduleReconnect();
      }
    };
  });

  await setStatus('listening', auth.userName);
}

function closeSocket() {
  stopKeepAlive();
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  const ws = socket;
  socket = null;
  if (ws) {
    ws.onclose = null;
    ws.onmessage = null;
    try {
      ws.close();
    } catch {}
  }
}

function startKeepAlive(ws) {
  stopKeepAlive();
  keepAliveTimer = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ message: 'ping' }));
  }, KEEPALIVE_MS);
}

function stopKeepAlive() {
  clearInterval(keepAliveTimer);
  keepAliveTimer = null;
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  const delay = backoffMs;
  backoffMs = Math.min(backoffMs * 2, 5 * 60_000);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureRunning();
  }, delay);
}

async function onSocketMessage(raw) {
  let msg;
  try {
    msg = JSON.parse(raw);
  } catch {
    return;
  }
  const topic = String(msg.topicName || '');
  if (topic === 'v2.system.socket_closing') {
    // O Genesys avisa antes de fechar o canal (ele expira em 24h): abre outro.
    ensureRunning({ restart: true });
    return;
  }
  if (/^v2\.users\.[^.]+\.conversations$/.test(topic) && msg.eventBody) {
    await handleConversation(msg.eventBody);
  }
}

// ---------------------------------------------------------------- saudação

async function handleConversation(conv, alreadyFetched = false) {
  const [cfg, auth] = await Promise.all([getConfig(), getAuth()]);
  if (!cfg.enabled || !auth) return;

  const result = analyzeConversation(conv, auth.userId);
  if (result.action === 'pending') {
    alertingSeen.add(conv.id);
    return;
  }
  if (result.action === 'fetch' && !alreadyFetched) {
    if (inFlight.has(conv.id) || (await isHandled(conv.id))) return;
    try {
      const full = await api(auth, 'GET', `/api/v2/conversations/${encodeURIComponent(conv.id)}`);
      return handleConversation(full, true);
    } catch (e) {
      console.warn('[saudação] não consegui ler a conversa', conv.id, e);
      return;
    }
  }
  if (result.action !== 'greet') return;

  const id = result.conversationId;
  if (inFlight.has(id)) return;
  inFlight.add(id);
  try {
    if (await isHandled(id)) return;
    const { enabledAt = 0 } = await chrome.storage.local.get('enabledAt');
    const fresh =
      alertingSeen.has(id) ||
      isFresh(result.connectedTime, { now: Date.now() + clockSkewMs, notBefore: enabledAt + clockSkewMs });
    await markHandled(id); // marca antes de enviar: nunca manda duas vezes na mesma conversa
    if (result.outbound || !fresh) return; // conversa iniciada por você, ou que já estava em andamento

    const delaySec = Math.min(Math.max(Number(cfg.delaySec) || 0, 0), 30);
    if (delaySec > 0) await sleep(delaySec * 1000);

    const current = await getConfig();
    if (!current.enabled) return;
    const latestAuth = (await getAuth()) || auth;
    const text = renderTemplate(current.template, {
      customerName: result.customerName,
      agentName: firstName(latestAuth.userName) || latestAuth.userName,
      date: new Date(),
    });
    if (!text) return;

    await sendGreeting(result, text);
    await addLog({ ok: true, customer: result.customerName, text });
  } catch (e) {
    await addLog({ ok: false, customer: result.customerName, error: e.message });
    await notify(`erro-${id}`, 'Saudação não enviada', `${result.customerName || 'Cliente'}: ${e.message}`);
  } finally {
    inFlight.delete(id);
    alertingSeen.delete(id);
  }
}

async function sendGreeting(target, text) {
  const conv = encodeURIComponent(target.conversationId);
  const comm = encodeURIComponent(target.communicationId);
  const [path, body] =
    target.kind === 'chat'
      ? [`/api/v2/conversations/chats/${conv}/communications/${comm}/messages`, { body: text, bodyType: 'standard' }]
      : [`/api/v2/conversations/messages/${conv}/communications/${comm}/messages`, { textBody: text }];

  let auth = await getAuth();
  if (!auth) throw new Error('desconectado do Genesys');
  for (let attempt = 1; ; attempt++) {
    try {
      return await api(auth, 'POST', path, body);
    } catch (e) {
      if (e.status === 401 && attempt === 1) {
        auth = await authenticate(false, { force: true }).catch(() => null);
        if (auth) continue;
        await chrome.storage.session.remove('auth');
        await ensureRunning({ restart: true });
        throw new Error('sessão do Genesys expirada – clique em Conectar no ícone da extensão');
      }
      if ([429, 502, 503].includes(e.status) && attempt <= 2) {
        await sleep(Math.max(e.retryAfter, 2) * 1000);
        continue;
      }
      throw e;
    }
  }
}

// ---------------------------------------------------------------- modos pela tela (avisos do genesys.js)

const screenFrames = new Map(); // "aba:frame" -> último status daquele frame

/** Mensagens lidas na conversa aberta (respostas por palavra-chave): do frame que leu mais mensagens do cliente. */
function pickMessages(recent) {
  const withMsgs = recent.filter((s) => typeof s.inbound === 'number').sort((a, b) => b.inbound - a.inbound);
  if (!withMsgs.length) return { inbound: null };
  const { inbound, outbound = 0, bot = 0, kwNote = '' } = withMsgs[0];
  return { inbound, outbound, bot, kwNote };
}

async function saveScreenStatus(sender, status) {
  screenFrames.set(`${sender.tab?.id}:${sender.frameId}`, { ...status, at: Date.now() });
  const recent = [...screenFrames.values()].filter((s) => Date.now() - s.at < 15_000);
  const pick = (value) => recent.some((s) => s.composer === value);
  await chrome.storage.session.set({
    screen: {
      at: Date.now(),
      list: recent.some((s) => s.list),
      cards: Math.max(0, ...recent.map((s) => s.cards || 0)),
      composer: pick('ok') ? 'ok' : pick('ambiguous') ? 'ambiguous' : 'none',
      send: recent.some((s) => s.send),
      note: recent.map((s) => s.note).find(Boolean) || '',
      ...pickMessages(recent),
    },
  });
}

async function saveScreenLog(entry) {
  await addLog({
    ok: Boolean(entry.ok),
    action: entry.action,
    customer: entry.customer || '',
    text: entry.text,
    error: entry.error,
    ...(entry.keyword ? { keyword: entry.keyword } : {}),
  });
  if (!entry.ok && entry.mode === 'auto') {
    await notify(`tela-${Date.now()}`, 'Saudação não enviada', `${entry.customer || 'Cliente'}: ${entry.error}`);
  }
}

const GENESYS_MATCHES = chrome.runtime.getManifest().content_scripts?.[0]?.matches || [];

/** Ao instalar/atualizar, coloca o script nas abas do Genesys que já estavam abertas (sem precisar recarregar). */
async function injectIntoOpenTabs() {
  const tabs = await chrome.tabs.query({ url: GENESYS_MATCHES });
  for (const tab of tabs) {
    chrome.scripting
      .executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['lib-core.js', 'genesys.js'] })
      .catch(() => {});
  }
}

// ---------------------------------------------------------------- mensagens do popup e da tela

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'screen:status') {
    saveScreenStatus(sender, msg.status).catch(() => {});
    return false;
  }
  if (msg?.type === 'screen:log') {
    saveScreenLog(msg.entry || {}).catch(() => {});
    return false;
  }

  if (msg?.type === 'connect') {
    (async () => {
      interactiveLogin = true;
      try {
        await setStatus('connecting', 'Aguardando o login no Genesys…');
        const { config } = await chrome.storage.local.get('config');
        await chrome.storage.local.set({
          config: { ...DEFAULT_CONFIG, ...(config || {}), region: msg.region, clientId: String(msg.clientId || '').trim() },
        });
        const auth = await authenticate(true);
        await chrome.storage.local.set({ enabledAt: Date.now(), signedOut: false });
        sendResponse({ ok: true, userName: auth.userName });
      } catch (e) {
        await setStatus('error', e.message);
        sendResponse({ ok: false, error: e.message });
      } finally {
        interactiveLogin = false;
        const auth = await getAuth();
        if (auth) ensureRunning({ restart: true });
      }
    })();
    return true;
  }

  if (msg?.type === 'disconnect') {
    (async () => {
      await chrome.storage.local.set({ signedOut: true });
      await chrome.storage.session.remove('auth');
      await ensureRunning({ restart: true });
      sendResponse({ ok: true });
    })();
    return true;
  }
  return false;
});

// ---------------------------------------------------------------- ciclo de vida

chrome.runtime.onInstalled.addListener(async () => {
  const { config } = await chrome.storage.local.get('config');
  if (!config) await chrome.storage.local.set({ config: { ...DEFAULT_CONFIG } });
  // Respostas por palavra-chave: só cria os exemplos se nunca existiu nada (não mexe no que você cadastrou).
  const { [REPLIES_KEY]: replies } = await chrome.storage.local.get(REPLIES_KEY);
  if (replies == null) await chrome.storage.local.set({ [REPLIES_KEY]: normalizeRepliesStore(undefined) });
  await injectIntoOpenTabs().catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === WATCHDOG_ALARM) ensureRunning();
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.config) ensureRunning();
});

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.runtime.openOptionsPage();
});

chrome.alarms.get(WATCHDOG_ALARM).then((alarm) => {
  if (!alarm) chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
});
pruneHandled().catch(() => {});
ensureRunning();
