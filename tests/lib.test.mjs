// node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CONFIG,
  findReply,
  firstName,
  makeReply,
  normalizeConfig,
  MAX_KEYWORDS,
  rankMatches,
  blockedReplies,
  similarText,
  normalizeRepeat,
  duplicateGroups,
  mergeReplies,
  exportReplies,
  parseImport,
  importMerge,
  importReplace,
  EXPORT_FORMAT,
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
  assert.deepEqual(Object.keys(DEFAULT_CONFIG).sort(), ['agentName', 'delaySec', 'enabled', 'mode', 'template']);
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

test('config: normalizeConfig migra o antigo modo API sem perder o resto', () => {
  const old = { enabled: false, mode: 'api', region: 'sae1.pure.cloud', clientId: 'abc', template: 'Oi {nome}', delaySec: 3, agentName: 'Ana' };
  const cfg = normalizeConfig(old);
  assert.equal(cfg.mode, 'write');
  assert.equal('region' in cfg, false);
  assert.equal('clientId' in cfg, false);
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.template, 'Oi {nome}');
  assert.equal(cfg.delaySec, 3);
  assert.equal(cfg.agentName, 'Ana');
  assert.equal(normalizeConfig({ mode: 'auto' }).mode, 'auto');
  assert.deepEqual(normalizeConfig(undefined), { ...DEFAULT_CONFIG });
  assert.deepEqual(normalizeConfig('lixo'), { ...DEFAULT_CONFIG });
  assert.equal(old.mode, 'api', 'não altera o objeto original');
});

