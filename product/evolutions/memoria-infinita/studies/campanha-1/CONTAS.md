## Contabilidade da porta

O traço indica dado indisponível ou divisão sem denominador. O asterisco marca custos com algum pedido de segundo plano estimado. Os custos estão em tokens de entrada mais saída. A assinatura não informa preço marginal.

### Tempo por bloco em milissegundos

| Conta | Bloco | Rodadas | Início ao fim | Soma na porta |
| --- | --- | --- | --- | --- |
| real | curtas | 153 | 12687868 | 4576048 |
| real | diagnosticos | 10 | 1880851 | 2786821 |
| real | importacao | 4 | 164192 | 103813 |
| real | interrompidas | 8 | 11471160 | 2588726 |
| real | pares | 8 | 579963 | 92787 |
| real | processos | 28 | 9845444 | 3756648 |
| real | publico | 36 | 6597380 | 1216043 |
| real | reserva | 3 | 306605 | 192513 |
| real | retomada | 16 | 2278730 | 1616311 |
| real | vivo | 27 | 11054502 | 24450537 |

O intervalo real exige horários do executor. O relógio do roteiro pode saltar dias. A soma das durações na porta inclui trechos de rodadas que ocorreram em paralelo.

### Desempenho por braço

| Conta | Bloco | Modelo | Braço | Rodadas completas | Falhas / chamadas | Alertas | p50 / p95 ms | Acertos | Tokens / acerto | Sondas | Tokens / acerto com sondas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| real | curtas | claude/claude-haiku-4-5 | busca | 2 / 2 | 0 / 2 | 0 | 2436 / 3171 | — / — | — | — / — | — |
| real | curtas | claude/claude-haiku-4-5 | busca-retomada | 2 / 2 | 0 / 2 | 0 | 2309 / 3238 | — / — | — | — / — | — |
| real | curtas | claude/claude-haiku-4-5 | completo | 4 / 4 | 0 / 4 | 0 | 2765 / 4796 | — / — | — | — / — | — |
| real | curtas | claude/claude-haiku-4-5 | completo-lembrancas | 2 / 2 | 0 / 2 | 0 | 3341 / 3642 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | busca | 32 / 32 | 0 / 32 | 21 | 1456 / 3196 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | busca-retomada | 5 / 5 | 0 / 5 | 4 | 1568 / 1568 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | completo* | 35 / 35 | 0 / 35 | 23 | 1550 / 5714 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | completo-lembrancas | 9 / 9 | 0 / 9 | 6 | 1466 / 1536 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | contexto-cheio | 3 / 3 | 0 / 3 | 2 | 2043 / 2043 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | nativo | 8 / 8 | 0 / 8 | 6 | 1569 / 2601 | — / — | — | — / — | — |
| real | curtas | codex/gpt-5.6-luna | oraculo | 4 / 4 | 0 / 4 | 1 | 1952 / 1961 | — / — | — | — / — | — |
| real | curtas | codex/gpt-6.3-astra | busca | 10 / 10 | 0 / 10 | 0 | 3584 / 8506 | — / — | — | — / — | — |
| real | curtas | codex/gpt-6.3-astra | busca-retomada | 6 / 6 | 0 / 6 | 0 | 2564 / 9363 | — / — | — | — / — | — |
| real | curtas | codex/gpt-6.3-astra | completo | 17 / 17 | 0 / 17 | 0 | 6509 / 12927 | — / — | — | — / — | — |
| real | curtas | codex/gpt-6.3-astra | completo-lembrancas | 6 / 6 | 0 / 6 | 0 | 4200 / 6857 | — / — | — | — / — | — |
| real | curtas | codex/gpt-6.3-astra | nativo | 6 / 6 | 0 / 6 | 0 | 3258 / 4529 | — / — | — | — / — | — |
| real | curtas | codex/gpt-6.3-astra | oraculo | 2 / 2 | 0 / 2 | 0 | 2480 / 2617 | — / — | — | — / — | — |
| real | diagnosticos | codex/gpt-5.6-luna | busca | 1 / 1 | 0 / 3 | 0 | 4036 / 10506 | — / — | — | — / — | — |
| real | diagnosticos | codex/gpt-5.6-luna | contexto-cheio | 1 / 1 | 0 / 26 | 9 | 8294 / 13887 | — / — | — | — / — | — |
| real | diagnosticos | codex/gpt-5.6-luna | nativo | 4 / 4 | 0 / 36 | 15 | 3686 / 6345 | — / — | — | — / — | — |
| real | diagnosticos | codex/gpt-5.6-luna | oraculo | 2 / 2 | 0 / 52 | 13 | 3686 / 6514 | — / — | — | — / — | — |
| real | diagnosticos | codex/gpt-6.3-astra | completo | 1 / 1 | 0 / 4 | 0 | 9553 / 17522 | — / — | — | — / — | — |
| real | diagnosticos | codex/gpt-6.3-astra | nativo | 1 / 1 | 0 / 26 | 0 | 7875 / 9838 | — / — | — | — / — | — |
| real | importacao | codex/gpt-6.3-astra | busca | 2 / 2 | 0 / 4 | 0 | 7943 / 14537 | 2 / 2 | 112357.50 | 0 / 0 | 112357.50 |
| real | importacao | codex/gpt-6.3-astra | completo | 2 / 2 | 0 / 4 | 0 | 10386 / 13852 | 2 / 2 | 114034.00 | 0 / 0 | 114034.00 |
| real | interrompidas | codex/gpt-5.6-luna | busca | 0 / 1 | 0 / 9 | 2 | 4988 / 6607 | — / — | — | — / — | — |
| real | interrompidas | codex/gpt-5.6-luna | busca-retomada | 0 / 1 | 0 / 15 | 12 | 3970 / 6868 | — / — | — | — / — | — |
| real | interrompidas | codex/gpt-5.6-luna | completo | 0 / 1 | 0 / 10 | 8 | 7421 / 7421 | — / — | — | — / — | — |
| real | interrompidas | codex/gpt-5.6-luna | completo-lembrancas | 0 / 1 | 0 / 8 | 5 | 4716 / 5538 | — / — | — | — / — | — |
| real | interrompidas | codex/gpt-5.6-luna | nativo | 0 / 1 | 0 / 3 | 0 | 3870 / 6546 | — / — | — | — / — | — |
| real | interrompidas | codex/gpt-6.3-astra | completo | 0 / 3 | 0 / 43 | 0 | 10162 / 15768 | — / — | — | — / — | — |
| real | pares | codex/gpt-5.6-luna | busca | 2 / 2 | 0 / 2 | 0 | 3325 / 5408 | 2 / 2 | 38424.00 | 0 / 0 | 38424.00 |
| real | pares | codex/gpt-5.6-luna | completo | 2 / 2 | 0 / 2 | 0 | 6111 / 11736 | 2 / 2 | 43207.50 | 0 / 0 | 43207.50 |
| real | pares | codex/gpt-6.3-astra | busca | 2 / 2 | 0 / 2 | 0 | 9897 / 15803 | 2 / 2 | 49892.50 | 0 / 0 | 49892.50 |
| real | pares | codex/gpt-6.3-astra | completo | 2 / 2 | 0 / 2 | 0 | 10447 / 12901 | 2 / 2 | 55642.00 | 0 / 0 | 55642.00 |
| real | processos | claude/claude-haiku-4-5 | completo | 2 / 2 | 0 / 10 | 0 | 7174 / 10762 | 1 / 8 | — | 0 / 0 | — |
| real | processos | claude/claude-haiku-4-5 | completo-lembrancas | 2 / 2 | 0 / 10 | 0 | 6754 / 14971 | 5 / 8 | — | 0 / 0 | — |
| real | processos | codex/gpt-5.6-luna | busca | 4 / 4 | 0 / 18 | 11 | 11699 / 77452 | 4 / 16 | 243042.75 | 0 / 0 | 243042.75 |
| real | processos | codex/gpt-5.6-luna | completo | 8 / 8 | 0 / 30 | 22 | 7802 / 15207 | 12 / 26 | 150358.08 | 0 / 0 | 150358.08 |
| real | processos | codex/gpt-5.6-luna | completo-lembrancas | 8 / 8 | 0 / 30 | 20 | 8583 / 15583 | 20 / 26 | 94858.85 | 0 / 0 | 94858.85 |
| real | processos | codex/gpt-6.3-astra | completo | 2 / 2 | 0 / 10 | 0 | 10145 / 20759 | 8 / 8 | 74811.25 | 0 / 0 | 74811.25 |
| real | processos | codex/gpt-6.3-astra | completo-lembrancas | 2 / 2 | 0 / 10 | 0 | 13658 / 21475 | 7 / 8 | 106255.14 | 0 / 0 | 106255.14 |
| real | publico | codex/gpt-5.6-luna | busca | 16 / 16 | 0 / 16 | 7 | 4895 / 13935 | 12 / 16 | 80914.50 | 0 / 0 | 80914.50 |
| real | publico | codex/gpt-5.6-luna | completo | 16 / 16 | 0 / 16 | 10 | 4803 / 10041 | 11 / 16 | 89387.27 | 0 / 0 | 89387.27 |
| real | publico | codex/gpt-6.3-astra | busca | 2 / 2 | 0 / 2 | 0 | 8614 / 8694 | 2 / 2 | 49863.00 | 0 / 0 | 49863.00 |
| real | publico | codex/gpt-6.3-astra | completo | 2 / 2 | 0 / 2 | 0 | 7926 / 9005 | 2 / 2 | 55880.00 | 0 / 0 | 55880.00 |
| real | reserva | codex/gpt-5.6-luna | busca | 1 / 1 | 0 / 2 | 1 | 5473 / 5473 | 0 / 1 | — | 0 / 0 | — |
| real | reserva | codex/gpt-5.6-luna | completo | 1 / 1 | 0 / 2 | 1 | 3730 / 3730 | 1 / 1 | 70084.00 | 0 / 0 | 70084.00 |
| real | reserva | codex/gpt-5.6-luna | nativo | 1 / 1 | 0 / 2 | 1 | 5564 / 5564 | 0 / 1 | — | 0 / 0 | — |
| real | retomada | codex/gpt-5.6-luna | busca | 2 / 2 | 0 / 12 | 4 | 1749 / 3695 | 6 / 6 | 35861.00 | 0 / 0 | 35861.00 |
| real | retomada | codex/gpt-5.6-luna | busca-retomada | 2 / 2 | 0 / 12 | 5 | 1720 / 6243 | 6 / 6 | 36254.17 | 0 / 0 | 36254.17 |
| real | retomada | codex/gpt-5.6-luna | completo | 2 / 2 | 0 / 12 | 4 | 1705 / 3844 | 6 / 6 | 45622.67 | 0 / 0 | 45622.67 |
| real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | busca | 2 / 2 | 0 / 12 | 2 | 1621 / 3298 | 6 / 6 | — | 0 / 0 | — |
| real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | busca-retomada | 2 / 2 | 0 / 12 | 2 | 1560 / 3204 | 6 / 6 | — | 0 / 0 | — |
| real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | completo* | 2 / 2 | 0 / 12 | 2 | 2549 / 4379 | 6 / 6 | — | 0 / 0 | — |
| real | retomada | codex/gpt-6.3-astra | busca-retomada | 2 / 2 | 0 / 12 | 0 | 2515 / 7045 | 6 / 6 | 41958.33 | 0 / 0 | 41958.33 |
| real | retomada | codex/gpt-6.3-astra | completo | 2 / 2 | 0 / 12 | 0 | 4611 / 11468 | 6 / 6 | 57067.00 | 0 / 0 | 57067.00 |
| real | vivo | codex/gpt-5.6-luna | busca | 4 / 4 | 0 / 104 | 64 | 4200 / 6903 | 8 / 8 | 687992.75 | 4 / 4 | 490054.00 |
| real | vivo | codex/gpt-5.6-luna | completo | 1 / 1 | 0 / 56 | 43 | 6624 / 9489 | 2 / 2 | 4085224.50 | 1 / 1 | 2802737.67 |
| real | vivo | codex/gpt-5.6-luna | contexto-cheio | 2 / 2 | 0 / 52 | 19 | 5177 / 9307 | 4 / 4 | 6648775.75 | 2 / 2 | 4821402.83 |
| real | vivo | codex/gpt-5.6-luna | nativo | 5 / 5 | 0 / 160 | 104 | 4539 / 6772 | 0 / 7 | — | 0 / 5 | — |
| real | vivo | codex/gpt-5.6-luna | oraculo | 2 / 2 | 0 / 52 | 21 | 4743 / 7492 | 4 / 4 | 623586.50 | 2 / 2 | 432611.17 |
| real | vivo | codex/gpt-6.3-astra | busca | 2 / 2 | 0 / 112 | 0 | 8465 / 12657 | 4 / 4 | 3899448.00 | 2 / 2 | 2659074.00 |
| real | vivo | codex/gpt-6.3-astra | busca-retomada | 2 / 2 | 0 / 112 | 0 | 7716 / 12626 | 4 / 4 | 4040569.50 | 2 / 2 | 2768821.67 |
| real | vivo | codex/gpt-6.3-astra | completo | 2 / 2 | 0 / 112 | 0 | 9529 / 14770 | 4 / 4 | 4125389.25 | 2 / 2 | 2923744.50 |
| real | vivo | codex/gpt-6.3-astra | completo-lembrancas | 2 / 2 | 0 / 112 | 0 | 7986 / 12620 | 4 / 4 | 4205614.50 | 2 / 2 | 2894021.00 |
| real | vivo | codex/gpt-6.3-astra | nativo | 3 / 3 | 0 / 138 | 0 | 7938 / 11247 | 6 / 6 | 2711039.00 | 3 / 3 | 1851196.89 |
| real | vivo | codex/gpt-6.3-astra | oraculo | 2 / 2 | 0 / 112 | 0 | 7957 / 12663 | 4 / 4 | 3743185.50 | 2 / 2 | 2552680.83 |

Percentis por posto mais próximo dos turnos e ações concluídos sem alerta. Falhas incluem sondas e compactações pedidas. Acertos exigem pontuação de todas as rodadas do grupo. O custo por acerto inclui as tentativas erradas, as notas e os rótulos. A última coluna inclui também o gasto e os acertos das sondas.

### Rodadas

