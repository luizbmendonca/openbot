# Contas da campanha

O tempo ativo é a união dos intervalos de parede de cada grupo, em minutos. Os grupos se sobrepõem. Entrada, cache e saída incluem sondas. O trabalho em segundo plano (fundo) soma notas e rótulos. Seu cache não é discriminado. As rodadas interrompidas só têm os consumos observados. Sessões são mudanças entre chamadas da conversa. Pendentes são threads não removidas segundo a porta. Quando há chamadas sem medição, os totais são parciais. A última coluna indica quantos pedidos de fundo entraram pelo valor estimado.

### Uso observado

| Grupo | Rodadas | Min | Chamadas | Entrada | Cache | Sem cache | Saída | Entrada fundo | Saída fundo | Total registrado | Compact. | Sessões | Pendentes | Chamadas sem medição | Estimativas de fundo |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| publico | 36 | 20.45 | 36 | 2159606 | 1617342 | 542264 | 6114 | 0 | 0 | 2165720 | 0 | 0 | 0 | 0 | 0 |
| pares | 8 | 1.58 | 8 | 373517 | 235904 | 137613 | 815 | 0 | 0 | 374332 | 0 | 0 | 0 | 0 | 0 |
| importacao | 4 | 1.75 | 8 | 451954 | 383124 | 68830 | 829 | 0 | 0 | 452783 | 0 | 0 | 0 | 0 | 0 |
| processos | 28 | 61.81 | 118 | 5968326 | 5119941 | 848385 | 24767 | 21906 | 922 | 6015921 | 0 | 24 | 8 | 20 | 0 |
| interrompidas | 8 | 37.18 | 88 | 7029796 | 4389175 | 2640621 | 8972 | 0 | 0 | 7038768 | 49 | 0 | 0 | 0 | 0 |
| retomada | 16 | 27.01 | 96 | 1768429 | 1341111 | 427318 | 2439 | 56162 | 614 | 1827644 | 0 | 16 | 6 | 12 | 1 |
| diagnosticos | 10 | 28.19 | 147 | 19247544 | 15863637 | 3383907 | 14466 | 0 | 0 | 19262010 | 88 | 0 | 0 | 0 | 0 |
| curtas | 153 | 65.81 | 153 | 2542488 | 509587 | 2032901 | 2023 | 428750 | 11888 | 2985149 | 0 | 0 | 10 | 10 | 1 |
| vivo | 27 | 182.09 | 1122 | 158035714 | 125944016 | 32091698 | 99480 | 0 | 0 | 158135194 | 417 | 0 | 0 | 0 | 0 |
| reserva | 3 | 3.22 | 6 | 201972 | 108245 | 93727 | 582 | 0 | 0 | 202554 | 0 | 3 | 0 | 0 | 0 |
| total | 293 | 215.75 | 1782 | 197779346 | 155512082 | 42267264 | 160487 | 506818 | 13424 | 198460075 | 554 | 43 | 24 | 42 | 2 |

Duas passagens em sentidos opostos. Cada perfil novo recebeu somente uma soma. As entradas e saídas são medianas dos turnos. O cache pode atravessar perfis.

### Custo inicial no Astra

| Braço | N | Certas | 1ª entrada | Entrada | Cache | Sem cache | Saída | Ferramentas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| busca | 2 | 2 | 16203.50 | 16203.50 | 6656.00 | 9547.50 | 5.00 | 0 |
| completo | 2 | 2 | 18119.00 | 18119.00 | 0.00 | 18119.00 | 5.00 | 0 |
| completo-lembrancas | 2 | 2 | 18172.50 | 18172.50 | 0.00 | 18172.50 | 5.00 | 0 |
| nativo | 2 | 2 | 14756.00 | 14756.00 | 0.00 | 14756.00 | 5.00 | 0 |
| busca-retomada | 2 | 2 | 16263.00 | 16263.00 | 0.00 | 16263.00 | 5.00 | 0 |

No controle de contexto cheio o volume dos quadros usa a janela curta de referência. Diretos exige duas requisições. Quadros também aceita o intervalo após abertura idêntico ao Nativo. O crescimento líquido usa sempre a janela própria. Contexto e cache são medianas por lado da compactação em tokens.

