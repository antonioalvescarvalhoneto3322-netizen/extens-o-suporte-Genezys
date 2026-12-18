// Painel "Respostas por palavra-chave" do popup. Independente do popup.js (que cuida da saudação):
// lê e grava só a chave REPLIES_KEY do chrome.storage.local.
import {
  MAX_KEYWORDS,
  REPLIES_KEY,
  duplicateGroups,
  exportReplies,
  importMerge,
  importReplace,
  makeReply,
  matchReplies,
  mergeReplies,
  normalizeKeyword,
  normalizeRepeat,
  normalizeRepliesStore,
  normalizeText,
  parseImport,
  parseKeywords,
  renderTemplate,
} from './lib.js';

const STATS_KEY = 'replyStats';

const $ = (id) => document.getElementById(id);

let store = { enabled: true, items: [] };
let editingId = null; // null = nenhum; '' = nova resposta
let confirmDeleteId = null;
let writeChain = Promise.resolve();
let agentName = ''; // da configuração da saudação, só para a prévia do teste
let stats = {}; // contadores por resposta (gravados pelo service worker)
let dragId = null; // resposta sendo arrastada
let renderPending = false; // chegou mudança durante o arraste: desenha no fim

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

const minutesLabel = (m) => (m < 60 ? `${m} min` : m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : m === 60 ? '1 hora' : `${m / 60} horas`);

/** "Sugerida 3× · enviada 2× · repete depois de 30 min" */
function metaText(item) {
  const s = stats[item.id];
  const parts = [s && (s.suggested || s.sent) ? `sugerida ${s.suggested || 0}× · enviada ${s.sent || 0}×` : 'ainda não foi sugerida'];
  if (item.repeatMin != null) parts.push(item.repeatMin === 0 ? 'repete quando o cliente escrever de novo' : `repete depois de ${minutesLabel(item.repeatMin)}`);
  const text = parts.join(' · ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function itemEl(item, index, canMove) {
  const li = document.createElement('li');
  li.className = `kw-item${item.enabled ? '' : ' off'}${editingId === item.id ? ' editing' : ''}`;
  li.dataset.id = item.id;

  const top = document.createElement('div');
  top.className = 'kw-item-top';
  // Alça para mudar a prioridade: arrastar, ou clicar e usar as setas.
  const handle = document.createElement('span');
  handle.className = 'kw-handle';
  handle.textContent = '⠿';
  handle.setAttribute('role', 'button');
  handle.tabIndex = canMove ? 0 : -1;
  handle.setAttribute('aria-disabled', String(!canMove));
  handle.title = canMove ? 'Arraste para mudar a prioridade (ou clique e use as setas ↑ ↓)' : 'Limpe a pesquisa para mudar a ordem';
  handle.setAttribute('aria-label', `Mover: posição ${index + 1} de ${store.items.length}. Use as setas para cima e para baixo.`);
  handle.addEventListener('pointerdown', () => {
    if (canMove) li.draggable = true;
  });
  handle.addEventListener('keydown', (e) => {
    if (!canMove || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    moveBy(item.id, e.key === 'ArrowUp' ? -1 : 1);
  });
  const pos = document.createElement('span');
  pos.className = 'kw-pos';
  pos.textContent = String(index + 1);
  pos.title = 'Prioridade: se mais de uma mensagem combinar, vale a de número menor';
  top.append(handle, pos);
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

  const meta = document.createElement('p');
  meta.className = 'kw-meta';
  meta.textContent = metaText(item);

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
    }).then(() => chrome.runtime.sendMessage({ type: 'kw:stats-edit', op: 'remove', ids: [item.id] }).catch(() => {}));
  });
  actions.append(edit, del);

  li.append(top, text, meta, actions);
  return li;
}