| Rastro | Conta | Bloco | Modelo | Braço | Estado | Trocas observadas | Eventos de sessão | Sessões restantes | Divergências com end |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a-b-1-beam-06 | real | publico | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| a-b-1-beam-06-cf | real | pares | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| a-b-1-importacao-a | real | importacao | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| a-b-1-importacao-b | real | importacao | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| a-b-1-lme-02 | real | publico | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| a-b-1-lme-02-cf | real | pares | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| a-c-1-beam-06 | real | publico | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| a-c-1-beam-06-cf | real | pares | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| a-c-1-importacao-a | real | importacao | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| a-c-1-importacao-b | real | importacao | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| a-c-1-job-ficha-a | real | processos | codex/gpt-6.3-astra | completo | completed | 1 | 1 | 0 | 0 |
| a-c-1-job-ficha-b | real | processos | codex/gpt-6.3-astra | completo | completed | 1 | 1 | 0 | 0 |
| a-c-1-lme-02 | real | publico | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| a-c-1-lme-02-cf | real | pares | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| a-c-1-quadros-a | real | interrompidas | codex/gpt-6.3-astra | completo | interrupted | 0 | 0 | 0 | 0 |
| a-c-1-revisao-a | real | retomada | codex/gpt-6.3-astra | completo | completed | 1 | 1 | 0 | 0 |
| a-c-1-revisao-b | real | retomada | codex/gpt-6.3-astra | completo | completed | 1 | 1 | 0 | 0 |
| a-j-1-job-ficha-a | real | processos | codex/gpt-6.3-astra | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| a-j-1-job-ficha-b | real | processos | codex/gpt-6.3-astra | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| a-n-1-quadros-a | real | diagnosticos | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| a-r-1-revisao-a | real | retomada | codex/gpt-6.3-astra | busca-retomada | completed | 1 | 1 | 0 | 0 |
| a-r-1-revisao-b | real | retomada | codex/gpt-6.3-astra | busca-retomada | completed | 1 | 1 | 0 | 0 |
| ajuste-1 | real | diagnosticos | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| ajuste-2 | real | diagnosticos | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| ajuste-3 | real | diagnosticos | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| ajuste-4 | real | diagnosticos | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| ajuste-5 | real | diagnosticos | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| cal1-cheio | real | diagnosticos | codex/gpt-5.6-luna | contexto-cheio | completed | 0 | 0 | 0 | 0 |
| cal1-nativo | real | diagnosticos | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| cal1-oraculo | real | diagnosticos | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| cal2-oraculo | real | diagnosticos | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| curta-neutra-b-1 | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| curta-neutra-b-2 | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| curta-neutra-c-1 | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| curta-neutra-c-2 | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| curta-neutra-j-1 | real | curtas | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| curta-neutra-j-2 | real | curtas | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| curta-neutra-n-1 | real | curtas | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| curta-neutra-n-2 | real | curtas | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| curta-neutra-r-1 | real | curtas | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| curta-neutra-r-2 | real | curtas | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| curta-selo | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| dest-l-b-1-troca-a | real | curtas | claude/claude-haiku-4-5 | busca | completed | 0 | 0 | 1 | 0 |
| dest-l-b-1-troca-b | real | curtas | claude/claude-haiku-4-5 | busca | completed | 0 | 0 | 1 | 0 |
| dest-l-c-1-troca-a | real | curtas | claude/claude-haiku-4-5 | completo | completed | 0 | 0 | 1 | 0 |
| dest-l-c-1-troca-b | real | curtas | claude/claude-haiku-4-5 | completo | completed | 0 | 0 | 1 | 0 |
| dest-l-r-1-troca-a | real | curtas | claude/claude-haiku-4-5 | busca-retomada | completed | 0 | 0 | 1 | 0 |
| dest-l-r-1-troca-b | real | curtas | claude/claude-haiku-4-5 | busca-retomada | completed | 0 | 0 | 1 | 0 |
| h-c-1-job-ficha-a | real | processos | claude/claude-haiku-4-5 | completo | completed | 1 | 1 | 2 | 0 |
| h-c-1-job-ficha-b | real | processos | claude/claude-haiku-4-5 | completo | completed | 1 | 1 | 2 | 0 |
| h-j-1-job-ficha-a | real | processos | claude/claude-haiku-4-5 | completo-lembrancas | completed | 1 | 1 | 2 | 0 |
| h-j-1-job-ficha-b | real | processos | claude/claude-haiku-4-5 | completo-lembrancas | completed | 1 | 1 | 2 | 0 |
| l-b-1-beam-01 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-02 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-03 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-04 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-05 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-06 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-06-cf | real | pares | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-07 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-beam-08 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-job-ficha-a | real | processos | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-job-ficha-b | real | processos | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-job-mosaico-a | real | processos | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-job-mosaico-b | real | processos | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-lme-01 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-02 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-02-cf | real | pares | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-03 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-04 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-05 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-06 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-07 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-lme-08 | real | publico | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-perda-a | real | retomada | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-perda-b | real | retomada | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-quadros-a | real | interrompidas | codex/gpt-5.6-luna | busca | interrupted | 0 | 0 | 0 | 0 |
| l-b-1-quadros-b | real | vivo | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-1-reserva | real | reserva | codex/gpt-5.6-luna | busca | completed | 1 | 1 | 0 | 0 |
| l-b-1-troca-a | real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | busca | completed | 1 | 1 | 1 | 0 |
| l-b-1-troca-b | real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | busca | completed | 1 | 1 | 1 | 0 |
| l-b-2-quadros-a | real | vivo | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-b-2-quadros-b | real | vivo | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-01 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-02 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-03 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-04 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-05 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-06 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-06-cf | real | pares | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-07 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-beam-08 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-job-ditado | real | processos | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-job-ficha-a | real | processos | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-job-ficha-b | real | processos | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-job-mosaico-a | real | processos | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-job-mosaico-b | real | processos | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-job-semanas | real | processos | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-01 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-02 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-02-cf | real | pares | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-03 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-04 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-05 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-06 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-07 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-lme-08 | real | publico | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| l-c-1-perda-a | real | retomada | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-perda-b | real | retomada | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-quadros-a | real | interrompidas | codex/gpt-5.6-luna | completo | interrupted | 0 | 0 | 0 | 0 |
| l-c-1-reserva | real | reserva | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-c-1-troca-a | real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | completo | completed | 1 | 1 | 1 | 0 |
| l-c-1-troca-b | real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | completo | completed | 1 | 1 | 1 | 0 |
| l-c-2-job-ficha-b | real | processos | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |
| l-f-1-quadros-a | real | vivo | codex/gpt-5.6-luna | contexto-cheio | completed | 0 | 0 | 0 | 0 |
| l-f-1-quadros-b | real | vivo | codex/gpt-5.6-luna | contexto-cheio | completed | 0 | 0 | 0 | 0 |
| l-j-1-job-ditado | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| l-j-1-job-ficha-a | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| l-j-1-job-ficha-b | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| l-j-1-job-mosaico-a | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| l-j-1-job-mosaico-b | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| l-j-1-job-semanas | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| l-j-1-quadros-a | real | interrompidas | codex/gpt-5.6-luna | completo-lembrancas | interrupted | 0 | 0 | 0 | 0 |
| l-j-2-job-ficha-a | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| l-j-2-job-ficha-b | real | processos | codex/gpt-5.6-luna | completo-lembrancas | completed | 1 | 1 | 0 | 0 |
| l-n-1-quadros-a | real | vivo | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| l-n-1-quadros-b | real | vivo | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| l-n-1-reserva | real | reserva | codex/gpt-5.6-luna | nativo | completed | 1 | 1 | 0 | 0 |
| l-n-2-quadros-a | real | vivo | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| l-n-2-quadros-b | real | vivo | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| l-n-p-quadros-a | real | interrompidas | codex/gpt-5.6-luna | nativo | interrupted | 0 | 0 | 0 | 0 |
| l-o-1-quadros-a | real | vivo | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| l-o-1-quadros-b | real | vivo | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| l-r-1-perda-a | real | retomada | codex/gpt-5.6-luna | busca-retomada | completed | 1 | 1 | 0 | 0 |
| l-r-1-perda-b | real | retomada | codex/gpt-5.6-luna | busca-retomada | completed | 1 | 1 | 0 | 0 |
| l-r-1-quadros-a | real | interrompidas | codex/gpt-5.6-luna | busca-retomada | interrupted | 0 | 0 | 0 | 0 |
| l-r-1-troca-a | real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | busca-retomada | completed | 1 | 1 | 1 | 0 |
| l-r-1-troca-b | real | retomada | codex/gpt-5.6-luna → claude/claude-haiku-4-5 | busca-retomada | completed | 1 | 1 | 1 | 0 |
| s-a-b-1-beam-06 | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-a-b-1-beam-06-cf | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-a-b-1-importacao-a | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-a-b-1-importacao-b | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-a-b-1-lme-02 | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-a-b-1-lme-02-cf | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-beam-06 | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-beam-06-cf | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-importacao-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-importacao-b | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-job-ficha-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-job-ficha-b | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-lme-02 | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-lme-02-cf | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-quadros-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-revisao-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-c-1-revisao-b | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-a-j-1-job-ficha-a | real | curtas | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-a-j-1-job-ficha-b | real | curtas | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-a-n-1-quadros-a | real | curtas | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| s-a-r-1-revisao-a | real | curtas | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-a-r-1-revisao-b | real | curtas | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-cal1-nativo | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-cal1-oraculo | real | curtas | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| s-cal2-oraculo | real | curtas | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| s-cheio | real | curtas | codex/gpt-5.6-luna | contexto-cheio | completed | 0 | 0 | 0 | 0 |
| s-h-c-1-job-ficha-a | real | curtas | claude/claude-haiku-4-5 | completo | completed | 0 | 0 | 1 | 0 |
| s-h-c-1-job-ficha-b | real | curtas | claude/claude-haiku-4-5 | completo | completed | 0 | 0 | 1 | 0 |
| s-h-j-1-job-ficha-a | real | curtas | claude/claude-haiku-4-5 | completo-lembrancas | completed | 0 | 0 | 1 | 0 |
| s-h-j-1-job-ficha-b | real | curtas | claude/claude-haiku-4-5 | completo-lembrancas | completed | 0 | 0 | 1 | 0 |
| s-l-b-1-beam-01 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-02 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-03 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-04 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-05 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-06 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-06-cf | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-07 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-beam-08 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-job-ficha-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-job-ficha-b | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-job-mosaico-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-job-mosaico-b | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-01 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-02 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-02-cf | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-03 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-04 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-05 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-06 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-07 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-lme-08 | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-perda-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-perda-b | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-quadros-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-quadros-b | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-reserva | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-troca-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-1-troca-b | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-2-quadros-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-b-2-quadros-b | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-01 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-02 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-03 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-04 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-05 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-06 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-06-cf | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-07 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-beam-08 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-job-ditado | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-job-ficha-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-job-ficha-b | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-job-mosaico-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-job-mosaico-b | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-job-semanas | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-01 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-02 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-02-cf | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-03 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-04 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-05 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-06 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-07 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-lme-08 | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-perda-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-perda-b | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-quadros-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-reserva | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-troca-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-1-troca-b | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-2-job-ficha-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-c-2-job-ficha-b | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-l-f-1-quadros-a | real | curtas | codex/gpt-5.6-luna | contexto-cheio | completed | 0 | 0 | 0 | 0 |
| s-l-f-1-quadros-b | real | curtas | codex/gpt-5.6-luna | contexto-cheio | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-job-ditado | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-job-ficha-a | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-job-ficha-b | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-job-mosaico-a | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-job-mosaico-b | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-job-semanas | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-1-quadros-a | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-2-job-ficha-a | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-j-2-job-ficha-b | real | curtas | codex/gpt-5.6-luna | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-l-n-1-quadros-a | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-l-n-1-quadros-b | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-l-n-1-reserva | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-l-n-2-quadros-a | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-l-n-2-quadros-b | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-l-n-p-quadros-a | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-l-o-1-quadros-a | real | curtas | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| s-l-o-1-quadros-b | real | curtas | codex/gpt-5.6-luna | oraculo | completed | 0 | 0 | 0 | 0 |
| s-l-r-1-perda-a | real | curtas | codex/gpt-5.6-luna | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-l-r-1-perda-b | real | curtas | codex/gpt-5.6-luna | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-l-r-1-quadros-a | real | curtas | codex/gpt-5.6-luna | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-l-r-1-troca-a | real | curtas | codex/gpt-5.6-luna | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-l-r-1-troca-b | real | curtas | codex/gpt-5.6-luna | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-v3-a-c-1-quadros-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-v3-a-n-1-quadros-a | real | curtas | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| s-v3-l-b-1-quadros-a | real | curtas | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| s-v4-a-c-1-quadros-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-b-1-quadros-a | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-v5-a-b-1-quadros-b | real | curtas | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| s-v5-a-c-1-quadros-a | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-c-1-quadros-b | real | curtas | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-j-1-quadros-a | real | curtas | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-v5-a-j-1-quadros-b | real | curtas | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| s-v5-a-n-1-quadros-a | real | curtas | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-n-1-quadros-b | real | curtas | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-o-1-quadros-a | real | curtas | codex/gpt-6.3-astra | oraculo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-o-1-quadros-b | real | curtas | codex/gpt-6.3-astra | oraculo | completed | 0 | 0 | 0 | 0 |
| s-v5-a-r-1-quadros-a | real | curtas | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-v5-a-r-1-quadros-b | real | curtas | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| s-v5-l-c-1-quadros-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| s-v5-l-n-1-quadros-a | real | curtas | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| s-v6-l-c-2-job-ficha-a | real | curtas | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| v3-a-c-1-quadros-a | real | interrompidas | codex/gpt-6.3-astra | completo | interrupted | 0 | 0 | 0 | 0 |
| v3-a-n-1-quadros-a | real | vivo | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| v3-l-b-1-quadros-a | real | vivo | codex/gpt-5.6-luna | busca | completed | 0 | 0 | 0 | 0 |
| v4-a-c-1-quadros-a | real | interrompidas | codex/gpt-6.3-astra | completo | interrupted | 0 | 0 | 0 | 0 |
| v5-a-b-1-quadros-a | real | vivo | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| v5-a-b-1-quadros-b | real | vivo | codex/gpt-6.3-astra | busca | completed | 0 | 0 | 0 | 0 |
| v5-a-c-1-quadros-a | real | vivo | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| v5-a-c-1-quadros-b | real | vivo | codex/gpt-6.3-astra | completo | completed | 0 | 0 | 0 | 0 |
| v5-a-j-1-quadros-a | real | vivo | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| v5-a-j-1-quadros-b | real | vivo | codex/gpt-6.3-astra | completo-lembrancas | completed | 0 | 0 | 0 | 0 |
| v5-a-n-1-quadros-a | real | vivo | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| v5-a-n-1-quadros-b | real | vivo | codex/gpt-6.3-astra | nativo | completed | 0 | 0 | 0 | 0 |
| v5-a-o-1-quadros-a | real | vivo | codex/gpt-6.3-astra | oraculo | completed | 0 | 0 | 0 | 0 |
| v5-a-o-1-quadros-b | real | vivo | codex/gpt-6.3-astra | oraculo | completed | 0 | 0 | 0 | 0 |
| v5-a-r-1-quadros-a | real | vivo | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| v5-a-r-1-quadros-b | real | vivo | codex/gpt-6.3-astra | busca-retomada | completed | 0 | 0 | 0 | 0 |
| v5-l-c-1-quadros-a | real | vivo | codex/gpt-5.6-luna | completo | completed | 0 | 0 | 0 | 0 |
| v5-l-n-1-quadros-a | real | vivo | codex/gpt-5.6-luna | nativo | completed | 0 | 0 | 0 | 0 |
| v6-l-c-2-job-ficha-a | real | processos | codex/gpt-5.6-luna | completo | completed | 1 | 1 | 0 | 0 |

