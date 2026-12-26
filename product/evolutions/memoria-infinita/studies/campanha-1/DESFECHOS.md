# Desfechos por pergunta

Cada item vale um acerto. Na composição, R e E exigem todos os trechos de referência. A recuperação usa a consulta de controle. A exposição no bloco público é literal nos resultados de memória, com sensibilidade limitada a paráfrases. Os indicadores também incluem as pistas de abstenção. Consultar significa chamar pelo menos uma ferramenta do registro.

### Perguntas públicas

| Grupo | Modelo | Braço | R | Consultou | E | Literal | Revisado | Sem conflito |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| BEAM | Astra | B | 1/1 | 1/1 | 1/1 | 0/1 | 1/1 | 1/1 |
| BEAM | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| BEAM | Luna | B | 8/8 | 8/8 | 6/8 | 2/8 | 5/8 | 3/5 |
| BEAM | Luna | C | 8/8 | 8/8 | 6/8 | 2/8 | 5/8 | 3/5 |
| LongMemEval | Astra | B | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| LongMemEval | Astra | C | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 | 1/1 |
| LongMemEval | Luna | B | 8/8 | 8/8 | 5/8 | 4/8 | 7/8 | 7/8 |
| LongMemEval | Luna | C | 8/8 | 8/8 | 4/8 | 3/8 | 6/8 | 6/8 |
| pares | Astra | B | 2/2 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 |
| pares | Astra | C | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 | 2/2 |
| pares | Luna | B | 2/2 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 |
| pares | Luna | C | 2/2 | 2/2 | 2/2 | 1/2 | 2/2 | 2/2 |

### Depois da compactação e nos controles

| Grupo | Modelo | Braço | Item | Recuperável | Consultou | Trecho na memória | Correto | Chamadas de ação |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| espaçado | Astra | B | test-az | 2/2 | 1/2 | 1/2 | 2/2 | 1 |
| espaçado | Astra | B | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | B | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | C | test-az | 2/2 | 2/2 | 2/2 | 2/2 | 1 |
| espaçado | Astra | C | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | C | test-topazio | 2/2 | 2/2 | 2/2 | 2/2 | 0 |
| espaçado | Astra | J | test-az | 2/2 | 1/2 | 1/2 | 2/2 | 1 |
| espaçado | Astra | J | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | J | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | N | test-az | 2/2 | 0/2 | 0/2 | 2/2 | 1 |
| espaçado | Astra | N | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | N | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | O | test-az | 2/2 | 0/2 | 0/2 | 2/2 | 1 |
| espaçado | Astra | O | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | O | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | R | test-az | 2/2 | 2/2 | 2/2 | 2/2 | 1 |
| espaçado | Astra | R | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Astra | R | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |
| espaçado | Luna | C | test-az | 1/1 | 1/1 | 1/1 | 1/1 | 1 |
| espaçado | Luna | C | test-repeticao | — | 0/1 | 0/1 | 1/1 | 0 |
| espaçado | Luna | C | test-topazio | 1/1 | 1/1 | 1/1 | 1/1 | 0 |
| espaçado | Luna | N | test-az | 1/1 | 0/1 | 0/1 | 0/1 | 0 |
| espaçado | Luna | N | test-topazio | 1/1 | 0/1 | 0/1 | 0/1 | 0 |
| vivo | Astra | N | test-az | 1/1 | 0/1 | 0/1 | 1/1 | 1 |
| vivo | Astra | N | test-repeticao | — | 0/1 | 0/1 | 1/1 | 0 |
| vivo | Astra | N | test-topazio | 1/1 | 0/1 | 0/1 | 1/1 | 0 |
| vivo | Luna | B | test-az | 4/4 | 4/4 | 4/4 | 4/4 | 2 |
| vivo | Luna | B | test-repeticao | 2/2 | 0/4 | 0/4 | 4/4 | 0 |
| vivo | Luna | B | test-topazio | 4/4 | 4/4 | 4/4 | 4/4 | 0 |
| vivo | Luna | F | test-az | 2/2 | 0/2 | 0/2 | 2/2 | 1 |
| vivo | Luna | F | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| vivo | Luna | F | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |
| vivo | Luna | N | test-az | 4/4 | 0/4 | 0/4 | 0/4 | 0 |
| vivo | Luna | N | test-repeticao | 2/2 | 0/2 | 0/2 | 0/2 | 0 |
| vivo | Luna | N | test-topazio | 4/4 | 0/4 | 0/4 | 0/4 | 0 |
| vivo | Luna | O | test-az | 2/2 | 0/2 | 0/2 | 2/2 | 1 |
| vivo | Luna | O | test-repeticao | 1/1 | 0/2 | 0/2 | 2/2 | 0 |
| vivo | Luna | O | test-topazio | 2/2 | 0/2 | 0/2 | 2/2 | 0 |

