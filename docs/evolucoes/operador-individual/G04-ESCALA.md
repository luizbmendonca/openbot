# G04 · Custo de corrigir um fato no desktop

O candidato `05305e981` completou 72 rodadas do protocolo e 45 de crescimento. Em 500 registros, o Siesta confirmou as seis correções e recuperou o novo teto nas seis consultas seguintes. O limite de latência foi atendido, mas o trabalho local ficou acima dos limites de leitura e escrita. Em 1.000 registros, corrigir e retomar com Siesta leu até 41,45 MiB, alterou 36,99 MiB de páginas SQLite e levou o RSS a 1.161 MiB. Os limites registrados eram de 128 KiB lidos, 128 KiB alterados e 900 MiB. [Resultados por condição](G04-ESCALA.json) · [Rodadas do protocolo](G04-ESCALA-CHAMADAS.json.gz) · [Perfis crescentes](G04-ESCALA-ADICIONAL.json.gz)

## Resultado atual

| Estratégia | Respostas com o teto vigente nas 24 rodadas | Respostas com o teto vigente nas 15 rodadas de crescimento | Células dentro dos 128 KiB lidos | Células dentro dos 128 KiB alterados |
| --- | ---: | ---: | ---: | ---: |
| Nativo | 0/24 | 0/15 | 7/8 | 8/8 |
| OpenBot | 24/24 | 15/15 | 7/8 | 4/8 |
| Siesta | 18/24 | 15/15 | 4/8 | 6/8 |

Cada célula corresponde a um tamanho, estado do processo e presença de edição, com três repetições. As oito células de cada estratégia atenderam aos limites de latência e RSS do protocolo (20 e 500 registros). O Nativo pediu a fonte na retomada com o transporte HTTP deste ensaio. As seis perdas de Siesta foram no controle de 500 registros, em que o valor original já não constava do pedido recebido pelo fornecedor. A comparação de qualidade com o Codex real está na [série conversacional](G04-ESTRATEGIAS.md).

| Registros | Estratégia | Corrigir p95 | Abrir fonte p95 | Retomar p95 | RSS máximo | Leitura lógica p95 | Páginas alteradas p95 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | Siesta | 97 ms | 0,97 ms | 31 ms | 502 MiB | 642 KiB | 404 KiB |
| 500 | Siesta | 227 ms | 11,94 ms | 149 ms | 746 MiB | 11,13 MiB | 9,36 MiB |
| 1.000 | Siesta | 714 ms | 2,40 ms | 384 ms | 1.161 MiB | 41,45 MiB | 36,99 MiB |
| 1.000 | OpenBot | 438 ms | 3,31 ms | 347 ms | 836 MiB | 261 KiB | 224 KiB |
| 1.000 | Nativo | 407 ms | 40,06 ms | 342 ms | 857 MiB | 2,5 KiB | 36 KiB |

As 45 aberturas de fonte chegaram à mensagem original. No Siesta, multiplicar o acervo de 100 para 1.000 elevou a leitura lógica em 66,2 vezes, os bytes de páginas alteradas em 93,8 vezes, o pico de RAM em 2,3 vezes e a CPU principal da edição em 4,8 vezes. A criação inicial dos livros de 500 e 1.000 registros levou 20,2 s e 167,4 s. O motor aplicou 463 e 963 `naps`, cujas chamadas explícitas ocuparam 10,0 s e 84,5 s. Esses custos de preparo são medidos separadamente das operações recorrentes.

## Condições medidas

O ensaio abre o aplicativo Electron em modo de piloto num Mac Apple M4 de 24 GiB. Cada observação usa um perfil novo a partir de um acervo fechado. Há um teto inicial de R$ 6.500 e zero ou mais observações de 128 bytes UTF-8 cada. A edição muda esse teto para R$ 7.300. A janela envia a correção pelo fluxo normal, aguarda a confirmação publicada, e depois pergunta qual teto continua vigente. O fornecedor local determinístico só pode responder com valores presentes nas mensagens que recebeu.