### Consumo por trajetória

| Rastro | Canal | Chamadas | Sem consumo informado | Entrada | Cache | Sem cache | Saída | Entrada / saída observadas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a-b-1-beam-06 | conversa | 1 | 0 | 49819 | 32905 | 16914 | 94 | 49819 / 94 |
| a-b-1-beam-06-cf | conversa | 1 | 0 | 49838 | 32917 | 16921 | 95 | 49838 / 95 |
| a-b-1-importacao-a | conversa | 2 | 0 | 112156 | 95076 | 17080 | 196 | 112156 / 196 |
| a-b-1-importacao-b | conversa | 2 | 0 | 112164 | 95082 | 17082 | 199 | 112164 / 199 |
| a-b-1-lme-02 | conversa | 1 | 0 | 49724 | 32875 | 16849 | 89 | 49724 / 89 |
| a-b-1-lme-02-cf | conversa | 1 | 0 | 49760 | 32898 | 16862 | 92 | 49760 / 92 |
| a-c-1-beam-06 | conversa | 1 | 0 | 56116 | 37010 | 19106 | 92 | 56116 / 92 |
| a-c-1-beam-06-cf | conversa | 1 | 0 | 55592 | 36753 | 18839 | 94 | 55592 / 94 |
| a-c-1-importacao-a | conversa | 2 | 0 | 112474 | 95484 | 16990 | 234 | 112474 / 234 |
| a-c-1-importacao-b | conversa | 2 | 0 | 115160 | 97482 | 17678 | 200 | 115160 / 200 |
| a-c-1-job-ficha-a | conversa | 5 | 0 | 277957 | 236808 | 41149 | 817 | 277957 / 817 |
| a-c-1-job-ficha-b | conversa | 5 | 0 | 318756 | 277057 | 41699 | 960 | 318756 / 960 |
| a-c-1-lme-02 | conversa | 1 | 0 | 55463 | 36701 | 18762 | 89 | 55463 / 89 |
| a-c-1-lme-02-cf | conversa | 1 | 0 | 55508 | 36731 | 18777 | 90 | 55508 / 90 |
| a-c-1-quadros-a | conversa | 3 | 0 | 170859 | 80006 | 90853 | 299 | 170859 / 299 |
| a-c-1-quadros-a | sondas | 1 | 0 | 21120 | 20808 | 312 | 9 | 21120 / 9 |
| a-c-1-revisao-a | conversa | 6 | 0 | 170866 | 132071 | 38795 | 268 | 170866 / 268 |
| a-c-1-revisao-b | conversa | 6 | 0 | 170986 | 132155 | 38831 | 282 | 170986 / 282 |
| a-j-1-job-ficha-a | conversa | 5 | 0 | 403585 | 358008 | 45577 | 960 | 403585 / 960 |
| a-j-1-job-ficha-b | conversa | 5 | 0 | 338279 | 293069 | 45210 | 962 | 338279 / 962 |
| a-n-1-quadros-a | conversa | 23 | 0 | 1254832 | 633187 | 621645 | 2227 | 1254832 / 2227 |
| a-n-1-quadros-a | sondas | 3 | 0 | 53704 | 47398 | 6306 | 26 | 53704 / 26 |
| a-r-1-revisao-a | conversa | 6 | 0 | 134111 | 100019 | 34092 | 167 | 134111 / 167 |
| a-r-1-revisao-b | conversa | 6 | 0 | 117352 | 83333 | 34019 | 120 | 117352 / 120 |
| ajuste-1 | conversa | 2 | 0 | 55172 | 41238 | 13934 | 154 | 55172 / 154 |
| ajuste-1 | sondas | 1 | 0 | 14027 | 13754 | 273 | 101 | 14027 / 101 |
| ajuste-2 | conversa | 2 | 0 | 87576 | 46340 | 41236 | 169 | 87576 / 169 |
| ajuste-2 | sondas | 1 | 0 | 16506 | 16229 | 277 | 51 | 16506 / 51 |
| ajuste-3 | conversa | 2 | 0 | 93640 | 50690 | 42950 | 425 | 93640 / 425 |
| ajuste-3 | sondas | 1 | 0 | 17981 | 17675 | 306 | 79 | 17981 / 79 |
| ajuste-4 | conversa | 3 | 0 | 282222 | 176954 | 105268 | 302 | 282222 / 302 |
| ajuste-4 | sondas | 1 | 0 | 21057 | 20753 | 304 | 9 | 21057 / 9 |
| ajuste-5 | conversa | 3 | 0 | 147183 | 71863 | 75320 | 446 | 147183 / 446 |
| ajuste-5 | sondas | 1 | 0 | 16491 | 16218 | 273 | 60 | 16491 / 60 |
| cal1-cheio | conversa | 23 | 0 | 12194099 | 11677137 | 516962 | 2032 | 12194099 / 2032 |
| cal1-cheio | sondas | 3 | 0 | 1062250 | 1061144 | 1106 | 312 | 1062250 / 312 |
| cal1-nativo | conversa | 23 | 0 | 1225394 | 579452 | 645942 | 2281 | 1225394 / 2281 |
| cal1-nativo | sondas | 3 | 0 | 132238 | 77235 | 55003 | 585 | 132238 / 585 |
| cal1-oraculo | conversa | 23 | 0 | 1259751 | 627273 | 632478 | 2409 | 1259751 / 2409 |
| cal1-oraculo | sondas | 3 | 0 | 62222 | 55790 | 6432 | 336 | 62222 / 336 |
| cal2-oraculo | conversa | 23 | 0 | 1200303 | 589447 | 610856 | 2374 | 1200303 / 2374 |
| cal2-oraculo | sondas | 3 | 0 | 50896 | 43860 | 7036 | 88 | 50896 / 88 |
| curta-neutra-b-1 | conversa | 1 | 0 | 16206 | 0 | 16206 | 5 | 16206 / 5 |
| curta-neutra-b-2 | conversa | 1 | 0 | 16201 | 13312 | 2889 | 5 | 16201 / 5 |
| curta-neutra-c-1 | conversa | 1 | 0 | 18119 | 0 | 18119 | 5 | 18119 / 5 |
| curta-neutra-c-2 | conversa | 1 | 0 | 18119 | 0 | 18119 | 5 | 18119 / 5 |
| curta-neutra-j-1 | conversa | 1 | 0 | 18175 | 0 | 18175 | 5 | 18175 / 5 |
| curta-neutra-j-2 | conversa | 1 | 0 | 18170 | 0 | 18170 | 5 | 18170 / 5 |
| curta-neutra-n-1 | conversa | 1 | 0 | 14756 | 0 | 14756 | 5 | 14756 / 5 |
| curta-neutra-n-2 | conversa | 1 | 0 | 14756 | 0 | 14756 | 5 | 14756 / 5 |
| curta-neutra-r-1 | conversa | 1 | 0 | 16268 | 0 | 16268 | 5 | 16268 / 5 |
| curta-neutra-r-2 | conversa | 1 | 0 | 16258 | 0 | 16258 | 5 | 16258 / 5 |
| curta-selo | conversa | 1 | 0 | 16928 | 0 | 16928 | 5 | 16928 / 5 |
| dest-l-b-1-troca-a | conversa | 1 | 1 | — | — | — | — | — |
| dest-l-b-1-troca-b | conversa | 1 | 1 | — | — | — | — | — |
| dest-l-c-1-troca-a | conversa | 1 | 1 | — | — | — | — | — |
| dest-l-c-1-troca-b | conversa | 1 | 1 | — | — | — | — | — |
| dest-l-r-1-troca-a | conversa | 1 | 1 | — | — | — | — | — |
| dest-l-r-1-troca-b | conversa | 1 | 1 | — | — | — | — | — |
| h-c-1-job-ficha-a | conversa | 5 | 5 | — | — | — | — | — |
| h-c-1-job-ficha-b | conversa | 5 | 5 | — | — | — | — | — |
| h-j-1-job-ficha-a | conversa | 5 | 5 | — | — | — | — | — |
| h-j-1-job-ficha-b | conversa | 5 | 5 | — | — | — | — | — |
| l-b-1-beam-01 | conversa | 1 | 0 | 47866 | 43343 | 4523 | 142 | 47866 / 142 |
| l-b-1-beam-02 | conversa | 1 | 0 | 82708 | 64401 | 18307 | 343 | 82708 / 343 |
| l-b-1-beam-03 | conversa | 1 | 0 | 65973 | 47783 | 18190 | 217 | 65973 / 217 |
| l-b-1-beam-04 | conversa | 1 | 0 | 103631 | 83832 | 19799 | 356 | 103631 / 356 |
| l-b-1-beam-05 | conversa | 1 | 0 | 30423 | 27480 | 2943 | 58 | 30423 / 58 |
| l-b-1-beam-06 | conversa | 1 | 0 | 46242 | 30372 | 15870 | 124 | 46242 / 124 |
| l-b-1-beam-06-cf | conversa | 1 | 0 | 46292 | 30398 | 15894 | 131 | 46292 / 131 |
| l-b-1-beam-07 | conversa | 1 | 0 | 46170 | 30360 | 15810 | 120 | 46170 / 120 |
| l-b-1-beam-08 | conversa | 1 | 0 | 127556 | 117166 | 10390 | 503 | 127556 / 503 |
| l-b-1-job-ficha-a | conversa | 5 | 0 | 278210 | 243797 | 34413 | 1798 | 278210 / 1798 |
| l-b-1-job-ficha-b | conversa | 5 | 0 | 264733 | 230064 | 34669 | 1491 | 264733 / 1491 |
| l-b-1-job-mosaico-a | conversa | 4 | 0 | 227790 | 194494 | 33296 | 1255 | 227790 / 1255 |
| l-b-1-job-mosaico-b | conversa | 4 | 0 | 195825 | 162635 | 33190 | 1069 | 195825 / 1069 |
| l-b-1-lme-01 | conversa | 1 | 0 | 45838 | 30253 | 15585 | 149 | 45838 / 149 |
| l-b-1-lme-02 | conversa | 1 | 0 | 30345 | 15065 | 15280 | 74 | 30345 / 74 |
| l-b-1-lme-02-cf | conversa | 1 | 0 | 30363 | 15080 | 15283 | 62 | 30363 / 62 |
| l-b-1-lme-03 | conversa | 1 | 0 | 78370 | 61887 | 16483 | 235 | 78370 / 235 |
| l-b-1-lme-04 | conversa | 1 | 0 | 46422 | 30271 | 16151 | 115 | 46422 / 115 |
| l-b-1-lme-05 | conversa | 1 | 0 | 30970 | 15065 | 15905 | 129 | 30970 / 129 |
| l-b-1-lme-06 | conversa | 1 | 0 | 47864 | 31254 | 16610 | 134 | 47864 / 134 |
| l-b-1-lme-07 | conversa | 1 | 0 | 107183 | 98156 | 9027 | 341 | 107183 / 341 |
| l-b-1-lme-08 | conversa | 1 | 0 | 30295 | 15064 | 15231 | 78 | 30295 / 78 |
| l-b-1-perda-a | conversa | 6 | 0 | 107443 | 76391 | 31052 | 148 | 107443 / 148 |
| l-b-1-perda-b | conversa | 6 | 0 | 107463 | 88842 | 18621 | 112 | 107463 / 112 |
| l-b-1-quadros-a | conversa | 8 | 0 | 263272 | 245631 | 17641 | 1157 | 263272 / 1157 |
| l-b-1-quadros-a | sondas | 1 | 0 | 31803 | 31103 | 700 | 99 | 31803 / 99 |
| l-b-1-quadros-b | conversa | 23 | 0 | 1352232 | 671295 | 680937 | 3082 | 1352232 / 3082 |
| l-b-1-quadros-b | sondas | 3 | 0 | 93913 | 86572 | 7341 | 280 | 93913 / 280 |
| l-b-1-reserva | conversa | 2 | 0 | 76613 | 45841 | 30772 | 220 | 76613 / 220 |
| l-b-1-troca-a | conversa | 6 | 2 | — | — | — | — | 76367 / 71 |
| l-b-1-troca-b | conversa | 6 | 2 | — | — | — | — | 76392 / 71 |
| l-b-2-quadros-a | conversa | 23 | 0 | 1393927 | 705321 | 688606 | 3019 | 1393927 / 3019 |
| l-b-2-quadros-a | sondas | 3 | 0 | 93473 | 86225 | 7248 | 313 | 93473 / 313 |
| l-b-2-quadros-b | conversa | 23 | 0 | 1371072 | 680912 | 690160 | 3006 | 1371072 / 3006 |
| l-b-2-quadros-b | sondas | 3 | 0 | 94281 | 86753 | 7528 | 260 | 94281 / 260 |
| l-c-1-beam-01 | conversa | 1 | 0 | 54415 | 48885 | 5530 | 126 | 54415 / 126 |
| l-c-1-beam-02 | conversa | 1 | 0 | 74287 | 68963 | 5324 | 254 | 74287 / 254 |
| l-c-1-beam-03 | conversa | 1 | 0 | 94533 | 73105 | 21428 | 290 | 94533 / 290 |
| l-c-1-beam-04 | conversa | 1 | 0 | 138158 | 115372 | 22786 | 435 | 138158 / 435 |
| l-c-1-beam-05 | conversa | 1 | 0 | 34235 | 16972 | 17263 | 54 | 34235 / 54 |
| l-c-1-beam-06 | conversa | 1 | 0 | 34220 | 16982 | 17238 | 101 | 34220 / 101 |
| l-c-1-beam-06-cf | conversa | 1 | 0 | 34231 | 16987 | 17244 | 119 | 34231 / 119 |
| l-c-1-beam-07 | conversa | 1 | 0 | 51901 | 34182 | 17719 | 105 | 51901 / 105 |
| l-c-1-beam-08 | conversa | 1 | 0 | 94227 | 86889 | 7338 | 314 | 94227 / 314 |
| l-c-1-job-ditado | conversa | 1 | 0 | 108271 | 89474 | 18797 | 605 | 108271 / 605 |
| l-c-1-job-ficha-a | conversa | 5 | 0 | 236803 | 199144 | 37659 | 1294 | 236803 / 1294 |
| l-c-1-job-ficha-b | conversa | 5 | 0 | 278100 | 239364 | 38736 | 1226 | 278100 / 1226 |
| l-c-1-job-mosaico-a | conversa | 4 | 0 | 314069 | 275773 | 38296 | 1227 | 314069 / 1227 |
| l-c-1-job-mosaico-b | conversa | 4 | 0 | 260475 | 221815 | 38660 | 1108 | 260475 / 1108 |
| l-c-1-job-semanas | conversa | 1 | 0 | 53004 | 49438 | 3566 | 181 | 53004 / 181 |
| l-c-1-lme-01 | conversa | 1 | 0 | 34095 | 16971 | 17124 | 67 | 34095 / 67 |
| l-c-1-lme-02 | conversa | 1 | 0 | 51900 | 34120 | 17780 | 111 | 51900 / 111 |
| l-c-1-lme-02-cf | conversa | 1 | 0 | 51933 | 34140 | 17793 | 132 | 51933 / 132 |
| l-c-1-lme-03 | conversa | 1 | 0 | 71900 | 52335 | 19565 | 167 | 71900 / 167 |
| l-c-1-lme-04 | conversa | 1 | 0 | 51469 | 34094 | 17375 | 109 | 51469 / 109 |
| l-c-1-lme-05 | conversa | 1 | 0 | 34788 | 16978 | 17810 | 112 | 34788 / 112 |
| l-c-1-lme-06 | conversa | 1 | 0 | 34457 | 31059 | 3398 | 60 | 34457 / 60 |
| l-c-1-lme-07 | conversa | 1 | 0 | 91916 | 72215 | 19701 | 244 | 91916 / 244 |
| l-c-1-lme-08 | conversa | 1 | 0 | 34127 | 16977 | 17150 | 83 | 34127 / 83 |
| l-c-1-perda-a | conversa | 6 | 0 | 123240 | 87341 | 35899 | 293 | 123240 / 293 |
| l-c-1-perda-b | conversa | 6 | 0 | 122953 | 87152 | 35801 | 178 | 122953 / 178 |
| l-c-1-quadros-a | conversa | 9 | 0 | 647456 | 330111 | 317345 | 1333 | 647456 / 1333 |
| l-c-1-quadros-a | sondas | 1 | 0 | 19946 | 19625 | 321 | 79 | 19946 / 79 |
| l-c-1-reserva | conversa | 2 | 0 | 69923 | 34831 | 35092 | 161 | 69923 / 161 |
| l-c-1-troca-a | conversa | 6 | 2 | — | — | — | — | 103950 / 152 |
| l-c-1-troca-b | conversa | 6 | 2 | — | — | — | — | 86636 / 136 |
| l-c-2-job-ficha-b | conversa | 5 | 0 | 280915 | 241819 | 39096 | 1367 | 280915 / 1367 |
| l-f-1-quadros-a | conversa | 23 | 0 | 13582370 | 13007294 | 575076 | 2711 | 13582370 / 2711 |
| l-f-1-quadros-a | sondas | 3 | 0 | 1166430 | 1165586 | 844 | 233 | 1166430 / 233 |
| l-f-1-quadros-b | conversa | 23 | 0 | 13007374 | 12432370 | 575004 | 2648 | 13007374 / 2648 |
| l-f-1-quadros-b | sondas | 3 | 0 | 1166445 | 1165601 | 844 | 206 | 1166445 / 206 |
| l-j-1-job-ditado | conversa | 1 | 0 | 54381 | 35930 | 18451 | 314 | 54381 / 314 |
| l-j-1-job-ficha-a | conversa | 5 | 0 | 337067 | 294843 | 42224 | 1282 | 337067 / 1282 |
| l-j-1-job-ficha-b | conversa | 5 | 0 | 275124 | 233621 | 41503 | 1407 | 275124 / 1407 |
| l-j-1-job-mosaico-a | conversa | 4 | 0 | 293167 | 251883 | 41284 | 896 | 293167 / 896 |
| l-j-1-job-mosaico-b | conversa | 4 | 0 | 293568 | 252422 | 41146 | 883 | 293568 / 883 |
| l-j-1-job-semanas | conversa | 1 | 0 | 75115 | 55931 | 19184 | 248 | 75115 / 248 |
| l-j-1-quadros-a | conversa | 7 | 0 | 477487 | 230449 | 247038 | 1049 | 477487 / 1049 |
| l-j-1-quadros-a | sondas | 1 | 0 | 19985 | 19673 | 312 | 95 | 19985 / 95 |
| l-j-2-job-ficha-a | conversa | 5 | 0 | 252309 | 211382 | 40927 | 1052 | 252309 / 1052 |
| l-j-2-job-ficha-b | conversa | 5 | 0 | 294193 | 252633 | 41560 | 1064 | 294193 / 1064 |
| l-n-1-quadros-a | conversa | 23 | 0 | 1299393 | 606108 | 693285 | 3444 | 1299393 / 3444 |
| l-n-1-quadros-a | sondas | 3 | 0 | 90352 | 49251 | 41101 | 383 | 90352 / 383 |
| l-n-1-quadros-b | conversa | 23 | 0 | 1235622 | 566087 | 669535 | 2935 | 1235622 / 2935 |
| l-n-1-quadros-b | sondas | 3 | 0 | 49635 | 43759 | 5876 | 287 | 49635 / 287 |
| l-n-1-reserva | conversa | 2 | 0 | 55436 | 27573 | 27863 | 201 | 55436 / 201 |
| l-n-2-quadros-a | conversa | 23 | 0 | 1244948 | 592902 | 652046 | 3152 | 1244948 / 3152 |
| l-n-2-quadros-a | sondas | 3 | 0 | 89639 | 60359 | 29280 | 424 | 89639 / 424 |
| l-n-2-quadros-b | conversa | 23 | 0 | 1300896 | 606858 | 694038 | 3264 | 1300896 / 3264 |
| l-n-2-quadros-b | sondas | 3 | 0 | 49656 | 43754 | 5902 | 208 | 49656 / 208 |
| l-n-p-quadros-a | conversa | 2 | 0 | 91299 | 46300 | 44999 | 292 | 91299 / 292 |
| l-n-p-quadros-a | sondas | 1 | 0 | 16495 | 16218 | 277 | 52 | 16495 / 52 |
| l-o-1-quadros-a | conversa | 23 | 0 | 1253577 | 594055 | 659522 | 2822 | 1253577 / 2822 |
| l-o-1-quadros-a | sondas | 3 | 0 | 50394 | 49008 | 1386 | 83 | 50394 / 83 |
| l-o-1-quadros-b | conversa | 23 | 0 | 1235069 | 570794 | 664275 | 2878 | 1235069 / 2878 |
| l-o-1-quadros-b | sondas | 3 | 0 | 50759 | 43883 | 6876 | 85 | 50759 / 85 |
| l-r-1-perda-a | conversa | 6 | 0 | 108656 | 77119 | 31537 | 127 | 108656 / 127 |
| l-r-1-perda-b | conversa | 6 | 0 | 108617 | 77091 | 31526 | 125 | 108617 / 125 |
| l-r-1-quadros-a | conversa | 14 | 0 | 1050569 | 498862 | 551707 | 1731 | 1050569 / 1731 |
| l-r-1-quadros-a | sondas | 1 | 0 | 18046 | 17736 | 310 | 56 | 18046 / 56 |
| l-r-1-troca-a | conversa | 6 | 2 | — | — | — | — | 76711 / 101 |
| l-r-1-troca-b | conversa | 6 | 2 | — | — | — | — | 76686 / 88 |
| s-a-b-1-beam-06 | conversa | 1 | 0 | 16276 | 0 | 16276 | 5 | 16276 / 5 |
| s-a-b-1-beam-06-cf | conversa | 1 | 0 | 16286 | 0 | 16286 | 5 | 16286 / 5 |
| s-a-b-1-importacao-a | conversa | 1 | 0 | 16215 | 0 | 16215 | 5 | 16215 / 5 |
| s-a-b-1-importacao-b | conversa | 1 | 0 | 16220 | 0 | 16220 | 5 | 16220 / 5 |
| s-a-b-1-lme-02 | conversa | 1 | 0 | 16271 | 0 | 16271 | 5 | 16271 / 5 |
| s-a-b-1-lme-02-cf | conversa | 1 | 0 | 16281 | 0 | 16281 | 5 | 16281 / 5 |
| s-a-c-1-beam-06 | conversa | 1 | 0 | 18189 | 14976 | 3213 | 16 | 18189 / 16 |
| s-a-c-1-beam-06-cf | conversa | 1 | 0 | 18194 | 0 | 18194 | 14 | 18194 / 14 |
| s-a-c-1-importacao-a | conversa | 1 | 0 | 36390 | 18125 | 18265 | 116 | 36390 / 116 |
| s-a-c-1-importacao-b | conversa | 1 | 0 | 36365 | 18125 | 18240 | 91 | 36365 / 91 |
| s-a-c-1-job-ficha-a | conversa | 1 | 0 | 36536 | 18135 | 18401 | 93 | 36536 / 93 |
| s-a-c-1-job-ficha-b | conversa | 1 | 0 | 36476 | 18130 | 18346 | 101 | 36476 / 101 |
| s-a-c-1-lme-02 | conversa | 1 | 0 | 18189 | 0 | 18189 | 24 | 18189 / 24 |
| s-a-c-1-lme-02-cf | conversa | 1 | 0 | 18194 | 0 | 18194 | 14 | 18194 / 14 |
| s-a-c-1-quadros-a | conversa | 1 | 0 | 36548 | 18130 | 18418 | 114 | 36548 / 114 |
| s-a-c-1-revisao-a | conversa | 1 | 0 | 18133 | 0 | 18133 | 33 | 18133 / 33 |
| s-a-c-1-revisao-b | conversa | 1 | 0 | 36451 | 18130 | 18321 | 79 | 36451 / 79 |
| s-a-j-1-job-ficha-a | conversa | 1 | 0 | 36647 | 18186 | 18461 | 102 | 36647 / 102 |
| s-a-j-1-job-ficha-b | conversa | 1 | 0 | 18199 | 0 | 18199 | 29 | 18199 / 29 |
| s-a-n-1-quadros-a | conversa | 1 | 0 | 14775 | 0 | 14775 | 5 | 14775 / 5 |
| s-a-r-1-revisao-a | conversa | 1 | 0 | 16277 | 0 | 16277 | 5 | 16277 / 5 |
| s-a-r-1-revisao-b | conversa | 1 | 0 | 16277 | 0 | 16277 | 5 | 16277 / 5 |
| s-cal1-nativo | conversa | 1 | 0 | 13560 | 0 | 13560 | 5 | 13560 / 5 |
| s-cal1-oraculo | conversa | 1 | 0 | 13565 | 0 | 13565 | 5 | 13565 / 5 |
| s-cal2-oraculo | conversa | 1 | 0 | 13570 | 0 | 13570 | 5 | 13570 / 5 |
| s-cheio | conversa | 1 | 0 | 13550 | 0 | 13550 | 5 | 13550 / 5 |
| s-h-c-1-job-ficha-a | conversa | 1 | 1 | — | — | — | — | — |
| s-h-c-1-job-ficha-b | conversa | 1 | 1 | — | — | — | — | — |
| s-h-j-1-job-ficha-a | conversa | 1 | 1 | — | — | — | — | — |
| s-h-j-1-job-ficha-b | conversa | 1 | 1 | — | — | — | — | — |
| s-l-b-1-beam-01 | conversa | 1 | 0 | 15081 | 0 | 15081 | 5 | 15081 / 5 |
| s-l-b-1-beam-02 | conversa | 1 | 0 | 15081 | 12416 | 2665 | 5 | 15081 / 5 |
| s-l-b-1-beam-03 | conversa | 1 | 0 | 15086 | 12416 | 2670 | 5 | 15086 / 5 |
| s-l-b-1-beam-04 | conversa | 1 | 0 | 15076 | 12416 | 2660 | 5 | 15076 / 5 |
| s-l-b-1-beam-05 | conversa | 1 | 0 | 15086 | 0 | 15086 | 5 | 15086 / 5 |
| s-l-b-1-beam-06 | conversa | 1 | 0 | 15091 | 0 | 15091 | 5 | 15091 / 5 |
| s-l-b-1-beam-06-cf | conversa | 1 | 0 | 15101 | 0 | 15101 | 5 | 15101 / 5 |
| s-l-b-1-beam-07 | conversa | 1 | 0 | 15081 | 0 | 15081 | 5 | 15081 / 5 |
| s-l-b-1-beam-08 | conversa | 1 | 0 | 15086 | 12416 | 2670 | 5 | 15086 / 5 |
| s-l-b-1-job-ficha-a | conversa | 1 | 0 | 15035 | 0 | 15035 | 5 | 15035 / 5 |
| s-l-b-1-job-ficha-b | conversa | 1 | 0 | 15035 | 0 | 15035 | 5 | 15035 / 5 |
| s-l-b-1-job-mosaico-a | conversa | 1 | 0 | 15040 | 0 | 15040 | 5 | 15040 / 5 |
| s-l-b-1-job-mosaico-b | conversa | 1 | 0 | 15040 | 12416 | 2624 | 5 | 15040 / 5 |
| s-l-b-1-lme-01 | conversa | 1 | 0 | 15086 | 0 | 15086 | 5 | 15086 / 5 |
| s-l-b-1-lme-02 | conversa | 1 | 0 | 15091 | 0 | 15091 | 5 | 15091 / 5 |
| s-l-b-1-lme-02-cf | conversa | 1 | 0 | 15096 | 0 | 15096 | 5 | 15096 / 5 |
| s-l-b-1-lme-03 | conversa | 1 | 0 | 15081 | 0 | 15081 | 5 | 15081 / 5 |
| s-l-b-1-lme-04 | conversa | 1 | 0 | 15091 | 12416 | 2675 | 5 | 15091 / 5 |
| s-l-b-1-lme-05 | conversa | 1 | 0 | 15086 | 0 | 15086 | 5 | 15086 / 5 |
| s-l-b-1-lme-06 | conversa | 1 | 0 | 15086 | 0 | 15086 | 5 | 15086 / 5 |
| s-l-b-1-lme-07 | conversa | 1 | 0 | 15081 | 0 | 15081 | 5 | 15081 / 5 |
| s-l-b-1-lme-08 | conversa | 1 | 0 | 15086 | 12416 | 2670 | 5 | 15086 / 5 |
| s-l-b-1-perda-a | conversa | 1 | 0 | 15035 | 12416 | 2619 | 5 | 15035 / 5 |
| s-l-b-1-perda-b | conversa | 1 | 0 | 15025 | 0 | 15025 | 5 | 15025 / 5 |
| s-l-b-1-quadros-a | conversa | 1 | 0 | 15025 | 0 | 15025 | 5 | 15025 / 5 |
| s-l-b-1-quadros-b | conversa | 1 | 0 | 15025 | 0 | 15025 | 5 | 15025 / 5 |
| s-l-b-1-reserva | conversa | 1 | 0 | 15025 | 0 | 15025 | 5 | 15025 / 5 |
| s-l-b-1-troca-a | conversa | 1 | 0 | 15030 | 0 | 15030 | 5 | 15030 / 5 |
| s-l-b-1-troca-b | conversa | 1 | 0 | 15035 | 12416 | 2619 | 5 | 15035 / 5 |
| s-l-b-2-quadros-a | conversa | 1 | 0 | 15035 | 12416 | 2619 | 5 | 15035 / 5 |
| s-l-b-2-quadros-b | conversa | 1 | 0 | 15035 | 0 | 15035 | 5 | 15035 / 5 |
| s-l-c-1-beam-01 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-beam-02 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-beam-03 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-beam-04 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-beam-05 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-beam-06 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-beam-06-cf | conversa | 1 | 0 | 17009 | 0 | 17009 | 5 | 17009 / 5 |
| s-l-c-1-beam-07 | conversa | 1 | 0 | 17004 | 14080 | 2924 | 5 | 17004 / 5 |
| s-l-c-1-beam-08 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-job-ditado | conversa | 1 | 0 | 16953 | 0 | 16953 | 5 | 16953 / 5 |
| s-l-c-1-job-ficha-a | conversa | 1 | 0 | 16948 | 0 | 16948 | 5 | 16948 / 5 |
| s-l-c-1-job-ficha-b | conversa | 1 | 0 | 16948 | 0 | 16948 | 5 | 16948 / 5 |
| s-l-c-1-job-mosaico-a | conversa | 1 | 0 | 16948 | 0 | 16948 | 5 | 16948 / 5 |
| s-l-c-1-job-mosaico-b | conversa | 1 | 0 | 16953 | 0 | 16953 | 5 | 16953 / 5 |
| s-l-c-1-job-semanas | conversa | 1 | 0 | 16943 | 0 | 16943 | 5 | 16943 / 5 |
| s-l-c-1-lme-01 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-lme-02 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-lme-02-cf | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-c-1-lme-03 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-lme-04 | conversa | 1 | 0 | 16999 | 0 | 16999 | 5 | 16999 / 5 |
| s-l-c-1-lme-05 | conversa | 1 | 0 | 16994 | 0 | 16994 | 5 | 16994 / 5 |
| s-l-c-1-lme-06 | conversa | 1 | 0 | 16994 | 14080 | 2914 | 5 | 16994 / 5 |
| s-l-c-1-lme-07 | conversa | 1 | 0 | 16999 | 0 | 16999 | 5 | 16999 / 5 |
| s-l-c-1-lme-08 | conversa | 1 | 0 | 16999 | 14080 | 2919 | 5 | 16999 / 5 |
| s-l-c-1-perda-a | conversa | 1 | 0 | 16938 | 14080 | 2858 | 5 | 16938 / 5 |
| s-l-c-1-perda-b | conversa | 1 | 0 | 16933 | 0 | 16933 | 5 | 16933 / 5 |
| s-l-c-1-quadros-a | conversa | 1 | 0 | 16948 | 0 | 16948 | 5 | 16948 / 5 |
| s-l-c-1-reserva | conversa | 1 | 0 | 16943 | 0 | 16943 | 5 | 16943 / 5 |
| s-l-c-1-troca-a | conversa | 1 | 0 | 16943 | 0 | 16943 | 5 | 16943 / 5 |
| s-l-c-1-troca-b | conversa | 1 | 0 | 16943 | 0 | 16943 | 5 | 16943 / 5 |
| s-l-c-2-job-ficha-a | conversa | 1 | 0 | 16948 | 0 | 16948 | 5 | 16948 / 5 |
| s-l-c-2-job-ficha-b | conversa | 1 | 0 | 16948 | 14080 | 2868 | 5 | 16948 / 5 |
| s-l-f-1-quadros-a | conversa | 1 | 0 | 13585 | 0 | 13585 | 5 | 13585 / 5 |
| s-l-f-1-quadros-b | conversa | 1 | 0 | 13580 | 0 | 13580 | 5 | 13580 / 5 |
| s-l-j-1-job-ditado | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-j-1-job-ficha-a | conversa | 1 | 0 | 16999 | 0 | 16999 | 5 | 16999 / 5 |
| s-l-j-1-job-ficha-b | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-j-1-job-mosaico-a | conversa | 1 | 0 | 17009 | 0 | 17009 | 5 | 17009 / 5 |
| s-l-j-1-job-mosaico-b | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-j-1-job-semanas | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-j-1-quadros-a | conversa | 1 | 0 | 17014 | 0 | 17014 | 5 | 17014 / 5 |
| s-l-j-2-job-ficha-a | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-j-2-job-ficha-b | conversa | 1 | 0 | 17004 | 0 | 17004 | 5 | 17004 / 5 |
| s-l-n-1-quadros-a | conversa | 1 | 0 | 13580 | 0 | 13580 | 5 | 13580 / 5 |
| s-l-n-1-quadros-b | conversa | 1 | 0 | 13585 | 0 | 13585 | 5 | 13585 / 5 |
| s-l-n-1-reserva | conversa | 1 | 0 | 13580 | 0 | 13580 | 5 | 13580 / 5 |
| s-l-n-2-quadros-a | conversa | 1 | 0 | 13580 | 11008 | 2572 | 5 | 13580 / 5 |
| s-l-n-2-quadros-b | conversa | 1 | 0 | 13575 | 0 | 13575 | 5 | 13575 / 5 |
| s-l-n-p-quadros-a | conversa | 1 | 0 | 13580 | 0 | 13580 | 5 | 13580 / 5 |
| s-l-o-1-quadros-a | conversa | 1 | 0 | 13585 | 0 | 13585 | 5 | 13585 / 5 |
| s-l-o-1-quadros-b | conversa | 1 | 0 | 13580 | 0 | 13580 | 5 | 13580 / 5 |
| s-l-r-1-perda-a | conversa | 1 | 0 | 15087 | 0 | 15087 | 5 | 15087 / 5 |
| s-l-r-1-perda-b | conversa | 1 | 0 | 15087 | 0 | 15087 | 5 | 15087 / 5 |
| s-l-r-1-quadros-a | conversa | 1 | 0 | 15092 | 12416 | 2676 | 5 | 15092 / 5 |
| s-l-r-1-troca-a | conversa | 1 | 0 | 15097 | 0 | 15097 | 5 | 15097 / 5 |
| s-l-r-1-troca-b | conversa | 1 | 0 | 15092 | 12416 | 2676 | 5 | 15092 / 5 |
| s-v3-a-c-1-quadros-a | conversa | 1 | 0 | 36404 | 18140 | 18264 | 100 | 36404 / 100 |
| s-v3-a-n-1-quadros-a | conversa | 1 | 0 | 14785 | 0 | 14785 | 5 | 14785 / 5 |
| s-v3-l-b-1-quadros-a | conversa | 1 | 0 | 15035 | 0 | 15035 | 5 | 15035 / 5 |
| s-v4-a-c-1-quadros-a | conversa | 1 | 0 | 36566 | 18145 | 18421 | 102 | 36566 / 102 |
| s-v5-a-b-1-quadros-a | conversa | 1 | 0 | 16230 | 0 | 16230 | 5 | 16230 / 5 |
| s-v5-a-b-1-quadros-b | conversa | 1 | 0 | 16230 | 0 | 16230 | 5 | 16230 / 5 |
| s-v5-a-c-1-quadros-a | conversa | 1 | 0 | 36404 | 18145 | 18259 | 90 | 36404 / 90 |
| s-v5-a-c-1-quadros-b | conversa | 1 | 0 | 36404 | 33116 | 3288 | 100 | 36404 / 100 |
| s-v5-a-j-1-quadros-a | conversa | 1 | 0 | 36651 | 18196 | 18455 | 85 | 36651 / 85 |
| s-v5-a-j-1-quadros-b | conversa | 1 | 0 | 36516 | 18196 | 18320 | 100 | 36516 / 100 |
| s-v5-a-n-1-quadros-a | conversa | 1 | 0 | 14780 | 0 | 14780 | 5 | 14780 / 5 |
| s-v5-a-n-1-quadros-b | conversa | 1 | 0 | 14780 | 0 | 14780 | 5 | 14780 / 5 |
| s-v5-a-o-1-quadros-a | conversa | 1 | 0 | 14780 | 0 | 14780 | 5 | 14780 / 5 |
| s-v5-a-o-1-quadros-b | conversa | 1 | 0 | 14785 | 0 | 14785 | 5 | 14785 / 5 |
| s-v5-a-r-1-quadros-a | conversa | 1 | 0 | 16287 | 0 | 16287 | 5 | 16287 / 5 |
| s-v5-a-r-1-quadros-b | conversa | 1 | 0 | 16292 | 0 | 16292 | 5 | 16292 / 5 |
| s-v5-l-c-1-quadros-a | conversa | 1 | 0 | 16958 | 0 | 16958 | 5 | 16958 / 5 |
| s-v5-l-n-1-quadros-a | conversa | 1 | 0 | 13590 | 0 | 13590 | 5 | 13590 / 5 |
| s-v6-l-c-2-job-ficha-a | conversa | 1 | 0 | 16958 | 0 | 16958 | 5 | 16958 / 5 |
| v3-a-c-1-quadros-a | conversa | 5 | 0 | 321812 | 155159 | 166653 | 347 | 321812 / 347 |
| v3-a-c-1-quadros-a | sondas | 1 | 0 | 21099 | 20783 | 316 | 9 | 21099 / 9 |
| v3-a-n-1-quadros-a | conversa | 23 | 0 | 1301772 | 617056 | 684716 | 1597 | 1301772 / 1597 |
| v3-a-n-1-quadros-a | sondas | 3 | 0 | 53153 | 34951 | 18202 | 26 | 53153 / 26 |
| v3-l-b-1-quadros-a | conversa | 23 | 0 | 1374603 | 704760 | 669843 | 3001 | 1374603 / 3001 |
| v3-l-b-1-quadros-a | sondas | 3 | 0 | 93915 | 86577 | 7338 | 271 | 93915 / 271 |
| v4-a-c-1-quadros-a | conversa | 32 | 0 | 3837456 | 2635933 | 1201523 | 2356 | 3837456 / 2356 |
| v4-a-c-1-quadros-a | sondas | 1 | 0 | 21092 | 20778 | 314 | 9 | 21092 / 9 |
| v5-a-b-1-quadros-a | conversa | 53 | 0 | 7916401 | 6391989 | 1524412 | 3911 | 7916401 / 3911 |
| v5-a-b-1-quadros-a | sondas | 3 | 0 | 178307 | 177358 | 949 | 50 | 178307 / 50 |
| v5-a-b-1-quadros-b | conversa | 53 | 0 | 7673715 | 6163633 | 1510082 | 3765 | 7673715 / 3765 |
| v5-a-b-1-quadros-b | sondas | 3 | 0 | 178234 | 177291 | 943 | 61 | 178234 / 61 |
| v5-a-c-1-quadros-a | conversa | 53 | 0 | 8284577 | 6487394 | 1797183 | 3906 | 8284577 / 3906 |
| v5-a-c-1-quadros-a | sondas | 3 | 0 | 519981 | 518268 | 1713 | 206 | 519981 / 206 |
| v5-a-c-1-quadros-b | conversa | 53 | 0 | 8209184 | 6410745 | 1798439 | 3890 | 8209184 / 3890 |
| v5-a-c-1-quadros-b | sondas | 3 | 0 | 520482 | 518791 | 1691 | 241 | 520482 / 241 |
| v5-a-j-1-quadros-a | conversa | 53 | 0 | 8500496 | 6601674 | 1898822 | 3970 | 8500496 / 3970 |
| v5-a-j-1-quadros-a | sondas | 3 | 0 | 387542 | 386219 | 1323 | 158 | 387542 / 158 |
| v5-a-j-1-quadros-b | conversa | 53 | 0 | 8314082 | 6345956 | 1968126 | 3910 | 8314082 / 3910 |
| v5-a-j-1-quadros-b | sondas | 3 | 0 | 153899 | 102114 | 51785 | 69 | 153899 / 69 |
| v5-a-n-1-quadros-a | conversa | 53 | 0 | 7515243 | 6009183 | 1506060 | 3861 | 7515243 / 3861 |
| v5-a-n-1-quadros-a | sondas | 3 | 0 | 170647 | 169797 | 850 | 26 | 170647 / 26 |
| v5-a-n-1-quadros-b | conversa | 53 | 0 | 7439968 | 5933859 | 1506109 | 3793 | 7439968 / 3793 |
| v5-a-n-1-quadros-b | sondas | 3 | 0 | 170660 | 169804 | 856 | 26 | 170660 / 26 |
| v5-a-o-1-quadros-a | conversa | 53 | 0 | 7520870 | 6013364 | 1507506 | 3875 | 7520870 / 3875 |
| v5-a-o-1-quadros-a | sondas | 3 | 0 | 171641 | 169897 | 1744 | 26 | 171641 / 26 |
| v5-a-o-1-quadros-b | conversa | 53 | 0 | 7444190 | 5937016 | 1507174 | 3807 | 7444190 / 3807 |
| v5-a-o-1-quadros-b | sondas | 3 | 0 | 171650 | 169900 | 1750 | 26 | 171650 / 26 |
| v5-a-r-1-quadros-a | conversa | 53 | 0 | 8132920 | 6410672 | 1722248 | 3939 | 8132920 / 3939 |
| v5-a-r-1-quadros-a | sondas | 3 | 0 | 225343 | 224388 | 955 | 58 | 225343 / 58 |
| v5-a-r-1-quadros-b | conversa | 53 | 0 | 8021515 | 6300582 | 1720933 | 3904 | 8021515 / 3904 |
| v5-a-r-1-quadros-b | sondas | 3 | 0 | 225194 | 224245 | 949 | 57 | 225194 / 57 |
| v5-l-c-1-quadros-a | conversa | 53 | 0 | 8163633 | 6365026 | 1798607 | 6816 | 8163633 / 6816 |
| v5-l-c-1-quadros-a | sondas | 3 | 0 | 237470 | 194520 | 42950 | 294 | 237470 / 294 |
| v5-l-n-1-quadros-a | conversa | 53 | 0 | 7325652 | 5845778 | 1479874 | 3942 | 7325652 / 3942 |
| v5-l-n-1-quadros-a | sondas | 3 | 0 | 167318 | 166462 | 856 | 275 | 167318 / 275 |
| v6-l-c-2-job-ficha-a | conversa | 5 | 0 | 256630 | 218537 | 38093 | 1301 | 256630 / 1301 |

