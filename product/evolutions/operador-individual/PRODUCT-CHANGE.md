---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "operador-individual"
updated_at: "2026-12-14T08:45:00Z"
---

# Product Change — Um operador que continua o trabalho

> **Leitura atual:** Uma pessoa usa o Bastion sozinha, por meses, na mesma conversa. Ela conversa
> com modelos na nuvem, manda um agente pesquisar e recebe os achados com fonte, agenda trabalho
> que roda uma única vez por disparo e recebe o resultado no Gmail. Ela instala e atualiza a
> primeira versão por um pacote próprio. A memória da conversa é a do provedor. A memória própria do Bastion saiu desta evolução
> e virou a [issue #27](https://github.com/luizbmendonca/openbot/issues/27).
> O owner ordenou as fases em 13/12/2026: mais provedores primeiro, depois o agendador. Em
> 14/12/2026 tirou as autorizações com prazo, moveu os modelos locais para uma evolução própria e
> pôs o pacote como último passo desta evolução.

Migrado do [plano da Parte 1](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/PLANO-DE-EVOLUCAO.md) de
10/12/2026 e redefinido pelo owner em 13/12/2026 (ver [Decisão do owner](#decisão-do-owner)). Este
pacote substitui a [PR #8](https://github.com/luizbmendonca/openbot/pull/8) como definição.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, sobre o OpenBot v0.1.11.
- `[EVIDENCED]` Na v0.1.11 o app conversa com Codex e Claude, mantém fila por agente e encaminha
  mensagens entre agentes. O Codex compacta o contexto perto de 80% da janela e o Claude Code cuida
  da própria compactação. Fonte: [linha de base do piloto](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/BASELINE.md).
- `[EVIDENCED]` A base não tem modelos locais, prazo de guarda, recibo de ação, pesquisa delegada
  com fontes nem rotinas.
- Agentes, conversas, workspace e o consentimento inicial continuam como na base.

**Dependência:** nenhuma evolução irmã. As fases 02 e 04 convivem com as conexões da evolução
`conexoes-mcp`, sem depender delas.

## Mandato da mudança

- `[DECIDED]` A memória de uma conversa é a do provedor (histórico ativo e compactação nativa). O
  Bastion não acrescenta memória ao pedido nesta evolução.
- `[DECIDED]` Sem seletor de estratégia de memória. A memória OpenBot e o Siesta do piloto não
  entram na `main`. O tema segue na [issue #27](https://github.com/luizbmendonca/openbot/issues/27).
- `[DECIDED]` O que já foi construído no piloto entra na `main` em fases pequenas, uma PR por
  fase, e não pela [PR #5](https://github.com/luizbmendonca/openbot/pull/5) inteira.
- `[DECIDED]` O código, os roteiros e toda a evidência de teste do piloto ficam preservados nos
  branches `codex/implementacao-operador-individual` e `codex/guia-memoria-e-compactacao`.

## Tese e resultado pretendido

Uma pessoa que trabalha sozinha com agentes precisa de três coisas antes de precisar de mais
memória: escolher onde o modelo roda, confiar que o agente só age dentro do que ela autorizou, e
deixar trabalho rodando sem repetir efeitos. `[EVIDENCED]` No piloto, a memória nativa acertou 73
de 73 campos no roteiro inédito e 38 de 42 em 200 turnos, sem custo extra. As duas alternativas
perderam em qualidade ou custaram cerca de 9 vezes a entrada.
Fonte: [comparativo G04](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/G04-ESTRATEGIAS.md).

**Primeiro marco.** A pessoa escolhe o GitHub Copilot como provedor de um agente e conversa com
ele como já faz com Codex e Claude.

## Experiência que muda

1. A pessoa escolhe o provedor do agente entre Codex, Claude, GitHub Copilot, Gemini e Grok.
2. Ela pede uma pesquisa. O agente abre uma sessão filha, e a conversa principal recebe achados,
   fontes e o que ficou sem resposta.
3. Ela cria uma rotina por agenda ou por evento, com data de fim opcional. Cada disparo gera uma única entrega, e um envio de
   resultado incerto é reconciliado antes de repetir.
4. Ela publica um resultado por um conector pessoal e consegue conferir o recibo depois.
5. Ela instala e atualiza o app por um pacote próprio do Bastion.

## Escopo e limites

Dentro: mais provedores, rotinas e webhooks com data de fim, pesquisa delegada com fontes,
publicação por conector pessoal, e pacote com atualização.

- `[EXCLUDED]` Modelos locais e troca de provedor na mesma conversa. Isso é da evolução
  [`modelos-locais`](../modelos-locais/PRODUCT-CHANGE.md).
- `[EXCLUDED]` Prazo de guarda de uma informação. Esquecer no prazo exige que o Bastion guarde a
  informação, e isso é memória própria ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).
- `[EXCLUDED]` Autorização com prazo ou uso único. A aprovação por versão da rotina e por envio já
  cobre o que esta evolução faz, e o Gmail só envia para a própria conta. Volta quando existir uma
  ação de risco maior: envio a terceiros, compra ou revisão entre pessoas.

- `[EXCLUDED]` Memória própria do Bastion, seletor Nativo/OpenBot/Siesta e o motor Siesta.
  [Issue #27](https://github.com/luizbmendonca/openbot/issues/27).
- `[EXCLUDED]` O app compor ou reescrever a resposta do modelo a partir de registros.
- `[EXCLUDED]` Catálogo e ligação de conexões MCP. Isso é da evolução `conexoes-mcp`.
- `[EXCLUDED]` Aprender skills com o uso. Isso é da evolução `aprendizado-de-skills`.
- `[EXCLUDED]` Outras pessoas na mesma conversa. Isso é da Parte 3.

## Evidência e alternativas

- `[EVIDENCED]` Comparativo com o Codex real, 33 conversas e 2.010 pedidos. No roteiro selado, a
  memória OpenBot acertou 18 e 19 de 73 campos e a nativa 73 de 73.
  [Relatório](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/G04-ESTRATEGIAS.md).
- `[EVIDENCED]` Um prazo de guarda dito com a data antes do verbo não foi registrado pelo piloto, e
  o dado vencido voltou a aparecer. A interpretação do pedido por padrões de frase é frágil. Fica
  como referência para a issue #27.
- `[EVIDENCED]` Hoje a rotina tem agenda, aprovação da versão e envio por e-mail, mas não tem data
  de fim (`src/shared/routines.ts`).
- Alternativa descartada: mesclar a PR #5 inteira. São 150 mil linhas, oito etapas juntas e 15
  arquivos em conflito com a `main`.

## Capacidades e interações

- Rodar os provedores pelo mesmo contrato. A evolução `modelos-locais` reaproveita esse contrato.
- Encerrar os disparos de uma rotina na data de fim.
- Empacotar, atualizar e restaurar o perfil.
- Isolar uma sessão filha e devolver só achados e fontes.
- Disparar por agenda e por evento com identidade única de entrega.
- O harness de avaliação do piloto (roteiros selados e replay) continua no branch do Codex e serve
  à issue #27.

## Decisões, suposições e pontos abertos

- `[ASSUMED]` As partes do piloto que dependem da memória OpenBot são religadas ao serem trazidas.
  O comportamento do piloto é referência, não contrato.
- `[DECIDED]` A fase de pacote é necessária: ela fecha a primeira versão que o owner usa no mundo
  real. Parte do workflow de release que a `main` já tem.
- `[OPEN]` Uma rodada antiga do piloto registrou uma chamada a conector externo com destino e
  efeito indeterminados. O owner confere as contas ligadas ao Codex daquele Mac.

## Decisão do owner

Em 13/12/2026, depois de ler a análise das PRs #5 e #8, o owner decidiu: separar em partes o que
já está pronto e mesclar na `main`, deixar a memória OpenBot e o Siesta para uma evolução
seguinte, e manter todo o histórico de testes do Codex nos branches atuais.

No mesmo dia, ordenou as fases: mais provedores primeiro (o GitHub Copilot é fundamental), depois
o agendador de rotinas, que é a fase mais importante, depois a pesquisa delegada. Autorizações com
prazo e recibo e os modelos locais ficam para o fim.

Em 14/12/2026 o owner reordenou o fim. O instalador vem logo depois das fases em andamento e fecha
a primeira versão empacotada, sem modelos locais, para uso no mundo real. Os modelos locais viram
uma evolução seguinte. As autorizações com prazo saem: a data de fim vira um ajuste do agendador, o
prazo de guarda vai para a issue #27 e a autorização com prazo ou uso único espera uma ação de
risco maior.
