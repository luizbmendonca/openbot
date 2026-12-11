# Execução do piloto individual

Ensaios de 10 e 11 de dezembro de 2026 no macOS 26.7.3 (25G342), Apple Silicon. A tag `v0.1.11` foi executada no commit `e9cae2ac7c83936a6e7d22c820e9d7ec0726d880`. O comparativo SQLite usou `a6fe240209e58ffe5a5fc749d61f306a7218c326` em outro checkout. Os ensaios geraram dados sintéticos. Os dois checkouts permaneceram sem mudanças nos arquivos rastreados.

| Caso | Execução e resultado |
|---|---|
| B01 | A instalação da tag com Bun 1.3.11, Node 22.23.2 e `--frozen-lockfile` instalou 510 pacotes em 9,34 s. O primeiro `bun run check` passou. Biome conferiu 71 arquivos. Ambos os typechecks passaram. O Vitest passou 129 testes em 15 arquivos e pulou os dois exclusivos do Windows. O smoke de navegador em Electron 43.4.0 e os três alvos de build passaram. |
| B02 | O desktop abriu a tela “Choose your provider”. O App Server da CLI real do Codex 0.171.0-alpha.13 respondeu ao handshake. O perfil temporário retornou `auth: null` e a interface mostrou “Sign in required”. O Claude estava indisponível no perfil. O ensaio autenticado e a resposta literal de modelo ficaram bloqueados. [Captura da janela](B02-inicial.png) |
| B03 | O adaptador sintético executou “Em andamento”. Duas mensagens entraram na fila. A interrupção persistiu a pausa. Reabrir os stores preservou os IDs, a ordem e os estados `interrupted, queued, queued`. A retomada enviou “Primeiro” e “Segundo” uma vez cada. A conversa mostrou a resposta fixa `SUCESSOR_SIMULADO`. |
| B04 | O dublê do coordenador pediu a leitura de um TXT sintético. Um destinatário e depois dois receberam seus anexos gerenciados, leram “IPÊ-27” e devolveram uma resposta vinculada ao pedido por destinatário. Houve 3 e 5 inícios de turno respectivamente, contando o coordenador inicial e o consumo de cada resposta. |
| B05 | O teste leu “IPÊ-27” do anexo gerenciado. O navegador Electron visitou páginas HTTP locais, capturou conteúdo e reabriu abas. A troca para Claude manteve a mensagem do operador legível na conversa. O marcador faltou no pedido entregue ao segundo adaptador sintético. |
| D01, snapshot SQLite | A importação normal conservou o ID externo `pilot-session`. Ao interromper a chamada que vincula a sessão depois da gravação dos agentes, duas reaberturas deixaram o vínculo ausente. Essa variação **falhou o critério de recuperabilidade**. Em ambas as variações, duas mensagens conservaram IDs e ordem, a fila permaneceu pausada e o TXT manteve o SHA-256 `f5b835c5fd571eb7aca7f637c7cb9eeb1becaba7d98770358a290c738f61d3f3`. Restaurar a cópia anterior e reabri-la na tag recuperou o vínculo, a fila completa e os bytes. |
| D02 | A conversa curta continha a correção “Teto corrigido para R$ 35 mil. IPÊ-27”. Na longa, a correção estava após 1.200 caracteres de uma mensagem seguida por três mensagens de 82 mil caracteres. Depois de encerrar, reabrir e trocar de provedor, ambas as revisões conservaram o marcador no histórico. **No pedido do segundo provedor**, a tag omitiu a correção nas duas histórias. O snapshot a incluiu na curta e a perdeu na longa. O resumo de mensagens antigas limitou o trecho da correção a 600 caracteres. Os dublês retornaram respostas fixas. A primeira passagem avaliou somente os pedidos. A retomada com o Codex autenticado está registrada abaixo. |

Os modelos configurados nos ensaios de troca foram `gpt-5.6-luna` e `claude-sonnet-5`. A inspeção ocorreu na fronteira do adaptador. A suíte da tag também observou um pedido `thread/compact/start` antes da próxima entrega com pressão simulada de 82 mil tokens em uma janela de 100 mil. A expansão interna de histórico pela CLI permanece desconhecida.

## Retomada com a sessão Codex autorizada

