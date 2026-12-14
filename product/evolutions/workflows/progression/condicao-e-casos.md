# Condição e casos

## Resultado

O workflow reage ao que encontrou e ao que acontece fora dele: uma etapa roda só quando uma
condição simples vale, e um evento assinado abre uma rodada para cada caso.

## Comportamentos incluídos

- Uma etapa pode ter uma condição simples sobre o resultado de uma etapa anterior, como "houve
  divergência". Sem a condição, a etapa é pulada e a rodada termina completa, dizendo que pulou.
- Um caso típico é a revisão: um agente compara, e outro só revisa quando há divergência.
- O bloco "quando começar" ganha **evento**: um evento assinado, como os das rotinas, abre uma
  rodada.
- Um evento repetido, com o mesmo identificador e conteúdo, recupera a mesma rodada.
- Num workflow por caso, o evento traz uma chave do caso, como o número de um incidente. Cada caso
  tem a própria rodada, e os resultados de um caso não se misturam com os de outro.
- A condição usa campos do formato validado da fase 05. Ela não é uma expressão livre.

## Como o owner exercita

Monta um workflow que compara duas propostas e pede revisão a outro agente só quando há
divergência. Roda uma vez com divergência e outra sem, e confere que a revisão só acontece na
primeira. Envia dois eventos de incidentes diferentes e o primeiro deles de novo: duas rodadas, um
rascunho por incidente.

## Base acumulada

As fases 01 a 05: workflows com várias etapas, disparo próprio e formato validado.

## Fora desta fase

- Repetições e caminhos que divergem e se reúnem de formas que a lista não representa.
- Escrita em sistema externo (fase 07).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), seção "Escopo e limites" ·
[rotinas-e-webhooks.md](../../operador-individual/progression/rotinas-e-webhooks.md), para o evento
assinado · [Estudo inicial](../studies/estudo-inicial.md), "Como manter a solução genérica".
