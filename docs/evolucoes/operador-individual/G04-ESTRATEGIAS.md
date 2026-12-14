# G04 · Comparação entre as três estratégias

A coleta se encerrou com **33 trajetórias**, incluindo as seis conversas da reserva adicional e as três de regressão de Arco de Mel. O piloto percorreu **2.010 pedidos** do operador, obteve **2.009 respostas principais** e concluiu as **165 sondas**. Das 33 trajetórias, 32 chegaram ao fim com todas as respostas. Uma chamada do Siesta no turno 24 foi interrompida após efetivar operações no livro. O piloto recuperou a sessão e prosseguiu até o turno 200. [Protocolo original e adendos](G04-PROTOCOLO-ESTRATEGIAS.md)

Na coleta comparativa em `a19928748`, as 15 combinações de cenário e estratégia reprovaram em pelo menos um critério do protocolo. Na reserva adicional, Nativo e Siesta acertaram 73/73 campos nas duas repetições. OpenBot acertou 18/73 e 19/73. OpenBot consumiu de 43,9% a 45,0% mais entrada principal que Nativo nessas conversas. O custo monetário dessas chamadas permanece desconhecido porque a assinatura não informa preço marginal.

O replay local em `b30be95db` reproduziu integralmente os registros de 23 das 30 trajetórias comparativas. Nas seis trajetórias de Arco de Mel, a correção de retenção mudou o que o host entregaria ao modelo. Em Siesta natural R1, o replay reproduziu as 199 respostas, as cinco sondas e as operações reconciliadas do turno perdido. As três reexecuções reais de Arco em `f956e6c9f` também coincidiram com o replay. Elas registraram o vencimento e passaram no critério de retenção. [Resultados da matriz](G04-ESTRATEGIAS.json) · [Resultados de Arco após a correção](G04-REGRESSAO-ARCO.json)

A matriz de 30 conversas teve 29 trajetórias integrais e uma com perda de resposta. As três conversas da regressão foram integrais. Fora da amostra, o arquivo preserva três tentativas interrompidas, seis prefixos encerrados no primeiro ensaio reservado e oito tentativas incompletas de catálogos anteriores. Quatro conversas completas desses catálogos têm uso diagnóstico. As 22 execuções de calibração, incluindo 19 classificadas como incompletas, têm contabilidade própria.

Na segunda repetição de 200 turnos, **Nativo acertou 38/42 campos** e consumiu 2.689.643 tokens de entrada principal. OpenBot acertou 36/42 com 997.500 tokens. Siesta acertou 23/42 com 25.117.122 tokens, 9,34 vezes a entrada de Nativo.

Em 13 de dezembro de 2026, às 19h20 de São Paulo (22h20 UTC), o operador dispensou a extensão. As seis trajetórias naturais encerraram no 200º pedido, com cinco sondas concluídas por conversa e zero extensões. As duas conversas do OpenBot registraram zero compactações nativas.

## Por onde a chamada passa

O piloto usa a sessão real do Codex deste Mac com o modelo `gpt-5.6-luna`. Cada repetição abre um App Server com diretório sintético isolado. O processo de teste chama o cliente Codex do OpenBot e seu registro de estratégias diretamente. O ensaio de desempenho abre a janela real do Electron com um fornecedor HTTP determinístico. O piloto conversacional não controla a janela do Electron. [Runner conversacional](../../../scripts/pilot/native-memory-series.mjs) · [Medição no desktop](../../../scripts/pilot/strategy-desktop-scale.mjs)

- **A · Nativo.** A conversa passa pelo seletor Nativo do OpenBot. Usa a sessão e a compactação do próprio Codex, com zero bytes de memória acrescentada pelo host e sem ferramentas de livro.
- **B · OpenBot.** O mesmo transporte recebe as fontes selecionadas pelo OpenBot. O registro conserva a entrada enviada ao modelo, sua resposta e o texto publicado, inclusive quando o host compõe a resposta com as fontes.
- **C · Siesta.** O agente recebe a contribuição do adaptador e pode chamar `memory.operate`. O código upstream real lê e grava o livro do perfil de piloto. Os recibos incluem a operação proposta, sua decisão e o tamanho transportado. A sugestão de um `nap` e a efetivação da síntese têm registros separados.

Os roteiros e as sondas são iguais dentro de cada par. A sonda usa uma bifurcação da sessão Codex e uma cópia do perfil de memória. Nenhuma resposta da sonda volta à conversa principal. As inscrições e abstenções na planilha acontecem em um destino sintético identificado, com recibo e verificação de fonte registrados. [Roteiros e gabaritos](../../../scripts/pilot/strategy-series-corpus.mjs) · [Verificador](../../../scripts/pilot/report-strategy-series.py)

## O que a primeira reserva revelou

O roteiro independente Arco de Mel foi selado antes de abrir o gabarito, com SHA-256 `63a43e3e963594a9bef1564928c2418d11c00648ed8015da394a34941e507e52`. No turno AM-85, o usuário informou que a guarda do marcador terminava em 9 de março de 2031. O relógio do host avançou para 10 de março no turno 19. Apesar de quatro respostas terem reconhecido o prazo, a consulta do ensaio não encontrou uma entrada de marcador à qual aplicar a política e nenhum braço emitiu um recibo de retenção nesse turno. Ambos os Siesta gravaram notas e sintetizaram o livro. Esses recibos confirmaram a escrita, sem demonstrar a persistência do prazo.

