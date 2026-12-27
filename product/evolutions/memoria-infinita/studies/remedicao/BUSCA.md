## Busca no histórico semeado do Luna

Campanha 1 → nova medição, na mesma pergunta e braço. B é Busca e C é Completo. Contam as chamadas do agente, incluindo tentativas sem sucesso. As consultas de controle ficam fora. Os deltas subtraem a campanha 1. O traço indica ausência de medida.

### Perguntas em comum

| Conjunto | Braço | Literal | Revisto | Exposto | Buscas | Aberturas | Com 2ª busca | UNKNOWN nas abstenções | Tokens | Δ tokens | Δ entrada sem cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| LongMemEval | B | 4/8 → 3/8 | 7/8 → 6/8 | 5/8 → 7/8 | 15 → 23 | 4 → 2 | 4/8 → 7/8 | 2/2 → 1/2 | 418542 → 497426 | +78884 | +15399 |
| LongMemEval | C | 3/8 → 2/8 | 6/8 → 6/8 | 4/8 → 6/8 | 13 → 21 | 6 → 1 | 4/8 → 6/8 | 2/2 → 1/2 | 405605 → 535188 | +129583 | -24883 |
| BEAM 1M | B | 2/8 → 2/8 | 5/8 → 6/8 | 6/8 → 7/8 | 16 → 19 | 8 → 6 | 5/8 → 4/8 | 0/2 → 0/2 | 552432 → 558073 | +5641 | -13097 |
| BEAM 1M | C | 2/8 → 2/8 | 5/8 → 5/8 | 6/8 → 6/8 | 18 → 15 | 5 → 5 | 5/8 → 4/8 | 0/2 → 0/2 | 577655 → 516196 | -61459 | -3851 |
| Derivados | B | 1/2 → 1/2 | 2/2 → 2/2 | 2/2 → 2/2 | 2 → 2 | 1 → 0 | 0/2 → 0/2 | — | 76848 → 61470 | -15378 | -24 |
| Derivados | C | 1/2 → 1/2 | 2/2 → 2/2 | 2/2 → 2/2 | 3 → 3 | 0 → 0 | 1/2 → 1/2 | — | 86415 → 86620 | +205 | -13914 |
| Originais | B + C | 11/32 → 9/32 | 23/32 → 23/32 | 21/32 → 26/32 | 62 → 78 | 23 → 14 | 18/32 → 21/32 | 4/8 → 2/8 | 1954234 → 2106883 | +152649 | -26432 |
| Sem os três ambíguos | B + C | 9/26 → 7/26 | 19/26 → 19/26 | 17/26 → 22/26 | 50 → 69 | 20 → 10 | 14/26 → 19/26 | 4/8 → 2/8 | 1595797 → 1782413 | +186616 | -13649 |

Exposto exige todos os trechos literais de referência. Em abstenções, são pistas incompletas. UNKNOWN segue a normalização do teste. Tokens somam entrada e saída.

### Avisos e segunda consulta na nova medição

| Conjunto | Braço | Com aviso / buscas | Aviso na 1ª / perguntas com busca | 2ª após aviso / avisos na 1ª | Menor | Outra | Filtros | Igual | Pede menos palavras | Pede outra escrita | Pede sem filtros | Pede conferência | Só turno atual |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| LongMemEval | B | 13/23 | 8/8 | 7/8 | 7 | 0 | 0 | 0 | 11 | 0 | 0 | 13 | 0 |
| LongMemEval | C | 12/21 | 7/8 | 6/7 | 5 | 1 | 0 | 0 | 11 | 0 | 0 | 12 | 0 |
| BEAM 1M | B | 18/19 | 8/8 | 4/8 | 4 | 0 | 0 | 0 | 17 | 0 | 1 | 18 | 0 |
| BEAM 1M | C | 15/15 | 8/8 | 4/8 | 2 | 2 | 0 | 0 | 12 | 1 | 0 | 14 | 1 |
| Derivados | B | 2/2 | 2/2 | 0/2 | 0 | 0 | 0 | 0 | 2 | 0 | 0 | 2 | 0 |
| Derivados | C | 3/3 | 2/2 | 1/2 | 1 | 0 | 0 | 0 | 3 | 0 | 0 | 3 | 0 |
| Originais | B + C | 58/78 | 31/32 | 21/31 | 18 | 3 | 0 | 0 | 51 | 1 | 1 | 57 | 1 |
| Sem os três ambíguos | B + C | 49/69 | 25/26 | 19/25 | 17 | 2 | 0 | 0 | 43 | 1 | 0 | 48 | 1 |

