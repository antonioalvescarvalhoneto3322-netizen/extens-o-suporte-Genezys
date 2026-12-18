// Lógica pura (sem APIs do Chrome), escrita como script comum para rodar também dentro da página do Genesys.
// O service worker, o popup e os testes usam a versão em módulo (lib.js), que reexporta isto.
(() => {
  const DEFAULT_TEMPLATE =
    '{saudacao}, {cliente}! Meu nome é {agente} e vou cuidar do seu atendimento. Como posso te ajudar?';

  /**
   * mode: 'write' = escreve na caixa e você envia · 'auto' = envia sozinho pela tela
   * agentName: seu nome para {agente}
   */
  const DEFAULT_CONFIG = {
    enabled: true,
    mode: 'write',
    template: DEFAULT_TEMPLATE,
    delaySec: 1,
    agentName: '',
  };

  const MODES = ['write', 'auto'];
  const REMOVED_KEYS = ['region', 'clientId']; // do antigo modo "Pela API", que foi removido

  /**
   * Configuração salva -> configuração em uso, sem perder nada do que você ajustou. Quem estava no modo "Pela API"
   * (removido) passa para "Escrever para eu enviar".
   */
  function normalizeConfig(stored) {
    const cfg = { ...DEFAULT_CONFIG, ...(stored && typeof stored === 'object' ? stored : {}) };
    if (!MODES.includes(cfg.mode)) cfg.mode = DEFAULT_CONFIG.mode;
    for (const k of REMOVED_KEYS) delete cfg[k];
    return cfg;
  }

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

  // ------------------------------------------------------------ respostas por palavra-chave
  // Ficam em chrome.storage.local, na chave REPLIES_KEY (separada de "config", que continua igual):
  //   { enabled: true, items: [{ id, keywords: ['esqueci a senha', ...], text, enabled, repeatMin, createdAt, updatedAt }] }
  // A ordem de "items" é a ordem da lista na extensão = a prioridade (a de cima ganha; você muda arrastando).
  // repeatMin: null = sugerida no máximo uma vez por conversa; N = pode voltar N minutos depois de enviada.

  const REPLIES_KEY = 'replies';
  const MAX_KEYWORDS = 30;
  const MAX_KEYWORD_LEN = 80;
  const MAX_REPLY_LEN = 1000;
  const MAX_REPEAT_MIN = 24 * 60;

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

  /** "Repetir na mesma conversa": null = não (uma vez por conversa); N = minutos de espera depois de enviada (0 = sem espera). */
  function normalizeRepeat(value) {
    if (value === null || value === undefined || value === '' || value === false) return null;
    const n = Math.round(Number(value));
    return Number.isFinite(n) && n >= 0 ? Math.min(n, MAX_REPEAT_MIN) : null;
  }

  function makeReply({ keywords, text, enabled = true, repeatMin = null } = {}, now = Date.now()) {
    return {
      id: newId(),
      keywords: parseKeywords(keywords),
      text: String(text ?? '').trim().slice(0, MAX_REPLY_LEN),
      enabled: enabled !== false,
      repeatMin: normalizeRepeat(repeatMin),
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
        repeatMin: normalizeRepeat(raw.repeatMin),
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

  const kwBase = (norm) => norm.replace(/\*$/, '');
  /** `inner` aparece dentro de `outer` como palavras inteiras e é menor? ("certificado" em "certificado vencido") */
  const containedIn = (inner, outer) => inner.length < outer.length && ` ${outer} `.includes(` ${inner} `);

  /**
   * Ordena correspondências (de uma ou de várias mensagens do cliente), da que vale para a que perde. Regra:
   *   1. a de cima ganha: vale a resposta que está mais acima na lista (a ordem você muda arrastando);
   *   2. exceção: se todas as chaves que uma resposta achou estão dentro de chaves mais completas que OUTRA resposta
   *      achou ("certificado" dentro de "certificado vencido"), ela perde para a mais completa.
   * positionOf(id): posição na lista (padrão: a posição em que a correspondência foi achada).
   * Cada item volta com `position`, `dominated` e, se perdeu pela exceção, `beatenBy` (a chave mais completa).
   */
  function rankMatches(hits, positionOf) {
    const list = (hits || []).map((h) => ({ ...h, matched: h.matched || [kwBase(normalizeKeyword(h.keyword))] }));
    const ranked = list.map((h) => {
      let beatenBy = null;
      const dominated = h.matched.every((kw) =>
        list.some((o) => {
          if (o.reply.id === h.reply.id) return false;
          const big = o.matched.find((other) => containedIn(kw, other));
          if (big && !beatenBy) beatenBy = (o.reply.keywords || []).find((k) => kwBase(normalizeKeyword(k)) === big) || big;
          return Boolean(big);
        }),
      );
      const position = positionOf ? positionOf(h.reply.id) : undefined;
      return { ...h, position: position ?? h.order ?? 0, dominated, beatenBy: dominated ? beatenBy : null };
    });
    return ranked.sort((a, b) => a.dominated - b.dominated || a.position - b.position);
  }

  /**
   * Todas as correspondências de respostas ATIVAS numa mensagem, da que vale para a que perde (regra em rankMatches).
   * Cada resposta aparece uma vez só (com a chave mais longa que ela achou). `skipIds`: respostas a ignorar.
   */
  function matchReplies(message, store, { skipIds } = {}) {
    const text = normalizeText(message);
    if (!text || !store || store.enabled === false) return [];
    const found = [];
    (store.items || []).forEach((item, order) => {
      if (!item || item.enabled === false || !String(item.text ?? '').trim()) return;
      if (skipIds && skipIds.has(item.id)) return;
      const matched = [];
      let best = null;
      for (const kw of item.keywords || []) {
        const norm = normalizeKeyword(kw);
        if (!norm || !keywordRegex(norm).test(text)) continue;
        const base = kwBase(norm);
        matched.push(base);
        if (!best || base.length > best.weight) best = { keyword: kw, weight: base.length };
      }
      if (best) found.push({ reply: item, keyword: best.keyword, weight: best.weight, order, matched });
    });
    return rankMatches(found);
  }

  /** A resposta que vale para a mensagem (ou null). */
  const findReply = (message, store, opts) => matchReplies(message, store, opts)[0] || null;

  /**
   * Respostas que não podem ser sugeridas agora numa conversa. used: Map(id -> quando foi enviada pela última vez).
   * Sem "repetir": uma vez por conversa. Com repeatMin = N: volta a valer N minutos depois do último envio
   * (0 = sempre que o cliente escrever a chave de novo).
   */
  function blockedReplies(items, used, now = Date.now()) {
    const blocked = new Set();
    for (const item of items || []) {
      if (!item || !used || !used.has(item.id)) continue;
      const rep = normalizeRepeat(item.repeatMin);
      const at = Number(used.get(item.id)) || 0;
      if (rep == null || now - at < rep * 60_000) blocked.add(item.id);
    }
    return blocked;
  }

  /**
   * A mensagem é (quase) o texto sugerido? Aceita pequenas mudanças (nome trocado, palavra a mais ou a menos):
   * basta 70% das palavras da sugestão aparecerem na mensagem. Usado para saber se a sugestão foi enviada.
   */
  function similarText(message, suggestion) {
    const a = normalizeText(message);
    const b = normalizeText(suggestion);
    if (!a || !b) return false;
    if (a === b || a.includes(b)) return true;
    const words = b.split(' ');
    const have = new Set(a.split(' '));
    return words.filter((w) => have.has(w)).length / words.length >= 0.7;
  }

  // ------------------------------------------------------------ juntar, exportar e importar (painel)

  const sameText = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

  /** Grupos de 2+ mensagens com o mesmo texto e as mesmas opções (ativa, repetir), na ordem da lista. */
  function duplicateGroups(items) {
    const groups = new Map();
    for (const item of items || []) {
      if (!item || !sameText(item.text)) continue;
      const key = JSON.stringify([sameText(item.text), item.enabled !== false, normalizeRepeat(item.repeatMin)]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    return [...groups.values()].filter((g) => g.length > 1);
  }

  /**
   * Junta as mensagens `ids` na que está mais acima: ela fica com todas as chaves (sem repetir) e as outras saem.
   * Devolve { store, keepId, removedIds, keywords } ou { error } (nada muda).
   */
  function mergeReplies(store, ids, now = Date.now()) {
    const members = (store.items || []).filter((i) => ids.includes(i.id));
    if (members.length < 2) return { error: 'Essas mensagens não estão mais na lista.' };
    const seen = new Set();
    const keywords = [];
    for (const kw of members.flatMap((m) => m.keywords)) {
      const n = normalizeKeyword(kw);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      keywords.push(kw);
    }
    if (keywords.length > MAX_KEYWORDS) return { error: `Juntas teriam ${keywords.length} chaves (o limite é ${MAX_KEYWORDS} por mensagem).` };
    const keep = members[0];
    const removedIds = members.slice(1).map((m) => m.id);
    const items = store.items
      .filter((i) => !removedIds.includes(i.id))
      .map((i) => (i.id === keep.id ? { ...i, keywords, updatedAt: now } : i));
    return { store: { ...store, items }, keepId: keep.id, removedIds, keywords };
  }

  const EXPORT_FORMAT = 'saudacao-genesys-respostas';

  /** Conteúdo do arquivo de cópia de segurança (só as mensagens, na ordem da lista). */
  function exportReplies(store, { version = '', now = new Date() } = {}) {
    return {
      formato: EXPORT_FORMAT,
      versao: 1,
      extensao: version,
      exportadoEm: now.toISOString(),
      mensagens: (store.items || []).map((i) => ({
        texto: i.text,
        chaves: [...(i.keywords || [])],
        ativa: i.enabled !== false,
        repetirAposMinutos: normalizeRepeat(i.repeatMin),
      })),
    };
  }

  /**
   * Lê um arquivo exportado (aceita também só a lista). Devolve { items: [{ text, keywords, enabled, repeatMin }], invalid }.
   * Lança Error com a explicação se não for um arquivo de mensagens.
   */
  function parseImport(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch {
        throw new Error('o arquivo não é um JSON válido');
      }
    }
    const list = Array.isArray(data) ? data : Array.isArray(data?.mensagens) ? data.mensagens : Array.isArray(data?.items) ? data.items : null;
    if (!list) throw new Error('não encontrei a lista de mensagens no arquivo');
    const items = [];
    let invalid = 0;
    for (const m of list) {
      if (!m || typeof m !== 'object') {
        invalid++;
        continue;
      }
      const text = String(m.texto ?? m.text ?? '').trim().slice(0, MAX_REPLY_LEN);
      const keywords = parseKeywords(m.chaves ?? m.keywords ?? []);
      if (!text || !keywords.length) {
        invalid++;
        continue;
      }
      items.push({ text, keywords, enabled: (m.ativa ?? m.enabled) !== false, repeatMin: normalizeRepeat(m.repetirAposMinutos ?? m.repeatMin) });
    }
    if (!items.length) throw new Error('o arquivo não tem nenhuma mensagem com texto e chave');
    return { items, invalid };
  }

  /**
   * Junta mensagens importadas com as atuais. Mesmo texto: acrescenta as chaves que faltam. Texto novo: mensagem nova
   * no fim da lista. Chave que já dispara outra mensagem fica de fora (a mesma chave nunca fica em duas mensagens).
   */
  function importMerge(store, incoming, now = Date.now()) {
    const items = (store.items || []).map((i) => ({ ...i, keywords: [...i.keywords] }));
    const owner = new Map(); // chave normalizada -> id da mensagem
    for (const i of items) for (const k of i.keywords) if (!owner.has(normalizeKeyword(k))) owner.set(normalizeKeyword(k), i.id);
    let added = 0;
    let updated = 0;
    let skippedKeys = 0;
    let skippedItems = 0;
    for (const inc of incoming) {
      const target = items.find((i) => sameText(i.text) === sameText(inc.text)) || null;
      const fresh = [];
      for (const k of inc.keywords) {
        const who = owner.get(normalizeKeyword(k));
        if (who && target && who === target.id) continue; // já está nela
        if (who) skippedKeys++; // já dispara outra mensagem
        else fresh.push(k);
      }
      if (target) {
        const take = fresh.slice(0, Math.max(0, MAX_KEYWORDS - target.keywords.length));
        skippedKeys += fresh.length - take.length;
        if (take.length) {
          target.keywords.push(...take);
          target.updatedAt = now;
          updated++;
          for (const k of take) owner.set(normalizeKeyword(k), target.id);
        }
      } else if (fresh.length) {
        const item = makeReply({ keywords: fresh, text: inc.text, enabled: inc.enabled, repeatMin: inc.repeatMin }, now);
        items.push(item);
        added++;
        for (const k of item.keywords) owner.set(normalizeKeyword(k), item.id);
      } else skippedItems++;
    }
    return { store: { ...store, items }, added, updated, skippedKeys, skippedItems };
  }

  /** Troca todas as mensagens pelas importadas (na ordem do arquivo; chave repetida fica só na primeira). */
  function importReplace(store, incoming, now = Date.now()) {
    const owner = new Set();
    const items = [];
    let skippedKeys = 0;
    let skippedItems = 0;
    for (const inc of incoming) {
      const keys = [];
      for (const k of inc.keywords) {
        const n = normalizeKeyword(k);
        if (owner.has(n)) skippedKeys++;
        else {
          owner.add(n);
          keys.push(k);
        }
      }
      if (!keys.length) {
        skippedItems++;
        continue;
      }
      items.push(makeReply({ keywords: keys, text: inc.text, enabled: inc.enabled, repeatMin: inc.repeatMin }, now));
    }
    return { store: { ...store, items }, added: items.length, skippedKeys, skippedItems };
  }

  globalThis.SaudacaoLib = {
    REPLIES_KEY,
    DEFAULT_REPLIES,
    MAX_REPLY_LEN,
    MAX_KEYWORDS,
    normalizeText,
    normalizeKeyword,
    parseKeywords,
    makeReply,
    normalizeRepliesStore,
    matchReplies,
    findReply,
    rankMatches,
    blockedReplies,
    similarText,
    normalizeRepeat,
    duplicateGroups,
    mergeReplies,
    exportReplies,
    parseImport,
    importMerge,
    importReplace,
    EXPORT_FORMAT,
    DEFAULT_TEMPLATE,
    DEFAULT_CONFIG,
    normalizeConfig,
    KNOWN_VARIABLES,
    greetingFor,
    firstName,
    renderTemplate,
    usesAgentName,
    unknownVariables,
  };
})();
