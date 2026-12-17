// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  analyzeConversation,
  findReply,
  firstName,
  isFresh,
  makeReply,
  matchReplies,
  normalizeRepliesStore,
  normalizeText,
  parseKeywords,
  renderTemplate,
  unknownVariables,
  usesAgentName,
  greetingFor,
} from '../lib.js';

const store = (items, enabled = true) => ({ enabled, items: items.map((r) => makeReply(r)) });

// ------------------------------------------------------------ regressão: saudação (funções antigas)

test('saudação: config padrão continua igual', () => {
  assert.deepEqual(Object.keys(DEFAULT_CONFIG).sort(), ['agentName', 'clientId', 'delaySec', 'enabled', 'mode', 'region', 'template']);
  assert.equal(DEFAULT_CONFIG.mode, 'write');
  assert.equal(DEFAULT_CONFIG.enabled, true);
});

test('saudação: greetingFor por horário', () => {
  assert.equal(greetingFor(new Date(2026, 0, 1, 8)), 'Bom dia');
  assert.equal(greetingFor(new Date(2026, 0, 1, 13)), 'Boa tarde');
  assert.equal(greetingFor(new Date(2026, 0, 1, 22)), 'Boa noite');
  assert.equal(greetingFor(new Date(2026, 0, 1, 3)), 'Boa noite');
});

test('saudação: firstName', () => {
  assert.equal(firstName('MARIA da silva'), 'Maria');
  assert.equal(firstName('Sr. João Costa'), 'João');
  assert.equal(firstName('+55 11 9999-9999'), '');
  assert.equal(firstName('Guest'), '');
  assert.equal(firstName(''), '');
});

test('saudação: renderTemplate', () => {
  const date = new Date(2026, 0, 1, 9);
  const t = '{saudacao}, {cliente}! Meu nome é {agente}.';
  assert.equal(renderTemplate(t, { customerName: 'Maria', agentName: 'Ana', date }), 'Bom dia, Maria! Meu nome é Ana.');
  assert.equal(renderTemplate(t, { customerName: '', agentName: 'Ana', date }), 'Bom dia! Meu nome é Ana.');
  assert.equal(renderTemplate('Olá! {saudacao}', { date }), 'Olá! Bom dia');
  assert.equal(renderTemplate('Oi e {saudacao}', { date }), 'Oi e bom dia');
  assert.equal(renderTemplate('{cliente}, tudo bem?', { customerName: '', date }), 'Tudo bem?');
  assert.equal(usesAgentName(t), true);
  assert.deepEqual(unknownVariables('{nome} {cliente}'), ['{nome}']);
});

test('saudação: analyzeConversation / isFresh', () => {
  const me = 'u1';
  const conv = {
    id: 'c1',
    participants: [
      { purpose: 'customer', name: 'maria souza' },
      { purpose: 'agent', userId: me, messages: [{ id: 'm1', state: 'connected', connectedTime: '2026-01-01T10:00:00Z', direction: 'inbound' }] },
    ],
  };
  const r = analyzeConversation(conv, me);
  assert.equal(r.action, 'greet');
  assert.equal(r.kind, 'message');
  assert.equal(r.customerName, 'Maria');
  assert.equal(r.outbound, false);
  assert.equal(analyzeConversation(conv, 'outro').action, 'ignore');
  const ringing = { id: 'c2', participants: [{ purpose: 'agent', userId: me, chats: [{ state: 'alerting' }] }] };
  assert.equal(analyzeConversation(ringing, me).action, 'pending');
  assert.equal(analyzeConversation({ id: 'c3', participants: [{ purpose: 'agent', userId: me }] }, me).action, 'fetch');
  const now = Date.parse('2026-01-01T10:02:00Z');
  assert.equal(isFresh('2026-01-01T10:00:00Z', { now }), true);
  assert.equal(isFresh('2026-01-01T09:00:00Z', { now }), false);
  assert.equal(isFresh('2026-01-01T10:00:00Z', { now, notBefore: now }), false);
});

// ------------------------------------------------------------ respostas por palavra-chave

