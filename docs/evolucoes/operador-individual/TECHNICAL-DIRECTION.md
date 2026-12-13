---
schema_version: "technical-direction/1"
product_id: "openbot"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-13T11:57:30-03:00"
---

# Direção técnica do OpenBot · Operador individual

**O operador pode continuar na mesma conversa por tempo indeterminado.** Compactações, reinícios e trocas de modelo fazem parte da vida dessa conversa. O OpenBot conserva sua identidade e recupera o que ainda é válido para o assunto retomado. Uma pergunta sobre o orçamento pode exigir que o aplicativo recupere a correção e sua fonte. Quando a memória estiver ligada, o Siesta fornecerá sua síntese a cada turno. Uma pergunta sobre outro assunto pode dispensar qualquer busca adicional. A memória pode ficar desligada. Em ambos os modos, a pessoa pode pedir uma sugestão, explorar uma hipótese ou mudar de ideia. Essas mensagens continuam fazendo sentido como conversa, inclusive quando nada justifica promover seu conteúdo a memória durável.

O caso que orienta o desenvolvimento é simples. O operador reduz o teto de R$ 50 mil para R$ 35 mil. Um agente encontra uma oferta de R$ 32 mil. Ao reabrir a conversa, o operador precisa recuperar o novo teto, abrir a mensagem da correção e ver que a contratação continua pendente. A oferta cabe no orçamento. Autorizar a compra é outra decisão. Perder qualquer uma dessas distinções muda a resposta que o produto entrega.

## Escopo e autoridade