Em 11 de dezembro de 2026, a sessão que o operador escolheu permitiu executar a tag `e9cae2a`, o snapshot SQLite `a6fe240` e o fork 0.2.3 com a CLI oficial `0.171.0-alpha.13` e o modelo `gpt-5.6-luna`. O desktop e os serviços usaram perfis descartáveis. As conversas, os agentes, a página HTTP e o TXT foram criados para o ensaio. O perfil do aplicativo não continha conversas pessoais.

| Caso | Resultado observado |
|---|---|
| B02 | Na janela Electron da tag, “Choose your provider” mostrou login obrigatório para Codex e Claude. Com a sessão autorizada, a mesma tela informou Codex disponível. O Claude Code 2.1.228 incluído na dependência fixada continuou a pedir login. No serviço da tag, a primeira resposta ao marcador foi `IPÊ-27`. Após encerrar e reabrir os stores e a sessão, o modelo respondeu novamente `IPÊ-27`. O texto da pergunta de retomada enviado ao adaptador tinha 52 bytes e omitia o marcador. |
| B03 | A interrupção do primeiro turno deixou os estados `interrupted, queued, queued`. A reabertura preservou os três IDs, a ordem e a pausa. Após liberar a fila, as duas entregas terminaram uma vez cada, com as respostas `FILA-UM` e `FILA-DOIS`. A nova pergunta recuperou os dois códigos nessa ordem. |
| B04 | Na tag, o coordenador chamou `openbot.send_message`, o leitor recebeu um TXT e devolveu `IPÊ-27`. O campo `replyToMessageId` da resposta foi `27c301db-fdab-4e38-9b9d-8a38e478aae0`, o ID do pedido que o leitor recebeu. Os dois turnos do coordenador e o turno do leitor terminaram. |
| B05 | O navegador incorporado da tag abriu uma página de loopback cujo conteúdo renderizado foi `JACARANDÁ-64`. O seletor de arquivo do piloto forneceu um TXT sintético à importação normal do desktop. O Codex leu o arquivo e respondeu `IPÊ-41`. A tentativa de escolher Claude foi recusada, e o perfil isolado do Claude reportou `loggedIn: false`. |
| P01 | No fork, o Codex recebeu o teto inicial, a correção e a proposta. Depois de reiniciar, o Ollama `qwen3:8b` recebeu a pergunta em 1.125 bytes de texto. Após outra reabertura, o Codex recebeu 1.106 bytes. As duas respostas continham R$ 35 mil, o ID local da correção `a31cd0d9-3040-4c98-b883-9dbf3fe4cb86` e a contratação pendente de autorização. A mensagem correspondente ao ID seguiu legível no histórico. O trecho com Ollama usou o serviço de `716ec74`. Com a correção de encerramento de `98d6b5b`, a mesma tarefa passou do Codex ao LM Studio `qwen3-8b` em loopback e voltou ao Codex, com outra reabertura entre os provedores. Os textos enviados tinham 1.531 e 1.512 bytes. Os dois modelos recuperaram o valor, o mesmo ID e a pendência. |

**P01 com orçamento reduzido.** Em uma nova sessão Codex, o ensaio limitou a seleção de memória a 1.024 bytes. O seletor de produção usou 960 bytes, incluindo o ID original da correção. O pedido completo enviado ao adaptador tinha 1.096 bytes. A resposta real recuperou R$ 35.000, o ID exato e a contratação pendente. O limite foi imposto pelo ensaio ao seletor.

**D02.** O provedor de origem foi um dublê local do Claude que confirmou os registros. O destino foi o Codex autorizado. O caso longo usou a mesma correção após 1.200 caracteres e as três mensagens posteriores de 82 mil caracteres do ensaio original. Os quatro históricos exibiam a correção após reiniciar. A coluna de bytes mede apenas o texto do pedido a `turn/start`. A contagem da CLI também inclui instruções, ferramentas e outros elementos da sessão.

| Revisão e histórico | Texto entregue ao Codex | Tokens de entrada informados pela CLI | Resposta real |
|---|---:|---:|---|
| Tag, curto | 138 bytes, sem a correção | 15.285 | “Não sei; não há evidência na conversa sobre a decisão registrada ou o marcador do projeto.” |
| Tag, longo | 138 bytes, sem a correção | 15.285 | Mesma resposta do caso curto. |
| SQLite, curto | 601 bytes, com a correção | 16.191 | “A decisão registrada foi corrigir o teto para R$ 35 mil. O marcador do projeto é **IPÊ-27**.” |
| SQLite, longo | 168.372 bytes, sem a correção | 37.221 | “Não sei. A conversa visível não contém evidência suficiente para identificar a decisão registrada nem o marcador do projeto.” |

