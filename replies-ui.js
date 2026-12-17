// Painel "Respostas por palavra-chave" do popup. Independente do popup.js (que cuida da saudação):
// lê e grava só a chave REPLIES_KEY do chrome.storage.local.
import { MAX_KEYWORDS, REPLIES_KEY, findReply, makeReply, normalizeKeyword, normalizeRepliesStore, normalizeText, parseKeywords, renderTemplate } from './lib.js';

const $ = (id) => document.getElementById(id);

let store = { enabled: true, items: [] };
let editingId = null; // null = nenhum; '' = nova resposta
let confirmDeleteId = null;
let writeChain = Promise.resolve();
let agentName = ''; // da configuração da saudação, só para a prévia do teste

/** Lê o atual, aplica a mudança e grava (em fila, para dois cliques rápidos não se atropelarem). */
function update(mutate) {
  writeChain = writeChain
    .then(async () => {
      const { [REPLIES_KEY]: current } = await chrome.storage.local.get(REPLIES_KEY);
      const next = normalizeRepliesStore(current);
      mutate(next);
      store = normalizeRepliesStore(next);
      await chrome.storage.local.set({ [REPLIES_KEY]: store });
      render();
    })
    .catch((e) => console.error('[respostas]', e));
  return writeChain;
}

// ------------------------------------------------------------ lista

function matchesSearch(item, query) {
  if (!query) return true;
  const hay = normalizeText([...item.keywords, item.text].join(' '));
  return query.split(' ').every((w) => hay.includes(w));
}

function renderCount() {
  const active = store.items.filter((i) => i.enabled).length;
  $('kw-count').textContent = store.items.length
    ? `· ${active} ${active === 1 ? 'ativa' : 'ativas'}${store.enabled ? '' : ' · desligado'}`
    : store.enabled
      ? ''
      : '· desligado';
}

function itemEl(item) {
  const li = document.createElement('li');
  li.className = `kw-item${item.enabled ? '' : ' off'}${editingId === item.id ? ' editing' : ''}`;
  li.dataset.id = item.id;

  const top = document.createElement('div');
  top.className = 'kw-item-top';
  const tags = document.createElement('div');
  tags.className = 'kw-tags';
  for (const kw of item.keywords) {
    const tag = document.createElement('span');
    tag.className = 'kw-tag';
    tag.textContent = kw;
    tags.append(tag);
  }
  if (!item.keywords.length) {
    const tag = document.createElement('span');
    tag.className = 'kw-tag';
    tag.textContent = '(sem palavra-chave)';
    tags.append(tag);
  }
  const sw = document.createElement('label');
  sw.className = 'switch';
  sw.title = item.enabled ? 'Ativa — clique para desativar' : 'Desativada — clique para ativar';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = item.enabled;
  box.className = 'kw-toggle';
  box.setAttribute('aria-label', `Resposta ${item.keywords[0] || ''} ativa`);
  box.addEventListener('change', () =>
    update((s) => {
      const it = s.items.find((i) => i.id === item.id);
      if (it) Object.assign(it, { enabled: box.checked, updatedAt: Date.now() });
    }),
  );
  const slider = document.createElement('span');
  slider.className = 'slider';
  sw.append(box, slider);
  top.append(tags, sw);

  const text = document.createElement('p');
  text.className = 'kw-reply';
  text.textContent = item.text;
  text.title = item.text;

  const actions = document.createElement('div');
  actions.className = 'kw-actions';
  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'ghost kw-edit';
  edit.textContent = 'Editar';
  edit.addEventListener('click', () => openForm(item.id));
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'ghost danger kw-delete';
  del.textContent = confirmDeleteId === item.id ? 'Confirmar exclusão' : 'Excluir';
  del.addEventListener('click', () => {
    if (confirmDeleteId !== item.id) {
      confirmDeleteId = item.id;
      render();
      setTimeout(() => {
        if (confirmDeleteId === item.id) {
          confirmDeleteId = null;
          render();
        }
      }, 4000);
      return;
    }
    confirmDeleteId = null;
    if (editingId === item.id) closeForm();
    update((s) => {
      s.items = s.items.filter((i) => i.id !== item.id);
    });
  });
  actions.append(edit, del);

  li.append(top, text, actions);
  return li;
}

