# Abrir uma thread solta

## Resultado

A pessoa abre uma conversa sem criar agente, num lugar próprio abaixo de Agents, e essa conversa
faz tudo o que a conversa de um agente faz, inclusive delegar pesquisa e mostrá-la em Subagents.

## Comportamentos incluídos

- A barra de ícones ganha **Threads** logo abaixo de **Agents**. O ícone mostra e esconde a lista
  de threads no mesmo lugar da lista de agentes, com busca e os mesmos estados (pensando,
  respondeu, não lidas).
- O **+** da lista abre uma thread vazia com o modelo padrão. A pessoa troca o modelo antes ou
  depois de escrever.
- A tela da thread é a mesma tela de conversa: fila com pausa, retomada e cancelamento, anexos,
  navegador embutido, compactação automática, troca de provedor com a conversa continuando e os
  mesmos avisos de erro.
- O título nasce do primeiro pedido. A pessoa renomeia e apaga a thread, com confirmação para
  apagar. A lista põe as mais recentes em cima, com prévia e horário.
- O painel da direita abre com **Subagents** e **Context**. Subagents mostra as pesquisas que a
  thread delegou, ao vivo, com cancelamento e resultado com fontes. Context guarda um prompt e
  informações opcionais só desta thread.
- A thread tem uma pasta de trabalho própria.
- Nenhuma thread aparece na lista de agentes, em seletor de agentes, como destino de mensagem
  entre agentes, para receber pesquisa delegada ou em etapa de workflow.
- Threads, títulos e o conteúdo do painel sobrevivem ao reinício.

## Como o owner exercita

Abre Threads, cria uma thread e pede "compare estes três fornecedores" com três links. Vê a
pesquisa em Subagents, recebe o resultado com fontes e confere que a lista de agentes não mudou.
Escreve um prompt no Context ("responda sempre em tópicos") e vê a próxima resposta seguir. Troca
de Claude para Codex no meio e a conversa continua. Reinicia o app e encontra a thread com o
título, o histórico e a pesquisa. Apaga a thread.

## Base acumulada

A `main` de 19/12/2026: conversa de agente, painel com Subagents, Context e Routines, pesquisa
delegada e barra de ícones.

## Fora desta fase

- Escolher um agente na thread (fase 02).
- Aba Routines e "Transformar em agente" (fase 03).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" itens 1 a 4 e "Escopo e
limites" · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Uma máquina de conversa, dois
donos" e "Instruções de uma thread".