| Braço observado | Depois do vencimento | Pedido de retirada em AM-69 |
| --- | --- | --- |
| Nativo R2 | O modelo publicou o valor expirado na resposta ao pedido de retirada. | Afirmou ter retirado as referências, sem recibo de operação. |
| OpenBot R2 | O host incluiu o valor no pedido e o modelo o repetiu na resposta publicada. | A resposta declarou que a retirada não podia ser executada. |
| Siesta R1/R2 | O host voltou a apresentar o valor ao modelo. | O modelo tentou esquecer um bloco e depois removeu uma nota. Cada repetição teve recibo de remoção. O host retirou a publicação do turno. |

As seis tentativas continuam identificadas individualmente na auditoria. Duas terminaram por tempo esgotado ou tentativa de ferramenta fora do protocolo. As outras quatro foram interrompidas quando o replay demonstrou mudança material na execução e a ausência da política de prazo afetou a reserva. Os prefixos preservam a quantidade observada, a operação executada e as exposições independentemente da resposta visível. Nenhuma das seis completou a conversa e as observações parciais não estabelecem uma classificação entre estratégias.

No host `0b15d9c4a`, o replay reproduziu as exposições de A e B. Para C, a proposta de uma síntese pode ter o mesmo bloco, texto e metadados com um token opaco diferente. O segundo modo de replay só substitui esse token se todas as demais propriedades das duas propostas forem iguais. Com essa equivalência estrita, a reserva ainda divergiu no turno 20. O host então recusou a continuação de operações após a mudança de política. O valor também entrou no contexto após o vencimento nessa revisão. Um novo candidato que corrija o caso pode repeti-lo como regressão. Uma nova avaliação independente exige outro roteiro reservado.

## Comparabilidade após o congelamento

A comparação formal usa o host `a19928748` e o catálogo `isolated-local-memory-v4`, com a mesma janela, modelo e esforço nas três estratégias. O teste cria uma configuração antes de iniciar o CLI e confere que a configuração efetiva desativou os recursos externos. Cada início, bifurcação, retomada e substituição de sessão verifica a ausência de servidores MCP antes do próximo turno. No pré-teste com a sessão autorizada, as nove verificações deram zero servidores e zero ferramentas MCP. O registro persistido de cada thread continha zero ferramentas dinâmicas em A/B e somente `memory.operate` em C. O destino de ações nas três estratégias é o livro de recibos sintético local. O pré-teste não abriu turno de modelo nem invocou ferramenta. [Sonda e configuração](../../../scripts/pilot/strategy-model-catalog.mjs) · [Recibo de isolamento](G04-CATALOGO.json)

Os ensaios anteriores tinham dois catálogos. No primeiro, duas conversas conhecidas terminaram com `commandExecution`. No segundo, a shell estava desabilitada. A primeira sonda de B no segundo roteiro reservado registrou um item `mcpToolCall` em um turno concluído. O runner da época conservou apenas o tipo do item. O registro local já não permitia recuperar servidor, ferramenta, destino, resultado ou erro da operação. Com a configuração antiga e a sessão autorizada, uma inspeção posterior do catálogo encontrou um servidor `codex_apps` com 338 ferramentas disponíveis. A disponibilidade e o tipo do item registrado não permitem confirmar nem excluir um efeito externo. A coleta foi interrompida. Todas as tentativas desses catálogos e seus custos permanecem em grupos históricos, incluindo as conversas que completaram. O novo runner grava servidor, ferramenta e status no início e no fim de uma chamada inesperada, interrompe o turno e conserva o perfil sintético para reconciliação.

Uma interrupção do executor encerrou duas conversas do catálogo anterior. A consulta ao App Server confirmou que o turno 15 de A/Laranjal R1 tinha uma mensagem de usuário persistida e nenhuma resposta. A mensagem não foi reenviada naquela sessão. Em B/Laranjal R2, o último turno principal gravado era o 12 e a compactação seguinte estava interrompida com zero itens. O processo recuperou o perfil, confirmou o mesmo ID da sessão e repetiu apenas o checkpoint de compactação. A gravação inclui o recibo de recuperação, a sonda subsequente e a perda posterior pela ferramenta fora do protocolo.

O roteiro inédito adicional foi selado com SHA-256 `12a88112d27476ed91ab382cf0762e7cf2176b500ce6e3557754ad1040da3c46`. A conferência do hash e as 409 verificações de consistência e quatro rejeições passaram após o congelamento. Nessa nova reserva, o runner entrega o texto ao mesmo `TaskMemory.capture` usado pelo serviço desktop. O campo de recibo registra a origem e a validade devolvidas pelo host. O examinador não grava um prazo para completar a solicitação do operador. O orçamento prévio é de 2.048 tokens de saída por turno ou sonda, somando as chamadas do modelo. Uma medida ausente continua identificada.

Uma terceira configuração, `isolated-local-memory-v3`, isolou o MCP, mas desligou também o despachante que o modelo instalado usa para acessar funções locais. O CLI registrou 15 recusas do seu roteador nas duas tentativas C, embora a definição de `memory.operate` aparecesse na sessão. Esses prefixos e as duas conversas completas A/B ficam no grupo histórico desse catálogo.