function render() {
  $('kw-enabled').checked = store.enabled;
  renderCount();
  const query = normalizeText($('kw-search').value);
  const list = $('kw-list');
  const items = store.items.filter((i) => matchesSearch(i, query));
  list.replaceChildren(...items.map(itemEl));
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'kw-empty';
    li.textContent = store.items.length ? 'Nenhuma resposta encontrada para essa pesquisa.' : 'Nenhuma resposta cadastrada. Clique em “Nova”.';
    list.append(li);
  }
  renderTry();
}

// ------------------------------------------------------------ formulário

function showFormMsg(text) {
  $('kw-form-msg').textContent = text;
  $('kw-form-msg').hidden = !text;
}

// Chaves da mensagem que está sendo editada (só são gravadas ao Salvar).
let formKeys = [];
let editingKey = -1; // posição da chave sendo editada no próprio chip (-1 = nenhuma)

function showKeyMsg(text, kind = 'bad') {
  $('kw-key-msg').textContent = text;
  $('kw-key-msg').dataset.kind = kind;
  $('kw-key-msg').hidden = !text;
}

/** Mensagem (outra que não a que está sendo editada) que já usa esta chave. */
function ownerOf(norm) {
  return store.items.find((i) => i.id !== editingId && i.keywords.some((k) => normalizeKeyword(k) === norm)) || null;
}

const preview = (text, n = 40) => (text.length > n ? `${text.slice(0, n)}…` : text);

/**
 * Confere uma chave antes de entrar na lista. `skip`: posição dela mesma (ao editar).
 * Devolve a chave limpa ou null (e mostra o motivo).
 */
function checkKey(raw, skip = -1) {
  const [kw] = parseKeywords(raw);
  if (!kw) {
    showKeyMsg('Escreva letras ou números na chave.');
    return null;
  }
  const norm = normalizeKeyword(kw);
  if (formKeys.some((k, i) => i !== skip && normalizeKeyword(k) === norm)) {
    showKeyMsg(`“${kw}” já está nesta mensagem.`);
    return null;
  }
  const owner = ownerOf(norm);
  const unchanged = skip >= 0 && normalizeKeyword(formKeys[skip]) === norm; // chave antiga repetida, só corrigindo a escrita
  if (owner && !unchanged) {
    showKeyMsg(`“${kw}” já dispara outra mensagem (“${preview(owner.text)}”). Remova de lá para usar aqui.`);
    return null;
  }
  return kw;
}

/** Adiciona o que está digitado (uma chave, ou várias separadas por vírgula/ponto e vírgula). */
function addTypedKeys() {
  const input = $('kw-key-input');
  const parts = input.value.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return true;
  const rejected = [];
  let lastMsg = '';
  for (const part of parts) {
    if (formKeys.length >= MAX_KEYWORDS) {
      showKeyMsg(`Limite de ${MAX_KEYWORDS} chaves por mensagem.`);
      rejected.push(part);
      continue;
    }
    const kw = checkKey(part);
    if (kw) formKeys.push(kw);
    else {
      rejected.push(part);
      lastMsg = $('kw-key-msg').textContent;
    }
  }
  input.value = rejected.join(', ');
  if (!rejected.length) showKeyMsg('');
  else if (lastMsg) showKeyMsg(lastMsg);
  renderKeys();
  input.focus();
  return !rejected.length;
}

