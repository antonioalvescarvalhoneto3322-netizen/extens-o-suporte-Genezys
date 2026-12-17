import { DEFAULT_CONFIG, normalizeConfig, renderTemplate, unknownVariables, usesAgentName } from './lib.js';
import { captureTab, drawMap, findGenesysTab, makeZip, screenshotTab } from './capture.js';

const $ = (id) => document.getElementById(id);

let config = { ...DEFAULT_CONFIG };
let screen = null;

async function saveConfig(patch) {
  const { config: current } = await chrome.storage.local.get('config');
  config = { ...normalizeConfig(current), ...patch };
  await chrome.storage.local.set({ config });
}

// ------------------------------------------------------------ modo e status

function renderMode() {
  for (const radio of document.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === config.mode;
  $('delay-row').hidden = config.mode === 'write';
}

function renderStatus() {
  let kind;
  let text;
  if (!config.enabled) [kind, text] = ['off', 'Pausada — nada será escrito nem enviado'];
  else if (config.mode === 'write') [kind, text] = ['ok', 'Ativa — escreve a saudação quando você abre um cliente novo'];
  else [kind, text] = ['ok', 'Ativa — envia sozinha para cada cliente novo'];
  $('status').dataset.kind = kind;
  $('status-text').textContent = text;
  renderScreenStatus();
}

function renderScreenStatus() {
  const el = $('screen-status');
  el.hidden = false;
  if (!screen || Date.now() - screen.at > 15_000) {
    el.dataset.kind = 'bad';
    el.textContent = 'Não estou vendo a tela do Genesys. Abra o Genesys (ou recarregue a aba dele com F5) e deixe-a aberta.';
    return;
  }
  const parts = [
    screen.list
      ? `Genesys: ${screen.cards} ${screen.cards === 1 ? 'conversa' : 'conversas'} na lista`
      : 'Genesys aberto, mas não encontrei a lista de conversas',
  ];
  if (screen.composer === 'ok') parts.push('caixa de mensagem encontrada');
  else if (screen.composer === 'ambiguous') parts.push('achei mais de uma caixa de mensagem');
  if (screen.note) parts.push(screen.note);
  el.dataset.kind = screen.list ? '' : 'bad';
  el.textContent = parts.join(' · ');
}

// ------------------------------------------------------------ mensagem

function agentNameForPreview() {
  return $('agent-name').value.trim() || '(seu nome)';
}

function renderPreview() {
  const template = $('template').value;
  const agentName = agentNameForPreview();
  $('preview').textContent = renderTemplate(template, { customerName: 'Maria', agentName }) || '—';

  $('preview-noname').textContent = /\{\s*cliente\s*\}/i.test(template)
    ? `Se o nome do cliente não aparecer: “${renderTemplate(template, { customerName: '', agentName })}”`
    : '';

  const warnings = [];
  const unknown = unknownVariables(template);
  if (!template.trim()) warnings.push('A mensagem está vazia: nada será enviado.');
  if (unknown.length) {
    warnings.push(`Variável desconhecida: ${unknown.join(', ')}. Ela sai do jeito que está escrita. Use {saudacao}, {cliente} ou {agente}.`);
  }
  if (usesAgentName(template) && !$('agent-name').value.trim()) {
    warnings.push('Preencha "Seu nome" para usar {agente}. Sem ele, o modo "Enviar sozinho" não envia.');
  }
  $('warning').textContent = warnings.join(' ');
  $('warning').hidden = warnings.length === 0;
}

function isDirty() {
  return (
    $('template').value !== config.template ||
    Number($('delay').value) !== Number(config.delaySec) ||
    $('agent-name').value.trim() !== String(config.agentName || '')
  );
}

function onEdit() {
  renderPreview();
  const dirty = isDirty();
  $('save').disabled = !dirty;
  $('saved').textContent = dirty ? 'Não salvo' : '';
  $('saved').style.color = dirty ? 'var(--muted)' : '';
}

async function onSave() {
  const delay = Math.min(Math.max(Math.round(Number($('delay').value) || 0), 0), 30);
  $('delay').value = String(delay);
  await saveConfig({ template: $('template').value.trim(), delaySec: delay, agentName: $('agent-name').value.trim() });
  $('template').value = config.template;
  $('agent-name').value = config.agentName;
  $('save').disabled = true;
  $('saved').style.color = '';
  $('saved').textContent = 'Salvo ✓';
  renderPreview();
}

function insertVariable(variable) {
  const ta = $('template');
  ta.focus();
  ta.setRangeText(variable, ta.selectionStart, ta.selectionEnd, 'end');
  onEdit();
}

// ------------------------------------------------------------ diagnóstico da tela

function showCaptureMsg(text, kind = '') {
  $('capture-msg').textContent = text;
  $('capture-msg').dataset.kind = kind;
}

/** Texto livre → pedaço de nome de arquivo ("Menu de transferência aberto" → "menu-de-transferencia-aberto"). */
const slug = (s) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

async function onCapture() {
  $('capture').disabled = true;
  showCaptureMsg('Capturando…');
  try {
    const tab = await findGenesysTab();
    if (!tab) return showCaptureMsg('Abra o Genesys numa aba e tente de novo.', 'bad');
    const label = $('capture-label').value.trim();
    const { text, resumo, frames, items, top } = await captureTab(tab, { label });
    const files = [
      { name: 'resumo.txt', data: resumo },
      { name: 'estrutura.txt', data: text },
      { name: 'mapa.png', data: await drawMap(items, top) },
    ];
    let shotNote = '';
    if ($('capture-shot').checked) {
      try {
        files.push({ name: 'tela.png', data: await screenshotTab(tab) });
      } catch (e) {
        shotNote = ` Print real não incluído: ${e.message} (abra pelo ícone da extensão com o Genesys na frente).`;
      }
    }
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(await makeZip(files));
    link.download = `genesys-captura-${stamp}${label && slug(label) ? `-${slug(label)}` : ''}.zip`;
    document.body.append(link);
    link.click();
    link.remove();
    showCaptureMsg(`Salvo em Downloads (${frames} ${frames === 1 ? 'parte' : 'partes'} da tela, ${items.length} elementos numerados).${shotNote}`, shotNote ? 'bad' : 'ok');
  } catch (e) {
    showCaptureMsg(`Não deu para capturar: ${e.message}`, 'bad');
  } finally {
    $('capture').disabled = false;
  }
}

// ------------------------------------------------------------ histórico

function formatTime(ts) {
  const d = new Date(ts);
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${time}`;
}

function renderLog(log = []) {
  const list = $('log');
  list.replaceChildren();
  if (!log.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Nenhuma saudação ainda.';
    list.append(li);
    return;
  }
  for (const entry of log.slice(0, 8)) {
    const li = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = formatTime(entry.at);
    const line = document.createElement('span');
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = entry.customer || 'Cliente';
    const result = document.createElement('span');
    result.className = entry.ok ? 'ok' : 'err';
    result.textContent = !entry.ok
      ? ' ✗ falhou'
      : entry.action === 'sugerida'
        ? ` ✎ resposta${entry.keyword ? ` “${entry.keyword}”` : ''} escrita para você enviar`
        : entry.action === 'escrita'
          ? ' ✎ escrita para você enviar'
          : ' ✓ enviada';
    line.append(who, result);
    const detail = document.createElement('span');
    detail.className = 'text';
    detail.textContent = entry.error || entry.text || '';
    detail.title = detail.textContent;
    li.append(time, line, detail);
    list.append(li);
  }
}

// ------------------------------------------------------------ início

async function init() {
  const [{ config: stored, log = [] }, session] = await Promise.all([
    chrome.storage.local.get(['config', 'log']),
    chrome.storage.session.get(['screen']),
  ]);
  config = normalizeConfig(stored);
  screen = session.screen || null;

  $('enabled').checked = Boolean(config.enabled);
  $('template').value = config.template;
  $('delay').value = String(config.delaySec);
  $('agent-name').value = config.agentName || '';

  renderMode();
  renderStatus();
  renderPreview();
  renderLog(log);
  setInterval(renderScreenStatus, 3000);

  $('template').addEventListener('input', onEdit);
  $('delay').addEventListener('input', onEdit);
  $('agent-name').addEventListener('input', onEdit);
  $('save').addEventListener('click', onSave);
  document.querySelectorAll('.chip').forEach((chip) => chip.addEventListener('click', () => insertVariable(chip.dataset.var)));
  $('capture').addEventListener('click', onCapture);
  $('enabled').addEventListener('change', async (e) => {
    if (e.target.checked) await chrome.storage.local.set({ enabledAt: Date.now() });
    await saveConfig({ enabled: e.target.checked });
    renderStatus();
  });
  for (const radio of document.querySelectorAll('input[name="mode"]')) {
    radio.addEventListener('change', async () => {
      if (!radio.checked) return;
      // "Enviar sozinho" vale para os clientes que caírem a partir de agora
      if (radio.value === 'auto') await chrome.storage.local.set({ enabledAt: Date.now() });
      await saveConfig({ mode: radio.value });
      renderMode();
      renderStatus();
      renderPreview();
    });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') {
      e.preventDefault();
      if (isDirty()) onSave();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session') {
      if (changes.screen) screen = changes.screen.newValue || null;
      renderStatus();
    }
    if (area === 'local') {
      if (changes.log) renderLog(changes.log.newValue || []);
      if (changes.config) {
        const dirty = isDirty();
        config = normalizeConfig(changes.config.newValue);
        $('enabled').checked = Boolean(config.enabled);
        if (!dirty) {
          $('template').value = config.template;
          $('delay').value = String(config.delaySec);
          $('agent-name').value = config.agentName || '';
          $('save').disabled = true;
        }
        renderMode();
        renderStatus();
        renderPreview();
      }
    }
  });
}

init();
