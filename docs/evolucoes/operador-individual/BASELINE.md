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
| D02 | A conversa curta continha a correção “Teto corrigido para R$ 35 mil. IPÊ-27”. Na longa, a correção estava após 1.200 caracteres de uma mensagem seguida por três mensagens de 82 mil caracteres. Depois de encerrar, reabrir e trocar de provedor, ambas as revisões conservaram o marcador no histórico. **No pedido do segundo provedor**, a tag omitiu a correção nas duas histórias. O snapshot a incluiu na curta e a perdeu na longa. O resumo de mensagens antigas limitou o trecho da correção a 600 caracteres. Os dublês retornaram respostas fixas. A qualidade de resposta de modelos autenticados continua sem medição. |

Os modelos configurados nos ensaios de troca foram `gpt-5.6-luna` e `claude-sonnet-5`. A inspeção ocorreu na fronteira do adaptador. A suíte da tag também observou um pedido `thread/compact/start` antes da próxima entrega com pressão simulada de 82 mil tokens em uma janela de 100 mil. A expansão interna de histórico pela CLI permanece desconhecida.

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
