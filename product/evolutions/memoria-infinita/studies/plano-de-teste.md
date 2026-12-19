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

## Pedido ao Codex

O texto abaixo vai para o Codex quando as fases 01 a 03 estiverem implementadas. Os trechos entre
colchetes são preenchidos no envio. Os pontos fixos são poucos, e o desenho dos roteiros é dele.

```markdown
Codex, este é o pedido de teste da memória do Bastion. O código está na PR [link], no ramo [ramo]. O plano e as razões de cada peça estão em product/evolutions/memoria-infinita/.

**Objetivo**
Descobrir se a memória nova faz o agente trabalhar melhor depois que a compactação apaga o contexto, quanto isso custa e onde quebra. O resultado decide o que fica no produto.

**O que você recebe**
- A porta de teste: um comando que roda um roteiro pelo caminho real do produto e devolve o rastro de cada chamada.
- Sete braços ligados por configuração: Nativo, contexto cheio, busca, busca e retomada, completo, completo com lembranças e oráculo.

**Pontos fixos**
1. Calibre antes de tudo. Cada compactação tira pelo menos metade do contexto, são oito ou mais por conversa, o histórico soma dez vezes a janela, e o Nativo erra onde o contexto cheio e o oráculo acertam. Se não der, ajuste o roteiro antes de seguir.
2. Três blocos: compactação ao vivo em português, com ferramentas; LongMemEval (cleaned) e BEAM de 1 milhão, com histórico semeado; lembranças de processos.
3. Pares de histórias, ação como chamada de ferramenta conferida pelo aplicativo, relógio do roteiro e um roteiro reservado lacrado, que o Claude não lê.
4. A contabilidade do G04: tokens de entrada, em cache, sem cache e de saída, latência, compactações, trocas de sessão e o caminho de cada resposta. Some a queda de contexto por compactação, o cache antes e depois, os tokens da memória em separado e o custo total por tarefa concluída corretamente.
5. Cada falha atribuída à primeira etapa que falhou: recuperável, exposto, usado ou executado.

**Onde você tem liberdade**
Roteiros, domínios, armadilhas e a forma de rodar são seus. Invente casos que eu não previ e tente quebrar a memória: instrução plantada em documento, lembrança de processo aplicada a uma exceção, correção que contradiz o caderno, projetos de nomes parecidos, troca de provedor no meio do trabalho. Se uma métrica minha for ruim, proponha outra. Se o desenho tiver furo, diga.

**Tempo**
A matriz do G04 levou 9,7 horas, 54% no Siesta, tudo em fila. A meta agora é cerca de 4 horas. Rode conversas em paralelo, use resultados de ferramenta pesados para compactar a cada poucos turnos, faça as sondas em bifurcação da sessão, corrija por igualdade de texto onde der e use modelo rápido no grosso, com uma amostra no modelo forte.

**Entrega**
Relatório no padrão do G04, com os dados brutos e o script que refaz as tabelas, num ramo seu a partir do meu. Na PR, um comentário com o resumo: o que cada peça ganhou sobre o braço anterior, quanto custou, as dez falhas mais instrutivas e o que você mudaria.
```
