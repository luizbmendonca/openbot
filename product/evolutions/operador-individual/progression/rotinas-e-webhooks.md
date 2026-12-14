# Rotinas e webhooks

## Resultado

É o agendador do Bastion, e a fase que o owner considera a mais importante desta evolução.
A pessoa dispara o mesmo trabalho à mão, por agenda com fuso ou por um evento autenticado. Cada
disparo produz uma única entrega.

## O que uma rotina faz

- `[DECIDED]` Uma rotina é um pedido fixo para um agente. A cada disparo, o Bastion entrega esse
  pedido uma única vez na conversa do agente, e o trabalho do agente e a resposta dele ficam nessa
  conversa. A entrega é a mensagem do disparo na fila do agente. O owner escolheu esta leitura em
  14/12/2026, entre ela, o formato do piloto e os dois juntos.
- O dono da rotina é o agente que recebe o pedido. O destino é a conversa desse agente.
- No piloto, a rotina publicava um conteúdo fixo numa caixa local, sem agente. A agenda, o webhook,
  a identidade da ocorrência e a reconciliação do piloto continuam como referência.

## Comportamentos incluídos

- Uma rotina tem dono, destino e política para execuções perdidas: pular, ou rodar só a mais
  recente ao reabrir o app.
- Reiniciar o app ou reenviar o mesmo evento não duplica a entrega.
- Uma entrega interrompida pelo reinício aparece como incerta, e a pessoa reconcilia antes de
  qualquer repetição.
- Uma rotina marcada como "pede aprovação" espera a pessoa aprovar a versão exata (pedido, agente
  e versão) antes de entregar. Mudar a rotina depois da aprovação exige aprovar de novo.
- Cada ocorrência guarda a versão da rotina que a originou.
- Editar a agenda perto do disparo preserva a ocorrência devida. Excluir o dono encerra os disparos.
- O webhook escuta só em loopback e só quando habilitado, e aceita apenas eventos assinados. O
  mesmo identificador de evento devolve a ocorrência que já existe.
- A pessoa vê as rotinas, as ocorrências e o estado de cada uma.

## Ajustes do owner (14/12/2026)

Depois da primeira entrega, o owner pediu para amadurecer o agendador. São `[DECIDED]`:

- **Agenda aberta.** A pessoa escolhe: um ou vários horários por dia (por exemplo 8h e 17h30), a
  cada N minutos ou horas (de 5 minutos a 24 horas) com janela de horário opcional, ou N horários
  sorteados por dia dentro de uma janela. O sorteio é fixo para cada dia, então reiniciar o app não
  sorteia de novo. Qualquer agenda pode valer só em dias escolhidos, como segunda a sexta. A
  pessoa não escreve sintaxe de cron.
- **Perguntar ao reabrir.** Quando o app fica fechado e disparos não rodam, ao reabrir a pessoa vê
  quantos ficaram para trás e em que período, e escolhe rodar agora ou deixar. Rodar agora gera um
  único disparo, o mais recente, e não um por horário perdido. Essa é a política padrão; pular e
  rodar o mais recente sem perguntar continuam disponíveis.
- **Webhook com conteúdo.** O evento assinado pode trazer um texto, que entra no pedido daquele
  disparo marcado como dado do evento, separado do pedido fixo da rotina.
- **Data de fim opcional.** A rotina pode ter uma data de fim; sem ela, roda sem prazo. Depois dela, não há novos disparos por agenda
  nem por webhook. Veio do plano reordenado em 14/12/2026.

## Como o owner exercita

Cria uma rotina diária para um agente de teste, dispara à mão, reinicia o app no meio e confere
uma única entrega na conversa. Reenvia o mesmo evento duas vezes e confere o mesmo.

Com os ajustes: cria uma rotina de 30 em 30 minutos, fecha o app por algumas horas, reabre e vê a
pergunta sobre os disparos perdidos. Manda um evento com texto pelo webhook e vê o texto no pedido.
Põe uma data de fim e confere que nada dispara depois dela. Tudo com o agente respondendo de
verdade.

## Base acumulada

A `main` atual. A fase não depende da fase 01: a rotina usa o provedor que o agente já tiver. As
duas fases correm em paralelo por decisão do owner em 14/12/2026.

## Fora desta fase

- Executor com o notebook desligado. O agendador roda só com o app aberto.
- Autorização com prazo e uso único (fase 05). Aqui a aprovação é simples: a pessoa aprova ou não
  aquela versão.
- Envio por conector (fase 04).
- Passos de clique no navegador e arquivos como entrada da rotina, que existiam no piloto.
- Sintaxe de cron escrita pela pessoa.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Invariante "Uma ação, uma entrega" · Cenários R01 a R03
do piloto. Referência no branch do Codex: `routines.ts`, `routine-schedule.ts` e `RoutinePanel.tsx`,
sem dependência da memória do piloto.
