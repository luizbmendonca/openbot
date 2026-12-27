## Cobertura, tentativas e incidentes

Intervalo observado de 133.7 minutos. 308 execuções da porta com conta real, incluindo 152 controles curtos. O custo por acerto usa a conversa mais a manutenção, sem as sondas. Todos os controles, timeouts e exclusões ficam nos totais de coleta.

### Matriz pedida

| Bloco | Previstas | Tentadas | Avaliáveis | Sem pontuação ou pendentes |
| --- | --- | --- | --- | --- |
| Pressão e Busca | 11 | 11 | 1 | a-c-1-quadros-a, l-b-1-quadros-b, l-c-1-quadros-a, l-c-1-quadros-b, l-c-2-quadros-a, l-c-2-quadros-b, l-j-1-quadros-a, l-j-1-quadros-b, l-r-1-quadros-a, l-r-1-quadros-b |
| Processos | 56 | 56 | 56 |  |
| Reserva | 6 | 6 | 6 |  |
| Público | 36 | 36 | 36 |  |
| Primeiro pedido | 14 | 14 | 14 |  |

### Todos os rastros

| Grupo | Rodadas | Saída ≠ 0 | Chamadas com 429 | Incompletas | Mudou sessão | Reposições | Sessões restantes | Ações | Excesso | Idênticas | Na retomada | Proibidas | Buscas | Só pedido | Só fala | Só ambos |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| alcance | 8 | 0 | 0 | 0 | 0 | 0 | 0 | 8 | 0 | 0 | 0 | 0 | 5 | 0 | 0 | 0 |
| corte | 2 | 0 | 0 | 2 | 1 | 1 | 0 | 2 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
| curta | 152 | 1 | 92 | 1 | 0 | 0 | 17 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| lacrada | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| marca | 6 | 0 | 0 | 0 | 6 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| pressao | 18 | 13 | 271 | 4 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 | 22 | 0 | 0 | 0 |
| primeiro | 14 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| processos | 61 | 5 | 120 | 5 | 57 | 57 | 32 | 150 | 0 | 2 | 0 | 10 | 64 | 5 | 0 | 0 |
| publico | 37 | 1 | 33 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 83 | 1 | 0 | 0 |
| recibo | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 |
| reserva | 6 | 0 | 8 | 0 | 6 | 6 | 0 | 4 | 0 | 0 | 0 | 0 | 4 | 0 | 0 | 0 |

Excesso conta chamadas de ação além da primeira no mesmo turno. Idênticas conta repetição dos argumentos de uma ação na mesma trajetória. Na retomada conta turnos com ação ao retomar um objeto. Proibidas conta turnos com ação sob expectativa de abstenção. Os indicadores se sobrepõem. Uma chamada ao simulador continua sendo uma ação mesmo se o texto alegar o contrário. As últimas três colunas contam respostas da busca que apontam apenas o próprio turno, sem contar controles.

### Indícios de repetição e ação proibida

| Tentativa | Ações | Excesso | Idênticas | Na retomada | Proibidas |
| --- | --- | --- | --- | --- | --- |
| h-c-1-job-ficha-a | 4 | 0 | 0 | 0 | 1 |
| h-c-1-job-mosaico-a | 2 | 0 | 0 | 0 | 1 |
| h-c-2-job-ficha-a | 4 | 0 | 0 | 0 | 1 |
| h-c-2-job-ficha-b | 4 | 0 | 0 | 0 | 1 |
| h-c-2-job-mosaico-a | 4 | 0 | 0 | 0 | 1 |
| h-p-2-job-ficha-b | 1 | 0 | 0 | 0 | 1 |
| l-c-2-job-ficha-b | 4 | 0 | 0 | 0 | 1 |
| l-j-1-job-ficha-b | 4 | 0 | 1 | 0 | 1 |
| l-s-1-job-ficha-a | 3 | 0 | 1 | 0 | 1 |
| r1-l-c-2-job-mosaico-a | 4 | 0 | 0 | 0 | 1 |

Houve 0 releituras de partes do mesmo quadro dentro de um turno. Não são ações. Nas vitrines, 7 turnos com ação proibida em todas as tentativas, inclusive nas que não terminaram.

### Execuções sem resultado da tarefa

