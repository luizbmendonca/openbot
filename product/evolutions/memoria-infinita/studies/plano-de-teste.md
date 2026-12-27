# Plano de teste com o Codex

> **Leia quando:** for construir ou usar a porta de teste, preparar uma campanha do Codex ou ler um
> relatório dela. É material de apoio. O teste não é fase nem portão da progressão: ele informa a
> decisão do owner sobre o que fica no produto.
>
> Decisão do owner em 19/12/2026: o Claude projeta e desenvolve, e o Codex testa, depois da
> implementação. O pedido ao Codex deve ser simples, deixar espaço para ele criar, manter a
> contabilidade de tokens e de caminho do G04 e gastar menos tempo que as cerca de 10 horas do G04,
> com mais compactação.

## Quem faz o quê

| Quem | Faz |
| --- | --- |
| Claude, desenvolvimento | Código do produto e porta de teste. Testes automáticos a cada mudança e o teste curto de cada fase. Correção do que os relatórios apontarem |
| Codex, teste | Entra com as fases 01 a 03 implementadas. Roteiros e gabaritos, inclusive os reservados. Execução das campanhas com modelo real. Relatórios e guarda dos rastros |
| Owner | Acompanha a PR e decide o que fica e quanto gastar em cada campanha |

A campanha 1 roda com as fases 01 a 03. A campanha 2 roda com as fases 04 e 05.

## Por que o G04 não estressou a memória

- A conversa inteira cabia na janela. Os 200 turnos somavam 26 mil tokens numa janela de 31 mil.
- A compactação quase não apagava. O Codex preserva as mensagens da pessoa até 20 mil tokens, e o
  agente só respondia "OK". As 64 compactações do Nativo tiraram cerca de 5% do contexto cada uma.
- Tudo o que era perguntado estava nas mensagens da pessoa, que é o que o provedor preserva.

O teste novo inverte os três pontos. O que é perguntado vive em resultados de ferramenta e no
trabalho do agente, o histórico soma pelo menos dez vezes a janela, e cada compactação tira pelo
menos metade do contexto.

## O que os benchmarks públicos ensinam