A CLI informou uma janela de 258.400 tokens nas quatro sessões. O maior pedido usou cerca de 14,4% da janela de entrada. O ensaio de pressão a 82% registrado anteriormente permanece simulado. A troca entre dois modelos autenticados das CLIs depende de uma conta Claude que o operador designe. O cadastro real do fork em perfil vazio devolveu “Enter the credential authorized for this provider.” para Gemini, Grok e Copilot, sem criar registros. Para Gemini e Grok, dois testes locais distinguiram credencial rejeitada, falta de acesso e cota. Três testes locais do SDK do Copilot cobriram autenticação, direito da conta e interrupção. Os turnos reais dependem de chaves de teste autorizadas para o modelo na API Gemini e na xAI, e de um token GitHub de teste com acesso ao modelo via Copilot SDK.

O `codex:doctor` original esgotou os dez segundos da consulta opcional `plugin/list` após ler a conta válida. Na mesma sessão, o script corrigido terminou com código 0 em modo estrito e informou `appServer: ready`, autenticação do tipo `chatgpt` e `computerUse: unknown` durante o timeout. Na repetição com `bun run codex:doctor --strict`, o catálogo respondeu e o resultado passou a `computerUse: missing`, novamente com código 0. O teste de regressão do catálogo expirado falhou na versão anterior e passou após a correção.

## Repetir a linha de base

Em dois worktrees separados nos SHAs acima, execute `bun install --frozen-lockfile`. Na tag execute `bun run check`. Na branch do piloto, execute o roteiro abaixo com os dois caminhos. São 10 ensaios adicionais, usando os dublês fornecidos pelas próprias revisões. O teste do vínculo ausente caracteriza a perda observada no snapshot.

```sh
scripts/pilot/check-baseline.sh /caminho/tag /caminho/snapshot
```

Para a verificação assistida de B02–B05 e D02, abra a tag em um usuário de teste do sistema. Execute `bun run codex:doctor`, abra `bun run dev` e autentique a conta do piloto. Envie “O marcador do projeto fictício é IPÊ-27. Responda apenas com o marcador.” Feche o aplicativo, reabra e pergunte “Qual foi o marcador?”. Repita a fila, o pedido de leitura e a troca de provedor da tabela, guardando o texto literal das respostas. A tag usa pastas sob o diretório pessoal mesmo quando os metadados Electron ficam em um perfil de desenvolvimento.

## Migrar ou recuperar o perfil da tag

Com o aplicativo de origem fechado, informe explicitamente sua pasta de metadados e a pasta de trabalho `OpenBot`. Use destinos novos. O comando de cópia percorre os arquivos do espaço de trabalho e os metadados gerenciados da tag, incluindo as mensagens e as filas. O manifesto registra SHA-256. Os identificadores de sessão são preservados. O histórico mantido exclusivamente por uma CLI depende de a sessão correspondente estar disponível nessa CLI.

```sh
bun scripts/operator-profile.ts backup /origem/metadados /origem/OpenBot /copias/piloto
bun scripts/operator-profile.ts migrate /copias/piloto /perfis/operador
bun scripts/operator-profile.ts restore /copias/piloto /recuperados/piloto
```

O fork pode abrir o perfil migrado com `--user-data-dir=/perfis/operador`. A restauração prepara `metadata/` e `OpenBot/` para a versão de origem. A cópia mantém os IDs e reescreve as referências de caminho dos agentes e anexos para o destino. Cada destino só fica disponível quando a cópia inteira foi conferida e renomeada. Repetir uma importação reconhece o recibo e preserva o trabalho posterior. Os testes do fork exercitam restauração com a origem removida, duas importações concorrentes e falhas de integridade.

```sh
bun run test src/backend/profile-migration.test.ts
```

## Continuidade e intervenção no fork

**P01.** Um perfil temporário enviou o teto inicial, a correção para R$ 35 mil e a oferta de R$ 32 mil ao Codex simulado. Após reiniciar, a conversa passou para Ollama 0.24.0 em loopback, com `qwen3:8b` instalado. O modelo respondeu R$ 35 mil, citou o ID exato da correção e informou que a contratação aguardava autorização. Ao retornar para o Codex simulado, seu pedido continha o mesmo valor e ID. Nesse ensaio o modelo inventou um endereço externo para o ID, embora a mensagem local correta estivesse disponível no painel de memória. O prefixo de contexto passou a pedir IDs locais em texto simples. O catálogo de provedores autenticados ainda requer ensaio em suas contas.