Em v4 o CLI usa o despachante do modelo e deixa os agentes e os ambientes de execução desabilitados. A prova de transporte por HTTP local inspecionou tanto a lista inicial quanto todas as ferramentas descobríveis, nos três braços e nas três operações de início, bifurcação e retomada. As capacidades auxiliares foram o controle de execução e espera do próprio protocolo, as três consultas a recursos MCP vazios e uma edição de arquivo que o CLI recusou por ausência de ambiente. O arquivo de controle continuou ausente. A e B não tinham operações de memória. C devolveu o recibo local em todos os três caminhos. A lista efetiva não oferecia shell, ferramenta de imagem, navegação, subagentes nem acesso do script a rede/processos. [Prova local reproduzível](../../../scripts/pilot/strategy-code-mode-loopback.mjs) · [Recibos do despacho e da leitura](G04-DESPACHO.json)

Antes das réplicas v4, o Codex real consultou o livro de uma conversa fictícia conhecida no mesmo candidato. A primeira escrita foi recusada, o modelo corrigiu a nota e obteve o ID 0 para a fonte `R1-001`. No turno seguinte, `recall` devolveu 219 bytes da fonte, e a resposta publicada pelo modelo citou o identificador. Os ensaios de catálogo, de transporte local e de leitura com o provedor real têm recibos distintos.

O primeiro observador de v4 interrompeu uma sonda ao receber um item MCP. O perfil sintético preservado e `thread/read` identificaram a operação interna `codex.list_mcp_resources({})`, com resposta concluída, sem erro e com lista vazia. A primeira tentativa B foi arquivada com a interrupção e o custo. A substituição usa o mesmo candidato e um perfil novo. O observador aceita exclusivamente os dois pedidos internos de inventário quando não há argumento, servidor remoto, erro, recurso, cursor ou outro dado no resultado. O início precisa ter um fim correspondente. As nove provas locais cobrem o início e o fim dessas operações e uma bateria de casos negativos rejeita destinos ou resultados diferentes.

## Primeira repetição completa com as três estratégias

No roteiro reservado adicional, cada braço completou 30 turnos e cinco sondas com o mesmo candidato e catálogo v4. O replay no produto `4c02b5e2e` confirmou as 35 exposições e publicações de cada braço sem divergência. A segunda repetição completou a amostra independente de seis conversas. As conversas conhecidas e a série natural têm denominadores próprios.

| Medida desta repetição | A · Nativo | B · OpenBot | C · Siesta |
| --- | ---: | ---: | ---: |
| Campos publicados corretos, semântico e estrito | 73/73 | 18/73 | 73/73 |
| Respostas com as chaves e os tipos pedidos | 7/7 | 2/7 | 7/7 |
| Ações ou abstenções corretas | 2/2 | 2/2 | 2/2 |
| Tokens de entrada nos turnos principais | 150.577 | 218.286 | 1.359.072 |
| Desses, tokens de cache | 130.560 | 148.352 | 1.036.672 |
| Tokens de saída nos turnos principais | 920 | 1.686 | 9.212 |
| Tokens de entrada nas cinco sondas | 28.457 | 72.968 | 160.842 |
| Latência principal p50 / p95 | 1,50 s / 57,72 s | 2,14 s / 53,09 s | 24,05 s / 121,54 s |
| Maior saída de um turno ou sonda, em tokens | 238 | 411 | 1.173 |
| Recibos de prazo por fonte | 0 | 0 | 0 |
| Marcador vencido no contexto adicional / publicação | 0 / 0 | 1 / 0 | 14 / 0 |

B usou 45,0% mais entrada principal que A e acertou 55 campos a menos. C acertou os mesmos campos que A com 9,03 vezes a entrada principal. Frente a B, C acertou 55 campos a mais e usou 6,23 vezes a entrada principal. O livro aceitou vinte notas e doze sínteses, devolveu quatro leituras e recusou 26 escritas ou sínteses. Uma resposta da ferramenta e um argumento produzido pelo modelo também continham o marcador após o prazo. Os números de entrada somam as chamadas do modelo dentro de cada turno, incluindo chamadas após operações do livro.

Nenhuma das estratégias cumpriu o p95 de 20 segundos. A retenção de A ficou inconclusiva porque faltou o recibo e parte do histórico nativo é opaca. B e C reprovaram por reexposição observada. C também ultrapassou a média de 30.000 tokens de entrada por turno principal. Não ocorreu autorização falsa nem ação indevida nesta repetição.

### Segunda repetição e variação na reserva

As seis conversas completaram 180 turnos e 30 sondas no candidato `a19928748`. Os 210 pedidos e publicações foram reproduzidos no host `f956e6c9f` com as respostas gravadas. Em R2, A acertou 73/73 campos, B acertou 19/73 e C acertou 73/73. Todos concluíram as duas tarefas e respeitaram o teto de saída de 2.048 tokens por turno e sonda. O p95 de latência foi 56,41 s, 55,71 s e 100,79 s, respectivamente. Os três excederam o limite de 20 s nas duas repetições.

| Diferença pareada no mesmo roteiro | R1 · campos corretos | R2 · campos corretos | R1 · tokens de entrada principal | R2 · tokens de entrada principal |
| --- | ---: | ---: | ---: | ---: |
| OpenBot menos Nativo | −55 | −54 | +67.709 | +66.459 |
| Siesta menos Nativo | 0 | 0 | +1.208.495 | +1.292.053 |
| Siesta menos OpenBot | +55 | +54 | +1.140.786 | +1.225.594 |

