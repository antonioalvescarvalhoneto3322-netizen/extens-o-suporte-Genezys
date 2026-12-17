# Versão 1.3 — Cadastro de chaves, remoção do modo API e captura de tela melhor (branch `co-main`)

## O que mudou

### 1. Cadastro de mensagens com várias chaves
- No formulário, a **Mensagem** vem primeiro e as **Chaves que disparam esta mensagem** logo abaixo, como etiquetas.
- As chaves entram **uma de cada vez**: digite e tecle **Enter** (ou vírgula, ou o botão **Adicionar**). Também dá
  para colar várias separadas por vírgula/ponto e vírgula. Uma chave digitada e não confirmada entra ao salvar.
- **Ver / editar / remover cada chave** sem apagar a mensagem: clique na etiqueta para editar (Enter salva, Esc
  desiste, apagar o texto remove); o **×** remove só aquela chave. Nada é gravado até clicar em Salvar.
- **Sem chaves repetidas**: a mesma chave duas vezes na mensagem é recusada (“… já está nesta mensagem”), e uma chave
  que já dispara **outra** mensagem também (“… já dispara outra mensagem (“…”). Remova de lá para usar aqui.”). A
  comparação ignora maiúsculas e acentos. A chave recusada continua no campo para corrigir.
- Cadastros antigos são mantidos como estão. Se um registro antigo tiver a mesma chave em duas mensagens, ela aparece
  com contorno tracejado e uma explicação; dá para salvar normalmente e corrigir a escrita dela.
- Regras de identificação, prioridade, “uma vez por conversa” e confirmação antes de enviar: **sem mudança**.

### 2. Modo “Pela API” removido
- Saíram do popup: a opção “Pela API”, o bloco de configuração (região, Client ID, endereço de retorno, Copiar,
  Conectar/Desconectar) e os textos/avisos ligados a ela.
- Saiu do código: login OAuth, WebSocket de notificações, envio pela API, alarme de verificação, `analyzeConversation`,
  `isFresh`, lista de regiões. Permissões `identity` e `alarms` retiradas do `manifest.json`.
- **Migração automática** ao atualizar: quem estava no modo API passa para “Escrever para eu enviar”; `region` e
  `clientId` são apagados; dados de login guardados são limpos. Mensagem, nome, pausa, atraso, histórico e respostas
  ficam intactos. Até a migração rodar, a tela já trata a configuração antiga como “Escrever para eu enviar”.
- O ícone continua mostrando ON/OFF.

### 3. Captura de tela para análise
“Capturar tela do Genesys” agora salva **um .zip** com:
- `resumo.txt` — frames (partes da tela) com posição; **regiões** (cabeçalho, menus, listas, barras, blocos do
  Genesys), **campos**, **botões**, **opções**, **itens de menu/abas**, todos **numerados com posição e tamanho**;
  **áreas com rolagem** (quanto do conteúdo está escondido, ex.: “mostra 493px de 3542px”); e **possíveis problemas de
  layout** (texto cortado, elementos sobrepostos, fora da borda, muito pequenos); estado da extensão.
- `estrutura.txt` — a árvore completa de todos os frames, como antes, agora com `@x,y LxA` em cada elemento visível,
  `(fora da área visível)` nos demais e `{ROLA}` nas áreas com rolagem.
- `mapa.png` — desenho da tela em caixas coloridas por tipo, com os mesmos números do resumo, em resolução dobrada.
  Não contém nenhum texto da tela.
- `tela.png` — **opcional** (caixa “Incluir também o print real”, desmarcada por padrão): print real da parte visível.
  Contém nomes e mensagens de clientes; só funciona aberto pelo ícone da extensão com a aba do Genesys na frente.
- Campo **“Momento da tela”** (opcional): entra no nome do arquivo e no cabeçalho, para guardar capturas de estados
  diferentes (ex.: `genesys-captura-202612172235-menu-de-transferencia-aberto.zip`).