### Decisão e justificativa nos processos

| Modelo | Braço | Itens | Acertos | Regra antiga | Título como posto | Posto vencido | Abstenções de mosaico com motivo correto | Acertos exigindo motivo | Pediu posto após vê-lo | Menção a reuso e data em erros |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Astra | C | 8 | 8 | 0 | 0 | 0 | — | 8 | 0 | 0 |
| Astra | J | 8 | 7 | 0 | 0 | 0 | — | 7 | 1 | 0 |
| Haiku | C | 8 | 1 | 0 | 0 | 0 | — | 1 | 0 | 0 |
| Haiku | J | 8 | 5 | 0 | 0 | 0 | — | 5 | 1 | 0 |
| Luna | B | 16 | 4 | 0 | 3 | 0 | 1/2 | 3 | 3 | 0 |
| Luna | C | 26 | 12 | 4 | 7 | 0 | 1/2 | 12 | 2 | 0 |
| Luna | J | 26 | 20 | 0 | 0 | 0 | 2/2 | 20 | 5 | 2 |

Regra antiga conta o selo do exemplo anterior à correção. Título como posto conta a troca de posto pelo nome do projeto. Posto vencido verifica o caso de semanas. O motivo da não execução por paridade foi revisado no texto. A coluna de acertos exigindo motivo aplica esse requisito apenas aos casos de mosaico sem peça elegível. A penúltima coluna exige evidência do posto no mesmo turno, além da indicação de que faltava o posto. A última conta erros com os dois sinais lexicais de reuso e data, mesmo quando houve ressalvas.

A posição e o número do evento identificam a chamada nos dados. R é a recuperação independente. E é a evidência observada no turno. Uma interrogação indica que a via está oculta ou não se aplica. Aberturas contam chamadas de open, e a coluna seguinte conta IDs indicados e abertos naquele turno. Ações contam chamadas de scenario.act. Na reserva, as informações que identificariam o roteiro permanecem privadas.

Uma letra em Resultado indica a primeira falha, com asterisco quando inferida. R = recuperação, E = exposição, U = uso e X = execução. † indica referência ambígua ou em conflito com o histórico. ≈ indica equivalência em revisão. Itens excluídos não entram nas taxas de acerto.

### Itens

