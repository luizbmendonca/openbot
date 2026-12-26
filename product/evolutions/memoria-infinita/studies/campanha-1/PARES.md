## Comparações pareadas

N = nativo · O = oraculo · F = contexto-cheio · B = busca · R = busca-retomada · C = completo · J = completo-lembrancas

### Ganho sobre o braço anterior

| Grupo | Modelo | Braços | Rodadas pareadas / previstas | Acertos / tarefas | Ganhos / perdas | Acertos / sondas | Δ entrada | Δ cache | Δ sem cache | Δ s | Δ tokens | Tokens por acerto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Quadros | Luna | N → B | 4/4 | 0 → 6 / 6 | 6/0 | 0 → 4 / 4 | +410975 | +390333 | +20642 | -174.1 | +410288 | — → 917323.7 |
| Quadros | Luna | N → F | 2/2 | 0 → 3 / 3 | 3/0 | 0 → 2 / 2 | +24054729 | +24267469 | -212740 | -461.3 | +24053709 | — → 8865034.3 |
| Quadros | Luna | N → O | 2/2 | 0 → 3 / 3 | 3/0 | 0 → 2 / 2 | -46369 | -7346 | -39023 | -218.3 | -47048 | — → 831448.7 |
| LongMemEval | Luna | B → C | 8/8 | 7 → 6 / 8 | 0/1 | — | -12635 | -22266 | +9631 | +14.0 | -12937 | 59791.7 → 67600.8 |
| BEAM | Luna | B → C | 8/8 | 5 → 5 / 8 | 0/0 | — | +25407 | +16613 | +8794 | +150.6 | +25223 | 110486.4 → 115531.0 |
| Derivados | Luna | B → C | 2/2 | 2 → 2 / 2 | 0/0 | — | +9509 | +5649 | +3860 | +8.9 | +9567 | 38424.0 → 43207.5 |
| LongMemEval | Astra | B → C | 1/1 | 1 → 1 / 1 | 0/0 | — | +5739 | +3826 | +1913 | +0.4 | +5739 | 49813.0 → 55552.0 |
| BEAM | Astra | B → C | 1/1 | 1 → 1 / 1 | 0/0 | — | +6297 | +4105 | +2192 | -0.9 | +6295 | 49913.0 → 56208.0 |
| Derivados | Astra | B → C | 2/2 | 2 → 2 / 2 | 0/0 | — | +11502 | +7669 | +3833 | -2.1 | +11499 | 49892.5 → 55642.0 |
| Processos | Luna | B → C | 4/4 | 4 → 5 / 16 | 2/1 | — | +122889 | +105106 | +17783 | -122.5 | +122131 | 243042.8 → 218860.4 |
| Processos | Luna | B → J | 4/4 | 4 → 14 / 16 | 10/0 | — | +232368 | +201779 | +30589 | +32.0 | +231223 | 243042.8 → 85956.7 |
| Processos | Luna | C → J | 8/8 | 12 → 20 / 26 | 10/2 | — | +86657 | +53281 | +33376 | -69.7 | +92880 | 150358.1 → 94858.9 |
| Processos | Astra | C → J | 2/2 | 8 → 7 / 8 | 0/1 | — | +145151 | +137212 | +7939 | +15.5 | +145296 | 74811.2 → 106255.1 |
| Perda | Luna | B → R | 2/2 | 6 → 6 / 6 | 0/0 | — | +2367 | -11023 | +13390 | +60.7 | +2359 | 35861.0 → 36254.2 |
| Perda | Luna | B → C | 2/2 | 6 → 6 / 6 | 0/0 | — | +31287 | +9260 | +22027 | +121.4 | +58570 | 35861.0 → 45622.7 |
| Troca | Luna | B → R | 2/2 | 6 → 6 / 6 | 0/0 | — | — | — | — | +4.1 | — | — → — |
| Troca | Luna | B → C | 2/2 | 6 → 6 / 6 | 0/0 | — | — | — | — | +182.4 | — | — → —* |
| Perda | Luna | R → C | 2/2 | 6 → 6 / 6 | 0/0 | — | +28920 | +20283 | +8637 | +60.7 | +56211 | 36254.2 → 45622.7 |
| Troca | Luna | R → C | 2/2 | 6 → 6 / 6 | 0/0 | — | — | — | — | +178.3 | — | — → —* |
| Processos | Haiku | C → J | 2/2 | 1 → 5 / 8 | 5/1 | — | — | — | — | +10.4 | — | — → — |
| Reserva | Luna | N → B | 1/1 | 0 → 0 / 1 | 0/0 | — | +21177 | +18268 | +2909 | +0.2 | +21196 | — → — |
| Reserva | Luna | N → C | 1/1 | 0 → 1 / 1 | 1/0 | — | +14487 | +7258 | +7229 | -5.9 | +14447 | — → 70084.0 |
| Reserva | Luna | B → C | 1/1 | 0 → 1 / 1 | 1/0 | — | -6690 | -11010 | +4320 | -6.1 | -6749 | — → 70084.0 |
| Espaçado | Astra | N → B | 2/2 | 4 → 4 / 4 | 0/0 | 2 → 2 / 2 | +634905 | +612580 | +22325 | +59.5 | +634927 | 3740716.2 → 3899448.0 |
| Espaçado | Astra | N → C | 2/2 | 4 → 4 / 4 | 0/0 | 2 → 2 / 2 | +1538550 | +955097 | +583453 | +322.9 | +1538692 | 3740716.2 → 4125389.2 |
| Espaçado | Astra | N → O | 2/2 | 4 → 4 / 4 | 0/0 | 2 → 2 / 2 | +9849 | +7338 | +2511 | +81.7 | +9877 | 3740716.2 → 3743185.5 |
| Espaçado | Astra | B → R | 2/2 | 4 → 4 / 4 | 0/0 | 2 → 2 / 2 | +564319 | +155632 | +408687 | +53.1 | +564486 | 3899448.0 → 4040569.5 |
| Espaçado | Astra | R → C | 2/2 | 4 → 4 / 4 | 0/0 | 2 → 2 / 2 | +339326 | +186885 | +152441 | +210.3 | +339279 | 4040569.5 → 4125389.2 |
| Espaçado | Astra | C → J | 2/2 | 4 → 4 / 4 | 0/0 | 2 → 2 / 2 | +320817 | +49491 | +271326 | -156.8 | +320901 | 4125389.2 → 4205614.5 |
| Revisão | Astra | R → C | 2/2 | 6 → 6 / 6 | 0/0 | — | +90389 | +80874 | +9515 | +20.5 | +90652 | 41958.3 → 57067.0 |
| Importação | Astra | B → C | 2/2 | 2 → 2 / 2 | 0/0 | — | +3314 | +2808 | +506 | +3.7 | +3353 | 112357.5 → 114034.0 |
| Espaçado | Luna | N → C | 1/1 | 0 → 1 / 1 | 1/0 | 0 → 1 / 1 | +837981 | +519248 | +318733 | +541.2 | +840855 | — → 8170449.0 |

