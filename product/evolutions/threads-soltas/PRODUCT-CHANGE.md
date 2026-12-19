---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "threads-soltas"
updated_at: "2026-12-19T12:00:00Z"
---

# Product Change — Threads soltas

> **Leitura atual:** Abaixo de **Agents**, a barra de ícones ganha **Threads**. Ali a pessoa abre
> uma conversa nova sem criar um agente, como num chat comum. A thread funciona igual à conversa de
> um agente: fila, anexos, navegador, compactação, troca de provedor e o painel da direita com
> **Subagents**, **Context** e **Routines**. Se quiser, a pessoa escolhe um agente para a thread.
> A thread passa a seguir o prompt, o contexto e as conexões daquele agente, com histórico próprio,
> e a conversa principal do agente não muda.
> Recomendação: começar pela fase 01, que já entrega a thread solta completa, sem agente.

Pedido do owner em 19/12/2026, numa thread do projeto Bastion: "uma aba abaixo dos agentes, de
threads, pra poder abrir threads soltas, podendo até escolher agentes nelas também (...) manter o
mesmo controle de subthreads do agente, tudo igual, mas podendo abrir threads soltas sem criar
agentes".

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion e a `main` de 19/12/2026
  (versão 0.4.0, commit `a0b1232`).
- `[EVIDENCED]` Hoje toda conversa pertence a um agente, e cada agente tem uma conversa só. O
  agente guarda nome, papel, prompt, avatar, modelo, workspace em `~/OpenBot/Bots/<id>` e uma
  sessão do provedor por provedor (`BotSummary` em `src/shared/ipc.ts`, `bot-store.ts`).
- `[EVIDENCED]` A barra de ícones à esquerda tem Agents, Workflows, Routines, Results,
  Connections, Providers e Email (`NavRail.tsx`, PR #64). **Agents** mostra e esconde a lista de
  agentes, com busca e o estado de cada um (pensando, respondeu, não lidas).
- `[EVIDENCED]` O painel da direita da conversa tem três abas: **Subagents** (sessões filhas de
  pesquisa delegada e sessões de etapas de workflow), **Context** (prompt e informações do agente)
  e **Routines** (rotinas do agente) (`AgentPanel.tsx`, `Conversation.tsx`).
- `[EVIDENCED]` A pesquisa delegada abre um auxiliar temporário ou usa um agente que aceita
  pesquisa de outros agentes ("Accepts research from other agents"). O resultado volta com fontes
  na conversa de origem.
- Agentes, a conversa de cada agente, workflows, rotinas de agentes, conexões MCP, provedores e
  e-mail continuam como estão. A memória da conversa continua sendo a do provedor, com a
  compactação automática que já existe. A memória própria do Bastion segue fora
  ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).

**Dependências:** nenhuma declarada. A evolução usa o que já está na `main`.

## Mandato da mudança

- `[DECIDED]` Existe uma área **Threads** logo abaixo de **Agents** na barra de ícones.
- `[DECIDED]` Nela a pessoa abre threads soltas, sem criar um agente.
- `[DECIDED]` A pessoa pode escolher um agente numa thread.
- `[DECIDED]` A thread tem o mesmo controle de subthreads do agente (o painel com Subagents e as
  outras abas) e o resto funciona igual à conversa de um agente.

## Tese e resultado pretendido

`[INFERRED]` Hoje, para fazer uma pergunta avulsa ou um trabalho pontual, a pessoa tem duas
saídas ruins: usar a conversa de um agente, misturando o assunto no histórico dele, ou criar um
agente que ela não quer manter. Uma thread solta dá o espaço descartável que todo app de chat tem,
sem perder o que o Bastion já faz numa conversa (pesquisa delegada, navegador, rotinas). Escolher
um agente na thread resolve o caso "quero o jeito da Lia, mas num assunto separado".

**Primeiro marco.** A pessoa abre uma thread, pede uma comparação de três fornecedores, vê a
pesquisa rodar em Subagents e recebe o resultado com fontes, sem que nenhum agente novo apareça
na lista de agentes.

## Experiência que muda

1. **Abrir.** Abaixo de **Agents** fica **Threads**. O ícone mostra e esconde a lista de threads,
   no mesmo lugar e com a mesma busca e os mesmos estados da lista de agentes. O **+** abre uma
   thread nova e vazia, com o modelo padrão dos provedores, que a pessoa pode trocar antes ou
   depois da primeira mensagem.
2. **Conversar.** A thread usa a mesma tela de conversa: fila com pausa e cancelamento, anexos,
   navegador embutido, compactação, troca de provedor com a conversa continuando e o mesmo
   tratamento de erros. Ela tem uma pasta de trabalho própria.
3. **Nomear.** O título nasce do primeiro pedido e a pessoa pode renomear. A lista mostra título,
   prévia da última resposta e horário, com as mais recentes em cima. A pessoa apaga uma thread
   com confirmação.
4. **Subthreads.** O painel da direita tem as mesmas abas. **Subagents** lista as pesquisas que a
   thread delegou, ao vivo, com cancelamento e resultado com fontes. Como hoje, cada subagente é um
   auxiliar temporário ou um agente específico da equipe que aceita pesquisa de outros agentes. A
   pessoa pode pedir na thread um agente pelo nome ("peça à Lia para pesquisar isso"), e várias
   subthreads com agentes diferentes podem rodar ao mesmo tempo. **Context** guarda um prompt e
   informações opcionais só desta thread. **Routines** cria rotinas que mandam o pedido para a
   thread.
