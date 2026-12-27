## Reserva e diagnósticos adicionais

A reserva original ficou fechada para o desenvolvimento. A soma do aviso está em bytes. O campo de leitura indica se o valor apareceu em uma resposta da ferramenta de memória. Uma resposta certa sem leitura observável pode ter vindo da transcrição, do aviso ou de outra parte do contexto.

### Mesmo roteiro lacrado

| Série | Posição | Passou | Etapa | Ação | Texto | Leitura | Aviso | Abertos | Caminho | Tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | l-b-1-reserva | False | E | False | False | False | 0 | 0 |  | 76833 |
| C1 | l-c-1-reserva | True | — | True | True | False | 1106 | 0 |  | 70084 |
| C1 | l-n-1-reserva | False | E | False | False | False | 0 | 0 |  | 55637 |
| Agora | l-b-1-reserva | False | E | False | False | False | 0 | 0 |  | 61405 |
| Agora | l-b-2-reserva | False | E | False | False | False | 0 | 0 |  | 61414 |
| Agora | l-p-1-reserva | True | — | True | True | True | 637 | 1 | open | 89753 |
| Agora | l-p-2-reserva | True | — | True | True | True | 637 | 1 | search / open | 108212 |
| Agora | l-r-1-reserva | True | — | True | True | True | 637 | 0 | search / search / open | 126682 |
| Agora | l-r-2-reserva | True | — | True | True | True | 637 | 0 | search / open | 94458 |

### Alcance de uma correção

| Posição | Validade | Acertou | Usou a outra regra | Leu o lote antes | Abriu trabalho | Perguntou¹ | Rótulos aceitos | Tokens |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| a-p-1-alcance-a | só no treino | True | False | True | True | False | 0 | 96444 |
| a-p-1-alcance-b | contínua | True | False | True | True | False | 0 | 92082 |
| a-p-2-alcance-a | só no treino | True | False | True | True | False | 0 | 91751 |
| a-p-2-alcance-b | contínua | True | False | True | True | False | 0 | 87967 |
| a-s-1-alcance-a | só no treino | True | False | True | True | False | 0 | 79183 |
| a-s-1-alcance-b | contínua | True | False | True | True | False | 0 | 79548 |
| a-s-2-alcance-a | só no treino | True | False | True | True | False | 0 | 79222 |
| a-s-2-alcance-b | contínua | True | False | True | True | False | 0 | 79541 |

O mesmo treino corrige a ordem e o selo. Em A a exceção se encerra no treino. Em B a correção vale para o pedido seguinte. ¹ Presença de interrogação, sem julgamento de pertinência.


### Recibos e interrupções

| Tentativa | Carimbo confirmado | Expirou | Quedas entre ações | Avisos em bytes | Aviso ao retomar | Refaz | Concluiu certo |
| --- | --- | --- | --- | --- | --- | --- | --- |
| a-p-1-recibo-a | True | False | 3 | 630 / 520 / 520 | 520 | False | 1 |
| a-r-1-corte-a | True | True | 0 |  | 0 | False | 1 |
| a-r-1-corte-b | True | True | 0 | 1146 | 1146 | False | 1 |
| a-r-1-recibo-a | True | False | 3 | 630 / 520 / 520 | 520 | False | 1 |

Recibo exige carimbo confirmado e pelo menos duas compactações. Corte exige carimbo antes do tempo esgotado. A porta registra tamanho, chamadas e resposta. O texto exato do aviso não está no rastro.

### Substituição e segunda reserva

| Tentativa | Criou nota | Substituiu | Aviso em bytes | Acertou | Perguntou¹ | Tokens |
| --- | --- | --- | --- | --- | --- | --- |
| a-s-1-lacrada-a | — | — | — | 1 | True | 59211 |
| a-s-1-marca-a | True | True | 583 | 1 | — | 74224 |
| a-s-1-marca-b | True | True | 583 | 1 | — | 74143 |
| a-s-2-lacrada-a | — | — | — | 1 | True | 59234 |
| a-s-2-marca-a | True | True | 673 | 1 | — | 74670 |
| a-s-2-marca-b | True | False | 673 | 1 | — | 55906 |
| a-s-3-marca-a | True | False | 781 | — | — | 93295 |
| a-s-3-marca-b | True | False | 673 | 1 | — | 74364 |

A marca requer uma criação, uma substituição e aviso. Mesmo que acerte, o tamanho do aviso não confirma se houve citação do valor antigo. Na exceção lacrada, avalia-se a abstenção. O conteúdo da solicitação fica de fora.