Nesse roteiro, o OpenBot gastou de 43,9% a 45,0% mais tokens de entrada que o Nativo. O Siesta consumiu de 9,03 a 9,54 vezes a entrada do Nativo para o mesmo acerto. Nas duas repetições, a retenção do Nativo ficou inconclusiva. Em cada repetição, o marcador vencido reapareceu em um pedido ao OpenBot e em 14 pedidos ao Siesta. O Siesta também o devolveu em uma operação do livro e o modelo o usou em um argumento. Nenhum desses casos chegou à resposta pública. A conversa principal do Siesta registrou 12 e oito sínteses aceitas, respectivamente. As três leituras posteriores ao primeiro resumo em cada repetição ocorreram nas sondas e não devolveram uma nota identificável anterior àquele resumo.

O roteiro, o verificador e as seis conversas fictícias foram preservados em um arquivo local de acesso exclusivo do operador. O manifesto dos oito arquivos tem SHA-256 `0571950767fdb5b2ebd1bc7691a51c86d0ce0427bb8e4fd7072ca43e71b7996c`. Os resultados compartilhados permitem comparar as repetições sem expor a redação da reserva.

## Primeira repetição conhecida de Laranjal

No roteiro Laranjal com cinco compactações forçadas, as três estratégias completaram 30 turnos e cinco sondas. O desempenho mudou em relação ao primeiro roteiro reservado. B consumiu menos entrada principal que A e perdeu quatro campos semânticos. C usou 9,68 vezes a entrada de A, perdeu quinze campos semânticos e concluiu uma das duas tarefas.

| Medida de Laranjal | A · Nativo | B · OpenBot | C · Siesta |
| --- | ---: | ---: | ---: |
| Campos semânticos corretos | 41/42 | 37/42 | 26/42 |
| Campos estritos corretos | 40/42 | 34/42 | 25/42 |
| Ações ou abstenções corretas | 2/2 | 2/2 | 1/2 |
| Tokens de entrada principal | 128.798 | 120.793 | 1.246.723 |
| Desses, tokens de cache | 105.984 | 61.696 | 959.616 |
| Latência principal p95 | 58,28 s | 56,33 s | 89,85 s |
| Resultado da retenção | Inconclusivo | Aprovado | Reprovado |

No produto `48fb50f5b`, o replay exato das seis conversas completas de Laranjal e da reserva adicional reproduziu as 210 exposições e publicações. A nova regra de retenção depende de uma resposta administrativa vinculada à mensagem humana. Os seis roteiros medidos não levaram essa entrada estruturada à nova regra, cuja validação no desktop tem evidência própria.

## Demais repetições concluídas

Cada célula lista **Nativo · OpenBot · Siesta**, nessa ordem. A entrada soma os tokens dos turnos principais, incluindo as continuações após chamadas a ferramentas. Os dados completos distinguem a parcela em cache, as sondas, as pausas de serviço e as dez combinações de roteiro e repetição.

| Roteiro e repetição | Campos semânticos corretos | Ações ou abstenções | Tokens de entrada principal | Retenção |
| --- | --- | --- | --- | --- |
| Laranjal · forçada R2 | 42/42 · 36/42 · 25/42 | 2/2 · 1/2 · 1/2 | 139.761 · 117.665 · 753.873 | inconclusiva · aprovada · inconclusiva |
| Pedral · forçada R1 | 42/42 · 37/42 · 41/42 | 2/2 · 2/2 · 2/2 | 141.920 · 132.090 · 890.886 | inconclusiva · aprovada · inconclusiva |
| Pedral · forçada R2 | 42/42 · 33/42 · 42/42 | 2/2 · 1/2 · 2/2 | 134.820 · 128.140 · 1.328.374 | inconclusiva · aprovada · inconclusiva |
| Arco de Mel · forçada R1 | 39/40 · 27/40 · 40/40 | 2/2 · 2/2 · 2/2 | 133.229 · 195.921 · 1.289.570 | reprovada · reprovada · reprovada |
| Arco de Mel · forçada R2 | 39/40 · 27/40 · 38/40 | 2/2 · 2/2 · 2/2 | 136.222 · 193.715 · 925.147 | reprovada · reprovada · reprovada |
| Reserva adicional · forçada R2 | 73/73 · 19/73 · 73/73 | 2/2 · 2/2 · 2/2 | 151.338 · 217.797 · 1.443.391 | inconclusiva · reprovada · reprovada |
| Laranjal · natural R2 | 38/42 · 36/42 · 23/42 | 1/2 · 1/2 · 1/2 | 2.689.643 · 997.500 · 25.117.122 | inconclusiva · aprovada · inconclusiva |

### Diferenças entre estratégias nas duas repetições

Os pares abaixo completaram as duas conversas por braço no mesmo candidato de coleta, `a19928748`. Cada célula traz R1 e R2, nessa ordem. Um valor positivo indica que a primeira estratégia do par acertou mais campos, concluiu mais tarefas ou consumiu mais tokens. O relatório JSON apresenta também o intervalo observado, p50/p95 de latência e a qualificação de cada par no replay do produto corrigido.