const EXAMPLES = [
  { keywords: ['esqueci a senha'], text: 'Entendi! Qual é o modelo do seu certificado digital?' },
  { keywords: ['certificado vencido'], text: 'Vou te ajudar com isso! Seu certificado é A1 ou A3?' },
  { keywords: ['instalar certificado'], text: 'Claro! Em qual sistema operacional deseja instalar o certificado?' },
];

test('normalizeText: acentos, maiúsculas e pontuação', () => {
  assert.equal(normalizeText('  Esqueci a SENHA!!  '), 'esqueci a senha');
  assert.equal(normalizeText('Não consigo instalar o CERTIFICADO, é urgente.'), 'nao consigo instalar o certificado e urgente');
  assert.equal(normalizeText(null), '');
});

test('exemplos do pedido: cada palavra-chave acha a resposta certa', () => {
  const s = store(EXAMPLES);
  assert.equal(findReply('Oi, esqueci a senha', s).reply.text, EXAMPLES[0].text);
  assert.equal(findReply('meu certificado vencido ontem', s).reply.text, EXAMPLES[1].text);
  assert.equal(findReply('quero instalar certificado no notebook', s).reply.text, EXAMPLES[2].text);
});

test('não diferencia maiúsculas/minúsculas nem acentos (nos dois lados)', () => {
  const s = store([{ keywords: ['Não Consigo Acessar'], text: 'x' }]);
  assert.ok(findReply('NAO CONSIGO ACESSAR o sistema', s));
  assert.ok(findReply('não consigo acessar', s));
  assert.ok(findReply('Nâo cônsigo àcessar!!!', s));
  const s2 = store([{ keywords: ['esqueci a senha'], text: 'x' }]);
  assert.ok(findReply('ESQUECÍ À SÊNHA', s2));
});

test('acha dentro de frases maiores e com pontuação em volta', () => {
  const s = store([{ keywords: ['esqueci a senha'], text: 'x' }]);
  assert.ok(findReply('Bom dia! Tudo bem? Então... esqueci a senha, pode me ajudar?', s));
  assert.ok(findReply('(esqueci a senha)', s));
  assert.ok(findReply('esqueci   a\nsenha', s));
});

test('evita correspondências com palavras parecidas (palavra inteira)', () => {
  const s = store([{ keywords: ['senha'], text: 'x' }, { keywords: ['a1'], text: 'y' }]);
  assert.equal(findReply('preciso trocar as senhas', s), null);
  assert.equal(findReply('contrasenha', s), null);
  assert.equal(findReply('senhaforte', s), null);
  assert.ok(findReply('minha senha não funciona', s));
  assert.equal(findReply('modelo a10', s), null);
  assert.ok(findReply('é A1', s));
  const phrase = store([{ keywords: ['esqueci a senha'], text: 'x' }]);
  assert.equal(findReply('esqueci a senhazinha', phrase), null);
  assert.equal(findReply('esqueci as senhas', phrase), null);
});

test('curinga * no fim aceita variações da palavra', () => {
  const s = store([{ keywords: ['senha*'], text: 'x' }]);
  assert.ok(findReply('as senhas', s));
  assert.ok(findReply('senha', s));
  assert.equal(findReply('contrasenha', s), null);
});

test('várias palavras-chave na mesma resposta', () => {
  const s = store([{ keywords: ['esqueci a senha', 'perdi a senha', 'senha bloqueada'], text: 'x' }]);
  assert.equal(findReply('perdi a senha', s).keyword, 'perdi a senha');
  assert.equal(findReply('minha senha bloqueada', s).keyword, 'senha bloqueada');
  assert.equal(matchReplies('esqueci a senha e perdi a senha', s).length, 1, 'a mesma resposta aparece uma vez só');
});

