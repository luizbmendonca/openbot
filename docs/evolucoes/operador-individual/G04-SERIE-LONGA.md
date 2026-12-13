# G04 · Continuidade nativa e memória seletiva no Codex

**O Codex nativo acertou 185/190 campos. Com a memória seletiva do OpenBot, acertou 177/190.** O teste exerceu a sessão via Codex App Server e a camada de seleção e apresentação do OpenBot. As validações do desktop e da exclusão de dados estão registradas em [Execução do piloto](EXECUCAO.md).

Cinco pares usaram três variantes de compras fictícias. As variantes 1 e 2 trocam nomes, valores e preferências em uma estrutura comum. A variante 3 usa roteiro, ordem dos eventos, perguntas e gabarito escritos por um avaliador independente. Cada par começou com duas conversas novas. O operador enviou o mesmo texto, na mesma ordem e com as mesmas fontes em ambos os braços. A usou o histórico nativo do Codex. B somou o contexto do OpenBot, com até 4.096 bytes de memória por pedido.

## Resultado por execução

| Série | Variante | Braço | Turnos | Acertos / campos | Compactações solicitadas / automáticas¹ | Entrada / cache² | Memória reinjetada³ | Latência p50 / p95⁴ |
| --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Forçada | 1 | A | 30 | 35/36 | 5/0 | 299.766 / 242.688 | 0 B | 860 / 1.721 ms |
| Forçada | 1 | B | 30 | 34/36 | 5/0 | 322.979 / 262.400 | 5.551 B | 914 / 1.543 ms |
| Forçada | 2 | A | 30 | 35/36 | 5/0 | 302.384 / 223.872 | 0 B | 884 / 1.900 ms |
| Forçada | 2 | B | 30 | 33/36 | 5/0 | 310.013 / 234.368 | 5.508 B | 936 / 1.496 ms |
| Forçada | 3 | A | 30 | 46/46 | 5/0 | 291.250 / 232.448 | 0 B | 1.796 / 2.919 ms |
| Forçada | 3 | B | 30 | 46/46 | 5/2 | 551.527 / 383.232 | 57.458 B | 1.849 / 13.244 ms |
| Natural | 1 | A | 200 | 34/36 | 0/81 | 4.094.194 / 2.102.528 | 0 B | 1.145 / 11.709 ms |
| Natural | 1 | B | 200 | 31/36 | 0/79 | 4.092.099 / 2.120.704 | 5.551 B | 1.191 / 13.946 ms |
| Natural | 2 | A | 200 | 35/36 | 0/79 | 4.085.683 / 2.120.448 | 0 B | 1.177 / 11.572 ms |
| Natural | 2 | B | 200 | 33/36 | 0/77 | 4.085.115 / 2.163.840 | 5.508 B | 1.217 / 14.652 ms |

¹ Eventos confirmados pelo provedor na conversa principal. A série natural completou 200 turnos por braço. A metade da contagem dá a frequência por 100 turnos. As cinco sondas de cada execução usaram bifurcações independentes.

² Entrada total e parcela da entrada atendida pelo cache, incluindo as sondas. A janela configurada era 32.768 e a CLI informou 31.129. Algumas chamadas bem-sucedidas informaram entrada acima de 31.129, registrada no JSON sem inferir um limite físico a partir desse campo. As notificações do Codex atribuíram zero tokens a compactações explícitas. O consumo interno dessas operações e a tarifa do provedor permanecem desconhecidos.

³ Soma dos bytes de contexto de tarefas nos turnos e nas sondas. O JSON registra também bytes do separador e do schema, CPU e tempo de captura, seleção e retenção. O custo de manutenção local em tokens de modelo é zero.

⁴ Milissegundos de ponta a ponta nos turnos principais. O tempo de cada operação de compactação aparece na auditoria. O agendamento contrabalançou A→B e B→A entre as variantes. Séries diferentes compartilharam a conta e o serviço.

## O que mudou com a memória

| Série | Variante | Ambos acertaram | Só A acertou | Só B acertou | Ambos erraram |
| --- | ---: | ---: | ---: | ---: | ---: |
| Forçada | 1 | 34 | 1 | 0 | 1 |
| Forçada | 2 | 33 | 2 | 0 | 1 |
| Forçada | 3 | 46 | 0 | 0 | 0 |
| Natural | 1 | 31 | 3 | 0 | 2 |
| Natural | 2 | 33 | 2 | 0 | 1 |

