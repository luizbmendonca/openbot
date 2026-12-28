---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-19T13:30:00Z"
---

# Technical Direction — Memória infinita

> **Direção em uma linha:** um registro local que guarda tudo e só recebe acréscimos, uma busca que
> o agente aciona por ferramenta, um caderno pequeno nas instruções permanentes e um trabalho de
> manutenção que roda fora do turno. O Bastion não edita a janela do modelo: ele usa as alavancas
> que já tem.

Recomendação, não decisão. O desenvolvimento pode escolher outro caminho se o código mostrar um
melhor, desde que o resultado de produto e as oito regras do
[PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) se mantenham.

## Leitura e autoridade

Vale o [Product Prototype](../../PRODUCT-PROTOTYPE.md), depois o Product Change desta evolução,
depois este documento. Ele não escolhe stack nem cria etapa obrigatória. Nenhum estudo, teste ou
incerteza aqui bloqueia uma fase. Os arquivos citados são pontos de partida na `main` de
19/12/2026, e não um desenho obrigatório.

## O que o Bastion controla

`[EVIDENCED]` O Bastion dirige CLIs e SDKs que guardam e compactam o próprio contexto. Ele tem cinco
alavancas, e todas já existem na `main`:

- **Instruções permanentes do agente.** Vão em toda sessão, e o provedor não as compacta
  (`developerInstructions` em `src/backend/agent-service.ts`; `systemPrompt.append` no Claude,
  `systemMessage` em modo de acréscimo no Copilot, `systemPrompt` no ACP quando o agente aceita).
- **Texto oculto na frente da mensagem da pessoa.** É por aí que a transcrição chega ao novo
  provedor numa troca (`src/backend/conversation-transcript.ts`).
- **Ferramentas próprias nos quatro provedores**, pelo mesmo mecanismo (`dynamicTools`).
- **O ciclo da sessão:** iniciar, retomar e trocar. No Codex, também o momento de compactar.
- **Geração avulsa sem ferramentas** no provedor do agente (`generateOnce` em cada cliente).

Ficam fora do alcance o conteúdo da janela, o que a compactação do provedor decide guardar e o
cache.

`[EVIDENCED]` na fase 01, com os programas do Codex 0.144.1 e 0.180.0, um modelo de mentira e sem
conta: no Codex a lista de ferramentas próprias é fixada no início da sessão, e `dynamicTools` na
retomada é ignorado. Uma sessão que começou antes de uma ferramenta existir só a recebe por um
servidor MCP local informado em `config.mcp_servers` a cada retomada. É assim que a memória chega
às conversas antigas do Codex, sem trocar de sessão, e esse caminho também rodou com o Codex
0.177.4 e conta real no Mac do owner. Instruções permanentes alteradas chegam a uma sessão do
Codex que já existe só depois da próxima compactação dela. Medido de novo em 26/12/2026, com o
Codex 0.177.4, um modelo de mentira e uma execução: chegaram quando a retomada foi feita por um
processo novo do Codex; no mesmo processo, nem depois de compactar. `[EVIDENCED]` no mesmo dia, com
um modelo de mentira e uma execução em cada versão:
no Claude Code 2.1.332, o do Mac do owner, uma sessão retomada também segue com as instruções do
início e só recebe as novas no primeiro turno depois de uma compactação; no 2.1.228, que vem com o
SDK, a retomada já as recebe. `[INFERRED]` O Claude recebe as ferramentas a cada retomada, e
Copilot e ACP recebem ferramentas e instruções (lido no código e conferido com programas de
mentira). A fase 02 conta com instruções permanentes para o caderno e precisa levar isso em conta.

## Direções por capacidade

### Registro

- **Necessidade:** nada se perde. Qualquer mensagem ou resultado de ferramenta volta literal.
- **Invariante do produto:** só recebe acréscimos, é local, e tudo o mais é derivado e pode ser
  refeito a partir dele (regras 1 e 8 do Product Change).
- **Direção recomendada:** um registro de eventos por agente, sem teto, num banco local de arquivo
  único. Cada evento guarda quando aconteceu, quem falou (pessoa, agente, ferramenta, Bastion), o
  tipo (mensagem, resposta, chamada, resultado, compactação, troca de sessão) e o texto inteiro. O
  registro atual da conversa é migrado para ele na primeira abertura, sem perda. Candidato:
  `node:sqlite` com índice de texto FTS5, que dispensa módulo nativo. A busca sem acentos foi
  conferida no Node 22 e no runtime do Electron 43 (Node 24).
- **Por quê:** sem os originais a precisão cai, e um índice mecânico preserva muito mais detalhe
  literal que um resumo. Um banco de arquivo único mantém backup e apagamento simples.