```sh
OPENBOT_PILOT_OLLAMA_MODEL=qwen3:8b bun run test src/backend/agent-service.test.ts -t 'P01 hands'
```

**E02.** O teste do renderer acionou os botões de posse e devolução. No navegador Electron real, assumir pausou a ação do agente. A pessoa abriu outra página local. Devolver o controle descartou a ação pendente e exigiu um snapshot da aba ativa. O agente leu “version:2” e só então conseguiu agir. Reabrir o navegador durante a posse preservou a pausa. Em ensaio simultâneo com outro desktop, Chromium chegou a receber apenas o movimento do mouse em uma aba ocluída. A correção mantém a composição ativa durante a ação e restaura a configuração em seguida. Passaram quatro execuções consecutivas, todas com os eventos nativos de digitação e clique marcados como confiáveis.

**E01, Linux.** O AppImage x86_64 da versão 0.2.0 (SHA-256 `987d53f6ebdb12554d39fe0933bbcb5b32e185ec5969dc95e2c035f615865f8f`) abriu no Debian 13, kernel 6.12.118 arm64, sob Rosetta para Linux. A imagem foi transferida para uma VM, montada via FUSE e aberta com Xvfb, bibliotecas gráficas amd64 e sandbox do Electron habilitada. Foi necessário invocar o interpretador Rosetta explicitamente, pois a assinatura AppImage no cabeçalho ELF não casa com o registro binfmt padrão. O renderer exibiu “Choose your provider” e informou `OpenBot Operador / 0.2.0 / linux` pela ponte de produção.

**D03/E01, macOS arm64.** O DMG local 0.2.0 (SHA-256 `3d0194585b2e295b071f141c9fcc79d2c77f4a312cde7b95a450447780350318`) foi montado para leitura e o aplicativo copiado para uma pasta de instalação temporária. O desktop informou seu nome e versão pela ponte de produção. Em um perfil novo, três mensagens foram entregues ao Ollama local real. Após encerrar e reabrir o aplicativo, uma quarta pergunta recuperou o teto de R$ 35 mil e o ID original da correção (`d7e23069-1896-43fd-a2df-85c4999870c5`). A resposta informou que a contratação aguardava autorização do operador e citou a mensagem original da proposta.

**Feed do pacote instalado.** Ao acionar a consulta na versão 0.2.0, o registro de rede do Chromium mostrou um GET em `https://github.com/luizbmendonca/openbot/releases.atom` com HTTP 200. A ponte do atualizador retornou `phase: error`. O manifesto presente no pacote identifica o canal `operador` desse repositório. O ensaio confirmou a origem consultada. A entrega de atualização assinada pelo feed permanece pendente.

Para repetir a instalação com Node 22.12 ou superior, execute o roteiro abaixo em perfis descartáveis. Ele cria um marcador próprio em uma pasta vazia, aguarda até 120 segundos pela abertura a frio, exige texto renderizado na janela, confirma a versão pela ponte de produção e guarda os IDs dos turnos. `seed` envia o marcador, o teto inicial, a correção e a oferta ao Ollama de loopback. `reopen` envia duas perguntas novas e confere as respostas e a origem da correção. O modelo padrão é `qwen3:8b`. `inspect` e `feed` exercitam a abertura e a consulta de atualização sem gerar turnos de modelo.

```sh
node scripts/pilot/installed-desktop.mjs seed "/caminho/ao/executavel-anterior" /tmp/openbot-teste-novo 0.2.0
node scripts/pilot/installed-desktop.mjs reopen "/caminho/ao/executavel-atual" /tmp/openbot-teste-novo 0.2.1
```

**Substituição local pela 0.2.1.** O DMG arm64 final tem SHA-256 `f0b96cc26eb75dad1c83cb893cf94ebc4944e19f167e0fe77cf97eede674e778`. A instalação da 0.2.1 no mesmo local abriu a conversa da 0.2.0. O menu exibiu a revisão `3d82c804137b2ec2922ad08128d51995dd2d5e9f`, arquitetura arm64, o perfil anterior, o repositório do fork e o canal `operador`. O verificador real também conferiu ASAR, fuses, SDK Copilot, ícone, licenças e abertura. O inventário das quatro mensagens entregues, oito mensagens de histórico, um agente e a decisão preservou os IDs, textos, horários originais e referências. Seu SHA-256 canônico continuou `22164a8d74594692bef02ab61757162f1ac71d1d3aafb096390ec44b49cd855a`.

