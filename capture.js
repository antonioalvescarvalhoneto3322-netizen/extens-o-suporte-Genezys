// Diagnóstico: captura a ESTRUTURA da tela do Genesys (tags, classes, rótulos de botões, caixas de texto, posição e
// tamanho de cada parte), sem o conteúdo das conversas, e junta tudo num .zip:
//   resumo.txt     regiões da tela, elementos numerados (posição/tamanho), áreas com rolagem e possíveis problemas de layout
//   estrutura.txt  a árvore completa de todos os frames (inclusive o que está fora da área visível)
//   mapa.png       desenho da tela em caixas numeradas (os números são os do resumo) — sem nenhum texto da tela
//   tela.png       print real da parte visível (só se a pessoa marcar a opção; contém dados de clientes)
// Serve para ajustar a versão que funciona pela tela e para entender a organização da interface.

export const GENESYS_HOST = /(^|\.)(mypurecloud\.(com|ie|de|jp|com\.au)|pure\.cloud)$/i;

/** Roda dentro de cada frame da aba do Genesys. Precisa ser autocontida (é serializada pelo Chrome). */
export function captureFrame() {
  const MAX_NODES = 20000;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE', 'BASE']);
  const KEEP = new Set([
    'role', 'type', 'name', 'placeholder', 'contenteditable', 'title', 'for', 'tabindex',
    'disabled', 'readonly', 'slot', 'part', 'value-type', 'autocomplete',
  ]);
  const TEXT_TAGS = new Set(['button', 'label', 'legend', 'summary']);
  const PERSON_LABEL = new Set(['aria-label', 'title', 'alt', 'aria-description']);
  const isAvatar = (el) => {
    for (let node = el, i = 0; node && i < 6; i++) {
      const id = `${node.tagName || ''} ${node.getAttribute?.('data-automation-id') || ''} ${node.getAttribute?.('class') || ''}`;
      if (/avatar/i.test(id)) return true;
      node = node.parentElement || node.getRootNode?.().host || null;
    }
    return false;
  };
  const TEXT_ROLES = new Set(['button', 'menuitem', 'switch', 'checkbox']);

  // Remove dados pessoais: IDs, e-mails, telefones e nomes próprios ("Maria Silva", "João da Costa").
  const redact = (s) =>
    String(s)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
      .replace(/\+?\d[\d\s().-]{5,}\d/g, '<número>')
      .replace(/(?<!\p{L})\p{Lu}[\p{Ll}'’]+(?:\s+(?:(?:da|de|do|das|dos|e)\s+)?\p{Lu}[\p{Ll}'’]+)+/gu, '<nome>')
      .replace(/\s+/g, ' ')
      .trim();
  const short = (s, n) => {
    const r = redact(s);
    return r.length > n ? `${r.slice(0, n)}…` : r;
  };

  const lines = [];
  let count = 0;

  // Posição do frame dentro da página (para tudo ficar nas mesmas coordenadas da aba).
  let ox = 0;
  let oy = 0;
  let offsetKnown = true;
  let frameVisible = true;
  try {
    for (let w = window; w !== w.top; w = w.parent) {
      const fe = w.frameElement;
      if (!fe) throw new Error('cross-origin');
      if (fe.getClientRects().length === 0) frameVisible = false;
      const r = fe.getBoundingClientRect();
      ox += r.left + fe.clientLeft;
      oy += r.top + fe.clientTop;
    }
  } catch {
    offsetKnown = false;
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + ox), y: Math.round(r.top + oy), w: Math.round(r.width), h: Math.round(r.height), r };
  };
  const onScreen = (r) => r.width > 0 && r.height > 0 && r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh;

  // Elementos que ganham número no resumo/mapa.
  const REGION_TAGS = new Set(['header', 'nav', 'main', 'aside', 'footer', 'form', 'dialog']);
  const REGION_ROLES = new Set([
    'banner', 'navigation', 'main', 'complementary', 'contentinfo', 'region', 'search', 'form', 'dialog', 'alertdialog',
    'list', 'listbox', 'tablist', 'tabpanel', 'toolbar', 'menu', 'menubar', 'tree', 'grid', 'log', 'feed',
  ]);
  const MAX_ITEMS = 500;
  const items = [];
  const scrollAreas = [];
  const problems = [];
  let offscreen = 0;

  function labelOf(el, tag) {
    const aid = el.getAttribute('data-automation-id');
    if (aid) return short(aid, 50);
    for (const n of ['aria-label', 'placeholder', 'title', 'name']) {
      const v = el.getAttribute(n);
      if (v && v.trim()) return PERSON_LABEL.has(n) && (v.includes('|') || isAvatar(el)) ? '<nome>' : short(v, 40);
    }
    if (tag === 'button' || el.getAttribute('role') === 'button' || el.getAttribute('role') === 'menuitem' || tag === 'a') {
      const t = short(el.textContent || '', 30);
      if (t) return `“${t}”`;
    }
    const cls = (el.getAttribute('class') || '').trim().split(/\s+/)[0];
    return tag + (el.id ? `#${short(el.id, 30)}` : cls ? `.${short(cls, 40)}` : '');
  }

  function kindOf(el, tag) {
    const role = el.getAttribute('role') || '';
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (tag === 'iframe') return 'frame';
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'campo';
    if (tag === 'textarea' || tag === 'select' || role === 'textbox' || role === 'combobox' || role === 'searchbox') return 'campo';
    if (tag === 'input') {
      if (type === 'hidden') return '';
      return ['checkbox', 'radio', 'range', 'color'].includes(type) ? 'opção' : ['button', 'submit', 'reset'].includes(type) ? 'botão' : 'campo';
    }
    if (role === 'menuitem' || role === 'tab' || role === 'option') return 'item';
    if (role === 'checkbox' || role === 'switch' || role === 'radio') return 'opção';
    if (tag === 'button' || role === 'button' || (tag === 'a' && el.hasAttribute('href'))) return 'botão';
    if (REGION_TAGS.has(tag) || REGION_ROLES.has(role)) return 'região';
    // Blocos grandes que o próprio Genesys identifica (lista de interações, histórico, editor…).
    if (el.hasAttribute('data-automation-id') && !el.isContentEditable) {
      const r = el.getBoundingClientRect();
      if (r.width * r.height >= 20000) return 'região';
    }
    return '';
  }

  function inspect(el, tag) {
    const b = box(el);
    const visible = onScreen(b.r);
    let note = visible ? ` @${b.x},${b.y} ${b.w}x${b.h}` : b.r.width || b.r.height ? ' (fora da área visível)' : '';
    if (!visible && (b.r.width || b.r.height)) offscreen++;

    // Áreas com rolagem: mostram onde existe conteúdo escondido (lista de conversas, histórico de mensagens…).
    if (visible && tag !== 'html' && tag !== 'body' && tag !== 'textarea') {
      const st = getComputedStyle(el);
      const sy = /(auto|scroll)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 4;
      const sx = /(auto|scroll)/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 4;
      if (sy || sx) {
        const area = {
          label: labelOf(el, tag), x: b.x, y: b.y, w: b.w, h: b.h,
          info: `${sy ? `vertical: mostra ${el.clientHeight}px de ${el.scrollHeight}px (rolado ${Math.round(el.scrollTop)}px)` : ''}${sy && sx ? ' · ' : ''}${sx ? `horizontal: mostra ${el.clientWidth}px de ${el.scrollWidth}px` : ''}`,
        };
        scrollAreas.push(area);
        note += ` {ROLA ${sy ? '↕' : ''}${sx ? '↔' : ''} ${el.scrollWidth}x${el.scrollHeight}}`;
        if (items.length < MAX_ITEMS) items.push({ kind: 'rolagem', ...area, depth: depthOf(el) });
      }
      // Texto cortado num botão/rótulo (ex.: "Transfer…").
      if ((tag === 'button' || tag === 'label' || el.getAttribute('role') === 'button') && el.scrollWidth > el.clientWidth + 2 && /hidden|clip/.test(st.overflowX) && el.clientWidth > 0) {
        problems.push(`texto cortado em ${labelOf(el, tag)} @${b.x},${b.y} (precisa de ${el.scrollWidth}px, tem ${el.clientWidth}px)`);
      }
    }

    const kind = kindOf(el, tag);
    if (kind && visible && items.length < MAX_ITEMS) {
      if (kind !== 'região' || b.w * b.h >= 4000) items.push({ kind, label: labelOf(el, tag), x: b.x, y: b.y, w: b.w, h: b.h, depth: depthOf(el), el });
      if (kind !== 'região' && kind !== 'frame') {
        if (b.r.right > vw + 1 || b.r.bottom > vh + 1) problems.push(`${kind} ${labelOf(el, tag)} passa da borda da tela @${b.x},${b.y} ${b.w}x${b.h}`);
        if (b.w < 12 || b.h < 12) problems.push(`${kind} ${labelOf(el, tag)} muito pequeno (${b.w}x${b.h}) @${b.x},${b.y}`);
      }
    }
    return note;
  }

  function depthOf(el) {
    let d = 0;
    for (let n = el; n; n = n.parentElement || n.getRootNode?.().host || null) d++;
    return d;
  }

  function describe(el) {
    const tag = el.tagName.toLowerCase();
    let out = tag;
    if (el.id) out += `#${short(el.id, 60)}`;
    const cls = el.getAttribute('class') || '';
    if (cls.trim()) out += `.${cls.trim().split(/\s+/).slice(0, 10).map((c) => short(c, 50)).join('.')}`;

    const attrs = [];
    for (const a of el.attributes) {
      const n = a.name;
      if (n === 'id' || n === 'class' || n === 'style') continue;
      if (KEEP.has(n) || n.startsWith('data-') || n.startsWith('aria-')) {
        // Rótulos de foto/avatar trazem o nome completo do cliente, às vezes em minúsculas ("maria silva | (11) …"),
        // que o filtro de nomes próprios não pega: troca o rótulo inteiro.
        const personal = PERSON_LABEL.has(n) && (a.value.includes('|') || isAvatar(el));
        attrs.push(a.value === '' ? n : `${n}="${personal ? '<nome>' : short(a.value, 50)}"`);
      } else if (n === 'src' || n === 'href' || n === 'action') {
        try {
          const u = new URL(a.value, location.href);
          attrs.push(`${n}="${redact(u.protocol.startsWith('http') ? u.origin + u.pathname : u.protocol)}"`);
        } catch {}
      }
    }
    if (attrs.length) out += ` [${attrs.join(' ')}]`;

    const flags = [];
    const inputType = (el.getAttribute('type') || 'text').toLowerCase();
    if (el.isContentEditable || tag === 'textarea' || (tag === 'input' && !['hidden', 'checkbox', 'radio', 'button', 'submit', 'file', 'range', 'color'].includes(inputType))) {
      flags.push('EDITÁVEL');
    }
    if (tag === 'button' || el.getAttribute('role') === 'button') flags.push('BOTÃO');
    if (tag === 'iframe') flags.push('IFRAME');
    if (el.shadowRoot) flags.push('SHADOW');
    if (document.activeElement === el) flags.push('FOCO');
    if (el.getClientRects().length === 0) flags.push('oculto');

    if (TEXT_TAGS.has(tag) || TEXT_ROLES.has(el.getAttribute('role'))) {
      const text = short(el.textContent || '', 30);
      if (text) out += ` “${text}”`;
    }
    return (flags.length ? `{${flags.join(',')}} ` : '') + out;
  }

  function walk(root, depth) {
    for (const el of root.children) {
      if (count >= MAX_NODES) return;
      if (SKIP.has(el.tagName.toUpperCase())) continue;
      count++;
      lines.push(' '.repeat(depth) + describe(el) + inspect(el, el.tagName.toLowerCase()));
      if (el.tagName.toLowerCase() === 'svg') continue;
      if (el.shadowRoot) {
        lines.push(`${' '.repeat(depth + 1)}#shadow-root`);
        walk(el.shadowRoot, depth + 2);
      }
      walk(el, depth + 1);
    }
  }

  if (document.body) walk(document.body, 0);

  // Botões/campos/itens sobrepostos (um em cima do outro sem estar um dentro do outro): sinal de layout quebrado.
  const clickable = items.filter((i) => i.el && ['botão', 'campo', 'opção', 'item'].includes(i.kind));
  for (let a = 0; a < clickable.length && problems.length < 60; a++) {
    for (let b = a + 1; b < clickable.length; b++) {
      const p = clickable[a];
      const q = clickable[b];
      if (p.el.contains(q.el) || q.el.contains(p.el)) continue;
      const ix = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x);
      const iy = Math.min(p.y + p.h, q.y + q.h) - Math.max(p.y, q.y);
      if (ix > 4 && iy > 4 && ix * iy > 0.25 * Math.min(p.w * p.h, q.w * q.h)) {
        problems.push(`sobreposição: ${p.kind} ${p.label} @${p.x},${p.y} e ${q.kind} ${q.label} @${q.x},${q.y}`);
      }
    }
  }
  for (const i of items) delete i.el;

  const doc = document.documentElement;
  return {
    url: redact(location.origin + location.pathname) + (location.hash ? short(location.hash, 120) : ''),
    title: short(document.title || '', 60),
    nodes: count,
    truncated: count >= MAX_NODES,
    tree: lines.join('\n'),
    top: window === window.top,
    visible: frameVisible,
    offsetKnown,
    viewport: { x: Math.round(ox), y: Math.round(oy), w: vw, h: vh, dpr: window.devicePixelRatio || 1 },
    page: { w: doc.scrollWidth, h: doc.scrollHeight, scrollX: Math.round(window.scrollX), scrollY: Math.round(window.scrollY) },
    items,
    scrollAreas,
    problems,
    offscreen,
  };
}

