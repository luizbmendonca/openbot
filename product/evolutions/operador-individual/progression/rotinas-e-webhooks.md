# Rotinas e webhooks

## Resultado

É o agendador do Bastion, e a fase que o owner considera a mais importante desta evolução.
A pessoa dispara o mesmo trabalho à mão, por agenda com fuso ou por um evento autenticado. Cada
disparo produz uma única entrega.

## Comportamentos incluídos

- Uma rotina tem dono, destino e política para execuções perdidas.
- Reiniciar o app ou reenviar o mesmo evento não duplica a entrega.
- Uma ação externa que depende da pessoa espera a aprovação da versão exata.
- Editar a agenda perto do disparo preserva a ocorrência devida. Excluir o dono encerra os disparos.
- O webhook escuta só em loopback e só quando habilitado.

## Como o owner exercita

Cria uma rotina diária para um destino de teste, dispara à mão, reinicia o app no meio e confere
uma única entrega. Reenvia o mesmo evento duas vezes e confere o mesmo.

## Base acumulada

A fase 01.

## Fora desta fase

- Executor com o notebook desligado.
- Autorização com prazo e uso único (fase 05). Aqui a aprovação é simples: a pessoa aprova ou não
  aquela versão.
- Envio por conector (fase 04).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Invariante "Uma ação, uma entrega" · Cenários R01 a R03
do piloto. Referência no branch do Codex: `routines.ts` e `RoutinePanel.tsx`, sem dependência da
memória do piloto.
