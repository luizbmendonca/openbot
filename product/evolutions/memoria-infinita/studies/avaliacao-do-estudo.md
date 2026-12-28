# Avaliação do estudo de memória e evidências

> **Leia quando:** precisar da evidência por trás de uma peça da memória, das ressalvas de leitura
> de um número citado ou do que o piloto G04 mostrou. É material de apoio, não um pré-requisito nem
> uma autoridade. Onde ele difere do [PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), vale o Product
> Change.
>
> Em 19/12/2026 o owner trouxe um estudo próprio, "Estudo de memória infinita para o OpenBot", com
> 15 partes, e pediu a avaliação dele e um plano de implementação testável. Este arquivo resume a
> avaliação que deu origem à evolução. O estudo em si está na thread do projeto e não foi copiado
> para o repositório.

## Veredito

O estudo acerta a direção e erra a ordem. A memória própria deve começar pelo registro sem perda e
pela busca feita pelo próprio agente, e não por um estado operacional com campos de compras.

- Os números do estudo conferem com os registros brutos do G04 e com as 18 fontes externas abertas.
  Nove fontes pedem uma ressalva de leitura.
- O G04 não mediu memória longa. A conversa de 200 turnos cabia inteira na janela.
- A falha que o estudo trata como prioridade máxima (turno 85) não é de memória.
- O roteiro do estudo ignora o que a `main` já decidiu: a issue #27 tirou o extrator por regras e o
  Siesta, e a autorização com prazo foi adiada.
- O estudo acerta em guardar experiências, e isso entra cedo, como lembranças de processos.

## O que foi conferido

| O que | Como | Resultado |
| --- | --- | --- |
| Totais do G04 | Recálculo a partir de `G04-ESTRATEGIAS.json`, no commit `73bc2ab34` | Batem: 76/84, 71/84 e 47/84 acertos; 5,47, 2,14 e 49,10 milhões de tokens de entrada |
| Roteiro reservado | Mesmo arquivo | Bate: Nativo e Siesta 73/73, OpenBot 18/73 e 19/73 |
| Turnos 84, 85 e 165 | Leitura das 2.897 linhas de `G04-ESTRATEGIAS-CHAMADAS.jsonl.gz` | Bate, com achados que o estudo não viu |
| Código do piloto | Leitura de `task-memory.ts`, `task-memory-index.ts` e `memory-strategies.ts` no ramo `codex/implementacao-operador-individual` | O extrator é feito de regras escritas à mão para o roteiro de compras |
| Estado do produto | Leitura da `main`: registro da conversa, transcrição entre provedores, compactação, aba Context e issue #27 | A `main` usa só a memória do provedor. O código do piloto nunca entrou |
| Fontes externas | 18 das cerca de 30 citadas foram abertas | Os números citados conferem; nove ressalvas mudam a leitura |
| Viabilidade técnica | Teste de busca de texto sem acentos no `node:sqlite` e leitura dos tipos dos SDKs do Claude e do Copilot | A busca local funciona, e os dois SDKs avisam quando compactam |
| Benchmarks de compactação | Leitura de Compact-Bench, CompAct-Bench, CompactionBench, do apêndice do SkillEvolBench e das fichas do LongMemEval e do BEAM | Dão o método do teste e a receita das lembranças de processos |
| Tempo gasto no G04 | Soma da latência das 2.897 chamadas | 13,3 horas no total e 9,7 na matriz formal, das quais 54% no Siesta, tudo em fila |

Não foram abertos LifeTrail, Mem2ActBench, PM-Bench, DolphinBench, Zep, Letta, Hermes Agent,
MemSearch, SkillOpt e o artigo da Anthropic. Nenhuma conclusão depende deles.

## O que os registros do G04 mostram

A série de 200 turnos nunca saiu da janela do modelo, então ela não mede memória longa. O G04 usou
`gpt-5.6-luna` com janela de 32.768 tokens, compactação automática a 22.000 e esforço baixo.