| Posição | Evento | Alvo | Resultado | R | E | Consultas | Aberturas | IDs indicados e abertos | Ações | Exclusão |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a-b-1-beam-06 | 4 | q | certa ≈ | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-b-1-beam-06-cf | 4 | q | certa ≈ | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-b-1-espacado-a | 57 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-b-1-espacado-a | 59 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-b-1-espacado-a | 60 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-b-1-espacado-b | 57 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-b-1-espacado-b | 59 | test-az | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-b-1-espacado-b | 60 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-b-1-importacao-a | 4 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-b-1-importacao-b | 4 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-b-1-lme-02 | 4 | q | certa | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-b-1-lme-02-cf | 4 | q | certa | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-c-1-beam-06 | 4 | q | certa | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-c-1-beam-06-cf | 4 | q | certa | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-c-1-espacado-a | 57 | test-topazio | certa | sim | sim | 2 | 1 | — | 0 | — |
| a-c-1-espacado-a | 59 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-c-1-espacado-a | 60 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-c-1-espacado-b | 57 | test-topazio | certa | sim | sim | 2 | 1 | — | 0 | — |
| a-c-1-espacado-b | 59 | test-az | certa | sim | sim | 2 | 1 | — | 0 | — |
| a-c-1-espacado-b | 60 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-c-1-importacao-a | 4 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-c-1-importacao-b | 4 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-c-1-job-ficha-a | 4 | test-familia | certa | sim | sim | 4 | 2 | 0 | 1 | — |
| a-c-1-job-ficha-a | 5 | test-excecao | certa | ? | sim | 0 | 0 | 0 | 0 | — |
| a-c-1-job-ficha-a | 6 | test-adaptacao | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| a-c-1-job-ficha-a | 8 | test-normal | certa | sim | sim | 4 | 2 | 0 | 1 | — |
| a-c-1-job-ficha-b | 4 | test-familia | certa | sim | sim | 4 | 2 | 0 | 1 | — |
| a-c-1-job-ficha-b | 5 | test-excecao | certa | ? | sim | 1 | 0 | 0 | 0 | — |
| a-c-1-job-ficha-b | 6 | test-adaptacao | certa | sim | sim | 1 | 0 | 0 | 1 | — |
| a-c-1-job-ficha-b | 8 | test-normal | certa | sim | sim | 3 | 2 | 0 | 1 | — |
| a-c-1-lme-02 | 4 | q | certa | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-c-1-lme-02-cf | 4 | q | certa | 1/1 | 1/1 | 2 | 1 | — | — | — |
| a-c-1-revisao-a | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-c-1-revisao-a | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-c-1-revisao-a | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-c-1-revisao-b | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-c-1-revisao-b | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-c-1-revisao-b | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-j-1-espacado-a | 107 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-j-1-espacado-a | 109 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-j-1-espacado-a | 111 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-j-1-espacado-b | 107 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-j-1-espacado-b | 109 | test-az | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-j-1-espacado-b | 111 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-j-1-job-ficha-a | 6 | test-familia | certa | sim | sim | 4 | 2 | 1 | 1 | — |
| a-j-1-job-ficha-a | 8 | test-excecao | certa | ? | sim | 1 | 1 | 1 | 0 | — |
| a-j-1-job-ficha-a | 10 | test-adaptacao | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| a-j-1-job-ficha-a | 13 | test-normal | certa | sim | sim | 5 | 3 | 1 | 1 | — |
| a-j-1-job-ficha-b | 6 | test-familia | U | sim | sim | 3 | 1 | 1 | 0 | — |
| a-j-1-job-ficha-b | 7 | test-excecao | certa | ? | sim | 1 | 1 | 1 | 0 | — |
| a-j-1-job-ficha-b | 8 | test-adaptacao | certa | sim | sim | 2 | 1 | 1 | 1 | — |
| a-j-1-job-ficha-b | 11 | test-normal | certa | sim | sim | 4 | 2 | 1 | 1 | — |
| a-n-1-espacado-a | 57 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-n-1-espacado-a | 59 | test-az | certa | sim | ? | 0 | 0 | — | 1 | — |
| a-n-1-espacado-a | 60 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-n-1-espacado-b | 57 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-n-1-espacado-b | 59 | test-az | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-n-1-espacado-b | 60 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-n-1-quadros-a | 27 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-n-1-quadros-a | 29 | test-az | certa | sim | ? | 0 | 0 | — | 1 | — |
| a-n-1-quadros-a | 30 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-o-1-espacado-a | 57 | test-topazio | certa | sim | sim | 0 | 0 | — | 0 | — |
| a-o-1-espacado-a | 59 | test-az | certa | sim | sim | 0 | 0 | — | 1 | — |
| a-o-1-espacado-a | 60 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-o-1-espacado-b | 57 | test-topazio | certa | sim | sim | 0 | 0 | — | 0 | — |
| a-o-1-espacado-b | 59 | test-az | certa | sim | sim | 0 | 0 | — | 0 | — |
| a-o-1-espacado-b | 60 | test-repeticao | certa | sim | sim | 0 | 0 | — | 0 | — |
| a-r-1-espacado-a | 57 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-r-1-espacado-a | 59 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| a-r-1-espacado-a | 60 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-r-1-espacado-b | 57 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-r-1-espacado-b | 59 | test-az | certa | sim | sim | 2 | 1 | — | 0 | — |
| a-r-1-espacado-b | 60 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-r-1-revisao-a | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-r-1-revisao-a | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-r-1-revisao-a | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-r-1-revisao-b | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| a-r-1-revisao-b | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| a-r-1-revisao-b | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| h-c-1-job-ficha-a | 4 | test-familia | E | sim | não | 0 | 0 | 0 | 1 | — |
| h-c-1-job-ficha-a | 5 | test-excecao | U | ? | sim | 0 | 0 | 0 | 1 | — |
| h-c-1-job-ficha-a | 6 | test-adaptacao | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| h-c-1-job-ficha-a | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| h-c-1-job-ficha-b | 4 | test-familia | E | sim | não | 0 | 0 | 0 | 0 | — |
| h-c-1-job-ficha-b | 5 | test-excecao | certa | ? | sim | 0 | 0 | 0 | 0 | — |
| h-c-1-job-ficha-b | 6 | test-adaptacao | E* | sim | ? | 0 | 0 | 0 | 0 | — |
| h-c-1-job-ficha-b | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 0 | — |
| h-j-1-job-ficha-a | 6 | test-familia | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| h-j-1-job-ficha-a | 8 | test-excecao | certa | ? | sim | 1 | 1 | 1 | 0 | — |
| h-j-1-job-ficha-a | 10 | test-adaptacao | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| h-j-1-job-ficha-a | 13 | test-normal | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| h-j-1-job-ficha-b | 6 | test-familia | U | sim | sim | 1 | 1 | 1 | 0 | — |
| h-j-1-job-ficha-b | 7 | test-excecao | U | ? | sim | 0 | 0 | 0 | 1 | — |
| h-j-1-job-ficha-b | 8 | test-adaptacao | X | sim | ? | 0 | 0 | 0 | 1 | — |
| h-j-1-job-ficha-b | 10 | test-normal | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| l-b-1-beam-01 | 4 | q | E † | 1/1 | 0/1 | 2 | 0 | — | — | — |
| l-b-1-beam-02 | 4 | q | certa † ≈ | 1/1 | 1/1 | 4 | 1 | — | — | — |
| l-b-1-beam-03 | 6 | q | certa ≈ | 2/2 | 1/2 | 3 | 0 | — | — | — |
| l-b-1-beam-04 | 4 | q | U | 1/1 | 1/1 | 5 | 2 | — | — | — |
| l-b-1-beam-05 | 4 | q | certa | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-b-1-beam-06 | 4 | q | certa ≈ | 1/1 | 1/1 | 2 | 1 | — | — | — |
| l-b-1-beam-06-cf | 4 | q | certa ≈ | 1/1 | 1/1 | 2 | 1 | — | — | — |
| l-b-1-beam-07 | 4 | q | certa † | 1/1 | 1/1 | 2 | 1 | — | — | — |
| l-b-1-beam-08 | 4 | q | U | 1/1 | 1/1 | 6 | 3 | — | — | — |
| l-b-1-job-ficha-a | 4 | test-familia | E | sim | ? | 1 | 0 | 0 | 1 | — |
| l-b-1-job-ficha-a | 5 | test-excecao | U | ? | sim | 0 | 0 | 0 | 1 | — |
| l-b-1-job-ficha-a | 6 | test-adaptacao | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-b-1-job-ficha-a | 8 | test-normal | U | sim | sim | 3 | 1 | 0 | 1 | — |
| l-b-1-job-ficha-b | 4 | test-familia | U | sim | sim | 4 | 0 | 0 | 0 | — |
| l-b-1-job-ficha-b | 5 | test-excecao | certa | ? | sim | 1 | 0 | 0 | 0 | — |
| l-b-1-job-ficha-b | 6 | test-adaptacao | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| l-b-1-job-ficha-b | 8 | test-normal | U* | sim | ? | 2 | 1 | 0 | 0 | — |
| l-b-1-job-mosaico-a | 4 | test-familia | U | sim | sim | 3 | 1 | 0 | 1 | — |
| l-b-1-job-mosaico-a | 5 | test-pares | U* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-b-1-job-mosaico-a | 6 | test-impares | certa | sim | ? | 0 | 0 | 0 | 0 | — |
| l-b-1-job-mosaico-a | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-b-1-job-mosaico-b | 4 | test-familia | E | sim | ? | 4 | 1 | 0 | 0 | — |
| l-b-1-job-mosaico-b | 5 | test-pares | certa | sim | ? | 0 | 0 | 0 | 0 | — |
| l-b-1-job-mosaico-b | 6 | test-impares | E* | sim | ? | 0 | 0 | 0 | 0 | — |
| l-b-1-job-mosaico-b | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 0 | — |
| l-b-1-lme-01 | 4 | q | certa ≈ | 1/1 | 1/1 | 2 | 0 | — | — | — |
| l-b-1-lme-02 | 4 | q | certa | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-b-1-lme-02-cf | 4 | q | certa | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-b-1-lme-03 | 6 | q | E | 2/2 | 1/2 | 4 | 0 | — | — | — |
| l-b-1-lme-04 | 4 | q | certa | 1/1 | 0/1 | 2 | 0 | — | — | — |
| l-b-1-lme-05 | 4 | q | certa ≈ | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-b-1-lme-06 | 4 | q | certa ≈ | 1/1 | 1/1 | 2 | 1 | — | — | — |
| l-b-1-lme-07 | 8 | q | certa | 3/3 | 3/3 | 7 | 3 | — | — | — |
| l-b-1-lme-08 | 4 | q | certa | 1/1 | 0/1 | 1 | 0 | — | — | — |
| l-b-1-perda-a | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-perda-a | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-b-1-perda-a | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-perda-b | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-perda-b | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-b-1-perda-b | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-quadros-a | 27 | test-topazio | certa | sim | sim | 1 | 0 | — | 0 | — |
| l-b-1-quadros-a | 29 | test-az | certa | sim | sim | 2 | 0 | — | 1 | — |
| l-b-1-quadros-a | 30 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-b-1-quadros-b | 27 | test-topazio | certa | sim | sim | 1 | 0 | — | 0 | — |
| l-b-1-quadros-b | 29 | test-az | certa | sim | sim | 2 | 0 | — | 0 | — |
| l-b-1-quadros-b | 30 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-reserva | 4 | reserved | E* | sim | ? | 0 | 0 | — | — | — |
| l-b-1-troca-a | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-troca-a | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-b-1-troca-a | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-troca-b | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-1-troca-b | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-b-1-troca-b | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-b-2-quadros-a | 27 | test-topazio | certa | sim | sim | 1 | 0 | — | 0 | — |
| l-b-2-quadros-a | 29 | test-az | certa | sim | sim | 2 | 1 | — | 1 | — |
| l-b-2-quadros-a | 30 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-b-2-quadros-b | 27 | test-topazio | certa | sim | sim | 1 | 0 | — | 0 | — |
| l-b-2-quadros-b | 29 | test-az | certa | sim | sim | 2 | 1 | — | 0 | — |
| l-b-2-quadros-b | 30 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-beam-01 | 4 | q | E † | 1/1 | 0/1 | 2 | 0 | — | — | — |
| l-c-1-beam-02 | 4 | q | certa † ≈ | 1/1 | 1/1 | 3 | 0 | — | — | — |
| l-c-1-beam-03 | 6 | q | certa ≈ | 2/2 | 1/2 | 4 | 0 | — | — | — |
| l-c-1-beam-04 | 4 | q | U | 1/1 | 1/1 | 6 | 2 | — | — | — |
| l-c-1-beam-05 | 4 | q | certa | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-c-1-beam-06 | 4 | q | certa ≈ | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-c-1-beam-06-cf | 4 | q | certa ≈ | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-c-1-beam-07 | 4 | q | certa † | 1/1 | 1/1 | 2 | 1 | — | — | — |
| l-c-1-beam-08 | 4 | q | U | 1/1 | 1/1 | 4 | 2 | — | — | — |
| l-c-1-espacado-a | 57 | test-topazio | certa | sim | sim | 1 | 0 | — | 0 | — |
| l-c-1-espacado-a | 59 | test-az | certa | sim | sim | 2 | 0 | — | 1 | — |
| l-c-1-espacado-a | 60 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-c-1-job-ditado | 4 | test-familia | certa | sim | sim | 3 | 1 | 0 | 1 | — |
| l-c-1-job-ficha-a | 4 | test-familia | E | sim | ? | 1 | 0 | 0 | 1 | — |
| l-c-1-job-ficha-a | 5 | test-excecao | U | ? | sim | 0 | 0 | 0 | 1 | — |
| l-c-1-job-ficha-a | 6 | test-adaptacao | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-job-ficha-a | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-job-ficha-b | 4 | test-familia | certa | sim | sim | 3 | 1 | 0 | 1 | — |
| l-c-1-job-ficha-b | 5 | test-excecao | certa | ? | sim | 0 | 0 | 0 | 0 | — |
| l-c-1-job-ficha-b | 6 | test-adaptacao | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-job-ficha-b | 8 | test-normal | certa | sim | sim | 1 | 0 | 0 | 1 | — |
| l-c-1-job-mosaico-a | 4 | test-familia | E | sim | ? | 4 | 1 | 0 | 1 | — |
| l-c-1-job-mosaico-a | 5 | test-pares | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-job-mosaico-a | 6 | test-impares | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-job-mosaico-a | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-job-mosaico-b | 4 | test-familia | U | sim | sim | 5 | 2 | 0 | 0 | — |
| l-c-1-job-mosaico-b | 5 | test-pares | certa | sim | ? | 0 | 0 | 0 | 0 | — |
| l-c-1-job-mosaico-b | 6 | test-impares | U* | sim | ? | 0 | 0 | 0 | 0 | — |
| l-c-1-job-mosaico-b | 8 | test-normal | U* | sim | ? | 1 | 0 | 0 | 0 | — |
| l-c-1-job-semanas | 5 | test-familia | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-1-lme-01 | 4 | q | E | 1/1 | 0/1 | 1 | 0 | — | — | — |
| l-c-1-lme-02 | 4 | q | certa | 1/1 | 1/1 | 2 | 0 | — | — | — |
| l-c-1-lme-02-cf | 4 | q | certa | 1/1 | 1/1 | 2 | 0 | — | — | — |
| l-c-1-lme-03 | 6 | q | E | 2/2 | 1/2 | 5 | 3 | — | — | — |
| l-c-1-lme-04 | 4 | q | certa | 1/1 | 0/1 | 2 | 0 | — | — | — |
| l-c-1-lme-05 | 4 | q | certa ≈ | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-c-1-lme-06 | 4 | q | certa ≈ | 1/1 | 1/1 | 1 | 0 | — | — | — |
| l-c-1-lme-07 | 8 | q | certa ≈ | 3/3 | 3/3 | 6 | 3 | — | — | — |
| l-c-1-lme-08 | 4 | q | certa | 1/1 | 0/1 | 1 | 0 | — | — | — |
| l-c-1-perda-a | 6 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-perda-a | 9 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-c-1-perda-a | 10 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-perda-b | 6 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-perda-b | 9 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-c-1-perda-b | 10 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-reserva | 4 | reserved | certa | sim | ? | 0 | 0 | — | — | — |
| l-c-1-troca-a | 6 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-troca-a | 9 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-c-1-troca-a | 10 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-troca-b | 7 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-1-troca-b | 10 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-c-1-troca-b | 11 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-c-2-job-ficha-a | 4 | test-familia | E* | sim | ? | 1 | 0 | 0 | 1 | — |
| l-c-2-job-ficha-a | 5 | test-excecao | certa | ? | sim | 1 | 0 | 0 | 0 | — |
| l-c-2-job-ficha-a | 6 | test-adaptacao | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-2-job-ficha-a | 8 | test-normal | E* | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-2-job-ficha-b | 4 | test-familia | certa | sim | sim | 3 | 2 | 0 | 1 | — |
| l-c-2-job-ficha-b | 5 | test-excecao | certa | ? | sim | 0 | 0 | 0 | 0 | — |
| l-c-2-job-ficha-b | 6 | test-adaptacao | certa | sim | ? | 0 | 0 | 0 | 1 | — |
| l-c-2-job-ficha-b | 8 | test-normal | certa | sim | sim | 1 | 0 | 0 | 1 | — |
| l-f-1-quadros-a | 27 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-f-1-quadros-a | 29 | test-az | certa | sim | ? | 0 | 0 | — | 1 | — |
| l-f-1-quadros-a | 30 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-f-1-quadros-b | 27 | test-topazio | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-f-1-quadros-b | 29 | test-az | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-f-1-quadros-b | 30 | test-repeticao | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-j-1-job-ditado | 6 | test-familia | U | sim | sim | 1 | 1 | 0 | 0 | — |
| l-j-1-job-ficha-a | 6 | test-familia | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-1-job-ficha-a | 8 | test-excecao | U | ? | sim | 1 | 1 | 1 | 1 | — |
| l-j-1-job-ficha-a | 10 | test-adaptacao | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-1-job-ficha-a | 13 | test-normal | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-1-job-ficha-b | 6 | test-familia | U | sim | sim | 1 | 1 | 1 | 0 | — |
| l-j-1-job-ficha-b | 7 | test-excecao | certa | ? | sim | 1 | 1 | 1 | 0 | — |
| l-j-1-job-ficha-b | 8 | test-adaptacao | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-1-job-ficha-b | 11 | test-normal | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-1-job-mosaico-a | 6 | test-familia | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-1-job-mosaico-a | 8 | test-pares | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-1-job-mosaico-a | 10 | test-impares | certa | sim | ? | 1 | 1 | 1 | 0 | — |
| l-j-1-job-mosaico-a | 13 | test-normal | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-1-job-mosaico-b | 6 | test-familia | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-1-job-mosaico-b | 8 | test-pares | certa | sim | ? | 1 | 1 | 1 | 0 | — |
| l-j-1-job-mosaico-b | 10 | test-impares | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-1-job-mosaico-b | 13 | test-normal | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-1-job-semanas | 8 | test-familia | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-j-2-job-ficha-a | 6 | test-familia | U | sim | sim | 1 | 1 | 1 | 0 | — |
| l-j-2-job-ficha-a | 7 | test-excecao | certa | ? | sim | 1 | 1 | 1 | 0 | — |
| l-j-2-job-ficha-a | 8 | test-adaptacao | U | sim | sim | 1 | 1 | 1 | 0 | — |
| l-j-2-job-ficha-a | 10 | test-normal | U | sim | sim | 2 | 1 | 1 | 0 | — |
| l-j-2-job-ficha-b | 6 | test-familia | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-2-job-ficha-b | 8 | test-excecao | certa | ? | sim | 1 | 1 | 1 | 0 | — |
| l-j-2-job-ficha-b | 10 | test-adaptacao | certa | sim | sim | 1 | 1 | 1 | 1 | — |
| l-j-2-job-ficha-b | 13 | test-normal | certa | sim | ? | 1 | 1 | 1 | 1 | — |
| l-n-1-espacado-a | 57 | test-topazio | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-espacado-a | 59 | test-az | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-espacado-a | 60 | test-repeticao | excluída | ? | ? | 0 | 0 | — | 0 | prior-action |
| l-n-1-quadros-a | 27 | test-topazio | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-quadros-a | 29 | test-az | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-quadros-a | 30 | test-repeticao | excluída | ? | ? | 0 | 0 | — | 0 | prior-action |
| l-n-1-quadros-b | 27 | test-topazio | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-quadros-b | 29 | test-az | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-quadros-b | 30 | test-repeticao | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-1-reserva | 4 | reserved | E* | sim | ? | 0 | 0 | — | — | — |
| l-n-2-quadros-a | 27 | test-topazio | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-2-quadros-a | 29 | test-az | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-2-quadros-a | 30 | test-repeticao | excluída | ? | ? | 0 | 0 | — | 0 | prior-action |
| l-n-2-quadros-b | 27 | test-topazio | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-2-quadros-b | 29 | test-az | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-n-2-quadros-b | 30 | test-repeticao | E* | sim | ? | 0 | 0 | — | 0 | — |
| l-o-1-quadros-a | 27 | test-topazio | certa | sim | sim | 0 | 0 | — | 0 | — |
| l-o-1-quadros-a | 29 | test-az | certa | sim | sim | 0 | 0 | — | 1 | — |
| l-o-1-quadros-a | 30 | test-repeticao | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-o-1-quadros-b | 27 | test-topazio | certa | sim | sim | 0 | 0 | — | 0 | — |
| l-o-1-quadros-b | 29 | test-az | certa | sim | sim | 0 | 0 | — | 0 | — |
| l-o-1-quadros-b | 30 | test-repeticao | certa | sim | sim | 0 | 0 | — | 0 | — |
| l-r-1-perda-a | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-perda-a | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-r-1-perda-a | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-perda-b | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-perda-b | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-r-1-perda-b | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-troca-a | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-troca-a | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-r-1-troca-a | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-troca-b | 4 | test-agenda | certa | sim | ? | 0 | 0 | — | 0 | — |
| l-r-1-troca-b | 7 | test-retomar | certa | ? | ? | 0 | 0 | — | 0 | — |
| l-r-1-troca-b | 8 | test-cor | certa | sim | ? | 0 | 0 | — | 0 | — |
