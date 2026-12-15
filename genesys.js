// Modos "pela tela" no Espaço de trabalho de agente do Genesys Cloud:
//   write = quando você abre a conversa de um cliente novo, a saudação aparece escrita (você envia)
//   auto  = quando um cliente novo cai, abre a conversa, envia a saudação e volta para onde você estava
// Roda em todos os frames das páginas do Genesys. Os seletores em SCREEN são ajustados com a captura da tela.
(() => {
  if (/^(login|api|streaming)\./i.test(location.hostname)) return;
  const INSTANCE = Math.random().toString(36).slice(2);
  globalThis.__saudacaoTela = INSTANCE; // uma nova injeção (ex.: extensão atualizada) desliga a anterior

  const { DEFAULT_CONFIG, renderTemplate, firstName, usesAgentName } = globalThis.SaudacaoLib;

  // ------------------------------------------------------------ como reconhecer a tela
  const SCREEN = {
    // Seletores CSS exatos, quando conhecidos (vazio = detecção automática).
    list: '',
    card: '',
    composer: '',
    sendButton: '',
    // Detecção automática
    listHeader: /^(conversas|conversations|interações|interactions)$/i,
    composerHint: /mensagem|message|responder|reply|digite|type|escreva|write|compose|resposta/i,
    composerAvoid: /procurar|pesquisar|buscar|search|filtr|filter|nota|note|anota|assunto|subject/i,
    sendLabel: /^(enviar|send)( mensagem| message)?$/i,
    itemRoles: /^(option|listitem|tab|treeitem|row|button|link|gridcell)$/i,
    conversationAttr: /conversation|interaction|conversa|intera/i,
  };

  const TICK_MS = 1000;
  const SETTLE_MS = 6000; // cards que aparecem enquanto a lista carrega são atendimentos que já existiam
  const IDLE_MS = 2500; // o modo automático só age depois de você ficar esse tempo sem digitar/clicar
  const OPEN_WAIT_MS = 1200; // modo escrever: espera a conversa terminar de abrir
  const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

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

  // ------------------------------------------------------------ DOM (inclui shadow DOM aberto)

  function parentOf(el) {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode();
    return root instanceof ShadowRoot ? root.host : null;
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

  // ------------------------------------------------------------ caixa de mensagem e botão Enviar

  function isEditable(el) {
    if (el.tagName === 'TEXTAREA') return !el.disabled && !el.readOnly;
    return el.hasAttribute('contenteditable') && el.isContentEditable;
  }

  const composerText = (el) => (el.tagName === 'TEXTAREA' ? el.value : (el.innerText || '').replace(/​/g, ''));

  const isButtonLike = (el) =>
    el.tagName === 'BUTTON' ||
    el.getAttribute('role') === 'button' ||
    el.tagName === 'GUX-BUTTON' ||
    (el.tagName === 'INPUT' && /^(submit|button)$/i.test(el.type));

  const buttonLabel = (b) => (b.getAttribute('aria-label') || b.getAttribute('title') || b.innerText || b.value || '').trim();

  function findSendButton(composer) {
    let node = composer;
    for (let depth = 0; depth < 7; depth++) {
      node = parentOf(node);
      if (!node) return null;
      const match = deepElements(node).find(
        (b) =>
          isButtonLike(b) &&
          isVisible(b) &&
          (SCREEN.sendButton ? b.matches(SCREEN.sendButton) : SCREEN.sendLabel.test(buttonLabel(b))),
      );
      if (match) return match;
    }
    return null;
  }

  /** A caixa de mensagem da conversa aberta. Se houver mais de uma candidata igualmente boa, não arrisca. */
  function pickComposer() {
    const all = SCREEN.composer ? deepQuery(SCREEN.composer) : deepElements(document).filter(isEditable);
    const scored = all
      .filter(isVisible)
      .filter((el) => SCREEN.composer || !SCREEN.composerAvoid.test(labelOf(el)))
      .map((el) => {
        const send = findSendButton(el);
        let score = SCREEN.composer ? 10 : 0;
        if (SCREEN.composerHint.test(labelOf(el))) score += 3;
        if (send) score += 3;
        if (el.getBoundingClientRect().left > window.innerWidth * 0.3) score += 1;
        return { el, send, score };
      })
      .filter((c) => c.score >= 4)
      .sort((a, b) => b.score - a.score);
    if (!scored.length) return { el: null, send: null, reason: 'none' };
    if (scored.length > 1 && scored[1].score === scored[0].score) return { el: null, send: null, reason: 'ambiguous' };
    return { ...scored[0], reason: 'ok' };
  }

  function insertText(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA') {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, text);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    const doc = el.ownerDocument;
    const range = doc.createRange();
    range.selectNodeContents(el);
    const selection = doc.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    const ok = doc.execCommand('insertText', false, text);
    if (!ok || !composerText(el).includes(text.slice(0, 12))) {
      el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }));
    }
  }

  function clickEl(el) {
    const opts = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', opts));
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    el.dispatchEvent(new PointerEvent('pointerup', opts));
    el.dispatchEvent(new MouseEvent('mouseup', opts));
    el.click();
  }

  function pressEnter(el) {
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
  }

  // ------------------------------------------------------------ lista de conversas (cards)

  function cardsIn(container) {
    if (SCREEN.card) return deepQuery(SCREEN.card, container).filter(isVisible);
    const items = deepElements(container).filter(
      (el) => (el.tagName === 'LI' || SCREEN.itemRoles.test(el.getAttribute('role') || '')) && isVisible(el),
    );
    const outer = items.filter((el) => !items.some((o) => o !== el && o.contains(el)));
    return outer.filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width >= 120 && r.height >= 28 && r.height <= 220 && deepText(el).length > 0;
    });
  }

  function findList() {
    if (SCREEN.list) {
      const container = deepQuery(SCREEN.list).find(isVisible);
      return container ? { container, cards: cardsIn(container) } : null;
    }
    if (SCREEN.card) return { container: document.body, cards: cardsIn(document) };
    const header = deepElements(document).find(
      (el) => el.childElementCount === 0 && SCREEN.listHeader.test((el.textContent || '').trim()) && isVisible(el),
    );
    if (!header) return null;
    let node = header;
    for (let i = 0; i < 6; i++) {
      const parent = parentOf(node);
      if (!parent || parent.getBoundingClientRect().width > window.innerWidth * 0.5) break;
      node = parent;
      const cards = cardsIn(node);
      if (cards.length) return { container: node, cards };
    }
    return { container: node, cards: [] }; // lista vazia (nenhum cliente agora)
  }

  function uuidsIn(card) {
    const preferred = [];
    const others = [];
    for (const el of [card, ...deepElements(card)].slice(0, 300)) {
      for (const attr of el.attributes) {
        for (const m of attr.value.match(UUID) || []) {
          const id = m.toLowerCase();
          (SCREEN.conversationAttr.test(attr.name) || SCREEN.conversationAttr.test(attr.value) ? preferred : others).push(id);
        }
      }
    }
    return { preferred, others };
  }

  function cardName(card) {
    return (
      deepText(card)
        .split('\n')
        .map((s) => s.trim())
        .find((line) => /\p{L}{2,}/u.test(line) && !/^\d{1,2}:\d{2}/.test(line)) || ''
    );
  }

  /** Dá a cada card uma chave estável: ID da conversa (UUID) quando existe, senão o nome do contato. */
  function keyCards(cards) {
    const found = cards.map((card) => ({ card, ...uuidsIn(card), name: cardName(card) }));
    const counts = new Map();
    for (const f of found) for (const id of new Set(f.others)) counts.set(id, (counts.get(id) || 0) + 1);
    return found
      .map((f) => {
        const unique = cards.length > 1 ? f.others.find((id) => counts.get(id) === 1) : null;
        const key = f.preferred[0] || unique || (f.name ? `nome:${f.name.toLowerCase()}` : null);
        return { card: f.card, key, name: f.name };
      })
      .filter((e) => e.key);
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

  // ------------------------------------------------------------ estado

  let config = { ...DEFAULT_CONFIG };
  let enabledAt = 0;
  let stopped = false;
  let busy = false;
  let listSeenAt = 0;
  let lastEntries = [];
  let currentKey = null;
  let currentSince = 0;
  let lastUserActivity = 0;
  let note = '';
  const known = new Map(); // chave -> { firstSeen, old, name }
  const oldNames = new Set();
  const handled = new Set();

  async function loadConfig() {
    const r = await chrome.storage.local.get(['config', 'enabledAt']);
    config = { ...DEFAULT_CONFIG, ...(r.config || {}) };
    enabledAt = r.enabledAt || 0;
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.config || changes.enabledAt)) loadConfig().catch(() => {});
  });

  for (const type of ['keydown', 'mousedown', 'pointerdown', 'input', 'paste']) {
    window.addEventListener(type, (e) => { if (e.isTrusted) lastUserActivity = Date.now(); }, true);
  }
  window.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return;
      const path = e.composedPath();
      const entry = lastEntries.find((en) => path.includes(en.card));
      if (entry) setCurrent(entry.key);
    },
    true,
  );

  function setCurrent(key) {
    if (key === currentKey) return;
    currentKey = key;
    currentSince = Date.now();
  }

  const handledKey = (key) => `s:${key}`;

  async function isHandled(key) {
    if (handled.has(key)) return true;
    const r = await chrome.storage.local.get(handledKey(key));
    if (r[handledKey(key)]) handled.add(key);
    return handled.has(key);
  }

  async function markHandled(key) {
    handled.add(key);
    await chrome.storage.local.set({ [handledKey(key)]: Date.now() });
  }

  async function unmarkHandled(key) {
    handled.delete(key);
    await chrome.storage.local.remove(handledKey(key));
  }

  /** Cliente novo = card que apareceu depois que a lista carregou e depois que você ligou a extensão. */
  function isNew(key) {
    const info = known.get(key);
    if (!info || info.old || info.firstSeen < enabledAt) return false;
    return !(info.name && oldNames.has(info.name.toLowerCase()));
  }

  function freshEntry(key) {
    const list = findList();
    return list ? keyCards(list.cards).find((e) => e.key === key) || null : null;
  }

  const buildMessage = (entry) =>
    renderTemplate(config.template, {
      customerName: firstName(entry?.name),
      agentName: String(config.agentName || '').trim(),
      date: new Date(),
    });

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

  async function writeMode(entries, composer, selectionKnown) {
    const key = currentKey;
    if (!key || Date.now() - currentSince < OPEN_WAIT_MS) return;
    if (!isNew(key) || (await isHandled(key))) return;
    const entry = entries.find((e) => e.key === key);
    if (selectionKnown && !(entry && isSelected(entry.card))) return; // a conversa ainda não abriu
    if (!composer.el) return;
    if (composerText(composer.el).trim()) {
      await markHandled(key); // você já começou a escrever: não mexe
      return;
    }
    const text = buildMessage(entry);
    if (!text) return;
    await markHandled(key);
    insertText(composer.el, text);
    log({ ok: true, action: 'escrita', customer: firstName(entry?.name), text });
  }

  async function autoMode(entries, composer) {
    const pending = [];
    for (const e of entries) if (isNew(e.key) && !(await isHandled(e.key))) pending.push(e);
    if (!pending.length) {
      note = '';
      return;
    }
    const target = pending[0];
    if (target.key === currentKey && composer.el && composerText(composer.el).trim()) {
      await markHandled(target.key); // você já abriu e está escrevendo para esse cliente
      return;
    }
    if (Date.now() - known.get(target.key).firstSeen < Math.max(Number(config.delaySec) || 0, 0) * 1000) return;
    if (usesAgentName(config.template) && !String(config.agentName || '').trim()) {
      note = 'preencha "Seu nome" na extensão para eu poder enviar';
      return;
    }
    if (Date.now() - lastUserActivity < IDLE_MS) {
      note = 'esperando você parar de digitar ou clicar';
      return;
    }
    if (composer.el && currentKey !== target.key && composerText(composer.el).trim()) {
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
    const previousKey = currentKey !== target.key ? currentKey : null;
    const customer = firstName(target.name);
    const goBack = () => {
      const previous = previousKey && freshEntry(previousKey);
      if (previous && !interrupted()) {
        clickEl(previous.card);
        setCurrent(previous.key);
      }
    };
    const fail = async (error, { back = true } = {}) => {
      log({ ok: false, customer, error });
      if (back) goBack();
    };

    await markHandled(target.key); // marca antes: nunca age duas vezes no mesmo cliente
    clickEl(target.card);
    const opened = await waitFor(() => {
      const e = freshEntry(target.key);
      return e && isSelected(e.card);
    }, 5000);
    if (!opened) return fail('não consegui confirmar que a conversa abriu');
    setCurrent(target.key);
    await sleep(500);
    if (interrupted()) {
      await unmarkHandled(target.key); // você mexeu na tela: tenta de novo depois
      return;
    }

    let composer = null;
    let lastReason = 'none';
    await waitFor(() => {
      const c = pickComposer();
      lastReason = c.reason;
      composer = c.el ? c : null;
      return composer;
    }, 4000);
    if (!composer) {
      return fail(lastReason === 'ambiguous' ? 'achei mais de uma caixa de mensagem e não arrisquei' : 'não achei a caixa de mensagem');
    }
    if (composerText(composer.el).trim()) return fail('a caixa de mensagem já tinha texto; não mexi');

    const text = buildMessage(target);
    insertText(composer.el, text);
    await sleep(350);
    if (interrupted()) {
      log({ ok: true, action: 'escrita', customer, text, error: 'você mexeu na tela; a mensagem ficou escrita para você enviar' });
      return;
    }
    const send = composer.send || findSendButton(composer.el);
    if (send) clickEl(send);
    else pressEnter(composer.el);
    const sent = await waitFor(() => !composer.el.isConnected || !composerText(composer.el).trim(), 4000);
    if (!sent) return fail('escrevi a mensagem mas não consegui enviar; ela ficou na caixa', { back: false });

    log({ ok: true, action: 'enviada', customer, text });
    await sleep(300);
    goBack();
  }

  // ------------------------------------------------------------ laço principal

  async function tick() {
    const now = Date.now();
    const list = findList();
    const entries = list ? keyCards(list.cards) : [];
    lastEntries = entries;
    if (list && !listSeenAt) listSeenAt = now;

    const active = config.enabled && config.mode !== 'api';
    for (const e of entries) {
      if (known.has(e.key)) continue;
      const old = !active || now - listSeenAt < SETTLE_MS;
      known.set(e.key, { firstSeen: now, old, name: e.name });
      if (old && e.name) oldNames.add(e.name.toLowerCase());
    }

    const selected = entries.filter((e) => isSelected(e.card));
    if (selected.length === 1) setCurrent(selected[0].key);
    const composer = pickComposer();

    if (list || composer.el || composer.reason === 'ambiguous') {
      report({
        list: Boolean(list),
        cards: entries.length,
        composer: composer.reason,
        send: Boolean(composer.send),
        selection: selected.length === 1,
        note,
      });
    }
    if (!active || !list) return;
    if (config.mode === 'write') await writeMode(entries, composer, selected.length > 0);
    else if (config.mode === 'auto') await autoMode(entries, composer);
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

  loadConfig().then(loop, loop);
})();
