# Um ano ao custo de uma semana

## Resultado

Um agente com um ano de histórico responde no mesmo tempo e com o mesmo custo por turno que um
agente de uma semana, e a pessoa pergunta por um período ("o que fizemos em março?") e recebe a
resposta.

## Comportamentos incluídos

- O custo por turno e o tempo de resposta não crescem com o tamanho do histórico.
- Em trabalhos longos, o Bastion troca de sessão de forma planejada quando isso sai mais barato que
  deixar o contexto crescer e compactar. O agente segue com o caderno e o aviso de retomada, e a
  conversa da pessoa não muda.
- O caderno tem teto. Quando enche, as notas menos usadas saem das instruções e continuam
  alcançáveis pela busca.
- Em horário ocioso, o Bastion organiza o histórico em episódios: trechos de trabalho com título,
  período e palavras-chave. A linha do tempo passa a mostrar episódios.
- Perguntas sobre um período ou sobre a ordem das coisas são respondidas a partir dos episódios e
  do registro, com a fonte.
- `[OPEN]` Um investigador auxiliar que só lê o registro e devolve a resposta com as fontes, para
  perguntas históricas difíceis. Só entra se o teste mostrar que a busca direta não basta.

## Como o owner exercita

Usa um agente com meses de conversa, ou com um histórico longo carregado para o teste. Compara o
tempo e o consumo de um pedido simples com os de um agente novo. Pergunta "o que fizemos em
março?" e "o que veio antes, a troca de fornecedor ou a revisão do orçamento?", e recebe as
respostas com as fontes.

## Base acumulada

As fases 01 a 04: registro, busca, retomada, caderno, lembranças e a seção de memória.

## Fora desta fase

- Notas que valem para todos os agentes (fase 06).
- Embeddings e modelo local embutido, a não ser que a busca de texto falhe em paráfrase no teste.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" item 7 ·
[TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Custo plano e escopo pessoal".

Esta fase é revisável. A campanha 1 mostra quanto custo a compactação do provedor já resolve
sozinha, e isso define o tamanho desta fase.