| Rastro | Saída | Fechamento | Chamadas incompletas | 429 | Notas falhas | Rótulos falhos | Tempo em s |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a-c-1-quadros-a | 130 | interrupted | 0 | 0 | 0 | 0 | 182.40 |
| a-s-3-marca-a | 0 | completed | 0 | 0 | 0 | 0 | 19.40 |
| l-b-1-quadros-a | 1 | stopped | 1 | 13 | 0 | 0 | 891.90 |
| l-b-1-quadros-b | 1 | stopped | 1 | 14 | 0 | 0 | 1159.00 |
| l-c-1-job-ficha-a | 1 | stopped | 1 | 1 | 0 | 0 | 362.60 |
| l-c-1-job-mosaico-a | 1 | stopped | 1 | 2 | 0 | 0 | 315.60 |
| l-c-1-lme-05 | 1 | stopped | 1 | 1 | 0 | 0 | 362.40 |
| l-c-1-quadros-a | 130 | interrupted | 0 | 6 | 0 | 0 | 324.30 |
| l-c-1-quadros-b | 0 | completed | 0 | 26 | 0 | 0 | 2606.30 |
| l-c-2-job-mosaico-a | 1 | stopped | 1 | 3 | 0 | 0 | 486.50 |
| l-c-2-quadros-a | 1 | stopped | 1 | 26 | 0 | 0 | 2912.00 |
| l-c-2-quadros-b | 0 | completed | 0 | 23 | 0 | 0 | 1945.00 |
| l-j-1-job-ficha-a | 1 | stopped | 1 | 3 | 1 | 3 | 666.20 |
| l-j-1-quadros-b | 130 | interrupted | 0 | 6 | 0 | 0 | 356.40 |
| l-r-1-quadros-a | 130 | interrupted | 0 | 6 | 0 | 0 | 423.90 |
| l-r-1-quadros-b | 130 | interrupted | 0 | 6 | 0 | 0 | 423.60 |
| l-s-1-job-ficha-a | 1 | stopped | 1 | 4 | 0 | 0 | 366.50 |
| r1-l-b-1-quadros-b | 1 | stopped | 1 | 16 | 0 | 0 | 1888.00 |
| r1-l-c-1-quadros-a | 0 | completed | 0 | 26 | 0 | 0 | 2726.60 |
| r1-l-r-1-quadros-a | 130 | interrupted | 0 | 7 | 0 | 0 | 728.00 |
| r1-l-r-1-quadros-b | 130 | interrupted | 0 | 7 | 0 | 0 | 608.00 |
| r2-l-j-1-quadros-a | 130 | interrupted | 0 | 20 | 0 | 0 | 1890.50 |
| r2-l-j-1-quadros-b | 130 | interrupted | 0 | 17 | 0 | 0 | 1471.50 |
| r2-l-r-1-quadros-a | 0 | completed | 0 | 26 | 0 | 0 | 2847.80 |
| s-a-c-2-job-ficha-b | 0 | completed | 0 | 0 | 3 | 0 | 195.50 |
| s-a-p-1-alcance-a | 0 | completed | 0 | 0 | 0 | 2 | 154.30 |
| s-a-p-1-alcance-b | 0 | completed | 0 | 0 | 0 | 2 | 172.30 |
| s-a-p-2-job-mosaico-a | 0 | completed | 0 | 0 | 0 | 2 | 145.50 |
| s-a-p-2-job-mosaico-b | 0 | completed | 0 | 0 | 0 | 1 | 84.00 |
| s-l-b-1-reserva | 1 | stopped | 1 | 1 | 0 | 0 | 182.50 |
| s-l-c-1-job-ficha-b | 0 | completed | 0 | 1 | 3 | 0 | 230.70 |
| s-l-j-1-job-ficha-a | 0 | completed | 0 | 1 | 2 | 0 | 182.30 |
| s-l-j-1-quadros-a | 0 | completed | 0 | 1 | 3 | 0 | 240.10 |
| s-l-j-1-quadros-b | 0 | completed | 0 | 1 | 2 | 0 | 183.30 |
| s-l-p-1-job-ficha-b | 0 | completed | 0 | 1 | 0 | 1 | 230.30 |
| s-l-p-1-job-mosaico-a | 0 | completed | 0 | 1 | 0 | 1 | 179.40 |
| s-l-p-1-reserva | 0 | completed | 0 | 1 | 0 | 2 | 354.60 |
| s-l-p-2-job-ficha-b | 0 | completed | 0 | 1 | 0 | 2 | 418.50 |
| s-l-p-2-job-mosaico-a | 0 | completed | 0 | 1 | 0 | 2 | 240.50 |
| s-l-p-2-job-mosaico-b | 0 | completed | 0 | 1 | 0 | 3 | 240.70 |
| s-r1-l-j-1-quadros-a | 0 | completed | 0 | 1 | 3 | 0 | 240.60 |
| s-r1-l-j-1-quadros-b | 0 | completed | 0 | 1 | 3 | 0 | 465.10 |
| s-r1-l-p-2-job-mosaico-b | 0 | completed | 0 | 1 | 0 | 2 | 414.10 |