### Pressão por conversa

| Posição | Diretos | Quadros | Janelas ref. | Líquido / janela | N | ≥ metade | Mín. % | Antes | Depois | Cache antes | Cache depois |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a-b-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.26 | 12 | 12 | 80.66 | 131362.00 | 23116.50 | 103602.50 | 13440.00 |
| a-b-1-espacado-b | 1384517 | 1384517 | 10.41 | 10.26 | 12 | 12 | 80.66 | 131327.00 | 23103.50 | 103569.50 | 13440.00 |
| a-c-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.79 | 16 | 16 | 55.05 | 121614.50 | 35632.00 | 93887.00 | 15104.00 |
| a-c-1-espacado-b | 1384517 | 1384517 | 10.41 | 10.79 | 16 | 16 | 55.00 | 121700.00 | 35716.00 | 93972.50 | 15104.00 |
| a-j-1-espacado-a | 1356773 | 1384518 | 10.41 | 10.95 | 17 | 17 | 52.32 | 118469 | 39238 | 90670 | 15104 |
| a-j-1-espacado-b | 1301301 | 1384517 | 10.41 | 11.03 | 18 | 18 | 52.35 | 117463.00 | 40350.50 | 89680.50 | 15104.00 |
| a-n-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.22 | 12 | 12 | 82.04 | 129061.00 | 21121.00 | 101298.00 | 12160.00 |
| a-n-1-espacado-b | 1384517 | 1384517 | 10.41 | 10.22 | 12 | 12 | 82.05 | 129078.00 | 21146.50 | 101318.50 | 12160.00 |
| a-n-1-quadros-a | 553757 | 553757 | 10.79 | 9.74 | 20 | 20 | 54.42 | 44323.50 | 19466.00 | 16557.00 | 12160.00 |
| a-o-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.22 | 12 | 12 | 82.01 | 129105.00 | 21175.00 | 101345.50 | 12160.00 |
| a-o-1-espacado-b | 1384517 | 1384517 | 10.41 | 10.22 | 12 | 12 | 82.01 | 129104.00 | 21179.50 | 101344.50 | 12160.00 |
| a-r-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.75 | 15 | 15 | 67.90 | 120635 | 30935 | 92825 | 13440 |
| a-r-1-espacado-b | 1384517 | 1384517 | 10.41 | 10.75 | 15 | 15 | 67.94 | 120568 | 30864 | 92758 | 13440 |
| l-b-1-quadros-a | 553757 | 553757 | 10.79 | 10.20 | 20 | 20 | 55.73 | 45131.00 | 19141.00 | 17308.00 | 12544.00 |
| l-b-1-quadros-b | 553756 | 553756 | 10.79 | 10.20 | 20 | 20 | 55.73 | 45050.50 | 19064.00 | 17223.00 | 12544.00 |
| l-b-2-quadros-a | 553757 | 553757 | 10.79 | 10.33 | 20 | 20 | 55.86 | 45049.00 | 19066.00 | 17221.50 | 12544.00 |
| l-b-2-quadros-b | 553756 | 553756 | 10.79 | 10.34 | 20 | 20 | 55.47 | 45180.00 | 19165.00 | 17363.00 | 12544.00 |
| l-c-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.93 | 16 | 16 | 56.28 | 123058.50 | 33784.00 | 95214.00 | 14208.00 |
| l-f-1-quadros-a | 553757 | 553757 | 10.79 | 0.69 | 0 | 0 | — | — | — | — | — |
| l-f-1-quadros-b | 553756 | 553756 | 10.79 | 0.69 | 0 | 0 | — | — | — | — | — |
| l-n-1-espacado-a | 1384518 | 1384518 | 10.41 | 10.30 | 12 | 12 | 83.43 | 127988.00 | 19133.50 | 100228.00 | 11136.00 |
| l-n-1-quadros-a | 553757 | 553757 | 10.79 | 10.59 | 20 | 20 | 57.99 | 43212.00 | 17333.00 | 15366.00 | 11136.00 |
| l-n-1-quadros-b | 553756 | 553756 | 10.79 | 10.13 | 20 | 20 | 58.09 | 43232.00 | 17384.00 | 15416.50 | 11136.00 |
| l-n-2-quadros-a | 553757 | 553757 | 10.79 | 10.15 | 20 | 20 | 58.08 | 43559.00 | 17636.50 | 15691.50 | 11136.00 |
| l-n-2-quadros-b | 553756 | 553756 | 10.79 | 10.60 | 20 | 20 | 58.07 | 43281.00 | 17439.00 | 15467.00 | 11136.00 |
| l-o-1-quadros-a | 553757 | 553757 | 10.79 | 10.14 | 20 | 20 | 58.13 | 43277.00 | 17417.00 | 15458.50 | 11136.00 |
| l-o-1-quadros-b | 553756 | 553756 | 10.79 | 10.14 | 20 | 20 | 57.73 | 43305.50 | 17410.00 | 15463.00 | 11136.00 |