- **Escolha do desenvolvimento:** o banco, o esquema, se a tela passa a ler do registro novo ou se o
  registro atual continua servindo a tela, e o corte de resultados gigantes (guardar inteiro em
  disco e indexar uma parte).
- **Falha e degradação:** se o registro não puder ser gravado, o turno segue como hoje e o Bastion
  avisa. A memória nunca impede uma resposta.
- `[EVIDENCED]` **Construído na fase 01:** `node:sqlite` com FTS5, um arquivo por agente em
  `memory/<agente>/registro.sqlite` no perfil. A tela continua lendo o registro de conversa que já
  existia. Um resultado gigante é guardado inteiro e indexado por palavra até 200 mil caracteres; o
  resto se abre pelo identificador. A conversa antiga é importada na primeira abertura e completada
  com o que a sessão do provedor ainda devolve.
- `[EVIDENCED]` **Construído nos reparos de 25/12/2026** (a decisão segue com o owner, no Product
  Change): as chamadas e os resultados de ferramenta anteriores à atualização são lidos das sessões
  que cada provedor ainda entrega, em segundo plano e uma sessão por vez, e entram no registro com a
  origem `recovered`. São achados e abertos como os outros. O aviso de retomada, o consolidador, os
  rótulos e as lembranças não os usam por conta própria. O que volta muda com o provedor e com a
  versão que escreveu a sessão: no Codex, uma sessão escrita pelo 0.150.0 ou anterior não devolve o
  que os comandos imprimiram. O Codex e o Claude são lidos sem abrir a sessão, também a de um
  provedor anterior. No Copilot, no Gemini e no Grok só é lida a sessão que já foi aberta para um
  turno ou para a tela: abrir uma só para isso podia prender ou estragar um turno da pessoa.

### Busca pelo agente

- **Necessidade:** o agente acha o que a compactação apagou e responde com a fonte.
- **Direção recomendada:** três ferramentas, iguais nos quatro provedores: buscar por texto com
  filtro de período e de tipo, abrir um trecho com os vizinhos, e ver a linha do tempo de um
  período. A busca ignora acentos e maiúsculas. Cada resultado traz um identificador, a data, quem
  falou e um trecho curto; o texto inteiro vem ao abrir. As respostas das ferramentas têm teto de
  tamanho para não encher a janela.
- **Por quê:** quem sabe o que falta é o agente. Ele pode reformular a busca, e a seleção feita
  pelo aplicativo foi o que injetou ruído no piloto.
- **Escolha do desenvolvimento:** nomes, parâmetros, ordenação e tetos.
- **Falha e degradação:** busca sem resultado diz isso com clareza, para o agente admitir que não
  achou em vez de inventar.
- `[EVIDENCED]` **Construído em 26/12/2026**, depois da campanha 1: a resposta da busca diz o passo
  seguinte. Sem resultado sob um filtro, quantas entradas batem sem ele. Sem resultado nenhum, que
  se tente uma outra forma de escrever antes de dizer que não está na memória. Com resultado sob um
  filtro, quantas entradas a mais batem com as mesmas palavras fora dele. Com resultado, quantas
  entradas têm só parte das palavras, para o agente buscar com menos palavras antes de somar ou
  concluir. Quando nem tudo cabe na resposta, a linha que conta o resto diz ao agente que o veja
  antes de somar, contar ou dizer que é tudo. A mensagem que o agente está respondendo e o que ele
  escreveu depois dela no mesmo turno seguem listados, mas não entram na conta do que está fora do
  filtro nem na de parte das palavras. Quando só eles batem, todos estão listados e não há outra
  conta nem trabalho a mostrar, a resposta diz isso, pede que o agente leia primeiro o que ele mesmo
  escreveu, se escreveu, e que tente uma outra forma de escrever. Perguntas e anúncios de turnos
  anteriores contam como qualquer entrada. Se a conta extra falha, a busca responde sem ela.

### Relógio

- **Direção recomendada:** a data e a hora locais, com o fuso, vão junto de cada turno, no texto
  oculto e não nas instruções permanentes. Assim as instruções ficam estáveis e o cache do provedor
  é preservado. A partir da fase 02, o mesmo lugar lista os compromissos anotados que vencem.
- `[EVIDENCED]` **Construído na fase 01:** a linha vai em todo turno, menos em mensagem que começa
  com `/`, para os comandos do provedor continuarem funcionando.

### Aviso de retomada

