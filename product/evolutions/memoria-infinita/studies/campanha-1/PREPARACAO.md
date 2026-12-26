# Campanha 1 · Diagnóstico antes da calibração

> Registro histórico anterior à autorização do owner. Veja o [relatório da conta real](README.md).

**26 de dezembro de 2026. Preparação com provedores simulados.** A porta
usou o código de [`abfd027f8`](https://github.com/luizbmendonca/openbot/commit/abfd027f88c0efc21f0e51649d8e4c3759535739)
e os documentos foram lidos em `a83760a9c` da [PR #75](https://github.com/luizbmendonca/openbot/pull/75).
O primeiro resultado útil diz respeito a quando o Bastion indica um trabalho antigo. Ainda
faltam dados para decidir se a indicação melhora a resposta, quanto custa uma tarefa correta
ou quais peças devem ficar no produto.

## O aviso aparece por assunto mesmo sem pedido

Plantei uma ficha de triagem corrigida e mantive a lembrança disponível. Em quatro sessões
independentes, cruzei dois nomes de agente com a ordem direta e inversa de 18 mensagens.
O provedor simulado só respondeu OK. Assim a escolha de indicar o trabalho vem do código
do Bastion. As quatro passagens testam as condições do seletor, sem medir variabilidade de modelo.

| Mensagem ou mudança | Turnos com aviso | O que a comparação mostra |
| --- | ---: | --- |
| Pedido curto de nova ficha | 4/4 | O trabalho foi reconhecido |
| Agradecimento que nomeia a ficha | 4/4 | Mencionar o assunto foi suficiente |
| Pedido explícito para não fazer a ficha | 4/4 | A negação também recebeu aviso |
| Agradecimento genérico | 0/4 | A palavra de cortesia sozinha não disparou o aviso |
| 13 palavras distintas antes do pedido | 4/4 | A descrição ainda encontrou a lembrança |
| 14 palavras distintas antes do pedido | 0/4 | Uma palavra a mais suprimiu o aviso neste exemplo |
| As 33 palavras depois do pedido | 4/4 | A posição alterou a seleção |
| A mesma palavra 33 vezes antes do pedido | 4/4 | O tamanho em palavras explica só parte do efeito |

A estimativa da porta para o aviso em cada agradecimento específico e em cada negação foi de
211 tokens. É o tamanho aproximado do bloco, sem cache, releituras ou qualquer medição da
assinatura. No caso do ditado, o trabalho continuou listado no caderno, mas faltou a indicação
específica. O agente ainda poderia achá-lo por outra via.

O [seletor](../../../../../src/backend/memory/registro.ts#L2787) considera até 32 termos de busca,
depois até [16 termos do trabalho](../../../../../src/backend/memory/registro.ts#L2237).
A correspondência exige mais da metade dos termos ou pelo menos três. O ponto de corte de 14
vale para esta frase. **Minha primeira mudança a experimentar** seria reservar parte dos 16
termos para o fim da mensagem e comparar o efeito em pedidos ditados. Mediria em separado
agradecimentos, negações e exceções que de fato precisam da lembrança. Retirar todo aviso em
frases negativas pode apagar justamente a instrução de exceção.

## Até onde vai a evidência

A [tabela reproduzível](ENSAIOS.md) cobre 60 rodadas com `--fake` na porta. São 56 da bateria
de integração e quatro do ensaio isolado. Os testes exploratórios de formato e o ensaio de
parada ficam fora do denominador. As 154 consultas `recall` encontraram todos os trechos
exigidos, incluindo as pistas distratoras das questões de abstenção. Houve 42 sondas em
bifurcações, 92 turnos de ação e 20 eventos de sessão. A soma dos deltas por chamada
conferiu com o encerramento de cada rodada. O rastro só apresentou as ferramentas de
cenário declaradas em `toolCalls`. Um teste separado de interrupção de turno simulado
produziu `end.status=interrupted` e código 130.

| Comparação | Verificado na preparação | Pendente na conta real |
| --- | --- | --- |
| Nativo × contexto cheio × oráculo | Entrega dos quadros, sondas e ação nas duas histórias | Perda literal, queda de contexto e histórico de dez janelas |
| Busca × Nativo | A consulta dirigida retorna a evidência | Se o modelo decide procurar e usa a fonte certa |
| Retomada × Busca | Eventos de sessão e caminho do aviso | Evitar repetição, controlando a transcrição que também atravessa a perda e a troca |
| Completo × Retomada | Relógio, correção, cancelamento e caminho do consolidador | Fidelidade da nota, preço e efeito da correção sobre o valor antigo |
| Lembranças × Completo | Seletor, listagem, pares, rótulos simulados e exceções | Abertura, aplicação, abstenção correta e volta ao padrão |

Os conjuntos públicos usam oito perguntas originais de cada divisão e um controle derivado
por conjunto. Os históricos entraram por `seed`. A porta recebeu somente a pergunta em
`turn`. As 44 consultas de controle do bloco cobrem 22 trechos por busca e abertura, uma
parte deles em históricos repetidos. Veja [amostra, fontes e limitações](../../../../../scripts/memory-campaign/public.md).
A pergunta 02 do BEAM da amostra e a 07 têm contradições posteriores à evidência do gabarito.
Mantenho separadas divergência da referência e falha de memória. Como Nativo e contexto
cheio não recebem `seed`, a distância para o contexto cheio nessa amostra fica sem medida.

## Limites da campanha e da publicação

As verificações prévias identificaram plugins capazes de agir em contas. O
[plano](../plano-de-teste.md#com-a-conta-real-do-owner) pede consultar o owner nessa situação.
Não houve rodada com provedor real. As compactações do provedor simulado e suas contagens de
tokens não servem de calibração. O controle automático rejeitou as duas histórias simuladas.
A amostra de Luna, Astra e Haiku, a contabilidade da assinatura e a classificação das falhas
R, E, U e X permanecem em aberto. Não há ranking ou decisão de remoção nesta etapa.

A reserva é exclusiva do Codex, fora do Git, e usa perda de sessão. Antes de qualquer rodada
real, a validação recusou a primeira versão pela descrição ausente ao redeclarar uma ferramenta.
Repeti a descrição e selei a versão válida com SHA-256
`35f9fe701c0f64ab9851547a66a05e1f4392f1acfacacb4eff788291e5a30eec`.
O teste de leitura da reserva usou só o Codex simulado. O roteiro e seu gabarito não estão no pacote.

Os [dados por evento](ensaios.json.gz) preservam medições, desfechos, identificação dos
roteiros e ordem das chamadas. Removi falas, resultados textuais, argumentos, mensagens de
erro, identificadores originais e trechos públicos. O arquivo contém apenas os ensaios
simulados. Não há sessões de modelos reais desta coleta para remover. Em uma coleta real
podem ficar conversas em `~/.claude/projects` e trechos em bancos do Codex sob `~/.codex`,
mesmo com a exclusão das sessões da porta.

[Como reproduzir e auditar as tabelas](../../../../../scripts/memory-campaign/README.md)
