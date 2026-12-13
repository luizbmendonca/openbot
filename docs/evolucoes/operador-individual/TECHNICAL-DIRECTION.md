---
schema_version: "technical-direction/1"
product_id: "openbot"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-12T23:07:28-03:00"
---

# Direção técnica do OpenBot · Operador individual

**O operador pode continuar na mesma conversa por tempo indeterminado.** Compactações, reinícios e trocas de modelo fazem parte da vida dessa conversa. O OpenBot conserva sua identidade e recupera o que ainda é válido para o assunto retomado. Uma pergunta sobre o orçamento pode exigir que o aplicativo recupere a correção e sua fonte. Uma pergunta sobre outro assunto pode exigir zero memória adicional. O operador também pode pedir uma sugestão, explorar uma hipótese ou mudar de ideia. Essas mensagens continuam fazendo sentido como conversa, inclusive quando nada justifica promover seu conteúdo a memória durável.

O caso que orienta o desenvolvimento é simples. O operador reduz o teto de R$ 50 mil para R$ 35 mil. Um agente encontra uma oferta de R$ 32 mil. Ao reabrir a conversa, o operador precisa recuperar o novo teto, abrir a mensagem da correção e ver que a contratação continua pendente. A oferta cabe no orçamento. Autorizar a compra é outra decisão. Perder qualquer uma dessas distinções muda a resposta que o produto entrega.

## Escopo e autoridade