### Memória e custo

| Rastro | Cabeçalhos / leituras / caderno | Lista / aviso / abertura de trabalhos | Notas E / S | Rótulos E / S | Rodadas estimadas | Total | Com sondas |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a-b-1-beam-06 | 0 / 714 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 49913 | 49913 |
| a-b-1-beam-06-cf | 0 / 716 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 49933 | 49933 |
| a-b-1-importacao-a | 0 / 350 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 112352 | 112352 |
| a-b-1-importacao-b | 0 / 348 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 112363 | 112363 |
| a-b-1-lme-02 | 0 / 575 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 49813 | 49813 |
| a-b-1-lme-02-cf | 0 / 575 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 49852 | 49852 |
| a-c-1-beam-06 | 0 / 1073 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 56208 | 56208 |
| a-c-1-beam-06-cf | 0 / 716 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 55686 | 55686 |
| a-c-1-importacao-a | 801 / 269 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 112708 | 112708 |
| a-c-1-importacao-b | 801 / 343 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 115360 | 115360 |
| a-c-1-job-ficha-a | 1130 / 1849 / 8 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 278774 | 278774 |
| a-c-1-job-ficha-b | 1357 / 1879 / 160 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 319716 | 319716 |
| a-c-1-lme-02 | 0 / 571 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 55552 | 55552 |
| a-c-1-lme-02-cf | 0 / 571 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 55598 | 55598 |
| a-c-1-quadros-a | 1197 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| a-c-1-revisao-a | 1200 / 0 / 343 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 171134 | 171134 |
| a-c-1-revisao-b | 1200 / 0 / 331 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 171268 | 171268 |
| a-j-1-job-ficha-a | 3422 / 4556 / 0 | 600 / 1190 / 2946 | 0 / 0 | 0 / 0 | 0 | 404545 | 404545 |
| a-j-1-job-ficha-b | 3125 / 4554 / 0 | 468 / 1121 / 3479 | 0 / 0 | 0 / 0 | 0 | 339241 | 339241 |
| a-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1257059 | 1310789 |
| a-r-1-revisao-a | 416 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 134278 | 134278 |
| a-r-1-revisao-b | 416 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 117472 | 117472 |
| ajuste-1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 55326 | 69454 |
| ajuste-2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 87745 | 104302 |
| ajuste-3 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 94065 | 112125 |
| ajuste-4 | 1236 / 4174 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 282524 | 303590 |
| ajuste-5 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 147629 | 164180 |
| cal1-cheio | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 12196131 | 13258693 |
| cal1-nativo | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1227675 | 1360498 |
| cal1-oraculo | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1262160 | 1324718 |
| cal2-oraculo | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1202677 | 1253661 |
| curta-neutra-b-1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16211 | 16211 |
| curta-neutra-b-2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16206 | 16206 |
| curta-neutra-c-1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 18124 | 18124 |
| curta-neutra-c-2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 18124 | 18124 |
| curta-neutra-j-1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 18180 | 18180 |
| curta-neutra-j-2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 18175 | 18175 |
| curta-neutra-n-1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14761 | 14761 |
| curta-neutra-n-2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14761 | 14761 |
| curta-neutra-r-1 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16273 | 16273 |
| curta-neutra-r-2 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16263 | 16263 |
| curta-selo | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 120 | 0 / 0 | 0 | 23723 | 23723 |
| dest-l-b-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| dest-l-b-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| dest-l-c-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| dest-l-c-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| dest-l-r-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| dest-l-r-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| h-c-1-job-ficha-a | 1286 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| h-c-1-job-ficha-b | 1078 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| h-j-1-job-ficha-a | 3707 / 1396 / 0 | 600 / 1345 / 1396 | 0 / 0 | 0 / 0 | 0 | — | — |
| h-j-1-job-ficha-b | 3354 / 660 / 0 | 417 / 1273 / 660 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-b-1-beam-01 | 0 / 2178 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 48008 | 48008 |
| l-b-1-beam-02 | 0 / 3639 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 83051 | 83051 |
| l-b-1-beam-03 | 0 / 3457 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 66190 | 66190 |
| l-b-1-beam-04 | 0 / 4759 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 103987 | 103987 |
| l-b-1-beam-05 | 0 / 311 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 30481 | 30481 |
| l-b-1-beam-06 | 0 / 879 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 46366 | 46366 |
| l-b-1-beam-06-cf | 0 / 879 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 46423 | 46423 |
| l-b-1-beam-07 | 0 / 784 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 46290 | 46290 |
| l-b-1-beam-08 | 0 / 8148 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 128059 | 128059 |
| l-b-1-job-ficha-a | 0 / 1278 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 280008 | 280008 |
| l-b-1-job-ficha-b | 0 / 1768 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 266224 | 266224 |
| l-b-1-job-mosaico-a | 0 / 617 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 229045 | 229045 |
| l-b-1-job-mosaico-b | 0 / 858 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 196894 | 196894 |
| l-b-1-lme-01 | 0 / 481 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 45987 | 45987 |
| l-b-1-lme-02 | 0 / 171 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 30419 | 30419 |
| l-b-1-lme-02-cf | 0 / 172 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 30425 | 30425 |
| l-b-1-lme-03 | 0 / 1359 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 78605 | 78605 |
| l-b-1-lme-04 | 0 / 1165 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 46537 | 46537 |
| l-b-1-lme-05 | 0 / 1014 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 31099 | 31099 |
| l-b-1-lme-06 | 0 / 1958 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 47998 | 47998 |
| l-b-1-lme-07 | 0 / 7878 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 107524 | 107524 |
| l-b-1-lme-08 | 0 / 103 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 30373 | 30373 |
| l-b-1-perda-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 107591 | 107591 |
| l-b-1-perda-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 107575 | 107575 |
| l-b-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-b-1-quadros-b | 0 / 361 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1355314 | 1449507 |
| l-b-1-reserva | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 76833 | 76833 |
| l-b-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-b-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-b-2-quadros-a | 0 / 4480 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1396946 | 1490732 |
| l-b-2-quadros-b | 0 / 4567 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1374078 | 1468619 |
| l-c-1-beam-01 | 0 / 3092 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 54541 | 54541 |
| l-c-1-beam-02 | 0 / 2846 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 74541 | 74541 |
| l-c-1-beam-03 | 0 / 5210 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 94823 | 94823 |
| l-c-1-beam-04 | 0 / 5687 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 138593 | 138593 |
| l-c-1-beam-05 | 0 / 311 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34289 | 34289 |
| l-c-1-beam-06 | 0 / 251 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34321 | 34321 |
| l-c-1-beam-06-cf | 0 / 252 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34350 | 34350 |
| l-c-1-beam-07 | 0 / 783 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 52006 | 52006 |
| l-c-1-beam-08 | 0 / 4782 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 94541 | 94541 |
| l-c-1-job-ditado | 0 / 974 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 108876 | 108876 |
| l-c-1-job-ficha-a | 1126 / 126 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 238097 | 238097 |
| l-c-1-job-ficha-b | 1072 / 1390 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 279326 | 279326 |
| l-c-1-job-mosaico-a | 1130 / 671 / 13 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 315296 | 315296 |
| l-c-1-job-mosaico-b | 1018 / 1498 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 261583 | 261583 |
| l-c-1-job-semanas | 553 / 0 / 0 | 0 / 0 / 0 | 7448 / 273 | 0 / 0 | 0 | 60906 | 60906 |
| l-c-1-lme-01 | 0 / 85 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34162 | 34162 |
| l-c-1-lme-02 | 0 / 801 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 52011 | 52011 |
| l-c-1-lme-02-cf | 0 / 803 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 52065 | 52065 |
| l-c-1-lme-03 | 0 / 2968 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 72067 | 72067 |
| l-c-1-lme-04 | 0 / 296 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 51578 | 51578 |
| l-c-1-lme-05 | 0 / 1014 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34900 | 34900 |
| l-c-1-lme-06 | 0 / 594 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34517 | 34517 |
| l-c-1-lme-07 | 0 / 3244 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 92160 | 92160 |
| l-c-1-lme-08 | 0 / 103 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 34210 | 34210 |
| l-c-1-perda-a | 1029 / 0 / 0 | 0 / 0 / 0 | 13376 / 100 | 0 / 0 | 0 | 137009 | 137009 |
| l-c-1-perda-b | 1049 / 0 / 0 | 0 / 0 / 0 | 13376 / 220 | 0 / 0 | 0 | 136727 | 136727 |
| l-c-1-quadros-a | 11593 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-c-1-reserva | 745 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 70084 | 70084 |
| l-c-1-troca-a | 1139 / 0 / 15 | 0 / 0 / 0 | 13376 / 140 | 0 / 0 | 0 | — | — |
| l-c-1-troca-b | 1118 / 0 / 0 | 0 / 0 / 0 | 16034 / 154 | 0 / 0 | 1 | — | — |
| l-c-2-job-ficha-b | 1072 / 1437 / 13 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 282282 | 282282 |
| l-f-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585081 | 14751744 |
| l-f-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13010022 | 14176673 |
| l-j-1-job-ditado | 551 / 660 / 0 | 168 / 0 / 660 | 0 / 0 | 0 / 0 | 0 | 54695 | 54695 |
| l-j-1-job-ficha-a | 3658 / 2918 / 0 | 732 / 1190 / 2918 | 0 / 0 | 0 / 0 | 0 | 338349 | 338349 |
| l-j-1-job-ficha-b | 3081 / 2775 / 0 | 468 / 1121 / 2775 | 0 / 0 | 0 / 0 | 0 | 276531 | 276531 |
| l-j-1-job-mosaico-a | 3174 / 2925 / 0 | 600 / 979 / 2925 | 0 / 0 | 0 / 0 | 0 | 294063 | 294063 |
| l-j-1-job-mosaico-b | 2978 / 2937 / 0 | 519 / 916 / 2937 | 0 / 0 | 0 / 0 | 0 | 294451 | 294451 |
| l-j-1-job-semanas | 898 / 1171 / 0 | 155 / 198 / 1171 | 7448 / 287 | 7010 / 362 | 0 | 90470 | 90470 |
| l-j-1-quadros-a | 9389 / 0 / 0 | 1365 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-j-2-job-ficha-a | 2789 / 2877 / 0 | 336 / 1055 / 2640 | 0 / 0 | 0 / 0 | 0 | 253361 | 253361 |
| l-j-2-job-ficha-b | 3382 / 2922 / 0 | 600 / 1190 / 2922 | 0 / 0 | 0 / 0 | 0 | 295257 | 295257 |
| l-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1302837 | 1393572 |
| l-n-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1238557 | 1288479 |
| l-n-1-reserva | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 55637 | 55637 |
| l-n-2-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1248100 | 1338163 |
| l-n-2-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1304160 | 1354024 |
| l-n-p-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-o-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1256399 | 1306876 |
| l-o-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1237947 | 1288791 |
| l-r-1-perda-a | 416 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 108783 | 108783 |
| l-r-1-perda-b | 416 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 108742 | 108742 |
| l-r-1-quadros-a | 15945 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-r-1-troca-a | 411 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| l-r-1-troca-b | 411 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| s-a-b-1-beam-06 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16281 | 16281 |
| s-a-b-1-beam-06-cf | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16291 | 16291 |
| s-a-b-1-importacao-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16220 | 16220 |
| s-a-b-1-importacao-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16225 | 16225 |
| s-a-b-1-lme-02 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16276 | 16276 |
| s-a-b-1-lme-02-cf | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16286 | 16286 |
| s-a-c-1-beam-06 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 146 | 0 / 0 | 0 | 25021 | 25021 |
| s-a-c-1-beam-06-cf | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 121 | 0 / 0 | 0 | 24999 | 24999 |
| s-a-c-1-importacao-a | 0 / 0 / 252 | 0 / 0 / 0 | 6785 / 8 | 0 / 0 | 0 | 43299 | 43299 |
| s-a-c-1-importacao-b | 0 / 0 / 248 | 0 / 0 / 0 | 6784 / 23 | 0 / 0 | 0 | 43263 | 43263 |
| s-a-c-1-job-ficha-a | 0 / 0 / 254 | 0 / 0 / 0 | 6786 / 28 | 0 / 0 | 0 | 43443 | 43443 |
| s-a-c-1-job-ficha-b | 0 / 0 / 175 | 0 / 0 / 0 | 6760 / 8 | 0 / 0 | 0 | 43345 | 43345 |
| s-a-c-1-lme-02 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 112 | 0 / 0 | 0 | 24995 | 24995 |
| s-a-c-1-lme-02-cf | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 255 | 0 / 0 | 0 | 25133 | 25133 |
| s-a-c-1-quadros-a | 0 / 0 / 253 | 0 / 0 / 0 | 6787 / 28 | 0 / 0 | 0 | 43477 | 43477 |
| s-a-c-1-revisao-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 132 | 0 / 0 | 0 | 24968 | 24968 |
| s-a-c-1-revisao-b | 0 / 0 / 159 | 0 / 0 / 0 | 6757 / 8 | 0 / 0 | 0 | 43295 | 43295 |
| s-a-j-1-job-ficha-a | 0 / 0 / 252 | 0 / 0 / 0 | 6786 / 28 | 0 / 0 | 0 | 43563 | 43563 |
| s-a-j-1-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 116 | 0 / 0 | 0 | 25014 | 25014 |
| s-a-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14780 | 14780 |
| s-a-r-1-revisao-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16282 | 16282 |
| s-a-r-1-revisao-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16282 | 16282 |
| s-cal1-nativo | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13565 | 13565 |
| s-cal1-oraculo | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13570 | 13570 |
| s-cal2-oraculo | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13575 | 13575 |
| s-cheio | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13555 | 13555 |
| s-h-c-1-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 1110 / 889 | 0 / 0 | 0 | — | — |
| s-h-c-1-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 1108 / 1330 | 0 / 0 | 0 | — | — |
| s-h-j-1-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 1108 / 2555 | 0 / 0 | 0 | — | — |
| s-h-j-1-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 1108 / 828 | 0 / 0 | 0 | — | — |
| s-l-b-1-beam-01 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15086 | 15086 |
| s-l-b-1-beam-02 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15086 | 15086 |
| s-l-b-1-beam-03 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-beam-04 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15081 | 15081 |
| s-l-b-1-beam-05 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-beam-06 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15096 | 15096 |
| s-l-b-1-beam-06-cf | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15106 | 15106 |
| s-l-b-1-beam-07 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15086 | 15086 |
| s-l-b-1-beam-08 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-l-b-1-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-l-b-1-job-mosaico-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15045 | 15045 |
| s-l-b-1-job-mosaico-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15045 | 15045 |
| s-l-b-1-lme-01 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-lme-02 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15096 | 15096 |
| s-l-b-1-lme-02-cf | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15101 | 15101 |
| s-l-b-1-lme-03 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15086 | 15086 |
| s-l-b-1-lme-04 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15096 | 15096 |
| s-l-b-1-lme-05 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-lme-06 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-lme-07 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15086 | 15086 |
| s-l-b-1-lme-08 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15091 | 15091 |
| s-l-b-1-perda-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-l-b-1-perda-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15030 | 15030 |
| s-l-b-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15030 | 15030 |
| s-l-b-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15030 | 15030 |
| s-l-b-1-reserva | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15030 | 15030 |
| s-l-b-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15035 | 15035 |
| s-l-b-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-l-b-2-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-l-b-2-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-l-c-1-beam-01 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 118 | 0 / 0 | 0 | 23787 | 23787 |
| s-l-c-1-beam-02 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 154 | 0 / 0 | 0 | 23823 | 23823 |
| s-l-c-1-beam-03 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 156 | 0 / 0 | 0 | 23825 | 23825 |
| s-l-c-1-beam-04 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 117 | 0 / 0 | 0 | 23786 | 23786 |
| s-l-c-1-beam-05 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23748 | 23748 |
| s-l-c-1-beam-06 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23748 | 23748 |
| s-l-c-1-beam-06-cf | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 151 | 0 / 0 | 0 | 23835 | 23835 |
| s-l-c-1-beam-07 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 124 | 0 / 0 | 0 | 23803 | 23803 |
| s-l-c-1-beam-08 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 111 | 0 / 0 | 0 | 23780 | 23780 |
| s-l-c-1-job-ditado | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 84 | 0 / 0 | 0 | 23712 | 23712 |
| s-l-c-1-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 141 | 0 / 0 | 0 | 23764 | 23764 |
| s-l-c-1-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23702 | 23702 |
| s-l-c-1-job-mosaico-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23702 | 23702 |
| s-l-c-1-job-mosaico-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 112 | 0 / 0 | 0 | 23740 | 23740 |
| s-l-c-1-job-semanas | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 133 | 0 / 0 | 0 | 23751 | 23751 |
| s-l-c-1-lme-01 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23748 | 23748 |
| s-l-c-1-lme-02 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23748 | 23748 |
| s-l-c-1-lme-02-cf | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 141 | 0 / 0 | 0 | 23820 | 23820 |
| s-l-c-1-lme-03 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 143 | 0 / 0 | 0 | 23812 | 23812 |
| s-l-c-1-lme-04 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 112 | 0 / 0 | 0 | 23786 | 23786 |
| s-l-c-1-lme-05 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 117 | 0 / 0 | 0 | 23786 | 23786 |
| s-l-c-1-lme-06 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23748 | 23748 |
| s-l-c-1-lme-07 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23753 | 23753 |
| s-l-c-1-lme-08 | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 104 | 0 / 0 | 0 | 23778 | 23778 |
| s-l-c-1-perda-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 121 | 0 / 0 | 0 | 23734 | 23734 |
| s-l-c-1-perda-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 131 | 0 / 0 | 0 | 23739 | 23739 |
| s-l-c-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 117 | 0 / 0 | 0 | 23740 | 23740 |
| s-l-c-1-reserva | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 151 | 0 / 0 | 0 | 23769 | 23769 |
| s-l-c-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 112 | 0 / 0 | 0 | 23730 | 23730 |
| s-l-c-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 112 | 0 / 0 | 0 | 23730 | 23730 |
| s-l-c-2-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 9329 / 169 | 0 / 0 | 1 | 26451 | 26451 |
| s-l-c-2-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 128 | 0 / 0 | 0 | 23751 | 23751 |
| s-l-f-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13590 | 13590 |
| s-l-f-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585 | 13585 |
| s-l-j-1-job-ditado | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23758 | 23758 |
| s-l-j-1-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 111 | 0 / 0 | 0 | 23785 | 23785 |
| s-l-j-1-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 111 | 0 / 0 | 0 | 23790 | 23790 |
| s-l-j-1-job-mosaico-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 136 | 0 / 0 | 0 | 23820 | 23820 |
| s-l-j-1-job-mosaico-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 128 | 0 / 0 | 0 | 23807 | 23807 |
| s-l-j-1-job-semanas | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 126 | 0 / 0 | 0 | 23805 | 23805 |
| s-l-j-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 180 | 0 / 0 | 0 | 23869 | 23869 |
| s-l-j-2-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 79 | 0 / 0 | 0 | 23758 | 23758 |
| s-l-j-2-job-ficha-b | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 85 | 0 / 0 | 0 | 23764 | 23764 |
| s-l-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585 | 13585 |
| s-l-n-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13590 | 13590 |
| s-l-n-1-reserva | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585 | 13585 |
| s-l-n-2-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585 | 13585 |
| s-l-n-2-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13580 | 13580 |
| s-l-n-p-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585 | 13585 |
| s-l-o-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13590 | 13590 |
| s-l-o-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13585 | 13585 |
| s-l-r-1-perda-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15092 | 15092 |
| s-l-r-1-perda-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15092 | 15092 |
| s-l-r-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15097 | 15097 |
| s-l-r-1-troca-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15102 | 15102 |
| s-l-r-1-troca-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15097 | 15097 |
| s-v3-a-c-1-quadros-a | 0 / 0 / 253 | 0 / 0 / 0 | 6787 / 26 | 0 / 0 | 0 | 43317 | 43317 |
| s-v3-a-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14790 | 14790 |
| s-v3-l-b-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 15040 | 15040 |
| s-v4-a-c-1-quadros-a | 0 / 0 / 253 | 0 / 0 / 0 | 6787 / 25 | 0 / 0 | 0 | 43480 | 43480 |
| s-v5-a-b-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16235 | 16235 |
| s-v5-a-b-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16235 | 16235 |
| s-v5-a-c-1-quadros-a | 0 / 0 / 223 | 0 / 0 / 0 | 6777 / 20 | 0 / 0 | 0 | 43291 | 43291 |
| s-v5-a-c-1-quadros-b | 0 / 0 / 253 | 0 / 0 / 0 | 6787 / 27 | 0 / 0 | 0 | 43318 | 43318 |
| s-v5-a-j-1-quadros-a | 0 / 0 / 255 | 0 / 0 / 0 | 6787 / 27 | 0 / 0 | 0 | 43550 | 43550 |
| s-v5-a-j-1-quadros-b | 0 / 0 / 253 | 0 / 0 / 0 | 6787 / 30 | 0 / 0 | 0 | 43433 | 43433 |
| s-v5-a-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14785 | 14785 |
| s-v5-a-n-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14785 | 14785 |
| s-v5-a-o-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14785 | 14785 |
| s-v5-a-o-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 14790 | 14790 |
| s-v5-a-r-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16292 | 16292 |
| s-v5-a-r-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 16297 | 16297 |
| s-v5-l-c-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 119 | 0 / 0 | 0 | 23752 | 23752 |
| s-v5-l-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 13595 | 13595 |
| s-v6-l-c-2-job-ficha-a | 0 / 0 / 0 | 0 / 0 / 0 | 6670 / 153 | 0 / 0 | 0 | 23786 | 23786 |
| v3-a-c-1-quadros-a | 4458 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| v3-a-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1303369 | 1356548 |
| v3-l-b-1-quadros-a | 0 / 463 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 1377604 | 1471790 |
| v4-a-c-1-quadros-a | 26558 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | — | — |
| v5-a-b-1-quadros-a | 0 / 4548 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7920312 | 8098669 |
| v5-a-b-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7677480 | 7855775 |
| v5-a-c-1-quadros-a | 28623 / 4191 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 8288483 | 8808670 |
| v5-a-c-1-quadros-b | 28623 / 4465 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 8213074 | 8733797 |
| v5-a-j-1-quadros-a | 38000 / 5465 / 0 | 7584 / 0 / 1004 | 0 / 0 | 0 / 0 | 0 | 8504466 | 8892166 |
| v5-a-j-1-quadros-b | 40794 / 3655 / 0 | 8035 / 553 / 3655 | 0 / 0 | 0 / 0 | 0 | 8317992 | 8471960 |
| v5-a-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7519104 | 7689777 |
| v5-a-n-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7443761 | 7614447 |
| v5-a-o-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7524745 | 7696412 |
| v5-a-o-1-quadros-b | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7447997 | 7619673 |
| v5-a-r-1-quadros-a | 21104 / 4195 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 8136859 | 8362260 |
| v5-a-r-1-quadros-b | 21104 / 4201 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 8025419 | 8250670 |
| v5-l-c-1-quadros-a | 28623 / 377 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 8170449 | 8408213 |
| v5-l-n-1-quadros-a | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 7329594 | 7497187 |
| v6-l-c-2-job-ficha-a | 1108 / 567 / 0 | 0 / 0 / 0 | 0 / 0 | 0 / 0 | 0 | 257931 | 257931 |

