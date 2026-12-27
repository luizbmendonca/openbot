---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "memoria-infinita"
updated_at: "2026-12-19T13:30:00Z"
---

# Product Change — Memória infinita

> **Leitura atual:** O agente passa a se comportar como se lembrasse de tudo, com a janela do
> modelo continuando finita e nas mãos do provedor. O Bastion guarda a conversa inteira no
> computador, sem teto, inclusive o que as ferramentas devolveram, e dá ao agente como procurar
> nela. Depois de uma compactação, de um reinício, da perda da sessão ou de uma troca de provedor,
> o agente retoma o trabalho sozinho. Um caderno pequeno mantém o que está valendo, e cada trabalho
> de vários passos deixa uma lembrança de como foi feito. A sessão e a compactação do provedor
> continuam como hoje: a memória própria soma.
> Recomendação: seis fases. As três primeiras formam a primeira entrega, e o owner já mandou
> construí-las.

Pedido do owner em 19/12/2026, numa thread do projeto Bastion. Ele trouxe um estudo próprio sobre
memória, pediu a avaliação desse estudo e um plano testável para "criar o conceito de contexto
infinito". No mesmo dia pediu que as lembranças de processos entrassem no plano: "ao invés de eu
transformar o processo numa skill, eu compacto uma lembrança de como aquele processo aconteceu".
Esta evolução realiza e amplia a
[issue #27](https://github.com/luizbmendonca/openbot/issues/27).

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion e a `main` de 19/12/2026
  (versão 0.4.0, commit `f138f073a`).
- `[EVIDENCED]` A memória de uma conversa é a sessão nativa do provedor, com a compactação dele. No
  Codex, o Bastion pede a compactação quando o contexto chega a 80% da janela
  (`CONTEXT_COMPACTION_THRESHOLD` em `src/backend/agent-service.ts`). Claude, Copilot e os agentes
  ACP (Gemini e Grok) compactam sozinhos, e o Bastion hoje não fica sabendo.
- `[EVIDENCED]` O Bastion guarda um registro da conversa para a tela e para a troca de provedor.
  Ele corta em 2.000 mensagens ou 4 milhões de caracteres e não guarda o que as ferramentas
  devolveram (`src/backend/conversation-log-store.ts`).
- `[EVIDENCED]` Na troca de provedor, o novo modelo recebe a transcrição literal do que ainda não
  viu, até 60 mil caracteres e sem resultados de ferramenta (evolução `historico-entre-provedores`,
  fase 01 entregue).
- `[EVIDENCED]` As instruções permanentes do agente levam o perfil e o prompt da aba Context
  (evolução `contexto-do-agente`, fase 01 entregue). Elas não informam a data nem a hora.
- `[EVIDENCED]` O Bastion já oferece ferramentas próprias ao agente nas quatro famílias de
  provedor (Codex, Claude, Copilot e ACP) e já faz geração avulsa, sem ferramentas, no provedor do
  agente. A criação guiada usa essa geração.
- `[EVIDENCED]` Uma sessão do Codex guarda a lista de ferramentas com que começou e ignora
  ferramentas dadas na retomada. Conferido na fase 01 com os programas do Codex 0.144.1 e 0.180.0 e
  um modelo de mentira. Por isso as ferramentas de memória chegam a uma conversa antiga do Codex
  por uma ponte local, informada a cada retomada, sem trocar de sessão.
- `[INFERRED]` Claude, Copilot e ACP recebem as ferramentas a cada retomada (lido no código e
  conferido com programas de mentira, sem conta real).
- Continuam como estão: a sessão e a compactação de cada provedor, a transcrição literal na troca,
  a aba Context como o lugar do que a pessoa escreve, as filas, a pesquisa delegada, as rotinas, os
  workflows, as conexões MCP e o controle de ação. O produto continua sem chave de API, sem
  servidor e com os dados no computador da pessoa.
- Esta evolução realiza três invariantes do Product Prototype: **decisões com fonte e vigência**,
  **dados locais** e **agentes não são reiniciados para simplificar**.

**Dependências:** nenhuma declarada. Interações com o que já está na `main`:

- `historico-entre-provedores` (fase 01 entregue): a fase 02 desta evolução acrescenta à troca o
  caderno, o aviso de retomada e a busca. A transcrição literal continua.
- `contexto-do-agente` (fase 01 entregue): a fase 04 acrescenta à aba Context uma seção de
  memória, separada do que a pessoa escreveu. O contexto continua sendo só o que a pessoa escreve.
- `aprendizado-de-skills` (definição em PR, fora da `main`): a skill destilada continua lá. Esta
  evolução entrega as lembranças de processos de que ela pode partir.

## Mandato da mudança

A postura é top-down. Em 19/12/2026 o owner aprovou o plano desta evolução e as dez decisões que
ele traz. São os pontos fixos:

- `[DECIDED]` A memória própria é uma evolução nova, `memoria-infinita`, que realiza e amplia a
  issue #27. O trabalho anda num ramo só, com uma PR em rascunho para a `main`.
- `[DECIDED]` A base é a `main`. O código do piloto não entra: nem o extrator por regras
  (`task-memory.ts`, `memory-answer.ts`) nem o motor Siesta. Do piloto ficam as ideias do contrato,
  do índice e do arnês de teste.
- `[DECIDED]` Lembranças de processos vêm antes de skills e entram na fase 03.
- `[DECIDED]` As fases 01 a 03 são construídas em sequência, com um teste curto ao fechar cada
  uma. O teste grande só roda com o conjunto implementado.
- `[DECIDED]` O Codex é o testador e só entra depois da implementação: campanha 1 com as fases 01
  a 03, campanha 2 com as fases 04 e 05.
- `[DECIDED]` Autorização com prazo e uso único fica fora. É controle de ação, não memória.
- `[DECIDED]` A consolidação em segundo plano pode gastar a assinatura da pessoa, com orçamento
  diário, modelo e esforço baratos e o custo mostrado na tela.
- `[DECIDED]` O caderno fica sempre presente e é pequeno, perto de 1,5 mil tokens. Ele sai se o
  teste não mostrar ganho. Isso muda o "zero bytes no resto do tempo" da issue #27.
- `[DECIDED]` Embeddings e modelo local embutido ficam adiados até um teste de paráfrase pedir.
- `[DECIDED]` As PRs #5 e #8 do piloto ficam como arquivo, sem merge. O seletor de estratégia de
  memória por conversa perde o objeto.

O Product Lead recomenda como expressar cada peça dentro desses pontos e não muda nenhum deles sem
uma decisão do owner. O plano chamou as fases de "passos 1 a 6"; são as fases 01 a 06 do
[mapa](PRODUCT-PROGRESSION.md).

## Tese e resultado pretendido

O Product Prototype descreve a pessoa voltando à conversa dias depois, ou depois de trocar de
modelo, e o agente retomando com a decisão vigente e mostrando de onde ela veio.

`[EVIDENCED]` Hoje isso depende do que a compactação do provedor decide guardar. Um resumo guarda
pouco do que volta a ser usado: no [Compact-Bench](https://arxiv.org/abs/2610.31710), o melhor
resumidor preserva 16,0% dos detalhes literais reutilizados, e um índice mecânico preserva 79,1%.
Depois de uma compactação no meio do trabalho, o acerto médio é 56,7% no
[CompAct-Bench](https://arxiv.org/abs/2611.25673), e a falha mais comum é perder o estado do
trabalho. No Bastion, o registro ainda corta o histórico e não guarda resultados de ferramenta.

`[INFERRED]` A aposta é guardar o original para sempre, deixar o agente procurar nele, manter
sempre presente só o pouco que não pode faltar e fazer a manutenção fora da conversa. As fontes
estão em [Evidência e alternativas](#evidência-e-alternativas).

"Contexto infinito" aqui são cinco promessas que dá para verificar:

| Promessa | Como se verifica |
| --- | --- |
| Nada se perde | Qualquer mensagem ou resultado de ferramenta, de qualquer época, volta literal e com a fonte. |
| O agente retoma sozinho | Depois de compactação, reinício, perda de sessão ou troca de provedor, o trabalho segue sem a pessoa reexplicar. |
| Vale o que está valendo | Correção, retirada e prazo são respeitados. Valor antigo nunca aparece como atual. |
| Custo plano | Tokens por turno e tempo de resposta não crescem com o tamanho do histórico. |
| A pessoa manda | Ela vê, corrige e apaga o que o agente sabe, e apagar remove também o que foi derivado. |

**Primeiro marco.** A pessoa pede um levantamento longo. No meio, uma ferramenta devolve um número
de protocolo. A conversa compacta várias vezes. Dias depois ela pergunta o protocolo, e o agente
responde o número exato, com a data e a origem. Depois ela pede "faça o fechamento como da outra
vez", e o agente segue os passos que funcionaram e a correção que ela tinha feito.

## Experiência que muda

1. **Nada se perde.** Cada mensagem, resposta, chamada de ferramenta e resultado de ferramenta fica
   guardado no computador, sem teto. A pessoa pergunta por algo antigo, o agente procura, abre o
   trecho e responde literal, com a data e a origem. A conversa mostra que ele consultou a memória.
2. **O agente sabe que dia é hoje.** O Bastion informa a data e a hora locais em cada turno e
   avisa o agente dos compromissos anotados que vencem.
3. **O agente retoma sozinho.** Depois de uma compactação, de um reinício, da perda da sessão ou de
   uma troca de provedor, o turno seguinte começa com um aviso curto que o Bastion monta: o que
   houve, o que ficou pendente e os recibos das ações com efeito feitas desde o aviso anterior. O
   que mudou no caderno vem no bloco do caderno. O agente segue sem a pessoa reexplicar e sem
   repetir o que já fez.
4. **"Lembre disso."** O agente anota no caderno uma nota curta, com a frase da pessoa como fonte e
   a vigência. Uma correção substitui a nota, uma retirada a tira e um prazo a vence. O valor antigo
   não volta como atual, mas continua consultável como passado. Fora da conversa, um consolidador,
   só quando a pessoa o liga para notas, propõe notas a partir do que aconteceu, e só entra o que
   tem fonte e citação literal conferidas pelo Bastion.
5. **O agente lembra como fez.** Um trabalho de vários passos que termina deixa uma lembrança
   compacta: o pedido, os passos, os erros, as correções da pessoa e o resultado. Quando um pedido
   parecido aparece, o agente abre as lembranças da mesma família, compara o pedido com elas antes
   de agir, segue o que funcionou e reconhece quando o caso novo é uma exceção: num conflito, vale a
   restrição do pedido, e ele pergunta.
6. **A pessoa manda.** Na aba Context, uma seção de memória mostra o caderno e as lembranças, cada
   item com a fonte. A pessoa corrige, retira e apaga. Apagar remove tudo o que deriva, e nada
   apagado reaparece.
7. **Um ano ao custo de uma semana.** O custo por turno e o tempo de resposta não crescem com o
   histórico. A pessoa pergunta "o que fizemos em março?" e recebe a resposta.
8. **O que vale para todos os agentes.** A pessoa promove uma nota a pessoal, e ela passa a valer
   para todos os agentes dela. Nada vira pessoal sem a pessoa pedir.
9. **Custo à vista.** O trabalho em segundo plano tem limite diário, mostra quanto consumiu e pode
   ser desligado.

## Regras que não mudam

`[DECIDED]` Aprovadas com o plano. Valem para todas as fases:

1. O registro só recebe acréscimos. Apagar é um ato da pessoa e remove tudo o que deriva.
2. Nada entra no caderno sem fonte no registro e citação literal conferida pelo Bastion.
3. Só a fala da pessoa cria decisão. Texto de documento, página ou outro agente vira no máximo
   fato com fonte.
4. O que foi substituído, retirado ou venceu é filtrado antes de chegar ao modelo. Continua no
   registro para responder sobre o passado.
5. Nenhum campo de domínio. O caderno não sabe o que é fornecedor nem teto.
6. O caderno muda pouco. Ele é reescrito no início de sessão ou depois de uma compactação; no
   meio, só recebe acréscimos curtos. Isso preserva o cache do provedor.
7. O corpo de uma lembrança de processo vem do registro, montado por programa. O modelo só rotula.
8. O Nativo continua. Sessão e compactação do provedor seguem como hoje, e a memória própria soma.

## Escopo e limites

Dentro: registro sem teto, busca pelo agente, relógio, aviso de retomada, caderno com vigência e
compromissos com data, consolidador com orçamento, lembranças de processos, seção de memória com
correção e apagamento em cascata, custo plano com histórico longo e escopo pessoal.

- `[EXCLUDED]` Autorização com prazo e uso único. A memória entrega a fonte e a vigência de que o
  controle de ação vai precisar, e não bloqueia nenhuma ação.
- `[EXCLUDED]` Skill destilada, aprovada e versionada. Segue na evolução `aprendizado-de-skills`.
- `[EXCLUDED]` Embeddings e modelo local embutido, até um teste de paráfrase mostrar que a busca de
  texto não basta.
- `[EXCLUDED]` Siesta, Hindsight, Mem0 e Zep embarcados no produto, e o código de regras do piloto.
- `[EXCLUDED]` Seletor de estratégia de memória visível para a pessoa. Os braços de comparação do
  teste são ligados por configuração e não aparecem no produto.
- `[EXCLUDED]` Memória de projeto compartilhada por vários agentes numa mesma conversa. Fica com a
  evolução de chat em grupo. Um auxiliar de pesquisa não recebe memória por padrão.
- `[EXCLUDED]` Disparar um trabalho na hora marcada de um compromisso. Isso é de rotinas e
  workflows. Aqui o agente só fica sabendo do que vence.
- `[EXCLUDED]` Editar a janela do modelo ou trocar a compactação do provedor. O Bastion não monta o
  prompt do modelo.
- `[EXCLUDED]` Levar a memória para outro computador ou para a nuvem.

## Evidência e alternativas

O detalhe de cada número, com as ressalvas de leitura, está em
[studies/avaliacao-do-estudo.md](studies/avaliacao-do-estudo.md).

- `[EVIDENCED]` O piloto G04 não mediu memória longa. A conversa de 200 turnos somava 26 mil tokens
  numa janela de 31 mil, as compactações tiraram cerca de 5% do contexto cada uma, e o Nativo não
  errou nenhuma lembrança. O que o G04 prova é que o extrator por regras não generaliza (25% no
  roteiro reservado) e que manter memória dentro do turno custa caro (nove vezes a entrada). Fonte:
  [relatório
  G04](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/G04-ESTRATEGIAS.md)
  e os registros brutos do mesmo commit.
- `[EVIDENCED]` Guardar o original importa. No
  [LongMemEval-V2](https://arxiv.org/html/2605.12493v1), tirar os trechos originais derruba a
  precisão de 57,0% para 33,5%, e agentes que procuram fazem 68,7% e 70,1% contra 38,1% da
  recuperação estática.
- `[EVIDENCED]` Filtrar a vigência antes de expor funciona melhor que instruir. Num
  [estudo de revogação](https://arxiv.org/html/2609.08258v2) com 1.620 casos, filtrar o que foi
  revogado levou as decisões indevidas de 43,1% para zero. Reforçar a instrução baixou para 37,2%.
- `[EVIDENCED]` Experiências guardadas ganham de regras destiladas. No
  [SkillEvolBench](https://arxiv.org/html/2605.24117v1), recuperar experiências compactadas por um
  programa fixo fez 37,6% nas tarefas reservadas, contra 34,7% sem memória e 32,2% com skills
  escritas por especialistas.
- `[EVIDENCED]` Um modelo real procura sozinho. Em 23/12/2026, no Mac do owner (Codex 0.177.4,
  `gpt-5.6-luna` em esforço baixo), um agente cuja sessão começou sem as ferramentas de memória
  buscou por conta própria pela ponte, antes e depois de uma compactação, e acertou os quatro
  fatos pedidos. No roteiro de exemplo, o código lido de uma ferramenta sobreviveu à compactação
  do Codex e foi respondido sem busca, com a memória ligada ou desligada, como no G04. É uma
  amostra de vinte chamadas: a campanha 1 é que mede.
- `[OPEN]` O ganho das experiências é modesto e foi medido em tarefas de programação. Se ele se
  repete em trabalho de escritório em português é o que o teste das lembranças mede.
- Alternativa descartada: **trazer o piloto**. O extrator é feito de regras moldadas a um roteiro de
  compras, e o Siesta não pode ser redistribuído. Decisão da issue #27, confirmada.
- Alternativa descartada: **o Bastion escolher o que injetar a cada turno**. O Bastion dirige CLIs
  que guardam e compactam o próprio contexto. No G04, a seleção feita pelo aplicativo injetou seis
  pedidos idênticos e uma autorização cortada. Quem decide buscar é o agente, por ferramenta.
- Alternativa descartada: **resumo no lugar do original**. É o que derruba a precisão quando o
  detalhe volta a ser necessário.
- Alternativa descartada: **tabela de estado com campos como fornecedor e teto**. Repete o molde
  que caiu para 25% fora do roteiro de origem.
- Alternativa descartada: **skill primeiro**. A experiência guardada perto do original vale mais
  que a regra destilada, e a skill pode nascer dela depois.

## Capacidades e consequências

- O registro cresce sem limite no disco da pessoa. Ele é local e a pessoa pode apagar.
- `[EVIDENCED]` (fase 01) O backup deixa de fora o registro de um agente que passe de 1 GB e
  avisa, e é recusado se o total passar de 3,5 GB. A cópia automática antes de uma atualização
  deixa a memória de fora acima de 200 MB. Apagar um agente apaga o registro dele, mas não as
  cópias em backups antigos.
- (fase 01) O que uma ferramenta devolve é guardado como o provedor entrega ao Bastion.
  `[EVIDENCED]` No Claude, uma saída grande chega cortada perto de 30 mil caracteres (medido).
  `[INFERRED]` No Copilot o corte fica perto de 20 KB, e nos agentes ACP pode chegar só a linha
  exibida (lido no código e nos tipos, sem conta para medir).
- `[EVIDENCED]` (fase 01) O resultado de ferramenta é guardado como chega, sem filtro e sem cifra.
  Uma senha que um comando imprime fica no registro e nos backups feitos depois.
- `[EVIDENCED]` (reparos, 25/12/2026) O que as ferramentas devolveram antes da atualização agora é
  copiado para o registro, até onde cada provedor ainda entrega. Também sem filtro: uma senha que um
  comando imprimiu naquela época passa a estar no registro e nos backups feitos daqui em diante. Não
  há teto de tamanho, e isso pode, sozinho, levar um registro além de 1 GB ou a memória inteira além
  de 200 MB, e então ela sai do backup ou da cópia automática. "Nada se perde" segue limitado para o
  tempo antes da atualização: há sessões que devolvem só uma parte, ou nada. No Copilot, no Gemini e
  no Grok uma conversa só é lida depois de aberta na tela ou por um turno, e o Bastion não abre
  nenhuma para isso: se o agente foi movido para outro provedor, os resultados antigos da conversa
  anterior num desses três, quando ela não foi lida antes da troca, ficam de fora até ele voltar a
  ela. Conferido com os programas reais do Codex e um modelo de mentira; no Copilot, com o programa
  real e um modelo de mentira; nos outros, só com imitações.
- O que as ferramentas devolvem pode ser sensível, como e-mails e documentos. Tudo fica no
  computador. Um trecho sai dele quando o agente o usa numa conversa com o provedor, como já
  acontece hoje com o que ele lê, e também em segundo plano, com o agente ocioso: por padrão, só
  trechos dos trabalhos feitos, para dar nome a eles; com as notas em segundo plano ligadas, também
  o que foi dito desde a última vez. A exportação de diagnóstico continua sem dados privados.
- `[EVIDENCED]` (fase 02) Com as notas em segundo plano ligadas, o consolidador envia trechos da
  conversa ao provedor do agente, resultados de ferramenta incluídos, com o agente ocioso. Desde
  26/12/2026 elas vêm desligadas, e então nada sai para notas. A frase acima foi corrigida depois
  dessa decisão.
- `[EVIDENCED]` (fase 02, achado de 25/12/2026, fechado depois: ver o item seguinte) No Codex, o
  pedido do consolidador tinha a ferramenta de sub-agente. Parte do que ela alcançava dependia das
  configurações do Codex da pessoa e das que o Codex aceita da pasta compartilhada, ou do topo de um
  repositório Git que a contém, quando confia nela. Parte não dependia de configuração nenhuma: no
  0.144.1 e no 0.177.4, a versão do owner, um sub-agente podia mandar ao provedor uma imagem do
  computador, se o modelo soubesse o caminho. Um sub-agente também podia usar outro modelo, que pode
  ser mais caro, e o consumo dele não entrava no limite diário nem na tela. Visto com os programas
  reais e um modelo de mentira. No Claude, com a conta real do owner, o pedido não tinha ferramenta
  nem conector.
- `[EVIDENCED]` (reparos, 25/12/2026) No Codex, o pedido do consolidador agora roda numa pasta vazia
  só dele, sem sub-agente, com todos os servidores MCP declarados desligados, e só sai depois que o
  Codex confirma isso de cada um. Abaixo do Codex 0.150.0 nada sai. Visto com os programas reais
  0.150.0, 0.177.4 e 0.180.0 e um modelo de mentira; com conta real, em dois pedidos de 26/12/2026,
  no 0.177.4. A base acima chama a geração avulsa de "sem ferramentas". Para o consolidador no Codex
  isso ainda não é exato: sobram algumas ferramentas do próprio Codex, que não rodam comando, e as
  que abrem imagem ou mudam arquivo foram recusadas nos testes com o 0.177.4 e o 0.180.0. A criação
  guiada e a configuração de conexões só perderam o sub-agente (a partir do 0.145.0) e os servidores
  de nome incomum. O que segue aberto, como as configurações do Codex da própria pessoa, está em
  [PRIVACY.md](../../../PRIVACY.md), parte "Memory upkeep", que diz que a lista não é completa.
- `[EVIDENCED]` (fase 03) Com o nome dos trabalhos ligado, como vem de fábrica, um trabalho
  terminado é enviado ao provedor do agente, com o agente ocioso, para receber o rótulo: o pedido da
  pessoa, os nomes das ferramentas com até 100 caracteres do que cada uma recebeu, o começo da
  resposta e o que a pessoa disse em volta do trabalho. O que as ferramentas devolveram não vai, mas
  a resposta do agente pode repeti-lo. Um trabalho feito sob um provedor anterior vai ao provedor
  atual. O mesmo trabalho pode ser enviado até nove vezes, e mais quando um pedido é cortado ou um
  backup é restaurado. Lido no código e conferido com imitações de provedor; ver
  [PRIVACY.md](../../../PRIVACY.md), partes "Jobs the agent did" e "Memory upkeep".
- `[EVIDENCED]` (fase 03) Uma lembrança guarda trechos do que as ferramentas receberam e
  devolveram, sem filtro. Uma senha que a pessoa digitou, ou que uma ferramenta recebeu ou
  imprimiu, pode estar numa lembrança e nos backups; a que ela digitou ou a ferramenta recebeu
  pode ir também num pedido de rótulo.
- (fase 03) O que as lembranças custam nos turnos do agente. `[EVIDENCED]` Na quarta passada com
  conta real, com os textos de então e pela estimativa da porta de teste (caracteres divididos por
  três), o aviso antes da mensagem ficou entre 195 e 242 tokens a cada mensagem que nomeia um
  trabalho, a lista, com um trabalho, entre 152 e 168 tokens quando a sessão a recebe, e uma
  lembrança aberta entre 818 e 915; duas abertas juntas, em passadas anteriores, perto de 1.400. Nas
  quatro passadas com rótulo, um pedido gastou, entrada e saída somadas, entre 7 mil e 7,4 mil
  tokens no Codex e entre 4,4 mil e 5,3 mil no Claude. `[ASSUMED]` O rótulo usa no máximo 40 de cada
  100 tokens do limite diário do consolidador.
- O caderno e a descrição das ferramentas de memória somam um custo fixo pequeno a todo pedido.
  O owner aceitou esse custo, e o teste diz se ele se paga.
- O consolidador gasta a cota da assinatura fora da conversa. Por isso tem limite diário, custo à
  vista e pode ser desligado.
- A regra "só a fala da pessoa cria decisão" protege contra instrução plantada em documento, página
  ou mensagem de outro agente.
- Cada peça tem um braço de comparação no teste. A que não provar o que promete sai ou encolhe, e
  quem decide é o owner, com os números. Ver [studies/plano-de-teste.md](studies/plano-de-teste.md).
- A direção técnica está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md) e é só recomendação.

## Decisões, suposições e pontos abertos

Em 26/12/2026 o owner aceitou as recomendações para as sete decisões dos reparos, numa resposta
só. Três estavam ditas na pergunta: os três reparos ficam, resultados antigos de ferramentas entram
no registro e nos backups, e o defeito do agente movido vira um item à parte. As outras quatro
foram aceitas em conjunto, sem serem ditas uma a uma. Os itens abaixo já dizem o que ficou e de
qual dos dois jeitos; o do agente movido não está entre eles, porque fica fora desta evolução. Ele
pode mudar cada uma. O relato está em
[PRODUCT-PROGRESSION.md](PRODUCT-PROGRESSION.md#depois-dos-reparos-26122026).

- `[DECIDED]` Os dez pontos do [mandato](#mandato-da-mudança) e as oito
  [regras](#regras-que-não-mudam).
- `[ASSUMED]` A unidade de memória é a conversa de um agente. Um agente não lê a memória de outro
  até a fase 06, e lá só o que a pessoa promover.
- `[ASSUMED]` (fase 01) Uma thread solta também é uma unidade de memória: tem registro e busca só
  da própria conversa. O brief da fase falava de agentes. O owner pode reverter.
- `[ASSUMED]` Os tamanhos são pontos de partida: caderno perto de 1,5 mil tokens, lembrança perto
  de 1,5 mil tokens e no máximo três lembranças da mesma família por consulta.
- `[DECIDED]` (em 26/12/2026, pelo owner, depois da campanha 1) As notas automáticas do consolidador
  saem do padrão e ficam no código, desligadas, para serem medidas sozinhas depois. Seguem
  funcionando as notas que a pessoa pede, a nota trocada por outra e o índice dos trabalhos, com os
  rótulos (corrigido, recusado).
- `[ASSUMED]` Como isso foi feito. São dois interruptores: o que já existia, "Name past jobs in the
  background", vem ligado e governa todo o trabalho em segundo plano; o novo, "Also add notes in the
  background", vem desligado e só funciona com o primeiro ligado. Um perfil em uso mantém o primeiro
  como estava e fica com as notas desligadas, também onde a pessoa tinha escolhido "ligado", porque
  o arquivo não distingue essa escolha do padrão. O que foi dito com as notas desligadas não é
  enviado para notas depois. O limite diário é um só, conservador, e a pessoa pode mudá-lo. Com o
  padrão, os rótulos são o único trabalho em segundo plano e usam no máximo 40 de cada 100 tokens
  dele; a tela não diz quando eles param no dia. O owner pode reverter cada um.
- `[ASSUMED]` A seção de memória fica na aba Context, como a evolução `contexto-do-agente` previu.
- `[ASSUMED]` Nos agentes ACP, que não avisam a compactação, o Bastion a infere pela queda no uso
  de tokens.
- `[OPEN]` Se cada peça se paga. A campanha 1 do teste responde para busca, retomada, caderno e
  lembranças, e o owner decide o que fica.
- `[OPEN]` Se a busca de texto acha paráfrase. Se não achar, embeddings voltam à mesa.
- `[OPEN]` Se o investigador auxiliar da fase 05 é necessário. Só entra se perguntas históricas
  difíceis falharem no teste.
- `[DECIDED]` (fase 01, em 26/12/2026) O Bastion recupera o que as ferramentas devolveram antes da
  atualização, e esse texto antigo, que pode ser privado, é copiado para o registro e os backups.
  As duas coisas estavam ditas na pergunta que o owner respondeu. O reparo tinha
  sido construído em 25/12/2026, antes da resposta, como o resultado da fase 02 avisou: as chamadas
  e os resultados que os provedores ainda entregam entram no registro, marcados como recuperados.
  Aceitas em conjunto, sem serem ditas uma a uma: a cópia não tem interruptor; o tamanho ainda pode
  acabar com as cópias automáticas, e se haverá um teto se decide com a fase 04, que traz o apagar
  de um item; o Bastion não lê, por
  ora, os arquivos de sessão do próprio Codex, e os comandos das sessões escritas pelo 0.150.0 ou
  anterior seguem sem voltar; no Copilot, no Gemini e no Grok, uma conversa anterior só é
  recuperada quando o agente volta a ela. Ele pode mudar cada uma.
- `[DECIDED]` (fase 01, em 26/12/2026, pelo owner, depois da campanha 1) O agente tenta uma segunda
  busca, mais curta, antes de desistir, e confere que achou tudo antes de somar ou concluir.
  `[ASSUMED]` Quem diz isso ao agente é a resposta da busca, só nos casos em que cabe: nada
  encontrado, filtro que deixou entradas de fora, também quando há resultado, entradas que só têm
  parte das palavras, ou resultados que não couberam na resposta. Conforme o caso, o texto pede
  outra forma de escrever, menos palavras, ou que o agente veja o resto antes de somar, contar ou
  dizer que é tudo. Na conta do que ficou fora do filtro e na de partes das palavras não entram a
  mensagem que o agente está respondendo nem o que ele escreveu depois dela no mesmo turno;
  perguntas e anúncios de turnos anteriores entram. O owner pode reverter.
- `[DECIDED]` (fase 02, em 26/12/2026, pelo owner, depois da campanha 1) O aviso de retomada traz só
  recibos de ações com efeito e pendências, tem um teto menor que os 4.800 caracteres de antes e não
  é mais entregue inteiro de novo a cada compactação.
- `[ASSUMED]` (fase 02) Como isso foi feito. O teto é de 1.600 caracteres, com até 800 para as
  ações. Entram as ações feitas desde o último aviso recebido, e de novo as de resultado
  desconhecido, até o oitavo dos últimos pedidos ou até o pedido do turno cortado, se for mais
  antigo; depois de uma sessão perdida ou de uma troca de provedor, também as desse período que um
  aviso anterior já contou. Uma ferramenta que o Bastion não sabe se tem efeito entra num grupo,
  chamada por chamada. Um aviso dado no meio do turno conta como recebido quando o agente segue
  depois dele; no Codex, só depois que o próprio Codex mostra o texto na conversa. O último pedido e
  o fim da última resposta também vão depois de uma sessão perdida ou de uma troca de provedor, ou
  quando a mensagem nova só diz "sim" ou manda seguir. Depois de um turno cortado, a pendência é o
  pedido daquele turno, e não a última coisa dita; se mensagens posteriores da pessoa não tiveram
  turno, por exemplo porque o provedor as recusou, o aviso cita a mais nova, como não respondida,
  com o mesmo tamanho e a mesma marca, e conta as outras. Em geral não entra uma que a mensagem nova
  repete com as mesmas palavras. Uma mensagem recusada depois de um turno que terminou não aparece
  como pendente. Depois de uma interrupção na mesma sessão, o caderno diz quais notas acabaram, traz
  de novo as que valem e só conta os trabalhos, sem a lista. Um recibo não traz o começo do que a
  ferramenta devolveu. O owner pode reverter cada um.
- `[OPEN]` (fase 02) Se o aviso de retomada pode citar uma frase antiga da pessoa. A regra 4 diz que
  o que foi substituído é filtrado antes de chegar ao modelo. O caderno filtra. O aviso citava os
  três últimos pedidos dela ao pé da letra. Agora cita um pedido, cortado quando longo, só em três
  casos: quando ele não foi respondido por inteiro, depois de uma sessão perdida ou de uma troca de
  provedor, e quando a mensagem nova só manda seguir ou diz "sim". Depois de um turno cortado, cita
  também a mais nova das mensagens posteriores dela que não tiveram turno. Um valor depois corrigido
  ainda pode estar numa dessas frases, ou na resposta dela a uma pergunta do agente num turno
  cortado. Em 25/12/2026, antes da resposta do owner, como o resultado da fase 02 avisou, foi
  construída a marca: ao lado de um pedido citado, o aviso diz quando uma nota feita daquela
  mensagem foi substituída, retirada ou venceu. A frase antiga continua ali. A marca é mais fraca
  que o filtro da regra 4, então o texto da regra ainda não é cumprido pelo aviso. Um valor que
  nunca virou nota, ou repetido em outra mensagem, fica sem marca. Em 26/12/2026 o owner manteve a
  marca, como um dos três reparos, e aceitou, em conjunto com as outras recomendações, que a
  campanha meça se o modelo a respeita, o que ainda não foi medido. Segue aberto se a marca basta ou
  se a frase antiga deve sair do aviso: é dele, com números.
- `[OPEN]` (fase 02) Se uma sessão do Claude perdida pede reenvio automático. Hoje a mensagem que
  encontra a sessão recusada pelo provedor falha à vista, a pessoa reenvia e a conversa segue com o
  aviso de retomada. O resultado da fase diz "sem a pessoa reexplicar"; reenviar não é reexplicar,
  mas é um passo dela. Decisão do owner pendente.
- `[OPEN]` (fase 02) Onde fica um lembrete no Codex. Com `apps` do Codex ligado, que é a
  configuração normal, um agente real mandou "me lembre amanhã" para as automações do próprio Codex
  e não anotou no caderno. O texto da ferramenta agora pede a nota no Bastion mesmo quando outra
  ferramenta é usada. Em 26/12/2026 o owner liberou uma rodada com `apps` ligado: o agente anotou
  no caderno, criou também uma automação de verdade na conta dele, apagada depois a pedido dele, e
  lembrou sozinho no dia seguinte do roteiro. Foi uma rodada só, no `gpt-6.3-astra`, por uma cópia
  alterada da porta, então não separa o texto corrigido do modelo. Fica aberto: o compromisso passa
  a existir em dois lugares, e se a pessoa cancelar num, o outro pode continuar valendo, o que não
  foi testado; e se a rodada deve ser repetida no `gpt-5.6-luna`, o modelo da falha, o que cria
  outra automação de verdade. As outras saídas seguem sendo aceitar como está, ou o Bastion
  desligar `apps` nos agentes.
- `[OPEN]` (fase 02) Se as notas automáticas voltam ao padrão depois de medidas sozinhas. Por ora
  estão fora dele, por decisão do owner de 26/12/2026, acima. A frase de "Capacidades e
  consequências" sobre quando um trecho sai do computador foi corrigida depois dela.
- `[DECIDED]` (fase 02, em 26/12/2026) O pedido do consolidador no Codex é fechado em código: roda
  numa pasta própria em vez de `~/OpenBot/Shared`, sem a ferramenta de sub-agente onde a versão do
  Codex aceita, com uma versão mínima do Codex e com a conferência, antes de enviar, de que nenhum
  servidor está ligado para o pedido. Foi construído em 25/12/2026, antes da resposta do owner, como
  o resultado da fase 02 avisou. O owner manteve o reparo, como um dos três ditos na pergunta, e
  aceitou, em conjunto com as outras recomendações, que o que ainda alcança o pedido fechado fica
  como está. Nas conferências de 26/12/2026 com a conta real dele o pedido saiu assim duas vezes.
  Ele pode mudar isso.
- `[ASSUMED]` (reparos) A versão mínima do Codex para o consolidador é a 0.150.0, a primeira que diz
  de cada servidor se está desligado; a das conversas segue 0.144.1. Abaixo dela, o consolidador
  funciona como desligado para os agentes no Codex, e o que foi dito até a atualização não é enviado
  depois. Um pedido que não pode ser conferido espera e não perde nada. A criação guiada e a
  configuração de conexões, que usam o mesmo caminho, só receberam o que não lhes custa nada: sem
  versão mínima, sem pasta própria e sem conferência que as impeça. O owner pode mudar cada um.
- `[ASSUMED]` (reparos) A marca do aviso só nasce da ligação entre uma nota e a mensagem de que ela
  veio, nunca de comparar palavras. A recuperação só lê o que cada provedor entrega pela interface
  pública dele e existe para os quatro tipos de provedor. A linha de busca diz que a entrada foi
  recuperada. No Copilot, no Gemini e no Grok a recuperação não abre conversa nenhuma: lê só a que o
  Bastion já abriu para a tela ou para um turno. Uma leitura que não termina é abandonada em dois
  minutos, desde 26/12/2026 também no Codex, e desde então não gasta uma das três tentativas de uma
  sessão. O owner pode mudar cada um.
- `[OPEN]` (fase 02) Qual modelo pequeno o consolidador usa no Claude. Com o Haiku ele guardou 1
  de 3 fatos e depois 0 de 1 nas passadas com a conta real. As saídas são manter e medir na
  campanha 1, ou usar um modelo maior e mais caro. Enquanto a decisão não vem, segue o Haiku.
- `[EVIDENCED]` (fase 03) O índice de processos no caderno, sozinho, não fez um agente real abrir
  uma lembrança: 0 de 3 rodadas na primeira passada com as contas reais. Com o aviso que o Bastion
  põe antes da mensagem que pede de novo um trabalho, os dois provedores abriram a lembrança em 14
  de 14 rodadas do roteiro que a isola. O aviso não estava no brief, que dizia do índice "É esse
  índice que faz o agente procurar". `[OPEN]` Está ligado; confirmar ou trocar é do owner. Ele
  chega perto da alternativa descartada acima, "o Bastion escolher o que injetar a cada turno": o
  Bastion escolhe a linha que mostra, e o agente decide se abre a lembrança.
- `[ASSUMED]` (fase 03) Como o Bastion decide que uma mensagem pede de novo um trabalho: compara
  as palavras dela com o começo do pedido e com o rótulo de cada trabalho, no computador e sem
  modelo. Não contam palavras de cortesia, verbos de fazer, palavras de tempo e o nome do agente.
  Basta mais da metade das palavras que sobram, ou três. Só entram as 32 primeiras palavras
  diferentes da mensagem, em até 2 mil caracteres. As listas e os números são pontos de partida,
  para a campanha medir os avisos que faltam e os que sobram.
- `[ASSUMED]` (fase 03) Um trabalho é um pedido com dois ou mais usos de ferramenta. Entram na
  lembrança as seis primeiras mensagens da pessoa em até quatro dias depois dele. Um trabalho
  feito uma única vez já aparece na lista, embora o brief fale de "processos que se repetem". O
  nome do grupo na lista vem do modelo pequeno, sem citação da pessoa, e a lista diz isso; a regra 2
  pede citação para o que entra no caderno. O owner pode mudar cada um.
- `[DECIDED]` (fase 03, em 26/12/2026, pelo owner, depois da campanha 1) Uma lembrança abre com a
  última correção, o alcance dela e o motivo de uma recusa. O agente compara o pedido com a
  lembrança antes de agir. Num conflito, vale a restrição do pedido, e ele pergunta. Ele só diz que
  fez como antes quando fez.
- `[ASSUMED]` (fase 03) Como isso foi feito. A lembrança aberta começa com a correção mais nova e a
  recusa mais nova do grupo, nas palavras da pessoa e ditas como rotuladas por um modelo pequeno, e
  com até seis falas dela depois do trabalho, que o Bastion diz não saber se são sobre ele. As
  mensagens que só mandam seguir ficam de fora. O Bastion não julga até onde vale uma correção: diz
  ao agente como ler. A orientação, com a lembrança aberta: se o pedido proíbe algo que o trabalho
  usou e não diz o que usar no lugar, não fazer aquele passo e perguntar; se difere em outro ponto
  que muda como fazer ou o que pode ser mostrado, e não diz como, dizer o que difere e perguntar
  antes de começar; não perguntar o que o pedido ou a lembrança já dá. O aviso do trabalho já feito
  traz uma forma curta disso antes de a lembrança ser aberta. O owner pode reverter cada um.
- `[ASSUMED]` (fase 03) Uma leitura que saiu da validação independente: uma correção, ou o que uma
  recusa diz que estava errado, vale também para um pedido novo, a não ser que as palavras da pessoa
  a limitem àquela vez ou que o pedido novo diga outra coisa. O agente só pergunta quando as
  palavras podem ser lidas dos dois jeitos e a resposta muda o que ele faz. O owner pode reverter.
- `[OPEN]` (fase 03) Se os modelos seguem essa regra. Com a orientação anterior, nos 22 turnos
  relatados com conta real, 13 deles com a lembrança já aberta, os agentes fizeram uma versão sem os
  valores, sem perguntar; em 26/12/2026, no `gpt-6.3-astra`, o agente perguntou antes de adaptar em
  duas rodadas de duas. A nova medição vai contar as exceções perdidas e também as perguntas
  desnecessárias.
- `[OPEN]` (fase 03) Onde fica o aviso do trabalho já feito depois de uma sessão perdida ou de uma
  troca de provedor. Hoje fica antes da transcrição da conversa, longe do pedido. Com a sessão
  perdida, o Claude não abriu a lembrança em 3 de 3 rodadas e o Codex abriu em 3 de 3; a troca não
  foi rodada com conta real nesta fase. A causa não está provada. Mover o aviso mexe no que é lido
  de volta do histórico do provedor e pede uma fatia. Decisão do owner pendente.
- `[OPEN]` (fase 03) Se a comparação deve ler um trecho maior de uma mensagem longa. Um pedido que
  vem depois de algumas frases não ganha aviso; ler mais nomeia mais trabalhos por acaso. Decisão do
  owner, com os números da campanha.
- `[OPEN]` (fase 03) Se a frase "fiz como antes" basta. O agente deve dizê-la só quando fez, por
  decisão do owner de 26/12/2026, acima. Ela diz o que o agente quis fazer: antes disso, saiu em
  respostas cujo relatório não seguiu uma das correções. Nada confere o resultado contra cada
  correção. Também não se sabe se a troca da frase teve parte no erro de ordem do Codex, 3 de 3
  certas antes e 2 de 5 depois: são poucas rodadas.
- `[OPEN]` (fase 03) Um valor antigo pode voltar dentro de uma lembrança, com a data dela, e o
  caderno prevalece. A regra 4 diz que o que foi substituído é filtrado antes de chegar ao modelo.
  É a mesma regra do ponto do aviso de retomada, acima, mas o estado agora é outro: o aviso ganhou a
  marca, e a lembrança continua sem nenhuma. Decisão do owner pendente.
- `[OPEN]` (fase 03) Uma lembrança ou um rótulo errado não pode ser corrigido nem apagado até a
  fase 04. Um trabalho marcado "recusado" por engano deixa de ser oferecido para seguir. As saídas
  são esperar a tela da fase 04, ou permitir o conserto pela conversa antes dela.
- `[OPEN]` (fase 03) "Continue", depois de o agente anotar algo e esperar, pode pôr os passos num
  pedido mais antigo; "sim" e "pode" não. As saídas são aceitar e contar na campanha, ou fazer
  "continue" pertencer sempre ao último pedido.
- `[OPEN]` Quando a PR entra na `main`. O owner autorizou o ramo e a PR em rascunho, não o merge.

## Decisão do owner

`proceed`. Em 19/12/2026 o owner corrigiu o processo (o plano é feito e aprovado aqui, e o Codex
entra só depois da implementação, para executar o teste) e aprovou o plano escolhendo "Aprovar e
construir os passos 1 a 3". As fases 01, 02 e 03 foram construídas em sequência no mesmo ramo, com
um teste curto em cada uma. O Codex recebeu o pedido de teste em 26/12/2026, depois das três e dos
reparos. As fases 04 a 06 ficam planejadas, e o owner decide sobre elas com o relatório da
campanha 1.