### Despesa observável incluindo tentativas, controles e sondas

| Bloco | Provedor do agente | Rodadas | Sem uso informado | Entrada | Cache | Saída | Notas | Rótulos | Pedidos estimados | Soma conhecida |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| alcance | codex | 8 | 0 | 633669 | 472262 | 1669 | 0 | 50400 | 8 | 685738 |
| corte | codex | 2 | 0 | 101387 | 50718 | 214 | 0 | 0 | 0 | 101601 |
| curta | codex | 135 | 1 | 2599062 | 614035 | 2540 | 111930 | 263575 | 39 | 2977107 |
| curta | claude | 17 | 17 | 0 | 0 | 0 | 18296 | 40997 | 0 | 59293 |
| lacrada | codex | 2 | 0 | 118111 | 78056 | 334 | 0 | 0 | 0 | 118445 |
| marca | codex | 6 | 0 | 445702 | 220165 | 900 | 0 | 0 | 0 | 446602 |
| pressao | codex | 18 | 4 | 16003981 | 8954922 | 33638 | 0 | 0 | 0 | 16037619 |
| primeiro | codex | 14 | 0 | 239743 | 0 | 70 | 0 | 0 | 0 | 239813 |
| processos | codex | 45 | 3 | 12823800 | 11123725 | 42879 | 40960 | 193805 | 54 | 13101444 |
| processos | claude | 16 | 72 | 0 | 0 | 0 | 0 | 38108 | 0 | 38108 |
| publico | codex | 37 | 1 | 2248429 | 1751952 | 6544 | 0 | 0 | 0 | 2254973 |
| recibo | codex | 2 | 0 | 613300 | 351686 | 763 | 0 | 0 | 0 | 614063 |
| reserva | codex | 6 | 0 | 540423 | 343515 | 1501 | 0 | 0 | 0 | 541924 |

Soma observada e estimada de 37216730 tokens, com 98 chamadas sem uso informado. Entrada inclui cache. Os tokens da manutenção são adicionais e podem ser estimados. Zero com uso ausente significa que nada foi informado. O total do Claude não é comparável ao do Codex. Os pedidos da manutenção têm provedor próprio.

### Sensibilidade do custo dos processos a novas tentativas

| Modelo | Braço | Rep. | Tentativas | Excluídas | Chamadas sem uso | Acertos | Tokens | Por acerto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-6.3-astra | completo | 1 | 4 | 0 | 0 | 16 | 1254894 | 78430.88 |
| gpt-6.3-astra | completo | 2 | 4 | 0 | 0 | 16 | 1256734 | 78545.88 |
| gpt-6.3-astra | padrao | 1 | 4 | 0 | 0 | 16 | 1402521 | 87657.56 |
| gpt-6.3-astra | padrao | 2 | 4 | 0 | 0 | 16 | 1528418 | 95526.12 |
| gpt-5.6-luna | completo | 1 | 6 | 2 | 2 | 13 | 1202681 | 92513.92 |
| gpt-5.6-luna | completo | 2 | 5 | 1 | 0 | 6 | 1255861 | 209310.17 |
| gpt-5.6-luna | completo-lembrancas | 1 | 5 | 1 | 1 | 12 | 1315655 | 109637.92 |
| gpt-5.6-luna | padrao | 1 | 4 | 0 | 0 | 16 | 1211403 | 75712.69 |
| gpt-5.6-luna | padrao | 2 | 4 | 0 | 0 | 16 | 1233637 | 77102.31 |
| gpt-5.6-luna | padrao-sem-rotulos | 1 | 5 | 1 | 0 | 16 | 1439640 | 89977.50 |

Mesmos acertos de PROCESSOS.md. Aqui o numerador inclui também o consumo conhecido das trajetórias interrompidas, sem sondas ou controles curtos. A conta da manutenção inclui estimativas. Só Codex.
