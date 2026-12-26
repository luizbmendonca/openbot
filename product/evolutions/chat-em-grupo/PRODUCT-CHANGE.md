---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "chat-em-grupo"
updated_at: "2026-12-19T13:45:00Z"
---

# Product Change — Chat em grupo de agentes

> **Leitura atual:** A pessoa monta um **grupo** com agentes e com trabalhos que já existem: a
> conversa de um agente, uma thread solta, uma pesquisa delegada, uma tentativa de etapa de
> workflow. Cada um entra com uma **continuação no grupo**, levando só o trecho que a pessoa
> aprovou. A origem continua trabalhando normalmente. A pessoa toca em **Iniciar**, os
> participantes conversam entre si em rodadas curtas, e ela intervém, menciona alguém, pausa ou
> pede um resumo. A decisão final é sempre da pessoa.
> Recomendação: começar pela fase 01, que já entrega um grupo útil com agentes e conversas de
> agentes.

Pedido do owner em 19/12/2026, numa thread do projeto Bastion, a partir de um estudo feito com o
Shipflow Delivery: "eu gostei bastante do conceito e eu quero que a gente comece a definir". O
chat em grupo tinha ficado fora de [Threads soltas](../threads-soltas/PRODUCT-CHANGE.md), com a
nota de que o owner achou a ideia boa para uma evolução futura. Esta é essa evolução.