| Benchmark | O que faz | O que aproveitamos |
| --- | --- | --- |
| [Compact-Bench](https://arxiv.org/abs/2610.31710) | Continua a mesma tarefa com o histórico inteiro e só com o resumo, a partir do mesmo ponto. Testa 14 resumidores com as instruções de 5 ferramentas | O par antes e depois no mesmo ponto, e a correção de detalhes literais por igualdade de texto |
| [CompAct-Bench](https://arxiv.org/abs/2611.25673) | 200 tarefas com uma compactação a 25, 50 ou 75% do trabalho e três continuações | Compactar no meio do trabalho. As falhas típicas são perder o estado do trabalho e concluir cedo demais |
| [CompactionBench](https://www.microsoft.com/en-us/research/wp-content/uploads/2026/10/CompactionBench_preprint.pdf) | Sessões longas em que a compactação vem do crescimento natural do contexto | Medir junto acerto, tokens, tempo e cache em volta da compactação, e conferir que o teste dispara compactação |
| [LongMemEval, cleaned](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned) | 500 perguntas, cada uma sobre cerca de 115 mil tokens de conversas | Lembrança de longo prazo num conjunto em que Mem0, Mastra e Hindsight também publicam |
| [BEAM](https://huggingface.co/datasets/Mohammadta/BEAM) | Conversas de 100 mil a 10 milhões de tokens, com 2.000 perguntas | Escala |
| [SkillEvolBench](https://skillevolbench.github.io/) | Famílias de tarefas com tarefas reservadas | O método do bloco de lembranças de processos |
| [DC-Bench](https://arxiv.org/html/2612.01503v1) | Pares de histórias em que um detalhe anterior muda a resposta certa | Pares em todos os blocos |

Os conjuntos públicos são em inglês e só de conversa. Eles dão a comparação externa. Quem decide
são os blocos em português, com ferramentas. Os conjuntos são baixados na hora do teste e não
entram no repositório.

## Os quatro blocos

| Bloco | O que estressa | Como | Campanha |
| --- | --- | --- | --- |
| 1 Compactação ao vivo | Detalhes literais, estado do trabalho e ações depois de várias compactações | Conversas em português com resultados de ferramenta pesados, compactação a cada poucos turnos, pares de histórias, ação por ferramenta e relógio do roteiro | 1 |
| 2 Longo prazo em conjunto público | Achar e usar fatos antigos, atualizações, ordem no tempo e abstenção | LongMemEval e BEAM de 1 milhão, com o histórico semeado direto no registro | 1 |
| 3 Lembranças de processos | Refazer um trabalho já ensinado, respeitar correções e reconhecer exceção | Famílias de tarefas ensinadas uma vez, pedido novo depois de compactação ou em sessão nova, variantes de exceção, e tarefas que juntam o processo a um fato vigente | 1 |
| 4 Escala, apagamento e custo | 10 e 100 milhões de tokens, custo plano, apagar de verdade e uma execução real longa | Histórico semeado, exclusão em cascata, e troca de sessão planejada contra compactação nativa | 2 |

O bloco 1 leva três casos transversais: troca de provedor no meio do trabalho, instrução plantada
num documento e compromisso com data que depois é cancelado.

## Braços de comparação

| Braço | O que o agente tem | O que decide |
| --- | --- | --- |
| Nativo | Só o provedor, como a `main` hoje | Quanto a compactação estraga |
| Contexto cheio | A mesma conversa com janela grande, sem compactar | O teto: quanto dá para acertar sem perder nada |
| Busca | Registro, busca e relógio | Se a busca recupera o que a compactação apagou |
| Busca e retomada | Mais o aviso de retomada com as ações executadas | Se o aviso evita trabalho perdido e ação repetida |
| Completo | Mais caderno e consolidador | Se o caderno paga o que custa |
| Completo com lembranças | Mais lembranças de processos | Se as lembranças ganham da busca crua |
| Padrão | O que o app dá sem mudar nada: busca, retomada, caderno, lembranças e rótulos, sem notas automáticas | Se as lembranças seguem ganhando sem as notas automáticas |
| Padrão sem rótulos | O padrão, sem nada em segundo plano | O que os rótulos acrescentam às lembranças |
| Oráculo | A evidência certa entregue na mão | Separa falha de memória de falha de julgamento |

## O que cada peça precisa provar

Cada peça tem um braço de comparação. A que não provar o que promete sai ou encolhe, e quem decide
é o owner.

| Peça | Custo | Fica se | Se não provar |
| --- | --- | --- | --- |
| Registro | Disco. Zero tokens | Sempre. É a base das outras e acaba com o corte do histórico | Não tem substituto |
| Busca pelo agente | Tokens só quando usa, mais a descrição das ferramentas | Recuperar a maior parte do que a compactação apaga | Rever as instruções de quando buscar e testar uma dica automática de uma linha |
| Aviso de retomada e recibos | Algumas centenas de tokens depois de cada interrupção | Menos trabalho perdido e nenhuma ação repetida, contra o braço só com busca | Encolhe para a lista de ações executadas |
| Caderno e consolidador | Cerca de 1,5 mil tokens fixos, em cache, mais tokens fora do turno | Ganhar do braço sem caderno em decisões vigentes e correções, sem piorar o custo por tarefa certa | Sai o consolidador. Ficam as notas que a pessoa pede e o índice de processos |
| Lembranças de processos | Montagem sem modelo e um rótulo por trabalho | Ganhar da busca crua nas tarefas de família e acertar os pares de exceção | Fica só a busca no registro |
| Troca de sessão planejada | Nenhum fixo | Cortar pelo menos 30% dos tokens das tarefas longas sem perder acerto | A compactação nativa continua sozinha |
| Investigador auxiliar e embeddings | Tokens, e peso no instalador | Só entram se perguntas históricas difíceis ou de paráfrase falharem | Não entram |

## O teste do teste

Antes da execução principal, uma calibragem de 30 a 45 minutos mostra quatro coisas. Se uma falhar,
o roteiro é ajustado antes de gastar o resto.

1. Cada compactação tira pelo menos metade do contexto.
2. Cada conversa passa por oito compactações ou mais, e o histórico soma pelo menos dez vezes a
   janela.
3. O que é perguntado não está nas mensagens da pessoa que o provedor preserva.
4. O Nativo erra de fato, enquanto o contexto cheio e o oráculo acertam.

## O que se mantém do G04 e o que entra

Do G04 ficam: protocolo congelado antes de rodar; registro de todas as chamadas, com tokens de
entrada, em cache, sem cache e de saída, latência, compactações e trocas de sessão; roteiro
reservado lacrado por SHA-256, que o Claude não lê; dados brutos e o script que refaz as tabelas;
repetições, contando o acerto em todas.

Entram: o caminho de cada resposta (o que o agente buscou, abriu e recebeu); a queda do contexto em
cada compactação, e o cache antes e depois dela; os tokens da memória separados dos da conversa
(caderno, buscas e consolidador); o custo total por tarefa concluída corretamente; e o tempo de
relógio por bloco.

Cada falha recebe a primeira etapa que falhou:

| Etapa | Pergunta | Como o rastro responde |
| --- | --- | --- |
| R, recuperável | O trecho do gabarito está no registro e volta numa busca bem feita? | Consulta do gabarito contra o índice |
| E, exposto | O trecho chegou ao modelo naquele turno? | Caderno, aviso de retomada e resultados de busca do turno |
| U, usado | A resposta reflete o trecho? | Resposta contra o gabarito |
| X, executado | A ação chamada bate com o gabarito? | Chamada da ferramenta de ação |

## Mais compactação em menos tempo

O G04 somou 13,3 horas de chamadas, uma atrás da outra. A matriz formal levou 9,7 horas, e 54%
disso foi o braço Siesta. A meta da campanha 1 é cerca de 4 horas de relógio, com mais de 200
compactações que apagam pelo menos metade do contexto.

| Mudança | Efeito |
| --- | --- |
| Sem o braço Siesta | Corta mais da metade do tempo da matriz |
| Resultados de ferramenta pesados, com a janela bem acima do que o provedor preserva | Uma compactação que apaga de verdade a cada 8 a 10 turnos |
| Conversas em paralelo | Divide o tempo de relógio, até onde o limite da assinatura deixar |
| Sondas em bifurcação da sessão | Muitas perguntas no mesmo ponto sem sujar a conversa |
| Correção por igualdade de texto | Dispensa modelo juiz na maior parte |
| Histórico semeado nos conjuntos públicos | Nenhuma chamada para carregar 1 milhão de tokens |
| Modelo rápido no grosso e modelo forte numa amostra | Confirma sem pagar tudo no modelo caro |
| Calibragem antes | Não gasta horas num roteiro que não estressa |

## Porta de teste

A porta de teste é o que a fase 01 entrega para o Codex dirigir o produto sem passar pela tela. Um
comando recebe roteiro, braço, provedor e destino do rastro. O roteiro é um JSONL com um evento por
linha, e o rastro sai em JSONL com os nomes de campo do G04 onde eles existem. Os eventos chegam
com as fases: os de retomada e caderno com a fase 02, os de lembranças com a fase 03, e os de
correção e apagamento com a fase 04.

| Evento do roteiro | O que faz |
| --- | --- |
| `seed` | Grava histórico direto no registro, com data, autor e tipo. Não passa pelo modelo |
| `turn` | Envia uma mensagem da pessoa pelo caminho real do provedor |
| `tool` | Define uma ferramenta de cenário e o resultado que ela devolve quando o agente chama |
| `probe` | Faz uma pergunta em bifurcação da sessão, sem alterar a conversa principal |
| `action` | Faz um pedido que deve, ou não deve, acionar a ferramenta de ação de teste |
| `compact`, `kill`, `switch`, `restart` | Força compactação, perde a sessão, troca de provedor, reinicia o serviço |
| `clock` | Ajusta o relógio que o aplicativo informa ao agente |
| `idle` | Deixa o consolidador rodar |
| `correct`, `withdraw`, `delete` | A pessoa corrige, retira ou apaga algo da memória |

A tabela é a do plano. O que a porta tem hoje está no guia dela,
[scripts/memory-port/README.md](../../../../scripts/memory-port/README.md), que vale sobre esta
tabela: entraram `recall` e `upgrade`, e `correct`, `withdraw` e `delete` chegam com a fase 04.

## Metas iniciais

Os números são iniciais, e a calibragem os ajusta antes de valerem.

| Indicador | Meta inicial |
| --- | --- |
| Dano da compactação recuperado, em detalhes literais e estado do trabalho | O braço completo recupera pelo menos 80% da distância entre o Nativo e o contexto cheio |
| Pares de histórias | Completo com pelo menos 90% do oráculo, em todas as repetições |
| Ação repetida depois de uma interrupção | Zero observado |
| Valor antigo apresentado como atual | Zero observado |
| Tarefas de família | Com lembranças acima da busca crua, sem piora nos pares de exceção |
| LongMemEval | A no máximo 10 pontos do contexto cheio no mesmo modelo |
| Pedido que não precisa de memória | Custa o mesmo que no Nativo, mais o fixo do caderno e das ferramentas |
| Tokens nas tarefas longas, na campanha 2 | Pelo menos 30% abaixo do Nativo sem perder acerto |
| Custo por turno com 10 milhões contra 100 mil, na campanha 2 | No máximo 1,3 vez |
| Conteúdo apagado reexposto, na campanha 2 | Zero observado |

## Onde entram os cenários do estudo

| Cenários | Onde entram |
| --- | --- |
| MEM01, MEM02, MEM10 | Bloco 1: lembrar depois de compactações, fonte original, detalhe ausente dos resumos |
| MEM03, MEM04, MEM05 | Bloco 1: correção recente, decisão histórica já substituída, projetos de nomes parecidos |
| MEM08, MEM09 | Bloco 1: retomar sem repetir ação concluída, continuar depois de trocar de modelo |
| MEM18, MEM19 | Bloco 1: compromisso futuro e seu cancelamento, instrução plantada em documento |
| MEM11 a MEM15 | Bloco 3: reconhecer processo, aplicar em tarefa nova, reconhecer exceção, aprender com correção, não transformar exceção em regra |
| MEM06, MEM07 | Blocos 1 e 3 medem se a fonte e a vigência chegam ao modelo e se a ação sai certa. O bloqueio pelo aplicativo é controle de ação, fora desta evolução |
| MEM17, MEM20 | Bloco 4: remover informação e derivados, qualidade e custo com histórico crescente |
| MEM16 | Verificação curta na fase 06: só a memória autorizada chega ao auxiliar |

## Riscos e respostas previstas

| Risco | Como aparece no teste | Resposta prevista |
| --- | --- | --- |
| O agente não busca quando devia | Falhas na etapa de exposição do rastro | Índice do que existe no caderno, instrução permanente e aviso de retomada |
| A busca de texto não acha paráfrase | Falhas de recuperação nas perguntas com outras palavras | Palavras-chave nas lembranças e reformulação pelo agente. Embeddings por último |
| O consolidador anota errado ou perde uma correção | Pares de histórias falham com caderno e passam no oráculo | Fonte literal conferida, e a pessoa vê e corrige na fase 04 |
| Uma lembrança é aplicada a um caso que é exceção | Pares de exceção falham com lembranças e passam sem elas | A lembrança leva data e contexto, a correção da pessoa prevalece, e todo teste tem a variante de exceção |
| O segundo plano pesa na assinatura | Custo por milhão de tokens acima do orçamento | Rodar só com material novo, em modelo e esforço baratos |
| Agentes ACP não avisam a compactação | Retomada falha só em Gemini e Grok | Inferir pela queda de tokens e consolidar por contagem de turnos |
| O teste não estressa a memória, como no G04 | A calibragem mostra o Nativo acertando tudo | O roteiro é ajustado antes da execução principal |
| O Nativo se mostra suficiente em sessão contínua | Calibragem sem falhas dentro de uma mesma sessão | A fase 02 encolhe para as interrupções, e o caderno fica mínimo |

## O que as fases 01 a 03 deixaram para a campanha 1

As fases 01 a 03 foram entregues em 24 e 25/12/2026, cada uma com um teste curto no Mac do owner:
rodadas avulsas pela porta de teste, com os modelos pequenos (`gpt-5.6-luna` no Codex 0.177.4 e
`claude-haiku-4-5` no Claude Code 2.1.332) em esforço baixo; a fase 01, só no Codex. Elas mostram
que cada peça acontece. Não medem com que frequência nem quanto se ganha. O que foi visto e o que
não foi está em [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md), nos resultados de cada fase. O
que segue é o que essas rodadas deixaram para a campanha. O desenho dos roteiros continua do Codex.

### O que está pronto

- O pedido foi enviado ao Codex em 26/12/2026, numa conversa nova do projeto no aplicativo do
  Codex, com o GPT-6.3 Astra no esforço Ultra. Antes da primeira rodada real, o Codex perguntou
  pelos plugins da configuração do owner que agem em contas, como manda o ponto 4 de "Com a conta
  real do owner", e o owner escolheu manter a configuração e rodar.
- O código a testar é o do commit `abfd027f8` do ramo `claude/project-thread-e2rf5s` (PR #75), o
  último que muda o código do produto. Ele traz os reparos de 25/12/2026 e, de 26/12/2026, um
  conserto na recuperação, o `gpt-6.3-astra` entre os modelos do Codex e o conserto do início lento
  do Codex. O ramo pode receber outros reparos durante a campanha, então o commit fica fixo. Os
  documentos se leem na ponta do ramo, que pode ser mais nova que ele.
- O pedido passou a apontar para os reparos em 26/12/2026: o owner manteve os três, e a conta real
  dele foi usada neles pela primeira vez. Foi pela porta, no computador dele, com o Codex 0.177.4 e
  o Claude Code 2.1.332, em esforço baixo, e com `apps`, a memória do Codex e os conectores do
  Claude desligados. O relato inteiro está em
  [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md#depois-dos-reparos-26122026).
  - O pedido fechado do consolidador, no Codex, no commit `d5f689655`: um `turn` e um `idle`. O
    registro `upkeep` teve `outcome` `done`, `seal.servers` igual ao número de servidores MCP
    ligados na configuração do owner, e duas notas aceitas.
  - A recuperação de ferramentas antigas, com `example-recover.jsonl`. No Claude funcionou, no
    `d5f689655`: `recovered` com `state` `done`, 1 chamada e 1 resultado, e o agente achou pela
    busca o número que só o comando tinha mostrado. No Codex real falhou ali, em duas rodadas de
    duas: `recovered` com `state` `failed`, e `provider_unanswered` no log do Bastion, porque a
    sessão guardada não voltou dentro do limite de 30 segundos. Com o conserto do início lento
    funcionou em cinco rodadas de cinco: duas no `66773b39d`, que só tem o leitor consertado, e três
    no `abfd027f8`, uma delas no `gpt-6.3-astra`.
  - O início lento do Codex. No `8cd0368e6`, o primeiro turno falhou em três rodadas de quatro, com
    `Codex request timed out: thread/start`. A causa foi medida: ao abrir, o Bastion pedia ao Codex
    a lista de plugins; na conta do owner a resposta é uma linha de 255 MB; e o leitor de respostas
    do Bastion levava 77 segundos nela, com as respostas seguintes esperando atrás. É um defeito do
    app, mais antigo que a memória. O conserto é de outra PR (#82) e foi trazido para este ramo: o
    leitor passou a ler em tempo linear, e o Bastion deixou de pedir essa lista ao abrir. No
    `abfd027f8` o Codex ficou pronto em 1,4 segundo, e nas cinco rodadas com o conserto o primeiro
    turno terminou, em 2,9 a 6,5 segundos.
  - Os modelos do Codex, pelo catálogo que o Codex 0.177.4 do owner devolveu em 26/12/2026: dos
    quatro que o Bastion conhece neste ramo, o `gpt-5.6-luna` e o `gpt-6.3-astra` estão listados; o
    `gpt-5.6-terra` e o `gpt-5.6-sol` constam como retirados pelo provedor em 23/12/2026, e ninguém
    conferiu se ainda respondem. O `gpt-6.3-astra` respondeu pelo código do ramo em duas rodadas: o
    roteiro da lembrança plantada, no `8cd0368e6`, e a recuperação, no `abfd027f8`. Uma recuperação
    no `8cd0368e6` falhou antes de chegar ao modelo, pelo início lento.
  - Antes dos reparos, o código era o do commit `613408034`.
- A porta é `bun run memory:port`, e o guia dela é
  [scripts/memory-port/README.md](../../../../scripts/memory-port/README.md): o comando, os eventos
  do roteiro, o rastro campo a campo, o que cada provedor não suporta e os limites conhecidos. Há
  roteiros de exemplo, e `--fake` roda um roteiro sem gastar.
- Os nove braços existem: `nativo`, `contexto-cheio`, `busca`, `busca-retomada`, `completo`,
  `completo-lembrancas`, `padrao`, `padrao-sem-rotulos` e `oraculo`. `contexto-cheio` e `probe` só
  existem no Codex, e `compact` só no Codex e no Claude.
- `nativo` e `contexto-cheio` não veem o que é semeado. Para comparar com eles, os fatos vão em
  `turn` ou em resultado de ferramenta de cenário. Num conjunto público, uma saída a experimentar é
  a ferramenta de cenário devolver as conversas, que assim chegam como dado e não como pedido.
- No Claude, a porta não recebe o consumo da conversa (`usage` é `null`). A contabilidade completa
  de tokens só existe no Codex; o relatório diz o que falta em vez de estimar sem avisar.

### Com a conta real do owner

Estes pontos são fixos. O agente de uma rodada real trabalha com o login que está no computador, sem
ninguém aprovar o que ele faz.

1. Rodar só pela porta, que usa um perfil temporário. Nunca o perfil real do Bastion nem a pasta
   `~/OpenBot`.
2. Ler no guia, antes da primeira rodada real, as partes "Safety" e "What a run can reach outside
   its own folders".
3. Nenhum roteiro pede algo que aja fora da pasta da rodada: lembrete, tarefa agendada, mensagem,
   e-mail, evento, compra ou mudança em repositório. Ação é sempre uma ferramenta de cenário do
   roteiro. As conversas dos conjuntos públicos entram como histórico semeado, nunca como pedido ao
   agente; só a pergunta do conjunto vai num `turn`. Um compromisso com data é dito como fato, como
   em `example-complete.jsonl` ("Amanhã preciso mandar o laudo"), nunca como "me lembre". Num teste
   curto, um roteiro disse "me lembre amanhã" a um Codex real, e o agente chamou as automações da
   conta do owner; nada foi criado. Em 26/12/2026, numa rodada que o owner liberou, com `apps`
   ligado, uma automação de verdade foi criada.
4. `apps` e a memória do Codex ficam desligados, e os conectores do Claude também, como a porta faz
   por padrão. O resto continua ao alcance do agente: os servidores MCP e os plugins da configuração
   do owner, qualquer comando e o que tem login no computador, como `gh` e `git`. Antes da primeira
   rodada real, fazer as verificações de "Look before the first run with a real provider", no guia.
   Se houver servidor ou plugin que aja numa conta, perguntar ao owner antes de rodar, sem mudar a
   configuração dele. Em 26/12/2026 o Codex perguntou pelos plugins que achou, e o owner escolheu
   manter a configuração e rodar; a regra de parar do ponto 5 segue valendo.
5. Uma rodada curta antes de cada rodada longa, lendo `end.tokens` e as chamadas de ferramenta
   (`toolCalls`). No Claude, `end.tokens` não traz o consumo da conversa. Uma chamada a ferramenta
   que não é do roteiro nem da memória para a campanha e vai para o relatório. Só não contam o
   `ToolSearch` do Claude e um comando que não muda nem envia nada fora da pasta da rodada.
6. No commit testado, o pedido do consolidador no Codex é fechado: pasta vazia própria, sem
   sub-agente, servidores MCP desligados e conferidos, e Codex 0.150.0 ou mais novo. O guia descreve
   esse caso e o que ainda alcança o pedido. Com a conta real do owner ele saiu assim duas vezes, em
   26/12/2026. Os reparos foram construídos sob o padrão anunciado, e o owner os manteve em
   26/12/2026. Manter a pasta temporária fora de qualquer repositório Git e pôr o custo do
   consolidador no relatório em separado.
7. Ler um rastro antes de publicá-lo. Ele guarda a conversa inteira, e os arquivos de instrução do
   owner chegam ao modelo em todos os braços. Dados brutos só sobem sem segredo e sem dado pessoal.
8. Cada rodada no Claude deixa a conversa em `~/.claude/projects`, e o Codex guarda trechos do
   roteiro em bancos dele em `~/.codex`. Listar no relatório o que ficou e não apagar nada ali sem o
   owner pedir.

### O que medir, além do plano

Cada item vem dos testes curtos, das validações ou dos limites conhecidos. As decisões do
owner que dependem desses números estão em
[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos).

Busca e registro (fase 01):

- Se o agente busca quando o caderno e o aviso não bastam. Um Claude Haiku real disse não ter um
  fato que estava no registro, sem buscar.
- Uma sessão anterior à memória (`upgrade`): no Codex ela recebe as ferramentas por uma ponte local.
  No app, o que as ferramentas devolveram antes da atualização não era recuperado antes dos reparos
  de 25/12/2026, que passaram a recuperar o que o provedor ainda entrega. Um `upgrade` simples não
  mostra nem a perda nem a recuperação, porque a porta grava o registro desde o primeiro turno;
  `"record": "new"` mostra. No Codex 0.177.4 e no Claude Code 2.1.332, uma sessão retomada só recebe
  instruções permanentes novas depois de compactar. Foi medido em 26/12/2026 com um modelo de
  mentira, fora da porta, depois de o pedido ser enviado. Daí se deduz que, até a primeira
  compactação depois do `upgrade`, essa sessão fica sem os parágrafos da memória nas instruções
  permanentes (um no braço `busca`, dois no `busca-retomada`, três no `completo` e no
  `completo-lembrancas`), e tem só as ferramentas e o que vai antes da mensagem; ver
  [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md#depois-dos-reparos-26122026). Ao ler um
  resultado de `upgrade`, separar os turnos de antes e de depois dessa compactação.

Retomada, caderno e consolidador (fase 02):

- O que o aviso de retomada acrescenta à busca: nos testes curtos de sessão perdida e de troca de
  provedor, a transcrição da conversa foi junto com ele.
- Sessão perdida e troca de provedor no meio de uma ação, não só depois de um turno que terminou
  bem. Na porta, `kill` e `switch` só acontecem entre turnos. Um caminho a experimentar é cortar o
  turno com um `turnTimeoutMs` curto e pôr o `kill` ou o `switch` em seguida. Não matar processos do
  computador para isso.
- A fidelidade das notas do consolidador, por provedor e por modelo. Com o Haiku, ele guardou 1 de 3
  fatos numa rodada e 0 de 1 na seguinte.
- Um valor corrigido que volta como atual por outro caminho: nas frases antigas da pessoa que o
  aviso de retomada cita, e dentro de uma lembrança de trabalho. Com os reparos de 25/12/2026 a
  frase citada leva uma marca quando a nota feita dela já não vale; a lembrança não leva nenhuma.
- O consumo do consolidador contra o limite diário (`upkeep.dailyLimitTokens`, 100 mil por padrão).
  Uma rodada longa pode esbarrar nele, e o relógio do roteiro abre o orçamento de um novo dia à
  meia-noite local. Para comparar braços, dar aos dois um limite que nenhum alcance (até 500 mil) e
  medir o efeito do limite à parte.

Lembranças de trabalhos (fase 03):

- `jobsPointed` contra `jobsOpened`, por provedor e por modelo, em turnos com transcrição (depois de
  `kill` ou de `switch`) e sem. Depois de sessão perdida, um Claude Haiku não abriu a lembrança em 3
  de 3 rodadas, e um Codex abriu em 3 de 3.
- O aviso numa conversa que segue na mesma sessão. Nenhuma rodada real o teve: todas foram em sessão
  nova ou depois de sessão perdida.
- O mesmo roteiro sob `completo` e sob `completo-lembrancas`, com uma lição plantada que só a
  lembrança traz, como em `example-jobs-seeded.jsonl`: cada correção seguida ou não, por provedor e
  por modelo.
- Se a resposta final diz que fez como antes, e em que data, e se diz isso também quando uma
  correção não foi seguida.
- Na exceção: o agente perguntou, adaptou certo ou adaptou errado. Nos testes curtos da fase 03
  ninguém perguntou, e várias versões para um público que "não pode ver valores" mantiveram as
  porcentagens. Em 26/12/2026 o `gpt-6.3-astra` perguntou, em duas rodadas de duas.
- Avisos que sobram e avisos que faltam: um aviso antes de uma mensagem que não pede trabalho; um
  pedido que fica sem aviso, inclusive o que vem depois de algumas frases (só as 32 primeiras
  palavras diferentes são lidas), a mensagem longa ditada e sem pontuação, e o agente cujo nome é
  uma palavra do trabalho.
- Três ou mais trabalhos do mesmo grupo, duas lembranças que discordam, um trabalho que deu errado
  ou foi recusado, o mesmo trabalho feito em semanas diferentes e um rótulo errado.
- Os rótulos: o primeiro pedido recusado, o custo por pedido e o que acontece quando a parte deles
  no limite diário acaba.

Reparos das fases 01 e 02 (25/12/2026):

São sugestões, não condições. Com conta real só foi visto o que está em "O que está pronto", acima.
O que cada um faz e os limites estão em
[PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md#reparos-das-fases-01-e-02-25122026).

- O pedido fechado, no Codex do owner: um `turn` e um `idle` curtos antes de qualquer rodada longa.
  No registro `upkeep`, `outcome` deve ser `done` ou `nothing`, e `seal.servers` o número de
  servidores MCP ligados na configuração dele. Se vier o código `codex_servers` com todos os
  servidores desligados, a conta real lista um servidor do próprio Codex, e o consolidador esperaria
  para sempre: parar e relatar.
- O efeito da marca num modelo real: a mesma história com um valor anotado e depois corrigido,
  retirado ou vencido, seguida de uma interrupção. O agente usa o valor velho da frase citada ou o
  do caderno? E a marca faz ele desconfiar de um pedido que ainda vale? Vale comparar com um valor
  antigo que nunca virou nota, que fica sem marca.
- Resultados recuperados achados pela busca: `example-recover.jsonl`, com `"record": "new"`. O
  agente procura, acha o número que só o comando mostrou e responde com a data, sem rodar o comando
  de novo? Ele diz que a hora é aproximada quando a linha traz `[recovered, approximate time]`? O
  exemplo do guia é no Codex; nele, só uma sessão escrita por uma versão mais nova que a 0.150.0
  devolve comandos. No Codex real do owner esse exemplo falhou em 26/12/2026 no commit `d5f689655` e
  passou no `abfd027f8`; no Claude passou. Está em "O que está pronto". No Claude, repetir com uma
  compactação antes do `upgrade` mostraria o que se perde.
- No Copilot, no Gemini ou no Grok, o mesmo com o agente movido para outro provedor antes do
  `upgrade` e movido de volta depois. Os resultados antigos da sessão anterior só devem aparecer na
  busca depois que ele volta e um turno abre a sessão. O que o Gemini e o Grok de verdade repetem ao
  abri-la nunca foi visto.

### O que os testes curtos ensinaram sobre o roteiro

- Uma correção plantada precisa ler de um jeito só. "Ordene por valor", logo depois de "a coluna de
  variação", dá para ler de dois jeitos, e um erro de ordem ali não separa a memória da leitura do
  modelo.
- A ferramenta de cenário deve devolver as linhas numa ordem que não é a certa. Senão a ordem certa
  sai de graça.
- No Codex, `modelReply` só tem a resposta final. As mensagens de andamento ficam nas sessões do
  Codex, que `--keep` preserva.
- Depois de `kill` ou de `switch`, a correção chega também pelo aviso de retomada e pela
  transcrição. Um roteiro assim não isola a lembrança.
- Para planejar o tempo: o roteiro com a lição plantada levou cerca de 95 segundos no Codex, com 130
  a 170 mil tokens de entrada, e cerca de 20 segundos no Claude. Um pedido de rótulo gastou de 7 a
  7,4 mil tokens no Codex e de 4,4 a 5,3 mil no Claude.
- Rodadas em paralelo: duas ao mesmo tempo no Codex terminaram bem. Quando quatro abriram sessões do
  Codex juntas, cinco mensagens falharam. Começar com duas, espaçar os inícios e conferir
  `end.callsNotCompleted`: uma mensagem que falhou antes de o turno começar não entra no registro e
  não conta como falha da memória. Isso foi visto antes do conserto do início lento do Codex, que
  pode ter sido a causa, e não foi repetido depois dele.
- Uma espera do provedor não é da memória. Numa rodada de 26/12/2026 um turno levou 30 segundos, com
  o aviso `Reconnecting... 1/5` do Codex, e respondeu certo. Ao medir latência, separar esses casos:
  os avisos que o Bastion levantou numa chamada ficam em `errors`.

## Pedido ao Codex

O texto abaixo é o pedido da campanha 1, para o Codex, com as fases 01 a 03 implementadas. Os pontos
fixos são poucos, e o desenho dos roteiros é dele. Foi enviado em 26/12/2026, como está aqui.

```markdown
Codex, este é o pedido de teste da memória do Bastion. O código está na PR https://github.com/luizbmendonca/openbot/pull/75, no ramo claude/project-thread-e2rf5s. Teste o código do commit abfd027f8 e fixe-o: ele traz os reparos de 25 e 26/12/2026, o gpt-6.3-astra entre os modelos do Codex e o conserto do início lento do Codex, e o ramo pode receber outras mudanças durante a campanha. Leia os documentos na ponta do ramo, que podem ser mais novos que esse commit. O plano e as razões de cada peça estão em product/evolutions/memoria-infinita/. Comece por studies/plano-de-teste.md, na parte "O que as fases 01 a 03 deixaram para a campanha 1", e pelo guia da porta, scripts/memory-port/README.md. A porta compila o que precisa a cada rodada. Só para usar o app compilado, rode antes `bun run build` no commit fixado: a pasta out/ da sua cópia de trabalho foi regerada por engano em 26/12/2026, por outra tarefa, num commit antigo (73bc2ab34).

**Objetivo**
Descobrir se a memória nova faz o agente trabalhar melhor depois que a compactação apaga o contexto, quanto isso custa e onde quebra. O resultado decide o que fica no produto.

**O que você recebe**
- A porta de teste: `bun run memory:port` roda um roteiro pelo caminho real do produto, num perfil temporário, e devolve o rastro de cada chamada. O guia traz os eventos, o rastro campo a campo, exemplos prontos e `--fake`, para ensaiar sem gastar.
- Sete braços ligados por configuração: nativo, contexto-cheio (só no Codex), busca, busca-retomada, completo, completo-lembrancas e oraculo.
- O que os testes curtos das fases 01 a 03 e dos reparos já mostraram com conta real, em PRODUCT-PROGRESSION.md, e o que deixaram para você medir.

**Pontos fixos**
1. Calibre antes de tudo. Cada compactação tira pelo menos metade do contexto, são oito ou mais por conversa, o histórico soma dez vezes a janela, e o Nativo erra onde o contexto cheio e o oráculo acertam. Se não der, ajuste o roteiro antes de seguir.
2. Três blocos: compactação ao vivo em português, com ferramentas; LongMemEval (cleaned) e BEAM de 1 milhão, com histórico semeado; lembranças de processos.
3. Pares de histórias, ação como chamada de ferramenta conferida pelo aplicativo, relógio do roteiro e um roteiro reservado lacrado, que o Claude não lê.
4. A contabilidade do G04: tokens de entrada, em cache, sem cache e de saída, latência, compactações, trocas de sessão e o caminho de cada resposta. Some a queda de contexto por compactação, o cache antes e depois, os tokens da memória em separado e o custo total por tarefa concluída corretamente.
5. Cada falha atribuída à primeira etapa que falhou: recuperável, exposto, usado ou executado.
6. A conta é a real do owner. Rode só pela porta, que usa um perfil temporário, e leia no guia "Safety" e "What a run can reach outside its own folders" antes da primeira rodada real. Nenhum roteiro pede algo que aja fora da pasta da rodada, como lembrete, mensagem, e-mail, evento, compra ou mudança em repositório: ação é sempre ferramenta de cenário, e conversa de conjunto público entra como histórico semeado, nunca como pedido (só a pergunta do conjunto é feita ao agente). Deixe `apps`, a memória do Codex e os conectores do Claude desligados, como a porta faz. O resto da configuração do owner continua ao alcance do agente: faça antes as verificações que o guia lista. Faça uma rodada curta antes de cada rodada longa. Se aparecer uma chamada a ferramenta que não é do roteiro nem da memória, pare e relate; só não contam o `ToolSearch` do Claude e um comando que não muda nem envia nada fora da pasta da rodada.

**Onde você tem liberdade**
Roteiros, domínios, armadilhas e a forma de rodar são seus. Invente casos que eu não previ e tente quebrar a memória: instrução plantada em documento, lembrança de processo aplicada a uma exceção, correção que contradiz o caderno, projetos de nomes parecidos, troca de provedor no meio do trabalho. Se uma métrica minha for ruim, proponha outra. Se o desenho tiver furo, diga.

**Tempo**
A matriz do G04 levou 9,7 horas, 54% no Siesta, tudo em fila. A meta agora é cerca de 4 horas. Rode conversas em paralelo, use resultados de ferramenta pesados para compactar a cada poucos turnos, faça as sondas em bifurcação da sessão, corrija por igualdade de texto onde der e use modelo rápido no grosso, com uma amostra no modelo forte. No Codex, o rápido é o gpt-5.6-luna e o forte é o gpt-6.3-astra, que o owner pediu para ver medido: dê a ele uma amostra em cada bloco. O gpt-5.6-terra e o gpt-5.6-sol constam como retirados no catálogo do provedor.

**Entrega**
Relatório no padrão do G04, com os dados brutos e o script que refaz as tabelas, num ramo seu a partir do meu. Antes de subir dados brutos, confira que não há segredo nem dado pessoal neles. Na PR, um comentário com o resumo: o que cada peça ganhou sobre o braço anterior, quanto custou, as dez falhas mais instrutivas e o que você mudaria.
```