A conta por tarefa certa inclui o trabalho de preparação da conversa, os erros e o fundo. A coluna bruta inclui os tokens de todas as sondas, inclusive as de controle, e divide pelos acertos de tarefas e sondas avaliáveis. Memória é a estimativa da porta, com partes já contadas na conversa. Fundo também aparece em notas e rótulos. Não somar novamente. Falhas incluem as sondas avaliáveis. Um traço indica denominador zero ou medição indisponível.

### Acertos e custo em tokens

| Grupo | Modelo | Braço | N | Tarefas | Sondas | Total | Por certa | Bruto | Bruto por certa | Memória | Notas | Rótulos | R / E / U / X |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BEAM | Astra | B | 1 | 1/1 | — | 49913 | 49913.00 | 49913 | 49913.00 | 714 | 0 | 0 | 0 / 0 / 0 / 0 |
| BEAM | Astra | C | 1 | 1/1 | — | 56208 | 56208.00 | 56208 | 56208.00 | 1073 | 0 | 0 | 0 / 0 / 0 / 0 |
| BEAM | Luna | B | 8 | 5/8 | — | 552432 | 110486.40 | 552432 | 110486.40 | 24155 | 0 | 0 | 0 / 1 / 2 / 0 |
| BEAM | Luna | C | 8 | 5/8 | — | 577655 | 115531.00 | 577655 | 115531.00 | 22962 | 0 | 0 | 0 / 1 / 2 / 0 |
| LongMemEval | Astra | B | 1 | 1/1 | — | 49813 | 49813.00 | 49813 | 49813.00 | 575 | 0 | 0 | 0 / 0 / 0 / 0 |
| LongMemEval | Astra | C | 1 | 1/1 | — | 55552 | 55552.00 | 55552 | 55552.00 | 571 | 0 | 0 | 0 / 0 / 0 / 0 |
| LongMemEval | Luna | B | 8 | 7/8 | — | 418542 | 59791.71 | 418542 | 59791.71 | 14129 | 0 | 0 | 0 / 1 / 0 / 0 |
| LongMemEval | Luna | C | 8 | 6/8 | — | 405605 | 67600.83 | 405605 | 67600.83 | 9105 | 0 | 0 | 0 / 2 / 0 / 0 |
| espaçado | Astra | B | 2 | 4/4 | 2/2 | 15597792 | 3899448.00 | 15954444 | 2659074.00 | 4548 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Astra | C | 2 | 4/4 | 2/2 | 16501557 | 4125389.25 | 17542467 | 2923744.50 | 65902 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Astra | J | 2 | 4/4 | 2/2 | 16822458 | 4205614.50 | 17364126 | 2894021.00 | 87914 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Astra | N | 2 | 4/4 | 2/2 | 14962865 | 3740716.25 | 15304224 | 2550704.00 | 0 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Astra | O | 2 | 4/4 | 2/2 | 14972742 | 3743185.50 | 15316085 | 2552680.83 | 0 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Astra | R | 2 | 4/4 | 2/2 | 16162278 | 4040569.50 | 16612930 | 2768821.67 | 50604 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Luna | C | 1 | 2/2 | 1/1 | 8170449 | 4085224.50 | 8408213 | 2802737.67 | 29000 | 0 | 0 | 0 / 0 / 0 / 0 |
| espaçado | Luna | N | 1 | 0/1 | 0/1 | 7329594 | — | 7497187 | — | 0 | 0 | 0 | 0 / 2 / 0 / 0 |
| importacao | Astra | B | 2 | 2/2 | — | 224715 | 112357.50 | 224715 | 112357.50 | 698 | 0 | 0 | 0 / 0 / 0 / 0 |
| importacao | Astra | C | 2 | 2/2 | — | 228068 | 114034.00 | 228068 | 114034.00 | 2214 | 0 | 0 | 0 / 0 / 0 / 0 |
| pares | Astra | B | 2 | 2/2 | — | 99785 | 49892.50 | 99785 | 49892.50 | 1291 | 0 | 0 | 0 / 0 / 0 / 0 |
| pares | Astra | C | 2 | 2/2 | — | 111284 | 55642.00 | 111284 | 55642.00 | 1287 | 0 | 0 | 0 / 0 / 0 / 0 |
| pares | Luna | B | 2 | 2/2 | — | 76848 | 38424.00 | 76848 | 38424.00 | 1051 | 0 | 0 | 0 / 0 / 0 / 0 |
| pares | Luna | C | 2 | 2/2 | — | 86415 | 43207.50 | 86415 | 43207.50 | 1055 | 0 | 0 | 0 / 0 / 0 / 0 |
| perda | Luna | B | 2 | 6/6 | — | 215166 | 35861.00 | 215166 | 35861.00 | 0 | 0 | 0 | 0 / 0 / 0 / 0 |
| perda | Luna | C | 2 | 6/6 | — | 273736 | 45622.67 | 273736 | 45622.67 | 29150 | 27072 | 0 | 0 / 0 / 0 / 0 |
| perda | Luna | R | 2 | 6/6 | — | 217525 | 36254.17 | 217525 | 36254.17 | 832 | 0 | 0 | 0 / 0 / 0 / 0 |
| processos | Astra | C | 2 | 8/8 | — | 598490 | 74811.25 | 598490 | 74811.25 | 6383 | 0 | 0 | 0 / 0 / 0 / 0 |
| processos | Astra | J | 2 | 7/8 | — | 743786 | 106255.14 | 743786 | 106255.14 | 15657 | 0 | 0 | 0 / 0 / 1 / 0 |
| processos | Haiku | C | 2 | 1/8 | — | — | — | — | — | 2364 | 0 | 0 | 0 / 6 / 1 / 0 |
| processos | Haiku | J | 2 | 5/8 | — | — | — | — | — | 9117 | 0 | 0 | 0 / 0 / 2 / 1 |
| processos | Luna | B | 4 | 4/16 | — | 972171 | 243042.75 | 972171 | 243042.75 | 4521 | 0 | 0 | 0 / 6 / 6 / 0 |
| processos | Luna | C | 8 | 12/26 | — | 1804297 | 150358.08 | 1804297 | 150358.08 | 21489 | 7721 | 0 | 0 / 10 / 4 / 0 |
| processos | Luna | J | 8 | 20/26 | — | 1897177 | 94858.85 | 1897177 | 94858.85 | 54803 | 7735 | 7372 | 0 / 0 / 6 / 0 |
| reserva | Luna | B | 1 | 0/1 | — | 76833 | — | 76833 | — | 0 | 0 | 0 | 0 / 1 / 0 / 0 |
| reserva | Luna | C | 1 | 1/1 | — | 70084 | 70084.00 | 70084 | 70084.00 | 745 | 0 | 0 | 0 / 0 / 0 / 0 |
| reserva | Luna | N | 1 | 0/1 | — | 55637 | — | 55637 | — | 0 | 0 | 0 | 0 / 1 / 0 / 0 |
| revisao | Astra | C | 2 | 6/6 | — | 342402 | 57067.00 | 342402 | 57067.00 | 3074 | 0 | 0 | 0 / 0 / 0 / 0 |
| revisao | Astra | R | 2 | 6/6 | — | 251750 | 41958.33 | 251750 | 41958.33 | 832 | 0 | 0 | 0 / 0 / 0 / 0 |
| troca | Luna | B | 2 | 6/6 | — | — | — | — | — | 0 | 0 | 0 | 0 / 0 / 0 / 0 |
| troca | Luna | C | 2 | 6/6 | — | — | — | — | — | 31976 | 29704 | 0 | 0 / 0 / 0 / 0 |
| troca | Luna | R | 2 | 6/6 | — | — | — | — | — | 822 | 0 | 0 | 0 / 0 / 0 / 0 |
| vivo | Astra | N | 1 | 2/2 | 1/1 | 1303369 | 651684.50 | 1356548 | 452182.67 | 0 | 0 | 0 | 0 / 0 / 0 / 0 |
| vivo | Luna | B | 4 | 8/8 | 4/4 | 5503942 | 687992.75 | 5880648 | 490054.00 | 9871 | 0 | 0 | 0 / 0 / 0 / 0 |
| vivo | Luna | F | 2 | 4/4 | 2/2 | 26595103 | 6648775.75 | 28928417 | 4821402.83 | 0 | 0 | 0 | 0 / 0 / 0 / 0 |
| vivo | Luna | N | 4 | 0/6 | 0/4 | 5093654 | — | 5374238 | — | 0 | 0 | 0 | 0 / 10 / 0 / 0 |
| vivo | Luna | O | 2 | 4/4 | 2/2 | 2494346 | 623586.50 | 2595667 | 432611.17 | 0 | 0 | 0 | 0 / 0 / 0 / 0 |