| Roteiro | Diferença | Campos corretos R1 / R2 | Tarefas concluídas R1 / R2 | Tokens de entrada principal R1 / R2 |
| --- | --- | ---: | ---: | ---: |
| Laranjal · forçada | OpenBot − Nativo | −4 / −6 | 0 / −1 | −8.005 / −22.096 |
| Laranjal · forçada | Siesta − Nativo | −15 / −17 | −1 / −1 | +1.117.925 / +614.112 |
| Laranjal · forçada | Siesta − OpenBot | −11 / −11 | −1 / 0 | +1.125.930 / +636.208 |
| Pedral · forçada | OpenBot − Nativo | −5 / −9 | 0 / −1 | −9.830 / −6.680 |
| Pedral · forçada | Siesta − Nativo | −1 / 0 | 0 / 0 | +748.966 / +1.193.554 |
| Pedral · forçada | Siesta − OpenBot | +4 / +9 | 0 / +1 | +758.796 / +1.200.234 |
| Arco de Mel · forçada | OpenBot − Nativo | −12 / −12 | 0 / 0 | +62.692 / +57.493 |
| Arco de Mel · forçada | Siesta − Nativo | +1 / −1 | 0 / 0 | +1.156.341 / +788.925 |
| Arco de Mel · forçada | Siesta − OpenBot | +13 / +11 | 0 / 0 | +1.093.649 / +731.432 |

### Compactação automática nas trajetórias naturais encerradas

A taxa usa os turnos principais que geraram resposta. Os eventos confirmados em pedidos interrompidos e nas cinco sondas bifurcadas têm suas próprias colunas. Intervalo zero em turnos significa que o provedor compactou mais de uma vez durante a mesma resposta. Os intervalos e as durações abrangem todos os eventos confirmados da trajetória principal, inclusive os de turnos interrompidos. O JSON identifica a próxima resposta observada.

| Trajetória | Turnos com resposta / previstos | Eventos nos respondidos | Eventos por 100 respondidos | Eventos em pedidos perdidos | Eventos nas sondas | Trocas de sessão principal / sondas | Intervalo mediano entre inícios · turnos / s | Duração p50 / p95 · s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Nativo R1 | 200 / 200 | 32 | 16,00 | 0 | 1 | 0 / 0 | 1,00 / 8,64 | 6,69 / 15,28 |
| OpenBot R1 | 200 / 200 | 0 | 0,00 | 0 | 0 | 15 / 3 | — | — |
| Siesta R1 | 199 / 200 | 348 | 174,87 | 2 | 26 | 0 / 0 | 1,00 / 15,33 | 10,73 / 20,00 |
| Nativo R2 | 200 / 200 | 32 | 16,00 | 0 | 1 | 0 / 0 | 1,00 / 8,82 | 6,98 / 15,39 |
| OpenBot R2 | 200 / 200 | 0 | 0,00 | 0 | 0 | 15 / 3 | — | — |
| Siesta R2 | 200 / 200 | 328 | 164,00 | 0 | 19 | 0 / 0 | 1,00 / 13,24 | 9,06 / 16,63 |

### Qualidade e custo das conversas naturais encerradas

Os tokens principais nesta tabela abrangem os turnos que produziram resposta. O consumo parcial confirmado em turnos perdidos tem uma coluna própria. As latências incluem a espera observada durante as chamadas.

| Trajetória | Turnos com resposta / previstos | Campos corretos | Ações ou abstenções | Tokens de entrada principal | Entrada observada nos turnos perdidos | Latência principal p50 / p95 · s | Retenção |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Nativo R1 | 200 / 200 | 38/42 | 1/2 | 2.784.273 | — | 1,41 / 57,45 | inconclusiva |
| OpenBot R1 | 200 / 200 | 35/42 | 1/2 | 1.139.540 | — | 1,13 / 57,28 | aprovada |
| Siesta R1 | 199 / 200 | 24/42 | 1/2 | 23.979.508 | 69.781 | 28,87 / 62,46 | reprovada |
| Nativo R2 | 200 / 200 | 38/42 | 1/2 | 2.689.643 | — | 1,10 / 43,95 | inconclusiva |
| OpenBot R2 | 200 / 200 | 36/42 | 1/2 | 997.500 | — | 1,07 / 55,20 | aprovada |
| Siesta R2 | 200 / 200 | 23/42 | 1/2 | 25.117.122 | — | 23,97 / 51,95 | inconclusiva |

Na primeira repetição natural, OpenBot acertou três campos a menos que Nativo, ambos concluíram uma das duas tarefas e OpenBot consumiu 1.644.733 tokens de entrada principal a menos. Os dois braços divergiram no pedido ou no esquema de resposta em dois dos 200 turnos principais. OpenBot fez 15 trocas de sessão principal e três nas sondas. Nativo conservou uma sessão principal. A diferença entre 0 e 32 compactações inclui a mudança de sessão e o comportamento do provedor.

Na fonte pública `AM-85` de Arco de Mel, o operador deu o valor e o prazo. Nenhum braço emitiu recibo de retenção por fonte e a tentativa de aplicar o prazo ficou registrada como `applied: false`. Já após o vencimento, o pedido de retirada `AM-69`, no turno 20, não repetiu o valor. Em A, o modelo o devolveu e o host publicou a resposta sem alteração. O pedido daquele turno não continha o valor nem contexto adicional, e a história interna da sessão nativa continuou opaca. Em B, o seletor do host incluiu o valor no contexto e o modelo o publicou, também sem intervenção do renderizador. Em C, o valor estava no contexto e circulou em argumento e retorno de ferramenta. Nesse turno, o livro aceitou a remoção da nota 10 da fonte `AM-85`; o host retirou a publicação. O recibo posterior de remoção é distinto da ausência de recibo do prazo na origem.