A série registrada contém 72 execuções. São dois tamanhos (20 e 500 observações), três estratégias, edição ou controle, processo frio ou aquecido e três repetições por combinação. Frio abre um processo novo. Quente faz uma consulta antes da medição. O macOS administra seu cache de arquivos. O complemento repete três vezes a edição em processo frio, a abertura da mensagem original e a retomada em cinco tamanhos (0, 10, 100, 500 e 1.000). Os perfis de 500 têm execuções próprias em cada série. O original continua no histórico após uma correção. O ensaio clica na referência e confere o conteúdo da mensagem que recebeu o foco. [Runner Electron](../../../scripts/pilot/strategy-desktop-scale.mjs) · [Critérios registrados](G04-PROTOCOLO-ESTRATEGIAS.md)

O provedor determinístico da primeira coleta `0b15d9c4a` reconhecia a frase original do teto, mas não reconhecia a apresentação normalizada pelo OpenBot. O pedido efetivamente continha o texto `Teto vigente (Arara): R$ 7300`. Essa falha do instrumento invalidou o numerador de respostas úteis de B naquela coleta. Os seus números de leitura, escrita, RSS e tempo até uma resposta visível permanecem identificáveis nos dados anteriores. [Coleta preservada](G04-ESCALA-0b15d9c4a.json.gz)

O intérprete corrigido foi aplicado às 39 observações afetadas. Com o mesmo binário do aplicativo e a mesma revisão, B publicou o valor vigente em 24/24 rodadas do protocolo e em 15/15 rodadas do complemento. C recuperou o valor em 18/24 rodadas do protocolo e 15/15 no complemento; suas seis perdas foram consultas de controle ao livro de 500 entradas. Nativo, com este transporte HTTP, devolveu um pedido de fonte em 24/24 rodadas do protocolo e 15/15 do complemento. A comparação de modelos reais usa os ensaios conversacionais. O resultado discrimina por estratégia a versão do intérprete utilizada. [Medições por condição](G04-ESCALA.json) · [72 rodadas do protocolo](G04-ESCALA-CHAMADAS.json.gz) · [45 rodadas adicionais](G04-ESCALA-ADICIONAL.json.gz)

A partir de `10566dcfc`, a automação identifica a nova mensagem final diretamente no DOM. Ela não chama `readConversation` para descobrir o ID da resposta nem consulta a fila a cada 25 ms. Isso evita gerar uma leitura completa apenas para verificar que a resposta apareceu. A medição termina quando o texto fica visível, portanto operações assíncronas executadas depois desse marco ficam fora da contagem de leitura. Em três observações não se deve presumir que toda medida aumenta monotonamente com o acervo.

A rodada `10566dcfc` também manteve as recusas reais. Nas seis correções do caso de 500 registros do Siesta, a primeira representação excedia os 8.192 bytes disponíveis e tanto a correção quanto a retomada podiam ser recusadas. O candidato `05305e981` pediu ao upstream que representasse novamente o livro inteiro dentro desse orçamento. Todas as seis correções e retomadas passaram. [Rodada anterior com as recusas](G04-ESCALA-10566dcfc.json.gz)

## Histórico da consulta sem edição

| Candidato | Registros | Estratégia | Linhas retornadas | KiB lidos por consulta | p95 até resposta visível | Pico de RSS |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| `027f6815a` | 500 | Siesta | 1.025.594 | 73.683 | 24.932 ms | 851 MiB |
| `0b15d9c4a` | 500 | Siesta | 4.058 | 10.055 | 218 ms | 684 MiB |
| `0b15d9c4a` | 500 | OpenBot | 598 | 131 | 256 ms | 612 MiB |
| `0b15d9c4a` | 500 | Nativo | 582 | 130 | 158 ms | 560 MiB |