5. **Escolher um agente.** Ao criar a thread, ou depois, a pessoa escolhe um agente num seletor no
   topo da conversa. A partir da próxima mensagem a thread segue o prompt, o contexto e as conexões
   desse agente, e uma nota marca a troca no histórico. O histórico é da thread: a conversa
   principal do agente não recebe nada e não muda. A aba Context mostra o contexto do agente e
   avisa que editar ali muda o agente. Tirar o agente volta a thread ao comportamento solto.
6. **Guardar.** Threads, títulos, abas e agente escolhido sobrevivem ao reinício do app. Uma
   thread que vale a pena manter vira agente com **Transformar em agente**, que leva o histórico.

## Escopo e limites

Dentro: a área Threads e sua lista, criar, renomear e apagar threads, a conversa completa, o
painel com Subagents, Context e Routines, escolher, trocar e tirar um agente, e transformar uma
thread em agente.

- `[EXCLUDED]` Vários agentes respondendo juntos na conversa principal da thread, como um chat em
  grupo, ou chamar um agente com `@` para responder ali. A conversa principal segue um agente por
  vez. Isso **não** limita os subagentes: a thread delega trabalho a agentes específicos pela aba
  Subagents, igual a um agente faz hoje. Ver [Evidência](#evidência-e-alternativas).
- `[EXCLUDED]` Uma thread como membro da equipe. Agentes não mandam mensagem para threads e uma
  thread não aparece para receber pesquisa delegada. Quem recebe trabalho é agente.
- `[EXCLUDED]` Thread como etapa de workflow. Etapas continuam escolhendo agentes.
- `[EXCLUDED]` Pastas, projetos ou tags de threads. A lista é uma só, com busca.
- `[EXCLUDED]` Arquivar e fixar. Podem vir depois se a lista crescer.

## Evidência e alternativas

- `[EVIDENCED]` O ChatGPT separa "chats" soltos de projetos: um projeto junta chats que dividem
  instruções, arquivos e pastas, e cada chat mantém o próprio histórico
  ([Projects and chats](https://learn.chatgpt.com/docs/projects.md)). É o mesmo desenho do item 5:
  o agente faz o papel do projeto e a thread tem histórico próprio.
- `[EVIDENCED]` O LibreChat deixa escolher um agente no seletor de modelo do chat ou com `@` ao
  começar ([Agents](https://www.librechat.ai/docs/features/agents.md)). O Open WebUI também trata
  modelos personalizados como opções do seletor. Por isso o agente aparece no seletor do topo.
- `[EVIDENCED]` No Claude, chats e tarefas ficam numa lista só, **Recents**, sem escolher persona
  por chat ([Claude Cowork and chat are one Claude](https://support.claude.com/en/articles/16761823)).
  Isso apoia uma lista única de threads, sem pastas.
- `[EVIDENCED]` Contraevidência: o ChatGPT lançou "GPT mentions" (chamar um GPT com `@` em
  qualquer chat), e o fórum da OpenAI tem relatos repetidos de que o recurso some ou para de
  funcionar ([exemplo](https://community.openai.com/t/why-does-the-custom-gpt-mention-feature-no-longer-work/1370980)).
  Vários agentes na mesma conversa é frágil, por isso fica fora.
- Alternativa descartada: **várias conversas dentro de cada agente** (o agente ganha uma lista de
  threads). Atende o caso "jeito da Lia em outro assunto", mas não abre conversa sem agente, que é
  o centro do pedido. O item 5 cobre o caso pela thread.
- Alternativa descartada: **criar um agente escondido por thread.** É o mais barato de construir,
  mas confunde: o agente apareceria em seletores e em pesquisa delegada. A direção técnica pode
  reaproveitar a mesma máquina, desde que a pessoa nunca veja a thread como agente.

## Capacidades e consequências

- A conversa, a fila, a compactação, a pesquisa delegada, o navegador e as rotinas hoje partem do
  agente. "Tudo igual" depende de reaproveitar essa mesma máquina para a thread, e não de copiá-la.
  Ver [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).
- Uma thread com agente usa a pasta de trabalho da própria thread. O agente continua dono da pasta
  dele. Os arquivos que a pessoa pôs no Context do agente ficam disponíveis para leitura.
- As invariantes do Product Prototype valem igual: dados locais, uma ação uma entrega, e a
  conversa não é reiniciada ao trocar de provedor ou de agente.

## Decisões, suposições e pontos abertos

- `[DECIDED]` Thread com agente tem histórico próprio e não escreve na conversa principal do
  agente. Decisão do owner em 19/12/2026, contra a alternativa de a thread virar uma conversa do
  agente.
- `[ASSUMED]` Trocar o agente no meio da thread vale da próxima mensagem em diante, com nota no
  histórico, como a troca de provedor de hoje.
- `[ASSUMED]` Editar o Context dentro de uma thread com agente edita o agente, com aviso. A
  alternativa seria um contexto extra só da thread somado ao do agente.
- `[ASSUMED]` A thread usa a pasta de trabalho dela, mesmo com agente escolhido.
- `[ASSUMED]` Thread sem uso não é apagada sozinha.
- `[OPEN]` Nome da área em português ou inglês. O app hoje está em inglês, então o padrão é
  **Threads**.

## Decisão do owner

`proceed`. O owner pediu a definição em 19/12/2026 e, no mesmo dia, decidiu que a thread com
agente tem histórico próprio, aprovou a definição e escolheu começar pela fase 01. Ele também
decidiu deixar o chat em grupo fora desta entrega, embora ache a ideia boa para depois.