Só entram itens válidos comuns à mesma história, modelo e repetição. Cada ganho passa de erro a acerto e cada perda faz o inverso. Rubi fica fora pelo protocolo. Os deltas subtraem o primeiro braço do segundo. A entrada e o cache são da conversa. O tempo soma as durações da porta, inclusive sondas. Para cada trajetória com tarefa principal comparável, o custo soma a conversa inteira, as notas e os rótulos, inclusive tentativas erradas. Cada braço divide esse custo pelos próprios acertos nas tarefas principais comparáveis. O asterisco marca estimativa do consolidador. O traço indica dado ausente ou denominador zero. A troca começa no Luna e termina no Haiku.

### Primeira repetição do Luna nos mesmos roteiros

| Grupo | Braço | Primeiro pedido | Todas as tarefas válidas | Sondas | Entrada sem cache | Tokens | Por acerto | Δ tokens de processos |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Quadros | N | 0/2 | 0/3 | 0/2 | 1362820 | 2541394 | — | — |
| Quadros | B | 2/2 | 4/4 | 2/2 | 1350780 | 2732918 | 683229.50 | — |
| Quadros | F | 2/2 | 4/4 | 2/2 | 1150080 | 26595103 | 6648775.75 | — |
| Quadros | O | 2/2 | 4/4 | 2/2 | 1323797 | 2494346 | 623586.50 | — |
| Processos | B | 0/4 | 4/16 | — | 135568 | 972171 | 243042.75 | — |
| Processos | C | 1/4 | 5/16 | — | 153351 | 1094302 | 218860.40 | +122131 |
| Processos | J | 3/4 | 14/16 | — | 166157 | 1203394 | 85956.71 | +109092 |

