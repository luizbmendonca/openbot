# Pesquisa delegada dentro do fluxo

## Resultado

Quando o agente de uma rotina observada ou de uma etapa delega uma pesquisa, o workflow espera o
resultado da pesquisa e segue com ele. A etapa seguinte recebe os achados e as fontes, e não o
aviso de que a pesquisa começou.

## Comportamentos incluídos

- A rodada liga a pesquisa filha à entrada ou à etapa que a pediu e mostra essa ligação: a pessoa
  abre a pesquisa a partir da linha.
- A entrada ou a etapa só conta como pronta quando a pesquisa entrega e o agente responde com o
  resultado. O estado intermediário aparece como "aguardando pesquisa".
- O resultado que segue adiante leva os achados, as fontes e as pendências da pesquisa.
- Pesquisa cancelada, interrompida ou parcial deixa a etapa seguinte parada, com o motivo. A pessoa
  decide se segue com o resultado parcial ou refaz.
- Depois de reiniciar o app, a rodada reencontra a pesquisa pela identidade dela e não a pede de
  novo.
- A resposta de uma rodada nunca é inferida pela última mensagem do agente.

## Como o owner exercita

Usa uma rotina cujo pedido leva o agente a delegar uma pesquisa. Confere que a rodada mostra
"aguardando pesquisa", que a etapa seguinte só começa depois que os achados chegam e que o
resultado final cita as fontes. Cancela uma pesquisa no meio de outra rodada e confere que a etapa
seguinte fica parada com o motivo.

## Base acumulada

As fases 01 e 02. Até aqui, uma rodada cuja origem delegou pesquisa para em "a revisar".

## Fora desta fase

- Mudar como a pesquisa delegada funciona na conversa comum.
- Uma etapa do workflow abrir outra etapa ou outro workflow.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Base e o que não muda" (sessão filha) ·
[pesquisa-delegada-com-fontes.md](../../operador-individual/progression/pesquisa-delegada-com-fontes.md) ·
[TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), seção "Saber quando uma resposta está pronta".