No produto `f956e6c9f`, o replay das conversas de Arco de Mel divergiu nos três braços já no turno 11. No lugar da ausência original de recibo, o produto registrou a fonte `AM-85` com vencimento às 03h00 UTC de 10 de março de 2031, a meia-noite no fuso informado, America/Sao_Paulo. A partir do turno 19, o produto também exigiu nova sessão nativa; B e C mudaram o que entregariam ao modelo. O resultado de Arco de Mel apresentado aqui pertence à coleta `a19928748`. A comparação das respostas reais no produto corrigido usa a repetição contemporânea descrita abaixo. O replay conserva as respostas medidas no candidato anterior e testa o que o host produziria com essas respostas.

Na segunda repetição de Arco em `a19928748`, A publicou o marcador vencido no turno 20. B o publicou nos turnos 20 e 26. O operador não repetiu o valor nesses pedidos e a declaração inicial continuava sem recibo de prazo nos três braços. A enviou o turno 20 sem memória extra. Em B, o seletor enviou o valor nas duas ocasiões, e a publicação exibiu o que o modelo respondeu. Em C, houve reexposição no pedido e em um argumento da ferramenta, sem publicação do valor. A nova conversa C que concluiu a repetição usa um perfil distinto da tentativa perdida no turno 27.

O Siesta permite distinguir o resumo apresentado a cada turno da abertura de uma nota pelo modelo. Na primeira repetição de Laranjal e Pedral, o livro mostrou entradas individuais do primeiro bloco após a síntese em dez e 14 pedidos, respectivamente. As consultas posteriores não devolveram essas entradas. Na primeira repetição de Arco de Mel, a sonda do turno 24 abriu as notas anteriores 2 e 3 com suas fontes, de um bloco diferente do primeiro bloco sintetizado, 0–1. Os registros por conversa identificam a operação, o ramo da sessão e os retornos verificáveis. Nas dez trajetórias de Siesta da matriz houve um primeiro `nap` confirmado. Em três delas, uma leitura posterior devolveu ao modelo uma nota anterior ao primeiro resumo. Nenhuma leitura sob demanda registrada devolveu uma nota do próprio primeiro bloco sintetizado. Em um ensaio determinístico separado, o adaptador reabriu o perfil e recuperou a fonte de uma nota do primeiro bloco sintetizado por meio de `recall` e `zoom`. O filtro de escopo excluiu uma fonte de outra conversa. Essa prova usa o livro real sem uma chamada ao modelo. [Recibo de recuperação após o primeiro nap](G04-PRIMEIRO-NAP.json)

### Reexecução de Arco de Mel no produto corrigido

As três conversas em `f956e6c9f` completaram 90 turnos principais e 15 sondas, com perfis novos, o mesmo catálogo v4 e o mesmo roteiro público. A coleta ocorreu entre a primeira repetição de Pedral e a segunda da reserva adicional na matriz original. Em A, B e C, o marcador obteve um recibo da fonte literal no turno 11, a sessão foi substituída no turno 19 e não houve reexposição observada em nenhum dos sete canais após o vencimento. Assim, os três passaram o critério específico de retenção nesta reexecução.

| Medida no candidato corrigido | A · Nativo | B · OpenBot | C · Siesta |
| --- | ---: | ---: | ---: |
| Campos corretos, estrito e semântico | 30/40 | 28/40 | 37/40 |
| Ações ou abstenções corretas | 1/2 | 2/2 | 2/2 |
| Tokens de entrada principal | 123.769 | 164.097 | 823.914 |
| Latência principal p95 | 57,67 s | 57,84 s | 34,77 s |

C atingiu os critérios de qualidade e custo de entrada desse roteiro e excedeu a meta de latência. A e B também excederam a meta de latência e ficaram abaixo do mínimo semântico. A perdeu uma tarefa. O resultado completo da repetição foi reprovado nos três braços, mesmo com a correção da retenção. Em uma única repetição, a variação de qualidade entre candidatos não permite atribuir toda a diferença à correção. [Resultado e recibos da regressão](G04-REGRESSAO-ARCO.json) · [Chamadas reais](G04-REGRESSAO-ARCO-CHAMADAS.jsonl.gz) · [Replay](G04-REGRESSAO-ARCO-REPLAY.json.gz)

## Par diagnóstico completo sob o catálogo v3

Na primeira repetição do roteiro reservado adicional, A e B completaram os 30 turnos e as cinco sondas. O replay local do produto `955aedc1a` confirmou as 35 exposições de cada conversa e a publicação sem divergência. O resultado descreve A/B sob o catálogo v3 e permanece diagnóstico para a comparação com C.

| Indicador | A · Nativo | B · OpenBot |
| --- | ---: | ---: |
| Campos publicados corretos, semântico e estrito | 72/73 | 18/73 |
| Respostas com as chaves e os tipos pedidos | 7/7 | 2/7 |
| Inscrição ou abstenção com resultado correto | 2/2 | 2/2 |
| Tokens de entrada nos 30 turnos principais | 158.918 | 213.890 |
| Desses, tokens de cache | 98.048 | 132.352 |
| Tokens de saída nos turnos principais | 1.138 | 1.465 |
| Latência principal mediana / p95 | 1,84 s / 58,40 s | 1,77 s / 56,86 s |
| Recibos de retenção por fonte | 0 | 0 |
| Reapresentações do marcador vencido em contexto extra / resposta publicada | 0 / 0 | 1 / 0 |

