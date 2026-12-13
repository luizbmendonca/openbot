---
schema_version: "technical-direction/1"
product_id: "openbot"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-13T15:06:29Z"
---

# Direção técnica do OpenBot · Operador individual

**O operador pode continuar na mesma conversa por tempo indeterminado.** O OpenBot conserva a identidade do chat durante compactações, reinícios e trocas de provedor. Cada conversa usa uma estratégia de memória escolhida pela pessoa. **Nativo** conserva a continuidade oferecida pelo provedor, **OpenBot** seleciona memória sob demanda e **Siesta** inclui a síntese autorizada do seu livro a cada turno. Nativo é o padrão. O histórico e os recibos continuam consultáveis segundo as permissões e a retenção.

O operador reduz o teto de R$ 50 mil para R$ 35 mil e encontra uma oferta de R$ 32 mil. Ao retomar o assunto, quer saber o teto vigente, abrir a mensagem da correção e confirmar se a compra continua pendente. Cada estratégia deve mostrar o alcance de sua recuperação. Se faltar a fonte, a resposta indica a lacuna. A oferta caber no orçamento e a compra ter autorização são fatos distintos.

## Escopo e autoridade

O parecer original do Distinguished Product Engineer examinou a **Parte 1** em `a8908aa27`. O plano define as oito etapas e o catálogo original definiu 31 cenários. O operador escolheu manter o seletor OpenBot e oferecer o Siesta como alternativa à continuidade nativa. Desenvolvimento decide como integrar as estratégias preservando seus contratos. O catálogo de MCPs e conexões externas pertence à Parte 2. Comandos de outras pessoas e compartilhamento de históricos pertencem à Parte 3. [PR #1][pr] · [Plano de evolução][plano] · [Catálogo de cenários][catalogo]

**Histórico da PR #1.** Os primeiros commits documentais partiram da tag Apache `v0.1.11`, em `e9cae2a`, e a PR foi comparada à `main` em `58feb2087`, da linha PolyForm. O plano original propôs desenvolver em `codex/evolucao-apache` e conservou `codex/apache-0.1.11` como referência. O snapshot posterior `a6fe240` ofereceu material para adoção seletiva. Os 31 cenários aguardavam execução quando o parecer foi escrito. [Commits da PR][commits] · [Tag de partida][tag] · [Snapshot Apache][snapshot] · [Licença da base de comparação][polyform]

**Evolução da decisão.** A PR #5 implementou o primeiro piloto na branch do operador individual. A revisão `56f1712` contém o seletor do OpenBot, controles de vigência e retenção e uma comparação longa com o Codex nativo. A escolha por conversa e o fork Siesta aqui descritos são orientação para desenvolvimento. A integração futura à `main` é uma decisão separada. [PR #5][pr5] · [Comparação das duas estratégias já exercitadas][serie5]

## Etapa 0 · Saber o que funciona na instalação original

O primeiro resultado é uma descrição reproduzível do que aconteceu **no Mac do piloto**, inclusive se a primeira instalação falhar. A tag distingue o diretório de metadados do Electron em desenvolvimento, mas constrói as pastas de agentes, arquivos compartilhados e downloads sob `~/OpenBot`. Para caracterizar a tag intacta, recomendo usar um usuário de sistema dedicado ao ensaio, com dados sintéticos e autenticação controlada pelo operador. Assim, os dados que a tag cria durante o piloto ficam em diretórios distintos dos usados no trabalho diário. [Inicialização do aplicativo][devprofile] · [Raízes de arquivos][roots] · [B01–B05][b]

O `check` da tag inclui testes, navegador e build. O `codex:doctor` verifica a comunicação com a CLI sem iniciar um turno de modelo. As evidências respondem a perguntas diferentes. Registrar instalação com o lockfile, abertura sem conta, autenticação e resposta literal ao marcador **IPÊ-27** por provedor disponível. Interromper o turno com mensagens na fila mostra ordem e possíveis duplicações. O pedido de A para B, inclusive com dois destinatários na simulação, caracteriza o encaminhamento existente. O anexo, a página local e a troca de provedor permitem comparar o que a interface exibe com o que o próximo turno recupera. Preservar a primeira falha da tag e atribuir eventual correção à sua própria revisão. [Comandos da tag][commands] · [Cenários da instalação][b]

## Etapa 1 · Tornar os dados recuperáveis e localizar a perda de contexto

**Recuperar um perfil significa reabrir o trabalho na versão de origem.** A cópia precisa abranger estado da fila, ordem das mensagens, anexos com seus bytes e vínculos com conversas e sessões. Na revisão `a6fe240`, a importação registra os agentes antes de vincular as sessões antigas de cada provedor. Uma interrupção nesse intervalo pode deixar o agente visível sem o vínculo necessário para retomar a conversa. Recomendo tornar essa operação retomável por identidade e conferir o conteúdo pela origem e pelo destino. O custo de preservar a cópia inicial é justificável porque uma migração aparentemente bem-sucedida pode ocultar uma perda até o próximo uso. [Importação no snapshot][migration] · [D01–D03][d]

Na tag, mudar entre Codex e Claude limpa o identificador da thread do agente. O snapshot posterior mantém uma conversa local em SQLite e recompõe o histórico para o novo provedor. Ao ultrapassar 60 mil tokens **estimados**, destina até 85% desse orçamento às mensagens recentes e encurta cada mensagem antiga para até 600 caracteres. Uma decisão no meio de uma mensagem longa pode, portanto, estar acessível na tela e ausente no pedido. Nas histórias curta e longa, distinguir o **registro persistido**, a **entrada observável no adaptador** e a **resposta obtida**. A expansão interna que uma CLI não expõe deve ficar identificada como desconhecida. [Troca na tag][tagswitch] · [Seleção do histórico][handoff] · [Estimativa e recorte][excerpt]

Para a linha própria, recomendo reaproveitar separadamente os comportamentos de persistência e recibo que servem ao operador individual. Importar os 37 commits em bloco também traria componentes de conta e equipe. Pacote, perfil e origem de atualização precisam ser distinguíveis da instalação original desde D03. Até existir um canal próprio, o plano admite atualização desativada. [Comparação das revisões][snapshot] · [Configuração de publicação da tag][package]

## Etapa 2 · Retomar a tarefa com a decisão correta

### Três estratégias por conversa

A pessoa escolhe uma estratégia para a conversa. A escolha acompanha o mesmo chat ao reabrir o aplicativo ou trocar de provedor. O histórico local, as fontes autorizadas, as pendências, as permissões e os recibos pertencem ao OpenBot em todas as estratégias. O que muda é como o agente recebe e registra memória adicional. A interface identifica a estratégia selecionada e a efetivamente disponível para aquele modelo, destino e janela.

| Estratégia | Experiência no turno | Captura e recuperação |
|---|---|---|
| **Nativo** · padrão de uma conversa nova | O modelo usa a mensagem atual, o histórico ativo e a compactação que o provedor oferece. Uma fonte anexada explicitamente pela pessoa integra o pedido normal. | Zero bytes, instruções, ferramentas ou gravações dos motores de memória, inclusive em segundo plano. O histórico operacional continua visível no desktop. Um provedor sem sessão persistente pode precisar que a pessoa indique uma fonte após a retomada. |
| **OpenBot** · memória seletiva | O seletor da PR #5 acrescenta as declarações autorizadas que ajudam a responder. Uma tradução autossuficiente pode seguir com zero bytes de memória adicional. | Preservar a captura, a relação entre correção e fonte, a busca e a composição de consultas factuais do piloto. Identificar quando o aplicativo completa uma resposta a partir dos registros. |
| **Siesta** · livro de notas | Cada turno inclui uma vez o `wake` autorizado, inclusive uma tradução ou o primeiro turno após compactação. O agente pode abrir detalhes por `recall` ou `zoom`. | O agente escreve notas e sínteses com proveniência no fork de `langwatch/siesta` 0.1.2, revisão `881bc46028bdc095b1451c3a7705e23a7506611e`. A integração conserva a semântica dos comandos, da árvore e da suíte de origem. |

**Disponibilidade do Siesta.** O manifesto da revisão declara `private: true` e `UNLICENSED`, e o README identifica a licença como privada. Incorporar ou distribuir o fork depende de autorização verificável do titular ou de licença publicada que cubra a revisão, as modificações, o uso e a distribuição pretendidos. Registrar escopo, condições e avisos aplicáveis. Até haver essa evidência, o produto pode oferecer Nativo e OpenBot e indicar a situação do Siesta. A revisão do guia e a preparação de casos de caixa-preta com dados sintéticos podem prosseguir. [Manifesto][siesta] · [Declaração dos autores][siesta-licenca]

**Contrato versionado.** Cada estratégia declara identidade e versão, recursos necessários, dados que pode ler ou gravar e operações que suporta. Para cada turno recebe a identidade da conversa, as fontes e destinos autorizados, a revisão da política e o orçamento disponível. Devolve sua contribuição ao contexto com origem e tamanho observáveis e registra o resultado das operações de memória. O host aplica o ciclo de ativação, suspensão e retirada e os mesmos controles de execução. Esse contrato permite acrescentar estratégias futuras preservando o significado das escolhas existentes. Uma conversa usa exatamente uma estratégia por vez. Se a versão, a licença, o provedor ou uma ferramenta necessária estiverem indisponíveis, a interface identifica a dependência e deixa a escolha de outra estratégia com a pessoa. O turno conserva sua estratégia até essa decisão. Uma troca automática de provedor também deve respeitar essa seleção e os destinos autorizados.

### O que guardar e por quanto tempo

A pesquisa de três fornecedores pode permanecer no histórico. A declaração “escolhemos B para o projeto Farol” pode orientar futuras tarefas do Farol, com vínculo à fala do operador. Repetir uma instrução de um cliente ou citá-la em vários resumos conserva sua autoria e seu alcance. Aplicar uma preferência em outra conversa exige escopo pessoal autorizado. A exceção declarada para um projeto vale naquele projeto. Abertura e promoção de um registro respeitam essa distinção inclusive quando dois projetos compartilham palavras no nome. [M01–M03][m]

| Operação do Siesta | Propriedade que a integração preserva |
|---|---|
| `note` | Uma nota por afirmação durável. `said`, `decided`, `verified`, `inferred`, `observed` e `unknown` expressam a proveniência. Preservar autoria, fonte e trechos literais. A adaptação ao português deve dar conta de negação, condição, correção e paráfrase em conversa livre. |
| `wake` e `nap` | O `wake` reúne notas recentes e sínteses anteriores. O agente escreve o `nap` de um intervalo de notas. A compactação nativa resume uma sessão do provedor e tem ciclo próprio. O motor verifica limite, citações, trechos fixados e rótulos de inferência. Uma síntese que passar nesses controles ainda pode inverter uma decisão. A evidência humana vigente prevalece. |
| `recall` e `zoom` | Busca lexical nas entradas visíveis e abertura de uma síntese em suas metades. O host permite seguir a referência até o trecho original enquanto ele estiver retido e autorizado. |
| `correct`, `forget` e `remove` | A correção acrescenta o novo registro e invalida sínteses ancestrais. `forget` descarta sínteses para refazê-las, preservando entradas. `remove` esvazia o texto da entrada, registra sua remoção e invalida ancestrais. A interface identifica a diferença entre refazer um resumo e apagar a afirmação com seus derivados. |

Registrar as adaptações locais de idioma, armazenamento, visibilidade e transporte junto da revisão de origem. Os auxiliares de captura do Siesta contêm regras em inglês. Uma fala pode merecer apenas histórico. Se surgir uma pergunta cujo detalhe ficou fora das notas, permitir ao operador indicar a mensagem autorizada e distinguir uma fonte ausente ou expirada de um fato que ninguém chegou a declarar. Se o operador pedir para lembrar e a escrita falhar, mostrar a pendência e confirmar o salvamento somente depois da persistência. [Captura][siesta-captura] · [Sugestões lexicais][siesta-extracao] · [Validação de sínteses][siesta-nap] · [Operações do livro][siesta-livro] · [Comandos e semântica][siesta-resumos]

**Vigência e guarda.** Uma autorização de uso único “até sexta, após a vistoria” depende da declaração humana, da condição, da ocorrência, do conteúdo e do destino. O executor confere esses vínculos, o prazo, a revogação e o consumo no momento do efeito, em qualquer estratégia. Um recibo retido permite consultar o que aconteceu. Nova compra exige autorização própria. Os sete dias usados pelo Siesta para destacar inferências antigas orientam revisão de hipóteses. Cada prazo de guarda vem da política do OpenBot. [Controles do piloto][legado-controles] · [Inferências antigas no Siesta][siesta-idade]

**Retirada.** O host invalida afirmações superadas, revogadas ou vencidas em todos os motores antes da próxima exposição. Num motor inativo, pode retirar o dado antigo sem capturar a nova declaração. A retirada por afirmação alcança o índice, os ecos, os resumos, os caches e as cópias sob controle do aplicativo. Preservar a outra afirmação autorizada numa mensagem compartilhada. A interface explica o que foi apagado, o que a política permite ao operador reabrir e o alcance sobre conteúdo já enviado. A limpeza física pode continuar após reinício com a fonte indisponível desde o vencimento. [M03][m]

**Escopo durante a manutenção.** Só entram no pedido que solicita um `nap` notas e fontes que o executor desse trabalho pode ver e enviar ao destino escolhido. Uma síntese mista aparece inteira apenas quando todas as origens continuam visíveis. Conferir a revisão e as permissões de novo ao receber o resumo e ao publicá-lo. Aplicar a mesma conferência a um retorno tardio de filho e ao reutilizar um `wake`. Se a escolha, uma fonte ou a permissão mudou durante o trabalho, descartar a versão obsoleta e conservar as partes independentes ainda autorizadas. O filho devolve candidatos com autoria e fonte. A política da conversa controla sua incorporação. [Visibilidade das sínteses][siesta-vista] · [Visibilidade no CLI de origem][siesta-cli] · [Trabalho delegado][siesta-captura]

### A mesma conversa por tempo indeterminado

**Troca de estratégia.** A conversa conserva mensagens, fontes, pendências e recibos. A seleção governa o que acontecerá a partir da troca. Reativar um motor ou escolher outro não importa automaticamente períodos anteriores nem copia o acervo entre motores. O piloto mantém os acervos separados. Se uma versão futura oferecer importação entre motores, a pessoa escolherá o que transferir entre as afirmações ainda visíveis e retidas. A operação deverá preservar a procedência e mostrar os registros importados, ignorados ou classificados como `unknown`. Ao mudar a estratégia ou o destino, inspecionar o primeiro pedido efetivo. Se a sessão nativa carregaria um `wake` antigo ou contexto retirado, substituí-la sob a mesma conversa usando apenas o material permitido. Reutilizar sessões compatíveis. [Protocolo do Siesta][siesta-integracao] · [Retomada entre provedores][p]

**Correção durante uma pausa.** Se o operador corrigir o teto enquanto o livro estiver inativo, o antigo teto pode continuar como registro histórico. Sua reativação não autoriza apresentá-lo como decisão vigente. Aplicar retiradas e mudanças operacionais registradas pelo host antes de expor o livro. Se a correção ficou apenas no chat Nativo e a vigência do valor antigo é incerta, identificar a última informação conhecida e permitir apontar a fonte atual sem varrer retroativamente a conversa. O mesmo princípio vale para o seletor OpenBot. Uma autorização vencida ou consumida permanece encerrada mesmo que uma nota ainda descreva a aprovação original.

**Migração e reversão.** Uma escolha explícita anterior de memória ligada (`true`) migra para **OpenBot**. Uma escolha desligada (`false`) migra para **Nativo**. Perfil novo ou com escolha indeterminada começa em **Nativo**. A simples presença de `enabled: true` pode resultar da importação de um padrão antigo. Usar evidência de escolha quando existir e conservar os dados elegíveis e o histórico nos demais casos. A migração mantém o ID da conversa, as fontes, as relações de substituição e os recibos. A chave estável do dado inclui sua conversa ou livro de origem. A opção Siesta nunca é inferida da presença de notas OpenBot. [Importação do perfil antigo][migracao-opcao] · [Registro da mudança de opção][opcao5]

Registrar a última operação consistente. Uma repetição ou interrupção deve preservar uma única afirmação e uma única entrega por identidade. Verificar aberturas sucessivas e reversão depois de corrigir, revogar ou apagar algo na nova versão. Aplicar essas alterações antes de voltar a expor dados de uma cópia anterior. Se parte das alterações recentes não puder ser representada na versão antiga, explicitar o alcance da restauração antes de usá-la. Se futuramente houver importação autorizada para Siesta, verificar o mapa entre afirmação, fonte e ID de destino, com retenção e permissões atuais. O comando `import-optmem` destina-se ao formato OptMem. [Contrato do armazenamento Siesta][siesta-store] · [Importador de origem][siesta-importacao] · [D01–D03][d]

**Janela e custo.** Reservar espaço para o pedido atual, as instruções, o histórico efetivo do provedor, anexos, ferramentas, seus resultados e a resposta. Conferir cada chamada, inclusive após ferramentas ou imediatamente após compactar. Medir memória em bytes enviados e tokens informados, com a parcela atendida por cache separada. Em OpenBot, medir o trecho selecionado ou zero. Em Siesta, medir o `wake` inteiro, inclusive cabeçalho, novidades e hipóteses. A origem usa notas de até 280 bytes por padrão e referências de 12 mil e 4 mil tokens para pessoa e agente. A estimativa admite margem no bloco histórico. Calibrar o orçamento pela janela real e manter margem identificada como estimativa quando faltar telemetria. Se o mínimo suportado não couber, mostrar a limitação e conservar a tarefa. [Limites de origem][siesta-tipos] · [Renderização completa][siesta-orcamento]

Um relógio de retenção vencido ou uma mudança de visibilidade invalida uma renderização em cache mesmo se o livro conservar a mesma revisão. Declarar antes da medição o orçamento de entrada e de saída em tokens e a latência aceitável para o modelo do piloto. Com a mesma janela, registrar uma alteração, abrir uma fonte e retomar a conversa em perfis crescentes, incluindo os de 0, 10, 100 e 500 registros já usados na PR #5 e cargas maiores. Comparar CPU, pico de RAM, bytes lidos e regravados e latências mediana e p95. Se o acervo multiplicar por dez, informar quanto cresceu o trabalho por turno. Distinguir custo recorrente de reconstrução excepcional e contabilizar o trabalho dos `naps`. Um pedido curto ao provedor ainda pode esconder releituras locais dispendiosas. [Custos por tamanho de perfil na PR #5][escala5] · [Atualização da visão no upstream][siesta-hook] · [Leitura do log local][siesta-disco]

### Como comparar as três estratégias

Cinco pares na revisão `56f1712` compararam **Nativo** e **OpenBot** no Codex. O placar estrito foi 185/190 e 177/190 campos, respectivamente. Na estratégia OpenBot, 0/400 turnos autossuficientes receberam memória adicional e 12 trechos alheios apareceram nas sondas. Esse ensaio precede a integração do Siesta. Os 14% observados em uma sessão de OptMem, antecessor do Siesta, dizem respeito aos fatos usados após compactação naquele estudo. [Série longa da PR #5][serie5] · [Relato do OptMem][optmem]

Em G04, usar a mesma carga e os mesmos critérios em conversas novas e independentes para **Nativo, OpenBot e Siesta**. Comparar cada alternativa com Nativo e comparar OpenBot com Siesta nos mesmos roteiros. Fixar versão do modelo, janela, ferramentas da tarefa, permissões, gabarito e orçamento antes das execuções. Registrar as ferramentas exclusivas de cada estratégia. Identificar compactação nativa e `nap` separadamente. Publicar o alcance observado onde a sessão do provedor é opaca ou sem estado. A paridade do fork, incluindo seus 33 testes de referência, tem evidência própria. [Suíte de origem][siesta-testes] · [G04][g]

Incluir pedidos independentes, seguimento de decisões antigas no trabalho real do roteiro, termos sobrepostos, confirmação e retirada seletiva, mudança de estratégia e uma resposta tardia. Distinguir o que cada motor selecionou ou omitiu, o que o modelo recebeu e respondeu e o que o aplicativo compôs ou exibiu. Conferir a fonte que o operador consegue abrir e o efeito real no destino de teste. Avaliar acerto, retrabalho, tempo e custo total, incluindo seleção, manutenção, principal e filhos. Se uma estratégia acrescentar custo sem benefício demonstrado naquela combinação de tarefa, modelo e janela, dizer isso ao operador. A fidelidade ao fork e o ganho de produto são conclusões independentes. [M01–M03][m] · [P01][p] · [G04][g] · [Dimensões de avaliação de memória][longmem]

## Etapa 3 · Levar a mesma tarefa a outro modelo

A tarefa tem identidade estável no OpenBot e sessões de provedor substituíveis. Ao trocar de modelo, preservar a estratégia selecionada e respeitar seus limites. Em Nativo, o histórico local continua legível e a interface informa a continuidade que o destino oferece. Em OpenBot ou Siesta, levar somente a memória autorizada da estratégia escolhida e preservar fonte e pendência. A tag solicita compactação ao Codex a partir de 80% da janela informada. O adaptador Claude delega a compactação ao Claude Code. O piloto também contempla Ollama e LM Studio com evidência por combinação de origem e destino. [Compactação na tag][compact] · [Adaptador Claude][claudecompact] · [P01–P03][p]

As capacidades anunciadas devem refletir o **modelo, o destino configurado e os controles que o adaptador consegue exercer**. Um modelo só de texto continua útil para conversar. Quando a tarefa permite ler um arquivo, o aplicativo confere a autorização no momento da leitura, inclusive após revogação ou cancelamento. Com o modelo já instalado, o caso local deve funcionar sem internet. Em Ollama e LM Studio, cancelar durante a geração deve encerrar o turno como interrompido e permitir uma nova tentativa identificável. Servidor desligado e modelo ausente pedem diagnósticos diferentes. O operador precisa saber para onde os dados vão, inclusive quando o agente lê ou escreve memória ou delega uma pesquisa. A compatibilidade de protocolo facilita reaproveitar o adaptador, mas as ferramentas e o destino efetivo exigem observação por combinação. [Ollama][ollama] · [LM Studio][lmstudio] · [Casos locais][p]

## Etapa 4 · Delegar sem perder a decisão, a evidência ou o controle

O agente principal pode responder diretamente, abrir **uma sessão filha efêmera** para uma pergunta ou chamar **um perfil salvo**. Recomendo execução direta para uma consulta curta já respondida no histórico. A pesquisa volumosa em páginas de fornecedores justifica uma sessão filha mesmo se o operador só tiver um agente. Um perfil salvo faz sentido quando o operador o indica ou quando suas instruções ou capacidades são relevantes. A indicação identifica o perfil desejado e continua sujeita às permissões da tarefa. O perfil pode atender pessoas, agentes ou ambos. Cada chamada abre uma execução própria. Encerrar o auxiliar libera seus recursos e preserva a evidência autorizada sem criar um perfil permanente. [G01–G07][g]

O modelo propõe a rota e registra um motivo curto. O controle de delegação é independente da estratégia de memória. Com a delegação **desligada**, o principal executa. Em **automático**, as três rotas ficam disponíveis. Em **obrigatório**, só o filho autorizado pode exercer a ferramenta elegível.

A tag reutiliza uma thread persistente por agente, concede poderes amplos aos runtimes e usa uma partição persistente de navegador. Por isso, abrir uma janela ou atribuir um ID ao filho resolve apenas parte do problema. No piloto, a sessão por tarefa precisa limitar também arquivos, abas, dados de navegação, ferramentas e credenciais acessíveis. Se o adaptador não consegue reservar a ação ao filho, o produto informa a limitação e deixa a ação pendente. [Sessões da tag][threads] · [Permissões do Claude][claudeaccess] · [Partição do navegador][browser]

**O que vai e o que volta.** O filho recebe pergunta, critério de conclusão, referências permitidas e orçamento. Devolve estado, achados, trechos ou links, contradições, pendências e eventual recibo. As páginas completas e os registros de ferramentas ficam associados à execução filha. O principal pode abrir um trecho específico conforme a permissão atual. No caso de dois prazos publicados, preserva ambos e as respectivas fontes. Se a segunda fonte não foi aberta, a síntese indica o que falta. A memória pessoal, a de um perfil e a da tarefa têm escopos distintos. O principal pode propor a incorporação de um achado somente na estratégia ativa que aceite gravação, preservando a autoria, a fonte original e as permissões vigentes ao receber o retorno. [Isolamento, pesquisa e retorno parcial][g]

O piloto admite um nível de delegação e limites conjuntos de tempo, tokens e filhos simultâneos. O aplicativo vincula cada retorno à tentativa que o originou, reavalia sua validade na retomada e incorpora uma entrega válida no máximo uma vez. Se houver cancelamento, limite ou revogação, conserva o trabalho parcial ainda autorizado e explicita por que a conclusão ficou aberta. Uma nova tentativa recebe o orçamento restante e as permissões vigentes.

**Como interpretar o ganho.** Comparar trabalho direto e delegado com mesmo modelo, tarefa, ferramentas, estado inicial, orçamento total e gabarito. Usar tanto a consulta curta quanto o site de teste com páginas extensas e prazos divergentes. Só há ganho de contexto no caso G05 quando o **pedido seguinte do principal** utiliza menos tokens e preserva a qualidade e as fontes, inclusive após reabrir a conversa.

Em G04, comparar cada estratégia de memória com trabalho direto e delegado em histórias curtas e longas. Registrar decisão, fonte, abstenção, retrabalho, latência e consumo do principal, dos filhos e da estratégia ativa. Indicar medidas indisponíveis e identificar estimativas. O estudo Context-Folding investigou ramificação de contexto com treinamento específico e observou mais chamadas de ferramenta na configuração de maior acerto. O piloto tem seu próprio gabarito e orçamento. [G04–G06][g] · [Context-Folding, tabela 1][fold]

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
- **Cabe a Desenvolvimento** manter o contrato versionado, integrar o seletor existente e o fork autorizado, escolher a persistência, implementar o isolamento e os adaptadores e documentar suas capacidades. A evidência por estratégia mostra o que o operador pode recuperar, a fonte disponível e a diferença entre ação pendente e confirmada.
- **Ao registrar resultados**, usar ID do cenário e variação, revisão, ambiente, provedor/modelo, conexão real ou simulada e evidência sintética sanitizada. Nos casos A+M, manter o resultado automatizado separado da experiência manual. Um ensaio real impedido por falta de conta ou ambiente fica bloqueado mesmo quando a simulação passa. Os estados planejado, aprovado, falhou e bloqueado pertencem à execução do catálogo. [Convenções de evidência][catalogo]

[escala5]: https://github.com/luizbmendonca/openbot/blob/56f17120c1ba893531f28ccb362f52f66d86efe5/docs/evolucoes/operador-individual/EXECUCAO.md
[opcao5]: https://github.com/luizbmendonca/openbot/blob/56f17120c1ba893531f28ccb362f52f66d86efe5/src/backend/task-memory.ts#L1664-L1672
[migracao-opcao]: https://github.com/luizbmendonca/openbot/blob/56f17120c1ba893531f28ccb362f52f66d86efe5/src/backend/task-memory.ts#L1018-L1030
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
