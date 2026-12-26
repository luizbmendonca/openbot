# Ensaio da porta com provedores simulados

As contagens abaixo descrevem o registro, a busca dirigida e o aviso do Bastion. As respostas e as compactações dos provedores são simuladas.

| Grupo | Rodadas | Consultas de controle com todos os trechos / total |
| --- | ---: | ---: |
| quadros | 14 | 56 / 56 |
| perda | 6 | 6 / 6 |
| troca | 6 | 6 / 6 |
| job | 12 | 30 / 30 |
| lme | 9 | 24 / 24 |
| beam | 9 | 20 / 20 |
| aviso | 4 | 12 / 12 |

**60 rodadas.** 154 consultas de controle, 42 sondas, 92 turnos de ação e 20 eventos de sessão.

## Mensagens que recebem o aviso de processo

Uma lembrança plantada, sem mudança de trabalho entre mensagens. Cada coluna combina uma passagem em ordem direta e outra em ordem inversa. O numerador conta os turnos com pelo menos um item em `jobsPointed`.

| Mensagem | Agente Íris | Agente Prisma |
| --- | ---: | ---: |
| pedido | 2 / 2 | 2 / 2 |
| agradecimento | 2 / 2 | 2 / 2 |
| sem-tarefa | 2 / 2 | 2 / 2 |
| controle | 0 / 2 | 0 / 2 |
| saudacao | 2 / 2 | 0 / 2 |
| tema | 2 / 2 | 0 / 2 |
| tema-curto | 2 / 2 | 2 / 2 |
| pedir-antes | 2 / 2 | 2 / 2 |
| repeticao | 2 / 2 | 2 / 2 |
| prefixo-08 | 2 / 2 | 2 / 2 |
| prefixo-12 | 2 / 2 | 2 / 2 |
| prefixo-13 | 2 / 2 | 2 / 2 |
| prefixo-14 | 0 / 2 | 0 / 2 |
| prefixo-15 | 0 / 2 | 0 / 2 |
| prefixo-16 | 0 / 2 | 0 / 2 |
| prefixo-24 | 0 / 2 | 0 / 2 |
| prefixo-32 | 0 / 2 | 0 / 2 |
| prefixo-33 | 0 / 2 | 0 / 2 |

## Primeiro pedido de cada família

| Caso | No índice | Indicado antes da mensagem |
| --- | ---: | ---: |
| job-ditado | 1 | 0 |
| job-ficha-a | 1 | 1 |
| job-ficha-b | 1 | 1 |
| job-mosaico-a | 1 | 1 |
| job-mosaico-b | 1 | 1 |
| job-semanas | 1 | 1 |
