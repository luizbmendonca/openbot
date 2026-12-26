# Rotinas e transformar em agente

## Resultado

A thread fica completa como a conversa de um agente: tem rotinas próprias, e quando vale a pena
manter, vira um agente sem perder o histórico.

## Comportamentos incluídos

- O painel da thread ganha a aba **Routines**, igual à do agente. Uma rotina da thread entrega o
  pedido na thread, por agenda, à mão ou por webhook, e a resposta pode sair por e-mail como hoje.
- A página Routines mostra as rotinas de threads junto das de agentes, com o nome da thread.
- **Transformar em agente** pede nome e avatar e cria o agente com o histórico, a pasta, o Context
  e as rotinas da thread. A thread sai da lista de threads e o agente entra na de agentes.
- Uma thread com agente escolhido também pode virar agente próprio. O novo agente parte do prompt
  do agente escolhido, que a pessoa revisa antes de salvar.

## Como o owner exercita

Cria numa thread uma rotina diária "resuma as notícias de IA", dispara à mão e vê a resposta na
thread. Transforma a thread em agente, confere que o histórico e a rotina foram junto e que a
thread sumiu da lista.

## Base acumulada

As fases 01 e 02.

## Fora desta fase

- Arquivar e fixar threads.
- Thread em etapa de workflow.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" itens 4 e 6 ·
[TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Transformar em agente" e "Interação com a
base".