function render() {
  if (dragId) {
    renderPending = true; // não troca a lista no meio de um arraste
    return;
  }
  $('kw-enabled').checked = store.enabled;
  renderCount();
  renderDups();
  const query = normalizeText($('kw-search').value);
  const list = $('kw-list');
  const items = store.items.map((item, index) => ({ item, index })).filter(({ item }) => matchesSearch(item, query));
  list.replaceChildren(...items.map(({ item, index }) => itemEl(item, index, !query)));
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
  setRepeatSelect(item ? item.repeatMin : null);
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
  const repeatMin = normalizeRepeat($('kw-repeat').value);
  const id = editingId;
  update((s) => {
    const it = id ? s.items.find((i) => i.id === id) : null;
    if (it) Object.assign(it, { keywords, text, enabled, repeatMin, updatedAt: Date.now() });
    else s.items.push(makeReply({ keywords, text, enabled, repeatMin }));
  }).then(closeForm);
}

/** Opção "Repetir na mesma conversa" do formulário (valor fora da lista, ex.: importado, ganha uma opção própria). */
function setRepeatSelect(repeatMin) {
  const select = $('kw-repeat');
  select.querySelectorAll('option[data-custom]').forEach((o) => o.remove());
  const value = repeatMin == null ? '' : String(repeatMin);
  if (![...select.options].some((o) => o.value === value)) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.dataset.custom = '1';
    opt.textContent = `Sim — de novo só depois de ${minutesLabel(repeatMin)}`;
    select.append(opt);
  }
  select.value = value;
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
  const [win, ...rest] = matchReplies(message, store);
  if (!win) {
    out.dataset.kind = '';
    out.textContent = 'Nenhuma resposta ativa combina com essa mensagem.';
    return;
  }
  const text = renderTemplate(win.reply.text, { customerName: 'Maria', agentName: agentName || '(seu nome)' });
  const lines = [`Palavra-chave “${win.keyword}” (nº ${win.position + 1}) → ${text}`];
  const others = rest.filter((h) => !h.dominated);
  if (others.length) {
    lines.push(`Também combinam: ${others.map((h) => `“${h.keyword}” (nº ${h.position + 1})`).join(', ')}. Vale a que está mais acima na lista.`);
  }
  for (const h of rest.filter((x) => x.dominated)) lines.push(`“${h.keyword}” (nº ${h.position + 1}) perde para “${h.beatenBy}”, que é mais completa.`);
  out.dataset.kind = 'ok';
  out.textContent = lines.join('\n');
}

// ------------------------------------------------------------ ordem (prioridade)

function flash(id) {
  const li = document.querySelector(`.kw-item[data-id="${CSS.escape(id)}"]`);
  if (!li) return;
  li.classList.add('moved');
  setTimeout(() => li.classList.remove('moved'), 900);
}

/** Move a resposta `id` para antes/depois de `targetId`. */
function moveTo(id, targetId, after) {
  return update((s) => {
    const from = s.items.findIndex((i) => i.id === id);
    if (from < 0 || id === targetId) return;
    const [it] = s.items.splice(from, 1);
    const to = s.items.findIndex((i) => i.id === targetId);
    s.items.splice(to < 0 ? from : after ? to + 1 : to, 0, it);
  }).then(() => flash(id));
}

/** Sobe (-1) ou desce (+1) uma posição — pelo teclado. */
function moveBy(id, delta) {
  return update((s) => {
    const from = s.items.findIndex((i) => i.id === id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= s.items.length) return;
    const [it] = s.items.splice(from, 1);
    s.items.splice(to, 0, it);
  }).then(() => {
    flash(id);
    document.querySelector(`.kw-item[data-id="${CSS.escape(id)}"] .kw-handle`)?.focus();
  });
}

