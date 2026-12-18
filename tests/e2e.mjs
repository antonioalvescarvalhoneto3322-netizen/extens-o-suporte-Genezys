// Teste de ponta a ponta: carrega a extensão de verdade no Chromium, abre a tela de mentira do Genesys
// (tests/fake-genesys.mjs) e confere as funcionalidades antigas e as novas.
//   node tests/e2e.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GADGET_HTML, MAIN_HTML, ORIGIN } from './fake-genesys.mjs';

// Playwright instalado globalmente (require) ou no projeto.
const { chromium } = createRequire(import.meta.url)('playwright');

const EXT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✗ ${name}\n      ${e.message.split('\n').join('\n      ')}`);
  }
}

async function until(fn, timeout = 15000, label = 'condição') {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await sleep(200);
  }
  throw new Error(`tempo esgotado esperando: ${label} (último valor: ${JSON.stringify(last)})`);
}

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'genesys-ext-'));
const context = await chromium.launchPersistentContext(userDataDir, {
  headless: true,
    channel: 'chromium', // o headless "novo" (o headless-shell não carrega extensões)
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 1100, height: 700 },
});

await context.route(`${ORIGIN}/**`, (route) => {
  const url = new URL(route.request().url());
  const body = url.pathname.startsWith('/gadget') ? GADGET_HTML : MAIN_HTML;
  route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
});

let [worker] = context.serviceWorkers();
if (!worker) worker = await context.waitForEvent('serviceworker');
const extId = new URL(worker.url()).hostname;

const storage = {
  get: (keys) => worker.evaluate((k) => chrome.storage.local.get(k), keys),
  set: (obj) => worker.evaluate((o) => chrome.storage.local.set(o), obj),
};
const log = async () => (await storage.get('log')).log || [];

const AGENT = 'Ana';
const TEMPLATE = '{saudacao}, {cliente}! Meu nome é {agente} e vou cuidar do seu atendimento. Como posso te ajudar?';
const R_SENHA = 'Entendi! Qual é o modelo do seu certificado digital?';
const R_VENCIDO = 'Vou te ajudar com isso! Seu certificado é A1 ou A3?';
const R_INSTALAR = 'Claro! Em qual sistema operacional deseja instalar o certificado?';

console.log(`Extensão carregada: ${extId}`);

// ------------------------------------------------------------ instalação
await step('instalação: config padrão e exemplos de respostas criados', async () => {
  const s = await until(async () => {
    const r = await storage.get(['config', 'replies']);
    return r.config && r.replies ? r : null;
  }, 5000, 'config + replies');
  assert.equal(s.config.mode, 'write');
  assert.equal(s.config.enabled, true);
  assert.equal(s.replies.enabled, true);
  assert.deepEqual(s.replies.items.map((i) => i.text), [R_SENHA, R_VENCIDO, R_INSTALAR]);
});

// Configuração antiga de um usuário (precisa continuar valendo)
await storage.set({ config: { enabled: true, mode: 'write', region: '', clientId: '', template: TEMPLATE, delaySec: 1, agentName: AGENT }, enabledAt: Date.now() - 1000 });

// ------------------------------------------------------------ tela do Genesys
const page = await context.newPage();
await page.goto(`${ORIGIN}/directory/`);
const gadget = (conv) => page.frames().find((f) => f.url().includes(`conv=${conv}`));
const editorText = (conv) => gadget(conv).evaluate(() => window.editorText());
const send = async (conv) => {
  await sleep(1000); // uma pessoa leva pelo menos isso para ler e confirmar (insertAndCheck confere o texto em 400 ms)
  if (!(await editorText(conv))) return;
  await gadget(conv).click('[data-automation-id="send-message-button"]');
  await until(async () => (await editorText(conv)) === '', 3000, 'caixa vazia depois de enviar');
};
const customerSays = (conv, text) => gadget(conv).evaluate((t) => window.customerSays(t), text);
const quiet = async (conv, ms = 4000) => {
  await sleep(ms);
  return editorText(conv);
};

const C1 = '11111111-1111-4111-8111-111111111111';
const C2 = '22222222-2222-4222-8222-222222222222';
const C3 = '33333333-3333-4333-8333-333333333333';
const C4 = '44444444-4444-4444-8444-444444444444';
const C6 = '66666666-6666-4666-8666-666666666666';
const C7 = '77777777-7777-4777-8777-777777777777';

await step('tela: extensão vê a lista (status no popup)', async () => {
  await until(async () => (await worker.evaluate(() => chrome.storage.session.get('screen'))).screen?.list, 10000, 'screen.list');
});
await sleep(8500); // a lista precisa ficar estável (SETTLE_MS) para cards novos contarem como cliente novo

// ------------------------------------------------------------ regressão: modo "Escrever para eu enviar" + palavra-chave
await step('modo escrever: saudação aparece escrita ao abrir cliente novo (antes da resposta por palavra-chave)', async () => {
  await page.evaluate(([c]) => window.addClient('Maria Silva', c, 'Bom dia, ESQUECI A SENHA do certificado'), [C1]);
  await sleep(1500);
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  const text = await until(async () => (await editorText(C1)) || null, 10000, 'saudação escrita');
  assert.match(text, /^(Bom dia|Boa tarde|Boa noite), Maria! Meu nome é Ana e vou cuidar do seu atendimento\. Como posso te ajudar\?$/);
  assert.equal(await quiet(C1, 2500), text, 'nada foi enviado nem trocado sozinho');
});

await step('palavra-chave: depois que você envia a saudação, a resposta de "esqueci a senha" aparece para confirmar', async () => {
  await send(C1);
  const text = await until(async () => (await editorText(C1)) || null, 8000, 'resposta escrita');
  assert.equal(text, R_SENHA);
  await sleep(2500);
  assert.equal(await editorText(C1), R_SENHA, 'continua só escrita (não envia sozinha)');
  const sent = await gadget(C1).evaluate(() => window.sent.length);
  assert.equal(sent, 1, 'só a saudação foi enviada');
  const l = await log();
  assert.equal(l[0].action, 'sugerida');
  assert.equal(l[0].keyword, 'esqueci a senha');
  assert.equal(l[1].action, 'escrita');
});

await step('palavra-chave: nova mensagem com acento/maiúsculas no meio da frase ("Meu CERTIFICADO VENCÍDO...")', async () => {
  await send(C1);
  await customerSays(C1, 'É A3. Mas o meu CERTIFICADO VENCÍDO ontem, e agora?');
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta vencido'), R_VENCIDO);
});

await step('palavra-chave: não repete a mesma resposta na conversa', async () => {
  await send(C1);
  await customerSays(C1, 'esqueci a senha de novo kkk');
  assert.equal(await quiet(C1), '', 'não sugeriu "esqueci a senha" pela segunda vez');
});

await step('palavra-chave: várias de uma vez — já usadas ficam de fora, vale a próxima', async () => {
  await customerSays(C1, 'certificado vencido, quero instalar certificado novo');
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta instalar'), R_INSTALAR);
  await send(C1);
});

await step('palavra-chave: mensagem sem correspondência e palavra parecida ("senhas") não disparam', async () => {
  const items = (await storage.get('replies')).replies.items;
  await storage.set({ replies: { enabled: true, items: [...items, { id: 'x-senha', keywords: ['senha'], text: 'Resposta senha', enabled: true }] } });
  await sleep(500);
  await customerSays(C1, 'obrigado, tudo certo');
  await customerSays(C1, 'vou trocar as senhas depois');
  assert.equal(await quiet(C1), '');
});

await step('palavra-chave: não escreve por cima do que você está digitando', async () => {
  await customerSays(C1, 'qual minha senha?');
  await gadget(C1).click('.ProseMirror');
  await page.keyboard.type('Estou verificando');
  await sleep(4000);
  assert.equal(await editorText(C1), 'Estou verificando');
  await send(C1); // a resposta pendente entra quando a caixa fica vazia
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta senha depois'), 'Resposta senha');
  await send(C1);
});

await step('palavra-chave: aviso do sistema no meio da tela não conta como cliente', async () => {
  const items = (await storage.get('replies')).replies.items;
  await storage.set({ replies: { enabled: true, items: [...items, { id: 'x-transf', keywords: ['transferida'], text: 'nao devia', enabled: true }] } });
  await sleep(500);
  await gadget(C1).evaluate(() => window.systemSays('Conversa transferida'));
  assert.equal(await quiet(C1), '');
});

await step('palavra-chave: resposta desativada não dispara; ativada volta a disparar', async () => {
  const items = (await storage.get('replies')).replies.items.map((i) => ({ ...i, enabled: i.id !== 'x-boleto' }));
  items.push({ id: 'x-boleto', keywords: ['boleto'], text: 'Segue o boleto', enabled: false });
  await storage.set({ replies: { enabled: true, items } });
  await sleep(500);
  await customerSays(C1, 'manda o boleto');
  assert.equal(await quiet(C1), '', 'desativada');
  await storage.set({ replies: { enabled: true, items: items.map((i) => (i.id === 'x-boleto' ? { ...i, enabled: true } : i)) } });
  await customerSays(C1, 'cadê o boleto?');
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'boleto ativo'), 'Segue o boleto');
  await send(C1);
});

await step('palavra-chave: painel desligado não dispara', async () => {
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-nf', keywords: ['nota fiscal'], text: 'Nota', enabled: true });
  await storage.set({ replies: { ...r, enabled: false } });
  await sleep(500);
  await customerSays(C1, 'preciso da nota fiscal');
  assert.equal(await quiet(C1), '');
  await storage.set({ replies: { ...r, enabled: true } });
});

await step('estrutura real: anexo do cliente não dispara (nome do arquivo não é mensagem)', async () => {
  await gadget(C1).evaluate(() => window.customerSendsFile('certificado vencido nota fiscal boleto.pdf'));
  assert.equal(await quiet(C1), '');
});

await step('estrutura real: popup mostra quantas mensagens leu de cada lado', async () => {
  const { screen } = await worker.evaluate(() => chrome.storage.session.get('screen'));
  const counts = await gadget(C1).evaluate(() => ({
    in: document.querySelectorAll('[data-automation-id="message-group-message"]:not(._outbound_1pkuq_32)').length,
    out: document.querySelectorAll('[data-automation-id="message-group-message"]._outbound_1pkuq_32').length,
  }));
  assert.equal(screen.inbound, counts.in);
  assert.equal(screen.outbound, counts.out);
  assert.equal(screen.bot, 0);
});

await step('estrutura real: cliente conta o problema para o robô antes da transferência → resposta aparece', async () => {
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-dup', keywords: ['segunda via'], text: 'Segunda via: {cliente}', enabled: true });
  await storage.set({ replies: r });
  await page.evaluate(([c]) => window.addClient('Rita Alves', c), [C6]);
  await until(() => gadget(C6)?.evaluate(() => Boolean(window.botSays)).catch(() => false), 5000, 'iframe Rita');
  await gadget(C6).evaluate(() => {
    window.botSays('Olá! Digite 1 para certificado, 2 para boleto');
    window.customerSays('1. quero a segunda via do certificado');
    window.botSays('Certo! Transferindo para um atendente.');
  });
  await sleep(1500);
  await page.click(`#ember-${C6.slice(0, 8)} button`);
  const g = await until(async () => (await editorText(C6)) || null, 10000, 'saudação Rita');
  assert.match(g, /Rita! Meu nome é Ana/, 'saudação primeiro');
  await send(C6);
  assert.equal(await until(async () => (await editorText(C6)) || null, 8000, 'resposta Rita'), 'Segunda via: Rita');
  const { screen } = await worker.evaluate(() => chrome.storage.session.get('screen'));
  assert.equal(screen.bot, 2);
  await send(C6);
});

await step('detecção automática de reserva (tela sem os atributos do Genesys) continua funcionando', async () => {
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-gen', keywords: ['reembolso'], text: 'Sobre o reembolso…', enabled: true });
  await storage.set({ replies: r });
  await page.evaluate(([c]) => window.addClient('Lia Costa', c, 'oi', '&generic=1'), [C7]);
  await sleep(1500);
  await page.click(`#ember-${C7.slice(0, 8)} button`);
  await until(async () => (await editorText(C7)) || null, 10000, 'saudação Lia');
  await send(C7);
  await customerSays(C7, 'quero meu REEMBOLSO');
  assert.equal(await until(async () => (await editorText(C7)) || null, 8000, 'resposta genérica'), 'Sobre o reembolso…');
  await send(C7);
  await gadget(C7).evaluate(() => window.systemSays('reembolso transferida'));
  await gadget(C7).evaluate(() => window.customerSaysHinted('nota fiscal por favor'));
  assert.equal(await until(async () => (await editorText(C7)) || null, 8000, 'pista inbound na classe'), 'Nota');
  await send(C7);
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await sleep(1500);
});

await step('caso real: resposta cadastrada DEPOIS que o cliente escreveu também aparece', async () => {
  await customerSays(C1, 'Olá boa tarde');
  await customerSays(C1, 'Tentei com a chave q me passaram, e também da erro');
  assert.equal(await quiet(C1, 3000), '', 'ainda não há palavra-chave para isso');
  let { screen } = await worker.evaluate(() => chrome.storage.session.get('screen'));
  assert.match(screen.kwNote, /nenhuma palavra-chave ativa/);
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-chave', keywords: ['Chave'], text: 'Qual seria o modelo do seu certificado?', enabled: true });
  await storage.set({ replies: r });
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta depois do cadastro'), 'Qual seria o modelo do seu certificado?');
  ({ screen } = await worker.evaluate(() => chrome.storage.session.get('screen')));
  await send(C1);
  await sleep(2500);
  ({ screen } = await worker.evaluate(() => chrome.storage.session.get('screen')));
  assert.match(screen.kwNote, /cliente ainda não escreveu depois da sua última resposta/);
});

await step('popup explica por que a resposta ainda não apareceu (caixa ocupada)', async () => {
  await gadget(C1).click('.ProseMirror');
  await page.keyboard.type('rascunho');
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-wpp', keywords: ['whatsapp'], text: 'Resposta whatsapp', enabled: true });
  await storage.set({ replies: r });
  await customerSays(C1, 'posso falar pelo whatsapp?');
  await until(async () => /esperando a caixa de mensagem ficar vazia/.test((await worker.evaluate(() => chrome.storage.session.get('screen'))).screen.kwNote), 8000, 'nota caixa ocupada');
  await send(C1);
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta whatsapp'), 'Resposta whatsapp');
  await send(C1);
});

await step('caso real 2: "Instalar" / "Esqueci a senha do meu BIRD id" / "Obg" depois do lembrete automático', async () => {
  const MODELO = 'Qual seria modelo do seu certificado? A1(Arquivo .pfx), A3 (Token ou SmartCard) ou BirdId(App no celular)?';
  const OBG = '✨ Por nada! Sempre que precisar, estamos à disposição para te ajudar. 💚😊';
  const C9 = '99999999-9999-4999-8999-999999999999';
  const items = [
    ['esqueci', MODELO], ['certificado', MODELO], ['instalar', MODELO], ['obg', OBG], ['obrigado', OBG], ['obrigada', OBG],
  ].map(([k, t], i) => ({ id: 'real2-' + i, keywords: [k], text: t, enabled: true }));
  const r = (await storage.get('replies')).replies;
  await storage.set({ replies: { ...r, items } }); // só as respostas do seu cadastro real
  await page.evaluate(([c]) => window.addClient('Antônio Alves', c, 'Oi'), [C9]);
  await sleep(1500);
  await page.click(`#ember-${C9.slice(0, 8)} button`);
  await until(async () => (await editorText(C9)) || null, 10000, 'saudação');
  await send(C9);
  await customerSays(C9, 'LEMBRETE AUTOMÁTICO PARA USUÁRIO: Ei, você ainda está por aí? Nos envie uma mensagem para não deixar nosso atendimento encerrar por inatividade.');
  await sleep(1500);
  await gadget(C9).click('.ProseMirror');
  await page.keyboard.type('ll');
  await send(C9);
  await customerSays(C9, 'Oi');
  await sleep(1500);
  await gadget(C9).click('.ProseMirror');
  await page.keyboard.type('ok');
  await send(C9);
  await customerSays(C9, 'Instalar');
  await customerSays(C9, 'Esqueci a senha do meu BIRD id');
  await customerSays(C9, 'Obg');
  assert.equal(await until(async () => (await editorText(C9)) || null, 8000, 'resposta caso real 2'), MODELO);
  await send(C9);
  await storage.set({ replies: r });
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await sleep(1500);
});

await step('saudação pausada (botão geral) também pausa as respostas', async () => {
  const { config } = await storage.get('config');
  await storage.set({ config: { ...config, enabled: false } });
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-p', keywords: ['pausa'], text: 'nao devia', enabled: true });
  await storage.set({ replies: r });
  await sleep(500);
  await customerSays(C1, 'teste pausa');
  assert.equal(await quiet(C1), '');
  await storage.set({ config: { ...config, enabled: true }, enabledAt: Date.now() });
  await sleep(1500);
});

await step('modo escrever: cliente que já recebeu saudação não recebe de novo ao reabrir', async () => {
  await page.evaluate(([c]) => window.addClient('Pedro Lima', c, 'oi'), [C2]);
  await sleep(1500);
  await page.click(`#ember-${C2.slice(0, 8)} button`);
  const g = await until(async () => (await editorText(C2)) || null, 10000, 'saudação Pedro');
  assert.match(g, /Pedro! Meu nome é Ana/);
  await send(C2);
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await sleep(2500);
  await page.click(`#ember-${C2.slice(0, 8)} button`);
  assert.equal(await quiet(C2, 3500), '');
});

// ------------------------------------------------------------ regressão: modo "Enviar sozinho"
await step('modo automático: cliente novo recebe a saudação sozinho e volta para a conversa onde você estava', async () => {
  const { config } = await storage.get('config');
  await storage.set({ config: { ...config, mode: 'auto', delaySec: 1 }, enabledAt: Date.now() });
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await sleep(1000);
  await page.evaluate(([c]) => window.addClient('João Souza', c, 'boa tarde, esqueci a senha'), [C3]);
  await until(() => gadget(C3)?.evaluate(() => window.sent.length).catch(() => 0), 25000, 'saudação automática enviada');
  const sent = await gadget(C3).evaluate(() => window.sent);
  assert.match(sent[0], /João! Meu nome é Ana/);
  await until(
    () => page.evaluate(([c]) => document.querySelector(`#ember-${c.slice(0, 8)}`).classList.contains('is-selected'), [C1]),
    8000,
    'voltou para Maria',
  );
  const l = await log();
  assert.equal(l.find((e) => e.action === 'enviada')?.customer, 'João');
});

await step('modo automático + palavra-chave: resposta ao "esqueci a senha" do João fica escrita (não é enviada sozinha)', async () => {
  await page.click(`#ember-${C3.slice(0, 8)} button`);
  assert.equal(await until(async () => (await editorText(C3)) || null, 8000, 'resposta João'), R_SENHA);
  await sleep(2500);
  assert.equal((await gadget(C3).evaluate(() => window.sent)).length, 1, 'só a saudação foi enviada');
});

await step('modo automático: resposta sugerida esperando confirmação não trava a saudação de outro cliente', async () => {
  // A caixa do João tem a resposta sugerida (não confirmada). Chega a Clara.
  await page.evaluate(([c]) => window.addClient('Clara Dias', c, 'olá'), [C4]);
  await until(() => gadget(C4)?.evaluate(() => window.sent.length).catch(() => 0), 25000, 'saudação Clara');
  assert.match((await gadget(C4).evaluate(() => window.sent))[0], /Clara! Meu nome é Ana/);
  assert.equal(await editorText(C3), R_SENHA, 'a sugestão continua na conversa do João');
});

await step('modo automático: texto digitado por você continua bloqueando (comportamento antigo preservado)', async () => {
  await until(
    () => page.evaluate(([c]) => document.querySelector(`#ember-${c.slice(0, 8)}`).classList.contains('is-selected'), [C3]),
    8000,
    'voltou para João',
  );
  await gadget(C3).click('.ProseMirror');
  await page.keyboard.press('End');
  await page.keyboard.type(' (editado)');
  const C5 = '55555555-5555-4555-8555-555555555555';
  await page.evaluate(([c]) => window.addClient('Bruno Reis', c, 'oi'), [C5]);
  await sleep(9000);
  assert.equal((await gadget(C5).evaluate(() => window.sent)).length, 0, 'não abriu outro cliente com seu rascunho na caixa');
  const { screen } = await worker.evaluate(() => chrome.storage.session.get('screen'));
  assert.match(screen.note, /esperando você enviar ou apagar/);
  await send(C3);
  await until(() => gadget(C5).evaluate(() => window.sent.length), 25000, 'saudação Bruno depois de liberar');
});

await step('modo automático: outro cliente novo esperando a saudação não segura a resposta da conversa aberta', async () => {
  const { config } = await storage.get('config');
  await storage.set({ config: { ...config, agentName: '' } }); // sem "Seu nome" o automático não consegue cumprimentar
  const C8 = '88888888-8888-4888-8888-888888888888';
  await page.evaluate(([c]) => window.addClient('Novo Cliente', c, 'oi'), [C8]);
  await send(C3);
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await sleep(1500);
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-auto', keywords: ['protocolo'], text: 'Seu protocolo é…', enabled: true });
  await storage.set({ replies: r });
  await customerSays(C1, 'qual meu protocolo?');
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta com cliente novo pendente'), 'Seu protocolo é…');
  await send(C1);
  assert.equal((await gadget(C8).evaluate(() => window.sent)).length, 0);
  await storage.set({ config });
});

await step('configuração antiga no modo API (removido): a tela trata como “Escrever para eu enviar” e as respostas continuam', async () => {
  const { config } = await storage.get('config');
  await storage.set({ config: { ...config, mode: 'api', region: 'sae1.pure.cloud', clientId: 'abc-123' } });
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'x-api', keywords: ['cancelar pedido'], text: 'Qual o número do pedido?', enabled: true });
  await storage.set({ replies: r });
  await send(C3);
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await sleep(1500);
  await customerSays(C1, 'quero CANCELAR o pedido... digo, cancelar pedido');
  assert.equal(await until(async () => (await editorText(C1)) || null, 8000, 'resposta com config antiga'), 'Qual o número do pedido?');
  await sleep(2500);
  assert.equal(await editorText(C1), 'Qual o número do pedido?', 'não foi enviada sozinha');
  await send(C1);
  await storage.set({ config: { ...config, mode: 'auto' } });
});

// ------------------------------------------------------------ popup
const popup = await context.newPage();
await popup.goto(`chrome-extension://${extId}/popup.html`);

await step('popup: telas antigas carregam a configuração salva (modo, mensagem, nome, pausa)', async () => {
  await popup.waitForSelector('#template');
  assert.equal(await popup.inputValue('#template'), TEMPLATE);
  assert.equal(await popup.inputValue('#agent-name'), AGENT);
  assert.equal(await popup.isChecked('input[name="mode"][value="auto"]'), true);
  assert.equal(await popup.isChecked('#enabled'), true);
  const logText = await popup.textContent('#log');
  assert.match(logText, /enviada/);
  assert.match(logText, /resposta “[^”]+” escrita para você enviar/);
});

await step('popup: salvar a saudação e trocar de modo continuam funcionando', async () => {
  await popup.fill('#template', 'Olá {cliente}, aqui é {agente}.');
  await popup.click('#save');
  await until(async () => (await storage.get('config')).config.template === 'Olá {cliente}, aqui é {agente}.', 3000, 'template salvo');
  await popup.click('input[name="mode"][value="write"] + span');
  await until(async () => (await storage.get('config')).config.mode === 'write', 3000, 'modo salvo');
  const { replies } = await storage.get('replies');
  assert.ok(replies.items.length >= 3, 'respostas intactas');
  // os botões de variável da saudação não mexem nas respostas e vice-versa
  await popup.click('.chip[data-var="{cliente}"]');
  assert.match(await popup.inputValue('#template'), /\{cliente\}$/);
  await popup.fill('#template', TEMPLATE);
  await popup.click('#save');
});

const chips = () => popup.$$eval('#kw-keys .kw-key-text', (els) => els.map((e) => e.textContent));
const typeKey = async (text, how = 'Enter') => {
  await popup.fill('#kw-key-input', text);
  if (how === 'Enter') await popup.press('#kw-key-input', 'Enter');
  else await popup.click('#kw-key-add');
};

await step('popup: sem opção de API (botões, campos e textos removidos)', async () => {
  assert.equal(await popup.$('input[name="mode"][value="api"]'), null);
  for (const id of ['setup', 'region', 'client-id', 'connect', 'disconnect', 'copy', 'connect-msg', 'redirect']) {
    assert.equal(await popup.$(`#${id}`), null, `#${id} ainda existe`);
  }
  assert.equal(await popup.$$eval('input[name="mode"]', (els) => els.length), 2);
  assert.doesNotMatch(await popup.textContent('body'), /\bAPI\b|Client ID|Conectar/i);
  assert.equal(await popup.isChecked('input[name="mode"][value="write"]'), true, 'modo salvo continua marcado');
});

await step('popup: cadastrar mensagem com uma chave', async () => {
  await popup.click('#kw summary');
  await popup.click('#kw-new');
  assert.equal(await popup.textContent('#kw-save'), 'Adicionar mensagem');
  await popup.fill('#kw-text', 'Para a 2ª via do boleto, acesse o site.');
  await typeKey('2ª via do boleto');
  assert.deepEqual(await chips(), ['2ª via do boleto']);
  assert.equal(await popup.inputValue('#kw-key-input'), '', 'campo limpo para a próxima chave');
  assert.equal(await popup.textContent('#kw-key-count'), '(1)');
  await popup.click('#kw-save');
  const item = await until(async () => (await storage.get('replies')).replies.items.find((i) => i.text === 'Para a 2ª via do boleto, acesse o site.'), 3000, 'salvo');
  assert.deepEqual(item.keywords, ['2ª via do boleto']);
  assert.equal(await popup.isHidden('#kw-form'), true);
});

await step('popup: cadastrar mensagem adicionando várias chaves uma de cada vez', async () => {
  await popup.click('#kw-new');
  await typeKey('token travado'); // Enter
  await typeKey('token bloqueado', 'button'); // botão Adicionar
  await popup.fill('#kw-key-input', 'A3 não reconhece'); // digitada e não confirmada: entra ao salvar
  assert.deepEqual(await chips(), ['token travado', 'token bloqueado']);
  await popup.fill('#kw-text', 'Vamos resolver! ');
  await popup.click('.kw-chip[data-var="{cliente}"]');
  assert.equal(await popup.inputValue('#template'), TEMPLATE, 'chip da resposta não mexe na saudação');
  await popup.click('#kw-save');
  const item = await until(async () => (await storage.get('replies')).replies.items.find((i) => i.keywords.includes('token travado')), 3000, 'salvo');
  assert.deepEqual(item.keywords, ['token travado', 'token bloqueado', 'A3 não reconhece']);
  assert.equal(item.text, 'Vamos resolver! {cliente}');
  assert.equal(item.enabled, true);
  assert.equal(await popup.isHidden('#kw-form'), true);
});

await step('popup: exemplo “Olá! Como posso ajudar você hoje?” com bom dia / boa tarde / olá / oi / tudo bem', async () => {
  await popup.click('#kw-new');
  await popup.fill('#kw-text', 'Olá! Como posso ajudar você hoje?');
  await typeKey('bom dia');
  await popup.type('#kw-key-input', 'boa tarde,'); // vírgula também confirma
  await typeKey('olá, oi; tudo bem'); // várias de uma vez
  assert.deepEqual(await chips(), ['bom dia', 'boa tarde', 'olá', 'oi', 'tudo bem']);
  assert.equal(await popup.textContent('#kw-key-count'), '(5)');
  await popup.click('#kw-save');
  const item = await until(async () => (await storage.get('replies')).replies.items.find((i) => i.text === 'Olá! Como posso ajudar você hoje?'), 3000, 'salvo');
  assert.deepEqual(item.keywords, ['bom dia', 'boa tarde', 'olá', 'oi', 'tudo bem']);
  // lista mostra todas as chaves da mensagem
  const tags = await popup.locator('.kw-item', { hasText: 'Como posso ajudar' }).locator('.kw-tag').allTextContents();
  assert.deepEqual(tags, ['bom dia', 'boa tarde', 'olá', 'oi', 'tudo bem']);
  // o teste do painel acha a mesma mensagem por qualquer uma das chaves
  for (const msg of ['Bom dia!', 'boa TARDE', 'Ola', 'oi tudo certo?', 'tudo bem?']) {
    await popup.fill('#kw-try', msg);
    assert.match(await popup.textContent('#kw-try-result'), /Como posso ajudar você hoje/, msg);
  }
  await popup.fill('#kw-try', 'oitenta');
  assert.doesNotMatch(await popup.textContent('#kw-try-result'), /Como posso ajudar/);
  await popup.fill('#kw-try', '');
});

await step('popup: chave repetida é recusada (na mesma mensagem e em outra mensagem)', async () => {
  await popup.click('#kw-new');
  await popup.fill('#kw-text', 'x');
  await typeKey('Bom Dia');
  assert.match(await popup.textContent('#kw-key-msg'), /“Bom Dia” já dispara outra mensagem \(“Olá! Como posso ajudar/);
  assert.deepEqual(await chips(), []);
  assert.equal(await popup.inputValue('#kw-key-input'), 'Bom Dia', 'chave recusada fica no campo para corrigir');
  await typeKey('estorno');
  await typeKey('ESTORNO');
  assert.match(await popup.textContent('#kw-key-msg'), /já está nesta mensagem/);
  assert.deepEqual(await chips(), ['estorno']);
  // salvar com chave inválida ainda digitada não grava
  await popup.click('#kw-save');
  assert.match(await popup.textContent('#kw-form-msg'), /Confira a chave digitada/);
  assert.ok(!(await storage.get('replies')).replies.items.some((i) => i.keywords.includes('estorno')), 'não gravou');
  await popup.click('#kw-cancel');
});

await step('popup: validação (sem chave / sem mensagem)', async () => {
  await popup.click('#kw-new');
  await popup.fill('#kw-key-input', ' , ');
  await popup.fill('#kw-text', 'x');
  await popup.click('#kw-save');
  assert.match(await popup.textContent('#kw-form-msg'), /pelo menos uma chave/);
  await typeKey('abc');
  await popup.fill('#kw-text', '   ');
  await popup.click('#kw-save');
  assert.match(await popup.textContent('#kw-form-msg'), /Escreva a mensagem/);
  await popup.click('#kw-cancel');
  assert.ok(!(await storage.get('replies')).replies.items.some((i) => i.keywords.includes('abc')), 'cancelar não grava');
});

await step('popup: pesquisar (sem acento/maiúsculas, por palavra-chave ou resposta)', async () => {
  await popup.fill('#kw-search', 'NAO RECONHECE');
  await until(async () => (await popup.$$('.kw-item')).length === 1, 2000, '1 resultado');
  await popup.fill('#kw-search', 'sistema operacional');
  assert.match(await popup.textContent('.kw-item'), /instalar certificado/);
  await popup.fill('#kw-search', 'zzzz');
  assert.match(await popup.textContent('#kw-list'), /Nenhuma resposta encontrada/);
  await popup.fill('#kw-search', '');
});

await step('popup: editar uma chave sem apagar a mensagem', async () => {
  const before = (await storage.get('replies')).replies.items.find((i) => i.keywords.includes('token travado'));
  await popup.locator('.kw-item', { hasText: 'token travado' }).locator('.kw-edit').click();
  assert.equal(await popup.textContent('#kw-save'), 'Salvar alterações');
  assert.deepEqual(await chips(), ['token travado', 'token bloqueado', 'A3 não reconhece']);
  await popup.click('#kw-keys .kw-key-text >> text=token bloqueado');
  await popup.fill('.kw-key-edit', 'token bloqueou');
  await popup.press('.kw-key-edit', 'Enter');
  assert.deepEqual(await chips(), ['token travado', 'token bloqueou', 'A3 não reconhece']);
  // editar para uma chave que já existe é recusado e continua editando
  await popup.click('#kw-keys .kw-key-text >> text=token travado');
  await popup.fill('.kw-key-edit', 'Token Bloqueou');
  await popup.press('.kw-key-edit', 'Enter');
  assert.match(await popup.textContent('#kw-key-msg'), /já está nesta mensagem/);
  await popup.press('.kw-key-edit', 'Escape'); // desiste: volta ao que era
  assert.deepEqual(await chips(), ['token travado', 'token bloqueou', 'A3 não reconhece']);
  assert.equal(await popup.isVisible('#kw-form'), true, 'Esc na chave não fecha o formulário');
  await popup.click('#kw-save');
  const item = await until(async () => {
    const it = (await storage.get('replies')).replies.items.find((i) => i.id === before.id);
    return it && it.keywords.includes('token bloqueou') ? it : null;
  }, 3000, 'editado');
  assert.deepEqual(item.keywords, ['token travado', 'token bloqueou', 'A3 não reconhece']);
  assert.equal(item.text, before.text, 'mensagem intacta');
  assert.equal(item.createdAt, before.createdAt);
});

await step('popup: remover uma chave sem apagar a mensagem', async () => {
  const before = (await storage.get('replies')).replies.items.find((i) => i.keywords.includes('token travado'));
  await popup.locator('.kw-item', { hasText: 'token travado' }).locator('.kw-edit').click();
  await popup.click('#kw-keys .kw-key:has-text("token bloqueou") .kw-key-remove');
  await popup.click('#kw-keys .kw-key:has-text("A3 não reconhece") .kw-key-remove');
  assert.deepEqual(await chips(), ['token travado']);
  await popup.fill('#kw-text', 'Texto novo');
  await popup.click('#kw-save');
  const item = await until(async () => (await storage.get('replies')).replies.items.find((i) => i.text === 'Texto novo'), 3000, 'editado');
  assert.equal(item.id, before.id, 'mesma mensagem');
  assert.deepEqual(item.keywords, ['token travado']);
  // a chave removida fica livre para outra mensagem
  await popup.click('#kw-new');
  await typeKey('A3 não reconhece');
  assert.deepEqual(await chips(), ['A3 não reconhece']);
  await popup.click('#kw-cancel');
});

await step('popup: registros antigos com a mesma chave em duas mensagens abrem, avisam e salvam', async () => {
  const r = (await storage.get('replies')).replies;
  r.items.push({ id: 'legado', keywords: ['segunda via', 'boleto'], text: 'Registro antigo', enabled: true });
  await storage.set({ replies: r });
  await popup.locator('.kw-item', { hasText: 'Registro antigo' }).locator('.kw-edit').click();
  assert.deepEqual(await chips(), ['segunda via', 'boleto']);
  assert.match(await popup.getAttribute('#kw-keys .kw-key:has-text("segunda via")', 'class'), /clash/);
  await popup.click('#kw-keys .kw-key-text >> text=segunda via');
  await popup.fill('.kw-key-edit', 'Segunda Via');
  await popup.press('.kw-key-edit', 'Enter'); // só corrigir a escrita é permitido
  assert.deepEqual(await chips(), ['Segunda Via', 'boleto']);
  await popup.click('#kw-save');
  await until(async () => (await storage.get('replies')).replies.items.find((i) => i.id === 'legado')?.keywords[0] === 'Segunda Via', 3000, 'salvo');
  const items = (await storage.get('replies')).replies.items;
  r.items = items.filter((i) => i.id !== 'legado');
  await storage.set({ replies: r });
});

await step('tela: cada chave da mensagem “Olá! Como posso ajudar…” dispara a mesma mensagem (uma vez por conversa)', async () => {
  assert.equal((await storage.get('config')).config.mode, 'write');
  await page.bringToFront();
  const OLA = 'Olá! Como posso ajudar você hoje?';
  const cases = [
    ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Carla Dias', 'BOM DIA!!'],
    ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'Davi Melo', 'oi, tudo certo?'],
    ['cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'Elisa Reis', 'Olá, tudo bem?'],
  ];
  for (const [conv, name, msg] of cases) {
    await page.evaluate(([c, n]) => window.addClient(n, c, 'Preciso de uma informação'), [conv, name]);
    await sleep(1500);
    await page.click(`#ember-${conv.slice(0, 8)} button`);
    const g = await until(async () => (await editorText(conv)) || null, 10000, `saudação ${name}`);
    assert.match(g, new RegExp(`${name.split(' ')[0]}! Meu nome é Ana`));
    await send(conv);
    await customerSays(conv, msg);
    assert.equal(await until(async () => (await editorText(conv)) || null, 8000, `resposta para “${msg}”`), OLA, msg);
    await send(conv);
  }
  // outra chave da mesma mensagem na mesma conversa: não repete
  const [last] = cases.at(-1);
  await customerSays(last, 'boa tarde');
  assert.equal(await quiet(last, 4000), '', 'mesma mensagem não é sugerida de novo na conversa');
  await popup.bringToFront();
});

await step('popup: ativar/desativar', async () => {
  const li = popup.locator('.kw-item', { hasText: 'Texto novo' });
  await li.locator('.switch').click();
  await until(async () => (await storage.get('replies')).replies.items.find((i) => i.text === 'Texto novo').enabled === false, 3000, 'desativada');
  assert.match(await li.getAttribute('class'), /off/);
  await li.locator('.switch').click();
  await until(async () => (await storage.get('replies')).replies.items.find((i) => i.text === 'Texto novo').enabled === true, 3000, 'ativada');
});

await step('popup: testar mensagem mostra a resposta escolhida', async () => {
  await popup.fill('#kw-try', 'Bom dia! Meu Certificado Vencido e esqueci a senha');
  const out = await popup.textContent('#kw-try-result');
  assert.match(out, /^Palavra-chave “esqueci a senha” \(nº 1\) → Entendi! Qual é o modelo/, 'a de cima ganha');
  assert.match(out, /Também combinam: “certificado vencido” \(nº 2\)/);
  await popup.fill('#kw-try', 'nada a ver');
  assert.match(await popup.textContent('#kw-try-result'), /Nenhuma resposta ativa/);
});

await step('popup: excluir pede confirmação', async () => {
  const li = popup.locator('.kw-item', { hasText: 'Texto novo' });
  await li.locator('.kw-delete').click();
  assert.equal(await li.locator('.kw-delete').textContent(), 'Confirmar exclusão');
  assert.ok((await storage.get('replies')).replies.items.some((i) => i.text === 'Texto novo'), 'ainda não excluiu');
  await li.locator('.kw-delete').click();
  await until(async () => !(await storage.get('replies')).replies.items.some((i) => i.text === 'Texto novo'), 3000, 'excluída');
});

await step('popup: ligar/desligar o recurso', async () => {
  await popup.click('#kw .kw-head .switch');
  await until(async () => (await storage.get('replies')).replies.enabled === false, 3000, 'desligado');
  await popup.click('#kw .kw-head .switch');
  await until(async () => (await storage.get('replies')).replies.enabled === true, 3000, 'ligado');
});

// ------------------------------------------------------------ v1.4: prioridade, repetir, envio, contadores, juntar, exportar/importar
const MODELO = 'Qual seria modelo do seu certificado? A1(Arquivo .pfx), A3 (Token ou SmartCard) ou BirdId(App no celular)?';
const OBG = '✨ Por nada! Sempre que precisar, estamos à disposição para te ajudar. 💚😊';
const order = async () => (await storage.get('replies')).replies.items.map((i) => i.id);
const stats = async () => (await storage.get('replyStats')).replyStats || {};
const kwNote = async () => (await worker.evaluate(() => chrome.storage.session.get('screen'))).screen?.kwNote || '';
const tryText = async (msg) => {
  await popup.fill('#kw-try', msg);
  return popup.textContent('#kw-try-result');
};
async function openNewClient(conv, name) {
  await page.evaluate(([c, n]) => window.addClient(n, c, 'Preciso de uma informação'), [conv, name]);
  await sleep(1500);
  await page.click(`#ember-${conv.slice(0, 8)} button`);
  await until(async () => (await editorText(conv)) || null, 10000, `saudação ${name}`);
  await send(conv);
}
const P1 = 'd1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1';
const P2 = 'd2d2d2d2-d2d2-4d2d-8d2d-d2d2d2d2d2d2';
let statsBefore = {};

await step('prioridade (popup): a de cima ganha; arrastar e as setas mudam a ordem; exceção da chave mais completa', async () => {
  await storage.set({
    replies: {
      enabled: true,
      items: [
        { id: 'p-obg', keywords: ['obrigada', 'obrigado', 'obg'], text: OBG, enabled: true },
        { id: 'p-modelo', keywords: ['esqueci', 'senha', 'instalar'], text: MODELO, enabled: true },
        { id: 'p-gen', keywords: ['certificado'], text: 'Sobre o certificado…', enabled: true },
        { id: 'p-venc', keywords: ['certificado vencido'], text: 'Vou te ajudar com isso! Seu certificado é A1 ou A3?', enabled: true },
      ],
    },
  });
  statsBefore = await stats();
  await popup.bringToFront();
  await until(async () => (await popup.$$('.kw-item')).length === 4, 3000, 'lista com 4');
  assert.deepEqual(await popup.$$eval('.kw-pos', (els) => els.map((e) => e.textContent)), ['1', '2', '3', '4']);
  let out = await tryText('obrigada Esqucia a senha do meu BIRD');
  assert.match(out, /^Palavra-chave “obrigada” \(nº 1\) → ✨ Por nada!/);
  assert.match(out, /Também combinam: “senha” \(nº 2\)\. Vale a que está mais acima na lista\./);
  // arrastar a mensagem do certificado para cima da do agradecimento (como a pessoa faria: com as duas à vista)
  await popup.$eval('#kw-list', (l) => { l.scrollTop = 0; });
  await popup.locator('.kw-item[data-id="p-obg"]').scrollIntoViewIfNeeded();
  await popup.locator('.kw-item[data-id="p-modelo"] .kw-handle').dragTo(popup.locator('.kw-item[data-id="p-obg"]'), { targetPosition: { x: 40, y: 4 } });
  await until(async () => (await order())[0] === 'p-modelo', 3000, 'ordem salva depois de arrastar');
  assert.deepEqual(await order(), ['p-modelo', 'p-obg', 'p-gen', 'p-venc']);
  out = await tryText('obrigada Esqucia a senha do meu BIRD');
  assert.match(out, /^Palavra-chave “senha” \(nº 1\) → Qual seria modelo/);
  // pelo teclado: clicar na alça e usar as setas
  await popup.focus('.kw-item[data-id="p-venc"] .kw-handle');
  for (let i = 1; i <= 3; i++) {
    await popup.keyboard.press('ArrowUp');
    await until(async () => (await order()).indexOf('p-venc') === 3 - i, 3000, `subiu ${i} com a seta`);
    await until(async () => popup.evaluate(() => document.activeElement?.closest('.kw-item')?.dataset.id === 'p-venc'), 3000, 'foco na alça');
  }
  for (let i = 1; i <= 3; i++) {
    await popup.keyboard.press('ArrowDown');
    await until(async () => (await order()).indexOf('p-venc') === i, 3000, `desceu ${i} com a seta`);
    await until(async () => popup.evaluate(() => document.activeElement?.closest('.kw-item')?.dataset.id === 'p-venc'), 3000, 'foco na alça');
  }
  // exceção: “certificado” está dentro de “certificado vencido” → a mais completa ganha mesmo estando abaixo
  out = await tryText('meu certificado vencido');
  assert.match(out, /^Palavra-chave “certificado vencido” \(nº 4\) → Vou te ajudar/);
  assert.match(out, /“certificado” \(nº 3\) perde para “certificado vencido”, que é mais completa\./);
  // com a pesquisa preenchida não dá para mover (a lista está filtrada)
  await popup.fill('#kw-search', 'obrigada');
  assert.equal(await popup.getAttribute('.kw-item[data-id="p-obg"] .kw-handle', 'aria-disabled'), 'true');
  assert.equal(await popup.textContent('.kw-item[data-id="p-obg"] .kw-pos'), '2', 'mostra a posição real na lista');
  await popup.fill('#kw-search', '');
  await popup.fill('#kw-try', '');
});

await step('prioridade (tela): a mesma mensagem do cliente sugere a mensagem que está mais acima', async () => {
  await page.bringToFront();
  await openNewClient(P1, 'Paula Reis');
  await customerSays(P1, 'obrigada Esqucia a senha do meu BIRD');
  assert.equal(await until(async () => (await editorText(P1)) || null, 8000, 'resposta P1'), MODELO, 'certificado acima do agradecimento');
  await send(P1);
  // agora o agradecimento vai para o topo (pelo painel, com a seta)
  await popup.bringToFront();
  await popup.focus('.kw-item[data-id="p-obg"] .kw-handle');
  await popup.keyboard.press('ArrowUp');
  await until(async () => (await order())[0] === 'p-obg', 3000, 'agradecimento no topo');
  await page.bringToFront();
  await openNewClient(P2, 'Rui Souza');
  await customerSays(P2, 'obrigada Esqucia a senha do meu BIRD');
  assert.equal(await until(async () => (await editorText(P2)) || null, 8000, 'resposta P2'), OBG, 'agradecimento acima do certificado');
  await send(P2);
});

await step('envio: enviada não volta na conversa; apagada sem enviar pode voltar; contadores', async () => {
  // logo depois de enviar em P2, troca de conversa na mesma hora (o envio de P2 é conferido quando ela voltar)
  await page.click(`#ember-${P1.slice(0, 8)} button`);
  await sleep(1500);
  await customerSays(P1, 'agora quero instalar de novo');
  assert.equal(await quiet(P1, 3500), '', 'a do certificado já foi enviada nesta conversa');
  await until(async () => /já foi enviada nesta conversa/.test(await kwNote()), 5000, 'aviso "já foi enviada"');
  await customerSays(P1, 'obrigado!');
  assert.equal(await until(async () => (await editorText(P1)) || null, 8000, 'agradecimento sugerido'), OBG);
  await until(async () => /esperando você enviar/.test(await kwNote()), 5000, 'aviso "esperando você enviar"');
  await gadget(P1).evaluate(() => {
    document.querySelector('.ProseMirror').textContent = ''; // você apagou a sugestão
  });
  await sleep(6500);
  await customerSays(P1, 'obrigada mesmo');
  assert.equal(await until(async () => (await editorText(P1)) || null, 8000, 'agradecimento de novo (não tinha sido enviado)'), OBG);
  await send(P1);
  await customerSays(P1, 'obg');
  assert.equal(await quiet(P1, 3500), '', 'enviado: não volta (sem a opção repetir)');
  // de volta a P2: o envio feito antes de trocar de conversa é reconhecido e a resposta não volta
  await page.click(`#ember-${P2.slice(0, 8)} button`);
  await sleep(1500);
  await customerSays(P2, 'obrigada de novo');
  assert.equal(await quiet(P2, 3500), '', 'P2: já enviada antes de trocar de conversa');
  await until(async () => /já foi enviada nesta conversa/.test(await kwNote()), 5000, 'P2: aviso "já foi enviada"');
  const s = await until(async () => {
    const st = await stats();
    return (st['p-obg']?.sent || 0) - (statsBefore['p-obg']?.sent || 0) === 2 ? st : null;
  }, 3000, 'P2 contada como enviada');
  const delta = (id, k) => (s[id]?.[k] || 0) - (statsBefore[id]?.[k] || 0);
  assert.deepEqual([delta('p-modelo', 'suggested'), delta('p-modelo', 'sent')], [1, 1]);
  assert.deepEqual([delta('p-obg', 'suggested'), delta('p-obg', 'sent')], [3, 2], 'P2: 1 e 1 · P1: sugerida 2, enviada 1');
  await page.click(`#ember-${P1.slice(0, 8)} button`);
  await sleep(1500);
  await popup.bringToFront();
  await until(async () => /^Sugerida \d+× · enviada \d+×$/.test(await popup.textContent('.kw-item[data-id="p-obg"] .kw-meta')), 3000, 'contador no painel');
  assert.equal(await popup.textContent('.kw-item[data-id="p-gen"] .kw-meta'), 'Ainda não foi sugerida');
});

await step('repetir na mesma conversa: opção da mensagem', async () => {
  await popup.locator('.kw-item[data-id="p-obg"] .kw-edit').click();
  assert.equal(await popup.inputValue('#kw-repeat'), '', 'padrão: só uma vez por conversa');
  await popup.selectOption('#kw-repeat', '0');
  await popup.click('#kw-save');
  await until(async () => (await storage.get('replies')).replies.items.find((i) => i.id === 'p-obg').repeatMin === 0, 3000, 'repetir salvo');
  assert.match(await popup.textContent('.kw-item[data-id="p-obg"] .kw-meta'), /repete quando o cliente escrever de novo$/);
  await page.bringToFront();
  await customerSays(P1, 'obrigado de novo, de verdade');
  assert.equal(await until(async () => (await editorText(P1)) || null, 8000, 'agradecimento repetido'), OBG);
  await send(P1);
  // de volta ao padrão
  await popup.bringToFront();
  await popup.locator('.kw-item[data-id="p-obg"] .kw-edit').click();
  assert.equal(await popup.inputValue('#kw-repeat'), '0');
  await popup.selectOption('#kw-repeat', '');
  await popup.click('#kw-save');
  await until(async () => (await storage.get('replies')).replies.items.find((i) => i.id === 'p-obg').repeatMin === null, 3000, 'repetir desligado');
});

await step('juntar mensagens com o mesmo texto (aviso + botão), somando contadores e o “já enviada”', async () => {
  const items = [['esqueci', MODELO], ['certificado', MODELO], ['instalar', MODELO], ['obg', OBG], ['obrigado', OBG], ['obrigada', OBG]].map(([k, t], i) => ({
    id: `m${i}`,
    keywords: [k],
    text: t,
    enabled: true,
  }));
  const at = Date.now();
  // a do certificado (m1) já tinha sido enviada na conversa P1 (que está aberta na tela) e numa outra conversa
  await storage.set({ replies: { enabled: true, items }, replyStats: { m0: { suggested: 1, sent: 1 }, m1: { suggested: 2, sent: 1 } }, 'k:conv-x:m1': at, [`k:${P1}:m1`]: at });
  await until(async () => (await popup.$$('.kw-dup')).length === 2, 3000, 'dois avisos');
  assert.match(await popup.textContent('.kw-dup'), /3 mensagens têm o mesmo texto \(“Qual seria modelo.*nas posições 1, 2, 3\. Juntas, viram uma só na posição 1, com as chaves: esqueci, certificado, instalar\./);
  await popup.click('.kw-dup .kw-merge');
  await until(async () => (await storage.get('replies')).replies.items.length === 4, 3000, 'juntou o primeiro grupo');
  let r = (await storage.get('replies')).replies.items;
  assert.deepEqual(r.map((i) => [i.id, i.keywords]), [['m0', ['esqueci', 'certificado', 'instalar']], ['m3', ['obg']], ['m4', ['obrigado']], ['m5', ['obrigada']]]);
  assert.match(await popup.textContent('#kw-io-msg'), /3 mensagens viraram uma só, com 3 chaves/);
  await until(async () => (await popup.$$('.kw-dup')).length === 1, 3000, 'sobrou um aviso');
  await popup.click('.kw-dup .kw-merge');
  await until(async () => (await storage.get('replies')).replies.items.length === 2, 3000, 'juntou o segundo grupo');
  r = (await storage.get('replies')).replies.items;
  assert.deepEqual(r.map((i) => [i.id, i.keywords]), [['m0', ['esqueci', 'certificado', 'instalar']], ['m3', ['obg', 'obrigado', 'obrigada']]]);
  assert.equal(await popup.isHidden('#kw-dups'), true, 'sem mais avisos');
  const s = await until(async () => {
    const st = await stats();
    return st.m0?.suggested === 3 ? st : null;
  }, 3000, 'contadores somados');
  assert.deepEqual([s.m0.suggested, s.m0.sent, 'm1' in s], [3, 2, false]);
  const k = await until(async () => {
    const got = await storage.get(['k:conv-x:m0', 'k:conv-x:m1']);
    return got['k:conv-x:m0'] ? got : null;
  }, 3000, '“já enviada” passou para a mensagem que ficou');
  assert.equal(k['k:conv-x:m0'], at);
  assert.equal('k:conv-x:m1' in k, false);
  assert.equal((await storage.get(`k:${P1}:m0`))[`k:${P1}:m0`], at);
  // na tela: depois de juntar, a mensagem que ficou também conta como já enviada em P1 e não volta
  await page.bringToFront();
  await customerSays(P1, 'esqueci a senha de novo');
  assert.equal(await quiet(P1, 3500), '', 'já enviada (veio da mensagem juntada)');
  await until(async () => /a resposta de “esqueci” já foi enviada nesta conversa/.test(await kwNote()), 5000, 'aviso "já foi enviada" depois de juntar');
  await gadget(P1).evaluate(() => window.agentSays('Certo, vou verificar.'));
  await popup.bringToFront();
});

await step('exportar e importar (juntar e substituir) as mensagens', async () => {
  const [download] = await Promise.all([popup.waitForEvent('download'), popup.click('#kw-export')]);
  assert.match(download.suggestedFilename(), /^respostas-genesys-\d{12}\.json$/);
  const filePath = await download.path();
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.equal(data.formato, 'saudacao-genesys-respostas');
  assert.deepEqual(data.mensagens, [
    { texto: MODELO, chaves: ['esqueci', 'certificado', 'instalar'], ativa: true, repetirAposMinutos: null },
    { texto: OBG, chaves: ['obg', 'obrigado', 'obrigada'], ativa: true, repetirAposMinutos: null },
  ]);
  assert.match(await popup.textContent('#kw-io-msg'), /2 mensagens salvas na pasta Downloads/);
  const chooseFile = async (file) => {
    const [chooser] = await Promise.all([popup.waitForEvent('filechooser'), popup.click('#kw-import')]);
    await chooser.setFiles(file);
  };
  // apaga a do agradecimento e importa o arquivo (juntar): ela volta no fim; a do certificado não duplica
  let r = (await storage.get('replies')).replies;
  await storage.set({ replies: { ...r, items: [r.items[0], { id: 'extra', keywords: ['extra'], text: 'Extra', enabled: true }] } });
  await chooseFile(filePath);
  await until(async () => popup.isVisible('#kw-import-ask'), 3000, 'pergunta como importar');
  assert.match(await popup.textContent('#kw-import-info'), /: 2 mensagens, 6 chaves\./);
  await popup.click('#kw-import-merge');
  await until(async () => (await storage.get('replies')).replies.items.length === 3, 3000, 'importou (juntar)');
  r = (await storage.get('replies')).replies;
  assert.deepEqual(r.items.map((i) => i.text), [MODELO, 'Extra', OBG]);
  assert.match(await popup.textContent('#kw-io-msg'), /Importação concluída: 1 mensagem nova e 0 atualizadas\./);
  // substituir pede confirmação e deixa só as do arquivo
  await chooseFile(filePath);
  await until(async () => popup.isVisible('#kw-import-ask'), 3000, 'pergunta de novo');
  await popup.click('#kw-import-replace');
  assert.equal(await popup.textContent('#kw-import-replace'), 'Confirmar: apagar as atuais');
  assert.equal((await storage.get('replies')).replies.items.length, 3, 'ainda não substituiu');
  await popup.click('#kw-import-replace');
  await until(async () => !(await storage.get('replies')).replies.items.some((i) => i.text === 'Extra'), 3000, 'substituiu');
  r = (await storage.get('replies')).replies;
  assert.deepEqual(r.items.map((i) => [i.text, i.keywords]), [[MODELO, ['esqueci', 'certificado', 'instalar']], [OBG, ['obg', 'obrigado', 'obrigada']]]);
  assert.match(await popup.textContent('#kw-io-msg'), /substituídas pelas do arquivo: agora são 2/);
  await until(async () => !('m0' in (await stats())), 3000, 'contadores das antigas apagados');
  // arquivo inválido: explica e não muda nada
  const bad = path.join(path.dirname(filePath), 'invalido.json');
  fs.writeFileSync(bad, '{isso não é json');
  await chooseFile(bad);
  await until(async () => /Não deu para importar: o arquivo não é um JSON válido/.test(await popup.textContent('#kw-io-msg')), 3000, 'erro do arquivo');
  assert.equal((await storage.get('replies')).replies.items.length, 2);
});

function unzip(buf) {
  const files = {};
  let p = 0;
  while (buf.readUInt32LE(p) === 0x04034b50) {
    const size = buf.readUInt32LE(p + 18);
    const nameLen = buf.readUInt16LE(p + 26);
    const name = buf.toString('utf8', p + 30, p + 30 + nameLen);
    files[name] = buf.subarray(p + 30 + nameLen, p + 30 + nameLen + size);
    p += 30 + nameLen + size;
  }
  return files;
}

await step('diagnóstico: captura gera .zip com resumo, estrutura e mapa, sem texto de mensagem', async () => {
  await page.bringToFront();
  await page.click(`#ember-${C1.slice(0, 8)} button`);
  await until(async () => {
    const { screen } = await worker.evaluate(() => chrome.storage.session.get('screen'));
    return typeof screen?.inbound === 'number' && Date.now() - screen.at < 3000;
  }, 10000, 'conversa aberta lida');
  await popup.bringToFront();
  await popup.fill('#capture-label', 'Conversa aberta – João');
  const [download] = await Promise.all([popup.waitForEvent('download'), popup.click('#capture')]);
  assert.match(download.suggestedFilename(), /^genesys-captura-\d{12}-conversa-aberta-joao\.zip$/);
  const zip = unzip(fs.readFileSync(await download.path()));
  assert.deepEqual(Object.keys(zip), ['resumo.txt', 'estrutura.txt', 'mapa.png']);
  const text = zip['estrutura.txt'].toString('utf8');
  const resumo = zip['resumo.txt'].toString('utf8');
  assert.match(text, /----- Estado da extensão/);
  assert.match(text, /Respostas por palavra-chave: ligadas/);
  assert.match(text, /Conversa aberta: \d+ do cliente · \d+ suas · \d+ do robô · agora: /);
  assert.match(text, /Extensão 1\.4/);
  assert.match(text, /momento: Conversa aberta – João/);
  assert.match(text, /send-message-button.* @\d+,\d+ \d+x\d+/, 'posição e tamanho dos elementos');
  assert.match(resumo, /Janela: 1100x700 px/);
  assert.match(resumo, /----- Botões e links \(\d+\)/);
  assert.match(resumo, /\d+\. botão +send-message-button +@\d+,\d+ \d+x\d+ +\(frame \d+\)/, 'botão de dentro do iframe com posição na aba');
  assert.match(resumo, /\d+\. campo /);
  assert.match(resumo, /\d+\. frame /);
  assert.match(resumo, /----- Possíveis problemas de layout/);
  for (const t of [text, resumo]) assert.doesNotMatch(t, /esqueci a senha de novo|Estou verificando|Maria Silva|quero cancelar o pedido/i);
  const png = zip['mapa.png'];
  assert.equal(png.toString('latin1', 1, 4), 'PNG');
  assert.equal(png.readUInt32BE(16), 2200, 'mapa em resolução dobrada');
  assert.match(await popup.textContent('#capture-msg'), /Salvo em Downloads/);
  assert.match(await popup.textContent('#kw-version'), /1\.4/);
});

await step('diagnóstico: print real é opcional; sem a aba na frente a captura sai assim mesmo e explica', async () => {
  await popup.check('#capture-shot');
  await popup.fill('#capture-label', '');
  const [download] = await Promise.all([popup.waitForEvent('download'), popup.click('#capture')]);
  assert.match(download.suggestedFilename(), /^genesys-captura-\d{12}\.zip$/);
  const zip = unzip(fs.readFileSync(await download.path()));
  assert.ok(zip['resumo.txt'] && zip['mapa.png']);
  assert.match(await popup.textContent('#capture-msg'), /Print real não incluído/);
  await popup.uncheck('#capture-shot');
});

await step('persistência: depois de fechar e abrir o navegador, cadastros e configuração continuam', async () => {
  const before = await storage.get(['config', 'replies']);
  await context.close();
  const ctx2 = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    channel: 'chromium', // o headless "novo" (o headless-shell não carrega extensões)
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  });
  let w = ctx2.serviceWorkers()[0];
  if (!w) w = await ctx2.waitForEvent('serviceworker');
  const after = await w.evaluate(() => chrome.storage.local.get(['config', 'replies']));
  assert.deepEqual(after.config, before.config);
  assert.deepEqual(after.replies, before.replies);
  const p = await ctx2.newPage();
  await p.goto(`chrome-extension://${extId}/popup.html`);
  await p.click('#kw summary');
  assert.equal(await p.locator('.kw-item').count(), before.replies.items.length);
  await p.screenshot({ path: path.join(EXT, 'tests', 'popup.png'), fullPage: true });
  await ctx2.close();
});

await step('migração: configuração antiga do modo API vira “Escrever para eu enviar” ao iniciar, sem perder o resto', async () => {
  const launch = () =>
    chromium.launchPersistentContext(userDataDir, {
      headless: true,
      channel: 'chromium',
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
    });
  let ctx = await launch();
  let w = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const before = await w.evaluate(() => chrome.storage.local.get(['config', 'replies']));
  await w.evaluate((cfg) => chrome.storage.local.set({ config: cfg, signedOut: true }), { ...before.config, mode: 'api', region: 'sae1.pure.cloud', clientId: 'abc-123' });
  await ctx.close();
  ctx = await launch();
  w = ctx.serviceWorkers()[0] || (await ctx.waitForEvent('serviceworker'));
  const after = await until(async () => {
    const r = await w.evaluate(() => chrome.storage.local.get(['config', 'replies', 'signedOut']));
    return r.config.mode !== 'api' && !('signedOut' in r) ? r : null;
  }, 5000, 'config migrada');
  assert.deepEqual(after.config, { ...before.config, mode: 'write' });
  assert.equal('signedOut' in after, false);
  assert.deepEqual(after.replies, before.replies, 'respostas intactas');
  await ctx.close();
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passaram`);
fs.rmSync(userDataDir, { recursive: true, force: true });
process.exit(failed.length ? 1 : 0);
