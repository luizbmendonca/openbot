# O agente retoma sozinho

## Resultado

Depois de uma compactação, de um reinício, da perda da sessão ou de uma troca de provedor, o agente
segue o trabalho sem a pessoa reexplicar e sem repetir o que já fez. O que a pessoa manda lembrar
fica lembrado, com vigência, e um valor corrigido não volta como atual.

## Comportamentos incluídos

- **Aviso de retomada.** Depois de cada interrupção, o turno seguinte começa com um aviso curto que
  o Bastion monta a partir do registro, sem modelo: o que houve, o que ficou pendente, os recibos
  das ações com efeito feitas desde o aviso anterior e a orientação de buscar o resto. O último
  pedido da pessoa vem quando está pendente, depois de uma sessão perdida ou de uma troca de
  provedor, ou quando a mensagem nova só manda seguir. O que mudou no caderno vem no bloco dele.
- O Bastion percebe a compactação no Codex, no Claude e no Copilot. Nos agentes ACP ele a infere.
- **Caderno.** A pessoa diz "lembre disso", e o agente anota uma nota curta com a frase dela como
  fonte, desde quando vale, até quando e quando ele soube. O agente confirma o que anotou.
- O caderno vigente acompanha o agente em toda sessão. Ele sobrevive à compactação, ao reinício e
  à troca de provedor.
- Uma correção substitui a nota anterior, uma retirada a tira e um prazo a vence. O valor antigo
  não aparece como atual e continua consultável como passado.
- Só a fala da pessoa cria decisão. Texto de documento, página ou outro agente vira no máximo fato
  com fonte.
- **Compromissos com data.** O agente anota um compromisso com a data, e no começo do turno fica
  sabendo do que vence.
- **Consolidador.** Fora da conversa, com o agente ocioso, o Bastion propõe notas a partir do que
  aconteceu, se a pessoa ligar isso: vem desligado. As notas que ela pede não dependem dele. Só
  entra o que tem fonte no registro e citação literal conferida. O trabalho tem limite diário, roda
  em modelo e esforço baratos, mostra na tela quanto consumiu e pode ser desligado.
- **Troca de provedor.** O novo provedor recebe, além da transcrição literal de hoje, o caderno, o
  aviso de retomada e as ferramentas de busca.

## Como o owner exercita

Pede um trabalho de vários passos que mande algo para fora uma vez, como criar um arquivo ou enviar
uma mensagem de teste. No meio, diz "lembre que o teto do projeto é R$ 35 mil". Deixa a conversa
compactar, ou reinicia o app, e escreve só "continue". O agente segue de onde parou e não repete o
que já tinha feito. Corrige: "o teto agora é R$ 40 mil". Troca de Codex para Claude e pergunta o
teto: a resposta é R$ 40 mil, com a fonte. Pergunta qual era o teto antes e recebe R$ 35 mil como
valor antigo. Anota um compromisso para amanhã, e no dia seguinte o agente o menciona. Abre o
painel e vê quanto o consolidador gastou no dia.

## Base acumulada

A fase 01: registro sem teto, busca pelo agente e relógio.

## Fora desta fase

- Lembranças de processos (fase 03).
- Ver e editar o caderno pela tela, e apagar em cascata (fase 04). Nesta fase a pessoa corrige e
  retira falando com o agente.
- Troca de sessão planejada para baixar custo (fase 05).
- Notas que valem para todos os agentes (fase 06).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" itens 2, 3, 4 e 9 e "Regras que
não mudam" 2 a 6 · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Aviso de retomada",
"Caderno", "Consolidador" e "Como cada provedor entra".