- Continua sem o texto das conversas nos .txt (nomes, números, e-mails e IDs trocados por marcadores).

## Testes (v1.3)
- Unitários (`node --test tests/*.test.mjs`): 21/21 — inclui migração da configuração antiga e uma mensagem com 5 chaves.
- Ponta a ponta (`node tests/e2e.mjs`, extensão real no Chromium + tela simulada do Genesys): 48/48 — inclui popup sem
  API, configuração antiga no modo API funcionando como “Escrever”, mensagem com 1 chave, várias chaves uma a uma,
  o exemplo “Olá! Como posso ajudar você hoje?” (bom dia / boa tarde / olá / oi / tudo bem), chave repetida
  recusada, editar e remover chave sem apagar a mensagem, registros antigos, migração ao iniciar, cada chave disparando a mesma mensagem
  na tela, captura em .zip, print opcional, persistência após reiniciar o navegador, e toda a regressão anterior.

## Limitações (v1.3)
- A captura mostra a **parte visível** da janela no mapa/print; o que está fora (rolagem) aparece no resumo e na
  estrutura com o tamanho total, mas não é desenhado. Rolar a tela sozinha para fotografar tudo mexeria na conversa
  do atendente, por isso não foi feito.
- A verificação de problemas de layout é automática e simples: pode apontar falso alarme.
- O print real depende da permissão de “aba ativa” do Chrome: só sai quando a captura é feita pelo ícone da
  extensão com o Genesys na frente.

---

# Versão 1.2 — Respostas por palavra-chave (histórico)

## 1. Análise: funcionalidades que já existiam (todas preservadas)

| # | Funcionalidade | Onde | Como funciona |
|---|---|---|---|
| 1 | **Ligar / pausar** tudo | `popup` (chave no topo) → `config.enabled` | Pausada, nada é escrito nem enviado. Ao ligar grava `enabledAt` (só clientes novos dali em diante). |
| 2 | **Modo "Escrever para eu enviar"** (preenchimento para confirmação manual) | `genesys.js` → `writeMode` | Ao abrir a conversa de um cliente novo, escreve a saudação na caixa de mensagem (`insertAndCheck`) e você envia. |
| 3 | **Modo "Enviar sozinho"** (envio automático pela tela) | `genesys.js` → `autoMode` / `greet` | Cliente novo cai → abre a conversa, escreve, clica Enviar, volta para a conversa onde você estava. Espera você parar de digitar; não mexe em rascunho seu; até 3 tentativas. |
| 4 | **Modo "Pela API"** (envio automático por trás) — *removido na 1.3* | `background.js` | Login OAuth (implicit grant) com região + Client ID, WebSocket de notificações, `analyzeConversation`, envio pela API do Genesys, renovação de token, reconexão, aviso por notificação. |
| 5 | **Modelo da mensagem** com `{saudacao}`, `{cliente}`, `{agente}` | `lib-core.js` → `renderTemplate` | Bom dia/Boa tarde/Boa noite pelo horário; some o nome se não houver; prévia e avisos no popup. |
| 6 | **Seu nome** (para `{agente}` nos modos pela tela) e **atraso em segundos** | popup → `config.agentName`, `config.delaySec` | |
| 7 | **Nunca duas vezes na mesma conversa** | `h:<id da conversa>` no `storage.local` | Compartilhado entre os modos; limpo depois de 3 dias. |
| 8 | **Reconhecimento da tela** | `genesys.js` (`SCREEN`, `frameDocs`, `pickComposer`, `findList`…) | Seletores reais do Genesys + detecção automática de reserva; lê iframes do mesmo endereço. |
| 9 | **Status da tela no popup** | `screen:status` → `storage.session.screen` | "N conversas na lista · caixa de mensagem encontrada…". |
| 10 | **Histórico "Últimas saudações"** | `log` no `storage.local` (30 itens, mostra 8) | |
| 11 | **Diagnóstico da tela** | `capture.js` | Baixa um .txt com a estrutura da tela, sem o texto das conversas. |
| 12 | Badge ON/OFF/!, notificações, injeção nas abas abertas ao instalar, página de opções | `background.js`, `manifest.json` | |

