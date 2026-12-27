## Custo do primeiro pedido no Astra

Uma soma em perfil novo, com duas passagens previstas em ordens inversas. C1 é a campanha 1 e C2 é a nova medição. O traço indica dado ausente ou repetições incompatíveis. Padrão e Padrão sem rótulos estrearam em C2.

### Entrada da primeira requisição em tokens

| Braço | C1 | C2 | Δ C2 − C1 | Sobre Nativo em C1 | Sobre Nativo em C2 | Δ sobre Nativo |
| --- | --- | --- | --- | --- | --- | --- |
| Nativo | 14.756 | 14.748,5 | -7,5 | 0 | 0 | 0 |
| Busca | 16.203,5 | 16.198,5 | -5 | +1.447,5 | +1.450 | +2,5 |
| Retomada | 16.263 | 16.265,5 | +2,5 | +1.507 | +1.517 | +10 |
| Completo | 18.119 | 18.119 | 0 | +3.363 | +3.370,5 | +7,5 |
| Completo com lembranças | 18.172,5 | 18.182,5 | +10 | +3.416,5 | +3.434 | +17,5 |
| Padrão | — | 18.182,5 | — | — | +3.434 | — |
| Padrão sem rótulos | — | 18.175 | — | — | +3.426,5 | — |

A última coluna subtrai a diferença para o Nativo de C1 da diferença para o Nativo de C2. Assim, uma mudança comum a todos os braços não aparece como custo adicional da memória.

### Repetições e custo do turno

| Braço | Campanha | Certas | 1ª entrada R1 | 1ª entrada R2 | Entrada | Cache | Sem cache | Saída | Total | Ferramentas |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Nativo | C1 | 2/2 | 14.756 | 14.756 | 14.756 | 0 | 14.756 | 5 | 14.761 | 0 |
| Nativo | C2 | 2/2 | 14.746 | 14.751 | 14.748,5 | 0 | 14.748,5 | 5 | 14.753,5 | 0 |
| Busca | C1 | 2/2 | 16.206 | 16.201 | 16.203,5 | 6.656 | 9.547,5 | 5 | 16.208,5 | 0 |
| Busca | C2 | 2/2 | 16.196 | 16.201 | 16.198,5 | 0 | 16.198,5 | 5 | 16.203,5 | 0 |
| Retomada | C1 | 2/2 | 16.268 | 16.258 | 16.263 | 0 | 16.263 | 5 | 16.268 | 0 |
| Retomada | C2 | 2/2 | 16.268 | 16.263 | 16.265,5 | 0 | 16.265,5 | 5 | 16.270,5 | 0 |
| Completo | C1 | 2/2 | 18.119 | 18.119 | 18.119 | 0 | 18.119 | 5 | 18.124 | 0 |
| Completo | C2 | 2/2 | 18.124 | 18.114 | 18.119 | 0 | 18.119 | 5 | 18.124 | 0 |
| Completo com lembranças | C1 | 2/2 | 18.175 | 18.170 | 18.172,5 | 0 | 18.172,5 | 5 | 18.177,5 | 0 |
| Completo com lembranças | C2 | 2/2 | 18.185 | 18.180 | 18.182,5 | 0 | 18.182,5 | 5 | 18.187,5 | 0 |
| Padrão | C2 | 2/2 | 18.185 | 18.180 | 18.182,5 | 0 | 18.182,5 | 5 | 18.187,5 | 0 |
| Padrão sem rótulos | C2 | 2/2 | 18.180 | 18.170 | 18.175 | 0 | 18.175 | 5 | 18.180 | 0 |

R1 e R2 mostram as entradas iniciais de cada passagem. Os demais valores em tokens são medianas. Total inclui entrada, saída e eventual trabalho de fundo. Ferramentas soma as chamadas nas passagens. O cache pode atravessar perfis. Esta amostra mede a abertura da sessão e não permite estimar o custo por turno de uma conversa longa nem isolar o tamanho do caderno.