function renderKeys() {
  const list = $('kw-keys');
  $('kw-key-count').textContent = formKeys.length ? `(${formKeys.length})` : '';
  list.replaceChildren(
    ...formKeys.map((kw, i) => {
      const li = document.createElement('li');
      li.className = 'kw-key';
      const norm = normalizeKeyword(kw);
      const clash = ownerOf(norm); // registro antigo com a mesma chave em outra mensagem
      if (clash) {
        li.classList.add('clash');
        li.title = `Também está em “${preview(clash.text)}” — vale a que estiver mais acima na lista`;
      }
      if (editingKey === i) {
        const input = document.createElement('input');
        input.type = 'text';
        input.maxLength = 80;
        input.value = kw;
        input.className = 'kw-key-edit';
        input.setAttribute('aria-label', `Editar a chave ${kw}`);
        const finish = (save) => {
          if (editingKey !== i) return;
          if (save) {
            const value = input.value.trim();
            if (!value) formKeys.splice(i, 1); // apagou o texto = remove a chave
            else {
              const ok = checkKey(value, i);
              if (!ok) return input.focus();
              formKeys[i] = ok;
            }
          }
          editingKey = -1;
          showKeyMsg('');
          renderKeys();
          $('kw-key-input').focus();
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        });
        input.addEventListener('blur', () => finish(true));
        li.append(input);
        setTimeout(() => input.focus(), 0);
        return li;
      }
      const label = document.createElement('button');
      label.type = 'button';
      label.className = 'kw-key-text';
      label.textContent = kw;
      label.title = clash ? li.title : 'Clique para editar';
      label.addEventListener('click', () => {
        editingKey = i;
        renderKeys();
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'kw-key-remove';
      remove.textContent = '×';
      remove.setAttribute('aria-label', `Remover a chave ${kw}`);
      remove.addEventListener('click', () => {
        formKeys.splice(i, 1);
        editingKey = -1;
        showKeyMsg('');
        renderKeys();
        $('kw-key-input').focus();
      });
      li.append(label, remove);
      return li;
    }),
  );
}

function openForm(id) {
  const item = id ? store.items.find((i) => i.id === id) : null;
  editingId = item ? item.id : '';
  formKeys = item ? [...item.keywords] : [];
  editingKey = -1;
  $('kw-key-input').value = '';
  $('kw-text').value = item ? item.text : '';
  $('kw-item-enabled').checked = item ? item.enabled : true;
  $('kw-save').textContent = item ? 'Salvar alterações' : 'Adicionar mensagem';
  showFormMsg('');
  showKeyMsg('');
  renderKeys();
  $('kw-form').hidden = false;
  render();
  (item ? $('kw-key-input') : $('kw-text')).focus();
}

function closeForm() {
  editingId = null;
  formKeys = [];
  editingKey = -1;
  $('kw-form').hidden = true;
  showFormMsg('');
  showKeyMsg('');
  render();
}

function onSubmit(e) {
  e.preventDefault();
  if (editingKey !== -1) return; // terminando de editar uma chave
  // Chave digitada mas não confirmada com Enter: entra também.
  if (!addTypedKeys()) return showFormMsg('Confira a chave digitada antes de salvar.');
  const keywords = parseKeywords(formKeys);
  const text = $('kw-text').value.trim();
  if (!text) return showFormMsg('Escreva a mensagem.');
  if (!keywords.length) return showFormMsg('Adicione pelo menos uma chave.');
  const enabled = $('kw-item-enabled').checked;
  const id = editingId;
  update((s) => {
    const it = id ? s.items.find((i) => i.id === id) : null;
    if (it) Object.assign(it, { keywords, text, enabled, updatedAt: Date.now() });
    else s.items.push(makeReply({ keywords, text, enabled }));
  }).then(closeForm);
}

function insertVariable(variable) {
  const ta = $('kw-text');
  ta.focus();
  ta.setRangeText(variable, ta.selectionStart, ta.selectionEnd, 'end');
}

// ------------------------------------------------------------ teste rápido

function renderTry() {
  const out = $('kw-try-result');
  const message = $('kw-try').value;
  if (!message.trim()) {
    out.textContent = '';
    out.dataset.kind = '';
    return;
  }
  if (!store.enabled) {
    out.dataset.kind = '';
    out.textContent = 'As respostas por palavra-chave estão desligadas.';
    return;
  }
  const hit = findReply(message, store);
  if (!hit) {
    out.dataset.kind = '';
    out.textContent = 'Nenhuma resposta ativa combina com essa mensagem.';
    return;
  }
  const text = renderTemplate(hit.reply.text, { customerName: 'Maria', agentName: agentName || '(seu nome)' });
  out.dataset.kind = 'ok';
  out.textContent = `Palavra-chave “${hit.keyword}” → ${text}`;
}

// ------------------------------------------------------------ status da tela

function renderScreen(screen) {
  const el = $('kw-screen');
  if (!store.enabled || !screen || Date.now() - screen.at > 15_000 || screen.composer !== 'ok') {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  if (typeof screen.inbound !== 'number') {
    el.dataset.kind = '';
    el.textContent = 'Conversa aberta: aguardando para ler as mensagens.';
  } else if (screen.inbound > 0) {
    const parts = [`${screen.inbound} do cliente`];
    if (typeof screen.outbound === 'number') parts.push(`${screen.outbound} ${screen.outbound === 1 ? 'sua' : 'suas'}`);
    if (screen.bot) parts.push(`${screen.bot} do robô`);
    el.dataset.kind = '';
    el.textContent = `Conversa aberta — mensagens lidas: ${parts.join(' · ')}.${screen.kwNote ? ` Agora: ${screen.kwNote}.` : ''}`;
  } else {
    el.dataset.kind = 'bad';
    el.textContent = 'Conversa aberta: não encontrei mensagens do cliente. Se ele já escreveu, use “Capturar tela do Genesys” abaixo e envie o arquivo para ajuste.';
  }
}

// ------------------------------------------------------------ início

async function init() {
  $('kw-version').textContent = `(versão ${chrome.runtime.getManifest().version})`;
  const local = await chrome.storage.local.get([REPLIES_KEY, 'config']);
  const { screen } = await chrome.storage.session.get('screen');
  store = normalizeRepliesStore(local[REPLIES_KEY]);
  agentName = String(local.config?.agentName || '').trim();
  if (local[REPLIES_KEY] == null) await chrome.storage.local.set({ [REPLIES_KEY]: store }); // grava os exemplos
  render();
  renderScreen(screen);

  $('kw-enabled').addEventListener('change', (e) => update((s) => (s.enabled = e.target.checked)));
  $('kw-new').addEventListener('click', () => openForm(null));
  $('kw-cancel').addEventListener('click', closeForm);
  $('kw-form').addEventListener('submit', onSubmit);
  $('kw-key-add').addEventListener('click', addTypedKeys);
  $('kw-key-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || (e.key === ',' && $('kw-key-input').value.trim())) {
      e.preventDefault();
      e.stopPropagation();
      addTypedKeys();
    }
  });
  $('kw-key-input').addEventListener('paste', () => setTimeout(() => /[,;\n]/.test($('kw-key-input').value) && addTypedKeys(), 0));
  $('kw-form').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeForm();
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      $('kw-form').requestSubmit();
    }
  });
  $('kw-search').addEventListener('input', render);
  $('kw-try').addEventListener('input', renderTry);
  document.querySelectorAll('.kw-chip').forEach((chip) => chip.addEventListener('click', () => insertVariable(chip.dataset.var)));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[REPLIES_KEY]) {
      store = normalizeRepliesStore(changes[REPLIES_KEY].newValue);
      render();
    }
    if (area === 'local' && changes.config) agentName = String(changes.config.newValue?.agentName || '').trim();
    if (area === 'session' && changes.screen) renderScreen(changes.screen.newValue);
  });
}

init();