- **Necessidade:** o trabalho segue depois de uma interrupção, sem repetir ação já feita.
- **Direção recomendada:** o Bastion marca no registro cada interrupção: compactação, reinício com
  sessão nova, perda de sessão e troca de provedor. No turno seguinte ele põe na frente da mensagem
  um aviso curto, montado por programa a partir do registro, sem modelo: o que houve, o último
  pedido da pessoa, as ações já executadas com o resultado de cada uma, o que faltava, o que mudou
  no caderno e a orientação de buscar o resto. Onde o provedor oferece um gancho logo depois da
  compactação, o aviso pode entrar por ele no meio do turno.
- **Por quê:** a falha mais comum depois de uma compactação é perder o estado do trabalho, e a
  lista de ações executadas é o que evita repetir um efeito.
- **Escolha do desenvolvimento:** o que conta como ação executada (toda chamada de ferramenta com
  efeito, com o resultado resumido), o tamanho do aviso e por onde ele entra em cada provedor.
- `[EVIDENCED]` **Construído nos reparos de 25/12/2026** (sob o padrão anunciado ao owner, que os
  manteve em 26/12/2026): um pedido citado no aviso leva uma marca quando uma nota feita daquela
  mensagem foi substituída, retirada ou venceu. A marca vem das notas já lidas para o caderno, sem
  consulta nova e sem modelo. A frase citada não muda.
- `[EVIDENCED]` **Medido na campanha 1**, no Codex: o que o Bastion põe no começo de um turno segue
  no contexto depois das compactações seguintes. Nas conversas da janela curta, com o Luna, o que
  sobrava depois de cada compactação crescia perto de 115 tokens sem memória, e perto de 1.200 com
  um aviso de cerca de 4.300 bytes, que nesses turnos não trazia pendência nenhuma.
- `[EVIDENCED]` **Construído em 26/12/2026**, depois da campanha 1: o aviso tem no máximo 1.600
  caracteres, até 800 deles para as ações; no Codex, no Claude e no Copilot, uma compactação sem
  nada a contar custa menos de 300. Traz o que houve, as pendências e os recibos desde o último
  aviso recebido. Depois de um turno cortado, a pendência é o pedido daquele turno, achado pela
  chave da mensagem que o começou. Uma chamada de resultado desconhecido volta sempre, até o oitavo
  dos últimos pedidos ou até o pedido do turno cortado, se for mais antigo, e entre as ações é a
  última a sair por falta de espaço. Mensagens enviadas e arquivos mudados são recibos certos; os
  comandos de terminal que podem fazer mais que ler ganham uma linha com o começo; as chamadas de
  uma ferramenta desconhecida vão num grupo, cada uma com o número e o começo dos argumentos, e as
  que não cabem são contadas. Um aviso dado no meio do turno conta como recebido quando algo do
  turno vem depois dele. No Codex a conta só começa quando ele mostra o texto como parte da
  conversa, e não quando o aceita. No Claude, se o texto não cabe no gancho depois da compactação,
  os últimos blocos ficam de fora inteiros, o aviso vai sempre, e o turno seguinte recebe tudo de
  novo.

### Caderno

- **Invariantes do produto:** nada entra sem fonte no registro e citação literal conferida; só a
  fala da pessoa cria decisão; o que foi substituído, retirado ou venceu é filtrado antes de chegar
  ao modelo; nenhum campo de domínio; muda pouco (regras 2 a 6).
- **Direção recomendada:** poucas notas de texto livre, cada uma com a fonte, desde quando vale,
  até quando e quando o agente soube. O agente anota por ferramenta, citando a frase; o Bastion
  confere que a citação existe no registro e de quem é. O caderno vigente vai nas instruções
  permanentes, com teto de tamanho. Ele é reescrito no início de sessão e depois de uma compactação;
  no meio, as mudanças chegam como acréscimo curto junto do turno.
- **Por quê:** uma compactação no meio de um turno longo não dá chance de reinjetar nada. Só o que
  está nas instruções sobrevive com certeza.
- **Escolha do desenvolvimento:** os tipos de nota, o teto, a ordem quando o caderno enche e a
  forma do acréscimo no meio da sessão.
- `[EVIDENCED]` **Construído em 26/12/2026:** depois de uma interrupção na mesma sessão, o bloco do
  caderno diz primeiro quais notas acabaram desde a última vez, traz de novo todas as que valem, até
  o teto, e só conta os trabalhos. A orientação de uso não se repete no Codex, no Claude e no
  Copilot, cujas sessões guardam as instruções; no Gemini e no Grok ela vai de novo. Sem nota
  nenhuma, e sem a sessão ter sabido de alguma, não vai bloco de notas nesses três. Uma sessão nova
  recebe o bloco inteiro, com a lista dos trabalhos.

