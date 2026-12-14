# Usar em outro provedor e ativar

## Resultado

A pessoa usa a mesma skill em Claude, Codex e um modelo local, retoma uma compra num provedor diferente do que a começou e decide, por provedor, se ativa a skill aprendida com base na comparação.

## Comportamentos incluídos

- A skill funciona nos adaptadores disponíveis, inclusive retomando em outro provedor.
- Onde houver, o modo direto e a delegação a um especialista são comparáveis, e o especialista recebe só os dados e as permissões da tarefa.
- A pessoa vê a comparação sem skill, com a skill aprendida e com uma skill escrita por ela, em compras novas e em casos em que a skill não deveria ser usada.
- A pessoa ativa ou mantém como rascunho, por provedor. Uma falha de autorização ou um envio duplicado impede a ativação daquela versão.

## Como o owner exercita

Retoma no Codex uma compra iniciada no Claude, confere a versão e os fatos recuperados e, com a comparação em mãos, ativa a skill num provedor e a mantém como rascunho em outro.

## Base acumulada

As fases 01 a 03, os provedores da fase 01 do `operador-individual` e a evolução `modelos-locais`.

## Fora desta fase

- Publicação para outras pessoas (Parte 3).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Direção técnica](../TECHNICAL-DIRECTION.md#comparação-para-ativar) · Cenários SK07 e SK08 em [cenários de teste](../studies/cenarios-de-teste.md).