function clearDropMarks() {
  document.querySelectorAll('.kw-item.drop-before, .kw-item.drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
}

function dropTarget(e) {
  const li = e.target.closest?.('.kw-item');
  if (!li || !dragId || li.dataset.id === dragId) return null;
  const r = li.getBoundingClientRect();
  return { li, after: e.clientY > r.top + r.height / 2 };
}

function endDrag() {
  dragId = null;
  clearDropMarks();
  document.querySelectorAll('.kw-item[draggable="true"], .kw-item.dragging').forEach((el) => {
    el.draggable = false;
    el.classList.remove('dragging');
  });
  if (renderPending) {
    renderPending = false;
    render();
  }
}

function setupDrag() {
  const list = $('kw-list');
  list.addEventListener('dragstart', (e) => {
    const li = e.target.closest?.('.kw-item');
    if (!li || !li.draggable) return e.preventDefault();
    dragId = li.dataset.id;
    li.classList.add('dragging');
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragId);
  });
  list.addEventListener('dragover', (e) => {
    if (!dragId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    clearDropMarks();
    const t = dropTarget(e);
    if (t) t.li.classList.add(t.after ? 'drop-after' : 'drop-before');
  });
  list.addEventListener('drop', (e) => {
    if (!dragId) return;
    e.preventDefault();
    const t = dropTarget(e);
    const id = dragId;
    endDrag();
    if (t) moveTo(id, t.li.dataset.id, t.after);
  });
  list.addEventListener('dragend', endDrag);
  document.addEventListener('pointerup', () => {
    if (!dragId) document.querySelectorAll('.kw-item[draggable="true"]').forEach((el) => (el.draggable = false));
  });
}

// ------------------------------------------------------------ mensagens com o mesmo texto

function showIo(text, kind = '') {
  const el = $('kw-io-msg');
  el.textContent = text;
  el.dataset.kind = kind;
  el.hidden = !text;
}

function renderDups() {
  const box = $('kw-dups');
  const groups = duplicateGroups(store.items);
  box.replaceChildren(
    ...groups.map((group) => {
      const row = document.createElement('div');
      row.className = 'kw-dup';
      const positions = group.map((i) => store.items.indexOf(i) + 1);
      const p = document.createElement('p');
      p.className = 'small';
      p.textContent =
        `${group.length} mensagens têm o mesmo texto (“${preview(group[0].text, 48)}”), nas posições ${positions.join(', ')}. ` +
        `Juntas, viram uma só na posição ${positions[0]}, com as chaves: ${group.flatMap((i) => i.keywords).join(', ')}.`;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ghost kw-merge';
      button.textContent = 'Juntar em uma';
      button.addEventListener('click', () => mergeGroup(group.map((i) => i.id)));
      row.append(p, button);
      return row;
    }),
  );
  box.hidden = !groups.length;
}

function mergeGroup(ids) {
  let result = null;
  return update((s) => {
    result = mergeReplies(s, ids);
    if (!result.error) s.items = result.store.items;
  }).then(() => {
    if (!result) return;
    if (result.error) return showIo(result.error, 'bad');
    if (editingId && ids.includes(editingId)) closeForm();
    chrome.runtime.sendMessage({ type: 'kw:stats-edit', op: 'merge', into: result.keepId, from: result.removedIds }).catch(() => {});
    showIo(`Pronto: ${ids.length} mensagens viraram uma só, com ${result.keywords.length} chaves.`, 'ok');
  });
}

// ------------------------------------------------------------ exportar / importar

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');

function onExport() {
  const data = exportReplies(store, { version: chrome.runtime.getManifest().version });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  link.download = `respostas-genesys-${stamp()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  showIo(`${store.items.length} ${store.items.length === 1 ? 'mensagem salva' : 'mensagens salvas'} na pasta Downloads.`, 'ok');
}

let importing = null; // { items, invalid }
let replaceArmed = false;
let replaceTimer = 0;

async function onImportClick() {
  // Na janelinha do ícone, o Chrome fecha a janelinha ao abrir a escolha de arquivo: importa numa aba.
  const tab = await chrome.tabs.getCurrent().catch(() => null);
  if (!tab) {
    await chrome.storage.session.set({ openImport: Date.now() });
    await chrome.runtime.openOptionsPage();
    window.close();
    return;
  }
  $('kw-import-file').value = '';
  $('kw-import-file').click();
}

function disarmReplace() {
  replaceArmed = false;
  clearTimeout(replaceTimer);
  $('kw-import-replace').textContent = 'Substituir todas';
}

function closeImport() {
  importing = null;
  disarmReplace();
  $('kw-import-ask').hidden = true;
}

async function onImportFile() {
  const file = $('kw-import-file').files[0];
  if (!file) return;
  try {
    importing = parseImport(await file.text());
    const keys = importing.items.reduce((n, i) => n + i.keywords.length, 0);
    $('kw-import-info').textContent =
      `“${file.name}”: ${importing.items.length} ${importing.items.length === 1 ? 'mensagem' : 'mensagens'}, ${keys} ${keys === 1 ? 'chave' : 'chaves'}` +
      `${importing.invalid ? ` (${importing.invalid} sem texto ou sem chave ficam de fora)` : ''}. ` +
      '“Juntar” acrescenta o que falta às suas mensagens; “Substituir” apaga as atuais e deixa só as do arquivo.';
    disarmReplace();
    $('kw-import-ask').hidden = false;
    showIo('');
  } catch (e) {
    closeImport();
    showIo(`Não deu para importar: ${e.message}.`, 'bad');
  }
}

function importNote(r) {
  const notes = [];
  if (r.skippedKeys) notes.push(`${r.skippedKeys} ${r.skippedKeys === 1 ? 'chave ficou' : 'chaves ficaram'} de fora porque já ${r.skippedKeys === 1 ? 'dispara' : 'disparam'} outra mensagem`);
  if (r.skippedItems) notes.push(`${r.skippedItems} ${r.skippedItems === 1 ? 'mensagem não entrou' : 'mensagens não entraram'} (todas as chaves já existiam)`);
  return notes.length ? ` ${notes.join('; ')}.` : '';
}

function onImportMerge() {
  const incoming = importing?.items;
  if (!incoming) return;
  let r = null;
  update((s) => {
    r = importMerge(s, incoming);
    s.items = r.store.items;
  }).then(() => {
    if (!r) return;
    if (editingId !== null) closeForm();
    closeImport();
    showIo(`Importação concluída: ${r.added} ${r.added === 1 ? 'mensagem nova' : 'mensagens novas'} e ${r.updated} ${r.updated === 1 ? 'atualizada' : 'atualizadas'}.${importNote(r)}`, 'ok');
  });
}

function onImportReplace() {
  if (!replaceArmed) {
    replaceArmed = true;
    $('kw-import-replace').textContent = 'Confirmar: apagar as atuais';
    replaceTimer = setTimeout(disarmReplace, 5000);
    return;
  }
  disarmReplace();
  const incoming = importing?.items;
  if (!incoming) return;
  let r = null;
  let oldIds = [];
  update((s) => {
    oldIds = s.items.map((i) => i.id);
    r = importReplace(s, incoming);
    s.items = r.store.items;
  }).then(() => {
    if (!r) return;
    chrome.runtime.sendMessage({ type: 'kw:stats-edit', op: 'remove', ids: oldIds }).catch(() => {});
    if (editingId !== null) closeForm();
    closeImport();
    showIo(`Mensagens substituídas pelas do arquivo: agora são ${r.added}.${importNote(r)}`, 'ok');
  });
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
  const local = await chrome.storage.local.get([REPLIES_KEY, 'config', STATS_KEY]);
  const { screen, openImport } = await chrome.storage.session.get(['screen', 'openImport']);
  store = normalizeRepliesStore(local[REPLIES_KEY]);
  stats = local[STATS_KEY] || {};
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
  setupDrag();
  $('kw-export').addEventListener('click', onExport);
  $('kw-import').addEventListener('click', onImportClick);
  $('kw-import-file').addEventListener('change', onImportFile);
  $('kw-import-merge').addEventListener('click', onImportMerge);
  $('kw-import-replace').addEventListener('click', onImportReplace);
  $('kw-import-cancel').addEventListener('click', closeImport);
  if (openImport && Date.now() - openImport < 60_000) {
    // Veio da janelinha do ícone para importar.
    await chrome.storage.session.remove('openImport');
    $('kw').open = true;
    showIo('Clique em “Importar” para escolher o arquivo.', 'ok');
    $('kw-import').scrollIntoView({ block: 'center' });
    $('kw-import').focus();
  }
  document.querySelectorAll('.kw-chip').forEach((chip) => chip.addEventListener('click', () => insertVariable(chip.dataset.var)));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[REPLIES_KEY]) {
      store = normalizeRepliesStore(changes[REPLIES_KEY].newValue);
      render();
    }
    if (area === 'local' && changes.config) agentName = String(changes.config.newValue?.agentName || '').trim();
    if (area === 'local' && changes[STATS_KEY]) {
      stats = changes[STATS_KEY].newValue || {};
      render();
    }
    if (area === 'session' && changes.screen) renderScreen(changes.screen.newValue);
  });
}

init();
