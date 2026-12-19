---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-19T12:30:00Z"
---

# Technical Direction — Threads soltas

Recomendação, não decisão. O desenvolvimento pode escolher outro caminho se o código mostrar um
melhor, desde que o resultado de produto do [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) se mantenha.

## Leitura e autoridade

Vale o Product Prototype, depois o Product Change desta evolução, depois este documento. Ele não
escolhe stack nem cria etapa obrigatória. Nada aqui bloqueia uma fase.

## Uma máquina de conversa, dois donos

- `[EVIDENCED]` Quase tudo o que faz a conversa funcionar é indexado pelo id do agente: o serviço
  de agentes (`agent-service.ts`, mais de 200 usos de `botId`), a sessão por provedor
  (`threadId`, `providerThreads`), a compactação, a fila, o log da conversa, a pesquisa delegada,
  as rotinas e o navegador.
- Recomendação: a thread é um novo **dono de conversa** tratado pela mesma máquina, e não um
  serviço paralelo. Um caminho simples é guardar a thread no mesmo armazenamento dos agentes com
  um tipo (`agent` ou `thread`) e filtrar por tipo em toda superfície onde a pessoa escolhe ou vê
  agentes (lista de agentes, seletores de pesquisa delegada, destinatários de mensagens entre
  agentes, etapas de workflow). Outro caminho é extrair uma noção de "conversa" de que o agente e
  a thread são donos. A escolha fica com o desenvolvimento.
- Invariante: a pessoa nunca vê uma thread na lista de agentes nem num seletor de agentes. O teste
  da fase 01 deve cobrir cada uma dessas superfícies.
- A pasta de trabalho da thread fica em `~/OpenBot/Threads/<id>`, ao lado de `Bots`, para que
  backup, restauração e diagnóstico a incluam sem regra nova.

## Instruções de uma thread

- Sem agente: instruções base do Bastion, sem nome nem papel, mais o prompt opcional do Context da
  thread.
- Com agente: as instruções do agente (nome, papel, prompt e contexto) são montadas a partir do
  agente escolhido a cada turno, como hoje. Trocar de agente é uma mudança de instruções, e não de
  sessão do provedor: a sessão da thread continua, e a nota no histórico reaproveita o mecanismo
  de "Instructions updated" ou de troca de provedor.
- O agente escolhido é uma referência. Apagar o agente deixa a thread solta, com nota, e não apaga
  a thread.

## Transformar em agente

Como a thread já usa a mesma máquina, transformar é mudar o tipo, pedir nome e avatar e mover a
pasta para `Bots`. A sessão do provedor e o histórico continuam.

## Interação com a base

- A pesquisa delegada de uma thread usa o mesmo serviço. A sessão filha aparece em Subagents da
  thread, e o resultado volta para a thread.
- Uma rotina de thread entrega o pedido na thread, como a rotina de agente entrega na conversa do
  agente. O e-mail da resposta da rotina funciona igual.
- O estado de leitura, as notificações e os indicadores da lista seguem o mesmo cálculo da lista de
  agentes.

## Implicações para a progressão

A fase 01 carrega quase todo o risco técnico, porque é nela que a máquina passa a ter dois donos.
As fases 02 e 03 reaproveitam o que a fase 01 cria.