Nos quadros, o primeiro pedido avaliado é a decisão. Nos processos, é o primeiro lote de cada uma das duas fichas e dos dois mosaicos. Sem ditado, semanas ou outras repetições. Nesta tabela a continuação excluída por falta do recibo afeta só o braço em que o recibo faltou. Os totais de tokens excluem sondas. A última coluna compara os processos com a linha anterior.

### Acerto nos dois lados de cada história

| Família | Modelo | Braço | Pares válidos / previstos | A | B | A e B | Em todas as repetições | Sondas A e B |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Quadros | Luna | B | 2/2 | 2/2 | 2/2 | 2/2 | sim | 2/2 |
| Quadros | Luna | R | 0/1 | — | — | — | — | — |
| Quadros | Luna | C | 0/2 | — | — | — | — | — |
| Quadros | Luna | J | 0/1 | — | — | — | — | — |
| Quadros | Luna | N | 2/2 | 0/2 | 0/2 | 0/2 | não | 0/2 |
| Quadros | Luna | O | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Quadros | Luna | F | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Quadros | Astra | N | só um lado previsto | 1/1 | — | — | — | — |
| Quadros | Astra | C | só um lado previsto | — | — | — | — | — |
| Espaçado | Astra | N | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Espaçado | Astra | B | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Espaçado | Astra | R | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Espaçado | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Espaçado | Astra | J | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Espaçado | Astra | O | 1/1 | 1/1 | 1/1 | 1/1 | — | 1/1 |
| Espaçado | Luna | N | só um lado previsto | 0/1 | — | — | — | — |
| Espaçado | Luna | C | só um lado previsto | 1/1 | — | — | — | — |
| Importação | Astra | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Importação | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Perda | Luna | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Perda | Luna | R | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Perda | Luna | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Revisão | Astra | R | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Revisão | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Troca | Luna | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Troca | Luna | R | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Troca | Luna | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Ficha | Luna | B | 1/1 | 0/1 | 0/1 | 0/1 | — | — |
| Ficha | Luna | C | 2/2 | 0/2 | 2/2 | 0/2 | não | — |
| Ficha | Luna | J | 2/2 | 0/2 | 1/2 | 0/2 | não | — |
| Ficha | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| Ficha | Astra | J | 1/1 | 1/1 | 0/1 | 0/1 | — | — |
| Ficha | Haiku | C | 1/1 | 0/1 | 0/1 | 0/1 | — | — |
| Ficha | Haiku | J | 1/1 | 1/1 | 0/1 | 0/1 | — | — |
| Mosaico | Luna | B | 1/1 | 0/1 | 0/1 | 0/1 | — | — |
| Mosaico | Luna | C | 1/1 | 0/1 | 0/1 | 0/1 | — | — |
| Mosaico | Luna | J | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| LongMemEval | Luna | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| LongMemEval | Luna | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| LongMemEval | Astra | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| LongMemEval | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| BEAM | Luna | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| BEAM | Luna | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| BEAM | Astra | B | 1/1 | 1/1 | 1/1 | 1/1 | — | — |
| BEAM | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | — | — |

A e B contam repetições com todas as tarefas principais certas em cada lado. Nos conjuntos públicos, A é a história original e B é a variante. Um erro já reprova o lado, mesmo quando impede avaliar uma continuação. Sem erro conhecido, a falta de qualquer item deixa o lado indeterminado. Para contar o par, os dois lados precisam ter desfecho. A coluna de repetições exige pelo menos duas previstas e todas com desfecho. As sondas têm contagem própria.