O parecer original do Distinguished Product Engineer examinou a **Parte 1** em `a8908aa27`. O plano define a experiência e as oito etapas. O catálogo original definiu 31 cenários. As recomendações orientam Desenvolvimento, que pode substituí-las preservando o comportamento do produto. O catálogo de MCPs e conexões de outros ambientes pertence à Parte 2. Comandos de outras pessoas e compartilhamento de históricos pertencem à Parte 3. [PR #1][pr] · [Plano de evolução][plano] · [Catálogo de cenários][catalogo]

**Histórico da PR #1.** Os primeiros commits documentais partiram da tag Apache `v0.1.11`, em `e9cae2a`, e a PR foi comparada à `main` em `58feb2087`, da linha PolyForm. O plano original propôs desenvolver em `codex/evolucao-apache` e conservou `codex/apache-0.1.11` como referência. O snapshot posterior `a6fe240` ofereceu material para adoção seletiva. Os 31 cenários aguardavam execução quando o parecer foi escrito. [Commits da PR][commits] · [Tag de partida][tag] · [Snapshot Apache][snapshot] · [Licença da base de comparação][polyform]

**Reavaliação de 12 de dezembro de 2026.** A base da implementação da PR #5 é `codex/operador-individual`, no mesmo commit `641d396` do plano da PR #1. A implementação avaliada é `ecf6dcc`. Os resultados por cenário e suas limitações estão no relatório dessa revisão. As mudanças de planejamento se destinam agora à branch do operador individual. O operador pretende integrá-la posteriormente à `main`. Essa integração é uma etapa futura. [PR #5][pr5] · [Resultados do piloto][exec5]

## Etapa 0 · Saber o que funciona na instalação original

O primeiro resultado é uma descrição reproduzível do que aconteceu **no Mac do piloto**, inclusive se a primeira instalação falhar. A tag distingue o diretório de metadados do Electron em desenvolvimento, mas constrói as pastas de agentes, arquivos compartilhados e downloads sob `~/OpenBot`. Para caracterizar a tag intacta, recomendo usar um usuário de sistema dedicado ao ensaio, com dados sintéticos e autenticação controlada pelo operador. Assim, os dados que a tag cria durante o piloto ficam em diretórios distintos dos usados no trabalho diário. [Inicialização do aplicativo][devprofile] · [Raízes de arquivos][roots] · [B01–B05][b]

O `check` da tag inclui testes, navegador e build. O `codex:doctor` verifica a comunicação com a CLI sem iniciar um turno de modelo. As evidências respondem a perguntas diferentes. Registrar instalação com o lockfile, abertura sem conta, autenticação e resposta literal ao marcador **IPÊ-27** por provedor disponível. Interromper o turno com mensagens na fila mostra ordem e possíveis duplicações. O pedido de A para B, inclusive com dois destinatários na simulação, caracteriza o encaminhamento existente. O anexo, a página local e a troca de provedor permitem comparar o que a interface exibe com o que o próximo turno recupera. Preservar a primeira falha da tag e atribuir eventual correção à sua própria revisão. [Comandos da tag][commands] · [Cenários da instalação][b]

## Etapa 1 · Tornar os dados recuperáveis e localizar a perda de contexto

**Recuperar um perfil significa reabrir o trabalho na versão de origem.** A cópia precisa abranger estado da fila, ordem das mensagens, anexos com seus bytes e vínculos com conversas e sessões. Na revisão `a6fe240`, a importação registra os agentes antes de vincular as sessões antigas de cada provedor. Uma interrupção nesse intervalo pode deixar o agente visível sem o vínculo necessário para retomar a conversa. Recomendo tornar essa operação retomável por identidade e conferir o conteúdo pela origem e pelo destino. O custo de preservar a cópia inicial é justificável porque uma migração aparentemente bem-sucedida pode ocultar uma perda até o próximo uso. [Importação no snapshot][migration] · [D01–D03][d]

Na tag, mudar entre Codex e Claude limpa o identificador da thread do agente. O snapshot posterior mantém uma conversa local em SQLite e recompõe o histórico para o novo provedor. Ao ultrapassar 60 mil tokens **estimados**, destina até 85% desse orçamento às mensagens recentes e encurta cada mensagem antiga para até 600 caracteres. Uma decisão no meio de uma mensagem longa pode, portanto, estar acessível na tela e ausente no pedido. Nas histórias curta e longa, distinguir o **registro persistido**, a **entrada observável no adaptador** e a **resposta obtida**. A expansão interna que uma CLI não expõe deve ficar identificada como desconhecida. [Troca na tag][tagswitch] · [Seleção do histórico][handoff] · [Estimativa e recorte][excerpt]

Para a linha própria, recomendo reaproveitar separadamente os comportamentos de persistência e recibo que servem ao operador individual. Importar os 37 commits em bloco também traria componentes de conta e equipe. Pacote, perfil e origem de atualização precisam ser distinguíveis da instalação original desde D03. Até existir um canal próprio, o plano admite atualização desativada. [Comparação das revisões][snapshot] · [Configuração de publicação da tag][package]

## Etapa 2 · Retomar a tarefa com a decisão correta

Quatro tipos de informação têm utilidades diferentes na conversa. Recomendo que a implementação consiga reconstruir suas relações, qualquer que seja a forma de armazenamento escolhida. [Plano de continuidade][plano] · [M01–M03][m]

| Informação | O que precisa estar disponível na retomada |
|---|---|
| Histórico e evidência | Mensagem ou trecho identificável, autor, conversa e artefato de origem. O operador deve poder abrir a correção enquanto a política de retenção permitir. |
| Estado da tarefa | Objetivo, responsável, pendências e ações com resultado conhecido. No exemplo, a oferta foi encontrada e a contratação aguarda decisão. |
| Memória durável | O fato ou a decisão, seu escopo, quem a sustenta e qual registro ela substitui. O teto anterior permanece reconhecível como superado enquanto sua origem for retida. |
| Contexto do turno | Decisão vigente e sua fonte, pendências e mensagens relevantes que cabem na janela disponível, com espaço para resposta e ferramentas. O restante pode ser consultado por referência. |

O modelo pode sugerir um fato em português. O aplicativo conserva a diferença entre relato de fornecedor, hipótese do agente, preferência e decisão do operador. O operador pode dizer “baixei o teto para R$ 35 mil” e, muitos turnos depois, perguntar “até quanto podemos gastar?”. A resposta precisa reconhecer a revisão mesmo quando ela apareceu no meio de um texto longo. Recomendo começar pela referência exata e pela busca textual. Uma busca por significado só justifica a complexidade adicional se as paráfrases revelarem perdas relevantes. Se falta a decisão ou se as fontes divergem, a resposta identifica a lacuna e mantém a ação pendente.

**Corrigir e esquecer precisam produzir efeito no próximo pedido ao modelo.** O operador deve conseguir inspecionar o que foi guardado e corrigir ou esquecer um item. Recomendo invalidar buscas, resumos e trechos derivados e rever o que pode voltar pelo histórico, por uma sessão nativa retomada ou por um filho que responda tarde. Se o provedor conserva uma sessão que ainda pode reintroduzir o fato, o aplicativo pode abrir outra com o contexto autorizado. A interface precisa explicar separadamente o alcance do esquecimento e a retenção de originais, evidências e cópias. Quando a fonte tiver expirado, o operador deve enxergar essa condição. [M02 e M03][m]

O Siesta oferece uma referência de comportamento para correções e proveniência. O manifesto da revisão citada declara `UNLICENSED`. A direção da PR é uma implementação própria na linha Apache. Os 33 testes registrados no plano pertencem ao Siesta. Os 14% relatados pelos autores dizem respeito a fatos utilizados após compactação em **uma sessão do antecessor OptMem**. Essa observação motiva o caso de retomada do piloto e deixa em aberto seu resultado no OpenBot. [Manifesto do Siesta][siesta] · [Relato do OptMem][optmem]

### A mesma conversa por tempo indeterminado

Imagine que o operador discutiu software, passou meses cuidando de hardware e voltou com a pergunta “quem reduziu o teto do software e por quê?”. Ele continua na mesma conversa, mesmo que o provedor já tenha compactado o histórico várias vezes ou encerrado a sessão original. O OpenBot recupera a correção de software, quem a fez e o trecho que a sustenta. Se a pessoa registrou o novo valor e nunca explicou o motivo, o valor tem fonte e o motivo continua desconhecido.

**Identidade e recuperação.** Recomendo que a conversa tenha identidade estável no OpenBot e possa atravessar várias sessões de provedor. Dentro dela, cada assunto ou tarefa conserva suas decisões vigentes, pendências, fontes autorizadas e recibos de ações. Se a sessão nativa expirar, o OpenBot pode abrir outra sem obrigar o operador a criar um chat e recontar o trabalho. A cada retomada, o aplicativo pode reconstruir uma entrada útil a partir desses registros e das mensagens recentes permitidas. O primeiro turno depois de uma compactação merece esse mesmo cuidado, inclusive quando o provedor demora a informar a nova ocupação da janela. Retomar uma pendência com resultado incerto leva à reconciliação pelo recibo antes de repetir a ação.

**O que sobrevive à compactação.** Um resumo ajuda a localizar o assunto. Uma afirmação material continua ligada à mensagem ou ao artefato que a sustenta, inclusive se o resumo também tiver sido compactado. No Siesta, o operador pode partir da síntese e abrir seus detalhes, e uma correção invalida sínteses afetadas. Para o OpenBot, a propriedade a preservar é conseguir voltar à evidência retida e autorizada, mesmo quando o último resumo omitiu a decisão. Uma correção ou retirada precisa alcançar os derivados daquele fato, preservando fatos independentes e suas fontes. Se a retenção, o esquecimento ou a revogação de acesso impedir a consulta, o aplicativo identifica a lacuna. [Sínteses, correções e acesso às fontes no Siesta][siesta-resumos]

**Recuperação após uma interrupção.** Recomendo que o aplicativo saiba até qual mensagem uma síntese ou um índice foi atualizado. Se o processo parar depois de gravar a correção e antes de atualizar o resumo, a reabertura retoma do último ponto consistente. Enquanto houver trabalho pendente, uma leitura pode recorrer às mensagens autorizadas posteriores àquele ponto. Para responder qual valor vale hoje, a correção mais recente do operador prevalece sobre o resumo anterior. Um índice pode ser reconstruído a partir das fontes que a política ainda conserva. A retomada respeita as exclusões e as permissões atuais também durante essa reconstrução.

**Crescimento do acervo e custo do turno.** O histórico em disco pode crescer com o uso e com a retenção escolhida. Para registrar mais uma mensagem, recomendo processar a alteração e os derivados que ela afeta. Para responder, recuperar somente os trechos necessários à pergunta. Reler ou regravar o acervo inteiro e mantê-lo todo em RAM a cada turno tornaria o tempo de conversa um limite prático do produto. Na implementação de referência, a captura clona o registro da tarefa e a persistência o serializa por inteiro. O custo de reconstruir um índice excepcionalmente merece medição separada do custo cotidiano. Se faltar espaço para gravar uma decisão, o operador precisa saber que a gravação ficou pendente. [Captura na PR #5][captura5] · [Persistência na PR #5][persistencia5]

**Limite de cada chamada.** A janela é finita em todas as idades da conversa. Ao montar cada pedido, inclusive a continuação depois de uma ferramenta, considerar instruções, histórico efetivamente presente, mensagem atual, memória, esquemas e resultados de ferramenta, além da reserva de saída. Se o material exceder o espaço disponível, uma opção é abrir o trecho relevante por referência. Quando o pedido exigir o conteúdo integral e ele não couber, explicar o limite ao operador e preservar a tarefa para retomada. Com telemetria ausente ou atrasada, usar uma margem conservadora identificada como estimativa. Uma segunda chamada pode exceder a janela mesmo quando a primeira coube. [Montagem do turno na PR #5][turno5] · [Continuação após leitura de arquivo][ferramenta5]

Depois de cada ciclo, a conversa deve conservar sua identidade, permitir recuperar a decisão vigente sob a política do operador e montar o próximo pedido dentro da janela disponível. Os cenários D02, M03, P01 e G04 observam essas transições em condições controladas. A escolha da estrutura de armazenamento, dos índices e da estratégia de compactação fica com Desenvolvimento. [D02][d] · [M03][m] · [P01][p] · [G04][g]

### Quanto da conversa precisa voltar ao modelo?

**Guardar a fonte e selecionar o contexto são decisões independentes.** No fluxo comum, usar a mensagem atual e o histórico recente que o provedor já conhece. Se o pedido for autossuficiente, como reescrever um parágrafo que o operador acabou de colar, a contribuição esperada da memória durável é zero. Se a pessoa perguntar “até quanto podemos gastar com software?”, procurar a decisão vigente **desse assunto**, acrescentar o trecho necessário e manter o original acessível por referência. Quando o pedido passar a ser “por que mudamos o teto?”, a origem e a conversa em volta podem ser necessárias. Conferir escopo, retenção e permissão a cada abertura. A interface pode mostrar a fonte quando fizer diferença sem exigir que o operador rotule cada mensagem ou preencha campos. Os roteiros de aceite ficam no repositório. O host guarda recibos e relações de origem e expõe ao modelo somente o que ajuda a responder ao pedido. Uma pergunta simples pode terminar em um único turno. Se dois tetos se aplicam e a escolha muda a resposta, a conversa pode exibir ambos ou fazer uma pergunta curta sobre o assunto.

O histórico é a evidência disponível segundo a retenção escolhida. Um índice, uma nota ou um resumo pode ajudar a encontrar o original. Se houver extração, comparar o processamento incremental de mensagens novas, correções e retiradas com a leitura direta das fontes existentes. Na retomada, reutilizar o que continua válido. Repetir a extração de um histórico inteiro só faz sentido diante de uma necessidade identificada, como reconstruir um índice incompatível. Um contrato estruturado pode verificar os argumentos de uma ferramenta ou vincular uma citação à fonte. Impor essa estrutura à resposta a “o que você acha?” pode impedir justamente a exploração que a pessoa pediu. A qualidade da conversa também inclui quantas vezes a pessoa precisa repetir algo, desmentir uma afirmação ou dispensar uma confirmação desnecessária.

| Evidência externa | Consequência para o ensaio no OpenBot |
|---|---|
| LongMemEval avalia atualização, abstenção e raciocínio entre sessões. No LongMemEval-M, usar apenas resumos ou fatos extraídos reduziu o acerto em vários tipos de pergunta. Os fatos ajudaram a combinar informações de várias sessões. No experimento da seção 5.2, o Llama 3.1 8B piorou acima de 3 mil tokens recuperados e o GPT-4o ainda melhorava com mais de 20 mil. Esses valores descrevem os modelos e as perguntas daquele estudo. [LongMemEval, seções 5.2 e 5.3][longmem] | Comparar trechos originais, seleção por índice e resumo com acesso à fonte. Medir tanto se a recuperação encontrou a declaração quanto se a resposta a usou corretamente. Calibrar por modelo do piloto. |
| Em perguntas sobre vários documentos e em busca chave–valor, os modelos de *Lost in the Middle* frequentemente pioraram quando a informação relevante ficou no meio da entrada longa. [Liu et al., TACL][middle] | Mover a mesma correção entre início, meio e fim, variando os dados irrelevantes e preservando o gabarito. Esse achado sobre posição requer confirmação em decisões conversacionais e nos modelos atuais do fork. |
| A equipe de engenharia da Anthropic descreve a recuperação progressiva por referência e observa que novas consultas podem aumentar a latência. O artigo relata experiência de engenharia com agentes. [Anthropic, recuperação de contexto][context-eng] | Comparar fornecer de saída uma evidência curta e abrir fontes sob demanda. Contar consultas, latência e consumo do percurso completo, inclusive quando uma referência adicional traz o dado que faltava. |

#### Medição do seletor atual em um pedido independente

Em 12 de dezembro rodamos o seletor de produção do PR #5 (`ecf6dcc`) em perfis temporários reabertos. A pergunta era sempre **“Traduza ‘bom dia’ para inglês.”** O único dado variável era a quantidade de observações sobre caixas de arquivo. Com 100 observações o seletor ocupou 8.150 dos 8.192 bytes disponíveis para a memória com cabeçalho e 56 registros irrelevantes. A margem restante era insuficiente para outro registro. Com 500 observações, o volume selecionado foi o mesmo. No controle, uma pergunta que dependia de um marcador recuperou o marcador e deixou de fora todas as caixas nos quatro perfis. [Seletor avaliado](https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/task-memory.ts#L650-L671) · [Montagem da entrada do turno](https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/agent-service.ts#L1405-L1427)

| Observações persistidas | Bytes de memória para traduzir | Observações incluídas | Bytes de memória para consultar o marcador |
|---:|---:|---:|---:|
| 0 | 0 | 0 | 387 |
| 10 | 1.710 | 10 | 387 |
| 100 | 8.150 | 56 | 387 |
| 500 | 8.150 | 56 | 387 |

Para reproduzir, usar `TaskMemory.capture` com uma mensagem concluída do operador por caixa, pela ordem, com ID `m-001`, `m-002` e assim por diante, e texto `Observação: a caixa de arquivo 001 está na estante norte.`, substituindo o número. Reabrir `TaskMemory`, conferir a contagem em `inspect` e executar `turnContext("piloto", "pedido", 8192, "Traduza “bom dia” para inglês.", false, true)`. Medir o comprimento de `text` em bytes UTF-8 e contar as ocorrências de `caixa de arquivo`. Para o controle, registrar `O marcador do projeto é IPÊ-27.` com ID `ref` e repetir a seleção com `Qual foi o marcador do projeto?`. Duas execuções independentes em Node 22.23.2 deram os mesmos valores. A medida cobre a parcela de texto preparada pelo seletor. Frequência de compactação, tokens faturados, latência do modelo e qualidade da resposta dependem de executar a sessão completa em G04.

**Casos que mudam a decisão de produto.** Na revisão da PR #5, dois tetos na mesma conversa, um para software e outro para hardware, se substituíram porque o assunto gravado era simplesmente `teto`. Uma oferta repetida pelo assistente voltou ao contexto depois de o operador esquecer a fonte. Após “Autorizei a compra” e outras 12 mensagens sintéticas, o contexto preparado para um pedido de resumo voltou a apresentar a proposta como pendente. As observações vieram de perfis temporários reabertos. Nos novos ensaios, variar a linguagem, o assunto e a natureza da mudança, incluindo retirada explícita e eco em resposta, resumo ou pesquisa. Conferir a fonte aberta, o pedido ao modelo e a resposta final. [Chave do teto e captura de oferta][subject5] · [Dependências registradas][derived5] · [Seleção do estado][state5]

Uma aprovação narrada é informação sobre a tarefa. Uma publicação precisa da autorização vigente daquela operação, com versão, conteúdo e destino conferidos no executor. Permissões e recibos ficam sob controle do aplicativo. Instruções para o modelo podem orientar a explicação de uma lacuna ou o uso de uma fonte, sem carregar a responsabilidade pela autorização. Se houver duas ofertas, a pergunta “pode fechar?” pode exigir uma única clarificação sobre a oferta pretendida. Uma pergunta de leitura como “qual é o teto?” deve poder receber resposta imediata. [Memória individual][m] · [Aprovação da versão e reconciliação][r]

### Como decidir se vale acrescentar recuperação ou extração

Comparar em cópias da mesma conversa a sessão nativa com o histórico que o provedor de fato conserva, o comportamento do OpenBot em `ecf6dcc` e o candidato. Quando o adaptador só oferece chamadas sem estado, registrar essa limitação no controle nativo. O ensaio histórico de G04 montou o contexto no OpenBot e usou inferência sem estado. [Condições do G04 anterior][controle5]

Manter modelo e versão, janela disponível, ferramentas, pergunta e gabarito comparáveis. Repetir no turno normal, depois de reabrir, depois de uma compactação observada e após trocar de modelo. Registrar pressão simulada quando ela for a única variação disponível. No piloto da PR #5, D02 observou no máximo 14,4% da janela real da CLI, enquanto a pressão de 82% foi simulada. [Evidência de D02][d02-5]

Incluir conversas curtas sem dependência anterior, perguntas com e sem fonte, paráfrases inéditas, decisões independentes e tarefas longas que retomam uma correção. Identificar a origem da resposta exibida. Para certas perguntas exatas do instalador, a PR #5 chama o modelo e monta a resposta com os registros selecionados pelo próprio aplicativo. Isso comprova a recuperação e a atribuição exibidas ao operador. Para avaliar se o modelo consegue aplicar a decisão, usar também uma pergunta fora desse caminho, como comparar duas propostas contra seus respectivos tetos e explicar qual evidência ainda falta. [Perguntas do instalador][install5] · [Resposta por consulta exata][canonical5]

Registrar acerto da decisão e do assunto, validade da fonte, abstenção correta, fato esquecido que reapareceu e intervenções do operador. Medir o tamanho da memória acrescentada em cada entrada, as repetições do mesmo trecho e o total de entradas e saídas do principal, filhos e extrator. Separar dados medidos de estimativas, latência de custo, e custo inicial de indexação do custo por retomada. A janela do modelo, o espaço de resposta e a autorização da tarefa definem limites do ensaio. Um número fixo de lembranças, tokens ou segundos para todos os modelos precisaria de justificativa própria. Adotar a alternativa mais complexa quando, em repetições comparáveis, ela corrigir uma perda relevante de qualidade ou reduzir custo ou retrabalho preservando as fontes e a qualidade. Uma melhora exclusiva no caso conhecido do teto, acompanhada de contexto extra nos pedidos independentes, deixa a decisão em aberto.

## Etapa 3 · Levar a mesma tarefa a outro modelo

Recomendo dar à tarefa uma identidade estável no OpenBot e tratar sessões de provedor como substituíveis. A transferência leva decisão, fonte e pendência em ambas as direções, mesmo sob janela curta. O plano preserva Codex e Claude e introduz Ollama e depois LM Studio, cada qual com evidência própria. Na tag, o host solicita compactação ao Codex a partir de 80% da janela informada, e o adaptador Claude delega a compactação ao Claude Code. Um provedor que não informa pressão de contexto pode usar uma política explícita de janela. A comparação precisa identificar a política utilizada. [Compactação na tag][compact] · [Adaptador Claude][claudecompact] · [P01–P03][p]

As capacidades anunciadas devem refletir o **modelo, o destino configurado e os controles que o adaptador consegue exercer**. Um modelo só de texto continua útil para conversar. Quando a tarefa permite ler um arquivo, o aplicativo confere a autorização no momento da leitura, inclusive após revogação ou cancelamento. Com o modelo já instalado, o caso local deve funcionar sem internet. Em Ollama e LM Studio, cancelar durante a geração deve encerrar o turno como interrompido e permitir uma nova tentativa identificável. Servidor desligado e modelo ausente pedem diagnósticos diferentes. O operador precisa saber para onde os dados vão, inclusive quando há extração de memória ou delegação. A compatibilidade de protocolo facilita reaproveitar o adaptador, mas as ferramentas e o destino efetivo exigem observação por combinação. [Ollama][ollama] · [LM Studio][lmstudio] · [Casos locais][p]

## Etapa 4 · Delegar sem perder a decisão, a evidência ou o controle

O agente principal pode responder diretamente, abrir **uma sessão filha efêmera** para uma pergunta ou chamar **um perfil salvo**. Recomendo execução direta para uma consulta curta já respondida no histórico. A pesquisa volumosa em páginas de fornecedores justifica uma sessão filha mesmo se o operador só tiver um agente. Um perfil salvo faz sentido quando o operador o indica ou quando suas instruções ou capacidades são relevantes. A indicação identifica o perfil desejado e continua sujeita às permissões da tarefa. O perfil pode atender pessoas, agentes ou ambos. Cada chamada abre uma execução própria. Encerrar o auxiliar libera seus recursos e preserva a evidência autorizada sem criar um perfil permanente. [G01–G07][g]

O modelo propõe a rota e registra um motivo curto. O aplicativo aplica o modo escolhido. Em **desligado**, o principal executa. Em **automático**, as três rotas ficam disponíveis. Em **obrigatório**, só o filho autorizado pode exercer a ferramenta elegível.

A tag reutiliza uma thread persistente por agente, concede poderes amplos aos runtimes e usa uma partição persistente de navegador. Por isso, abrir uma janela ou atribuir um ID ao filho resolve apenas parte do problema. No piloto, a sessão por tarefa precisa limitar também arquivos, abas, dados de navegação, ferramentas e credenciais acessíveis. Se o adaptador não consegue reservar a ação ao filho, o produto informa a limitação e deixa a ação pendente. [Sessões da tag][threads] · [Permissões do Claude][claudeaccess] · [Partição do navegador][browser]

**O que vai e o que volta.** O filho recebe pergunta, critério de conclusão, referências permitidas e orçamento. Devolve estado, achados, trechos ou links, contradições, pendências e eventual recibo. As páginas completas e os registros de ferramentas ficam associados à execução filha. O principal pode abrir um trecho específico conforme a permissão atual. No caso de dois prazos publicados, preserva ambos e as respectivas fontes. Se a segunda fonte não foi aberta, a síntese indica o que falta. A memória pessoal, a de um perfil e a da tarefa têm escopos distintos. Um achado do filho pode ser candidato a memória durável e conserva a autoria original. [Isolamento, pesquisa e retorno parcial][g]

O piloto admite um nível de delegação e limites conjuntos de tempo, tokens e filhos simultâneos. O aplicativo vincula cada retorno à tentativa que o originou, reavalia sua validade na retomada e incorpora uma entrega válida no máximo uma vez. Se houver cancelamento, limite ou revogação, conserva o trabalho parcial ainda autorizado e explicita por que a conclusão ficou aberta. Uma nova tentativa recebe o orçamento restante e as permissões vigentes.

**Como interpretar o ganho.** Comparar trabalho direto e delegado com mesmo modelo, tarefa, ferramentas, estado inicial, orçamento total e gabarito. Usar tanto a consulta curta quanto o site de teste com páginas extensas e prazos divergentes. Só há ganho de contexto no caso G05 quando o **pedido seguinte do principal** utiliza menos tokens e preserva a qualidade e as fontes, inclusive após reabrir a conversa.

Em G04, cruzar memória ligada/desligada com delegação ligada/desligada em histórias curtas e longas. Em cada combinação, registrar a decisão recuperada, a fonte, a abstenção quando a resposta é desconhecida e o retrabalho do operador. Contabilizar também o consumo total de principal, filhos e extrator, a latência e o custo quando informado. Identificar estimativas e marcar como indisponível o consumo que o provedor não expõe. O estudo Context-Folding citado na PR investigou ramificação de contexto com treinamento específico e observou mais chamadas de ferramenta em sua configuração de maior acerto. A comparação local continua necessária para saber se a rota compensa neste produto. [G04–G06][g] · [Context-Folding, tabela 1][fold]

No G05 final da versão 0.2.3, com duas páginas locais e Ollama, o turno seguinte do principal após reabertura recebeu **1.867 tokens** na rota direta e **339** com o auxiliar efêmero. Os totais informados de pesquisa e retomada foram **4.337** e **2.780** tokens. Ambas as rotas mantiveram os prazos de 12 e 19 de abril vinculados às páginas corretas. É um resultado dessa pesquisa. Para decidir se vale delegar outra classe de tarefa, incluir uma pergunta curta, uma pesquisa volumosa e uma que precise reabrir o detalhe, verificando fontes, latência e custo total nas três. [Execução de G05][g05-exec] · [Medições e respostas arquivadas][g05-data]

## Etapa 5 · Ampliar provedores, habilidades e conexões individuais

Gemini, Grok e GitHub Copilot entram em incrementos independentes, pelas APIs ou pelo SDK previstos no plano. Para cada combinação, distinguir configuração, autenticação, direito de uso da conta, resposta real, cancelamento e cota. Se a cota terminar, o aplicativo pode oferecer uma alternativa compatível com a tarefa. Transferir uma tarefa local para um destino remoto exige escolha do operador. Havendo ação já enviada, a nova tentativa consulta seu resultado pela mesma identidade antes de considerar outro envio. [I01–I04][i]

Uma habilidade local tem versão identificável e pode ser atualizada ou revertida. Sua versão determina as instruções utilizadas. A autorização vigente determina as ferramentas disponíveis, inclusive depois de reverter a habilidade. Slack, Discord, Telegram, WhatsApp e e-mail associam cada operação à conta do operador e ao destino autorizado, com evidência por serviço. Desconectar impede novas chamadas. Uma mensagem recebida pode trazer dados úteis, mas só o operador pode ampliar a autorização da tarefa. [Habilidades, conectores e limites][i]

## Etapa 6 · Disparar rotinas e reconciliar efeitos

Botão, agenda e webhook devem levar à mesma regra de execução da tarefa. Cada ocorrência conserva identidade, responsável, destino e estado. A agenda preserva o fuso e a política definida para horários perdidos, inclusive em transições de horário e após desligamento. Um webhook só gera trabalho mediante autenticação válida e para o destino vinculado à rotina. O reenvio do mesmo evento recupera o recibo da ocorrência. Segredo revogado ou evento inválido deixa a fila intacta. [R01–R03][r]

**O recibo da fila confirma entrada. A confirmação de publicação vem do destino.** A revisão Apache posterior grava eventos, resultado local e recibo do comando na mesma transação. Esse mecanismo ajuda a evitar duplicação local. Uma publicação em outro sistema tem sua própria fronteira de falha. Recomendo vincular a aprovação do operador à versão exata do conteúdo e ao destino, e manter a credencial de envio fora do alcance direto do agente. Se o arquivo ou o destinatário mudar, a aprovação anterior perde validade. [Recibo local no snapshot][receipt] · [R03][r]

Se o destino aceitar a publicação e a resposta se perder, o aplicativo conserva a identidade da operação e o estado **resultado incerto**. Na retomada, consulta o destino pelo identificador aceito por ele. Uma confirmação encerra a mesma ocorrência. Se o destino não permite verificar o que aconteceu, a interface mostra o que foi tentado e permite reconciliação pelo operador. Essa distinção também vale para a troca de provedor na etapa 5 e para uma reconexão na etapa 7.

## Etapa 7 · Distribuir o fork e retomar uma execução em andamento

A instalação distribuída precisa identificar origem do pacote, versão, arquitetura, perfil e canal de atualização. A tag configura o feed do projeto original, empacota macOS arm64 e Windows x64, e seu fluxo de release verifica ancestralidade em `origin/main`. Um novo commit que exista apenas em `codex/evolucao-apache` fica fora dessa ancestralidade. Recomendo vincular origem de release, pacote e atualização à linha própria, preservando `LICENSE`, `NOTICE` e os avisos dos componentes incorporados. A evidência por plataforma inclui origem e hash do binário, instalação limpa, atualização de um pacote próprio anterior e repetição da conversa e da correção de teto. Desktop Linux e Mac Intel têm demonstrações separadas. [Empacotamento][package] · [Origem exigida pelo fluxo de release][release] · [E01–E03][e]

Editar um fluxo cria uma nova versão para execuções futuras. A que já está em andamento conserva a versão iniciada. Quando o operador assume o navegador, o agente pausa as ações. Ao devolver o controle, a execução relê aba, página e estado atual antes de continuar. A tag já recusa uma ação baseada em uma revisão de página obsoleta. É um mecanismo aproveitável, ao qual a etapa acrescenta a transferência explícita de controle. [Revisão de página no navegador][revision] · [E02][e]

Executar uma rotina **com o notebook desligado** é uma decisão diferente de distribuir o desktop Linux. Recomendo começar com o desktop individual e a política visível de horários perdidos. Se o operador precisar cumprir o horário enquanto o Mac estiver desligado, um executor Linux individual passa a justificar custo contínuo e custódia dos dados e credenciais autorizados. Nesse caso, a fila fica disponível ao executor responsável e o desktop reconectado recupera a mesma ocorrência, entrega e evidência. [Rotinas individuais][r] · [E03][e]

## Decisões e evidência para o desenvolvimento

- **O plano já fixa** o uso individual, a autorização por tarefa, a preservação das fontes e o controle da versão aprovada para uma ação externa. Na tarefa configurada como local, qualquer mudança para um destino remoto depende da pessoa. As etapas 2 e 4 podem entregar valor com um provedor disponível. Depois da retomada com um provedor, a delegação individual pode avançar em paralelo aos adaptadores adicionais. [Ordem e limites da Parte 1][plano]
- **Cabe ao operador** escolher quando dados de uma tarefa podem sair do ambiente local, o que deve continuar acessível como evidência após esquecer um fato e se a execução com o notebook fechado justifica manter outro equipamento. Uma retenção mais longa facilita auditoria e aumenta a exposição de conteúdo. Remover também o original reduz essa exposição e pode tornar impossível reabrir a fonte. A interface precisa tornar essa consequência compreensível no momento da escolha.
- **Cabe a Desenvolvimento** escolher armazenamento, recuperação, estimativa de tokens, mecanismo de isolamento e bibliotecas dos adaptadores. As escolhas continuam revisáveis enquanto o operador puder recuperar a decisão correta, inspecionar a evidência autorizada e distinguir uma ação pendente de uma confirmada.
- **Ao registrar resultados**, usar ID do cenário e variação, revisão, ambiente, provedor/modelo, conexão real ou simulada e evidência sintética sanitizada. Nos casos A+M, manter o resultado automatizado separado da experiência manual. Um ensaio real impedido por falta de conta ou ambiente fica bloqueado mesmo quando a simulação passa. Os estados planejado, aprovado, falhou e bloqueado pertencem à execução do catálogo. [Convenções de evidência][catalogo]

[pr]: https://github.com/luizbmendonca/openbot/pull/1
[siesta-resumos]: https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/README.md#use
[captura5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/task-memory.ts#L548-L581
[persistencia5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/task-memory.ts#L445-L455
[turno5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/agent-service.ts#L1394-L1429
[ferramenta5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/provider-chat.ts#L325-L344
[controle5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/scripts/pilot/continuity-matrix.ts#L62-L70
[pr5]: https://github.com/luizbmendonca/openbot/pull/5
[exec5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/EXECUCAO.md#resultados-por-cen%C3%A1rio
[subject5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/task-memory.ts#L128-L144
[derived5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/task-memory.ts#L548-L571
[state5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/task-memory.ts#L748-L783
[install5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/scripts/pilot/installed-desktop.mjs#L325-L340
[canonical5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/src/backend/memory-answer.ts#L83-L96
[g05-exec]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/EXECUCAO.md#L135-L146
[g05-data]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/G05-PILOTO.json
[d02-5]: https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/BASELINE.md#L29-L40
[longmem]: https://arxiv.org/html/2410.10813v2#S5.SS2
[middle]: https://aclanthology.org/2024.tacl-1.9/
[context-eng]: https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents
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