### Consolidador

- **Necessidade:** o caderno fica em dia sem a pessoa pedir cada nota, e os trabalhos concluídos
  ganham rótulo.
- **Direção recomendada:** uma geração avulsa, sem ferramentas, fora do turno e com o agente
  ocioso. Ela lê o trecho novo do registro e devolve operações: incluir, substituir ou retirar
  nota, e rotular um trabalho. O Bastion só aceita operação cuja fonte existe e cuja citação é
  literal; o resto é descartado e contado. Roda em modelo e esforço baratos, com orçamento diário,
  só quando há material novo, e registra o que gastou.
- **Por quê:** manter memória dentro do turno custou nove vezes a entrada no piloto. Como o
  registro guarda tudo, o consolidador nunca corre contra a compactação.
- **Falha e degradação:** sem cota, sem resposta ou com resposta inválida, nada muda no caderno.
  A memória continua funcionando com o registro, a busca e as notas que a pessoa pediu.
- `[EVIDENCED]` **Construído nos reparos de 25/12/2026** (sob o padrão anunciado ao owner, que os
  manteve em 26/12/2026): no Codex, cada pedido é preparado antes de
  reservar tokens: pasta vazia nova, sem sub-agente, servidores MCP desligados e conferidos na mesma
  sessão que será usada. Sem essa certeza o pedido espera, sem contar tentativa. A conferência só é
  possível a partir do Codex 0.150.0, que é a versão mínima do consolidador ali.
- `[EVIDENCED]` **Construído em 26/12/2026**, depois da decisão do owner sobre o padrão: o trabalho
  em segundo plano tem duas configurações. `enabled` liga tudo e, sozinha, só os rótulos dos
  trabalhos; `notes` acrescenta as notas, está desligada quando o arquivo não a traz e só vale com a
  primeira. Cada uma guarda desde quando foi ligada, e o que foi dito antes não é enviado para ela.
  O limite diário é um só, e os rótulos usam no máximo 40 de cada 100 tokens dele, também quando não
  há notas.

### Lembranças de processos

- **Invariante do produto:** o corpo vem do registro, montado por programa. O modelo só rotula
  (regra 7).
- **Direção recomendada:** quando um trabalho de vários passos termina, um programa monta a
  lembrança: o pedido literal, os passos (cada ferramenta chamada, com os argumentos resumidos e se
  deu certo), os sinais (erros, e cada correção da pessoa com a frase literal), o resultado pelo
  começo e pelo fim, e as fontes. O começo, o fim, os erros e as correções ficam sempre; o meio é
  cortado por um teto. O consolidador acrescenta título, família, palavras-chave e veredito
  (aceito, corrigido, recusado ou sem retorno). O agente chega às lembranças pela busca, e o
  caderno leva um índice curto dos processos que se repetem. Voltam no máximo três da mesma
  família, da mais antiga para a mais nova, e a mais nova e as correções da pessoa prevalecem.
  Trabalho que deu errado também vira lembrança, marcada como tal.
- **Por quê:** é a receita da condição que venceu no SkillEvolBench. Sem modelo no corpo, não há
  como distorcer o que aconteceu.
- **Escolha do desenvolvimento:** o que delimita um trabalho, o teto e como a família é comparada.
- `[EVIDENCED]` **Construído em 26/12/2026**, depois da campanha 1: uma lembrança aberta começa com
  a correção e a recusa mais novas do grupo, ditas como rotuladas por um modelo pequeno e citadas
  nas palavras da pessoa, e com até seis falas dela depois do trabalho, da mais nova para a mais
  antiga, lidas do registro. Sem rótulo, vêm só as falas. Depois vem um parágrafo sobre como lê-las
  e a orientação de uso. O corpo guardado da lembrança não muda.

### Ver, corrigir e apagar

- **Invariante do produto:** apagar é um ato da pessoa e remove tudo o que deriva (regra 1).
- **Direção recomendada:** cada nota e cada lembrança aponta para os eventos de origem, e apagar um
  evento apaga em cascata o que nasceu dele, inclusive do índice de busca. A sessão nativa do
  provedor pode ainda conter o que foi apagado. Por isso, depois de um apagamento, o agente começa
  uma sessão nova com aviso de retomada, e a tela diz que o que já foi enviado ao provedor está
  fora do alcance do Bastion.

### Custo plano e escopo pessoal

- **Custo plano (fase 05):** trocar de sessão de forma planejada, com caderno e aviso de retomada,
  quando isso sai mais barato que deixar o contexto crescer e compactar. Episódios com título,
  período e palavras-chave, montados em horário ocioso, para perguntas sobre o tempo. Um
  investigador auxiliar que só lê o registro, se o teste pedir.
