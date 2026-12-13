# G04 · Custo de corrigir um fato no desktop

No candidato `0b15d9c4a`, consultar um livro Siesta de 500 registros em processo frio levou até 218 ms, frente a 24.932 ms no candidato anterior. A consulta ainda entregou 9,82 MiB de dados do SQLite ao processo do Electron. O limite registrado era de 128 KiB por rodada. Uma mensagem pequena enviada ao modelo, por si só, não demonstra que a leitura e a escrita do livro ficaram limitadas à alteração.

## Condições medidas

O ensaio abre o aplicativo Electron em modo de piloto num Mac Apple M4 de 24 GiB. Cada observação usa um perfil novo a partir de um acervo fechado. Há um teto inicial de R$ 6.500 e zero ou mais observações de 128 bytes UTF-8 cada. A edição muda esse teto para R$ 7.300. A janela envia a correção pelo fluxo normal, aguarda a confirmação publicada, e depois pergunta qual teto continua vigente. O fornecedor local determinístico só pode responder com valores presentes nas mensagens que recebeu.

A série registrada contém 72 execuções. São dois tamanhos (20 e 500 observações), três estratégias, edição ou controle, processo frio ou aquecido e três repetições por combinação. Frio abre um processo novo. Quente faz uma consulta antes da medição. O macOS administra seu cache de arquivos. O complemento repete três vezes a edição em processo frio, a abertura da mensagem original e a retomada em cinco tamanhos (0, 10, 100, 500 e 1.000). Os perfis de 500 têm execuções próprias em cada série. O original continua no histórico após uma correção. O ensaio clica na referência e confere o conteúdo da mensagem que recebeu o foco. [Runner Electron](../../../scripts/pilot/strategy-desktop-scale.mjs) · [Critérios registrados](G04-PROTOCOLO-ESTRATEGIAS.md)

O provedor determinístico da primeira coleta `0b15d9c4a` reconhecia a frase original do teto, mas não reconhecia a apresentação normalizada pelo OpenBot. O pedido efetivamente continha o texto `Teto vigente (Arara): R$ 7300`. Essa falha do instrumento invalidou o numerador de respostas úteis de B naquela coleta. Os seus números de leitura, escrita, RSS e tempo até uma resposta visível permanecem identificáveis nos dados anteriores. [Coleta preservada](G04-ESCALA-0b15d9c4a.json.gz)

## Mudança observada na consulta sem edição

| Candidato | Registros | Estratégia | Linhas retornadas | KiB lidos por consulta | p95 até resposta visível | Pico de RSS |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| `027f6815a` | 500 | Siesta | 1.025.594 | 73.683 | 24.932 ms | 851 MiB |
| `0b15d9c4a` | 500 | Siesta | 4.058 | 10.055 | 218 ms | 684 MiB |
| `0b15d9c4a` | 500 | OpenBot | 598 | 131 | 256 ms | 612 MiB |
| `0b15d9c4a` | 500 | Nativo | 582 | 130 | 158 ms | 560 MiB |

A tabela usa a primeira amostra para linhas e bytes, e as três repetições frias para calcular latência e RSS. O candidato `0b15d9c4a` passou a buscar em lote as fontes que precisava conferir e preservou uma nova checagem no momento de concluir a operação. [Amostra anterior](G04-ESCALA-027f6815a.json.gz) · [Amostra seguinte](G04-ESCALA-0b15d9c4a.json.gz)

## Crescimento com edição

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