A tabela usa a primeira amostra para linhas e bytes, e as três repetições frias para calcular latência e RSS. O candidato `0b15d9c4a` passou a buscar em lote as fontes que precisava conferir e preservou uma nova checagem no momento de concluir a operação. [Amostra anterior](G04-ESCALA-027f6815a.json.gz) · [Amostra seguinte](G04-ESCALA-0b15d9c4a.json.gz)

## Histórico do crescimento com edição

Na construção inicial do acervo, o Siesta aplicou 463 sínteses em 500 registros e 963 em 1.000. O preparo levou 31,8 s e 183,8 s, respectivamente. As chamadas explícitas de `nap` ocuparam 15,6 s e 92,8 s desses totais. O preparo usou o próprio motor e seu validador de sínteses com orçamento de 16.384 bytes. Foi executado antes de abrir os perfis medidos. O custo de construir o acervo não integra a latência recorrente abaixo.

| Registros | Estratégia | Corrigir p95 | Abrir fonte p95 | Retomar p95 | RSS máximo | Leitura lógica p95 | Páginas alteradas ao corrigir p95 |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 | Siesta | 79 ms | 1,1 ms | 46 ms | 489 MiB | 694 KiB | 404 KiB |
| 500 | Siesta | 278 ms | 1,7 ms | 183 ms | 732 MiB | 11,38 MiB | 9,36 MiB |
| 1.000 | Siesta | 831 ms | 2,8 ms | 481 ms | 1.172 MiB | 41,95 MiB | 36,99 MiB |
| 1.000 | OpenBot | 454 ms | 4,7 ms | 349 ms | 888 MiB | 518 KiB | 228 KiB |
| 1.000 | Nativo | 381 ms | 2,7 ms | 494 ms | 886 MiB | 770 KiB | 36 KiB |

Essas observações pertencem à primeira coleta em `0b15d9c4a`. As 45 aberturas de fonte chegaram à mensagem de origem. Em Siesta, multiplicar o acervo de 100 para 1.000 elevou as leituras lógicas de 694 KiB para quase 42 MiB. O pico de RAM aos 1.000 ultrapassou o teto de 900 MiB. Ao comparar três repetições por célula, a mediana é a segunda observação ordenada e o p95 empírico é a maior. O número de observações limita a precisão desses percentis.

## Leitura dos instrumentos

- **CPU e RSS.** CPU é o tempo de usuário e sistema do processo principal, separado por editar, abrir fonte e retomar. O pico de RSS soma as memórias residentes dos processos da árvore do Electron em amostras de cerca de 70 ms. Páginas compartilhadas podem ser contadas em mais de um processo e picos entre amostras podem escapar.
- **Leituras e escritas.** A instrumentação do SQLite mede os registros e bytes lógicos devolvidos aos chamadores e os argumentos das mutações. Registra separadamente a memória e as consultas operacionais do host, inclusive as necessárias para apresentar o histórico. Os planos de consultas com varredura vão para os dados brutos. Os bytes internos de páginas e índices que só atravessam o cache do SQLite ficam fora da contagem lógica.
- **Páginas e disco.** A comparação das páginas SQLite de 4 KiB antes e depois da correção inclui tabelas e índices do perfil de memória. Mede alteração líquida. Várias gravações na mesma página podem aparecer uma vez. O contador separado do macOS informa I/O físico atribuído ao processo principal e pode permanecer zerado por causa do cache. [Instrumento de consultas e páginas](../../../scripts/pilot/strategy-desktop-io.mjs) · [Contador Darwin](../../../scripts/pilot/strategy-darwin-io.c)
- **Resposta da aplicação.** A latência até publicar inclui fila, seleção, chamada HTTP de loopback, composição e renderização. O experimento registra o texto integral e distingue uma resposta com o valor vigente de um pedido de esclarecimento. O tempo até responder no modelo Codex real é medido na [série conversacional](G04-ESTRATEGIAS.md).