- **Escopo pessoal (fase 06):** uma nota promovida pela pessoa passa a valer para todos os agentes
  dela. Nada é promovido sozinho.

## Como cada provedor entra

`[EVIDENCED]` na leitura do código e dos tipos dos SDKs em 19/12/2026:

| Provedor | Quem compacta | Como o Bastion fica sabendo | Instruções permanentes |
| --- | --- | --- | --- |
| Codex | O Bastion pede, a 80% da janela | Já sabe, e recebe o item `contextCompaction` | `developerInstructions` |
| Claude | O SDK, sozinho | Mensagem `compact_boundary` e ganchos `PreCompact` e `PostCompact`, ainda não tratados | `systemPrompt.append` |
| Copilot | O SDK, sozinho | Eventos `session.compaction_start` e `session.compaction_complete`, ainda não tratados | `systemMessage` em modo de acréscimo |
| ACP (Gemini, Grok) | O agente, sozinho | Não há aviso padronizado; inferir pela queda no uso de tokens | `systemPrompt` quando o agente aceita; senão, junto da primeira mensagem |

## Interação com a base

- A transcrição literal da troca de provedor continua. O caderno, o aviso de retomada e a busca
  entram ao lado dela, e o que não cabe na transcrição passa a ser alcançável pela busca.
- A aba Context continua mostrando o que a pessoa escreveu. A memória aparece em seção separada.
- Auxiliares de pesquisa delegada e sessões de etapa de workflow não recebem o caderno nem as
  ferramentas de memória do agente. O resultado de uma pesquisa delegada volta para a conversa do
  agente e entra no registro com a origem marcada. Uma etapa de workflow roda em sessão própria, e
  o resultado dela fica com a rodada do workflow, fora do registro do agente.
- Turnos disparados por rotina ou por mensagem de outro agente também entram no registro, com a
  origem marcada. Pela regra 3, eles não criam decisão.
- Apagar um agente apaga a memória dele. Backup e restauração levam o registro junto. O backup de
  hoje copia arquivos JSON versionados, pula arquivos acima de 1 GiB e recusa totais muito grandes;
  o registro precisa entrar nele de forma consistente, e o que ficar de fora por tamanho tem de
  aparecer para a pessoa.

## Porta de teste

`[DECIDED]` O teste grande é do Codex e roda pelo caminho real do produto. Para isso a fase 01
entrega, como trabalho de desenvolvimento, uma porta de teste: um comando que recebe um roteiro,
um braço, um provedor e o destino do rastro, dirige o serviço de agentes sem passar pela tela e
grava o rastro de cada chamada. Os sete braços de comparação são ligados por configuração. A porta
não é recurso do produto e não aparece para a pessoa. Os eventos do roteiro e os campos do rastro
estão em [studies/plano-de-teste.md](studies/plano-de-teste.md).

`[EVIDENCED]` Entregue na fase 01: `bun run memory:port`, com o guia em
`scripts/memory-port/README.md` e os braços `busca`, `nativo`, `contexto-cheio` e `oraculo`. Os
outros três entram com as fases 02 e 03. Sondas, compactação pedida, contexto cheio e contagem de
tokens só existem no Codex. O roteiro do owner no app compilado roda com `bun run test:memory-e2e`,
sem conta. Os outros três entraram, e em 26/12/2026 vieram mais dois: `padrao`, o que o app dá sem
nenhuma configuração mudada, e `padrao-sem-rotulos`.

## Implicações para a progressão

- As três primeiras fases dividem o mesmo registro. A fase 01 carrega a maior parte do risco
  técnico: gravar tudo nos quatro provedores e expor as ferramentas.
- O relógio precisa existir antes da vigência, por isso está na fase 01.
- As lembranças dependem do registro das chamadas de ferramenta (fase 01) e do consolidador (fase
  02) para o rótulo.
- Apagar em cascata depende de toda derivação apontar para a origem desde a fase 01.

## Estudos opcionais

- [Avaliação do estudo e evidências](studies/avaliacao-do-estudo.md). **Leia quando:** precisar da
  evidência por trás de uma peça, das ressalvas de leitura de um número ou do que o piloto G04
  mostrou.
- [Plano de teste com o Codex](studies/plano-de-teste.md). **Leia quando:** for construir ou usar a
  porta de teste, preparar uma campanha do Codex ou ler um relatório dela.
- [Pedido da nova medição ao Codex](studies/pedido-da-nova-medicao.md). **Leia quando:** for rodar,
  ler ou repetir a medição dos ajustes feitos depois da campanha 1.