As duas primeiras colunas de memória são estimativas dentro da conversa. Os trabalhos já contam nos cabeçalhos e nas leituras. Somam-se apenas as entradas e saídas externas de notas e rótulos. O cache dessas requisições é desconhecido.

### Compactações

| Rastro | Principal | Medidas | Queda ≥ 50% | Queda mínima | Janela | Crescimento líquido | Janelas | Sondas | Sem localização |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a-b-1-beam-06 | 0 | 0 | 0 | — | 258400 | 606 | 0.00 | 0 | 0 |
| a-b-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 607 | 0.00 | 0 | 0 |
| a-b-1-importacao-a | 0 | 0 | 0 | — | 258400 | 2154 | 0.01 | 0 | 0 |
| a-b-1-importacao-b | 0 | 0 | 0 | — | 258400 | 2157 | 0.01 | 0 | 0 |
| a-b-1-lme-02 | 0 | 0 | 0 | — | 258400 | 545 | 0.00 | 0 | 0 |
| a-b-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 545 | 0.00 | 0 | 0 |
| a-c-1-beam-06 | 0 | 0 | 0 | — | 258400 | 885 | 0.00 | 0 | 0 |
| a-c-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 606 | 0.00 | 0 | 0 |
| a-c-1-importacao-a | 0 | 0 | 0 | — | 258400 | 2054 | 0.01 | 0 | 0 |
| a-c-1-importacao-b | 0 | 0 | 0 | — | 258400 | 2742 | 0.01 | 0 | 0 |
| a-c-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-c-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-c-1-lme-02 | 0 | 0 | 0 | — | 258400 | 545 | 0.00 | 0 | 0 |
| a-c-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 546 | 0.00 | 0 | 0 |
| a-c-1-quadros-a | 2 | 2 | 1 | 49.03% | 47500 | — | — | 0 | 0 |
| a-c-1-revisao-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-c-1-revisao-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-j-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-j-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-n-1-quadros-a | 20 | 20 | 20 | 50.81% | 47500 | 443377 | 9.33 | 0 | 0 |
| a-r-1-revisao-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| a-r-1-revisao-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| ajuste-1 | 0 | 0 | 0 | — | 43700 | 197 | 0.00 | 0 | 0 |
| ajuste-2 | 1 | 1 | 1 | 60.47% | 43700 | 27406 | 0.63 | 0 | 0 |
| ajuste-3 | 1 | 1 | 1 | 58.57% | 47500 | 27674 | 0.58 | 0 | 0 |
| ajuste-4 | 2 | 2 | 2 | 56.01% | 58900 | 65173 | 1.11 | 0 | 0 |
| ajuste-5 | 2 | 2 | 2 | 61.30% | 51300 | 56294 | 1.10 | 0 | 0 |
| cal1-cheio | 0 | 0 | 0 | — | 807500 | 503032 | 0.62 | 0 | 0 |
| cal1-nativo | 21 | 21 | 21 | 54.72% | 47500 | 484989 | 10.21 | 0 | 0 |
| cal1-oraculo | 21 | 21 | 21 | 54.60% | 47500 | 482890 | 10.17 | 0 | 0 |
| cal2-oraculo | 20 | 20 | 20 | 54.56% | 47500 | 462637 | 9.74 | 0 | 0 |
| curta-neutra-b-1 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-b-2 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-c-1 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-c-2 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-j-1 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-j-2 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-n-1 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-n-2 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-r-1 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-neutra-r-2 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| curta-selo | 0 | 0 | 0 | — | 43700 | 0 | 0.00 | 0 | 0 |
| dest-l-b-1-troca-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| dest-l-b-1-troca-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| dest-l-c-1-troca-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| dest-l-c-1-troca-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| dest-l-r-1-troca-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| dest-l-r-1-troca-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| h-c-1-job-ficha-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| h-c-1-job-ficha-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| h-j-1-job-ficha-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| h-j-1-job-ficha-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| l-b-1-beam-01 | 0 | 0 | 0 | — | 258400 | 1838 | 0.01 | 0 | 0 |
| l-b-1-beam-02 | 0 | 0 | 0 | — | 258400 | 3181 | 0.01 | 0 | 0 |
| l-b-1-beam-03 | 0 | 0 | 0 | — | 258400 | 3119 | 0.01 | 0 | 0 |
| l-b-1-beam-04 | 0 | 0 | 0 | — | 258400 | 4736 | 0.02 | 0 | 0 |
| l-b-1-beam-05 | 0 | 0 | 0 | — | 258400 | 243 | 0.00 | 0 | 0 |
| l-b-1-beam-06 | 0 | 0 | 0 | — | 258400 | 761 | 0.00 | 0 | 0 |
| l-b-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 772 | 0.00 | 0 | 0 |
| l-b-1-beam-07 | 0 | 0 | 0 | — | 258400 | 703 | 0.00 | 0 | 0 |
| l-b-1-beam-08 | 0 | 0 | 0 | — | 258400 | 7765 | 0.03 | 0 | 0 |
| l-b-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-job-mosaico-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-job-mosaico-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-lme-01 | 0 | 0 | 0 | — | 258400 | 526 | 0.00 | 0 | 0 |
| l-b-1-lme-02 | 0 | 0 | 0 | — | 258400 | 149 | 0.00 | 0 | 0 |
| l-b-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 149 | 0.00 | 0 | 0 |
| l-b-1-lme-03 | 0 | 0 | 0 | — | 258400 | 1357 | 0.01 | 0 | 0 |
| l-b-1-lme-04 | 0 | 0 | 0 | — | 258400 | 1031 | 0.00 | 0 | 0 |
| l-b-1-lme-05 | 0 | 0 | 0 | — | 258400 | 853 | 0.00 | 0 | 0 |
| l-b-1-lme-06 | 0 | 0 | 0 | — | 258400 | 1496 | 0.01 | 0 | 0 |
| l-b-1-lme-07 | 0 | 0 | 0 | — | 258400 | 6340 | 0.02 | 0 | 0 |
| l-b-1-lme-08 | 0 | 0 | 0 | — | 258400 | 127 | 0.00 | 0 | 0 |
| l-b-1-perda-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-perda-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-quadros-a | 0 | 0 | 0 | — | 47500 | — | — | 0 | 0 |
| l-b-1-quadros-b | 20 | 20 | 20 | 55.73% | 51300 | 523066 | 10.20 | 0 | 0 |
| l-b-1-reserva | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-b-1-troca-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| l-b-1-troca-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| l-b-2-quadros-a | 20 | 20 | 20 | 55.86% | 51300 | 530166 | 10.33 | 0 | 0 |
| l-b-2-quadros-b | 20 | 20 | 20 | 55.47% | 51300 | 530698 | 10.34 | 0 | 0 |
| l-c-1-beam-01 | 0 | 0 | 0 | — | 258400 | 2590 | 0.01 | 0 | 0 |
| l-c-1-beam-02 | 0 | 0 | 0 | — | 258400 | 2411 | 0.01 | 0 | 0 |
| l-c-1-beam-03 | 0 | 0 | 0 | — | 258400 | 4433 | 0.02 | 0 | 0 |
| l-c-1-beam-04 | 0 | 0 | 0 | — | 258400 | 5793 | 0.02 | 0 | 0 |
| l-c-1-beam-05 | 0 | 0 | 0 | — | 258400 | 243 | 0.00 | 0 | 0 |
| l-c-1-beam-06 | 0 | 0 | 0 | — | 258400 | 237 | 0.00 | 0 | 0 |
| l-c-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 254 | 0.00 | 0 | 0 |
| l-c-1-beam-07 | 0 | 0 | 0 | — | 258400 | 692 | 0.00 | 0 | 0 |
| l-c-1-beam-08 | 0 | 0 | 0 | — | 258400 | 4458 | 0.02 | 0 | 0 |
| l-c-1-job-ditado | 0 | 0 | 0 | — | 258400 | 1548 | 0.01 | 0 | 0 |
| l-c-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-job-mosaico-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-job-mosaico-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-job-semanas | 0 | 0 | 0 | — | 258400 | 181 | 0.00 | 0 | 0 |
| l-c-1-lme-01 | 0 | 0 | 0 | — | 258400 | 114 | 0.00 | 0 | 0 |
| l-c-1-lme-02 | 0 | 0 | 0 | — | 258400 | 745 | 0.00 | 0 | 0 |
| l-c-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 766 | 0.00 | 0 | 0 |
| l-c-1-lme-03 | 0 | 0 | 0 | — | 258400 | 2536 | 0.01 | 0 | 0 |
| l-c-1-lme-04 | 0 | 0 | 0 | — | 258400 | 345 | 0.00 | 0 | 0 |
| l-c-1-lme-05 | 0 | 0 | 0 | — | 258400 | 844 | 0.00 | 0 | 0 |
| l-c-1-lme-06 | 0 | 0 | 0 | — | 258400 | 451 | 0.00 | 0 | 0 |
| l-c-1-lme-07 | 0 | 0 | 0 | — | 258400 | 2669 | 0.01 | 0 | 0 |
| l-c-1-lme-08 | 0 | 0 | 0 | — | 258400 | 126 | 0.00 | 0 | 0 |
| l-c-1-perda-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-perda-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-quadros-a | 8 | 8 | 7 | 49.08% | 51300 | — | — | 0 | 0 |
| l-c-1-reserva | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-c-1-troca-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| l-c-1-troca-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| l-c-2-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-f-1-quadros-a | 0 | 0 | 0 | — | 807500 | 561141 | 0.69 | 0 | 0 |
| l-f-1-quadros-b | 0 | 0 | 0 | — | 807500 | 561051 | 0.69 | 0 | 0 |
| l-j-1-job-ditado | 0 | 0 | 0 | — | 258400 | 818 | 0.00 | 0 | 0 |
| l-j-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-j-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-j-1-job-mosaico-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-j-1-job-mosaico-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-j-1-job-semanas | 0 | 0 | 0 | — | 258400 | 1299 | 0.01 | 0 | 0 |
| l-j-1-quadros-a | 6 | 6 | 5 | 49.78% | 51300 | — | — | 0 | 0 |
| l-j-2-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-j-2-job-ficha-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-n-1-quadros-a | 20 | 20 | 20 | 57.99% | 51300 | 543501 | 10.59 | 0 | 0 |
| l-n-1-quadros-b | 20 | 20 | 20 | 58.09% | 51300 | 519883 | 10.13 | 0 | 0 |
| l-n-1-reserva | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-n-2-quadros-a | 20 | 20 | 20 | 58.08% | 51300 | 520513 | 10.15 | 0 | 0 |
| l-n-2-quadros-b | 20 | 20 | 20 | 58.07% | 51300 | 543835 | 10.60 | 0 | 0 |
| l-n-p-quadros-a | 0 | 0 | 0 | — | 58900 | — | — | 0 | 0 |
| l-o-1-quadros-a | 20 | 20 | 20 | 58.13% | 51300 | 520194 | 10.14 | 0 | 0 |
| l-o-1-quadros-b | 20 | 20 | 20 | 57.73% | 51300 | 520390 | 10.14 | 0 | 0 |
| l-r-1-perda-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-r-1-perda-b | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |
| l-r-1-quadros-a | 13 | 13 | 12 | 49.59% | 51300 | — | — | 0 | 0 |
| l-r-1-troca-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| l-r-1-troca-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| s-a-b-1-beam-06 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-b-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-b-1-importacao-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-b-1-importacao-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-b-1-lme-02 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-b-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-c-1-beam-06 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-c-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-c-1-importacao-a | 0 | 0 | 0 | — | 258400 | 28 | 0.00 | 0 | 0 |
| s-a-c-1-importacao-b | 0 | 0 | 0 | — | 258400 | 28 | 0.00 | 0 | 0 |
| s-a-c-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | 177 | 0.00 | 0 | 0 |
| s-a-c-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | 119 | 0.00 | 0 | 0 |
| s-a-c-1-lme-02 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-c-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-c-1-quadros-a | 0 | 0 | 0 | — | 47500 | 178 | 0.00 | 0 | 0 |
| s-a-c-1-revisao-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-c-1-revisao-b | 0 | 0 | 0 | — | 258400 | 116 | 0.00 | 0 | 0 |
| s-a-j-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | 177 | 0.00 | 0 | 0 |
| s-a-j-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-n-1-quadros-a | 0 | 0 | 0 | — | 47500 | 0 | 0.00 | 0 | 0 |
| s-a-r-1-revisao-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-a-r-1-revisao-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-cal1-nativo | 0 | 0 | 0 | — | 47500 | 0 | 0.00 | 0 | 0 |
| s-cal1-oraculo | 0 | 0 | 0 | — | 47500 | 0 | 0.00 | 0 | 0 |
| s-cal2-oraculo | 0 | 0 | 0 | — | 47500 | 0 | 0.00 | 0 | 0 |
| s-cheio | 0 | 0 | 0 | — | 807500 | 0 | 0.00 | 0 | 0 |
| s-h-c-1-job-ficha-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| s-h-c-1-job-ficha-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| s-h-j-1-job-ficha-a | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| s-h-j-1-job-ficha-b | 0 | 0 | 0 | — | — | — | — | 0 | 0 |
| s-l-b-1-beam-01 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-02 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-03 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-04 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-05 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-06 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-07 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-beam-08 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-job-mosaico-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-job-mosaico-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-01 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-02 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-03 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-04 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-05 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-06 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-07 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-lme-08 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-perda-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-perda-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-quadros-a | 0 | 0 | 0 | — | 47500 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-quadros-b | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-reserva | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-troca-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-1-troca-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-b-2-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-b-2-quadros-b | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-01 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-02 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-03 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-04 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-05 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-06 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-06-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-07 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-beam-08 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-job-ditado | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-job-mosaico-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-job-mosaico-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-job-semanas | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-01 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-02 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-02-cf | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-03 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-04 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-05 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-06 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-07 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-lme-08 | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-perda-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-perda-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-reserva | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-troca-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-1-troca-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-2-job-ficha-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-c-2-job-ficha-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-f-1-quadros-a | 0 | 0 | 0 | — | 807500 | 0 | 0.00 | 0 | 0 |
| s-l-f-1-quadros-b | 0 | 0 | 0 | — | 807500 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-job-ditado | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-job-ficha-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-job-ficha-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-job-mosaico-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-job-mosaico-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-job-semanas | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-j-2-job-ficha-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-j-2-job-ficha-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-n-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-n-1-quadros-b | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-n-1-reserva | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-n-2-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-n-2-quadros-b | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-n-p-quadros-a | 0 | 0 | 0 | — | 58900 | 0 | 0.00 | 0 | 0 |
| s-l-o-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-o-1-quadros-b | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-r-1-perda-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-r-1-perda-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-r-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-l-r-1-troca-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-l-r-1-troca-b | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| s-v3-a-c-1-quadros-a | 0 | 0 | 0 | — | 51300 | 28 | 0.00 | 0 | 0 |
| s-v3-a-n-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-v3-l-b-1-quadros-a | 0 | 0 | 0 | — | 51300 | 0 | 0.00 | 0 | 0 |
| s-v4-a-c-1-quadros-a | 0 | 0 | 0 | — | 95000 | 178 | 0.00 | 0 | 0 |
| s-v5-a-b-1-quadros-a | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-b-1-quadros-b | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-c-1-quadros-a | 0 | 0 | 0 | — | 133000 | 28 | 0.00 | 0 | 0 |
| s-v5-a-c-1-quadros-b | 0 | 0 | 0 | — | 133000 | 28 | 0.00 | 0 | 0 |
| s-v5-a-j-1-quadros-a | 0 | 0 | 0 | — | 133000 | 178 | 0.00 | 0 | 0 |
| s-v5-a-j-1-quadros-b | 0 | 0 | 0 | — | 133000 | 28 | 0.00 | 0 | 0 |
| s-v5-a-n-1-quadros-a | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-n-1-quadros-b | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-o-1-quadros-a | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-o-1-quadros-b | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-r-1-quadros-a | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-a-r-1-quadros-b | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-l-c-1-quadros-a | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v5-l-n-1-quadros-a | 0 | 0 | 0 | — | 133000 | 0 | 0.00 | 0 | 0 |
| s-v6-l-c-2-job-ficha-a | 0 | 0 | 0 | — | 258400 | 0 | 0.00 | 0 | 0 |
| v3-a-c-1-quadros-a | 4 | 4 | 3 | 49.86% | 51300 | — | — | 0 | 0 |
| v3-a-n-1-quadros-a | 20 | 20 | 20 | 54.42% | 51300 | 499573 | 9.74 | 0 | 0 |
| v3-l-b-1-quadros-a | 20 | 20 | 20 | 55.73% | 51300 | 523144 | 10.20 | 0 | 0 |
| v4-a-c-1-quadros-a | 16 | 16 | 15 | 40.59% | 95000 | — | — | 0 | 0 |
| v5-a-b-1-quadros-a | 12 | 12 | 12 | 80.66% | 133000 | 1364783 | 10.26 | 0 | 0 |
| v5-a-b-1-quadros-b | 12 | 12 | 12 | 80.66% | 133000 | 1363987 | 10.26 | 0 | 0 |
| v5-a-c-1-quadros-a | 16 | 16 | 16 | 55.05% | 133000 | 1435311 | 10.79 | 0 | 0 |
| v5-a-c-1-quadros-b | 16 | 16 | 16 | 55.00% | 133000 | 1435248 | 10.79 | 0 | 0 |
| v5-a-j-1-quadros-a | 17 | 17 | 17 | 52.32% | 133000 | 1456379 | 10.95 | 0 | 0 |
| v5-a-j-1-quadros-b | 18 | 18 | 18 | 52.35% | 133000 | 1467291 | 11.03 | 0 | 0 |
| v5-a-n-1-quadros-a | 12 | 12 | 12 | 82.04% | 133000 | 1359024 | 10.22 | 0 | 0 |
| v5-a-n-1-quadros-b | 12 | 12 | 12 | 82.05% | 133000 | 1358870 | 10.22 | 0 | 0 |
| v5-a-o-1-quadros-a | 12 | 12 | 12 | 82.01% | 133000 | 1359290 | 10.22 | 0 | 0 |
| v5-a-o-1-quadros-b | 12 | 12 | 12 | 82.01% | 133000 | 1359167 | 10.22 | 0 | 0 |
| v5-a-r-1-quadros-a | 15 | 15 | 15 | 67.90% | 133000 | 1429726 | 10.75 | 0 | 0 |
| v5-a-r-1-quadros-b | 15 | 15 | 15 | 67.94% | 133000 | 1429716 | 10.75 | 0 | 0 |
| v5-l-c-1-quadros-a | 16 | 16 | 16 | 56.28% | 133000 | 1453474 | 10.93 | 0 | 0 |
| v5-l-n-1-quadros-a | 12 | 12 | 12 | 83.43% | 133000 | 1370183 | 10.30 | 0 | 0 |
| v6-l-c-2-job-ficha-a | 0 | 0 | 0 | — | 258400 | — | — | 0 | 0 |

A estimativa de crescimento usa o último contexto menos o primeiro observado, mais os tokens removidos em cada compactação, na mesma sessão. Pode incluir instruções repetidas e blocos de memória. Não mede tokens únicos do roteiro.