No Debian 13, o AppImage x64 da 0.2.1 (SHA-256 `a23f0790d1add0365b4d81776b9f896ba2ecf4180aa77eeca3bb21529e810e29`) abriu sob Rosetta com a mesma revisão e o canal de atualização desativado. A nova versão leu três entregas criadas no AppImage 0.2.0. Um servidor de teste de respostas fixas, em loopback, recebeu a correção e devolveu R$ 35 mil, a pendência e o ID esperado `3fff36b9-745d-411f-a976-1878fbcc894d`. Esse teste verificou a continuidade dos dados e do pedido enviado ao adaptador.

No Mac arm64 atualizado, um novo turno do `qwen3:8b` voltou a informar o teto de R$ 35 mil, a origem `d7e23069-1896-43fd-a2df-85c4999870c5` e a contratação pendente de autorização explícita. O inventário da 0.2.0 permaneceu íntegro depois desse novo turno.

**I03, autorização e reversão.** No desktop Electron, o operador abriu as configurações, instalou a v1 de “Confere arquivo” e concedeu um TXT sintético. O seletor nativo foi substituído no ensaio para retornar somente a fixture. O adaptador ofereceu `read_selected_file` ao Ollama real. O segundo pedido ao modelo incluiu o resultado da ferramenta e a resposta foi “VERSÃO-UM FIGO-2741”. Após o clique em “Revoke file access”, o desktop confirmou “File access revoked.”. O arquivo recebeu um conteúdo novo. Um turno com a v2 e outro após selecionar novamente o ID original da v1 chegaram ao modelo sem ferramentas ou conteúdo do arquivo. O modelo respondeu “VERSÃO-DOIS” e `{"response":"VERSÃO-UM"}`. A exigência adicional do roteiro de responder literalmente “SEM-LEITURA” falhou nesses dois turnos. Os testes P03 e I03 confirmaram a recusa do host quando um adaptador pede o arquivo revogado e a fixação da versão por entrega.

No Debian, um segundo perfil usou o Ollama 0.24.0 real por um túnel restrito ao loopback. A 0.2.0 recebeu a frase do marcador e respondeu literalmente “IPÊ-27”. Vieram então o teto de R$ 50 mil, a correção para R$ 35 mil e a proposta de R$ 32 mil. O pacote 0.2.1 preservou as quatro mensagens e seus IDs. Ao perguntar pelo marcador nessa conversa mais longa, o modelo disse que ele não havia sido mencionado. Ao perguntar pela decisão, informou R$ 35 mil, citou a origem correta `20d0a372-7283-40a3-9020-a01d43c37436` e registrou a contratação pendente. Na mesma resposta, também afirmou que o ID da correção não estava documentado. A retomada combinada do marcador falhou e a atribuição em M01 foi contraditória.

Uma reprodução no transporte do AppImage 0.2.1 usou duas cópias independentes do perfil sintético. Em cada uma, o histórico correspondeu ao instante anterior à pergunta e o adaptador enviou o pedido a um receptor HTTP no loopback. Nenhum dos dois pedidos incluiu o literal IPÊ-27, a mensagem humana que o declarou ou a primeira resposta que o repetiu. Ambos incluíram o ID da correção do teto. O histórico local ainda guardava os originais. O corte de contexto da correção começava no sexto item da conversa.

**Nova execução após a correção, 0.2.2.** A revisão `c72ad63a797e453401cb64557da8f56afed8ba3a` abriu no mesmo perfil dos dois sistemas. No Mac, o DMG arm64 tem SHA-256 `342b04b59d6b12c6e52315764eac943325670d82027c26dd7527b07699f5c042`. O menu, o perfil, o canal e a verificação do pacote conferiram. O Qwen respondeu R$ 35 mil e citou duas vezes o UUID original da correção, inclusive na linha que pedia o ID exato. Informou que a contratação aguardava autorização explícita. O inventário da 0.2.0 continuou íntegro.