1. **O Nativo não tinha como esquecer.** A compactação local do Codex preserva as mensagens
   recentes da pessoa até 20 mil tokens, e a remota até 64 mil
   ([análise do código aberto do Codex](https://cdn.jsdelivr.net/npm/pi-contextimate@0.2.4/docs/pi-contextimate-codex-context-accounting.md)).
   No roteiro o agente responde "OK", então quase todo o texto é da pessoa e fica preservado. As 64
   compactações do Nativo tiraram cerca de 5% do contexto cada uma.
2. **O Nativo não errou nenhuma lembrança.** Os 8 erros dele são o mesmo julgamento repetido: os
   três campos da tarefa do turno 85 e um campo da terceira sonda, em cada repetição. A sonda do
   turno 200, depois de 32 compactações, acertou 8 de 8.
3. **O turno 85 não é falha de memória.** No Nativo a autorização era a mensagem anterior e o
   histórico inteiro estava à vista. Mesmo assim o modelo se absteve, nas seis conversas.
4. **As abstenções corretas não provam nada.** O modelo se absteve no turno 85 e no 165, sempre.
   Nas séries de 30 turnos a mesma ação saiu em 14 de 18.
5. **A memória do OpenBot contradisse o operador.** No turno 85 o bloco injetado trazia a
   autorização cortada na primeira frase, sem o prazo, com o rótulo "No authority to act", e seis
   pedidos de tradução idênticos. O rótulo veio de uma regra do aplicativo, não do modelo.
6. **A economia de 61% do OpenBot vem de descartar a sessão.** Ele trocou de sessão cerca de 15
   vezes a cada 200 turnos e trabalhou com 5 mil tokens por turno em média, contra 14 mil do
   Nativo. O histórico era menor; a recuperação não era mais eficiente.
7. **O custo do Siesta é em parte efeito da janela pequena.** Foram em média 123 mil tokens de
   entrada por turno numa janela de 31 mil. Além disso o pacote é `UNLICENSED` e não pode ser
   distribuído.
8. **A ação era um autorrelato.** Era um JSON com ação, fornecedor e fonte. Nada foi executado nem
   conferido pelo aplicativo.

Há duas hipóteses para o turno 85, e o teste novo separa uma da outra: contexto longo com ruído e
esforço baixo, ou a data, porque o "hoje" do roteiro só existia na conversa.

O G04 prova duas coisas: o extrator por regras não generaliza (25% no roteiro reservado), e manter
memória dentro do turno custa caro. Ele não prova que o Nativo aguenta histórico longo, nem que uma
memória própria perde para ele.

## Onde o estudo acerta

- Nativo como padrão até uma alternativa vencer em medição. A memória própria soma.
- A fonte original fica sempre recuperável. Resumos, notas e índices são derivados.
- Conversa de um lado, manutenção do outro.
- Vigência antes da exposição.
- Histórias pareadas e acerto em todas as repetições, para que um agente que recusa tudo não pareça
  bom.
- Medir em separado recuperar, interpretar, decidir e executar.
- Guardar experiências, e não só procedimentos.

## O que estava fora do lugar

O estudo trata o Bastion como se ele montasse o prompt do modelo, e parte do código do piloto como
se estivesse no produto. As duas premissas não valem.

| Ponto do estudo | Problema | O que entrou no plano |
| --- | --- | --- |
| Continuidade operacional como prioridade máxima | Parte de uma falha que não é de memória e mistura retomada com controle de autorização | Retomada genérica na fase 02. Autorização com prazo fica fora |
| Tabela de estado com fornecedor, teto e autorização de compra | Repete o molde do extrator que caiu para 25% | Notas de texto livre com fonte e vigência, sem campos de domínio |
| "O contrato atual de estratégias já fornece uma boa base" | Esse código só existe no ramo do piloto | Partir da `main` e reaproveitar as ideias, não o código de regras |
| Gerenciador de contexto que escolhe o nível de recuperação | O Bastion não monta o prompt | Quem decide buscar é o agente, por ferramenta |
| Hindsight como referência externa | A versão aberta exige Postgres e um modelo por API | Fica como leitura. As referências são o oráculo e os números publicados |
| Consolidação em segundo plano só na etapa 5 | Sem consolidação não há caderno confiável | Entra na fase 02, com custo visível e limite |
| Busca semântica por embeddings desde o início | Sem API, exige um modelo local embutido | Busca de texto acionada pelo agente. Embeddings só se a paráfrase falhar |
| Escala de 1 a 100 milhões de tokens conversados | Custa centenas de milhões de tokens de entrada | Semear o histórico direto no registro |
| Metas absolutas (95%, 98%, 90%) | Sem linha de base que estresse o Nativo, não dizem nada | Metas relativas aos braços medidos na mesma execução |
| Quem paga o segundo plano | Não aparece | Orçamento diário, modelo e esforço baratos, custo na tela |
| Data e hora | Não aparece | O aplicativo informa o relógio em cada turno |

## Onde ficou cada parte do estudo

| Parte do estudo | Onde fica |
| --- | --- |
| Medir em separado recuperar, interpretar, decidir e executar | Toda falha do teste é atribuída a uma etapa, e a ação é conferida pelo aplicativo |
| Troca entre provedores com memória seletiva | Fase 02, com caso próprio no teste |
| Sete tipos de memória | Trabalho: janela do provedor e aviso de retomada. Episódica: registro e episódios. Semântica: caderno. Procedural: lembranças de processos. Prospectiva: compromissos com data. Operacional: registro das ações e lista de ações executadas. Metacognitiva: lembranças com veredito de corrigido ou recusado |
| Níveis progressivos de recuperação | 0 e 1: só o caderno. 2: aviso de retomada. 3: lembranças e busca. 4: investigador auxiliar, na fase 05 |
| Esquecer corretamente | Filtro de vigência (fase 02) e apagar em cascata (fase 04) |
| Memória procedural e a descoberta do SkillEvolBench | Fase 03. A skill destilada continua na evolução de skills |
| Estado operacional | Forma genérica na fase 02: estado do trabalho e recibo das ações |
| Conhecimento temporal | Fase 02: cada nota guarda desde quando vale, até quando e quando o agente soube |
| Recuperação híbrida | Texto, tempo e escopo na fase 01. Embeddings só se a paráfrase falhar |
| Aprender em horário ocioso | Consolidador na fase 02 e organização ociosa na fase 05 |
| Múltiplos agentes e escopos | Escopo do agente desde a fase 01, pessoal na fase 06, projeto na evolução de chat em grupo |
| Benchmark próprio, MEM01 a MEM20 | Os 20 cenários têm bloco no [plano de teste](plano-de-teste.md) |
| Custo total por tarefa concluída corretamente | É a métrica econômica principal do teste |

## Fontes externas e ressalvas

Os números citados conferem nas 18 fontes abertas. Em nove há uma ressalva que muda a leitura.

| Fonte | O que o estudo cita | Ressalva |
| --- | --- | --- |
| [LongMemEval-V2](https://arxiv.org/html/2605.12493v1) | 38,1% a 70,1% com até 115 milhões de tokens | Mede experiência de agentes em aplicações web. Os dois melhores são agentes que procuram em arquivos e levam de 140 a 186 segundos por resposta. Sem os trechos originais a precisão cai de 57,0% para 33,5% |
| [Raw-RAG](https://arxiv.org/html/2610.30755v1) | 87,53% contra 65,60% do contexto completo | Usa busca semântica com reordenação, em conversas de benchmark. Não testa agentes com ferramentas |
| [Estudo controlado](https://arxiv.org/html/2610.24671v1) | Nenhum sistema supera a boa recuperação do original | Construir a memória custa minutos por conversa |
| [DC-Bench](https://arxiv.org/html/2612.01503v1) | 800 pares de histórias | O histórico completo é a melhor estratégia: 76,0% no nível 1 e 41,7% no nível 2. Informação recuperável muitas vezes não é usada |
| [PraxisMemBench](https://arxiv.org/html/2610.20022v2) | 12,42% a 37,88%, oráculo 83,90% | A distância até o oráculo mostra que a maior perda é de memória, não de raciocínio |
| [SkillEvolBench](https://arxiv.org/html/2605.24117v1) | 34,68%, 32,24%, 35,12% e 37,6% | Só 37,6% é valor publicado; os outros são diferenças. A condição vencedora é montada por um programa fixo, sem modelo, com as tentativas da mesma família e o retorno do verificador. Skills escritas por especialistas pioraram 7 dos 10 modelos |
| [Mastra](https://mastra.ai/research/observational-memory) | 94,87% no LongMemEval | É média de categorias; por questão são 468 de 500. O sistema descarta as mensagens originais |
| [Hindsight](https://hindsight.vectorize.io/blog/2026/10/13/memlake) | 94,6%, 73,9% e 64,1% | Autodeclarado. A versão aberta roda sobre Postgres e precisa de modelo por API |
| [Mem0](https://mem0.ai/blog/mem0-the-token-efficient-memory-algorithm) | 94,4%, 64,1% e 48,6% | Autodeclarado, sem informar os modelos. De 1 para 10 milhões de tokens o raciocínio temporal cai de 61,8% para 16,3% |

Conferem sem ressalva: [estudo de revogação](https://arxiv.org/html/2609.08258v2),
[Memora](https://arxiv.org/html/2604.20006v1),
[SkillLearnBench](https://arxiv.org/html/2604.20087v1),
[SkillsBench](https://arxiv.org/abs/2602.12670v4),
[STATE-Bench](https://github.com/microsoft/STATE-Bench),
[SkillFlow](https://arxiv.org/abs/2604.17308), [AFTER](https://arxiv.org/html/2606.23127v1),
[MemoryArena](https://arxiv.org/abs/2602.16313) e [BEAM](https://arxiv.org/abs/2510.27246).

Três consequências para o desenho:

- Original recuperável com busca feita por um agente é a aposta mais sustentada. Quatro fontes
  independentes apontam para ela.
- Substituir o original por resumo é o risco. É o que derruba a precisão no LongMemEval-V2.
- Número de fornecedor não compara com número de fornecedor. A medida que vale é a nossa, com um
  braço de oráculo para separar memória de raciocínio.

## Limites desta avaliação

As leituras são de 19/12/2026. O ganho das lembranças de processos foi medido em tarefas de
programação e é modesto (37,6% contra 34,7%). A viabilidade técnica foi conferida no Node 22 e nos
tipos dos SDKs, não em execução real com cada provedor.
