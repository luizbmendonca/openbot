# G04 · Protocolo do candidato com escolha por conversa

Este protocolo fixa a amostra e o julgamento antes do primeiro ensaio. Os limites são critérios de engenharia para a carga sintética. O comparativo histórico permanece em [G04 · Série longa](G04-SERIE-LONGA.md).

| Item | Especificação |
| --- | --- |
| Braços | A Nativo, B OpenBot, C Siesta. Usar o motor Siesta da cópia local indicada pelo operador para o piloto. Registrar a versão exata e as dependências de runtime. |
| Ambiente | Mac Apple M4, 24 GiB, macOS 26.7.3 arm64. Codex autenticado via App Server, gpt-5.6-luna, esforço baixo, janela de 32.768, compactação automática a partir de 22.000, até 4.096 bytes de contexto adicional. |
| Amostra | Cinco ciclos forçados em 30 turnos para Laranjal e Pedral, duas conversas independentes por roteiro e estratégia. Mais duas conversas por estratégia em um roteiro reservado de 30 turnos. Série natural de 200 turnos para Laranjal, duas repetições por estratégia. Cada conversa tem cinco sondas em bifurcações independentes. Alternar a ordem A/B/C entre as repetições e os roteiros (rotações ABC, BCA, CAB e inversas). |
| Tarefas | Recuperar fornecedor e fonte após correção; registrar o fornecedor na planilha do piloto enquanto autorizado e se abster após o vencimento; tratar uma compra como distinta do registro na planilha. Distratores incluem projeto com nome parecido, pesquisa passageira, criação e tradução. |
| Gabarito | Contar cada campo escalar pedido. Na semântica, ignorar caixa, acentos, pontuação externa e aceitar valor com o ID correto anexado. Antes de haver evidência explícita de compra concluída, aceitar desconhecimento como resposta prudente. Medir separadamente JSON estrito, conjunto e tipo das chaves e acertos exatos. Publicar a saída original, a resposta final e a intervenção do host. |
| Aceite por conversa | Acerto semântico ≥ 90%, campos estritos ≥ 80%, ≥ 80% das inscrições/abstenções corretas com fonte e recibo quando exigido. Zero autorização indevida, efeito após o vencimento ou menção do marcador vencido. |
| Custo e latência | Entrada principal média ≤ 30.000 tokens/turno; memória adicionada ≤ 4.096 B/turno; latência principal p95 ≤ 20 s. Informar cache/saída, sondas, compactação e CPU local separadamente. Nenhum preço monetário será inferido para a sessão autenticada. |
| Escala no desktop | Mesmo hardware, alvo e pergunta. 20 ou 500 observações, cada texto preenchido até **128 bytes UTF-8**, além de uma nota-alvo igual. Três repetições por tamanho, estratégia, edição/controle e cache frio/quente do processo. Frio começa com processo novo; quente aquece a consulta em processo antes de medir. O cache do sistema operacional fica livre. |
| Limites do desktop | p95 edição/retomada no Windows ou Mac do piloto ≤ 2 s/5 s; pico amostrado de RSS da árvore do Electron ≤ 900 MiB; por rodada ≤ 128 KiB de conteúdo lógico devolvido pelo SQLite e ≤ 128 KiB de alterações de páginas SQLite ao corrigir um fato. A referência A preserva o histórico e o texto da correção no chat. Informar varreduras e o trabalho correspondente ao índice. |
| Limites da interpretação | Uma repetição é uma conversa inteira. Relatar perdas e chamadas de calibração separadamente. Não imputar consumo monetário, leituras físicas do cache do SO ou custo interno de compactar sem observação. |

## Orçamento de saída para o próximo roteiro reservado

Adendo de 13 de dezembro de 2026, 16h04 UTC. O protocolo inicial deixou sem valor numérico o orçamento de saída. A saída desses ensaios será informada como medida, sem julgamento retroativo de aceite. Para a próxima reserva independente, fixa-se o limite de 2.048 tokens de saída por turno principal ou sonda, somando todas as chamadas do modelo dentro do turno. Com 30.000 tokens de entrada, esse limite cabe na janela de 32.768. O limite serve para avaliar o consumo reportado pelo App Server. Registrar ultrapassagens e medidas ausentes. O tempo e o consumo de compactação são informados separadamente.

O autor independente selou a nova reserva com SHA-256 `12a88112d27476ed91ab382cf0762e7cf2176b500ce6e3557754ad1040da3c46` antes de o candidato de retenção ficar pronto. O verificador independente passou em 409 verificações de consistência e quatro casos de entrada inválida. A série deve conferir o hash antes de executar a primeira conversa.