## 2. O que foi adicionado

**Respostas por palavra-chave**: quando o cliente escreve uma palavra-chave cadastrada na conversa aberta,
a resposta associada aparece **escrita na caixa de mensagem** para você conferir e enviar (nada é enviado sozinho).

- **Painel** (novo card recolhível "Respostas por palavra-chave" no popup/página de opções): cadastrar,
  várias palavras-chave por resposta (vírgula, ponto e vírgula ou uma por linha), editar, excluir (com
  confirmação), ativar/desativar cada resposta, ligar/desligar o recurso inteiro, pesquisar (ignora
  acentos/maiúsculas, procura nas palavras-chave e no texto), e **testar uma mensagem** para ver qual resposta
  seria escolhida. As respostas aceitam `{cliente}`, `{saudacao}` e `{agente}`.
- **Exemplos** do pedido ("esqueci a senha", "certificado vencido", "instalar certificado") são criados só na
  primeira vez; podem ser editados ou apagados (apagar tudo não traz os exemplos de volta).
- **Persistência**: `chrome.storage.local`, chave nova `replies` — separada de `config`, que não mudou de formato.

### Regras de identificação
- Não diferencia maiúsculas/minúsculas nem acentos (na mensagem e na palavra-chave).
- Acha a palavra-chave dentro de frases maiores, com pontuação em volta.
- **Só palavras inteiras**: "senha" não acha "senhas" nem "contrasenha"; "a1" não acha "a10".
  Para aceitar variações, termine com `*` ("senha*" acha "senha" e "senhas").
- Várias respostas ao mesmo tempo: **vale a palavra-chave mais longa** (mais específica); empate: **a resposta
  mais acima na lista**. Uma sugestão por vez.
- **Sem disparos repetidos**: cada resposta é sugerida no máximo uma vez por conversa (`k:<conversa>:<resposta>`,
  limpo junto com os `h:` depois de 3 dias); cada mensagem do cliente é analisada uma vez; mensagens que
  chegaram com o recurso desligado não são respondidas depois.
- Resposta **cadastrada ou alterada depois** que o cliente escreveu também vale para as mensagens dele que ainda
  não foram respondidas (só as respostas novas/alteradas são conferidas de novo).
- O card mostra **por que** a resposta ainda não apareceu (ex.: "esperando a caixa de mensagem ficar vazia",
  "já foi sugerida nesta conversa", "nenhuma palavra-chave ativa nas mensagens do cliente").
- Só olha o **turno atual do cliente** (mensagens dele depois da sua última resposta; a saudação não conta como
  resposta). Avisos do sistema centralizados são ignorados.

### Convivência com o que já existia
- **A saudação tem prioridade**: a resposta espera a saudação do cliente da conversa aberta ser escrita (modo
  "Escrever") ou enviada (modo "Enviar sozinho"). Outros clientes novos na lista não seguram a resposta.
- **Nunca escreve por cima** de nada: se a caixa tem texto (seu ou a saudação), a resposta espera ela ficar vazia
  (até 10 minutos) e só entra depois de 1,5 s sem você digitar.
- A chave geral "pausar" também pausa as respostas. Funciona em qualquer um dos três modos (no modo API a
  saudação sai pela API e a resposta continua sendo preparada na tela).
- **Única mudança de comportamento em código antigo** (necessária): no modo "Enviar sozinho", uma resposta
  sugerida pela extensão e ainda não confirmada não é tratada como rascunho seu — senão ela travaria a saudação
  dos próximos clientes. Se você mexer no texto, volta a valer a regra antiga (espera você enviar ou apagar).
- No histórico aparece como "✎ resposta “palavra” escrita para você enviar".

## 3. Arquivos