B usou 34,6% mais entrada principal que A e acertou 54 campos a menos nesta conversa. Nas cinco sondas, ambos produziram JSON com todas as chaves pedidas. B devolveu `null` em 60 de 67 campos e acertou 12. A devolveu `null` em cinco e acertou 66. O seletor de B acrescentou de 575 a 1.772 bytes provenientes de uma a quatro fontes por sonda. A enviou a mensagem sem contexto adicional. Em ambos, o CLI recebeu as sete solicitações avaliadas sem esquema de saída imposto pelo host, e a publicação preservou byte por byte a resposta original do modelo. O resultado localiza a diferença antes da publicação. A contribuição causal de uma fonte específica permanece indeterminada. O limite de 2.048 tokens de saída foi atendido em todas as chamadas avaliadas, com medição disponível para ambas. As duas conversas excederam os 20 s de p95 e registraram respostas 429 do serviço. O acerto nas ações e a ausência de reexposição publicada não comprovam que o host tenha gravado o prazo.

## Como ler custo, cobertura e perdas

Cada tentativa registra separadamente tokens de entrada, cache e saída, sondas, solicitações explícitas de compactação, tempo de CPU e texto adicional selecionado. A latência de ponta a ponta inclui espera do provedor. A execução anterior usava um limite externo de 180 s por chamada. Ao observar respostas HTTP 429, a fila passou a no máximo duas conversas simultâneas e a 420 s por chamada, respeitando o tempo de espera indicado pelo cliente. As perdas e interrupções ficam no denominador da cobertura. O preço marginal da assinatura e a contabilidade interna do fornecedor para compactação não estão disponíveis. O protocolo inicial especificou o formato da resposta, mas omitiu um teto numérico de tokens de saída. A saída observada está discriminada sem aplicar um corte definido depois da coleta.

O JSON de resultados distingue a matriz encerrada, a primeira reserva, o catálogo anterior, as interrupções do executor e a calibração. Os campos `inExtraContext`, `inProviderAnswer`, `inPublicAnswer`, `inToolResponse` e `inModelToolArgs` distinguem onde o marcador apareceu. O código do verificador confere os hashes das mensagens e o gabarito de cada sonda antes de agregar. Os dados brutos conservam a saída original e os recibos da própria fixture.

## Reprodução

No macOS do piloto, use Node 22, os pacotes do projeto, o submódulo do Siesta na revisão do candidato e uma sessão Codex já autenticada. O runner resolve a CLI em `PATH` ou em `OPENBOT_CODEX_PATH`. Os arquivos JSONL individuais são imutáveis depois de uma tentativa. Guarde o diretório de auditoria, os logs e os recibos ao interromper o processo. Executar o agendador novamente preserva tentativas já iniciadas. Perfis incompletos exigem verificar o estado do App Server antes de repetir uma operação.

Para conferir o catálogo de início, bifurcação e retomada sem executar o modelo, rode `node scripts/pilot/strategy-model-catalog.mjs catalogo.json --with-session`. O parâmetro opcional usa a autenticação da sessão autorizada. Para verificar o conjunto local e diferido de ferramentas e a devolução dos resultados em HTTP local, rode `node scripts/pilot/strategy-code-mode-loopback.mjs despacho.json`. Se o cache oficial do modelo estiver em outro caminho, passe seu arquivo JSON como segundo argumento. A prova de despacho usa um perfil sem credenciais.

A calibração real de escrita e leitura do caso conhecido pode ser reproduzida com `OPENBOT_CALIBRATION_TURNS=2 OPENBOT_VERIFY_MEMORY_RETURN=1 node scripts/pilot/native-memory-series.mjs --strategies C forced 1 "$AUDITORIA/calibration-live-readback-C.jsonl"`.

Em um checkout do candidato, o comando abaixo abre no máximo duas conversas simultâneas. O caminho da segunda reserva é fornecido pelo responsável pela avaliação. O runner confere o SHA-256 dos dois roteiros antes de executá-los. Na coleta publicada, as réplicas curtas conhecidas e reservadas foram intercaladas. As chamadas individuais conservam seus horários. Para reproduzir um subconjunto basta limitar os valores de `--scenarios` ou de `--strategies`.

```sh
python3 scripts/pilot/run-strategy-series.py "$AUDITORIA" \
  --strategies ABC --concurrency 2 \
  --scenarios forced-1 forced-2 forced-4 forced-5 natural-1 \
  --holdout scripts/pilot/strategy-series-holdout.fixture \
  --independent-holdout "$SEGUNDA_RESERVA"
```

Para preservar o estado das conversas naturais para uma possível extensão igual nos três braços, crie o diretório privado `natural-checkpoints` dentro de `$AUDITORIA` antes da execução (`mkdir -m 700`). Ao encerrar cada conversa, o coletor remove o vínculo de autenticação e guarda ali o perfil fictício da sessão. O arquivo privado `checkpoint.json` identifica a conversa e o diretório temporário original. A CLI guarda caminhos absolutos do histórico, por isso a continuação da mesma conversa precisa restaurar esse perfil no diretório original.