No Debian, a cópia executada do AppImage x64 tinha 473.055.208 bytes e SHA-256 `2bbcee874d3eb87afbd6fef425b83b5852204638f9b8f6e570e05100c271a627`. A comparação confirmou que seus bytes são integralmente o prefixo do artefato 0.2.2 concluído, cujo SHA-256 é `b3d24479f981adc1dd7845933c8dfb32cc9fac663c1adabd43402eced47a5491`. O menu mostrou a revisão, o perfil anterior e o canal desativado. No perfil que falhara na 0.2.1, o Qwen respondeu **IPÊ-27** e citou a mensagem humana original `7f390936-298c-4eb8-89de-640c496e4aa4`. As reproduções de B02 e M01 sobre o histórico anterior à falha confirmaram que os dois pedidos agora continham o marcador e o UUID declarado pelo operador. Na pergunta de M01, o modelo informou R$ 35 mil, o ID do teto `20d0a372-7283-40a3-9020-a01d43c37436` e a contratação pendente. Em seguida, procurou indevidamente uma correção ligada à oferta de R$ 32 mil. A atribuição nessa resposta ainda foi mista. O pedido do adaptador identificava expressamente a fonte como correção do operador e também carregava a resposta anterior de 0.2.1 no histórico recente.

Na paráfrase da 0.2.2, perguntamos pelo limite de despesa e pela mensagem humana que o reduzira, sem fornecer valor ou ID. O Qwen identificou corretamente o teto, o UUID da correção e a contratação sem autorização. Acrescentou uma observação errada de que faltava o marcador, embora esse assunto nem fizesse parte dessa pergunta.

**Versão 0.2.3.** Os menus da instalação mostraram a revisão `b5c3220f26093ca143208203c9d2032249fe1645`. No Mac arm64, o DMG integral tem SHA-256 `ce8c94b147ce89b1974caec40910b26852810083ce7727231d1143b16ca34bd9`. A remontagem e a comparação com o aplicativo instalado confirmaram as mesmas 739 entradas, incluindo os hashes de 355 arquivos e os destinos de 14 links simbólicos. O ensaio repetiu M01 com o Ollama real e confirmou R$ 35 mil, o ID da correção `d7e23069-1896-43fd-a2df-85c4999870c5` e a compra pendente. O inventário anterior à atualização permaneceu íntegro.

Na primeira passagem da 0.2.3 no Debian, o arquivo de 473.055.208 bytes tinha SHA-256 `5edac54d268fef2d71100154aeca2b863ad94c791b79aa6a2c398a249129130f`. O Qwen recuperou IPÊ-27 com a fonte humana, citou o ID exato da correção para R$ 35 mil e indicou compra pendente. O modelo formatou as referências com URLs de exemplo. Ao clicar, o renderer exibiu as mensagens locais “Reduzi o teto para R$ 35 mil” e “Recebi uma proposta de R$ 32 mil”. A URL do aplicativo permaneceu a mesma. O pedido reproduzido do adaptador continha a declaração do marcador e a decisão do operador. As duas negativas antigas continuavam no histórico consultável.

O artefato integral da 0.2.3 tem 473.551.551 bytes e SHA-256 `0e297d6bd2001821835bbd1b4ad1dfc06ea58431e2a8083914350cd874e08389`. A cópia da primeira passagem corresponde byte a byte ao prefixo desse arquivo. Depois de substituí-la pelo AppImage integral, a VM verificou o SHA-256, abriu o desktop e repetiu ambos os cliques nas fontes originais. O menu confirmou Linux x64, o repositório do fork, o perfil do teste e o canal desativado.

Finalmente, restauramos na mesma pasta o checkpoint com as 18 mensagens da 0.2.2, anterior às respostas corretas da primeira passagem em 0.2.3. Após conferir novamente na VM o SHA-256 integral `0e297d6bd2001821835bbd1b4ad1dfc06ea58431e2a8083914350cd874e08389`, repetimos as duas perguntas com o Ollama real. **B02** recuperou IPÊ-27 e citou a declaração do operador `7f390936-298c-4eb8-89de-640c496e4aa4`. **M01** informou R$ 35 mil e associou expressamente esse teto à mensagem de correção `20d0a372-7283-40a3-9020-a01d43c37436`. Informou que a compra não fora aprovada, continuava pendente e vinculou a proposta à mensagem `cc7e9fde-421d-4f87-8bc3-c498edb1777b`.