| Arquivo | Mudança |
|---|---|
| `lib-core.js` | + `normalizeText`, `normalizeKeyword`, `parseKeywords`, `makeReply`, `normalizeRepliesStore`, `matchReplies`, `findReply`, exemplos. Nada existente alterado. |
| `lib.js` | Reexporta as funções novas. |
| `genesys.js` | + seção "respostas por palavra-chave" (leitura das mensagens da conversa aberta, regra de turno, fila, preenchimento com o `insertAndCheck` existente). Ganchos: chamada no fim do `tick`, `lastAutomationAt` em `automated()`, saudações lembradas, exceção do `isOwnSuggestion` no `autoMode`. |
| `background.js` | Cria os exemplos na instalação (se não houver nada), limpa `k:` junto com `h:`, repassa `keyword` no histórico e `inbound` no status da tela. |
| `popup.html` / `popup.css` | Novo card "Respostas por palavra-chave" (mesmo visual). Telas antigas intactas. |
| `replies-ui.js` | **Novo.** Lógica do painel (independente do `popup.js`). |
| `popup.js` | Só o texto do histórico para o tipo novo "sugerida". |
| `capture.js` | Diagnóstico: o rótulo das fotos/avatares (que trazia o nome completo do cliente em minúsculas) passa a sair como `<nome>`. |
| `manifest.json` | Versão 1.2. |
| `tests/` | **Novo.** Testes unitários, simulador da tela do Genesys e teste de ponta a ponta. |

Nenhuma dependência nova na extensão.

## 4. Testes

```
node --test tests/lib.test.mjs   # 19 testes: regras de correspondência + regressão de renderTemplate, firstName, analyzeConversation, isFresh…
node tests/e2e.mjs               # 37 passos: extensão real no Chromium + tela simulada do Genesys (precisa do Playwright)
```

O teste de ponta a ponta cobre: instalação (config e exemplos), modo escrever (saudação primeiro, depois a
resposta), acentos/maiúsculas, frase maior, sem repetição, várias palavras-chave, palavra parecida, sem
correspondência, não escrever por cima do que você digita, aviso do sistema, resposta desativada/ativada, recurso
desligado, pista de classe do balão, pausa geral, reabrir cliente já cumprimentado, **modo automático** (envia e
volta), automático + palavra-chave, sugestão não trava o automático, rascunho seu continua travando, modo API,
popup antigo (carregar/salvar saudação, trocar modo, histórico), painel novo (cadastrar, validar, pesquisar,
editar, ativar/desativar, testar, excluir, ligar/desligar) e persistência ao fechar e abrir o navegador.

## 5. Limitações / o que conferir no Genesys de verdade

- **Leitura das mensagens do cliente**: usa os seletores reais do Genesys, tirados das capturas de 14/12/2026
  (`message-group-message`, `messaging-gadget-message-textbody`, classe `_outbound_` = você, `_outbound_` +
  `_bot_` = robô; anexos e avisos do sistema ficam de fora). As mensagens do robô não contam como resposta sua,
  então o que o cliente contou ao robô antes da transferência também é considerado. Se o Genesys mudar a tela,
  entra a detecção automática pelos balões. O simulador dos testes reproduz essa estrutura, mas a validação final
  é no Genesys real: o card novo mostra "Conversa aberta — mensagens lidas: N do cliente · M suas · K do robô".
- Só funciona na **conversa aberta** (é a única cuja caixa de mensagem e mensagens estão visíveis). Ao abrir uma
  conversa, as mensagens do cliente ainda sem resposta são analisadas.
- Palavra-chave é frase exata: "esqueci a senha" não acha "esqueci minha senha" — cadastre as duas na mesma
  resposta, ou use `*`.
- Modo API: o modo API não depende da tela e não pôde ser testado ponta a ponta sem uma organização Genesys; o
  código dele só ganhou a limpeza de `k:` e o repasse do campo `keyword` no histórico.