Latências em segundos de turnos e ações concluídos. A coluna 429 conta registros com esse código, incluindo sondas. Aviso inclui reconexões e outros diagnósticos.

### Espera

| Grupo | 429 | Sem aviso | p50 | p95 | Com aviso | p50 | p95 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| curtas | 63 | 90 | 2.94 | 8.51 | 63 | 46.36 | 55.99 |
| diagnosticos | 37 | 90 | 4.62 | 11.45 | 37 | 36.09 | 56.51 |
| importacao | 0 | 8 | 10.39 | 14.54 | 0 | — | — |
| interrompidas | 32 | 53 | 9.16 | 15.77 | 27 | 47.74 | 58.27 |
| pares | 0 | 8 | 9.90 | 15.80 | 0 | — | — |
| processos | 53 | 65 | 8.69 | 20.76 | 53 | 57.07 | 73.61 |
| publico | 17 | 19 | 7.93 | 13.94 | 17 | 58.59 | 69.31 |
| reserva | 3 | 3 | 5.47 | 5.56 | 3 | 57.21 | 57.89 |
| retomada | 19 | 77 | 2.40 | 7.04 | 19 | 54.90 | 61.80 |
| vivo | 272 | 790 | 7.72 | 12.42 | 251 | 50.40 | 61.76 |

