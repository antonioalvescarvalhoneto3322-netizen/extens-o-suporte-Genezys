// Service worker: guarda o histórico e o status que a tela do Genesys (genesys.js) manda, mostra o selo ON/OFF
// no ícone, avisa por notificação quando o envio automático falha e prepara o armazenamento na instalação.
// (A saudação e as respostas por palavra-chave são feitas pelo genesys.js, dentro da aba do Genesys.)
import { REPLIES_KEY, normalizeConfig, normalizeRepliesStore } from './lib.js';

const HANDLED_TTL_MS = 3 * 24 * 3600_000;
const MAX_LOG = 30;
const STATS_KEY = 'replyStats'; // { [id da resposta]: { suggested, sent, lastSuggestedAt, lastSentAt } }

let logChain = Promise.resolve();
let statsChain = Promise.resolve();

// ---------------------------------------------------------------- armazenamento

async function getConfig() {
  const { config } = await chrome.storage.local.get('config');
  return normalizeConfig(config);
}

async function pruneHandled() {
  const all = await chrome.storage.local.get(null);
  // h: conversa já cumprimentada · k: resposta por palavra-chave já enviada naquela conversa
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

// ---------------------------------------------------------------- contadores das respostas por palavra-chave

/** Lê, muda e grava os contadores, um de cada vez (a tela e o painel podem mexer ao mesmo tempo). */
function editStats(change) {
  statsChain = statsChain
    .then(async () => {
      const { [STATS_KEY]: current } = await chrome.storage.local.get(STATS_KEY);
      const stats = current && typeof current === 'object' ? { ...current } : {};
      await change(stats);
      await chrome.storage.local.set({ [STATS_KEY]: stats });
    })
    .catch((e) => console.error('[saudação] contadores', e));
  return statsChain;
}

/** "sugerida" (escrita na caixa) ou "enviada" (apareceu na conversa como mensagem sua). */
function countStat(replyId, event) {
  if (typeof replyId !== 'string' || !replyId || !['suggested', 'sent'].includes(event)) return;
  editStats((stats) => {
    const s = { suggested: 0, sent: 0, ...(stats[replyId] || {}) };
    s[event] = (Number(s[event]) || 0) + 1;
    s[event === 'sent' ? 'lastSentAt' : 'lastSuggestedAt'] = Date.now();
    stats[replyId] = s;
  });
}

/**
 * Mensagens juntadas no painel: os contadores são somados na que ficou, e o "já enviada nesta conversa" (k:) das
 * que saíram passa para ela (para não sugerir de novo, numa conversa em andamento, o que já foi enviado).
 */
async function mergeUsage(into, from) {
  if (typeof into !== 'string' || !Array.isArray(from) || !from.length) return;
  await editStats((stats) => {
    const s = { suggested: 0, sent: 0, ...(stats[into] || {}) };
    for (const id of from) {
      const o = stats[id];
      if (o) {
        s.suggested += Number(o.suggested) || 0;
        s.sent += Number(o.sent) || 0;
        for (const k of ['lastSuggestedAt', 'lastSentAt']) if (o[k] && o[k] > (s[k] || 0)) s[k] = o[k];
      }
      delete stats[id];
    }
    if (s.suggested || s.sent) stats[into] = s;
  });
  const all = await chrome.storage.local.get(null);
  const moved = {};
  const old = [];
  for (const [key, at] of Object.entries(all)) {
    const m = /^k:(.+):([^:]+)$/.exec(key);
    if (!m || !from.includes(m[2])) continue;
    const target = `k:${m[1]}:${into}`;
    moved[target] = Math.max(Number(moved[target] ?? all[target]) || 0, Number(at) || 0);
    old.push(key);
  }
  if (old.length) {
    await chrome.storage.local.set(moved);
    await chrome.storage.local.remove(old);
  }
}

function removeStats(ids) {
  if (!Array.isArray(ids) || !ids.length) return;
  editStats((stats) => {
    for (const id of ids) delete stats[id];
  });
}

// ---------------------------------------------------------------- status / avisos

async function updateBadge() {
  const cfg = await getConfig();
  const [text, color] = cfg.enabled ? ['ON', '#15803d'] : ['OFF', '#6b7280'];
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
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


// ---------------------------------------------------------------- mensagens da tela

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type === 'screen:status') saveScreenStatus(sender, msg.status).catch(() => {});
  if (msg?.type === 'screen:log') saveScreenLog(msg.entry || {}).catch(() => {});
  if (msg?.type === 'kw:stat') countStat(msg.replyId, msg.event);
  if (msg?.type === 'kw:stats-edit' && msg.op === 'merge') mergeUsage(msg.into, msg.from).catch(() => {});
  if (msg?.type === 'kw:stats-edit' && msg.op === 'remove') removeStats(msg.ids);
  return false;
});

// ---------------------------------------------------------------- ciclo de vida

/**
 * Prepara o armazenamento na instalação/atualização sem perder nada do que já existe:
 *  - config: cria a padrão; quem usava o modo "Pela API" (removido) passa para "Escrever para eu enviar";
 *    os campos da API (região, Client ID) e o login guardado são apagados.
 *  - respostas por palavra-chave: só cria os exemplos se nunca existiu nada.
 */
async function migrateStorage() {
  const { config, [REPLIES_KEY]: replies } = await chrome.storage.local.get(['config', REPLIES_KEY]);
  const next = normalizeConfig(config);
  if (!config || JSON.stringify(next) !== JSON.stringify(config)) await chrome.storage.local.set({ config: next });
  await chrome.storage.local.remove(['signedOut']);
  await chrome.storage.session.remove(['auth', 'status', 'lastSilentFail', 'notifiedNeedsAuth']);
  if (replies == null) await chrome.storage.local.set({ [REPLIES_KEY]: normalizeRepliesStore(undefined) });
}

chrome.runtime.onInstalled.addListener(async () => {
  await migrateStorage().catch((e) => console.error('[saudação] migração', e));
  await updateBadge().catch(() => {});
  await injectIntoOpenTabs().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.config) updateBadge().catch(() => {});
});

chrome.notifications.onClicked.addListener((id) => {
  chrome.notifications.clear(id);
  chrome.runtime.openOptionsPage();
});

// A migração também roda a cada início (é segura repetir): o Chrome nem sempre avisa a atualização de uma extensão
// carregada sem compactação.
migrateStorage().catch((e) => console.error('[saudação] migração', e));
pruneHandled().catch(() => {});
updateBadge().catch(() => {});