export async function findGenesysTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isGenesys = (tab) => {
    try {
      return GENESYS_HOST.test(new URL(tab.url).hostname);
    } catch {
      return false;
    }
  };
  if (active && isGenesys(active)) return active;
  const all = await chrome.tabs.query({});
  return all.find(isGenesys) || null;
}

/**
 * Estado da própria extensão (sem textos de mensagens nem nomes): o que ela está vendo na tela e o que fez por último.
 * Ajuda a entender por que algo não aconteceu.
 */
async function extensionState() {
  try {
    const [{ config = {}, replies, log = [] }, { screen = null }] = await Promise.all([
      chrome.storage.local.get(['config', 'replies', 'log']),
      chrome.storage.session.get('screen'),
    ]);
    const all = await chrome.storage.local.get(null);
    const items = replies?.items || [];
    const lines = [
      '',
      '----- Estado da extensão',
      `Ligada: ${config.enabled !== false ? 'sim' : 'não'} · modo: ${config.mode || '?'} · "Seu nome" preenchido: ${config.agentName ? 'sim' : 'não'}`,
      `Respostas por palavra-chave: ${replies?.enabled === false ? 'DESLIGADAS' : 'ligadas'} · ${items.filter((i) => i.enabled !== false).length} ativas de ${items.length} · respostas já enviadas (conversa+resposta): ${Object.keys(all).filter((k) => k.startsWith('k:')).length}`,
    ];
    if (!screen) lines.push('Tela: nenhum aviso do Genesys (a aba está aberta? foi recarregada depois de atualizar a extensão?)');
    else {
      const age = Math.round((Date.now() - screen.at) / 1000);
      lines.push(
        `Tela (há ${age}s): lista ${screen.list ? `ok, ${screen.cards} conversas` : 'não encontrada'} · caixa de mensagem: ${screen.composer} · botão Enviar: ${screen.send ? 'sim' : 'não'}${screen.note ? ` · ${screen.note}` : ''}`,
        typeof screen.inbound === 'number'
          ? `Conversa aberta: ${screen.inbound} do cliente · ${screen.outbound ?? '?'} suas · ${screen.bot ?? 0} do robô · agora: ${screen.kwNote || '(sem aviso)'}`
          : 'Conversa aberta: mensagens não lidas (caixa de mensagem não encontrada, ou a conversa ainda abrindo)',
      );
    }
    lines.push(
      'Últimas ações (sem texto): ' +
        (log
          .slice(0, 8)
          .map((e) => `${new Date(e.at).toLocaleTimeString('pt-BR')} ${e.ok ? e.action || 'ok' : 'falhou'}${e.keyword ? ` “${e.keyword}”` : ''}${e.error ? ` (${e.error})` : ''}`)
          .join(' | ') || 'nenhuma'),
    );
    return lines;
  } catch (e) {
    return ['', `----- Estado da extensão: não consegui ler (${e.message})`];
  }
}

