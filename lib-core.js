// Lógica pura (sem APIs do Chrome), escrita como script comum para rodar também dentro da página do Genesys.
// O service worker, o popup e os testes usam a versão em módulo (lib.js), que reexporta isto.
(() => {
  const REGIONS = [
    { domain: 'sae1.pure.cloud', label: 'América do Sul (São Paulo)' },
    { domain: 'mypurecloud.com', label: 'EUA Leste (Virgínia)' },
    { domain: 'usw2.pure.cloud', label: 'EUA Oeste (Oregon)' },
    { domain: 'cac1.pure.cloud', label: 'Canadá' },
    { domain: 'mypurecloud.ie', label: 'Europa (Irlanda)' },
    { domain: 'mypurecloud.de', label: 'Europa (Frankfurt)' },
    { domain: 'euw2.pure.cloud', label: 'Europa (Londres)' },
    { domain: 'euc2.pure.cloud', label: 'Europa (Zurique)' },
    { domain: 'mec1.pure.cloud', label: 'Oriente Médio (Emirados)' },
    { domain: 'aps1.pure.cloud', label: 'Ásia (Mumbai)' },
    { domain: 'apne2.pure.cloud', label: 'Ásia (Seul)' },
    { domain: 'apne3.pure.cloud', label: 'Ásia (Osaka)' },
    { domain: 'mypurecloud.jp', label: 'Ásia (Tóquio)' },
    { domain: 'mypurecloud.com.au', label: 'Austrália (Sydney)' },
  ];

  const DEFAULT_TEMPLATE =
    '{saudacao}, {cliente}! Meu nome é {agente} e vou cuidar do seu atendimento. Como posso te ajudar?';

  /**
   * mode: 'write' = escreve na caixa e você envia · 'auto' = envia sozinho pela tela · 'api' = envia pela API (Client ID)
   * agentName: seu nome para {agente} nos modos pela tela (no modo API vem do Genesys)
   */
  const DEFAULT_CONFIG = {
    enabled: true,
    mode: 'write',
    region: '',
    clientId: '',
    template: DEFAULT_TEMPLATE,
    delaySec: 1,
    agentName: '',
  };

  /** Só cumprimenta conversas conectadas há no máximo este tempo (evita mandar "bom dia" no meio de um atendimento). */
  const FRESH_WINDOW_MS = 5 * 60 * 1000;

  const KNOWN_VARIABLES = ['saudacao', 'saudação', 'cliente', 'agente'];

  const lc = (v) => String(v ?? '').toLowerCase();

  function greetingFor(date = new Date()) {
    const h = date.getHours();
    if (h >= 5 && h < 12) return 'Bom dia';
    if (h >= 12 && h < 18) return 'Boa tarde';
    return 'Boa noite';
  }

  const TITLES = new Set(['sr', 'sra', 'srta', 'dr', 'dra', 'prof', 'profa']);
  const PLACEHOLDER_NAMES = new Set([
    'customer', 'cliente', 'guest', 'visitante', 'visitor', 'unknown', 'desconhecido',
    'anonymous', 'anonimo', 'anônimo', 'user', 'usuario', 'usuário', 'web', 'whatsapp',
    'messenger', 'null', 'undefined', 'teste', 'test',
  ]);

  /** "MARIA da silva" -> "Maria"; "+55 11 9999-9999", "Guest" ou "" -> "" */
  function firstName(raw) {
    if (raw == null) return '';
    const words = String(raw)
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}'’\- ]+/gu, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/^['’-]+|['’-]+$/g, ''))
      .filter(Boolean);
    const first = words.find((w) => !TITLES.has(w.toLowerCase())) || '';
    if (first.length < 2 || PLACEHOLDER_NAMES.has(first.toLowerCase())) return '';
    const lower = first.toLocaleLowerCase('pt-BR');
    const upper = first.toLocaleUpperCase('pt-BR');
    if (first === lower || first === upper) {
      return lower.charAt(0).toLocaleUpperCase('pt-BR') + lower.slice(1);
    }
    return first;
  }

  /**
   * Monta a mensagem final.
   * {saudacao} -> Bom dia / Boa tarde / Boa noite (minúsculo se estiver no meio da frase)
   * {cliente}  -> primeiro nome do cliente (se não houver nome, some junto com a vírgula/espaço antes)
   * {agente}   -> seu nome
   */
  function renderTemplate(template, { customerName = '', agentName = '', date = new Date() } = {}) {
    let text = String(template ?? '');
    const greeting = greetingFor(date);

    text = text.replace(/\{\s*sauda[cç][aã]o\s*\}/gi, (_m, offset, whole) => {
      const before = whole.slice(0, offset).replace(/[ \t]+$/, '');
      const startsSentence = before === '' || /[.!?…\n]$/.test(before);
      return startsSentence ? greeting : greeting.toLowerCase();
    });

    if (customerName) {
      text = text.replace(/\{\s*cliente\s*\}/gi, customerName);
    } else {
      const startedWithName = /^\s*\{\s*cliente\s*\}/i.test(text);
      text = text.replace(/[ \t]*,?[ \t]*\{\s*cliente\s*\}/gi, '');
      if (startedWithName) {
        text = text.replace(/^[\s,;:!.]+/, '').replace(/^\p{Ll}/u, (c) => c.toLocaleUpperCase('pt-BR'));
      }
    }

    text = text.replace(/\{\s*agente\s*\}/gi, agentName || '');
    return text.replace(/[ \t]{2,}/g, ' ').trim();
  }

  const usesAgentName = (template) => /\{\s*agente\s*\}/i.test(String(template ?? ''));

  /** Variáveis entre chaves que a extensão não conhece (ex.: {nome}) — para avisar no popup. */
  function unknownVariables(template) {
    const found = String(template ?? '').match(/\{[^{}\n]*\}/g) || [];
    return [...new Set(found)].filter((v) => !KNOWN_VARIABLES.includes(lc(v.slice(1, -1).trim())));
  }

  const MEDIA_KEYS = ['calls', 'callbacks', 'chats', 'cobrowsesessions', 'emails', 'messages', 'screenshares', 'socialExpressions', 'videos'];
  const PENDING_STATES = new Set(['alerting', 'offering', 'contacting', 'dialing']);

  function findCustomerName(conv) {
    for (const p of conv?.participants || []) {
      if (lc(p.purpose) !== 'customer') continue;
      for (const candidate of [p.name, p.aniName]) {
        const name = firstName(candidate);
        if (name) return name;
      }
    }
    return '';
  }

  /**
   * Analisa uma conversa (evento do tópico v2.users.{id}.conversations ou GET /api/v2/conversations/{id}).
   * Retorna:
   *   { action: 'ignore' }   nada a fazer (não é comigo, é voz/e-mail, já desconectou...)
   *   { action: 'pending' }  está tocando para mim (ainda não aceitei)
   *   { action: 'fetch' }    o evento veio sem detalhes de mídia; buscar a conversa completa
   *   { action: 'greet', conversationId, communicationId, kind: 'message'|'chat', connectedTime, outbound, customerName }
   */
  function analyzeConversation(conv, myUserId) {
    if (!conv || !conv.id || !Array.isArray(conv.participants) || !myUserId) return { action: 'ignore' };

    const mine = conv.participants.filter(
      (p) =>
        lc(p.purpose) === 'agent' &&
        (p.userId ?? p.user?.id) === myUserId &&
        !p.monitoredParticipantId &&
        !p.coachedParticipantId,
    );
    if (mine.length === 0) return { action: 'ignore' };

    let sawMedia = false;
    let pending = false;
    // O participante mais recente vem por último (ex.: conversa que voltou para mim numa transferência).
    for (const p of [...mine].reverse()) {
      if (MEDIA_KEYS.some((k) => Array.isArray(p[k]))) sawMedia = true;
      for (const [kind, key] of [['message', 'messages'], ['chat', 'chats']]) {
        const list = Array.isArray(p[key]) ? p[key] : [];
        const comm = [...list].reverse().find((c) => lc(c?.state) === 'connected' && c.id);
        if (comm) {
          return {
            action: 'greet',
            conversationId: conv.id,
            communicationId: comm.id,
            kind,
            connectedTime: comm.connectedTime || p.connectedTime || null,
            outbound: lc(comm.direction) === 'outbound',
            customerName: findCustomerName(conv),
          };
        }
        if (list.some((c) => PENDING_STATES.has(lc(c?.state)))) pending = true;
      }
    }
    if (pending) return { action: 'pending' };
    return { action: sawMedia ? 'ignore' : 'fetch' };
  }

  /**
   * A conversa acabou de ser conectada? `now` e `notBefore` já devem estar no relógio do servidor.
   * notBefore = momento em que a extensão foi ligada (não cumprimenta atendimentos que já estavam em andamento).
   */
  function isFresh(connectedTime, { now = Date.now(), notBefore = 0, windowMs = FRESH_WINDOW_MS } = {}) {
    const t = Date.parse(connectedTime ?? '');
    if (Number.isNaN(t)) return false;
    if (t < notBefore - 5000) return false;
    return now - t <= windowMs;
  }

  // ------------------------------------------------------------ respostas por palavra-chave
  // Ficam em chrome.storage.local, na chave REPLIES_KEY (separada de "config", que continua igual):
  //   { enabled: true, items: [{ id, keywords: ['esqueci a senha', ...], text, enabled, createdAt, updatedAt }] }
  // A ordem de "items" é a ordem da lista na extensão (usada para desempatar).

  const REPLIES_KEY = 'replies';
  const MAX_KEYWORDS = 30;
  const MAX_KEYWORD_LEN = 80;
  const MAX_REPLY_LEN = 1000;

  /** Exemplos colocados só na primeira instalação (o usuário pode editar ou apagar). */
  const DEFAULT_REPLIES = [
    { keywords: ['esqueci a senha'], text: 'Entendi! Qual é o modelo do seu certificado digital?' },
    { keywords: ['certificado vencido'], text: 'Vou te ajudar com isso! Seu certificado é A1 ou A3?' },
    { keywords: ['instalar certificado'], text: 'Claro! Em qual sistema operacional deseja instalar o certificado?' },
  ];

  /**
   * Texto para comparar: sem acentos, minúsculo, só letras e números separados por um espaço.
   * "Esqueci a SENHA!!" -> "esqueci a senha"; "não consigo" -> "nao consigo"
   */
  function normalizeText(s) {
    return String(s ?? '')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  }

  /**
   * Palavra-chave como fica salva: normalizada, mas com "*" no fim mantido (curinga de final de palavra).
   * "Certificad*" -> "certificad*"; "  *** " -> ""
   */
  function normalizeKeyword(kw) {
    const raw = String(kw ?? '').trim();
    const wildcard = /\*\s*$/.test(raw);
    const base = normalizeText(raw.replace(/\*/g, ' ')).slice(0, MAX_KEYWORD_LEN).trim();
    return base ? base + (wildcard ? '*' : '') : '';
  }

  /** "esqueci a senha, perdi a senha\nsenha bloqueada" -> lista de palavras-chave como o usuário escreveu (sem repetidas). */
  function parseKeywords(input) {
    const parts = Array.isArray(input) ? input : String(input ?? '').split(/[,;\n]+/);
    const out = [];
    const seen = new Set();
    for (const part of parts) {
      const kw = String(part ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_KEYWORD_LEN);
      const norm = normalizeKeyword(kw);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.push(kw);
      if (out.length >= MAX_KEYWORDS) break;
    }
    return out;
  }

  const newId = () =>
    typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `r${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;

  function makeReply({ keywords, text, enabled = true } = {}, now = Date.now()) {
    return {
      id: newId(),
      keywords: parseKeywords(keywords),
      text: String(text ?? '').trim().slice(0, MAX_REPLY_LEN),
      enabled: enabled !== false,
      createdAt: now,
      updatedAt: now,
    };
  }

  const defaultRepliesStore = () => ({ enabled: true, items: DEFAULT_REPLIES.map((r) => makeReply(r, 0)) });

  /** Lê o que veio do armazenamento sem confiar no formato (versões futuras, edição manual...). */
  function normalizeRepliesStore(stored) {
    if (stored == null) return defaultRepliesStore();
    const items = [];
    const ids = new Set();
    for (const raw of Array.isArray(stored.items) ? stored.items : []) {
      if (!raw || typeof raw !== 'object') continue;
      const keywords = parseKeywords(raw.keywords || []);
      const text = String(raw.text ?? '').trim().slice(0, MAX_REPLY_LEN);
      let id = typeof raw.id === 'string' && raw.id ? raw.id : newId();
      if (ids.has(id)) id = newId();
      ids.add(id);
      items.push({
        ...raw,
        id,
        keywords,
        text,
        enabled: raw.enabled !== false,
        createdAt: Number(raw.createdAt) || 0,
        updatedAt: Number(raw.updatedAt) || 0,
      });
    }
    return { ...stored, enabled: stored.enabled !== false, items };
  }

  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** Palavra-chave encontrada como palavra(s) inteira(s)? "senha" acha "minha senha!" mas não "senhas" nem "contrasenha". */
  function keywordRegex(normKeyword) {
    const wildcard = normKeyword.endsWith('*');
    const base = wildcard ? normKeyword.slice(0, -1) : normKeyword;
    return new RegExp(`(?:^| )${escapeRegex(base)}${wildcard ? '[\\p{L}\\p{N}]*' : ''}(?= |$)`, 'u');
  }

  /**
   * Todas as correspondências de respostas ATIVAS numa mensagem, da melhor para a pior. Regra (previsível):
   *   1. a palavra-chave mais específica (mais longa) ganha: "certificado vencido" ganha de "certificado";
   *   2. empate: a resposta que está mais acima na lista.
   * Cada resposta aparece uma vez só (com a melhor palavra-chave dela). `skipIds`: respostas a ignorar.
   */
  function matchReplies(message, store, { skipIds } = {}) {
    const text = normalizeText(message);
    if (!text || !store || store.enabled === false) return [];
    const found = [];
    (store.items || []).forEach((item, order) => {
      if (!item || item.enabled === false || !String(item.text ?? '').trim()) return;
      if (skipIds && skipIds.has(item.id)) return;
      let best = null;
      for (const kw of item.keywords || []) {
        const norm = normalizeKeyword(kw);
        if (!norm || !keywordRegex(norm).test(text)) continue;
        const weight = norm.replace(/\*$/, '').length;
        if (!best || weight > best.weight) best = { keyword: kw, weight };
      }
      if (best) found.push({ reply: item, keyword: best.keyword, weight: best.weight, order });
    });
    return found.sort((a, b) => b.weight - a.weight || a.order - b.order);
  }

  /** A melhor resposta para a mensagem (ou null). */
  const findReply = (message, store, opts) => matchReplies(message, store, opts)[0] || null;

  globalThis.SaudacaoLib = {
    REPLIES_KEY,
    DEFAULT_REPLIES,
    MAX_REPLY_LEN,
    normalizeText,
    normalizeKeyword,
    parseKeywords,
    makeReply,
    normalizeRepliesStore,
    matchReplies,
    findReply,
    REGIONS,
    DEFAULT_TEMPLATE,
    DEFAULT_CONFIG,
    FRESH_WINDOW_MS,
    KNOWN_VARIABLES,
    greetingFor,
    firstName,
    renderTemplate,
    usesAgentName,
    unknownVariables,
    findCustomerName,
    analyzeConversation,
    isFresh,
  };
})();
