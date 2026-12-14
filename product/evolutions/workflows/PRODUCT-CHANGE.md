---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "workflows"
updated_at: "2026-12-14T23:00:00Z"
---

# Product Change — Workflows

> **Leitura atual:** A pessoa monta um workflow: uma sequência de pedidos a agentes que o Bastion
> executa por ela. O workflow começa quando rotinas que já existem respondem, ou no horário dele, à
> mão ou por um evento. Cada etapa recebe os resultados das anteriores, roda numa sessão própria do
> agente e devolve um resultado. O app guarda a sequência, espera o que precisa esperar e mostra
> onde parou. O resultado final fica numa página fora dos chats e, se a pessoa quiser, chega no
> Gmail dela. Uma escrita em sistema externo passa pelo app, com aprovação, recibo e sem duplicar.
> Recomendação: começar pela fase 01, em que um agente continua o trabalho depois de uma rotina.

Pedido do owner na [issue #37](https://github.com/luizbmendonca/openbot/issues/37) e num estudo que
ele encomendou em 14/12/2026 ([studies/estudo-inicial.md](studies/estudo-inicial.md)). As decisões
abaixo saíram da discussão desse estudo com o owner, no mesmo dia, numa thread do projeto Bastion.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, com o que está na `main` em
  14/12/2026 (versão 0.3.0, commit `7b7509a`).
- `[EVIDENCED]` **Rotinas.** Uma rotina é um pedido fixo a um agente. Ela dispara à mão, por agenda
  (horários do dia, intervalo ou sorteio dentro de uma janela, com fuso e dias da semana) ou por
  evento assinado. Cada disparo é uma ocorrência com identidade e versão, entregue uma única vez na
  conversa do agente, e a resposta fica nessa conversa. Fase 02 da evolução `operador-individual`
  ([rotinas-e-webhooks.md](../operador-individual/progression/rotinas-e-webhooks.md)).
- `[EVIDENCED]` **E-mail com recibo.** O app envia a resposta de uma rotina ou de uma conversa para
  o próprio Gmail da pessoa. A credencial fica com o app, cada envio tem um recibo, e um envio
  incerto é conferido no Gmail antes de qualquer nova tentativa. Fase 04 da mesma evolução
  ([publicacao-por-conector-pessoal.md](../operador-individual/progression/publicacao-por-conector-pessoal.md)).
- `[EVIDENCED]` **Sessão filha.** Na pesquisa delegada, o agente abre uma sessão separada da
  conversa principal, com as ferramentas e conexões dele. A sessão aparece numa barra lateral junto
  do agente e pode ser aberta ao vivo. O resultado da pesquisa chega depois, como outra mensagem,
  e o turno que a pediu termina antes com o aviso de que ela começou. Fase 03 da mesma evolução
  ([pesquisa-delegada-com-fontes.md](../operador-individual/progression/pesquisa-delegada-com-fontes.md)).
- `[EVIDENCED]` **Conexões MCP.** A pessoa liga ao Bastion conexões MCP, que ficam disponíveis para
  todos os agentes e para as sessões filhas. O app faz um teste de leitura antes de marcar uma
  conexão como disponível. Fases 01 e 02A da evolução `conexoes-mcp`.
- `[EVIDENCED]` **Fim de turno.** O app sabe quando uma entrega a um agente terminou, como terminou
  e qual foi a resposta final. Hoje só o envio por e-mail consome esse aviso
  (`setTurnResultListener` em `src/backend/agent-service.ts`).
- `[EVIDENCED]` Um turno de agente roda com acesso amplo e sem confirmação por ação. Uma ferramenta
  MCP de escrita fica na mão do agente, sem confirmação nem recibo. É a exceção registrada no
  Product Prototype e o assunto da [issue #23](https://github.com/luizbmendonca/openbot/issues/23).
- **Não muda:** rotinas, agentes, conversas, provedores, conexões, pesquisa delegada e envio por
  e-mail continuam como estão. Uma rotina que um workflow observa segue com a conversa, a agenda e
  o e-mail dela.

**Interações declaradas.** Nenhuma bloqueia esta evolução.

- `operador-individual`, fases 02, 03 e 04, já entregues: o workflow reutiliza rotinas, sessões
  filhas e o envio por e-mail.
- `conexoes-mcp`, fase 03 ("Conexões que se mantêm"), ainda planejada: sem ela, um login vencido na
  origem derruba uma rotina que roda sem ninguém olhando. Isso afeta o uso diário com fontes
  externas, e não a construção das fases.
- [Issue #23](https://github.com/luizbmendonca/openbot/issues/23): a fase 07 constrói, só para
  workflows, a escrita confirmada com recibo que a issue pede para todas as conversas.
- Evolução `atencao`, ainda não definida: ver [Escopo e limites](#escopo-e-limites).

## Mandato da mudança

- `[DECIDED]` Um workflow é um trabalho de vários passos que roda por agenda ou por evento, por
  exemplo: um agente pesquisa, outro resume e o resultado sai por e-mail. Issue #37.
- `[DECIDED]` Os efeitos externos de um workflow (e-mail e, depois, outros conectores) passam pelo
  app, com aprovação, recibo e sem duplicar. Eles não vão por uma ferramenta solta na mão do
  agente. Issue #37.
- `[DECIDED]` Um workflow é um objeto próprio, com etapas, uma versão que a pessoa ativa e rodadas.
  O owner escolheu assim em 14/12/2026, contra a alternativa de tratar o workflow como rotinas
  ligadas entre si. Ver [Evidência e alternativas](#evidência-e-alternativas).
- `[DECIDED]` Rotina e etapa de workflow são dois fluxos distintos. A rotina entrega o pedido na
  conversa do agente, e o trabalho e a resposta ficam ali. A etapa de workflow roda numa sessão
  própria, visível junto do agente, e o resultado vai para a página de resultados. Decisão do owner
  em 14/12/2026.
- `[DECIDED]` Fontes externas são lidas pelas conexões MCP. E-mail e Slack são exemplos, e o
  workflow não tem regra fixa para nenhum tipo de fonte. Decisão do owner em 14/12/2026.
- `[DECIDED]` A página Atenção (triagem, tarefas e lembretes) é uma evolução separada, com valor
  próprio. Decisão do owner em 14/12/2026.
- `[DECIDED]` O desenho parte do estudo e dos benchmarks que ele compara. Onde o estudo e este
  documento diferem, vale este documento.

## Tese e resultado pretendido

`[INFERRED]` A pessoa já ensinou cada agente a trabalhar e escolheu quando ele roda. O que falta é
juntar esses trabalhos. Hoje ela lê a resposta de cada rotina numa conversa diferente e copia o que
importa de um agente para o outro. Um workflow faz essa passagem por ela, sem repetir a coleta, e
diz com clareza quando uma parte não chegou.

**Primeiro marco.** "Quando as rotinas de e-mail e Slack terminarem, peça à Lia uma lista única do
que depende de mim, com prazo e fonte. Se algo faltar, me mostre onde parou." A pessoa monta isso
uma vez, e toda manhã abre um resultado só, com a origem de cada item a um clique.

## Experiência que muda

1. **Montar.** A página **Workflows** fica na barra lateral. Um workflow é uma lista vertical que
   responde a quatro perguntas: quando começa, o que reúne, quem trabalha em seguida e onde o
   resultado aparece. A pessoa pode partir de uma rotina, pelo atalho **Usar em workflow**.
2. **Reunir.** Uma entrada **Usar resultado de rotina** observa uma rotina que já existe. O
   workflow nunca dispara essa rotina. Com várias entradas, ele espera todas as respostas da mesma
   rodada, até um prazo.
3. **Pedir.** Uma etapa **Pedir ao agente** tem um agente e um pedido próprios do workflow. Ela
   recebe os resultados escolhidos por nomes legíveis e roda numa sessão própria do agente. Etapas
   podem vir uma depois da outra ou em paralelo.
4. **Ativar.** Antes de ativar, a pessoa vê uma prévia do plano em linguagem comum. Ativar congela
   uma versão. Editar cria um rascunho, e uma rodada em curso termina na versão em que começou.
   Pausar impede novas rodadas.
5. **Acompanhar.** Cada rodada mostra uma linha por entrada e por etapa: horário previsto, fila,
   início, fim e, se parou, o motivo e quem precisa agir. De cada linha a pessoa abre a resposta de
   origem ou a sessão da etapa.
6. **Receber.** O resultado da rodada fica na página **Resultados**, com as fontes, fora dos chats.
   O último resultado completo continua acessível quando existe uma rodada parcial mais recente. A
   pessoa pode pedir que o resultado também chegue no Gmail dela, com recibo.
7. **Recuperar.** Uma fonte que não respondeu continua faltando: a resposta de ontem não preenche
   hoje, e ausência de leitura nunca vira "nenhuma pendência". A pessoa roda de novo só o que
   falhou, e o que já terminou não é refeito.
8. **Escrever fora.** Quando o workflow termina numa escrita em outro sistema, a etapa propõe o
   conteúdo e o destino. A pessoa revê, e é o app que executa e guarda o recibo.

O Bastion roda só com o app aberto, e a tela diz isso. Uma rodada perdida com o computador fechado
aparece como lacuna.

### Rotina e workflow

| | Rotina | Workflow |
| --- | --- | --- |
| O que é | Um pedido fixo a um agente. | Vários pedidos ligados, com resultados que passam de um para o outro. |
| Onde o trabalho acontece | Na conversa do agente. | Em sessões próprias, visíveis junto de cada agente. |
| Onde a resposta fica | Na conversa do agente. | Na página Resultados. |
| Quem dispara | A agenda, a pessoa ou um evento. | As respostas das rotinas observadas ou, a partir da fase 04, a agenda, a pessoa ou um evento. |
| Envio por e-mail | A resposta do disparo. | O resultado da rodada. |

## Escopo e limites

Dentro: a página Workflows, o workflow com versão e rodadas, entradas que observam rotinas, etapas
com pedido próprio em sequência e em paralelo, espera de várias fontes com prazo, espera pela
pesquisa delegada, a tela de rodadas, a página Resultados, o envio do resultado ao próprio Gmail,
saída em formato validado, teste com amostra, condição simples, disparo próprio por agenda, à mão
e por evento, e escrita em sistema externo executada pelo app.

- `[EXCLUDED]` A página Atenção: triagem em tipos de item, tarefas, lembretes e memória do que a
  pessoa já decidiu entre rodadas. É a evolução `atencao`, a definir. As duas se encontram no
  formato de saída da fase 05: Atenção passa a ser um destino possível do resultado.
- `[EXCLUDED]` Tela de nós com ligações livres e repetições. A lista com grupos paralelos cobre os
  casos conhecidos, e uma tela livre traz ciclos e caminhos órfãos desde o primeiro dia.
- `[EXCLUDED]` Pausa no meio da rodada para esperar uma decisão da pessoa. A rodada termina num
  resultado, e a decisão da pessoa pode iniciar outro workflow.
- `[EXCLUDED]` Rodar com o computador fechado ou em nuvem. O Product Prototype exclui hospedagem
  de dados de trabalho.
- `[EXCLUDED]` Controle por agente e por tarefa das ferramentas MCP nas conversas comuns. É a
  [issue #23](https://github.com/luizbmendonca/openbot/issues/23).
- `[EXCLUDED]` Prova, pelo app, de que uma fonte foi lida por inteiro. Quem lê é o agente, pela
  conexão. O app comprova que a fonte respondeu e mostra a cobertura como declarada pelo agente.
- `[EXCLUDED]` Workflows compartilhados entre pessoas e modelos prontos para baixar.

## Evidência e alternativas

`[EVIDENCED]` As páginas abaixo foram lidas em 14/12/2026, salvo as três últimas, que seguem como o
estudo as descreve. É comparação documental. Não houve ensaio de uso desses produtos.

| Referência | Comportamento | O que esta evolução aproveita |
| --- | --- | --- |
| [Claude Code Dynamic Workflows](https://code.claude.com/docs/en/workflows) | O plano fica num programa, e não no agente. Trabalhos paralelos são esperados juntos. Os resultados intermediários ficam fora do contexto do coordenador. A tela mostra fases, e cada agente abre com o pedido, as chamadas e o resultado. Antes de rodar, a pessoa aprova o plano. Ao retomar, o que terminou devolve o resultado salvo. A saída pode seguir um esquema validado. Não há entrada da pessoa no meio da execução. | O app guarda a sequência. A etapa roda em sessão própria. A rodada abre cada parte. Prévia e ativação. Retomada a partir do que falhou. Formato validado. Sem pausa no meio. |
| [Claude Managed Agents, workflow runs](https://platform.claude.com/docs/en/managed-agents/workflow-runs) | Uma execução concluída não diz se o trabalho deu certo. O mesmo trabalho pode rodar duas vezes, e as ferramentas precisam ser seguras para isso. | Estado da rodada separado da situação de cada fonte. Escrita externa pelo app. |
| [Apache Airflow, agendamento por dados](https://airflow.apache.org/docs/apache-airflow/stable/authoring-and-scheduling/asset-scheduling.html) | Um trabalho roda quando todas as fontes foram atualizadas desde a última execução. Várias atualizações de uma fonte geram uma execução só. | A regra de espera entre rotinas independentes. O prazo e o "ontem não preenche hoje" são acréscimos do estudo. |
| [Padrões da Anthropic para agentes](https://www.anthropic.com/research/building-effective-agents) | Num workflow o caminho é definido em código, e num agente o modelo decide o próprio processo. O conselho é começar pela solução mais simples. | O app guarda o caminho e o agente resolve a parte dele. Lista antes de tela livre. |
| [Tarefas recorrentes do Claude Cowork](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork) e [tarefas agendadas do Claude Code](https://code.claude.com/docs/en/routines) | A tarefa nasce de uma conversa, com revisão antes de salvar e histórico de execuções. Conectores fazem parte da tarefa. Qualquer gatilho inicia uma execução. | Criar a partir de uma rotina. Prévia legível. Conexões declaradas na etapa. "Todas as respostas chegaram" como regra diferente de "qualquer gatilho inicia". |
| [n8n, Merge](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.merge/) e [dados fixados](https://docs.n8n.io/data/data-pinning/) | Um nó visível espera as entradas. O teste roda com dados fixados. | "Esperar por todas" visível na lista. Testar com amostra. |
| [AWS Step Functions, redrive](https://docs.aws.amazon.com/step-functions/latest/dg/redrive-executions.html) | A retomada parte do ponto que falhou. | Refazer só o que faltou. |
| [Linear Triage](https://linear.app/docs/triage) | Aceitar, recusar, adiar ou marcar duplicado antes de virar trabalho. | Fica com a evolução `atencao`. |

`[OPEN]` Não há evidência de uso além do owner, e nenhuma fase mede se o resumo produzido é bom. O
estudo sugere um piloto de cinco manhãs: comparar o tempo até decidir o que fazer com o processo
atual, e contar pedidos esquecidos, falsos acionáveis e rodadas parciais mostradas como completas.
O piloto cabe depois da fase 02 e não é pré-requisito de nenhuma fase.

**Alternativa descartada: rotinas ligadas.** A rotina ganharia o gatilho "depois de outras
rotinas", e um workflow seria um conjunto de rotinas ligadas. A primeira fase seria menor, e
aprovação, histórico e e-mail viriam prontos. Em troca, o workflow não teria versão nem pausa
próprias, cada etapa cairia na conversa principal do agente com o conteúdo das fontes, e a lista de
rotinas se encheria de rotinas que só existem como etapa. O owner escolheu o objeto próprio em
14/12/2026.

**Alternativa descartada: um pedido único no chat.** É rápido de experimentar, mas deixa a espera
e a recuperação implícitas.

## Capacidades e interações

- Guardar no computador da pessoa a definição, as versões, as rodadas e os resultados, e retomar
  uma rodada depois de reiniciar o app sem repetir o que terminou.
- Saber quando a resposta de uma rotina ou de uma etapa está pronta, inclusive quando o agente
  delegou uma pesquisa e o resultado chega depois.
- Rodar uma etapa numa sessão própria do agente, com as instruções e as conexões dele, sem carregar
  a conversa pessoal.
- Entregar à etapa seguinte só os resultados escolhidos, marcados como dado. Um pedido dentro de
  um e-mail ou de uma mensagem não muda o plano nem concede permissão.
- Entregar o resultado pelo envio de e-mail que o app já tem.
- Executar, pelo app, uma ferramenta de escrita de uma conexão MCP, com aprovação e recibo.
- Funcionar com todos os provedores de agente do Bastion.
- Invariantes do Product Prototype que valem aqui: **A pessoa decide**, **Uma ação, uma entrega** e
  **Dados locais**.

A direção técnica desta mudança está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md). É uma
recomendação e não bloqueia nenhuma fase.

## Decisões, suposições e pontos abertos

- `[ASSUMED]` O workflow é uma lista vertical com grupos paralelos, como o estudo recomenda. Uma
  condição simples entra quando um caso real pedir (fase 06).
- `[ASSUMED]` O resultado pode ir para o próprio Gmail desde a fase 01, pelo envio que já existe.
  O estudo deixava isso para a última fase. Assim o exemplo da issue #37 fecha na primeira entrega.
- `[ASSUMED]` Ativar a versão do workflow aprova o envio do resultado ao próprio Gmail, como
  aprovar uma rotina aprova o envio dela. Revisão a cada envio vale para destinos de terceiros
  (fase 07). O estudo pedia revisão do conteúdo a cada efeito externo.
- `[ASSUMED]` Para um destino de terceiros, mudar conteúdo, conta ou destino depois da revisão
  invalida a aprovação. Sem consulta confiável ao destino, um envio incerto fica "a conferir" e a
  decisão é da pessoa.
- `[ASSUMED]` A sessão de uma etapa aparece junto do agente, como as sessões filhas da pesquisa
  delegada. Uma sessão de etapa não abre outra etapa nem outro workflow.
- `[ASSUMED]` A pessoa pode rodar de novo uma rotina observada que falhou, e esse disparo conta
  para a rodada do dia. Sem isso, uma rotina que falha de manhã deixa a rodada parada até o dia
  seguinte.
- `[ASSUMED]` Um workflow tem uma rodada ativa por vez no começo. Se ninguém responde até o prazo,
  a rodada mostra "0 de N" e pode ser encerrada sem síntese.
- `[ASSUMED]` Excluir ou trocar o agente ou a rotina que um workflow usa não muda em silêncio a
  rodada em curso. O workflow para e pede revisão.
- `[OPEN]` Uma etapa que só sintetiza pode rodar sem ferramentas de escrita? Depende do que cada
  provedor permite restringir. Enquanto não puder, um agente ainda consegue escrever por uma
  conexão MCP no meio de uma etapa, e o conteúdo lido de fontes externas entra numa sessão com
  acesso amplo. O menor passo para reduzir é conferir, na fase 05, o que cada provedor aceita.
- `[OPEN]` Qual é o primeiro destino externo da fase 07: e-mail para outra pessoa ou uma conexão
  MCP de escrita escolhida pelo owner. Pode ser decidido quando a fase 06 terminar.
- `[OPEN]` Quando a fase 01 entra em desenvolvimento. É decisão do owner.

## Decisão do owner

Em 14/12/2026 o owner pediu um plano para ter workflows no Bastion, a partir do estudo e dos
benchmarks dele. No mesmo dia decidiu que o workflow é um objeto próprio, que rotina e etapa de
workflow são dois fluxos distintos, que as fontes são lidas por conexões MCP e que Atenção evolui
separada. Depois autorizou escrever esta definição e a progressão. Nenhuma fase foi escolhida como
alvo ainda, e nada aqui afirma que algo foi implementado.