const KIND_ORDER = ['frame', 'região', 'rolagem', 'campo', 'botão', 'opção', 'item'];

/** Junta os elementos numerados de todos os frames visíveis, na ordem em que aparecem na tela (de cima para baixo). */
function numberedItems(frames) {
  const list = [];
  for (const { frameId, result } of frames) {
    if (!result.visible || !result.offsetKnown) continue;
    for (const it of result.items || []) list.push({ ...it, frameId });
  }
  // Caixas iguais (um elemento que só embrulha outro do mesmo tamanho) aparecem uma vez só.
  const seen = new Set();
  const unique = list.filter((it) => {
    const k = `${it.kind}|${it.frameId}|${it.x},${it.y},${it.w},${it.h}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  list.length = 0;
  list.push(...unique);
  list.sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.y - b.y || a.x - b.x);
  list.forEach((it, i) => (it.n = i + 1));
  return list;
}

/** Captura todos os frames da aba. `label`: descrição opcional do momento (ex.: "menu de transferência aberto"). */
export async function captureTab(tab, { label = '' } = {}) {
  const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: captureFrame });
  const frames = results.filter((r) => r.result).sort((a, b) => a.frameId - b.frameId);
  const when = new Date().toLocaleString('pt-BR');
  const state = await extensionState();
  const items = numberedItems(frames);
  const top = frames.find((f) => f.result.top)?.result || frames[0]?.result;

  const header = [
    `Estrutura da tela do Genesys — ${when}${label ? ` — momento: ${label}` : ''}`,
    `Extensão ${chrome.runtime.getManifest().version} · ${navigator.userAgent}`,
    `Frames capturados: ${frames.length}`,
    'Não contém o texto das conversas. Nomes, números, e-mails e IDs foram trocados por <nome>, <número>, <email> e <id>.',
    'Legenda: {EDITÁVEL} campo de texto · {BOTÃO} botão · {FOCO} elemento com o cursor · {oculto} não visível na tela',
    '         @x,y LxA posição e tamanho em pixels na aba · {ROLA ↕↔ LxA} área com rolagem e o tamanho total do conteúdo',
    ...state,
  ];
  const body = frames.map(({ frameId, result }) =>
    [
      '',
      `===== FRAME ${frameId}${frameId === 0 ? ' (principal)' : ''} — ${result.url} — “${result.title}” — ${result.nodes} elementos${result.truncated ? ' (cortado)' : ''}${result.visible ? '' : ' — frame escondido'}`,
      result.tree,
    ].join('\n'),
  );

  const fmt = (it) => `${String(it.n).padStart(3)}. ${it.kind.padEnd(7)} ${it.label}  @${it.x},${it.y} ${it.w}x${it.h}${it.frameId ? `  (frame ${it.frameId})` : ''}`;
  const resumo = [
    `Resumo da tela do Genesys — ${when}${label ? ` — momento: ${label}` : ''}`,
    `Extensão ${chrome.runtime.getManifest().version}`,
    top ? `Janela: ${top.viewport.w}x${top.viewport.h} px (zoom/escala ${top.viewport.dpr}) · página inteira: ${top.page.w}x${top.page.h} px` : '',
    'Sem texto das conversas. Os números abaixo são os mesmos das caixas do mapa.png.',
    '',
    '----- Frames (partes da tela)',
    ...frames.map(({ frameId, result: r }) =>
      `frame ${frameId}${r.top ? ' (principal)' : ''}: ${r.url} · ${r.visible ? (r.offsetKnown ? `@${r.viewport.x},${r.viewport.y} ${r.viewport.w}x${r.viewport.h}` : 'posição desconhecida') : 'escondido'} · ${r.nodes} elementos${r.offscreen ? ` · ${r.offscreen} fora da área visível` : ''}`,
    ),
    ...KIND_ORDER.flatMap((kind) => {
      const of = items.filter((it) => it.kind === kind);
      if (!of.length) return [];
      const title = { frame: 'Frames na tela', região: 'Regiões (cabeçalho, menus, listas, barras de ferramentas…)', rolagem: 'Áreas com rolagem (há conteúdo fora da área visível)', campo: 'Campos de texto', botão: 'Botões e links', opção: 'Opções (caixas de marcar, chaves)', item: 'Itens de menu, abas e opções de lista' }[kind];
      return ['', `----- ${title} (${of.length})`, ...of.map((it) => fmt(it) + (it.info ? `  — ${it.info}` : ''))];
    }),
    '',
    '----- Possíveis problemas de layout (verificação automática, pode haver falso alarme)',
    ...(frames.flatMap(({ frameId, result }) => (result.visible ? result.problems.map((p) => `frame ${frameId}: ${p}`) : [])).slice(0, 80)),
    ...(frames.some((f) => f.result.visible && f.result.problems.length) ? [] : ['nenhum encontrado']),
    ...state,
  ].join('\n');

  return { text: [...header, ...body].join('\n'), resumo, frames: frames.length, items, top };
}

/** Desenha o "mapa" da tela: caixas numeradas por tipo, sem nenhum texto da tela. Devolve um PNG (Blob). */
export async function drawMap(items, top, { scale = 2 } = {}) {
  const W = Math.max(320, top?.viewport.w || 1280);
  const H = Math.max(200, top?.viewport.h || 720);
  const LEGEND = 34;
  const canvas = document.createElement('canvas');
  canvas.width = W * scale;
  canvas.height = (H + LEGEND) * scale;
  const g = canvas.getContext('2d');
  g.scale(scale, scale);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H + LEGEND);
  const COLORS = { frame: '#2563eb', região: '#6b7280', rolagem: '#9333ea', campo: '#0e7c66', botão: '#d97706', opção: '#db2777', item: '#0891b2' };
  const draw = items.slice().sort((a, b) => b.w * b.h - a.w * a.h); // grandes primeiro, pequenos por cima
  for (const it of draw) {
    const c = COLORS[it.kind] || '#111';
    g.strokeStyle = c;
    g.lineWidth = it.kind === 'região' || it.kind === 'frame' ? 1.5 : 1;
    g.setLineDash(it.kind === 'rolagem' ? [5, 3] : []);
    if (it.kind !== 'região' && it.kind !== 'frame' && it.kind !== 'rolagem') {
      g.fillStyle = `${c}22`;
      g.fillRect(it.x, it.y, it.w, it.h);
    }
    g.strokeRect(it.x + 0.5, it.y + 0.5, Math.max(1, it.w - 1), Math.max(1, it.h - 1));
  }
  g.setLineDash([]);
  g.font = 'bold 9px sans-serif';
  g.textBaseline = 'top';
  for (const it of draw) {
    const t = String(it.n);
    const tw = g.measureText(t).width + 4;
    const x = Math.min(Math.max(0, it.x), W - tw);
    const y = Math.min(Math.max(0, it.y), H - 11);
    g.fillStyle = COLORS[it.kind] || '#111';
    g.fillRect(x, y, tw, 11);
    g.fillStyle = '#fff';
    g.fillText(t, x + 2, y + 1);
  }
  g.fillStyle = '#f3f4f6';
  g.fillRect(0, H, W, LEGEND);
  g.font = '12px sans-serif';
  g.textBaseline = 'middle';
  let lx = 8;
  for (const [kind, c] of Object.entries(COLORS)) {
    g.fillStyle = c;
    g.fillRect(lx, H + 11, 12, 12);
    g.fillStyle = '#111';
    g.fillText(kind, lx + 16, H + 17);
    lx += 24 + g.measureText(kind).width;
  }
  g.fillStyle = '#555';
  g.fillText('números = lista do resumo.txt', lx + 8, H + 17);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** Print real da parte visível da aba (precisa que a aba do Genesys esteja na frente). Contém dados de clientes. */
export async function screenshotTab(tab) {
  const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (!active || active.id !== tab.id) throw new Error('a aba do Genesys não está na frente');
  const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  return (await fetch(url)).blob();
}

// ------------------------------------------------------------ .zip simples (sem compressão), sem bibliotecas

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** files: [{ name, data: string | Blob | Uint8Array }] → Blob do .zip */
export async function makeZip(files, date = new Date()) {
  const enc = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data instanceof Uint8Array ? f.data : new Uint8Array(await f.data.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // nomes em UTF-8
    local.setUint16(8, 0, true); // sem compressão
    local.setUint16(10, time, true);
    local.setUint16(12, day, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, day, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, data.length, true);
    cen.setUint32(24, data.length, true);
    cen.setUint16(28, name.length, true);
    cen.setUint32(42, offset, true);
    parts.push(local, name, data);
    central.push(cen, name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}