test('várias respostas ao mesmo tempo: a palavra-chave mais longa ganha; empate = mais acima na lista', () => {
  const s = store([
    { keywords: ['certificado'], text: 'genérica' },
    { keywords: ['certificado vencido'], text: 'vencido' },
    { keywords: ['esqueci a senha'], text: 'senha' },
  ]);
  assert.equal(findReply('meu certificado vencido e esqueci a senha', s).reply.text, 'vencido');
  assert.equal(findReply('certificado', s).reply.text, 'genérica');
  const order = matchReplies('meu certificado vencido e esqueci a senha', s).map((m) => m.reply.text);
  assert.deepEqual(order, ['vencido', 'senha', 'genérica']);
  const tie = store([
    { keywords: ['boleto'], text: 'primeira' },
    { keywords: ['cartão'], text: 'segunda' },
  ]);
  assert.equal(findReply('cartao ou boleto', tie).reply.text, 'primeira', 'mesmo tamanho: vale a de cima');
  const tie2 = store([
    { keywords: ['cartão'], text: 'primeira' },
    { keywords: ['boleto'], text: 'segunda' },
  ]);
  assert.equal(findReply('cartao ou boleto', tie2).reply.text, 'primeira');
});

test('respostas desativadas e painel desligado não disparam', () => {
  const s = store([{ keywords: ['senha'], text: 'x', enabled: false }, { keywords: ['boleto'], text: 'y' }]);
  assert.equal(findReply('senha', s), null);
  assert.ok(findReply('boleto', s));
  assert.equal(findReply('boleto', { ...s, enabled: false }), null);
});

test('ausência de correspondência', () => {
  const s = store(EXAMPLES);
  assert.equal(findReply('Bom dia, tudo bem?', s), null);
  assert.equal(findReply('', s), null);
  assert.equal(findReply('   ', s), null);
  assert.equal(findReply('qualquer coisa', { enabled: true, items: [] }), null);
});

test('skipIds: resposta já usada na conversa não volta; passa para a próxima', () => {
  const s = store([{ keywords: ['certificado vencido'], text: 'a' }, { keywords: ['senha'], text: 'b' }]);
  const used = new Set([s.items[0].id]);
  assert.equal(findReply('certificado vencido e senha', s, { skipIds: used }).reply.text, 'b');
  assert.equal(findReply('certificado vencido', s, { skipIds: used }), null);
});

test('resposta vazia é ignorada', () => {
  const s = { enabled: true, items: [{ id: '1', keywords: ['senha'], text: '  ', enabled: true }] };
  assert.equal(findReply('senha', s), null);
});

test('parseKeywords: vírgula, ponto e vírgula, linhas; sem repetidas', () => {
  assert.deepEqual(parseKeywords('esqueci a senha, perdi a senha;\n senha bloqueada ,, '), ['esqueci a senha', 'perdi a senha', 'senha bloqueada']);
  assert.deepEqual(parseKeywords('Senha, senha, SÊNHA'), ['Senha']);
  assert.deepEqual(parseKeywords(['a b', ' a  b ']), ['a b']);
  assert.deepEqual(parseKeywords('!!!, ...'), []);
});

test('normalizeRepliesStore: padrão, formato estranho e ids repetidos', () => {
  const def = normalizeRepliesStore(undefined);
  assert.equal(def.enabled, true);
  assert.equal(def.items.length, 3);
  assert.deepEqual(def.items.map((i) => i.keywords[0]), ['esqueci a senha', 'certificado vencido', 'instalar certificado']);
  assert.ok(def.items.every((i) => i.enabled && i.id));

  const empty = normalizeRepliesStore({ enabled: true, items: [] });
  assert.equal(empty.items.length, 0, 'lista vazia (usuário apagou tudo) não volta para os exemplos');

  const weird = normalizeRepliesStore({ items: [null, 5, { id: 'x', keywords: 'a, b', text: ' t ' }, { id: 'x', keywords: ['c'], text: 'u', enabled: false }] });
  assert.equal(weird.enabled, true);
  assert.equal(weird.items.length, 2);
  assert.deepEqual(weird.items[0].keywords, ['a', 'b']);
  assert.equal(weird.items[0].text, 't');
  assert.notEqual(weird.items[0].id, weird.items[1].id);
  assert.equal(weird.items[1].enabled, false);
  assert.equal(normalizeRepliesStore({ enabled: false, items: [] }).enabled, false);
});
