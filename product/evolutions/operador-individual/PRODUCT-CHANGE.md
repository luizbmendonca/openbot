---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "operador-individual"
updated_at: "2026-12-14T01:20:00Z"
---

# Product Change — Um operador que continua o trabalho

> **Leitura atual:** Uma pessoa usa o Bastion sozinha, por meses, na mesma conversa. Ela conversa
> com modelos na nuvem ou no próprio computador, autoriza ações com prazo e confere o recibo, manda
> um agente pesquisar e recebe os achados com fonte, e agenda trabalho que roda uma única vez por
> disparo. A memória da conversa é a do provedor. A memória própria do Bastion saiu desta evolução
> e virou a [issue #27](https://github.com/luizbmendonca/openbot/issues/27).
> O owner ordenou as fases em 13/12/2026: mais provedores primeiro, depois o agendador.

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

1. A pessoa escolhe o provedor do agente, inclusive Ollama ou LM Studio, e troca no meio da
   conversa. Quando o novo modelo não recebeu uma decisão antiga, o agente diz que falta a fonte e
   a pessoa aponta a mensagem.
2. Ela autoriza uma ação com prazo ou uso único e define até quando uma informação pode ser
   guardada. O app mostra um recibo com a fonte e o vencimento, e confere tudo de novo na hora da
   ação.
3. Ela pede uma pesquisa. O agente abre uma sessão filha, e a conversa principal recebe achados,
   fontes e o que ficou sem resposta.
4. Ela cria uma rotina por agenda ou por evento. Cada disparo gera uma única entrega, e um envio de
   resultado incerto é reconciliado antes de repetir.
5. Ela publica um resultado por um conector pessoal e consegue conferir o recibo depois.
6. Ela instala e atualiza o app por um pacote próprio do Bastion.

## Escopo e limites

Dentro: modelos locais e troca de provedor, autorizações com prazo e recibo, prazo de guarda por
fonte, pesquisa delegada com fontes, rotinas e webhooks, publicação por conector pessoal, mais
provedores, e pacote com atualização.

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
- `[EVIDENCED]` Na troca Ollama → LM Studio → Ollama, a memória nativa pediu a fonte de novo.
  [Trocas entre modelos reais](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/P01-ESTRATEGIAS-LOCAIS.json).
- `[EVIDENCED]` Um prazo de guarda dito com a data antes do verbo não foi registrado pelo piloto, e
  o dado vencido voltou a aparecer. A interpretação do pedido por padrões de frase é frágil.
- `[INFERRED]` Recibo visível e conferência na hora da ação valem mais para a confiança do operador
  do que lembrar mais fatos.
- Alternativa descartada: mesclar a PR #5 inteira. São 150 mil linhas, oito etapas juntas e 15
  arquivos em conflito com a `main`.

## Capacidades e interações

- Rodar provedores locais e remotos pelo mesmo contrato, com a conversa preservada na troca.
- Registrar autorização, prazo e recibo com a mensagem de origem, e conferir no momento do efeito.
- Isolar uma sessão filha e devolver só achados e fontes.
- Disparar por agenda e por evento com identidade única de entrega.
- O harness de avaliação do piloto (roteiros selados e replay) continua no branch do Codex e serve
  à issue #27.

## Decisões, suposições e pontos abertos

- `[ASSUMED]` O pedido de prazo ou de autorização é interpretado pelo modelo e proposto ao app como
  uma operação estruturada, que o app valida e mostra em recibo. Se o Development achar caminho
  melhor, a exigência de produto é só o recibo correto para frases em qualquer ordem.
- `[ASSUMED]` As partes do piloto que dependem da memória OpenBot são religadas ao serem trazidas.
  O comportamento do piloto é referência, não contrato.
- `[OPEN]` Se a fase de pacote e atualização ainda é necessária depois do trabalho de release já
  feito na `main`. Reavaliar ao chegar nela.
- `[OPEN]` Uma rodada antiga do piloto registrou uma chamada a conector externo com destino e
  efeito indeterminados. O owner confere as contas ligadas ao Codex daquele Mac.

## Decisão do owner

Em 13/12/2026, depois de ler a análise das PRs #5 e #8, o owner decidiu: separar em partes o que
já está pronto e mesclar na `main`, deixar a memória OpenBot e o Siesta para uma evolução
seguinte, e manter todo o histórico de testes do Codex nos branches atuais.

No mesmo dia, ordenou as fases: mais provedores primeiro (o GitHub Copilot é fundamental), depois
o agendador de rotinas, que é a fase mais importante, depois a pesquisa delegada. Autorizações com
prazo e recibo e os modelos locais ficam para o fim.
