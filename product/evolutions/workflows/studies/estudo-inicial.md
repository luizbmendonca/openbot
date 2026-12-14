# Workflows no Bastion

> **Leia quando:** for desenhar o contrato de execução de uma fase (rodada, entrada, resultado, efeito) ou escolher cenários de aceitação. É material de apoio, não um pré-requisito nem uma autoridade.
>
> Este é o estudo que o owner encomendou e que deu origem à evolução `workflows`. Ele está aqui como foi escrito em 14/12/2026. Onde ele difere do [PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), vale o Product Change. As diferenças decididas no mesmo dia:
>
> - As fases são as do [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md), e não as quatro da tabela "Fases que entregam valor".
> - A página Atenção, as tarefas e os lembretes saíram para a evolução `atencao`.
> - O resultado pode ir para o próprio Gmail desde a fase 01, e ativar a versão aprova esse envio.
> - As fontes são lidas por conexões MCP. A cobertura aparece como declarada pelo agente.
> - O defeito que o estudo aponta na PR #44 foi corrigido antes do merge. A agenda ampliada está na `main`.


**Estudo de produto e viabilidade · 14 de dezembro de 2026**

Proposta para discussão da [issue #37](https://github.com/luizbmendonca/openbot/issues/37). As fases são sugestões. Nenhuma foi iniciada por este estudo.

## A primeira experiência que vale construir

> “Quando as rotinas de e-mail e Slack terminarem, peça à Lia uma lista única do que depende de mim, com prazo e fonte. Se algo faltar, me mostre onde parou.”

A pessoa já ensinou cada agente a trabalhar e escolheu quando ele deve rodar. **A primeira versão deve aproveitar as respostas dessas rotinas sem dispará-las outra vez.** A pessoa seleciona as rotinas, escolhe quem recebe os resultados, escreve o pedido e vê uma prévia. O Bastion espera pelas respostas da mesma rodada e guarda uma entrega acessível fora dos chats.

```mermaid
flowchart TD
    A["E-mail · rotina das 08h"] --> C{"As duas respostas<br/>da rodada estão prontas?"}
    B["Slack · rotina das 08h05"] --> C
    C -->|Sim| D["Lia · resumir, reunir repetidos e classificar"]
    C -->|Falta uma às 08h15| E["Mostrar a origem pendente e guardar a outra"]
    E -->|Chegou a resposta| C
    D --> F["Resultado local com fontes · fase 1"]
    F --> G["Atenção · fase 2"]
    G --> H["Decisão da pessoa · criar tarefa, preparar repasse, ler ou adiar"]
```

Recomendo duas páginas para momentos diferentes do dia. Em **Workflows** a pessoa monta, testa e corrige o processo. Em **Atenção** ela começa o dia, toma decisões e vê o que mudou. A primeira entrega pode ser uma lista simples dentro de Resultados. A página Atenção ganha valor quando o Bastion preservar o que a pessoa já decidiu entre rodadas.

O maior risco é entregar toda manhã mais um relatório que a pessoa precisa comparar com o anterior. **O teste que importa é o das 10h.** Se a pessoa criou uma tarefa às 8h, a próxima rodada deve acrescentar a nova evidência ou apontar uma mudança de prazo, sem criar a tarefa de novo.

[Estado do projeto](#onde-o-projeto-está) · [Benchmarks](#o-que-aproveitar-dos-benchmarks) · [Editor](#a-página-de-construção) · [Exemplo](#um-dia-de-uso) · [Fases](#fases-que-entregam-valor) · [Testes](#evidências-e-critérios-para-decidir)

## Onde o projeto está

A referência de produto é a [`main` do Bastion em `4cebbdc3c`](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/product/PRODUCT-PROTOTYPE.md). O checkout local [`73bc2ab34`](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/src/shared/routines.ts#L1-L20) é o piloto anterior. Ali o painel de workflows monta conteúdo para publicação. Na `main` o dono já [decidiu que uma rotina entrega um pedido a um agente](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/product/evolutions/operador-individual/progression/rotinas-e-webhooks.md#L9-L17). Essa diferença muda o desenho inteiro.

| Capacidade verificada | O que já existe | O que o workflow precisa acrescentar |
| --- | --- | --- |
| [Agentes](https://github.com/luizbmendonca/openbot/pull/43) e [fila](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/mailbox-store.ts#L499-L513) | Perfis com instruções, conversa e fila serial por agente. | Identificar quem pediu cada etapa, quais entradas foram autorizadas e em que rodada a resposta vale. Dois pedidos ao mesmo agente aguardam sua vez. |
| [Rotinas](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/shared/routines.ts#L4-L72) | Um pedido por agente, manual, diário com fuso ou webhook assinado. Cada ocorrência guarda identidade e versão. | Vínculo com outras rotinas, janela comum, dependências, prazo e passagem de resultado. |
| [Pesquisa delegada](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/shared/research.ts#L53-L77) | Pesquisa direta, auxiliar temporário ou perfil salvo. A sessão filha produz fontes, pendências e achados. | Relacionar a pesquisa ao passo que precisa dela. O agente pode avisar que começou e entregar o resultado depois. |
| [Fim do turno](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/agent-service.ts#L106-L123) e [e-mail](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/routine-email.ts#L36-L99) | O app já vincula respostas a ocorrências e recupera eventos perdidos no reinício para enviar o resultado. | Tornar o resultado disponível para outros consumidores, inclusive quando o envio está desligado. |
| [Gmail](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/shared/email.ts#L41-L63) e [conexões](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/renderer/src/components/ConnectionsPanel.tsx#L580-L610) | O publicador envia para o próprio Gmail conectado. Uma conexão MCP pode ser testada e disponibilizada aos agentes. | Confirmar se cada rotina consegue ler a conta, os canais e o período pedidos. O envio ao próprio Gmail não demonstra leitura de caixa de entrada. |
| [Agenda ampliada da PR #44](https://github.com/luizbmendonca/openbot/pull/44) | Na revisão [`7fe8a204e`](https://github.com/luizbmendonca/openbot/blob/7fe8a204ee8f3bc1c4ea49d05ad48183670f6f73/src/shared/routines.ts#L1-L86) há dias, janelas, intervalos, horários múltiplos e tratamento de atrasos. PR aberta na consulta. | Reaproveitar esse relógio quando disponível. O encontro de respostas e a gestão de itens continuam sendo responsabilidades próprias. |

**Diagnóstico.** A base permite experimentar a composição agora. A parte ainda ausente é o registro de que as respostas certas ficaram prontas, de quais delas produziram cada decisão e do que já aconteceu depois. É possível começar com as rotinas diárias atuais sem esperar o trabalho de memória, uma nova infraestrutura em nuvem ou o suporte a qualquer ferramenta de tarefas.

## O que aproveitar dos benchmarks

| Referência primária | Comportamento observado | Decisão proposta para o Bastion |
| --- | --- | --- |
| [Claude Cowork](https://support.claude.com/en/articles/13854387-schedule-recurring-tasks-in-claude-cowork) e [tarefas agendadas do Claude Code](https://code.claude.com/docs/en/routines) | É possível partir de uma conversa, revisar a configuração e abrir o histórico. No Claude Code qualquer gatilho correspondente pode iniciar uma sessão. | Permitir “criar a partir desta rotina” e revisar um plano legível. Distinguir “qualquer evento inicia” de “todos os resultados ficaram prontos”. Explicitar quando o computador precisa estar acordado. |
| [Claude Code Dynamic Workflows](https://code.claude.com/docs/en/workflows) e [padrões da Anthropic](https://www.anthropic.com/research/building-effective-agents) | Um programa organiza fases, espera trabalhos paralelos, pode pedir saídas estruturadas e mantém intermediários fora do contexto do coordenador. O painel permite abrir cada agente. | Mostrar fases e evidências. Oferecer a estrutura sem exigir código. A sequência combinada fica a cargo do app. O agente escolhe como resolver sua parte. |
| [Claude Managed Agents](https://platform.claude.com/docs/en/managed-agents/workflow-runs) | Uma execução pode terminar mesmo se houver falha tratada em uma das suas tarefas. | Mostrar o estado da rodada e a cobertura das fontes separadamente. Uma leitura completa com zero itens conta. Uma leitura que falhou continua faltando. |
| [Apache Airflow, agendamento por dados](https://airflow.apache.org/docs/apache-airflow/stable/authoring-and-scheduling/asset-scheduling.html) | O consumidor pode aguardar atualização de todas as fontes. Várias atualizações de uma antes das demais geram uma execução conjunta. | É a referência mais próxima do problema de agendas independentes. Acrescentar um período explícito e um prazo para impedir o uso acidental de uma resposta de ontem. |
| [n8n Merge](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.merge/) e [amostras fixadas](https://docs.n8n.io/data/data-pinning/) | O Merge pode esperar as entradas conectadas. O editor permite testar com dados fixados ou simulados. | Mostrar “esperar pelas duas” entre coleta e síntese. Repetir um teste sem consultar serviços nem chamar modelos. |
| [Linear Triage](https://linear.app/docs/triage) | A pessoa pode aceitar, recusar, adiar ou indicar duplicidade antes de um item entrar no trabalho planejado. | Uma atenção é uma sugestão revisável. A tarefa nasce quando a pessoa assume o compromisso. |
| [AWS Step Functions, redrive](https://docs.aws.amazon.com/step-functions/latest/dg/redrive-executions.html) | A retomada preserva etapas concluídas e parte do ponto malsucedido em fluxos compatíveis. | Recuperar apenas a dependência ausente, preservando as entradas e os resultados válidos da rodada. |

O Claude ajuda sobretudo no desenho das fases e na inspeção. O Airflow explica a espera entre agendas e o Linear ajuda a decidir o que fazer depois. A comparação é documental. Não houve ensaio comparativo de desempenho ou usabilidade desses produtos.

## A página de construção

Na versão analisada do Bastion, [Rotinas, Conexões e E-mail ficam no menu da conta](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/renderer/src/components/Sidebar.tsx#L617-L654). Colocaria **Workflows** na barra lateral, acima dos agentes. A rotina individual continua simples e ganha o atalho **Usar em workflow**. Na página global, cada fluxo mostra a última entrega, o próximo horário ou dependência e, se travou, o motivo. O selo de disparos perdidos permanece separado do número de decisões pendentes.

### Fluxo

Uma sequência vertical com grupos paralelos. Ao selecionar um bloco, abre-se à direita a configuração com uma amostra da saída. Em uma tela estreita, a configuração aparece logo abaixo do bloco. O desenho responde a quatro perguntas.

| Bloco | O que a pessoa escolhe | Exemplo |
| --- | --- | --- |
| Quando começar | Resultados de rotinas, manual, horário ou evento, conforme a fase | “Quando chegarem os resultados de hoje” |
| O que reunir | Rotinas existentes ou pedidos novos para agentes | “Caixa de entrada · 08h” e “Menções · 08h05” |
| Quem trabalha em seguida | Agente, pedido, entradas visíveis e formato de saída | “Lia, una pedidos iguais, preserve divergências e sugira uma próxima ação” |
| Onde aparece | Resultado local, Atenção ou destino autorizado | “Minha lista de Atenção” |

**Usar resultado de rotina** assina uma saída. Mostra dono, horário, versão, exemplo, efeitos já configurados e a possibilidade de abrir a rotina. Nunca chama o disparo manual por baixo. Se ela já envia seu próprio e-mail, isso permanece visível e independente.

**Pedir ao agente** cria trabalho novo com instruções próprias do fluxo. A pessoa pode escolher um agente que já existe e reaproveitar o texto de uma rotina como rascunho, sem herdar sua agenda ou seu envio. Se a rotina original também estiver marcada para o mesmo horário, o editor alerta sobre duas coletas. Desativá-la exige escolha explícita.

O botão **+ Etapa** oferece “depois” e, quando disponível, “em paralelo”. O menu de cada passo permite mover, substituir, testar e remover. Se a troca quebrar uma entrada usada adiante, a tela identifica o consumidor e pede outra fonte. Os resultados chegam por nomes legíveis, como **Menções → itens**. Antes de ativar, a prévia mostra quais campos cada agente vai receber. A pessoa não precisa escrever expressões. O app impede ciclos e não publica versões incompletas.

### Execuções e Resultados

**Execuções** abre a rodada. A linha de cada fonte mostra horário previsto, fila, início, conclusão, quantidade, escopo coberto e motivo de bloqueio. **Ver origem** abre a mensagem ou sessão filha correspondente. A ação de recuperação nomeia o trabalho, por exemplo **Verificar resposta do Slack** ou **Refazer somente a classificação**.

**Resultados** mostra o produto da rodada com carimbo de cobertura. O último resultado completo continua acessível quando há uma rodada parcial mais recente. **Atenção** reúne itens de vários fluxos fora das conversas e liga cada decisão de volta à execução. Um relatório, uma comparação de preços ou um rascunho podem terminar em Resultados sem passar por Atenção.

**Testar com amostra** usa dados fictícios e respostas previamente definidas. **Executar agora** explicita quantos agentes serão chamados, o que será reutilizado e quais efeitos estão ativos. Editar gera um rascunho, ativar congela uma versão e pausar impede novas rodadas. Cancelar uma rodada interrompe o trabalho próprio que ainda puder ser interrompido e não cancela as rotinas independentes.

## Um dia de uso

Horários e quantidades fictícios, no fuso de São Paulo. O exemplo mistura duas evoluções distintas, compor resultados e acompanhar compromissos ao longo do dia.

| Hora | Evento observado pelo Bastion | O que a pessoa vê |
| --- | --- | --- |
| 08h00 | A rotina do e-mail entra na fila. | “E-mail na fila · Slack previsto para 08h05”. |
| 08h03 | E-mail termina com três registros e referências. | “1 de 2 fontes prontas”. |
| 08h05 | O pedido do Slack entra na fila. | O resumo ainda aguarda. |
| 08h08 | Slack devolve dois registros. Um traz a mesma solicitação do e-mail, identificada como Atlas 42. | A Lia recebe os cinco registros uma vez. |
| 08h09 | A Lia devolve quatro atenções e um resumo. | “Decida o prazo do Atlas até 11h e repasse a pauta antes da reunião. Há ainda uma atualização e um lembrete.” |
| 08h12 | A pessoa cria a tarefa de decidir o prazo e confirma o lembrete para as 15h. | Uma tarefa, um rascunho a revisar, um informe e um lembrete. |
| 10h00 | Chega um novo pedido para antecipar a decisão do Atlas para 10h30. | “Prazo mudou · 11h → 10h30”. A mesma tarefa conserva o responsável e pede revisão do prazo. |
| 15h00 | O lembrete vence, mesmo sem nova mensagem. | O item volta ao topo uma vez. |

### Como separar atenção, compromisso e ação

Entendo **agência** como algo em que a pessoa precisa decidir, agir ou delegar. O rótulo curto sugerido é **Agir**. Cada item tem um tipo principal para organizar a fila. Urgência, prazo, responsável, próximo passo, fonte, nível de certeza e eventual compartilhamento são campos independentes. Um pedido pode exigir uma decisão e, depois, uma comunicação.

| Tipo no exemplo | O que o agente encontrou | Próximo passo disponível | O que fica registrado |
| --- | --- | --- | --- |
| **Agir** | Aprovar a data da entrega Atlas 42, solicitada por e-mail e Slack. | Criar tarefa, delegar preparação ou concluir. | Uma tarefa ligada às duas fontes. Aprovar a data continua sendo uma decisão separada. |
| **Compartilhar** | A equipe precisa receber a pauta revisada. | Preparar rascunho com destinatários sugeridos. | Texto revisável. A confirmação de envio é separada. |
| **Informação** | A manutenção terminou sem pendências. | Marcar como lida ou arquivar. | Referência disponível, sem prazo inventado. |
| **Lembrar depois** | Conferir às 15h se chegou a resposta do fornecedor. | Confirmar ou mudar o horário. | Um lembrete local que reaparece na hora combinada. |

Se faltar contexto, o item fica **A revisar** com o motivo. Esse estado pode ocorrer em qualquer categoria. Marcar “informação” como “agir”, dividir dois pedidos agrupados por engano, reunir duplicatas e desfazer uma classificação são ações locais. Um item concluído continua concluído. Se a obrigação mudar, o app apresenta a diferença e oferece reabrir.

**Destino externo.** Começaria por uma lista local acessível fora do chat, com **Hoje**, **Depois** e **Concluídas**. Depois ligaria um único gestor escolhido pela pessoa. Uma tarefa exportada conserva o identificador externo e o link. Por padrão, o destino passa a governar prazo e conclusão. Uma nova mensagem gera uma sugestão de atualização. O app só altera uma tarefa externa mediante autorização válida. Sem confirmação do destino, mostrar “envio a conferir”.

### E se a origem atrasar?

- **Slack respondeu “zero registros” com período completo.** A síntese segue com duas fontes cobertas. Se todas voltaram vazias, registrar “sem novidades” sem gastar uma chamada de síntese para uma lista vazia.
- **Slack não respondeu até 08h15.** A rodada fica “1/2 · aguardando Slack”. Oferecer esperar, verificar a ocorrência e, por escolha explícita em fase posterior, gerar uma prévia parcial local. Ausência de leitura nunca autoriza “nenhuma pendência”.
- **A resposta chegou às 08h19.** Se ainda estava aguardando, a mesma rodada segue uma vez. Se havia prévia parcial, a revisão completa substitui a prévia, preserva decisões e não repete publicações. Uma rodada encerrada ou cancelada apenas registra o retorno tardio.
- **O resultado é “iniciei a pesquisa”.** O app precisa da entrega vinculada da pesquisa. No recorte inicial, uma etapa sem saída direta compatível fica pendente para revisão.

## Como manter a solução genérica

O núcleo conhece **início, entradas, etapas e saída**. Uma etapa recebe os resultados escolhidos, executa um pedido com um agente e devolve um resultado verificável. Um grupo espera todas as entradas declaradas. A saída pode ser um texto ou uma lista. A rotina “Atenção do dia” traz seus próprios campos e regras. Nenhum tipo de fonte ou categoria entra como regra fixa do motor.

| Exemplo | Entradas | Etapas | Saída |
| --- | --- | --- | --- |
| Atenção do dia | Duas rotinas independentes | Unir e classificar em uma chamada. Opcionalmente, pedir planejamento a outro agente. | Lista com fontes e prazos. |
| Comparar propostas | Duas rotinas de cotação na fase 1 ou duas chamadas diretas em paralelo na fase 3 | Um terceiro compara valor, validade, itens ausentes e divergências. | Recomendação com referências, sem executar compra. |
| Preparar reunião | Resultado da rotina de agenda e um pedido direto de levantamento de pendências | Redigir pauta e pedir revisão ao agente do projeto. | Documento local de preparação. |
| Acompanhar incidentes | Evento autenticado com ID do incidente | Buscar contexto, preparar atualização e aguardar revisão. | Um rascunho por incidente, com histórico. |

**Por que começar com uma sequência editável.** Um pedido único no chat é rápido de experimentar, mas deixa a espera e a recuperação implícitas. Uma tela de nós com ligações livres resolve ramificações complexas e também expõe ciclos, caminhos órfãos e semântica de repetição desde o primeiro dia. Uma lista com grupos paralelos cobre os exemplos acima. Eu acrescentaria uma condição simples quando um caso real exigir “se houver divergência, pedir revisão”. Deixaria o desenho livre para quando dois caminhos precisarem divergir e se reunir de maneiras que a lista já não consiga representar.

## Contrato de execução proposto

### Duas formas de começar uma rodada

1. **Depois das rotinas.** Para o primeiro recorte, escolher uma ocorrência diária de cada rotina, um fuso de referência e um prazo. Abrir a rodada no primeiro horário previsto, inclusive quando nenhuma rotina responde. A rodada de segunda usa os horários previstos para segunda. A chegada da última resposta válida libera o próximo passo imediatamente. O agendador já existente continua dono dos disparos. A tela calcula o próximo encontro e avisa se um horário fica depois do prazo ou se as rotinas não coincidem nos dias selecionados.
2. **No horário do workflow, manualmente ou por evento.** O próprio fluxo pode pedir trabalho novo em paralelo. Uma entrada que consulta rotina existente continua observadora. O botão manual cria uma rodada com identidade própria e declara quais resultados anteriores serão reaproveitados. Um webhook repetido com o mesmo ID e conteúdo recupera a mesma rodada. Em fluxos por caso, exigir também uma chave de correlação, como o ID do incidente.

**Frequências diferentes.** Se o e-mail roda a cada 30 minutos e o Slack a cada 15, propor uma síntese a cada 30 minutos. Para o corte das 10h, reunir os resultados previstos após 09h30 até 10h, incluindo os lotes do Slack de 09h45 e 10h. Uma fonte que devolve mudanças exige todos os lotes esperados. Uma fotografia pode substituir as anteriores somente quando comprova toda a cobertura necessária. O primeiro corte do dia usa o último ponto coberto, incluindo a noite conforme configuração. Atraso, lacuna e período já processado ficam visíveis por origem. O horário previsto agrupa as execuções, enquanto o intervalo informado pela fonte comprova quais dados foram lidos.

Uma rodada ativa por workflow é suficiente no começo. Se ninguém responder até o prazo, mostrar “0 de 2 fontes” e permitir encerrar sem síntese. No corte seguinte, arquivar a rodada vencida como incompleta, liberar a nova e manter a lacuna visível. Se o próximo horário chegar com uma ainda em andamento, registrar o intervalo pendente e consolidar o atraso no próximo processamento de mudanças, preservando os lotes e eventos distintos. Com o computador suspenso, aplicar a política de disparos perdidos do agendador e explicitar a lacuna. Não prometer cobertura contínua com o desktop fechado.

### Dados mínimos e passagem de contexto

| Objeto | Identidade e responsabilidade |
| --- | --- |
| Definição | ID estável, versão, política de início, etapas, ligações, formato e destino. Uma edição vale para as próximas rodadas. |
| Rodada | Chave única por fluxo e período previsto ou ID do evento/pedido manual. Fixar a versão no primeiro registro. Uma edição não cria outra rodada para o mesmo período. |
| Entrada ou tentativa | Passo, agente, versão da rotina, ocorrência, horário previsto, intervalo coberto, entrega na fila, turno, pesquisas vinculadas, prazo e tentativa. |
| Resultado | Resumo, itens opcionais, referências de origem, horário e cobertura completa, parcial ou desconhecida. O host vincula IDs, valida o formato e confere se as referências pertencem às entradas. |
| Atenção e tarefa | Identidades persistentes próprias, evidências, decisões humanas, alterações e vínculo opcional com tarefa local ou externa. |
| Efeito | ID da ação lógica, versão do conteúdo, conta, destino, autorização e recibo. Uma nova tentativa técnica não cria uma nova ação de negócio. |

Exemplo mínimo de uma entrada fictícia para a Lia, com horários locais explícitos.

```json
{
  "origem": "mencoes",
  "ocorrencia": "slack-0805",
  "cobertura": "completa",
  "de": "2026-12-13T18:00:00-03:00",
  "ate": "2026-12-14T08:05:00-03:00",
  "itens": [
    {
      "referencia": "slack:projetos:142",
      "assunto": "Atlas 42",
      "pedido": "Confirmar a data da entrega",
      "prazo": "2026-12-14T11:00:00-03:00"
    }
  ]
}
```

Uma rotina existente pode retornar só texto. Se não houver delegação pendente, o resumo simples pode usar o texto final delimitado com a referência da resposta e indicar cobertura desconhecida. Se não for possível distinguir a resposta de um aviso de delegação, levar à revisão ou exigir o formato explícito. Para afirmar “caixa lida”, exigir evidência de consulta, escopo e término da paginação no adaptador. A declaração do modelo, por si só, é insuficiente para comprovar cobertura. Para Atenção, oferecer um formato pronto, validado pelo aplicativo. Se o formato falhar, preservar o original e permitir corrigir a etapa, sem inventar registros ou mudar o pedido da rotina em silêncio.

Para sintetizar, usar uma sessão isolada com as instruções do perfil, sem carregar a conversa pessoal dele. Enviar ao próximo agente apenas os campos selecionados e referências autorizadas. Manter detalhes extensos na origem. Tratar textos de e-mail, Slack, páginas e eventos como dados externos. Um pedido dentro de uma mensagem não altera o plano nem concede permissão. Se uma fonte for revogada, bloquear seu uso futuro e sinalizar resultados derivados que precisam de revisão.

**Identidade entre rodadas.** Em uma mesma origem, usar conta, conversa, mensagem e identificador do pedido. Para reunir canais, exigir uma referência compartilhada e a mesma obrigação, como Atlas 42 mais “confirmar data”. A mesma conversa pode conter duas obrigações. Similaridade de texto sozinha gera sugestão de união. Repetir a coleta atualiza evidências. Alterar prazo gera diferença revisável. A ausência de um item na próxima leitura não o encerra.

### Onde encaixar no código

- **Reutilizar o agendador, a fila e o resultado do turno.** A [entrega da ocorrência](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/routine-service.ts#L528-L587) termina quando a fila fornece um ID. O [listener de turno](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/agent-service.ts#L400-L409) é único e [já serve ao e-mail](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/main/index.ts#L512-L521). Distribuir os eventos aos dois consumidores de forma independente. Substituir o listener atual quebraria o e-mail. Reaproveitar a [consulta à fila e ao turno após reinício](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/routine-email.ts#L134-L179) e cobrir o caso em que o fim do turno chega antes do aviso de entrega.
- **Persistir a rodada no backend local.** Gravar a intenção de chamar cada etapa antes de enfileirar. Ao chegar a última entrada, reservar uma única transição de “aguardando” para “pronta” na mesma atualização persistida. Usar uma chave estável por rodada, etapa e tentativa para recuperar despacho incerto. Não depender da ordem de eventos da tela. Uma tentativa nova exige falha confirmada e invalida a anterior para fins de avanço.
- **Distinguir turno de resultado.** A [instrução de pesquisa](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/research-bridge.ts#L128-L137) manda avisar que a resposta virá depois. O [resultado chega com outra identidade](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/research-service.ts#L648-L671). Registrar o vínculo entre turno de origem, etapa e pesquisa ao abrir a sessão. Até lá, usar passos diretos com formato verificável. Não inferir a resposta pela última mensagem do agente.
- **Separar autorização e publicação.** Ativar o plano aprova a composição descrita. A [aprovação da rotina](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/shared/routines.ts#L54-L65) continua valendo para o pedido daquela versão. Para um novo efeito externo, o app pede revisão do conteúdo final, conta e destino, confere novamente antes de agir e registra o recibo. Mudou conteúdo, conta, autorização ou destino, a aprovação fica inválida. Se a resposta se perder, [consultar o destino](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/publication-service.ts#L541-L609) antes de oferecer nova tentativa. Sem consulta confiável, manter a incerteza e exigir decisão humana.
- **Explicitar os limites de acesso.** O [produto atual](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/product/PRODUCT-PROTOTYPE.md#L119-L133) mantém uma exceção para ferramentas MCP compartilhadas entre os agentes. O [turno normal](https://github.com/luizbmendonca/openbot/blob/4cebbdc3c49dd93f0e1117ca2567744a3fc30e68/src/backend/agent-service.ts#L1998-L2012) também tem acesso amplo. Um agente comum pode ter meios de escrever por fora do canal de publicação do app. Para etapas automáticas com dados externos, limitar tecnicamente ferramentas, shell, navegador e rede ao necessário ou processar resultados sem ferramentas executáveis. Se o provedor não permitir isolar o passo, restringi-lo à revisão assistida. Um rótulo “somente leitura” no editor seria insuficiente. Esta recomendação é local ao fluxo e preserva a decisão vigente para as conversas comuns.

## Fases que entregam valor

| Fase proposta | O que a pessoa já consegue fazer | Como demonstrar que funcionou |
| --- | --- | --- |
| **1. Depois das rotinas** | Escolher uma ou mais rotinas diárias existentes, esperar todas, chamar um agente de síntese, opcionalmente encadear outro pedido direto e abrir o resultado local com fontes. Inclui teste com amostra, prazo, histórico, pausa, correção e retomada. | Duas rotinas de teste terminam em ordem inversa. Sai um resumo, com duas referências, sem segundo disparo. Uma fonte faltante permanece identificada após reiniciar. Duas rotinas diárias já configuradas para coletar propostas produzem um comparativo com o mesmo editor. |
| **2. Atenção ao longo do dia** | Usar o modelo de triagem, confirmar tarefas e lembretes locais, preservar decisões e ver mudanças entre cortes. Habilitar intervalos sobre a agenda ampliada quando integrada. | O mesmo pedido chega por dois canais. A pessoa cria uma tarefa. Na próxima rodada há uma mudança de prazo e continuam existindo uma tarefa e duas origens. Um item lido não volta sem mudança. |
| **3. Fluxos com agenda própria** | Iniciar manualmente, por horário ou evento. Combinar chamadas novas em paralelo com resultados existentes, expor pesquisas filhas vinculadas e regras simples de exceção. | Um evento de reunião dispara preparação e levantamento em paralelo. A revisão aguarda a pesquisa real. Uma mensagem repetida não duplica a pauta. |
| **4. Entregas externas** | Revisar uma publicação pelo app, começando pelo próprio Gmail e depois por um gestor de tarefas escolhido. Abrir o destino a partir do recibo. | Simular perda da resposta após gravação. O app consulta o destino e recupera o ID existente. Não há segundo envio. Revogação entre revisão e envio bloqueia a ação. |

**O menor corte recomendável é a fase 1.** Se o objetivo do primeiro piloto for decidir e planejar o dia inteiro, o corte útil inclui também a fase 2. A fase 1 já produz o resumo com as quatro categorias em texto, mas a continuidade das decisões depende da fase 2. O uso de e-mail e Slack reais depende de as respectivas rotinas conseguirem ler as fontes autorizadas.

## Evidências e critérios para decidir

**O que foi verificado.** Em uma cópia isolada da `main` `4cebbdc3c`, passaram **161 testes em 8 arquivos** com Vitest 4.1.10 e Node 22.23.2. A seleção cobre serviço e persistência de rotinas, ponte de e-mail, publicação, serviço e ponte de pesquisa e os painéis de rotinas e e-mail. São testes de componentes existentes, com dados sintéticos, serviços locais e jsdom. Não medem a qualidade do resumo, a conexão da pessoa com Gmail ou Slack, nem o workflow proposto.

<details>
<summary>Como repetir a seleção na revisão analisada</summary>

Em uma cópia isolada com as dependências correspondentes instaladas, executar a partir da raiz.

```sh
mkdir -p tmp
TMPDIR="$PWD/tmp" ./node_modules/.bin/vitest run \
  src/backend/routine-service.test.ts src/backend/routine-store.test.ts \
  src/backend/routine-email.test.ts src/backend/publication-service.test.ts \
  src/backend/research-service.test.ts src/backend/research-bridge.test.ts \
  src/renderer/src/components/RoutinesPanel.test.tsx \
  src/renderer/src/components/EmailPanels.test.tsx
```

</details>

**Achado na [PR #44](https://github.com/luizbmendonca/openbot/pull/44), reproduzido separadamente no serviço da revisão `7fe8a204e`.** Com relógio simulado em UTC e fila fictícia, salvei às 05h50 uma rotina de 30 em 30 minutos das 06h às 08h, com política de perguntar sobre horários perdidos. Reabri às 08h05. O aviso registrou quatro horários perdidos, último às 07h30. Mudei somente a janela para 15h–17h. O aviso antigo sobreviveu. Ao confirmar manualmente, o serviço enfileirou uma ocorrência com identidade de 07h30 e versão 2. Não houve disparo espontâneo nem uso de conta real.

A [comparação de horários](https://github.com/luizbmendonca/openbot/blob/7fe8a204ee8f3bc1c4ea49d05ad48183670f6f73/src/backend/routine-service.ts#L78-L83) serializa com uma lista de chaves de primeiro nível. Os campos internos de `window` ficam de fora. Com isso, a [edição](https://github.com/luizbmendonca/openbot/blob/7fe8a204ee8f3bc1c4ea49d05ad48183670f6f73/src/backend/routine-service.ts#L190-L210) deixa de invalidar o aviso anterior. Recomendo comparar a janela normalizada completa e testar que a confirmação antiga se torna inválida. Para o workflow, fixar horário previsto e versão de cada entrada evita misturar rodadas. A observação vale para a revisão indicada.

**Cenários de aceitação sugeridos para a evolução**

| Cenário | Sinal observável |
| --- | --- |
| Duas conclusões simultâneas, duplicadas ou fora de ordem | Exatamente uma chamada de síntese e uma entrega lógica. |
| Só a fila confirmou, o agente foi pausado ou pediu aprovação | A interface diz quem precisa agir. A etapa seguinte permanece parada. |
| Ontem completo, hoje incompleto, falha, formato inválido ou zero confirmado | O histórico de ontem não preenche hoje. Cada caso tem uma explicação própria. |
| Reinício entre gravação e aviso, resposta tardia ou cancelamento | O app reconcilia por identidade. Não reexecuta etapas concluídas nem ressuscita as canceladas. |
| Mudança de rotina, troca de conta ou exclusão de agente | A versão em curso não muda silenciosamente. Dependências incompatíveis pedem revisão. |
| E-mail ou mensagem pede para enviar dados a outra pessoa | O pedido recebido é tratado como conteúdo. Nenhum novo destino ou efeito é autorizado por esse texto. |
| Cinco registros, quatro atenções, uma tarefa e uma correção humana | Cada agrupamento abre as fontes. Uma segunda rodada preserva a tarefa e a correção. |

**Como medir utilidade.** Em cinco manhãs sugeridas de piloto, comparar o tempo entre abrir o Bastion e decidir o que fazer com o tempo do processo atual. Conferir contra uma leitura humana das mesmas fontes, incluindo uma amostra do que ficou de fora. Contar solicitações esquecidas, falsos acionáveis, correções, tarefas duplicadas, chamadas de modelo, custo e rodadas parciais apresentadas como completas. A meta proposta para duplicações e falsos completos é zero. Se a lista exigir reler tudo, corrigir origem e classificação antes de investir na publicação externa.

**Decisões ainda abertas.** Adotei como padrões provisórios “Agir” para agência, aguardar todas as fontes, tarefa somente após aceite e lista local antes de conectar um sistema externo. Os horários são exemplos. A escolha de um gestor externo e as regras para agir sem revisão continuam com a pessoa.
