// Tela de mentira do Genesys Cloud para os testes de ponta a ponta. Imita só o que a extensão usa:
//   página principal com a lista .acd-interactions-list (cards .acd-interaction-card-v2 dentro de .interaction-group)
//   e, para cada conversa, um iframe do mesmo endereço (messaging-gadget) dentro de [data-group-id="<id>:open:conversation"],
//   com as mensagens (balões à esquerda = cliente, à direita = agente), o editor ProseMirror e o botão Enviar.

export const ORIGIN = 'https://apps.sae1.pure.cloud';

export const MAIN_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Genesys (teste)</title>
<style>
  body { margin: 0; font: 14px sans-serif; display: flex; height: 100vh; }
  .acd-interactions-list { width: 280px; border-right: 1px solid #ccc; padding: 8px; }
  .acd-interaction-card-v2 { border: 1px solid #ddd; margin: 4px 0; }
  .acd-interaction-card-v2.is-selected { background: #e6f0ff; }
  .acd-interaction-card-v2-container { display: block; width: 100%; height: 40px; text-align: left; }
  #main { flex: 1; display: flex; flex-direction: column; }
  #interaction-header-participant-name { height: 30px; padding: 6px; }
  .conv { flex: 1; display: none; }
  .conv.open { display: block; }
  .conv iframe { width: 640px; height: 560px; border: 0; }
</style></head><body>
<div class="acd-interactions-list"><h3>Interações</h3><div id="groups"></div></div>
<div id="main"><div id="interaction-header-participant-name"></div><div id="convs"></div></div>
<script>
  window.addClient = (name, convId, firstMessage) => {
    const g = document.createElement('div');
    g.className = 'interaction-group';
    g.innerHTML = '<div class="participant-name"></div><div class="acd-interaction-card-v2" id="ember-' + convId.slice(0, 8) + '">' +
      '<button class="acd-interaction-card-v2-container"><span class="roster-card-message">💬</span> Mensagem</button></div>';
    g.querySelector('.participant-name').textContent = name;
    const card = g.querySelector('.acd-interaction-card-v2');
    card.dataset.name = name;
    card.querySelector('button').addEventListener('click', () => openConv(convId, name));
    document.getElementById('groups').append(g);
    const c = document.createElement('div');
    c.className = 'conv';
    c.dataset.groupId = convId + ':open:conversation';
    c.setAttribute('data-group-id', convId + ':open:conversation');
    c.innerHTML = '<iframe src="/gadget?conv=' + convId + (firstMessage ? '&first=' + encodeURIComponent(firstMessage) : '') + '"></iframe>';
    document.getElementById('convs').append(c);
  };
  window.openConv = (convId, name) => {
    for (const card of document.querySelectorAll('.acd-interaction-card-v2')) card.classList.toggle('is-selected', card.id === 'ember-' + convId.slice(0, 8));
    for (const c of document.querySelectorAll('.conv')) c.classList.toggle('open', c.dataset.groupId.startsWith(convId));
    document.getElementById('interaction-header-participant-name').textContent = name;
  };
  window.gadget = (convId) => document.querySelector('[data-group-id^="' + convId + '"] iframe').contentWindow;
</script></body></html>`;

export const GADGET_HTML = `<!doctype html><html><head><meta charset="utf-8">
<style>
  body { margin: 0; font: 14px sans-serif; display: flex; flex-direction: column; height: 100vh; }
  #transcript { flex: 1; overflow-y: auto; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
  .row { display: flex; }
  .row.right { justify-content: flex-end; }
  .row.center { justify-content: center; }
  .bubble { max-width: 60%; padding: 6px 10px; border-radius: 12px; background: #eceff1; }
  .right .bubble { background: #cfe3ff; }
  .center .note { font-size: 11px; color: #777; }
  time { display: block; font-size: 10px; color: #888; }
  [data-automation-id="messaging-gadget-editor"] { border-top: 1px solid #ccc; display: flex; gap: 6px; padding: 8px; }
  .ProseMirror { flex: 1; min-height: 40px; border: 1px solid #aaa; padding: 4px; white-space: pre-wrap; }
</style></head><body>
<div id="transcript"></div>
<div data-automation-id="messaging-gadget-editor">
  <div class="ProseMirror" contenteditable="true" role="textbox" aria-label="Digite uma mensagem"></div>
  <button data-automation-id="send-message-button" aria-label="Enviar">Enviar</button>
</div>
<script>
  const t = document.getElementById('transcript');
  const editor = document.querySelector('.ProseMirror');
  let n = 0;
  window.sent = [];
  function bubble(side, text, cls) {
    const row = document.createElement('div');
    row.className = 'row ' + side;
    if (side === 'center') {
      const note = document.createElement('span');
      note.className = 'note';
      note.textContent = text;
      row.append(note);
    } else {
      const b = document.createElement('div');
      b.className = 'bubble' + (cls ? ' ' + cls : '');
      const p = document.createElement('span');
      p.textContent = text;
      const time = document.createElement('time');
      time.textContent = '10:' + String(10 + (n++ % 40));
      b.append(p, time);
      row.append(b);
    }
    t.append(row);
    t.scrollTop = t.scrollHeight;
  }
  window.customerSays = (text) => bubble('left', text);
  window.agentSays = (text) => bubble('right', text);
  window.systemSays = (text) => bubble('center', text);
  window.customerSaysHinted = (text) => {
    // Balão do cliente marcado só por classe (fica à direita de propósito: a pista da classe tem que valer)
    bubble('right', text, 'message inbound');
  };
  window.editorText = () => editor.innerText.replace(/\\u200b/g, '').trim();
  document.querySelector('[data-automation-id="send-message-button"]').addEventListener('click', () => {
    const text = window.editorText();
    if (!text) return;
    window.sent.push(text);
    agentSays(text);
    editor.textContent = '';
  });
  const first = new URLSearchParams(location.search).get('first');
  if (first) customerSays(first);
</script></body></html>`;