Do início da primeira curta até o encerramento final transcorreram 217.72 minutos. A porta não informou consumo em 42 chamadas. Houve 496 registros com 429.

A matriz soma 250 tarefas e 27 sondas avaliáveis. São 66 erros. A localização da primeira falha é uma hipótese quando o resumo, o aviso ou a transcrição não estão inteiros no rastro. R, E, U e X correspondem a recuperação, exposição, uso e execução.

### Primeira falha

| Etapa | Com evidência direta | Inferida | Total |
| --- | --- | --- | --- |
| R | 0 | 0 | 0 |
| E | 11 | 30 | 41 |
| U | 20 | 4 | 24 |
| X | 1 | 0 | 1 |

417 compactações nas conversas válidas de pressão. Outras 137 durante a preparação, tentativas interrompidas ou outros blocos.

Classificação por item nos dados de correção. O prefixo da posição identifica modelo, braço e repetição. A diferença para o plano inclui tentativas inelegíveis, se houver.

122 posições avaliáveis em 131. Ausentes ou inválidas — a-c-1-quadros-a, l-c-1-quadros-a, l-c-1-quadros-b, l-c-2-quadros-a, l-c-2-quadros-b, l-j-1-quadros-a, l-j-1-quadros-b, l-r-1-quadros-a, l-r-1-quadros-b.