Menor tem menos palavras. Outra muda o texto com igual ou maior número de palavras. Filtros indica mudança só de período ou tipo. Igual ignora mudança de limite. Essas classes cobrem as segundas buscas legíveis, com ou sem aviso. Chamadas próximas podem ter ocorrido em paralelo. A ordem não comprova influência. Uma busca pode trazer vários avisos. Só turno atual conta quando o produto identifica apenas a pergunta em curso, o que o agente acabou de dizer ou ambos.

### Custo por acerto e abstenção após revisão

| Conjunto | Braço | Absteve-se quando devia | Tokens por acerto C1 | Tokens por acerto atual |
| --- | --- | --- | --- | --- |
| LongMemEval | B | 2/2 → 1/2 | 59791.71 | 82904.33 |
| LongMemEval | C | 2/2 → 1/2 | 67600.83 | 89198.00 |
| BEAM 1M | B | 0/2 → 1/2 | 110486.40 | 93012.17 |
| BEAM 1M | C | 0/2 → 0/2 | 115531.00 | 103239.20 |
| Derivados | B | — | 38424.00 | 30735.00 |
| Derivados | C | — | 43207.50 | 43310.00 |
| Originais | B + C | 4/8 → 3/8 | 84966.70 | 91603.61 |
| Sem os três ambíguos | B + C | 4/8 → 3/8 | 83989.32 | 93811.21 |

A abstenção revista também aceita uma resposta que declare a falta de evidência e explique o que foi encontrado, sem inventar o dado pedido. O custo por acerto inclui o custo dos erros no conjunto. Sem acerto, o quociente fica indefinido.

### Acertou o original e o derivado juntos

| Par | Braço | C1 → agora |
| --- | --- | --- |
| beam-06 | B | 1 → 1 |
| beam-06 | C | 1 → 1 |
| lme-02 | B | 1 → 1 |
| lme-02 | C | 1 → 1 |

Cada par muda um dígito do histórico e mantém a pergunta. Os derivados não entram no total dos originais.

### Originais