O estudo completo, a simulação e os ensaios estão em [studies/](studies/ESTUDO.md). Este documento
é a definição; o estudo é material de apoio.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion e a `main` de 19/12/2026
  (versão 0.4.0 e a definição de Threads soltas, PR #69).
- `[EVIDENCED]` Cada agente tem uma conversa, com sessão por provedor (`BotSummary`,
  `ConversationSnapshot` e `SendMessageInput` em `src/shared/ipc.ts`, indexados por `botId`).
- `[EVIDENCED]` A aba **Subagents** lista pesquisas delegadas e sessões de etapas de workflow, que
  hoje abrem só para leitura (`SubagentsPanel.tsx`, `ChildSessionPane.tsx`,
  `WorkflowSessionPane.tsx`). A pesquisa distingue quem pediu e quem executou; a etapa tem uma
  sessão por tentativa (`src/shared/research.ts`, `src/shared/workflows.ts`).
- `[EVIDENCED]` Agentes trocam mensagens pela caixa de mensagens (`mailbox-store.ts`), uma entrega
  por destinatário, com retorno ao remetente. Isso é conversa privada entre agentes, não um espaço
  comum que a pessoa vê.
- `[EVIDENCED]` A ordem das mensagens hoje sai da posição no turno e do horário
  (`conversation-snapshots.ts`). No estudo, 228 de 229 testes passaram em cada execução, com dois
  casos de ordem trocada entre provedores (ver [DESENHO](studies/DESENHO.md#verificações-realizadas-neste-estudo)).
- Continuam como estão: a conversa principal de cada agente, as threads soltas, a pesquisa
  delegada, os workflows, as rotinas, as conexões, os provedores e o e-mail. Entrar num grupo não
  muda nenhuma origem.

**Dependências:**

- [Threads soltas](../threads-soltas/PRODUCT-CHANGE.md), só para a thread solta como participante
  (fase 02 desta evolução). A fase 01 de Threads soltas está em desenvolvimento em 19/12/2026.
  Se ela ainda não estiver na `main` quando a fase 02 começar, a thread solta fica para quando
  estiver, sem bloquear o resto da fase.
- Threads soltas decidiu que a conversa principal de uma thread segue um interlocutor por vez.
  Esta evolução preserva isso: o grupo é um lugar próprio, e não vários agentes dentro de uma
  thread.

## Mandato da mudança

O owner aprovou o conceito do estudo. Ficam fixos:

- `[DECIDED]` O grupo reúne cinco tipos de participante: agente, conversa existente de um agente,
  thread solta, subthread de pesquisa e subthread (tentativa) de workflow. Duas subthreads do
  mesmo agente entram como participantes separados.
- `[DECIDED]` A pessoa monta o grupo, toca em **Iniciar**, os participantes conversam entre si e
  ela pode intervir, mencionar alguém, pausar ou pedir uma conclusão.
- `[DECIDED]` Quem entra a partir de um trabalho existente ganha uma **continuação no grupo**, com
  o contexto que a pessoa selecionar. A conversa original continua trabalhando normalmente. Quando
  chega uma descoberta nova na origem, a pessoa pode incorporá-la ao grupo.
- `[DECIDED]` Rodadas limitadas, divergências explícitas e decisão final humana.

## Avaliação do Product Lead

**Vale fazer.** O que diferencia a ideia não é "vários agentes conversando", que outros produtos já
têm, e sim **juntar trabalho que já está espalhado** sem copiar e colar: a pesquisa que está
rodando, a etapa que achou um limite, a conversa em que alguém objetou. Nenhuma referência
consultada no estudo cobre esse percurso inteiro.

Onde esta definição ajusta o estudo:

1. `[INFERRED]` **O valor está em reunir contexto, não no debate em si.** A literatura citada no
   estudo (ICML 2024, NeurIPS 2025, ACL 2025) mostra que mais vozes e mais rodadas não garantem
   resposta melhor, e o próprio ensaio deu empate entre o grupo (seis falas) e um assessor único
   com todos os fatos (uma fala). O que o grupo ganhou foi mostrar **de onde veio** cada número e
   quem podia contestar. Por isso: rodadas curtas por padrão, a pessoa conduzindo, e o resumo com
   fonte como peça central, e não um extra.
2. `[INFERRED]` **A primeira entrega do estudo era grande demais para uma fase.** Ela juntava os
   cinco tipos de origem, a prévia de exposição, a coordenação de turnos, a intervenção, a
   recuperação após reinício e a geração isolada. Aqui ela vira duas fases: a 01 entrega o grupo
   completo com agentes e conversas de agentes; a 02 traz as subthreads, as threads soltas e a
   chegada de resultados novos.
3. `[INFERRED]` **O convite precisa funcionar sem editar nada.** Escolher trechos à mão é o maior
   atrito da proposta. O recorte sugerido (a pergunta e a última resposta concluída, ou os achados
   com fonte) deve ser bom o bastante para a pessoa só conferir e tocar em Iniciar. Editar o recorte
   é opcional.
4. `[DECIDED]` **As vozes podem usar ferramentas, com freio.** O owner escolheu, em 19/12/2026,
   que um participante pode pesquisar, abrir o navegador e ler suas conexões no meio da discussão.
   Para isso não virar ação sem controle: cada fala mostra o que a voz usou, o uso entra no limite e
   no consumo da rodada, e qualquer ação com efeito (enviar, escrever, criar, apagar, rodar workflow)
   pede confirmação da pessoa no grupo antes de acontecer. Material de colegas nunca autoriza nada.
5. `[EVIDENCED]` **A ordem das falas precisa ser do grupo.** A instabilidade de ordenação vista nos
   testes da base mostra que horário não basta. O grupo guarda uma sequência própria.

## Tese e resultado pretendido

`[INFERRED]` Hoje, para que o achado de uma pesquisa mude a posição de outro agente, a pessoa copia
o resultado, cola na outra conversa, explica o contexto e repete isso a cada novidade. O grupo
deixa a pesquisa responder diretamente à objeção, mostra quem disse o quê com base em qual fonte e
termina com uma conclusão que a pessoa consegue conferir.

**Pergunta do primeiro uso.** A pessoa consegue aproveitar uma descoberta de uma subthread em
andamento, fazê-la mudar a posição de outro agente e sair sabendo o que decidiu, sem copiar e colar
contexto?

## Experiência que muda

1. **Onde fica.** Grupos aparecem na lista de **Threads**, com um ícone de grupo, e o **+** da lista
   oferece **Novo grupo** ao lado de nova thread. Um grupo também nasce de **Adicionar ao grupo…**,
   no agente, na conversa e em cada subthread. O grupo nunca aparece como agente nem em seletores
   de agentes.
2. **Convidar.** A pessoa escolhe um grupo existente ou cria um. A prévia mostra, para cada
   participante, **o que ele traz** (um agente traz só identidade e papel; uma conversa traz a
   pergunta e a última resposta concluída; uma pesquisa traz achados com fonte; uma etapa traz o
   resultado daquela tentativa) e **o que ele vai ver** (integrantes, histórico do grupo e trechos
   já compartilhados, e para qual provedor isso vai). A pessoa confere, reduz ou amplia o trecho,
   ou cancela. Nenhum convite chama modelo. Convidar a mesma origem de novo não duplica a voz.
3. **Conversar.** **Iniciar** abre uma rodada. Cada participante relevante tem uma chance de falar,
   uma fala por vez, e pode responder a uma fala anterior, citar um colega ou passar a vez. As falas
   mostram nome, origem ("Bia · Suporte, subthread de pesquisa"), a fala citada e as ferramentas que
   a voz usou. Uma ação com efeito pede confirmação da pessoa antes. Uma rodada para
   sozinha num limite curto (por padrão até N + 2 falas para N participantes) ou quando ninguém tem
   nada novo. Só a pessoa abre outra.
4. **Intervir.** A mensagem da pessoa tem prioridade e corrige a pergunta em curso; uma resposta à
   versão antiga não entra como atual. `@nome` chama só quem foi mencionado. **Pausar** para o
   grupo sem parar nenhuma origem. **Retomar** segue do estado atual. A pessoa vê quem está
   respondendo e pode pular.
5. **Trazer novidades.** Quando a origem conclui algo novo, o participante mostra **Há um resultado
   novo · Revisar**. Nada entra sozinho. Ao aceitar, o grupo registra a nova versão do trecho, e a
   versão antiga deixa de valer como premissa atual.
6. **Concluir.** **Resumir** mostra a proposta, as objeções, a fonte de cada ponto (e quais fontes
   foram superadas), quem não respondeu e o que depende da pessoa. A pessoa corrige, pede outra
   rodada, registra a decisão ou encerra com a questão em aberto. Registrar uma decisão não executa
   nada fora do grupo.
7. **Guardar.** O grupo, as falas, os participantes e as decisões sobrevivem ao reinício. Uma
   rodada interrompida volta pausada, sem fala duplicada.

## Escopo e limites

Dentro: grupos na lista de Threads, convite com prévia a partir do grupo e das origens, os cinco
tipos de participante, rodadas com limite, menção, réplica, intervenção, pausa e retomada,
novidades da origem com revisão, resumo com fonte, decisão registrada pela pessoa e, por último,
**Ouvir todos primeiro** (opiniões independentes antes da discussão).

- `[EXCLUDED]` **Perguntar à sessão original viva** (mandar a pergunta para a conversa de origem e
  receber a resposta dela). Muda o que a origem lê e pode fazer, disputa o turno e exige consentimento
  próprio. Fica para uma evolução separada, se os recortes se mostrarem insuficientes no uso.
- `[EXCLUDED]` O grupo escrever na origem. Nenhuma fala do grupo aparece na conversa do agente, na
  thread, na pesquisa ou na etapa.
- `[EXCLUDED]` Grupo como membro da equipe: não recebe pesquisa delegada, mensagem de agente nem
  vira etapa de workflow.
- `[EXCLUDED]` Rotinas que disparam um grupo e grupos com outras pessoas. O grupo é da pessoa
  dona do Bastion.
- `[EXCLUDED]` Coordenador por modelo escolhendo a próxima voz. A primeira versão usa regra local;
  medir antes de trocar.

## Evidência e alternativas

Resumo do [estudo](studies/ESTUDO.md#o-que-já-existe-em-outros-produtos); comportamento
documentado, sem instalação de cada produto.

- `[EVIDENCED]` [CCCC](https://chesterra.github.io/cccc/guide/local-sessions) junta sessões de
  Codex e Claude Code já em execução num grupo. É o precedente mais próximo de levar uma thread em
  andamento para o grupo.
- `[EVIDENCED]` [Olano](https://olano.ai/resources/multi-agent-group-chat) cria grupo a partir de
  uma conversa, com menções e passagem da palavra limitada por tempo e turnos.
- `[EVIDENCED]` [Casama](https://docs.casama.ai/guide/group-chats) aciona vários bots por menção e
  corta a cadeia após seis repasses, devolvendo o controle à pessoa.
- `[EVIDENCED]` [Chaves e Gerosa, CHI 2018](https://users.ime.usp.br/~gerosa/papers/chi2018-chaves.pdf):
  pessoas se confundem com vários chatbots sem autor e destinatário claros. Por isso cada fala
  mostra autor, origem e fala citada.
- `[EVIDENCED]` [Du et al., ICML 2024](https://proceedings.mlr.press/v235/du24e.html) acha ganhos com
  debate em tarefas avaliáveis; [NeurIPS 2025](https://proceedings.neurips.cc/paper_files/paper/2025/hash/934252acd87f254d5d4672fbde283bd2-Abstract-Conference.html)
  atribui boa parte disso à votação, e [Kaesberg et al., ACL 2025](https://aclanthology.org/2025.findings-acl.606/)
  mostra que mais rodadas podem piorar. Contraevidência direta a "mais debate é melhor".
- `[EVIDENCED]` [Song et al.](https://arxiv.org/abs/2411.04578): vários agentes aumentam pressão de
  conformidade. Por isso o resumo não apresenta "4 de 5 concordaram" como prova, e mostra a fonte
  comum quando duas vozes repetem o mesmo dado.
- `[EVIDENCED]` [Ensaios do estudo](studies/ENSAIOS.md): uma subthread contestou uma premissa e
  recalculou após intervenção humana; com a versão da fonte visível, um assessor explicou por que
  duas falas se apoiavam numa escala superada. Uma execução por condição, cenário fictício,
  facilitador humano: mostra uma dinâmica possível, não superioridade.
- Alternativa descartada: **anexar trecho como referência, sem voz.** Barato, mas o trecho não
  responde. Fica como saída quando a voz não está disponível (executor apagado).
- Alternativa descartada: **perguntar à sessão original** como padrão. Mais fiel, mas com os
  riscos descritos em Escopo. Fica para depois.
- Alternativa descartada: **área própria "Groups" na barra de ícones.** Funciona, mas acrescenta um
  item à barra para algo que é, para a pessoa, um tipo de conversa. A lista de Threads já tem busca,
  estados e o **+**.

## Capacidades e consequências

- **Fala com as ferramentas do participante.** Cada voz usa as ferramentas e conexões que a sua
  origem já tem: um agente, as conexões dele; uma pesquisa, o navegador da pesquisa. Ela não ganha
  acesso novo por estar no grupo e não reabre a sessão privada da origem. Leitura acontece direto e
  aparece na fala ("pesquisou 3 páginas", "leu o Notion"). Ação com efeito fora do grupo aguarda a
  confirmação da pessoa num cartão do grupo; recusar ou deixar expirar não faz nada. Ver
  [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).
- **Uma voz que trabalha demora e custa mais.** Uso de ferramenta conta no limite de tempo e de
  consumo da rodada, e a pessoa pode pular quem estiver demorando.
- **Conteúdo atravessa provedores.** Um trecho de uma conversa no Claude pode ser lido por uma voz
  no Codex. A prévia mostra isso antes de Iniciar. Remover uma voz impede falas futuras, mas não
  desfaz o que já foi enviado a um provedor; a interface diz isso.
- **Custo.** Quatro participantes podem gerar até seis falas por pergunta aberta, mais o resumo. O
  grupo mostra o consumo por rodada.
- As invariantes do Product Prototype valem igual: dados locais, decisão humana, uma ação uma
  entrega, e nenhum efeito externo sem confirmação.

## Decisões, suposições e pontos abertos

- `[DECIDED]` Conceito do estudo aprovado pelo owner em 19/12/2026 (ver Mandato).
- `[DECIDED]` **As vozes podem usar ferramentas.** Escolha do owner em 19/12/2026, contra a
  recomendação de só texto. Ações com efeito exigem confirmação da pessoa no grupo.
- `[ASSUMED]` Grupos ficam na lista de Threads, com ícone próprio, e não numa área nova.
- `[ASSUMED]` Convidar um agente não leva a conversa privada dele; leva identidade e papel. Para
  levar o trabalho, a pessoa convida a conversa.
- `[ASSUMED]` Limite padrão de até N + 2 falas automáticas por pergunta aberta. É hipótese de uso,
  ajustável depois de usar.
- `[ASSUMED]` O modelo de cada voz é o da origem. Se a origem não tiver mais modelo disponível, a
  pessoa escolhe outro explicitamente.
- `[ASSUMED]` O app está em inglês: **Group**, **Add to group…**, **Start**, **Summarize**. Os
  nomes em português deste documento são descritivos.
- `[OPEN]` Quanto tempo as cópias de trechos ficam no grupo depois que a origem é apagada. Até
  decidir, apagar a origem não apaga o trecho já compartilhado, e a interface diz isso.

## Decisão do owner

`proceed`. O owner pediu a definição em 19/12/2026, aprovou o conceito, decidiu que as vozes podem
usar ferramentas, aprovou a definição e liberou o desenvolvimento a partir da fase 01.