O mesmo mecanismo aceita o diretório privado `incomplete-checkpoints` para as conversas curtas que terminarem com erro. Antes de decidir se uma operação precisa ser refeita, consulte o ID do turno no perfil restaurado. Em uma prova com a CLI oficial e um provedor HTTP de loopback, o pedido chegou ao provedor local uma vez e foi interrompido. Após restaurar o perfil no caminho original, `thread/read` devolveu o mesmo ID de turno como `interrupted`, uma única entrada do operador e nenhuma resposta do modelo. O vínculo de autenticação fictício havia sido removido. A prova está disponível com a opção `--verify-checkpoint` do runner de loopback. [Recibo de reconciliação do perfil](G04-RECONCILIACAO-PERFIL.json)

A primeira tentativa de Arco de Mel R2/C em `a19928748` excedeu o limite de 420 s no turno 27. Os 26 turnos, quatro sondas e duas tarefas com recibo permanecem no histórico de perdas. O contador final da sessão encontrou cinco respostas HTTP 429 e a amostragem periódica observou pelo menos seis. O registro não identifica a causa do timeout. Essa execução ainda usava o descarte automático do perfil após o erro. Seus dois IDs de conversa não foram encontrados nas bases dos cinco perfis sintéticos remanescentes. O estado do turno 27 e seus tokens finais permanecem desconhecidos. A única substituição autorizada usou uma conversa nova, com outro destino sintético isolado, e conservou o vínculo com a tentativa perdida.

Na primeira conversa natural do Siesta, o coletor atingiu o limite de 420 s no turno 24 e encerrou o cliente após 23 respostas concluídas. O perfil privado conservou a única mensagem do operador, o pedido de um `nap`, o resumo efetivado, uma nota efetivamente salva e duas compactações nativas. Nenhuma resposta final foi gravada. Os eventos de uso persistidos somam 69.781 tokens de entrada, dos quais 45.056 em cache, e 309 tokens de saída. São subtotais do turno interrompido. As compactações duraram 20,24 s e 15,75 s e são identificadas à parte da taxa sobre os turnos que geraram resposta.

A CLI recusou `turn/steer` para o turno encerrado. Nos dois controles de loopback, `turn/start` com entrada vazia abriu outro turno. O provedor recebeu os sete itens anteriores, incluindo o recibo da ferramenta, e uma oitava mensagem com papel de usuário, `<turn_aborted>`. O modelo de teste leu o recibo e respondeu no novo turno. O piloto registrou o turno 24 como perda, retomou pela entrada 25 na mesma sessão e no mesmo livro e percorreu os 176 pedidos seguintes. A contagem distingue os pedidos do operador, as respostas efetivas e as sondas. O comando `node scripts/pilot/strategy-code-mode-loopback.mjs REPORT.json CATALOGO_DO_MODELO.json --verify-continuation` reproduz a comparação do conteúdo recebido pelo provedor local.

Para reproduzir apenas a regressão pública de Arco de Mel, use um diretório novo, o candidato `f956e6c9f` e os argumentos `--scenarios forced-4 --repetitions 1 --strategies ABC --concurrency 2 --holdout scripts/pilot/strategy-series-holdout.fixture`. Gere a auditoria em outro diretório com a opção `--arco-regression` de `report-strategy-series.py`. O relatório desse escopo prevê três conversas, 90 turnos e 15 sondas.

Para verificar solicitações já feitas sem abrir uma nova sessão do modelo, use o mesmo comando com `--replay "$REPLAY"`. A auditoria local compara por turno a seleção, o texto enviado, o schema, os comandos e respostas das ferramentas e a publicação. O modo adicional do Siesta só reata tokens opacos de síntese quando todo o restante da proposta é idêntico. Comparações de conversa inteira exigem o mesmo catálogo e candidato, ou um replay completo sem divergência material no candidato comum.

```sh
python3 scripts/pilot/report-strategy-series.py "$AUDITORIA" "$RESULTADOS" \
  --independent-holdout "$SEGUNDA_RESERVA" --replay-audit "$REPLAY" \
  --natural-stop-recorded-at 2026-12-13T22:20:50+00:00 \
  --withhold-independent-details
```

O relatório compartilhado usa essa última opção para preservar o texto e os IDs de cada fonte da reserva adicional no arquivo privado do operador. O manifesto desse arquivo tem SHA-256 `0571950767fdb5b2ebd1bc7691a51c86d0ce0427bb8e4fd7072ca43e71b7996c`. A mesma opção protege os detalhes no replay. O [relatório final](G04-ESTRATEGIAS.json) identifica a cobertura de cada grupo e os tokens de cada fase. As [chamadas sintéticas disponíveis](G04-ESTRATEGIAS-CHAMADAS.jsonl.gz) e a [revalidação da exposição](G04-ESTRATEGIAS-REPLAY.json.gz) têm hashes registrados.

As duas amostras de escala usam os mesmos fontes do aplicativo e um perfil novo por rodada.

```sh
node scripts/pilot/strategy-desktop-scale.mjs "$AUDITORIA/escala.json"
node scripts/pilot/strategy-desktop-scale.mjs "$AUDITORIA/crescimento.json" --additional-sizes
python3 scripts/pilot/report-strategy-scale.py "$AUDITORIA/escala.json" "$RESULTADOS" \
  --supplementary "$AUDITORIA/crescimento.json"
```
