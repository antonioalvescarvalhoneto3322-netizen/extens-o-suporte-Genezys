// Modos "pela tela" no Espaço de trabalho de agente do Genesys Cloud:
//   write = quando você abre a conversa de um cliente novo, a saudação aparece escrita (você envia)
//   auto  = quando um cliente novo cai, abre a conversa, envia a saudação e volta para onde você estava
// E, junto com qualquer modo: respostas por palavra-chave. Quando o cliente escreve algo que tem uma palavra-chave
// cadastrada, a resposta aparece escrita na caixa de mensagem da conversa aberta para você conferir e enviar.
//
// Como a tela do Genesys é montada (veja as capturas do "Diagnóstico da tela"):
//   - a lista "Interações" fica na página principal (apps.<região>/directory/);
//   - a caixa de mensagem e o botão Enviar ficam em OUTRO documento: um iframe "messaging-gadget" para cada
//     conversa aberta, e só o da conversa selecionada fica visível.
// O script é carregado em todos os frames, mas só trabalha no frame mais alto do Genesys. De lá ele enxerga a
// lista e também o conteúdo dos iframes do mesmo endereço (a caixa de mensagem). Se cada frame trabalhasse
// sozinho, um veria só a lista e o outro só a caixa, e a saudação nunca sairia.
(() => {
  if (/^(login|api|streaming)\./i.test(location.hostname)) return;

  // Frame do Genesys dentro de outro frame do Genesys (ex.: o iframe da caixa de mensagem): quem cuida dele é o
  // script do frame de cima.
  try {
    if (window !== window.top && window.parent.location.origin === location.origin) return;
  } catch {
    // o frame de cima é de outro site (Genesys embutido em outro sistema): este frame trabalha
  }

  const INSTANCE = Math.random().toString(36).slice(2);
  globalThis.__saudacaoTela = INSTANCE; // uma nova injeção (ex.: extensão atualizada) desliga a anterior

  const {
    DEFAULT_CONFIG,
    normalizeConfig,
    renderTemplate,
    firstName,
    usesAgentName,
    REPLIES_KEY,
    normalizeRepliesStore,
    normalizeText,
    matchReplies,
    rankMatches,
    blockedReplies,
    similarText,
  } = globalThis.SaudacaoLib;

  // ------------------------------------------------------------ como reconhecer a tela
  const SCREEN = {
    // Seletores da tela do Genesys Cloud (capturas de 14/12/2026). Se o Genesys mudar a tela e algum deles parar
    // de achar o elemento, a detecção automática (mais abaixo) entra no lugar.
    list: '.acd-interactions-list', // a lista "Interações"
    card: '.acd-interaction-card-v2', // um atendimento da lista (ganha .is-selected quando está aberto)
    cardButton: '.acd-interaction-card-v2-container', // onde clicar para abrir o atendimento
    cardGroup: '.interaction-group', // bloco do cliente: nome em cima, atendimentos embaixo
    cardName: '.participant-name', // nome do cliente dentro do bloco
    cardType: '[class*="roster-card-"]', // tipo do atendimento: roster-card-message, ...
    notTextType: /roster-card-[\w-]*(call|email|video|screen|cobrowse)/i, // ligação, e-mail...: não recebem saudação
    openName: '#interaction-header-participant-name', // nome no cabeçalho da conversa aberta
    composer:
      '[data-automation-id="messaging-gadget-editor"] [contenteditable="true"], .ProseMirror[contenteditable="true"][role="textbox"]',
    sendButton: '[data-automation-id="send-message-button"]',
    // Atributos (no iframe da caixa de mensagem ou acima dele) que trazem o ID da conversa: data-group-id="<id>:open:conversation"
    conversationIdAttrs: ['data-group-id', 'data-conversation-id', 'data-interaction-id'],
    // Detecção automática
    listHeader: /^(conversas|conversations|interações|interactions)$/i,
    composerHint: /mensagem|message|responder|reply|digite|type|escreva|write|compose|resposta/i,
    composerAvoid: /procurar|pesquisar|buscar|search|filtr|filter|nota|note|anota|assunto|subject|chat-main/i, // chat-main = chat interno da equipe
    sendLabel: /^(enviar|send)( mensagem| message)?$/i,
    itemRoles: /^(option|listitem|tab|treeitem|row|button|link|gridcell)$/i,
    conversationAttr: /conversation|interaction|conversa|intera/i,
    // Mensagens da conversa aberta (respostas por palavra-chave), no mesmo iframe messaging-gadget da caixa de
    // mensagem (capturas de 14/12/2026):
    //   [data-automation-id="message-history"]
    //     div._messageGroupContainer_…[._outbound_…]          bloco de um remetente (_outbound_ = você ou o bot)
    //       div._messageBubble_…[._outbound_…][._bot_…] [data-automation-id="message-group-message"]
    //         [data-automation-id="messaging-gadget-message-textbody"]   o texto (anexos não têm)
    //   p [data-automation-id="message-history-system-message"]   aviso do sistema (não é balão)
    message: '[data-automation-id="message-group-message"]',
    messageText: '[data-automation-id="messaging-gadget-message-textbody"]',
    messageOutClass: /(^|\s)_?outbound(_|\s|$)/i, // no balão ou no bloco do remetente
    messageBotClass: /(^|\s)_?bot(_|\s|$)/i,
    // Se o Genesys mudar e o seletor acima não achar nada: detecção automática pelos balões. Pistas de quem
    // escreveu nas classes/atributos; sem pista, vale o lado da tela: à esquerda = cliente, à direita = você.
    messageIn: /(^|[\s_:-])(inbound|incoming|received|customer|external|remote|contact|visitor|end-?user|cliente)([\s_:-]|$)/i,
    messageOut: /(^|[\s_:-])(outbound|outgoing|sent|agent|internal|local|self|own|mine|agente)([\s_:-]|$)/i,
    messageAttrs: ['class', 'data-automation-id', 'data-testid', 'data-direction', 'data-purpose', 'data-sender', 'data-author', 'data-type'],
  };

  const TICK_MS = 1000;
  const SETTLE_MS = 8000; // cards que aparecem enquanto a lista carrega são atendimentos que já existiam
  const IDLE_MS = 2500; // o modo automático só age depois de você ficar esse tempo sem digitar/clicar
  const OPEN_WAIT_MS = 1200; // espera a conversa terminar de abrir
  const SWITCH_GRACE_MS = 4000; // se a caixa de mensagem não trocou nesse tempo, ela já era a da conversa aberta
  const INHERIT_MS = 60_000; // card recriado com o mesmo nome em até 1 min = mesmo atendimento
  const RETRY_MS = 15_000; // modo automático: espera antes de tentar de novo um cliente que não abriu
  const MAX_ATTEMPTS = 3;
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
  const UUID_ONE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  // Atributos de texto (ex.: prévia da última mensagem) não servem para identificar a conversa.
  const TEXT_ATTRS = new Set(['aria-label', 'aria-description', 'title', 'alt', 'placeholder', 'data-placeholder']);

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeout, step = 150) {
    const end = Date.now() + timeout;
    for (;;) {
      const value = fn();
      if (value) return value;
      if (Date.now() >= end) return null;
      await sleep(step);
    }
  }

  // ------------------------------------------------------------ DOM (inclui shadow DOM aberto e iframes)

  // Elementos de iframes pertencem a outra "janela": nada de instanceof com as classes desta.
  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root && root.host ? root.host : null;
  }

  function deepElements(root) {
    const out = [];
    const visit = (node) => {
      for (const el of node.children) {
        out.push(el);
        if (el.shadowRoot) visit(el.shadowRoot);
        visit(el);
      }
    };
    if (root.shadowRoot) visit(root.shadowRoot);
    visit(root);
    return out;
  }

  function deepQuery(selector, root = document) {
    if (!selector) return [];
    const out = [];
    const visit = (node) => {
      out.push(...node.querySelectorAll(selector));
      for (const el of node.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot);
    };
    if (root.shadowRoot) visit(root.shadowRoot);
    visit(root);
    return out;
  }

  function isVisible(el) {
    if (!el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    return typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) : true;
  }

  const labelOf = (el) =>
    ['aria-label', 'placeholder', 'aria-placeholder', 'data-placeholder', 'title', 'name', 'data-testid', 'id']
      .map((a) => el.getAttribute(a) || '')
      .join(' ');

  function deepText(el) {
    const text = (el.innerText || '').trim();
    if (text) return text;
    return deepElements(el)
      .map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue.trim()).filter(Boolean).join(' '))
      .filter(Boolean)
      .join('\n');
  }

  const firstLine = (text) => String(text || '').split('\n').map((s) => s.trim()).find(Boolean) || '';

  /** "Maria Silva" -> "mariasilva"; "+55 (11) 9999-9999" -> "5511999999999" (para comparar nomes). */
  const normName = (s) =>
    String(s || '')
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');

  function namesMatch(a, b) {
    const x = normName(a);
    const y = normName(b);
    return !x || !y || x === y || x.includes(y) || y.includes(x);
  }

  /** ID da conversa à qual um iframe pertence (data-group-id="<id>:open:conversation" no Genesys). */
  function conversationIdOf(frame) {
    let node = frame;
    for (let i = 0; node && i < 6; i++, node = parentOf(node)) {
      for (const attr of SCREEN.conversationIdAttrs) {
        const m = (node.getAttribute(attr) || '').match(UUID_ONE);
        if (m) return m[0].toLowerCase();
      }
    }
    return null;
  }

  /** Este documento e os iframes VISÍVEIS do mesmo endereço dentro dele (a caixa de mensagem fica num deles). */
  function frameDocs() {
    const out = [];
    const visit = (doc, frame, x, conv, depth) => {
      out.push({ doc, frame, x, conv });
      if (depth >= 4) return;
      for (const iframe of deepQuery('iframe, frame', doc)) {
        if (!isVisible(iframe)) continue;
        let inner = null;
        try {
          inner = iframe.contentDocument; // null quando o iframe é de outro site
        } catch {}
        if (!inner || !inner.documentElement) continue;
        const left = x + iframe.getBoundingClientRect().left + iframe.clientLeft;
        visit(inner, iframe, left, conversationIdOf(iframe) || conv, depth + 1);
      }
    };
    visit(document, null, 0, null, 0);
    return out;
  }

  // ------------------------------------------------------------ ações na tela

  // Ações feitas pela extensão disparam eventos (ex.: "input" ao escrever). Eles não contam como você mexendo.
  let automating = 0;
  let lastAutomationAt = 0;
  function automated(fn) {
    automating++;
    lastAutomationAt = Date.now();
    try {
      return fn();
    } finally {
      automating--;
    }
  }

  function insertText(el, text) {
    const doc = el.ownerDocument;
    const win = doc.defaultView || window;
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      return;
    }
    const range = doc.createRange();
    range.selectNodeContents(el);
    const selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const ok = doc.execCommand('insertText', false, text);
    if (!ok || !composerText(el).includes(text.slice(0, 12))) {
      el.textContent = text;
      el.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
    }
  }

  function clickEl(el) {
    const win = el.ownerDocument.defaultView || window;
    const opts = { bubbles: true, cancelable: true, composed: true, view: win, button: 0 };
    el.dispatchEvent(new win.PointerEvent('pointerdown', opts));
    el.dispatchEvent(new win.MouseEvent('mousedown', opts));
    el.dispatchEvent(new win.PointerEvent('pointerup', opts));
    el.dispatchEvent(new win.MouseEvent('mouseup', opts));
    el.click();
  }

  function pressEnter(el) {
    const win = el.ownerDocument.defaultView || window;
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    el.dispatchEvent(new win.KeyboardEvent('keydown', opts));
    el.dispatchEvent(new win.KeyboardEvent('keypress', opts));
    el.dispatchEvent(new win.KeyboardEvent('keyup', opts));
  }

  // ------------------------------------------------------------ caixa de mensagem e botão Enviar

  function isEditable(el) {
    if (el.tagName === 'TEXTAREA') return !el.disabled && !el.readOnly;
    return el.hasAttribute('contenteditable') && el.isContentEditable;
  }

  const composerText = (el) => (el.tagName === 'TEXTAREA' ? el.value : (el.innerText || '').replace(/\u200b/g, ''));

  const isButtonLike = (el) =>
    el.tagName === 'BUTTON' ||
    el.getAttribute('role') === 'button' ||
    el.tagName === 'GUX-BUTTON' ||
    (el.tagName === 'INPUT' && /^(submit|button)$/i.test(el.type));

  const buttonLabel = (b) => (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || b.value || '').trim();

  /** O elemento que recebe o clique de verdade (o <button> dentro do gux-button do Genesys, por exemplo). */
  function pressable(el) {
    if (!el || el.tagName === 'BUTTON' || el.tagName === 'INPUT') return el;
    return el.shadowRoot?.querySelector('button') || el.querySelector('button') || el;
  }

  const isDisabled = (el) => el.disabled === true || el.getAttribute('aria-disabled') === 'true';

  function findSendButton(composer) {
    const ancestors = [];
    for (let node = parentOf(composer); node && ancestors.length < 8; node = parentOf(node)) ancestors.push(node);
    for (const node of ancestors) {
      const match = deepQuery(SCREEN.sendButton, node).find(isVisible);
      if (match) return match;
    }
    // Outra versão da tela: procura um botão chamado "Enviar"
    for (const node of ancestors) {
      const match = deepElements(node).find((b) => isButtonLike(b) && SCREEN.sendLabel.test(buttonLabel(b)) && isVisible(b));
      if (match) return match;
    }
    return null;
  }

  /** A caixa de mensagem da conversa aberta (procura também nos iframes). Se houver mais de uma igualmente boa, não arrisca. */
  function pickComposer(docs) {
    let found = [];
    for (const d of docs) for (const el of deepQuery(SCREEN.composer, d.doc)) found.push({ el, d, exact: true });
    found = found.filter((c) => isEditable(c.el) && isVisible(c.el));
    if (!found.length) {
      for (const d of docs) for (const el of deepElements(d.doc)) if (isEditable(el)) found.push({ el, d, exact: false });
      found = found.filter((c) => !SCREEN.composerAvoid.test(labelOf(c.el)) && isVisible(c.el));
    }
    const scored = found
      .map(({ el, d, exact }) => {
        const send = findSendButton(el);
        let score = exact ? 10 : 0;
        if (SCREEN.composerHint.test(labelOf(el))) score += 3;
        if (send) score += 3;
        if (d.x + el.getBoundingClientRect().left > window.innerWidth * 0.3) score += 1;
        return { el, send, score, convId: d.conv };
      })
      .filter((c) => c.score >= 4)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) return { el: null, send: null, convId: null, reason: 'none' };
    if (scored.length > 1 && scored[1].score === scored[0].score) return { el: null, send: null, convId: null, reason: 'ambiguous' };
    return { ...scored[0], reason: 'ok' };
  }

  function openConversationName(docs) {
    for (const { doc } of docs) {
      const el = deepQuery(SCREEN.openName, doc).find(isVisible);
      if (el) return firstLine(deepText(el));
    }
    return '';
  }

  // ------------------------------------------------------------ lista de conversas (cards)

  function cardsIn(container, exact) {
    if (exact) {
      const cards = deepQuery(SCREEN.card, container).filter(isVisible);
      if (cards.length) return cards;
    }
    const items = deepElements(container).filter(
      (el) => (el.tagName === 'LI' || el.tagName === 'BUTTON' || SCREEN.itemRoles.test(el.getAttribute('role') || '')) && isVisible(el),
    );
    const outer = items.filter((el) => !items.some((o) => o !== el && o.contains(el)));
    return outer.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 120 && r.height >= 28 && r.height <= 220 && deepText(el).length > 0;
    });
  }

  function findList(docs) {
    for (const { doc } of docs) {
      const container = deepQuery(SCREEN.list, doc).find(isVisible);
      if (container) return { container, cards: cardsIn(container, true) };
    }
    // Detecção automática: acha o título "Conversas"/"Interações" e sobe até o bloco da lista.
    for (const { doc } of docs) {
      const win = doc.defaultView || window;
      const header = deepElements(doc).find(
        (el) => el.childElementCount === 0 && SCREEN.listHeader.test((el.textContent || '').trim()) && isVisible(el),
      );
      if (!header) continue;
      let node = header;
      for (let i = 0; i < 6; i++) {
        const parent = parentOf(node);
        if (!parent || parent.getBoundingClientRect().width > win.innerWidth * 0.5) break;
        node = parent;
        const cards = cardsIn(node, false);
        if (cards.length) return { container: node, cards };
      }
      return { container: node, cards: [] }; // lista vazia (nenhum cliente agora)
    }
    return null;
  }

  function uuidsIn(card) {
    const preferred = [];
    const others = [];
    for (const el of [card, ...deepElements(card)].slice(0, 300)) {
      for (const attr of el.attributes) {
        if (TEXT_ATTRS.has(attr.name)) continue;
        for (const m of attr.value.match(UUID) || []) {
          const id = m.toLowerCase();
          (SCREEN.conversationAttr.test(attr.name) || SCREEN.conversationAttr.test(attr.value) ? preferred : others).push(id);
        }
      }
    }
    return { preferred, others };
  }

  /** Nome do cliente: no Genesys ele fica no topo do bloco do cliente, fora do card. */
  function cardName(card) {
    const group = card.closest(SCREEN.cardGroup);
    const nameEl = group && deepQuery(SCREEN.cardName, group)[0];
    const name = nameEl && firstLine(deepText(nameEl));
    if (name) return name;
    return (
      deepText(card)
        .split('\n')
        .map((s) => s.trim())
        .find((line) => /\p{L}{2,}/u.test(line) && !/^\d{1,2}:\d{2}/.test(line)) || ''
    );
  }

  /** Dá a cada card uma chave estável: ID da conversa (UUID) quando existe, senão o id do elemento, senão o nome. */
  function keyCards(cards) {
    const found = cards.map((card) => ({ card, ...uuidsIn(card), name: cardName(card) }));
    const counts = new Map();
    for (const f of found) for (const id of new Set(f.others)) counts.set(id, (counts.get(id) || 0) + 1);
    const seen = new Set();
    return found
      .map((f) => {
        const unique = cards.length > 1 ? f.others.find((id) => counts.get(id) === 1) : null;
        // O Genesys dá a cada card um id próprio (ex.: "ember1563") que não muda enquanto o atendimento está na lista.
        const elementId = f.card.id ? `el:${f.card.id}` : null;
        const key = f.preferred[0] || elementId || unique || (f.name ? `nome:${f.name.toLowerCase()}` : null);
        return { card: f.card, key, name: f.name };
      })
      .filter((e) => e.key && !seen.has(e.key) && seen.add(e.key));
  }

  function isSelected(card) {
    const candidates = [card, card.firstElementChild, card.shadowRoot?.firstElementChild].filter(Boolean);
    for (const el of candidates) {
      if (['aria-selected', 'aria-pressed', 'aria-checked'].some((a) => el.getAttribute(a) === 'true')) return true;
      const current = el.getAttribute('aria-current');
      if (current && current !== 'false') return true;
      if (/(^|[\s_-])(selected|current)([\s_-]|$)/i.test(el.getAttribute('class') || '')) return true;
    }
    return false;
  }

  /** Onde clicar para abrir o atendimento (o botão dentro do card, no Genesys). */
  const cardButton = (card) => deepQuery(SCREEN.cardButton, card)[0] || card;

  /** Mensagem/WhatsApp/chat (sim) ou ligação/e-mail/vídeo (não). Sem a informação de tipo, considera que sim. */
  function isTextCard(card) {
    const typeEl = deepQuery(SCREEN.cardType, card)[0];
    return !(typeEl && SCREEN.notTextType.test(typeEl.getAttribute('class') || ''));
  }

  // ------------------------------------------------------------ estado

  let config = { ...DEFAULT_CONFIG };
  let enabledAt = 0;
  let stopped = false;
  let busy = false;
  let listSince = 0; // desde quando a lista está na tela sem interrupção (0 = não está)
  let lastDocs = [];
  let lastEntries = [];
  let sel = { key: null, since: 0, convBefore: null }; // atendimento selecionado na lista
  let visibleConv = null; // ID da conversa cuja caixa de mensagem estava visível na última volta do laço
  let lastComposerEl = null;
  let lastUserActivity = 0;
  let note = '';
  const known = new Map(); // chave -> { firstSeen, old, name, lastPresent, missingSince }
  const handled = new Set(); // cards já cumprimentados (ou que não devem ser) nesta página
  const retryAt = new Map(); // modo automático: chave -> quando tentar de novo
  const attempts = new Map();

  async function loadConfig() {
    const r = await chrome.storage.local.get(['config', 'enabledAt']);
    config = normalizeConfig(r.config);
    enabledAt = r.enabledAt || 0;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.config || changes.enabledAt)) loadConfig().catch(() => {});
  });

  function setCurrent(key) {
    if (key === sel.key) return;
    sel = { key, since: Date.now(), convBefore: visibleConv };
  }

  function onActivity(e) {
    if (e.isTrusted && !automating) lastUserActivity = Date.now();
  }

  function onClick(e) {
    if (!e.isTrusted || automating) return;
    const path = e.composedPath();
    const entry = lastEntries.find((en) => path.includes(en.card));
    if (entry) setCurrent(entry.key);
  }

  // Você digita dentro do iframe da caixa de mensagem: os eventos de lá não chegam a esta janela sozinhos.
  const hookedWindows = new WeakSet();
  function hookFrames(docs) {
    for (const { doc } of docs) {
      const win = doc.defaultView;
      if (!win || hookedWindows.has(win)) continue;
      hookedWindows.add(win);
      try {
        for (const type of ['keydown', 'mousedown', 'pointerdown', 'input', 'paste']) win.addEventListener(type, onActivity, true);
        win.addEventListener('click', onClick, true);
      } catch {}
    }
  }

  // Conversas já cumprimentadas ficam salvas pelo ID: nunca duas vezes na mesma.
  const convKey = (id) => `h:${id}`;

  async function convHandled(id) {
    if (!id) return false;
    return Boolean((await chrome.storage.local.get(convKey(id)))[convKey(id)]);
  }

  async function markConv(id) {
    if (id) await chrome.storage.local.set({ [convKey(id)]: Date.now() });
  }

  /** Cliente novo = card que apareceu depois que a lista carregou e depois que você ligou a extensão. */
  function isNew(key) {
    const info = known.get(key);
    return Boolean(info && !info.old && info.firstSeen >= enabledAt);
  }

  /** O Genesys às vezes recria a lista (os cards ganham ids novos). Card que volta com o mesmo nome herda o estado do anterior. */
  function takeOver(entry, present, now) {
    const name = normName(entry.name);
    if (!name) return null;
    let bestKey = null;
    for (const [key, info] of known) {
      if (present.has(key) || normName(info.name) !== name) continue;
      if (info.missingSince != null && now - info.missingSince > INHERIT_MS) continue;
      if (!bestKey || info.lastPresent > known.get(bestKey).lastPresent) bestKey = key;
    }
    if (!bestKey) return null;
    const prev = known.get(bestKey);
    known.delete(bestKey);
    if (handled.has(bestKey)) handled.add(entry.key);
    return { firstSeen: prev.firstSeen, old: prev.old };
  }

  function trackCards(entries, now, active, listVisible) {
    const present = new Set(entries.map((e) => e.key));
    for (const [key, info] of known) {
      if (present.has(key)) continue;
      if (listVisible && info.missingSince == null) info.missingSince = now; // saiu da lista
      if (now - info.lastPresent > 6 * 3600_000) known.delete(key);
    }
    for (const e of entries) {
      let info = known.get(e.key);
      if (!info) {
        info = takeOver(e, present, now) || { firstSeen: now, old: !active || now - listSince < SETTLE_MS || !isTextCard(e.card) };
        known.set(e.key, info);
      }
      info.name = e.name || info.name || '';
      info.lastPresent = now;
      info.missingSince = null;
    }
  }

  function freshEntry(key) {
    const list = findList(frameDocs());
    return list ? keyCards(list.cards).find((e) => e.key === key) || null : null;
  }

  /**
   * A caixa de mensagem visível é mesmo a da conversa `entry`? Logo depois do clique o Genesys ainda pode estar
   * mostrando a caixa da conversa anterior: escrever ali mandaria a saudação para o cliente errado.
   * strict: exige que a caixa tenha trocado (usado quando a própria extensão clicou no cliente).
   */
  function belongsTo(entry, composer, { strict = false } = {}) {
    if (!entry || !composer.el || sel.key !== entry.key) return false;
    const elapsed = Date.now() - sel.since;
    if (composer.convId) {
      if (!sel.convBefore || composer.convId !== sel.convBefore) return true;
      return !strict && elapsed >= SWITCH_GRACE_MS;
    }
    // Tela sem ID de conversa: espera abrir e confere o nome no cabeçalho da conversa aberta.
    return elapsed >= OPEN_WAIT_MS && namesMatch(openConversationName(lastDocs), entry.name);
  }

  const buildMessage = (entry) =>
    renderTemplate(config.template, {
      customerName: firstName(entry?.name),
      agentName: String(config.agentName || '').trim(),
      date: new Date(),
    });

  /** Escreve e confere (a caixa pode ainda estar terminando de carregar e apagar o texto). */
  async function insertAndCheck(el, text) {
    const probe = normName(text).slice(0, 24);
    const has = () => normName(composerText(el)).includes(probe);
    for (let attempt = 0; attempt < 2; attempt++) {
      automated(() => insertText(el, text));
      await sleep(400);
      if (has()) return true;
      if (!el.isConnected || composerText(el).trim()) return false; // a tela mudou ou alguém escreveu: não insiste
    }
    return false;
  }

  function log(entry) {
    chrome.runtime.sendMessage({ type: 'screen:log', entry: { mode: config.mode, ...entry } }).catch(() => {});
  }

  let lastReport = '';
  let lastReportAt = 0;
  function report(status) {
    const json = JSON.stringify(status);
    if (json === lastReport && Date.now() - lastReportAt < 5000) return;
    lastReport = json;
    lastReportAt = Date.now();
    chrome.runtime.sendMessage({ type: 'screen:status', status }).catch(() => {});
  }

  // ------------------------------------------------------------ modos

  async function writeMode(entries, composer, selectionKnown, composerSettled) {
    const key = sel.key;
    if (!key || Date.now() - sel.since < OPEN_WAIT_MS) return;
    if (!isNew(key) || handled.has(key)) return;
    const entry = entries.find((e) => e.key === key);
    if (selectionKnown && !(entry && isSelected(entry.card))) return; // a conversa ainda não abriu
    if (!composerSettled || !belongsTo(entry, composer)) return; // caixa ainda carregando, ou é de outra conversa
    handled.add(key);
    if (await convHandled(composer.convId)) return; // essa conversa já recebeu a saudação
    await markConv(composer.convId);
    if (composerText(composer.el).trim()) return; // você já começou a escrever: não mexe
    const text = buildMessage(entry);
    if (!text) return;
    rememberGreeting(text);
    const ok = await insertAndCheck(composer.el, text);
    log(ok ? { ok, action: 'escrita', customer: firstName(entry.name), text } : { ok, customer: firstName(entry.name), error: 'não consegui escrever na caixa de mensagem' });
  }

  async function autoMode(entries, composer) {
    const now = Date.now();
    const pending = entries
      .filter((e) => isNew(e.key) && !handled.has(e.key) && (retryAt.get(e.key) || 0) <= now)
      .sort((a, b) => known.get(a.key).firstSeen - known.get(b.key).firstSeen);
    if (!pending.length) {
      note = '';
      return;
    }
    const target = pending[0];
    if (target.key === sel.key && belongsTo(target, composer) && composerText(composer.el).trim()) {
      handled.add(target.key); // você já abriu e está escrevendo para esse cliente
      return;
    }
    if (now - known.get(target.key).firstSeen < Math.max(Number(config.delaySec) || 0, 0) * 1000) return;
    if (usesAgentName(config.template) && !String(config.agentName || '').trim()) {
      note = 'preencha "Seu nome" na extensão para eu poder enviar';
      return;
    }
    if (now - lastUserActivity < IDLE_MS) {
      note = 'esperando você parar de digitar ou clicar';
      return;
    }
    if (composer.el && sel.key !== target.key && composerText(composer.el).trim() && !isOwnSuggestion(composer.el)) {
      note = 'esperando você enviar ou apagar o que está escrito na conversa aberta';
      return;
    }
    note = '';
    busy = true;
    try {
      await greet(target);
    } finally {
      busy = false;
    }
  }

  async function greet(target) {
    const started = Date.now();
    const interrupted = () => lastUserActivity > started;
    const customer = firstName(target.name);
    const previousKey = sel.key !== target.key ? sel.key : null;
    const goBack = () => {
      const previous = previousKey && freshEntry(previousKey);
      if (previous && !interrupted()) {
        automated(() => clickEl(cardButton(previous.card)));
        setCurrent(previous.key);
      }
    };
    // Conversa que não abriu (ex.: ainda tocando, esperando você aceitar): tenta de novo mais tarde.
    const retryLater = (error) => {
      const n = (attempts.get(target.key) || 0) + 1;
      attempts.set(target.key, n);
      if (n < MAX_ATTEMPTS) {
        handled.delete(target.key);
        retryAt.set(target.key, Date.now() + RETRY_MS);
      } else {
        log({ ok: false, customer, error });
      }
      goBack();
    };

    handled.add(target.key); // marca antes: nunca age duas vezes no mesmo cliente
    let entry = freshEntry(target.key);
    if (!entry) return; // o atendimento saiu da lista
    const alreadyOpen = sel.key === target.key && isSelected(entry.card);
    if (!alreadyOpen) {
      const docs = frameDocs();
      const convBefore = pickComposer(docs).convId || docs.map((d) => d.conv).find(Boolean) || null;
      automated(() => clickEl(cardButton(entry.card)));
      entry = await waitFor(() => {
        const e = freshEntry(target.key);
        return e && isSelected(e.card) ? e : null;
      }, 5000);
      if (!entry) return retryLater('não consegui confirmar que a conversa abriu');
      sel = { key: target.key, since: Date.now(), convBefore };
    }
    await sleep(300);
    if (interrupted()) {
      handled.delete(target.key); // você mexeu na tela: tenta de novo depois
      return;
    }

    // Espera a caixa de mensagem DESSA conversa aparecer e ficar estável (o iframe pode estar carregando).
    let composer = null;
    let candidate = null;
    let candidateSince = 0;
    let lastReason = 'none';
    await waitFor(
      () => {
        const c = pickComposer(frameDocs());
        lastReason = c.reason;
        if (!belongsTo(entry, c, { strict: !alreadyOpen })) {
          candidate = null;
          return null;
        }
        if (!candidate || candidate.el !== c.el) {
          candidate = c;
          candidateSince = Date.now();
          return null;
        }
        if (Date.now() - candidateSince >= 600) composer = c;
        return composer;
      },
      8000,
      200,
    );
    if (interrupted()) {
      handled.delete(target.key);
      return;
    }
    if (!composer) {
      return retryLater(
        lastReason === 'ambiguous' ? 'achei mais de uma caixa de mensagem e não arrisquei' : 'não achei a caixa de mensagem da conversa',
      );
    }
    if (await convHandled(composer.convId)) return goBack(); // essa conversa já recebeu a saudação
    await markConv(composer.convId);
    if (composerText(composer.el).trim()) {
      log({ ok: false, customer, error: 'a caixa de mensagem já tinha texto; não mexi' });
      return goBack();
    }

    const text = buildMessage(entry);
    if (!text) return goBack();
    rememberGreeting(text);
    const written = await insertAndCheck(composer.el, text);
    if (interrupted()) {
      if (written) log({ ok: true, action: 'escrita', customer, text, error: 'você mexeu na tela; a mensagem ficou escrita para você enviar' });
      return;
    }
    if (!written) {
      log({ ok: false, customer, error: 'não consegui escrever na caixa de mensagem' });
      return goBack();
    }
    const send = pressable(composer.send || findSendButton(composer.el));
    if (send) await waitFor(() => !isDisabled(send), 2000);
    if (send && !isDisabled(send)) automated(() => clickEl(send));
    else automated(() => pressEnter(composer.el));
    const sent = await waitFor(() => !composer.el.isConnected || !composerText(composer.el).trim(), 4000);
    if (!sent) {
      log({ ok: false, customer, error: 'escrevi a mensagem mas não consegui enviar; ela ficou na caixa' });
      return;
    }

    log({ ok: true, action: 'enviada', customer, text });
    await sleep(300);
    goBack();
  }

  // ------------------------------------------------------------ respostas por palavra-chave
  //
  // A cada volta do laço, na conversa ABERTA:
  //   1. lê os balões de mensagem acima da caixa de mensagem e separa os do cliente;
  //   2. olha só as mensagens novas do cliente depois da sua última mensagem (o "turno" dele);
  //   3. procura palavras-chave (sem diferenciar maiúsculas/acentos, só palavras inteiras);
  //   4. escreve a resposta na caixa de mensagem (o mesmo mecanismo do modo "Escrever para eu enviar") e
  //      você confere e envia. Nada é enviado sozinho.
  // Nunca apaga o que já está escrito na caixa e nunca passa na frente da saudação. Se mais de uma resposta combinar,
  // vale a que está mais acima na lista. Cada resposta só conta como usada quando você ENVIA (apagou sem enviar: pode
  // voltar se o cliente escrever a chave de novo); usada, não volta na mesma conversa, a não ser que ela tenha a opção
  // "Repetir na mesma conversa".

  const KW_IDLE_MS = 1500; // só escreve depois de você ficar esse tempo sem digitar/clicar
  const KW_GREETING_FIRST_MS = 8000; // cliente novo aberto agora: dá esse tempo para a saudação ser escrita primeiro
  const KW_PENDING_MS = 10 * 60_000; // resposta que não pôde ser escrita nesse tempo (caixa ocupada) é descartada
  const KW_MAX_LEAVES = 400; // textos mais próximos da caixa de mensagem que são analisados
  const KW_GONE_MS = 5000; // sugestão sumiu da caixa sem aparecer na conversa por esse tempo: você apagou
  const KW_SENT_WAIT_MS = 2 * 60_000; // ainda reconhece o envio se a mensagem demorar até isso para aparecer na conversa

  let replies = { enabled: false, items: [] }; // até carregar do armazenamento
  const kwConvs = new Map(); // conversa -> { seen: Set(textos já vistos), used: Map(id -> enviada em) | null, usedStale, snap }
  const kwPending = new Map(); // conversa -> { replyId, keyword, at, before }
  const kwAwaiting = new Map(); // conversa -> { replyId, keyword, text, before, goneAt } — escrita, esperando você enviar
  const ownSuggestions = new WeakMap(); // caixa de mensagem -> texto que a extensão escreveu
  let kwStatus = null; // { inbound, outbound, bot } da conversa aberta (aparece no popup)

  async function loadReplies() {
    const r = await chrome.storage.local.get(REPLIES_KEY);
    replies = normalizeRepliesStore(r[REPLIES_KEY]);
    // Mensagens juntadas no painel levam junto o "já enviada nesta conversa": relê do armazenamento.
    for (const state of kwConvs.values()) state.usedStale = true;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[REPLIES_KEY]) loadReplies().catch(() => {});
    // "Já enviada" mudou por fora (ex.: ao juntar mensagens, ele passa para a que ficou): relê na próxima olhada.
    if (area === 'local' && Object.keys(changes).some((k) => k.startsWith('k:'))) for (const state of kwConvs.values()) state.usedStale = true;
  });

  /** A caixa tem exatamente a resposta que a extensão escreveu e você ainda não mexeu? */
  function isOwnSuggestion(el) {
    const text = el && ownSuggestions.get(el);
    return Boolean(text) && normalizeText(composerText(el)) === normalizeText(text);
  }

  const usedKey = (conv, replyId) => `k:${conv}:${replyId}`;

  /** Respostas já enviadas nesta conversa: Map(id -> quando foi enviada pela última vez). */
  async function usedReplies(conv, state) {
    if (!state.used || state.usedStale) {
      const keys = replies.items.map((r) => usedKey(conv, r.id));
      const got = keys.length ? await chrome.storage.local.get(keys) : {};
      const used = state.used || new Map();
      for (const r of replies.items) {
        const at = Number(got[usedKey(conv, r.id)]) || 0;
        if (at > (used.get(r.id) || 0)) used.set(r.id, at);
      }
      state.used = used;
      state.usedStale = false;
    }
    return state.used;
  }

  async function markReplyUsed(conv, state, replyId) {
    const at = Date.now();
    (await usedReplies(conv, state)).set(replyId, at);
    await chrome.storage.local.set({ [usedKey(conv, replyId)]: at });
  }

  /** Contadores do painel ("sugerida 3× · enviada 2×"): quem grava é o service worker (um de cada vez). */
  function stat(replyId, event) {
    chrome.runtime.sendMessage({ type: 'kw:stat', replyId, event }).catch(() => {});
  }

  /** Quantas mensagens suas na conversa são (quase) esse texto. */
  const sentLike = (messages, text) => messages.filter((m) => m.dir === 'out' && similarText(m.text, text)).length;

  const clock = (ts) => new Date(ts).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

  function transparent(color) {
    return !color || color === 'transparent' || /rgba\([^)]*,\s*0(\.0+)?\s*\)$/.test(color);
  }

  /** O elemento parece um balão de mensagem? (fundo ou borda arredondada, mais estreito que a conversa) */
  function looksLikeBubble(el, span) {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.width > span.width * 0.85 || r.height > 1200) return false;
    const st = (el.ownerDocument.defaultView || window).getComputedStyle(el);
    return !transparent(st.backgroundColor) || parseFloat(st.borderTopLeftRadius) >= 6;
  }

  function directionHint(el, bubbles) {
    let node = el;
    for (let i = 0; node && i < 4; i++, node = parentOf(node)) {
      if (i > 0 && bubbles.some((o) => o !== el && node.contains(o))) break; // bloco que já tem outros balões
      const sig = SCREEN.messageAttrs.map((a) => node.getAttribute?.(a) || '').join(' ');
      const isIn = SCREEN.messageIn.test(sig);
      const isOut = SCREEN.messageOut.test(sig);
      if (isIn !== isOut) return isIn ? 'in' : 'out';
    }
    return null;
  }

  /**
   * Mensagens visíveis da conversa da caixa `composerEl`, de cima para baixo: [{ el, text, dir: 'in'|'out' }].
   * Balões no meio (avisos do sistema, "conversa transferida"...) ou impossíveis de classificar ficam de fora.
   */
  /**
   * Leitura pelos seletores do Genesys. dir: 'in' = cliente · 'out' = você · 'bot' = robô de atendimento.
   * null se a tela não tem esses elementos (aí entra a detecção automática).
   */
  function readHistoryExact(doc) {
    const bubbles = deepQuery(SCREEN.message, doc);
    if (!bubbles.length) return null;
    return bubbles.map((el) => {
      const classes = [];
      for (let node = el, i = 0; node && i < 3; i++, node = parentOf(node)) classes.push(node.getAttribute?.('class') || '');
      const sig = classes.join(' ');
      const dir = SCREEN.messageOutClass.test(sig) ? (SCREEN.messageBotClass.test(sig) ? 'bot' : 'out') : 'in';
      const body = deepQuery(SCREEN.messageText, el)[0];
      return { el, text: body ? deepText(body) : '', dir };
    });
  }

  function readTranscript(composerEl) {
    const doc = composerEl.ownerDocument;
    const exact = SCREEN.message ? readHistoryExact(doc) : null;
    if (exact) return exact;
    const box = composerEl.getBoundingClientRect();
    // A conversa fica acima da caixa de mensagem, na mesma coluna (a caixa tem a largura da conversa).
    let column = composerEl;
    for (let i = 0; i < 6; i++) {
      const parent = parentOf(column);
      if (!parent || parent.getBoundingClientRect().width > box.width * 1.6) break;
      column = parent;
    }
    const cr = column.getBoundingClientRect();
    const span = { left: Math.min(cr.left, box.left), right: Math.max(cr.right, box.right) };
    span.width = Math.max(span.right - span.left, 1);
    const inColumn = (r) => r.bottom <= box.top + 2 && r.left >= span.left - 24 && r.right <= span.right + 24;

    let bubbles;
    {
      const leaves = deepElements(doc).filter(
        (el) =>
          !el.contains(composerEl) &&
          !composerEl.contains(el) &&
          !['SCRIPT', 'STYLE', 'BUTTON', 'TIME', 'svg', 'SVG', 'TEXTAREA', 'INPUT'].includes(el.tagName) &&
          !el.closest?.('button, [role="button"], time, [contenteditable="true"]') &&
          [...el.childNodes].some((n) => n.nodeType === 3 && /[\p{L}\p{N}]/u.test(n.nodeValue)),
      );
      const near = leaves
        .map((el) => ({ el, r: el.getBoundingClientRect() }))
        .filter(({ el, r }) => r.width > 0 && r.height > 0 && inColumn(r) && isVisible(el))
        .sort((a, b) => b.r.bottom - a.r.bottom)
        .slice(0, KW_MAX_LEAVES);
      const found = new Set();
      for (const { el } of near) {
        let node = el;
        for (let i = 0; node && i < 7; i++, node = parentOf(node)) {
          if (node === column || node.contains(composerEl)) break;
          if (looksLikeBubble(node, span)) {
            found.add(node);
            break;
          }
        }
      }
      // Balão dentro de balão (ex.: texto com fundo dentro do balão): fica o de fora.
      bubbles = [...found].filter((b) => ![...found].some((o) => o !== b && o.contains(b)));
    }

    const mid = span.left + span.width / 2;
    const out = [];
    for (const el of bubbles) {
      const r = el.getBoundingClientRect();
      let dir = directionHint(el, bubbles);
      if (!dir) {
        const center = r.left + r.width / 2;
        if (Math.abs(center - mid) < span.width * 0.06) continue; // centralizado: aviso do sistema
        dir = center < mid ? 'in' : 'out';
      }
      const text = deepText(el);
      if (normalizeText(text)) out.push({ el, text, dir, top: r.top });
    }
    return out.sort((a, b) => a.top - b.top);
  }

  const greetingsWritten = new Set(); // saudações que a extensão escreveu/enviou nesta página (texto normalizado)
  const rememberGreeting = (text) => text && greetingsWritten.add(normalizeText(text));
  const entryName = () => lastEntries.find((e) => e.key === sel.key)?.name || openConversationName(lastDocs);

  /** Mensagem sua que é a saudação? (escrita pela extensão, ou igual ao modelo em qualquer horário) */
  function greetingMatcher(customerName) {
    const known = [...greetingsWritten];
    const name = firstName(customerName);
    const agentName = String(config.agentName || '').trim();
    for (const hour of [8, 14, 20]) {
      for (const customer of new Set([name, ''])) {
        const g = normalizeText(renderTemplate(config.template, { customerName: customer, agentName, date: new Date(2000, 0, 1, hour) }));
        if (g) known.push(g);
      }
    }
    return (text) => {
      const t = normalizeText(text);
      return Boolean(t) && known.some((g) => t.includes(g));
    };
  }

  /** A saudação tem prioridade sobre a resposta por palavra-chave (as duas usam a caixa de mensagem). */
  function greetingFirst(now) {
    if (!config.enabled) return false;
    if (config.mode === 'write') {
      return Boolean(sel.key) && isNew(sel.key) && !handled.has(sel.key) && now - sel.since < KW_GREETING_FIRST_MS;
    }
    // auto: só se a conversa ABERTA é de um cliente novo esperando a saudação (outros clientes novos não seguram a
    // resposta: a sugestão não confirmada não trava o envio automático deles).
    return Boolean(sel.key) && isNew(sel.key) && !handled.has(sel.key);
  }

  async function keywordStep(composer, composerSettled, tickStart) {
    kwStatus = null;
    if (!composer.el || !composerSettled || lastAutomationAt >= tickStart) return;
    const now = Date.now();
    const conv = composer.convId || sel.key;
    if (!conv || (sel.since && now - sel.since < OPEN_WAIT_MS)) return; // conversa ainda abrindo
    const on = config.enabled && replies.enabled;

    const messages = readTranscript(composer.el);
    const count = (dir) => messages.filter((m) => m.dir === dir).length;
    if (on) kwStatus = { inbound: count('in'), outbound: count('out'), bot: count('bot'), note: '' };
    const setNote = (note) => kwStatus && (kwStatus.note = note);

    // Turno atual do cliente: as mensagens dele depois da última mensagem sua. Não contam como resposta: a saudação
    // (no modo automático ela sai antes de você abrir a conversa) e o robô (o cliente pode ter contado o problema
    // para o robô antes de ser transferido para você).
    const isGreeting = greetingMatcher(entryName());
    let lastOut = -1;
    messages.forEach((m, i) => m.dir === 'out' && !isGreeting(m.text) && (lastOut = i));
    const turn = messages.slice(lastOut + 1).filter((m) => m.dir === 'in' && normalizeText(m.text));

    let state = kwConvs.get(conv);
    if (!state) kwConvs.set(conv, (state = { seen: new Set(), used: null, snap: new Map() }));
    // Respostas novas ou alteradas (palavras-chave, texto, ativada) desde a última olhada nesta conversa: valem também
    // para as mensagens do cliente que já tinham sido analisadas (ex.: você cadastrou a resposta depois que ele escreveu).
    const sigOf = (r) => JSON.stringify([r.keywords, r.text, r.enabled]);
    const changed = replies.items.filter((r) => state.snap.get(r.id) !== sigOf(r));
    state.snap = new Map(replies.items.map((r) => [r.id, sigOf(r)]));
    const fresh = turn.filter((m) => !state.seen.has(normalizeText(m.text)));
    const seenTurn = turn.filter((m) => state.seen.has(normalizeText(m.text)));
    for (const m of messages) if (m.dir === 'in') state.seen.add(normalizeText(m.text));
    // A sugestão que a extensão escreveu foi enviada (apareceu na conversa como mensagem sua) ou apagada?
    const awaiting = kwAwaiting.get(conv);
    if (awaiting) {
      if (sentLike(messages, awaiting.text) > awaiting.before) {
        kwAwaiting.delete(conv);
        await markReplyUsed(conv, state, awaiting.replyId);
        stat(awaiting.replyId, 'sent');
      } else if (similarText(composerText(composer.el), awaiting.text)) awaiting.goneAt = 0;
      else if (!awaiting.goneAt) awaiting.goneAt = now;
      else if (now - awaiting.goneAt > KW_SENT_WAIT_MS) kwAwaiting.delete(conv); // apagada: não conta como usada
    }
    const inBox = kwAwaiting.get(conv);
    const waitingYou = inBox && (!inBox.goneAt || now - inBox.goneAt < KW_GONE_MS) ? inBox : null;

    if (!on) return void kwPending.delete(conv); // desligado: só anota, para não responder depois ao que chegou desligado

    const queued = kwPending.get(conv);
    if (queued && now - queued.at > KW_PENDING_MS) kwPending.delete(conv); // velha demais: descarta

    const used = await usedReplies(conv, state);
    const blocked = blockedReplies(replies.items, used, now); // já enviadas (e que ainda não podem repetir)
    if (waitingYou) blocked.add(waitingYou.replyId); // está na caixa esperando você
    const position = new Map(replies.items.map((r, i) => [r.id, i]));
    const positionOf = (id) => position.get(id);
    if ((fresh.length || (seenTurn.length && changed.length)) && !kwPending.has(conv)) {
      const onlyChanged = { ...replies, items: changed };
      const best = rankMatches(
        [
          ...fresh.flatMap((m) => matchReplies(m.text, replies, { skipIds: blocked })),
          ...seenTurn.flatMap((m) => matchReplies(m.text, onlyChanged, { skipIds: blocked })),
        ],
        positionOf,
      )[0];
      if (best) {
        kwPending.set(conv, { replyId: best.reply.id, keyword: best.keyword, at: now, before: sentLike(messages, renderReply(best.reply)) });
      }
    }

    const pending = kwPending.get(conv);
    if (!pending) {
      if (waitingYou) return setNote(`resposta de “${waitingYou.keyword}” na caixa de mensagem, esperando você enviar`);
      if (!turn.length) return setNote('o cliente ainda não escreveu depois da sua última resposta');
      const hit = rankMatches(turn.flatMap((m) => matchReplies(m.text, replies)), positionOf)[0];
      if (hit && blocked.has(hit.reply.id)) {
        const rep = hit.reply.repeatMin;
        return setNote(
          rep == null
            ? `a resposta de “${hit.keyword}” já foi enviada nesta conversa`
            : `a resposta de “${hit.keyword}” foi enviada há pouco; pode repetir a partir das ${clock((used.get(hit.reply.id) || 0) + rep * 60_000)}`,
        );
      }
      return setNote('nenhuma palavra-chave ativa nas mensagens do cliente desde a sua última resposta');
    }
    const ready = `resposta de “${pending.keyword}” pronta`;
    if (greetingFirst(now)) return setNote(`${ready}, esperando a saudação deste cliente`);
    if (composerText(composer.el).trim()) return setNote(`${ready}, esperando a caixa de mensagem ficar vazia`);
    if (now - lastUserActivity < KW_IDLE_MS) return setNote(`${ready}, esperando você parar de digitar`);

    kwPending.delete(conv);
    const reply = replies.items.find((r) => r.id === pending.replyId && r.enabled !== false);
    if (!reply || blocked.has(reply.id)) return; // desativada/apagada/enviada nesse meio-tempo
    const customer = firstName(entryName());
    const text = renderReply(reply);
    if (!text) return;
    if (sentLike(messages, text) > pending.before) {
      // Enquanto a resposta esperava a caixa ficar vazia, você mesmo mandou esse texto: não escreve de novo.
      await markReplyUsed(conv, state, reply.id);
      return setNote(`a resposta de “${pending.keyword}” já foi enviada por você`);
    }
    const before = sentLike(messages, text);
    const ok = await insertAndCheck(composer.el, text);
    if (ok) {
      ownSuggestions.set(composer.el, text);
      kwAwaiting.set(conv, { replyId: reply.id, keyword: pending.keyword, text, before, goneAt: 0 });
      stat(reply.id, 'suggested');
    }
    setNote(ok ? `resposta de “${pending.keyword}” escrita na caixa de mensagem` : 'não consegui escrever a resposta na caixa de mensagem');
    log(
      ok
        ? { mode: 'keyword', ok, action: 'sugerida', customer, keyword: pending.keyword, text }
        : { mode: 'keyword', ok, customer, keyword: pending.keyword, error: 'não consegui escrever a resposta na caixa de mensagem' },
    );
  }

  /** Texto da resposta com {cliente}, {saudacao} e {agente} trocados. */
  function renderReply(reply) {
    return renderTemplate(reply.text, { customerName: firstName(entryName()), agentName: String(config.agentName || '').trim(), date: new Date() });
  }

  // ------------------------------------------------------------ laço principal

  async function tick() {
    const now = Date.now();
    const docs = frameDocs();
    lastDocs = docs;
    hookFrames(docs);
    const list = findList(docs);
    const entries = list ? keyCards(list.cards) : [];
    lastEntries = entries;
    if (!list) listSince = 0;
    else if (!listSince) listSince = now;

    const active = config.enabled;
    trackCards(entries, now, active, Boolean(list));

    const selected = entries.filter((e) => isSelected(e.card));
    if (selected.length === 1) setCurrent(selected[0].key);
    const composer = pickComposer(docs);
    const composerSettled = Boolean(composer.el) && composer.el === lastComposerEl; // a mesma caixa há pelo menos 1 volta
    lastComposerEl = composer.el;
    visibleConv = composer.convId || docs.map((d) => d.conv).find(Boolean) || null;

    report({
      list: Boolean(list),
      cards: entries.length,
      composer: composer.reason,
      send: Boolean(composer.send),
      selection: selected.length === 1,
      note,
      ...(kwStatus ? { inbound: kwStatus.inbound, outbound: kwStatus.outbound, bot: kwStatus.bot, kwNote: kwStatus.note } : {}),
    });
    if (active && list) {
      if (config.mode === 'write') await writeMode(entries, composer, selected.length > 0, composerSettled);
      else if (config.mode === 'auto') await autoMode(entries, composer);
    }
    // Depois da saudação; se ela mexeu na tela nesta volta, a resposta por palavra-chave espera a próxima.
    await keywordStep(composer, composerSettled, now);
  }

  async function loop() {
    if (globalThis.__saudacaoTela !== INSTANCE || !chrome.runtime?.id) stopped = true;
    if (stopped) return;
    try {
      if (!busy) await tick();
    } catch (e) {
      if (/context invalidated/i.test(String(e?.message))) stopped = true;
      else console.warn('[saudação]', e);
    }
    if (!stopped) setTimeout(loop, TICK_MS);
  }

  Promise.all([loadConfig(), loadReplies()]).then(loop, loop);
})();