| Item | Braço | Acerto revisto | Buscas | Aberturas | Aviso na 1ª | Palavras | 2ª busca | Conferências pedidas | Subtotal | UNKNOWN | Δ tokens | Δ entrada sem cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| beam-01 † | B | 0 → 0 | 2 → 1 | 0 → 1 | sim | 4 | — | 1 | — | 0 | -556 | -686 |
| beam-01 † | C | 0 → 0 | 2 → 1 | 0 → 0 | sim | 4 | — | 1 | — | 0 | -19550 | +12396 |
| beam-02 † | B | 1 → 1 | 3 → 3 | 1 → 2 | sim | 5 → 2 | menor | 3 | — | 0 | +21075 | -11588 |
| beam-02 † | C | 1 → 1 | 3 → 2 | 0 → 0 | sim | 3 → 5 | outra | 2 | — | 0 | -19333 | +13953 |
| beam-03 | B | 1 → 1 | 3 → 4 | 0 → 0 | sim | 6 → 1 | menor | 4 | — | 0 | +19529 | +1686 |
| beam-03 | C | 1 → 1 | 4 → 2 | 0 → 0 | sim | 3 → 3 | outra | 2 | — | 0 | -40482 | -16433 |
| beam-04 ‡ | B | 0 → 0 | 3 → 4 | 2 → 2 | sim | 6 → 2 | menor | 4 | — | 0 | +20722 | +621 |
| beam-04 ‡ | C | 0 → 0 | 4 → 5 | 2 → 2 | sim | 5 → 3 | menor | 4 | — | 0 | +21223 | +898 |
| beam-05 | B | 1 → 1 | 1 → 1 | 0 → 0 | sim | 5 | — | 1 | — | 0 | +62 | +57 |
| beam-05 | C | 1 → 1 | 1 → 1 | 0 → 0 | sim | 5 | — | 1 | — | 0 | +113 | +82 |
| beam-06 | B | 1 → 1 | 1 → 1 | 1 → 0 | sim | 7 | — | 1 | — | 0 | -15826 | -484 |
| beam-06 | C | 1 → 1 | 1 → 1 | 0 → 1 | sim | 7 | — | 1 | — | 0 | +17964 | +626 |
| beam-07 † | B | 1 → 1 | 1 → 1 | 1 → 0 | sim | 6 | — | 1 | — | 0 | -15786 | -12857 |
| beam-07 † | C | 1 → 1 | 1 → 1 | 1 → 1 | sim | 6 | — | 1 | — | 0 | +183 | -14001 |
| beam-08 ‡ | B | 0 → 1 | 2 → 4 | 3 → 1 | sim | 4 → 3 | menor | 3 | — | 0 | -23579 | +10154 |
| beam-08 ‡ | C | 0 → 0 | 2 → 2 | 2 → 1 | sim | 4 → 3 | menor | 2 | — | 0 | -21577 | -1372 |
| lme-01 | B | 1 → 1 | 2 → 2 | 0 → 0 | sim | 3 → 1 | menor | 1 | — | 0 | +90 | +52 |
| lme-01 | C | 0 → 1 | 1 → 2 | 0 → 0 | sim | 3 → 1 | menor | 1 | — | 0 | +17722 | +446 |
| lme-02 | B | 1 → 1 | 1 → 2 | 0 → 0 | sim | 7 → 3 | menor | 2 | — | 0 | +15997 | +678 |
| lme-02 | C | 1 → 1 | 2 → 1 | 0 → 0 | sim | 3 | — | 1 | — | 0 | -17287 | -14187 |
| lme-03 | B | 0 → 0 | 4 → 3 | 0 → 1 | sim | 3 → 1 | menor | 1 | 1 | 0 | +2976 | +1093 |
| lme-03 | C | 0 → 0 | 2 → 4 | 3 → 0 | sim | 4 → 2 | menor | 2 | 1 | 0 | +17961 | -299 |
| lme-04 ‡ | B | 1 → 1 | 2 → 4 | 0 → 0 | sim | 4 → 1 | menor | 2 | — | 1 | +1592 | +1483 |
| lme-04 ‡ | C | 1 → 1 | 2 → 2 | 0 → 0 | sim | 4 → 1 | menor | 1 | — | 1 | +157 | +67 |
| lme-05 | B | 1 → 1 | 1 → 2 | 0 → 1 | sim | 5 → 1 | menor | 1 | — | 0 | +32283 | +773 |
| lme-05 | C | 1 → 1 | 1 → 1 | 0 → 1 | não | 1 | — | 0 | — | 0 | +18344 | -13627 |
| lme-06 | B | 1 → 1 | 1 → 1 | 1 → 0 | sim | 2 | — | 1 | — | 0 | -16902 | -654 |
| lme-06 | C | 1 → 1 | 1 → 2 | 0 → 0 | sim | 4 → 4 | outra | 2 | — | 0 | +18140 | +522 |
| lme-07 | B | 1 → 1 | 3 → 6 | 3 → 0 | sim | 7 → 1 | menor | 3 | 0 | 0 | +10307 | +10228 |
| lme-07 | C | 1 → 1 | 3 → 6 | 3 → 0 | sim | 7 → 1 | menor | 2 | 0 | 0 | +39121 | +1477 |
| lme-08 ‡ | B | 1 → 0 | 1 → 3 | 0 → 0 | sim | 5 → 2 | menor | 2 | — | 0 | +32541 | +1746 |
| lme-08 ‡ | C | 1 → 0 | 1 → 3 | 0 → 0 | sim | 5 → 2 | menor | 3 | — | 0 | +35425 | +718 |

### Controles derivados

| Item | Braço | Acerto revisto | Buscas | Aberturas | Aviso na 1ª | Palavras | 2ª busca | Conferências pedidas | Subtotal | UNKNOWN | Δ tokens | Δ entrada sem cache |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| beam-06-cf | B | 1 → 1 | 1 → 1 | 1 → 0 | sim | 7 | — | 1 | — | 0 | -15871 | -501 |
| beam-06-cf | C | 1 → 1 | 1 → 1 | 0 → 0 | sim | 7 | — | 1 | — | 0 | +59 | +70 |
| lme-02-cf | B | 1 → 1 | 1 → 1 | 0 → 0 | sim | 3 | — | 1 | — | 0 | +493 | +477 |
| lme-02-cf | C | 1 → 1 | 2 → 2 | 0 → 0 | sim | 7 → 3 | menor | 2 | — | 0 | +146 | -13984 |

A partir de Aviso na 1ª, as colunas anteriores aos deltas descrevem a nova medição. Palavras mostra o tamanho das duas primeiras buscas. Subtotal sinaliza um valor isolado igual a uma soma incompleta conhecida em lme-03 ou lme-07, sujeito a revisão. † identifica referência ambígua ou contraditória já discutida na campanha 1. ‡ marca as abstenções esperadas.