O parecer original do Distinguished Product Engineer examinou a **Parte 1** em `a8908aa27`. O plano define a experiência e as oito etapas. O catálogo original definiu 31 cenários. O operador escolheu o motor de memória e o contrato dos seus dois modos, descritos na etapa 2. As demais recomendações orientam as escolhas de Desenvolvimento. O catálogo de MCPs e conexões de outros ambientes pertence à Parte 2. Comandos de outras pessoas e compartilhamento de históricos pertencem à Parte 3. [PR #1][pr] · [Plano de evolução][plano] · [Catálogo de cenários][catalogo]

**Histórico da PR #1.** Os primeiros commits documentais partiram da tag Apache `v0.1.11`, em `e9cae2a`, e a PR foi comparada à `main` em `58feb2087`, da linha PolyForm. O plano original propôs desenvolver em `codex/evolucao-apache` e conservou `codex/apache-0.1.11` como referência. O snapshot posterior `a6fe240` ofereceu material para adoção seletiva. Os 31 cenários aguardavam execução quando o parecer foi escrito. [Commits da PR][commits] · [Tag de partida][tag] · [Snapshot Apache][snapshot] · [Licença da base de comparação][polyform]

**Evolução da decisão.** A PR #5 implementou o primeiro piloto sobre a branch do operador individual. Na revisão `56f1712`, já havia memória seletiva própria, tratamento de vigência e retenção e uma comparação longa com o Codex nativo. A próxima implementação prevista neste guia substitui esse motor pelo fork do Siesta. As medições da PR #5 servem de referência para o novo ensaio. A futura integração à `main` continua uma decisão separada. [PR #5][pr5] · [Comparação pareada da implementação anterior][serie5]

## Etapa 0 · Saber o que funciona na instalação original

O primeiro resultado é uma descrição reproduzível do que aconteceu **no Mac do piloto**, inclusive se a primeira instalação falhar. A tag distingue o diretório de metadados do Electron em desenvolvimento, mas constrói as pastas de agentes, arquivos compartilhados e downloads sob `~/OpenBot`. Para caracterizar a tag intacta, recomendo usar um usuário de sistema dedicado ao ensaio, com dados sintéticos e autenticação controlada pelo operador. Assim, os dados que a tag cria durante o piloto ficam em diretórios distintos dos usados no trabalho diário. [Inicialização do aplicativo][devprofile] · [Raízes de arquivos][roots] · [B01–B05][b]

O `check` da tag inclui testes, navegador e build. O `codex:doctor` verifica a comunicação com a CLI sem iniciar um turno de modelo. As evidências respondem a perguntas diferentes. Registrar instalação com o lockfile, abertura sem conta, autenticação e resposta literal ao marcador **IPÊ-27** por provedor disponível. Interromper o turno com mensagens na fila mostra ordem e possíveis duplicações. O pedido de A para B, inclusive com dois destinatários na simulação, caracteriza o encaminhamento existente. O anexo, a página local e a troca de provedor permitem comparar o que a interface exibe com o que o próximo turno recupera. Preservar a primeira falha da tag e atribuir eventual correção à sua própria revisão. [Comandos da tag][commands] · [Cenários da instalação][b]

## Etapa 1 · Tornar os dados recuperáveis e localizar a perda de contexto

**Recuperar um perfil significa reabrir o trabalho na versão de origem.** A cópia precisa abranger estado da fila, ordem das mensagens, anexos com seus bytes e vínculos com conversas e sessões. Na revisão `a6fe240`, a importação registra os agentes antes de vincular as sessões antigas de cada provedor. Uma interrupção nesse intervalo pode deixar o agente visível sem o vínculo necessário para retomar a conversa. Recomendo tornar essa operação retomável por identidade e conferir o conteúdo pela origem e pelo destino. O custo de preservar a cópia inicial é justificável porque uma migração aparentemente bem-sucedida pode ocultar uma perda até o próximo uso. [Importação no snapshot][migration] · [D01–D03][d]

Na tag, mudar entre Codex e Claude limpa o identificador da thread do agente. O snapshot posterior mantém uma conversa local em SQLite e recompõe o histórico para o novo provedor. Ao ultrapassar 60 mil tokens **estimados**, destina até 85% desse orçamento às mensagens recentes e encurta cada mensagem antiga para até 600 caracteres. Uma decisão no meio de uma mensagem longa pode, portanto, estar acessível na tela e ausente no pedido. Nas histórias curta e longa, distinguir o **registro persistido**, a **entrada observável no adaptador** e a **resposta obtida**. A expansão interna que uma CLI não expõe deve ficar identificada como desconhecida. [Troca na tag][tagswitch] · [Seleção do histórico][handoff] · [Estimativa e recorte][excerpt]

Para a linha própria, recomendo reaproveitar separadamente os comportamentos de persistência e recibo que servem ao operador individual. Importar os 37 commits em bloco também traria componentes de conta e equipe. Pacote, perfil e origem de atualização precisam ser distinguíveis da instalação original desde D03. Até existir um canal próprio, o plano admite atualização desativada. [Comparação das revisões][snapshot] · [Configuração de publicação da tag][package]

## Etapa 2 · Retomar a tarefa com a decisão correta

### Motor e modos de operação

O motor de memória adotado é um **fork fiel de `langwatch/siesta` 0.1.2**, na revisão `881bc46028bdc095b1451c3a7705e23a7506611e`. Usar o motor, os comandos, a árvore de sínteses e os testes dessa revisão. Registrar a revisão de origem e identificar as adaptações do OpenBot, incluindo armazenamento, visibilidade e integração com os provedores. O seletor próprio, a extração de fatos e a composição de respostas de memória da PR #5 saem do caminho ativo. Os controles de permissão, vigência, retenção e execução continuam no aplicativo. [Siesta 0.1.2][siesta] · [Comandos e semântica][siesta-resumos] · [Controles de origem do OpenBot][legado-controles]

**Condição para incorporar o código.** O manifesto declara `private: true` e `UNLICENSED`, e o README classifica a licença como privada. Antes de incorporar ou distribuir o fork, registrar autorização verificável do titular ou uma licença publicada que cubra a revisão, as modificações, o uso e a distribuição pretendidos. Guardar o escopo, as condições e os avisos aplicáveis à distribuição do OpenBot. Enquanto essa evidência faltar, a incorporação do fork permanece bloqueada. O trabalho de especificação e os testes de caixa-preta com dados sintéticos podem preparar a integração. A escolha do motor permanece a mesma. [Manifesto][siesta] · [Declaração dos autores][siesta-licenca]

Uma conversa nova começa com a memória adicional **desligada** até a pessoa optar por ligá-la. Na migração, preservar escolhas explícitas, inclusive a escolha de desligar. Uma configuração herdada do antigo padrão ligado não demonstra consentimento. Desligar suspende o uso do livro e mantém o histórico operacional visível. A remoção de conteúdo segue a política de retenção e a operação de apagamento.

| Modo | O que o operador recebe | O que o host envia ou permite |
|---|---|---|
| **Desligado** | O mesmo chat, com a continuidade e a compactação que seu provedor suporta. O histórico local continua sujeito à política de guarda. | O agente recebe zero bytes de memória adicional. Suspender a captura e o uso do livro nessa conversa, inclusive em tarefas de fundo. O host continua aplicando os prazos de exclusão já definidos. Desativar também as instruções e ferramentas de memória e qualquer recuperação pelo seletor antigo. Uma fonte que o operador anexou explicitamente integra o pedido normal. |
| **Ligado** | O agente pode guardar o que merece sobreviver à sessão, reconhecer correções e abrir uma memória até sua fonte. | Incluir **uma vez no contexto efetivo de cada turno** o `wake` aplicável ao agente e às permissões atuais, inclusive no primeiro turno após compactação, retomada ou troca de modelo. `recall` e `zoom` acrescentam os detalhes de que a pergunta precisar. Um pedido autossuficiente recebe o `wake` e pode terminar sem consulta adicional. |

A compactação nativa do Codex ou de outro provedor resume o histórico ativo daquela sessão. Um `nap` do Siesta comprime um intervalo de **notas de memória**. Um pode ocorrer sem o outro. No OpenBot, o transporte precisa garantir a presença do `wake` vigente e evitar acumular suas versões antigas. Em uma sessão nativa, isso pode exigir substituir a instrução de sessão ou reconstruir o contexto permitido. Em um adaptador sem estado, montar o pedido observável. Ao desligar, verificar o primeiro turno efetivo e reabrir uma sessão de provedor se a anterior ainda puder expor conteúdo de memória. A identidade da conversa no desktop se conserva. Reutilizar a sessão nativa entre turnos compatíveis e rotacioná-la apenas quando necessário à correção, à mudança de modo ou à retirada de conteúdo. [Protocolo do Siesta][siesta-integracao] · [Continuidade na PR #5][serie5]

### O que guardar e por quanto tempo

O histórico preserva a conversa para leitura humana. Os registros de estado guardam ações, pendências e recibos. O livro do Siesta guarda **notas escolhidas por sua utilidade futura**, com autoria, proveniência, escopo e referência à origem. Um pedido explícito para lembrar, uma preferência durável ou uma definição adotada pelo projeto podem justificar uma nota. Uma página lida, uma pesquisa avulsa ou uma hipótese de trabalho podem ficar na conversa ou no artefato autorizado. O agente observa o que o operador diz em linguagem natural e decide se cabe anotar. [Orientação de captura do Siesta][siesta-captura] · [M01–M03][m]

| Comando do fork | Comportamento a preservar no OpenBot |
|---|---|
| `note` | Uma nota curta por fato durável. O agente escolhe uma proveniência entre `said`, `decided`, `verified`, `inferred`, `observed` e `unknown`. Preservar autoria real, origem, trechos literais e fonte do operador. Um palpite permanece identificável como inferência. |
| `wake` e `nap` | `wake` apresenta notas recentes e sínteses dos intervalos antigos. O agente escreve o `nap` pendente. O motor confere limite, citações protegidas, trechos fixados e o rótulo de inferência em blocos mistos. Um resumo pode cumprir essas verificações e ainda inverter o sentido de uma decisão. |
| `recall` e `zoom` | `recall` pesquisa lexicalmente as entradas visíveis, com tolerância a um erro por palavra de quatro ou mais letras. `zoom` abre uma síntese nas duas metades. O OpenBot permite seguir o ID até a fonte retida, conferindo a permissão no momento da leitura. |
| `correct`, `forget` e `remove` | `correct` anexa a correção e invalida as sínteses ancestrais. `forget` descarta a síntese indicada e seus ancestrais para refazê-los, mantendo as entradas. `remove` torna vazio o texto da entrada, registra a remoção e invalida ancestrais. A interface distingue refazer uma síntese e apagar um fato. |

As funções auxiliares públicas sugerem regras a partir de expressões em inglês e de sobreposição lexical. A integração em português deve preservar a fala original, usar as capacidades do agente para propor notas e testar paráfrases, negação e condicionais. Documentar adaptações de idioma no fork. O operador pode continuar conversando sem comandos ou marcações especiais. [Proveniências e limites][siesta-tipos] · [Sugestões de captura][siesta-extracao] · [Validação do nap][siesta-nap] · [Correção, remoção e esquecimento][siesta-livro]

**Visibilidade e escopo.** O host fornece ao motor a visibilidade **atual** das fontes para a pessoa, projeto, conversa e agente autorizados. O upstream distingue `you`, `team` e canal. Uma síntese que reúne fontes com visibilidades diferentes só pode aparecer inteira para quem pode ver todas. Na falta de acesso, o motor pode descer às partes permitidas. O CLI local do upstream assume acesso às fontes locais. A integração do OpenBot precisa passar seu próprio verificador de acesso e vincular notas e operações às identidades do perfil. O filho recebe somente a vista autorizada, consulta por referência e devolve candidatos ao agente principal, responsável pelas escritas. [Visibilidade das sínteses][siesta-vista] · [CLI local][siesta-cli] · [Regras de subagentes][siesta-captura]

**Vigência, histórico e retenção.** Para “pode comprar esta unidade até sexta, após a vistoria”, o OpenBot conserva a autorização estruturada, a fonte humana, a condição, o prazo e a ocorrência a que se aplica. O executor confere vigência, condição, destinatário, versão e consumo **no momento do efeito**. Depois de executada, vencida ou revogada, uma pergunta histórica pode abrir o recibo enquanto houver retenção. Uma compra futura exige sua própria autorização. A escolha de fornecedor vale para o projeto especificado e a preferência pessoal segue seu escopo. Os sete dias do Siesta para sinalizar inferências antigas orientam revisão de hipóteses. Os prazos de execução, encerramento e guarda vêm do OpenBot. [Contrato anterior de vigência e retenção][legado-controles] · [Critério de inferências antigas][siesta-idade]

Ao vencer a retenção, impedir desde o próximo acesso que a informação chegue ao `wake`, a uma busca, a uma resposta tardia de um filho ou a um resumo antigo do provedor. Aplicar a exclusão por afirmação às fontes, índices, ecos, sínteses e cópias sob controle do aplicativo. Explicitar o alcance sobre originais e dados já enviados. Se outras declarações compartilham a mesma mensagem, conservar as que ainda podem ser usadas. Após reiniciar, completar a limpeza pendente antes de expor conteúdo retirado.

### A mesma conversa por tempo indeterminado

**Persistência e migração.** Preservar a identidade da conversa e das mensagens, as decisões operacionais e os recibos do perfil. O fork define o contrato `MemoryStore` para entradas e nós da árvore. O adaptador do host deve respeitar IDs estáveis, correções, remoções e materialização de sínteses. Migrar as notas legadas elegíveis com mapeamento durável da identidade da afirmação e da sua origem para o ID do Siesta. Conferir autoria e evidência antes de atribuir `said` ou `decided`. Uma origem ambígua exige `unknown` ou a permanência da informação apenas no histórico. Reaplicar retenção, retiradas e permissões antes da primeira leitura ou geração do `wake`. Um perfil ainda sem opção explícita pode continuar com seu histórico operacional enquanto a pessoa decide ativar o livro. O comando `import-optmem` atende ao formato OptMem e não é um importador dos perfis OpenBot. [Contrato do armazenamento][siesta-store] · [Importação oficial][siesta-importacao]

Se o processo parar entre registrar uma correção e atualizar a árvore, a retomada privilegia a correção e sua fonte sobre qualquer resumo antigo. Se houver efeito externo pendente, reconciliar o recibo antes de repeti-lo. Uma migração interrompida deve retomar do último estado consistente, com reconciliação de IDs para impedir duplicatas. Verificar o mesmo perfil após duas aberturas, duas tentativas de migração e uma correção após a troca. Comparar contagem de notas elegíveis, referências abertas, afirmações apagadas e recibos. Na conclusão, apenas o fork produz memória nos novos turnos. O histórico de chat ainda pode ser aberto para consultar evidências autorizadas. Distinguir a página carregada na interface, a entrada realmente enviada ao adaptador e a expansão interna que o provedor torna observável. [D01–D03][d] · [P01–P03][p]

**Janela, custo e cache.** No upstream as notas têm por padrão até 280 bytes, e as referências de orçamento são 12.000 tokens para a camada pessoal e 4.000 para a do agente. A renderização aproxima o orçamento por caracteres, admite margem de 25% no bloco histórico e acrescenta cabeçalho, novidades quando há um cursor `since` e até três inferências antigas para revisão. O resultado completo pode exceder a estimativa. Medir o `wake` na requisição serializada e verificar cada chamada, inclusive a continuação de uma ferramenta, considerando instruções, histórico nativo, anexos, schemas, resultados e reserva de saída. Na primeira chamada após compactar, se a telemetria estiver ausente ou ainda refletir o ciclo anterior, reservar espaço com uma estimativa conservadora e identificá-la na medição. Se a janela for insuficiente, usar um orçamento suportado menor ou comunicar a limitação e preservar a tarefa para retomada. Um turno classificado como “ligado” precisa efetivamente conter seu `wake`. [Limites do upstream][siesta-tipos] · [Renderização completa][siesta-orcamento]

A integração de referência para Claude Code atualiza `WAKE.md` ao iniciar a sessão e após uma escrita de memória. No OpenBot, reutilizar a renderização enquanto a revisão do livro, a visibilidade, a vigência e o relógio relevante forem compatíveis. Invalidar a cópia quando alguma dessas condições mudar. Medir a estabilidade do prefixo e os tokens de entrada atendidos pelo cache nas superfícies que dão essa telemetria. Um acerto de cache reaproveita trabalho do provedor. O conteúdo continua ocupando espaço na janela. O armazenamento local de referência relê o log e os nós da árvore em operações comuns. Medir CPU, I/O, RAM do desktop, tempo de resposta, trabalho e tentativas dos `naps` em acervos crescentes. [Atualização do arquivo de memória][siesta-hook] · [Leitura do repositório local][siesta-disco] · [Acesso do motor ao armazenamento][siesta-store]

### Validação do fork contra a compactação nativa

Na PR #5 em `56f1712`, cinco pares de conversas no Codex compararam a compactação nativa com a mesma configuração acrescida do **seletor legado**. Nos campos do gabarito, o nativo acertou **185/190** e o seletor **177/190**. Com o seletor, 0/400 turnos autossuficientes receberam memória e 12 trechos alheios apareceram nas sondas. Esses números descrevem o comportamento anterior. O upstream também relata que 14% dos 467 fatos usados após 47 compactações em **uma sessão do OptMem**, antecessor do Siesta, apareciam apenas na memória. Esse relato é observacional. Ainda falta medir o fork integrado ao OpenBot. [Ensaios e condições da PR #5][serie5] · [Relato dos autores][optmem]

Executar a suíte do Siesta da revisão incorporada, com os 33 testes de referência, e manter os resultados separados de M01–M03, P01 e G04. Comparar em perfis novos **A**, provedor com continuidade e compactação nativas, e **B**, mesmo provedor com o fork ligado. Fixar modelo, janela, ferramentas da tarefa, instruções comuns, roteiro, fontes e critérios de acerto. As ferramentas próprias do Siesta só ficam disponíveis em B. Fazer séries com compactações sucessivas solicitadas em pontos iguais e séries que alcancem o limite por uso. Registrar ocorrências reais e tentativas insuficientes. Manter o legado como referência histórica identificada. [Suíte de comportamento][siesta-testes] · [Catálogo do piloto][catalogo]

Alternar pedidos independentes com retomadas distantes, perguntas sobre outros projetos, preferências, decisões condicionais, correções, vencimento e remoção de uma entre duas afirmações da mesma fonte. Conferir pedido efetivo, resposta publicada e possibilidade de abrir a evidência após compactações, reinício e troca de modelo. Medir por braço acerto, uso de fatos vencidos, falsa autorização, lacunas percebidas, retrabalho e intervenções do operador. Registrar tamanho e repetição do `wake`, leituras adicionais por `recall`/`zoom`, chamadas para `note`/`nap`, tokens com e sem cache, latência e intervalo entre compactações. Em B, pedidos independentes podem receber só o `wake` da vista correspondente. O ganho da integração deve ser demonstrado nos resultados e custos medidos. [G04][g] · [LongMemEval][longmem]

## Etapa 3 · Levar a mesma tarefa a outro modelo

Recomendo dar à tarefa uma identidade estável no OpenBot e tratar sessões de provedor como substituíveis. A transferência leva decisão, fonte e pendência em ambas as direções, mesmo sob janela curta. O plano preserva Codex e Claude e introduz Ollama e depois LM Studio, cada qual com evidência própria. Na tag, o host solicita compactação ao Codex a partir de 80% da janela informada, e o adaptador Claude delega a compactação ao Claude Code. Um provedor que não informa pressão de contexto pode usar uma política explícita de janela. A comparação precisa identificar a política utilizada. [Compactação na tag][compact] · [Adaptador Claude][claudecompact] · [P01–P03][p]

As capacidades anunciadas devem refletir o **modelo, o destino configurado e os controles que o adaptador consegue exercer**. Um modelo só de texto continua útil para conversar. Quando a tarefa permite ler um arquivo, o aplicativo confere a autorização no momento da leitura, inclusive após revogação ou cancelamento. Com o modelo já instalado, o caso local deve funcionar sem internet. Em Ollama e LM Studio, cancelar durante a geração deve encerrar o turno como interrompido e permitir uma nova tentativa identificável. Servidor desligado e modelo ausente pedem diagnósticos diferentes. O operador precisa saber para onde os dados vão, inclusive quando o agente lê ou escreve memória ou delega uma pesquisa. A compatibilidade de protocolo facilita reaproveitar o adaptador, mas as ferramentas e o destino efetivo exigem observação por combinação. [Ollama][ollama] · [LM Studio][lmstudio] · [Casos locais][p]

## Etapa 4 · Delegar sem perder a decisão, a evidência ou o controle

O agente principal pode responder diretamente, abrir **uma sessão filha efêmera** para uma pergunta ou chamar **um perfil salvo**. Recomendo execução direta para uma consulta curta já respondida no histórico. A pesquisa volumosa em páginas de fornecedores justifica uma sessão filha mesmo se o operador só tiver um agente. Um perfil salvo faz sentido quando o operador o indica ou quando suas instruções ou capacidades são relevantes. A indicação identifica o perfil desejado e continua sujeita às permissões da tarefa. O perfil pode atender pessoas, agentes ou ambos. Cada chamada abre uma execução própria. Encerrar o auxiliar libera seus recursos e preserva a evidência autorizada sem criar um perfil permanente. [G01–G07][g]

O modelo propõe a rota e registra um motivo curto. O aplicativo aplica o modo escolhido. Em **desligado**, o principal executa. Em **automático**, as três rotas ficam disponíveis. Em **obrigatório**, só o filho autorizado pode exercer a ferramenta elegível.

A tag reutiliza uma thread persistente por agente, concede poderes amplos aos runtimes e usa uma partição persistente de navegador. Por isso, abrir uma janela ou atribuir um ID ao filho resolve apenas parte do problema. No piloto, a sessão por tarefa precisa limitar também arquivos, abas, dados de navegação, ferramentas e credenciais acessíveis. Se o adaptador não consegue reservar a ação ao filho, o produto informa a limitação e deixa a ação pendente. [Sessões da tag][threads] · [Permissões do Claude][claudeaccess] · [Partição do navegador][browser]

**O que vai e o que volta.** O filho recebe pergunta, critério de conclusão, referências permitidas e orçamento. Devolve estado, achados, trechos ou links, contradições, pendências e eventual recibo. As páginas completas e os registros de ferramentas ficam associados à execução filha. O principal pode abrir um trecho específico conforme a permissão atual. No caso de dois prazos publicados, preserva ambos e as respectivas fontes. Se a segunda fonte não foi aberta, a síntese indica o que falta. A memória pessoal, a de um perfil e a da tarefa têm escopos distintos. O principal avalia se um achado do filho merece uma nota no Siesta. Conserva a autoria e a fonte original. [Isolamento, pesquisa e retorno parcial][g]

O piloto admite um nível de delegação e limites conjuntos de tempo, tokens e filhos simultâneos. O aplicativo vincula cada retorno à tentativa que o originou, reavalia sua validade na retomada e incorpora uma entrega válida no máximo uma vez. Se houver cancelamento, limite ou revogação, conserva o trabalho parcial ainda autorizado e explicita por que a conclusão ficou aberta. Uma nova tentativa recebe o orçamento restante e as permissões vigentes.

**Como interpretar o ganho.** Comparar trabalho direto e delegado com mesmo modelo, tarefa, ferramentas, estado inicial, orçamento total e gabarito. Usar tanto a consulta curta quanto o site de teste com páginas extensas e prazos divergentes. Só há ganho de contexto no caso G05 quando o **pedido seguinte do principal** utiliza menos tokens e preserva a qualidade e as fontes, inclusive após reabrir a conversa.

Em G04, cruzar memória ligada/desligada com delegação ligada/desligada em histórias curtas e longas. Em cada combinação, registrar a decisão recuperada, a fonte, a abstenção quando a resposta é desconhecida e o retrabalho do operador. Contabilizar também o consumo do principal, dos filhos e das operações do Siesta, inclusive dos resumos escritos pelo agente, a latência e o custo quando informado. Identificar estimativas e marcar como indisponível o consumo que o provedor não expõe. O estudo Context-Folding citado na PR investigou ramificação de contexto com treinamento específico e observou mais chamadas de ferramenta em sua configuração de maior acerto. A comparação local continua necessária para saber se a rota compensa neste produto. [G04–G06][g] · [Context-Folding, tabela 1][fold]

No G05 final da versão 0.2.3, com duas páginas locais e Ollama, o turno seguinte do principal após reabertura recebeu **1.867 tokens** na rota direta e **339** com o auxiliar efêmero. Os totais informados de pesquisa e retomada foram **4.337** e **2.780** tokens. Ambas as rotas mantiveram os prazos de 12 e 19 de abril vinculados às páginas corretas. É um resultado dessa pesquisa. Para decidir se vale delegar outra classe de tarefa, incluir uma pergunta curta, uma pesquisa volumosa e uma que precise reabrir o detalhe, verificando fontes, latência e custo total nas três. [Execução de G05][g05-exec] · [Medições e respostas arquivadas][g05-data]

## Etapa 5 · Ampliar provedores, habilidades e conexões individuais

Gemini, Grok e GitHub Copilot entram em incrementos independentes, pelas APIs ou pelo SDK previstos no plano. Para cada combinação, distinguir configuração, autenticação, direito de uso da conta, resposta real, cancelamento e cota. Se a cota terminar, o aplicativo pode oferecer uma alternativa compatível com a tarefa. Transferir uma tarefa local para um destino remoto exige escolha do operador. Havendo ação já enviada, a nova tentativa consulta seu resultado pela mesma identidade antes de considerar outro envio. [I01–I04][i]

Uma habilidade local tem versão identificável e pode ser atualizada ou revertida. Sua versão determina as instruções utilizadas. A autorização vigente determina as ferramentas disponíveis, inclusive depois de reverter a habilidade. Slack, Discord, Telegram, WhatsApp e e-mail associam cada operação à conta do operador e ao destino autorizado, com evidência por serviço. Desconectar impede novas chamadas. Uma mensagem recebida pode trazer dados úteis, mas só o operador pode ampliar a autorização da tarefa. [Habilidades, conectores e limites][i]

## Etapa 6 · Disparar rotinas e reconciliar efeitos

Botão, agenda e webhook devem levar à mesma regra de execução da tarefa. Cada ocorrência conserva identidade, responsável, destino e estado. A agenda preserva o fuso e a política definida para horários perdidos, inclusive em transições de horário e após desligamento. Um webhook só gera trabalho mediante autenticação válida e para o destino vinculado à rotina. O reenvio do mesmo evento recupera o recibo da ocorrência. Segredo revogado ou evento inválido deixa a fila intacta. [R01–R03][r]

**O recibo da fila confirma entrada. A confirmação de publicação vem do destino.** A revisão Apache posterior grava eventos, resultado local e recibo do comando na mesma transação. Esse mecanismo ajuda a evitar duplicação local. Uma publicação em outro sistema tem sua própria fronteira de falha. Recomendo vincular a aprovação do operador à versão exata do conteúdo e ao destino, e manter a credencial de envio fora do alcance direto do agente. Se o arquivo ou o destinatário mudar, a aprovação anterior perde validade. [Recibo local no snapshot][receipt] · [R03][r]

Se o destino aceitar a publicação e a resposta se perder, o aplicativo conserva a identidade da operação e o estado **resultado incerto**. Na retomada, consulta o destino pelo identificador aceito por ele. Uma confirmação encerra a mesma ocorrência. Se o destino não permite verificar o que aconteceu, a interface mostra o que foi tentado e permite reconciliação pelo operador. Essa distinção também vale para a troca de provedor na etapa 5 e para uma reconexão na etapa 7.

## Etapa 7 · Distribuir o fork e retomar uma execução em andamento

A instalação distribuída precisa identificar origem do pacote, versão, arquitetura, perfil e canal de atualização. A tag configura o feed do projeto original, empacota macOS arm64 e Windows x64, e seu fluxo de release verifica ancestralidade em `origin/main`. Um novo commit que exista apenas em `codex/evolucao-apache` fica fora dessa ancestralidade. Recomendo vincular origem de release, pacote e atualização à linha própria, preservando `LICENSE`, `NOTICE` e os avisos dos componentes incorporados e as condições autorizadas para o fork do Siesta. A evidência por plataforma inclui origem e hash do binário, instalação limpa, atualização de um pacote próprio anterior e repetição da conversa e da correção de teto. Desktop Linux e Mac Intel têm demonstrações separadas. [Empacotamento][package] · [Origem exigida pelo fluxo de release][release] · [E01–E03][e]

Editar um fluxo cria uma nova versão para execuções futuras. A que já está em andamento conserva a versão iniciada. Quando o operador assume o navegador, o agente pausa as ações. Ao devolver o controle, a execução relê aba, página e estado atual antes de continuar. A tag já recusa uma ação baseada em uma revisão de página obsoleta. É um mecanismo aproveitável, ao qual a etapa acrescenta a transferência explícita de controle. [Revisão de página no navegador][revision] · [E02][e]

Executar uma rotina **com o notebook desligado** é uma decisão diferente de distribuir o desktop Linux. Recomendo começar com o desktop individual e a política visível de horários perdidos. Se o operador precisar cumprir o horário enquanto o Mac estiver desligado, um executor Linux individual passa a justificar custo contínuo e custódia dos dados e credenciais autorizados. Nesse caso, a fila fica disponível ao executor responsável e o desktop reconectado recupera a mesma ocorrência, entrega e evidência. [Rotinas individuais][r] · [E03][e]

## Decisões e evidência para o desenvolvimento

- **O plano já fixa** o uso individual, a autorização por tarefa, a preservação das fontes e o controle da versão aprovada para uma ação externa. Na tarefa configurada como local, qualquer mudança para um destino remoto depende da pessoa. As etapas 2 e 4 podem entregar valor com um provedor disponível. Depois da retomada com um provedor, a delegação individual pode avançar em paralelo aos adaptadores adicionais. [Ordem e limites da Parte 1][plano]
- **Cabe ao operador** escolher quando dados de uma tarefa podem sair do ambiente local, o que deve continuar acessível como evidência após esquecer um fato e se a execução com o notebook fechado justifica manter outro equipamento. Uma retenção mais longa facilita auditoria e aumenta a exposição de conteúdo. Remover também o original reduz essa exposição e pode tornar impossível reabrir a fonte. A interface precisa tornar essa consequência compreensível no momento da escolha.
- **Cabe a Desenvolvimento** integrar o fork escolhido pelo operador, selecionar a persistência compatível com seu contrato, implementar o isolamento e os adaptadores e documentar alterações locais. A equipe demonstra em cada modo como a pessoa recupera a fonte autorizada e distingue uma ação pendente de uma confirmada.
- **Ao registrar resultados**, usar ID do cenário e variação, revisão, ambiente, provedor/modelo, conexão real ou simulada e evidência sintética sanitizada. Nos casos A+M, manter o resultado automatizado separado da experiência manual. Um ensaio real impedido por falta de conta ou ambiente fica bloqueado mesmo quando a simulação passa. Os estados planejado, aprovado, falhou e bloqueado pertencem à execução do catálogo. [Convenções de evidência][catalogo]

[serie5]: https://github.com/luizbmendonca/openbot/blob/56f17120c1ba893531f28ccb362f52f66d86efe5/docs/evolucoes/operador-individual/G04-SERIE-LONGA.md#L3-L50
[legado-controles]: https://github.com/luizbmendonca/openbot/blob/56f17120c1ba893531f28ccb362f52f66d86efe5/src/shared/task-memory.ts#L12-L53
[siesta-licenca]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/README.md#L155-L157
[siesta-integracao]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/README.md#L41-L76
[siesta-captura]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/docs/claude-code/CLAUDE.md#L10-L42
[siesta-tipos]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/types.ts#L1-L81
[siesta-extracao]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/extract.ts#L5-L49
[siesta-nap]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/nap.ts#L165-L226
[siesta-livro]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/book.ts#L77-L172
[siesta-vista]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/wake.ts#L29-L50
[siesta-cli]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/cli.ts#L53-L84
[siesta-idade]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/wake.ts#L123-L149
[siesta-store]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/book.ts#L25-L74
[siesta-importacao]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/cli.ts#L104-L109
[siesta-orcamento]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/wake.ts#L100-L151
[siesta-hook]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/docs/claude-code/refresh-wake.sh#L1-L10
[siesta-disco]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/src/file-store.ts#L44-L65
[siesta-testes]: https://github.com/langwatch/siesta/tree/881bc46028bdc095b1451c3a7705e23a7506611e/test
[pr]: https://github.com/luizbmendonca/openbot/pull/1
[siesta-resumos]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/README.md#use
[pr5]: https://github.com/luizbmendonca/openbot/pull/5
[g05-exec]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/EXECUCAO.md#L135-L146
[g05-data]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/G05-PILOTO.json
[longmem]: https://arxiv.org/html/2410.10813v2#S5.SS2
[commits]: https://github.com/luizbmendonca/openbot/pull/1/commits
[plano]: PLANO-DE-EVOLUCAO.md
[catalogo]: TESTES-OPERADOR.md
[b]: TESTES-OPERADOR.md#etapa-0
[d]: TESTES-OPERADOR.md#etapa-1
[m]: TESTES-OPERADOR.md#etapa-2
[p]: TESTES-OPERADOR.md#etapa-3
[g]: TESTES-OPERADOR.md#etapa-4
[i]: TESTES-OPERADOR.md#etapa-5
[r]: TESTES-OPERADOR.md#etapa-6
[e]: TESTES-OPERADOR.md#etapa-7
[tag]: https://github.com/nightly-labs/openbot/tree/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880
[snapshot]: https://github.com/nightly-labs/openbot/compare/v0.1.11...a6fe240209e58ffe5a5fc749d61f306a7218c326
[polyform]: https://github.com/luizbmendonca/openbot/blob/58feb208742fa54c54522bf02d446896bc8da4f9/LICENSE
[commands]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/README.md#commands
[devprofile]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/main/index.ts#L57-L61
[roots]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/bot-store.ts#L40-L46
[tagswitch]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/bot-store.ts#L83-L97
[migration]: https://github.com/nightly-labs/openbot/blob/a6fe240209e58ffe5a5fc749d61f306a7218c326/src/backend/bot-store.ts#L96-L126
[handoff]: https://github.com/nightly-labs/openbot/blob/a6fe240209e58ffe5a5fc749d61f306a7218c326/src/backend/agent-service.ts#L2209-L2266
[excerpt]: https://github.com/nightly-labs/openbot/blob/a6fe240209e58ffe5a5fc749d61f306a7218c326/src/backend/agent-service.ts#L2620-L2637
[siesta]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/package.json
[optmem]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/README.md#why-it-matters
[compact]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/agent-service.ts#L1403-L1478
[claudecompact]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/claude-client.ts#L138-L145
[ollama]: https://docs.ollama.com/api/openai-compatibility
[lmstudio]: https://lmstudio.ai/docs/developer/openai-compat
[threads]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/agent-service.ts#L697-L738
[claudeaccess]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/claude-client.ts#L191-L220
[browser]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/browser-host.ts#L157-L173
[fold]: https://arxiv.org/pdf/2510.11967#page=7
[receipt]: https://github.com/nightly-labs/openbot/blob/a6fe240209e58ffe5a5fc749d61f306a7218c326/src/backend/openbot-database.ts#L158-L205
[package]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/electron-builder.yml#L1-L56
[release]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/.github/workflows/release.yml#L24-L39
[revision]: https://github.com/nightly-labs/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/browser-host.ts#L294-L305
