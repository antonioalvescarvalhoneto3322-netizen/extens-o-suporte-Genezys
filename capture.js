// Diagnóstico: gera um arquivo de texto com a ESTRUTURA da tela do Genesys (tags, classes, rótulos de botões,
// caixas de texto), sem o conteúdo das conversas. Serve para ajustar a versão que funciona pela tela.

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
      lines.push(' '.repeat(depth) + describe(el));
      if (el.tagName.toLowerCase() === 'svg') continue;
      if (el.shadowRoot) {
        lines.push(`${' '.repeat(depth + 1)}#shadow-root`);
        walk(el.shadowRoot, depth + 2);
      }
      walk(el, depth + 1);
    }
  }

  if (document.body) walk(document.body, 0);
  return {
    url: redact(location.origin + location.pathname) + (location.hash ? short(location.hash, 120) : ''),
    title: short(document.title || '', 60),
    nodes: count,
    truncated: count >= MAX_NODES,
    tree: lines.join('\n'),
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
      `Respostas por palavra-chave: ${replies?.enabled === false ? 'DESLIGADAS' : 'ligadas'} · ${items.filter((i) => i.enabled !== false).length} ativas de ${items.length} · sugestões já feitas (conversa+resposta): ${Object.keys(all).filter((k) => k.startsWith('k:')).length}`,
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

/** Captura todos os frames da aba e devolve o texto do relatório. */
export async function captureTab(tab) {
  const results = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: captureFrame });
  const frames = results.filter((r) => r.result).sort((a, b) => a.frameId - b.frameId);
  const header = [
    `Estrutura da tela do Genesys — ${new Date().toLocaleString('pt-BR')}`,
    `Extensão ${chrome.runtime.getManifest().version} · ${navigator.userAgent}`,
    `Frames capturados: ${frames.length}`,
    'Não contém o texto das conversas. Nomes, números, e-mails e IDs foram trocados por <nome>, <número>, <email> e <id>.',
    'Legenda: {EDITÁVEL} campo de texto · {BOTÃO} botão · {FOCO} elemento com o cursor · {oculto} não visível na tela',
    ...(await extensionState()),
  ];
  const body = frames.map(({ frameId, result }) =>
    [
      '',
      `===== FRAME ${frameId}${frameId === 0 ? ' (principal)' : ''} — ${result.url} — “${result.title}” — ${result.nodes} elementos${result.truncated ? ' (cortado)' : ''}`,
      result.tree,
    ].join('\n'),
  );
  return { text: [...header, ...body].join('\n'), frames: frames.length };
}