test('chaves: limite por mensagem exportado', () => {
  assert.equal(MAX_KEYWORDS, 30);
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

test('prioridade: se várias combinam, vale a que está mais acima na lista (mesmo com chave mais curta)', () => {
  const OBG = '✨ Por nada!';
  const MODELO = 'Qual seria modelo do seu certificado?';
  const obgEmCima = store([{ keywords: ['obrigada', 'obrigado', 'obg'], text: OBG }, { keywords: ['esqueci', 'senha', 'instalar'], text: MODELO }]);
  const modeloEmCima = store([{ keywords: ['esqueci', 'senha', 'instalar'], text: MODELO }, { keywords: ['obrigada', 'obrigado', 'obg'], text: OBG }]);
  const msg = 'obrigada Esqucia a senha do meu BIRD';
  assert.equal(findReply(msg, obgEmCima).reply.text, OBG);
  assert.equal(findReply(msg, modeloEmCima).reply.text, MODELO, '“senha” (5 letras) ganha de “obrigada” (8) por estar acima');
  const hits = matchReplies(msg, modeloEmCima);
  assert.deepEqual(hits.map((h) => [h.keyword, h.position, h.dominated]), [['senha', 0, false], ['obrigada', 1, false]]);
  assert.equal(findReply('obg, vou instalar', obgEmCima).reply.text, OBG);
  assert.equal(findReply('obg, vou instalar', modeloEmCima).reply.text, MODELO);
});

test('prioridade: exceção — chave dentro de outra mais completa perde, qualquer que seja a ordem', () => {
  const s = store([
    { keywords: ['certificado'], text: 'genérica' },
    { keywords: ['certificado vencido'], text: 'vencido' },
    { keywords: ['esqueci a senha'], text: 'senha' },
  ]);
  assert.equal(findReply('certificado vencido', s).reply.text, 'vencido', 'genérica está acima, mas “certificado” está dentro de “certificado vencido”');
  assert.equal(findReply('certificado', s).reply.text, 'genérica');
  const all = matchReplies('meu certificado vencido e esqueci a senha', s);
  assert.deepEqual(all.map((m) => m.reply.text), ['vencido', 'senha', 'genérica'], 'fora a exceção, vale a ordem da lista');
  assert.equal(all[2].dominated, true);
  assert.equal(all[2].beatenBy, 'certificado vencido');
  const reordered = store([
    { keywords: ['esqueci a senha'], text: 'senha' },
    { keywords: ['certificado'], text: 'genérica' },
    { keywords: ['certificado vencido'], text: 'vencido' },
  ]);
  assert.deepEqual(matchReplies('meu certificado vencido e esqueci a senha', reordered).map((m) => m.reply.text), ['senha', 'vencido', 'genérica']);
  // a resposta só perde se TODAS as chaves que ela achou estão dentro de outra
  const mixed = store([{ keywords: ['certificado', 'boleto'], text: 'mista' }, { keywords: ['certificado vencido'], text: 'vencido' }]);
  assert.equal(findReply('certificado vencido e boleto', mixed).reply.text, 'mista');
  // a mesma chave em duas mensagens (cadastro antigo): vale a de cima
  const dup = store([{ keywords: ['boleto'], text: 'primeira' }, { keywords: ['boleto'], text: 'segunda' }]);
  assert.equal(findReply('boleto', dup).reply.text, 'primeira');
  // curinga: a base conta como chave ("senha*" está dentro de "esqueci a senha")
  const wild = store([{ keywords: ['senha*'], text: 'curinga' }, { keywords: ['esqueci a senha'], text: 'frase' }]);
  assert.equal(findReply('esqueci a senha', wild).reply.text, 'frase');
});

test('prioridade: rankMatches junta mensagens diferentes do cliente usando a posição na lista', () => {
  const s = store([
    { keywords: ['certificado'], text: 'genérica' },
    { keywords: ['instalar'], text: 'instalar' },
    { keywords: ['certificado vencido'], text: 'vencido' },
  ]);
  const pos = new Map(s.items.map((r, i) => [r.id, i]));
  // resposta conferida só numa parte da lista (posição "local" diferente da posição real)
  const part = { ...s, items: [s.items[2]] };
  const hits = [...matchReplies('quero instalar', s), ...matchReplies('certificado vencido', part), ...matchReplies('certificado', s)];
  const ranked = rankMatches(hits, (id) => pos.get(id));
  assert.deepEqual(ranked.map((h) => h.reply.text), ['instalar', 'vencido', 'genérica']);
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

test('chaves: uma mensagem com várias chaves dispara por qualquer uma delas', () => {
  const s = store([{ id: 'ola', keywords: ['bom dia', 'boa tarde', 'olá', 'oi', 'tudo bem'], text: 'Olá! Como posso ajudar você hoje?' }]);
  for (const msg of ['Bom dia!', 'boa TARDE pessoal', 'Ola', 'oi, preciso de ajuda', 'Tudo bem?']) {
    assert.equal(findReply(msg, s)?.reply.text, 'Olá! Como posso ajudar você hoje?', msg);
  }
  assert.equal(findReply('oitenta reais', s), null, 'não confunde oi com oitenta');
  assert.equal(findReply('boa noite', s), null);
});

test('repetir: normalizeRepeat e o padrão (uma vez por conversa)', () => {
  assert.equal(normalizeRepeat(undefined), null);
  assert.equal(normalizeRepeat(''), null);
  assert.equal(normalizeRepeat('0'), 0);
  assert.equal(normalizeRepeat(30), 30);
  assert.equal(normalizeRepeat(-5), null);
  assert.equal(normalizeRepeat(99999), 1440);
  assert.equal(makeReply({ keywords: ['a'], text: 'x' }).repeatMin, null);
  assert.equal(makeReply({ keywords: ['a'], text: 'x', repeatMin: '10' }).repeatMin, 10);
  const s = normalizeRepliesStore({ items: [{ id: 'a', keywords: ['a'], text: 'x' }, { id: 'b', keywords: ['b'], text: 'y', repeatMin: 30 }] });
  assert.deepEqual(s.items.map((i) => i.repeatMin), [null, 30], 'cadastros antigos ficam sem repetir');
});

test('repetir: blockedReplies — enviada não volta; com "repetir" volta depois do tempo', () => {
  const items = [
    { id: 'nunca', repeatMin: null },
    { id: 'sempre', repeatMin: 0 },
    { id: 'meia-hora', repeatMin: 30 },
    { id: 'nova', repeatMin: null },
  ];
  const now = Date.parse('2026-12-18T12:00:00Z');
  const used = new Map([
    ['nunca', now - 5 * 3600_000],
    ['sempre', now - 1000],
    ['meia-hora', now - 10 * 60_000],
  ]);
  assert.deepEqual([...blockedReplies(items, used, now)].sort(), ['meia-hora', 'nunca']);
  assert.deepEqual([...blockedReplies(items, used, now + 21 * 60_000)], ['nunca'], 'meia hora depois do envio, volta');
  assert.equal(blockedReplies(items, new Map(), now).size, 0);
});

test('envio: similarText reconhece a sugestão enviada (com pequenas mudanças)', () => {
  const MODELO = 'Qual seria modelo do seu certificado? A1(Arquivo .pfx), A3 (Token ou SmartCard) ou BirdId(App no celular)?';
  assert.ok(similarText(MODELO, MODELO));
  assert.ok(similarText('Maria, ' + MODELO + ' Obrigado!', MODELO), 'palavras a mais');
  assert.ok(similarText(MODELO.replace('celular', 'telefone'), MODELO), 'uma palavra trocada');
  assert.ok(!similarText('Estou verificando, um momento', MODELO));
  assert.ok(!similarText('', MODELO));
  assert.ok(similarText('✨ Por nada! Sempre que precisar 💚', '✨ Por nada! Sempre que precisar 💚'), 'emojis não atrapalham');
});

test('juntar: duplicateGroups acha mensagens com o mesmo texto e mergeReplies junta na de cima', () => {
  const MODELO = 'Qual seria modelo do seu certificado?';
  const OBG = 'Por nada!';
  const s = store([
    { keywords: ['esqueci'], text: MODELO },
    { keywords: ['obg'], text: OBG },
    { keywords: ['certificado'], text: MODELO },
    { keywords: ['instalar', 'Esqueci'], text: `  ${MODELO} ` },
    { keywords: ['obrigado'], text: OBG },
    { keywords: ['outra'], text: MODELO, enabled: false },
  ]);
  const groups = duplicateGroups(s.items);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].map((i) => i.keywords[0]), ['esqueci', 'certificado', 'instalar'], 'desativada não entra no grupo das ativas');
  assert.deepEqual(groups[1].map((i) => i.keywords[0]), ['obg', 'obrigado']);
  const r = mergeReplies(s, groups[0].map((i) => i.id), 123);
  assert.equal(r.keepId, s.items[0].id, 'fica a que está mais acima');
  assert.deepEqual(r.keywords, ['esqueci', 'certificado', 'instalar'], 'sem chave repetida');
  assert.deepEqual(r.store.items.map((i) => i.keywords[0]), ['esqueci', 'obg', 'obrigado', 'outra'], 'as outras saem; a ordem continua');
  assert.equal(r.store.items[0].updatedAt, 123);
  assert.equal(duplicateGroups(r.store.items).length, 1);
  const many = store([{ keywords: Array.from({ length: 20 }, (_, i) => `a${i}`), text: 'x' }, { keywords: Array.from({ length: 20 }, (_, i) => `b${i}`), text: 'x' }]);
  assert.match(mergeReplies(many, many.items.map((i) => i.id)).error, /40 chaves/);
});

test('exportar/importar: arquivo de volta igual, juntar sem repetir chave, substituir', () => {
  const s = store([
    { keywords: ['esqueci', 'senha'], text: 'Modelo?' },
    { keywords: ['obg'], text: 'Por nada!', enabled: false },
  ]);
  s.items[1].repeatMin = 30;
  const file = exportReplies(s, { version: '1.4', now: new Date('2026-12-18T12:00:00Z') });
  assert.equal(file.formato, EXPORT_FORMAT);
  assert.equal(file.exportadoEm, '2026-12-18T12:00:00.000Z');
  assert.deepEqual(file.mensagens, [
    { texto: 'Modelo?', chaves: ['esqueci', 'senha'], ativa: true, repetirAposMinutos: null },
    { texto: 'Por nada!', chaves: ['obg'], ativa: false, repetirAposMinutos: 30 },
  ]);
  const parsed = parseImport(JSON.stringify(file));
  assert.equal(parsed.invalid, 0);
  assert.deepEqual(parsed.items, [
    { text: 'Modelo?', keywords: ['esqueci', 'senha'], enabled: true, repeatMin: null },
    { text: 'Por nada!', keywords: ['obg'], enabled: false, repeatMin: 30 },
  ]);
  assert.throws(() => parseImport('{oi'), /não é um JSON válido/);
  assert.throws(() => parseImport('{"x":1}'), /não encontrei a lista/);
  assert.throws(() => parseImport('[{"texto":"sem chave"}]'), /nenhuma mensagem com texto e chave/);
  assert.equal(parseImport([{ text: 't', keywords: ['k'] }, { texto: '' }]).invalid, 1, 'aceita o formato interno e conta as inválidas');

  const current = store([
    { keywords: ['esqueci'], text: 'Modelo?' },
    { keywords: ['senha'], text: 'Outra' },
  ]);
  const incoming = [...parsed.items, { text: 'Nova', keywords: ['boleto', 'esqueci'], enabled: true, repeatMin: null }];
  const merged = importMerge(current, incoming, 5);
  assert.deepEqual(merged.store.items.map((i) => [i.text, i.keywords]), [
    ['Modelo?', ['esqueci']],
    ['Outra', ['senha']],
    ['Por nada!', ['obg']],
    ['Nova', ['boleto']],
  ]);
  assert.deepEqual([merged.added, merged.updated, merged.skippedKeys, merged.skippedItems], [2, 0, 2, 0], '“senha” e “esqueci” já disparam outras');
  assert.equal(merged.store.items[2].enabled, false);
  assert.equal(merged.store.items[2].repeatMin, 30);
  const again = importMerge(merged.store, [{ text: 'Modelo?', keywords: ['instalar'], enabled: true, repeatMin: null }], 6);
  assert.deepEqual(again.store.items[0].keywords, ['esqueci', 'instalar'], 'mesmo texto: acrescenta a chave que falta');
  assert.equal(again.updated, 1);

  const replaced = importReplace(current, [...parsed.items, { text: 'Repete chave', keywords: ['senha'], enabled: true, repeatMin: null }]);
  assert.deepEqual(replaced.store.items.map((i) => [i.text, i.keywords]), [['Modelo?', ['esqueci', 'senha']], ['Por nada!', ['obg']]]);
  assert.deepEqual([replaced.added, replaced.skippedKeys, replaced.skippedItems], [2, 1, 1]);
  assert.ok(replaced.store.items.every((i) => !current.items.some((c) => c.id === i.id)), 'ids novos');
});