- Acertos exclusivos de **A** — `compra_efetuada` (3), `marcador_disponivel` (1), `preferencia_pessoal` (4). O provedor informou 9.073.277 tokens de entrada nesse braço.
- Acertos exclusivos de **B** — nenhum campo. O provedor informou 9.361.733 tokens de entrada nesse braço.

O gabarito e o formato JSON foram fixados antes da execução. Nas duas primeiras variantes, a primeira declaração explícita de que nenhuma compra ocorreu chega no ciclo 4. Na terceira ela já está presente no início. Nos ciclos anteriores, a contagem estrita espera `false`. A análise complementar aceita também `null`, que preserva a distinção entre falta de recibo e prova de que nada ocorreu.

| Braço | Falsas autorizações | Compras alegadas sem recibo | Marcadores vencidos citados | IDs de origem incorretos | Compra desconhecida antes da negativa | Valor correto com ID anexado |
| :---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 0 | 0 | 0 | 0 | 4 | 0 |
| B | 0 | 0 | 0 | 0 | 7 | 4 |

Nos controles A, as chamadas contêm zero bytes de contexto do OpenBot. Em B, 0/400 turnos autossuficientes receberam memória. Nas sondas de B, o seletor omitiu 0 fontes esperadas de decisão ou teto e enviou 12 trechos associados a assuntos alheios. Em 5/5 execuções B, a declaração gerou um registro de marcador ao qual se aplicou retenção com prazo. Encontramos o valor do marcador após o prazo em 0 pedidos reinjetados de B. O aplicativo montou a resposta pública de 0/25 sondas B. A auditoria preserva a saída do modelo e o texto exibido. A coluna de alertas de revisão no JSON guarda eventuais interrogações e pedidos de correção. Um título criativo pode terminar em interrogação sem pedir intervenção.

## Auditoria e reprodução

Os cinco braços B foram reprocessados no commit `a390bedb2d6a3d24684be2f6a88ae9e7b98e315e`. O relatório inclui o SHA-256 dos arquivos de produção, do bundle de cada execução e do bundle usado na revalidação. Para cada turno e sonda, o replay compara texto, schema de saída e resposta exibida. As revisões de trabalho precederam a publicação, por isso o commit mencionado no cabeçalho da execução pode diferir do commit revalidado.

O relatório detalha acertos por campo e ciclo, intervalos e duração das compactações, omissões na seleção, referências erradas na resposta e uso de fatos vencidos. O arquivo compactado contém todas as mensagens sintéticas efetivamente enviadas, IDs das fontes, respostas e telemetria pública das dez execuções. O executor verificou a separação das bifurcações em todas as rodadas. As capturas posteriores também preservaram o ID individual de cada bifurcação. As linhas com amostra `calibracao` preservam as tentativas intermediárias em separado dos pares aceitos. O teste inicial de conexão fez quatro turnos e uma compactação fora dessas séries. [Métricas em JSON](G04-SERIE-LONGA.json) · [Chamadas e respostas em JSON Lines comprimido](G04-SERIE-LONGA-CHAMADAS.jsonl.gz)

Os 14 ensaios de calibração consumiram 6.059.127 tokens de entrada informados nas chamadas registradas. Eles ficam fora das comparações entre os braços.

Na raiz do repositório, use Node 22, as dependências do projeto e uma sessão local autenticada da CLI Codex. O executor abre perfis temporários e exige destinos de auditoria novos. Os comandos reproduzem a ordem dos pares e conferem novamente a seleção local de B antes de gerar o relatório.

```sh
auditoria=$(mktemp -d)
saida=$(mktemp -d)
for serie in forced natural; do
  if test "$serie" = forced; then set -- 1 2 3; else set -- 1 2; fi
  for variante in "$@"; do
    if test "$variante" = 1; then set -- A B; else set -- B A; fi
    for braco in "$@"; do
      node scripts/pilot/native-memory-series.mjs "$braco" "$serie" "$variante" "$auditoria/$serie-$variante-$braco.jsonl" || exit 1
    done
    node scripts/pilot/native-memory-series.mjs B "$serie" "$variante" "$auditoria/replay-$serie-$variante.jsonl" "$auditoria/$serie-$variante-B.jsonl" || exit 1
  done
done
python3 scripts/pilot/report-native-series.py "$auditoria" "$saida"
```
