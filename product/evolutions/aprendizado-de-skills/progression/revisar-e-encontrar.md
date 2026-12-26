# Revisar e encontrar

## Resultado

A pessoa revisa um rascunho, rejeita ou aprova uma versão identificável, e o agente encontra e lê só a skill aprovada que serve ao pedido.

## Comportamentos incluídos

- O rascunho mostra origem, escopo, condição de uso, passos, saída e um exemplo em que seria inadequado.
- Editar, rejeitar ou aprovar uma versão. Corrigir um passo de uma skill ativa gera proposta de nova versão.
- Rascunhos e rejeitadas ficam fora da seleção.
- O agente recebe um índice curto e lê o corpo só da versão escolhida. Num pedido alheio, nenhuma skill é lida.

## Como o owner exercita

Gera um rascunho, inicia uma compra antes de decidir e confere que ele não é usado. Aprova uma versão, faz um pedido compatível e um alheio, e confere qual skill foi lida em cada um.

## Base acumulada

A fase 01.

## Fora desta fase

- Retomada depois de compactar (fase 03).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Direção técnica](../TECHNICAL-DIRECTION.md#biblioteca-com-versões-e-leitura-sob-demanda) · Cenários SK03 e SK04 em [cenários de teste](../studies/cenarios-de-teste.md).
