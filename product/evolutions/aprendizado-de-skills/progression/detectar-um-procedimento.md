# Detectar um procedimento

## Resultado

A pessoa ensina um fato, um procedimento e uma exceção na mesma mensagem, e o Bastion guarda cada um no lugar certo e propõe um rascunho de skill com as fontes conferidas.

## Comportamentos incluídos

- Classificar cada trecho em fato, procedimento ou exceção, com vínculo à mensagem de origem.
- Um pedido explícito ("guarde este procedimento como skill") gera rascunho na primeira sessão.
- Por repetição, a sugestão só aparece quando as sessões distintas conferidas no histórico atingem o mínimo, que começa em três.
- Um resumo repetido não conta como sessão nova, e uma fonte inexistente não sustenta a sugestão.

## Como o owner exercita

Envia em português o teto de R$ 35 mil, o procedimento de revisão de compras e "só nesta compra, mande para Ana". Confere na interface onde cada trecho foi parar e de onde veio o rascunho.

## Base acumulada

O Bastion com a memória de decisões com fonte da [issue #27](https://github.com/luizbmendonca/openbot/issues/27) (os antigos cenários M01 a M03 recuperando decisões corrigidas com fonte).

## Fora desta fase

- Revisar e aprovar versões (fase 02).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Direção técnica](../TECHNICAL-DIRECTION.md#classificação-e-origem) · Cenários SK01 e SK02 em [cenários de teste](../studies/cenarios-de-teste.md).
