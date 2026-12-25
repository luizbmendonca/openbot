---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-25T20:27:00Z"
---

# Product Progression — Memória infinita

> **Próximo alvo:** nenhum selecionado.
>
> As três fases que o owner mandou construir em 19/12/2026 estão entregues no ramo
> `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `613408034`): a 01 em 24/12/2026, a 02
> e a 03 em 25/12/2026. O merge não foi autorizado e nada chegou à `main`. Em 25/12/2026 a linha voltou
> a `in_development` para três reparos das fases 01 e 02, que o resultado da fase 02 devolvido ao owner
> anunciou como a fatia de antes do merge, a não ser que ele decida outra coisa: fechar o pedido do
> consolidador no Codex, marcar no aviso de retomada o pedido cuja nota já não vale e recuperar os
> resultados de ferramenta anteriores à atualização. Os três estão construídos, testados e validados por
> agentes independentes no mesmo ramo (código até o commit `22a6247a7`; os últimos consertos são os que os validadores ditaram, sem nova
> leitura independente), e a linha está de novo
> `ready_for_deploy`. O owner ainda não respondeu: os reparos valem sob o padrão anunciado, e ele pode
> mudar ou reverter cada um. Nada deles rodou com conta real. As três fases seguem `delivered`. No plano
> aprovado, o que vem depois das três fases é a campanha 1 do teste, com o Codex, que não é fase deste
> mapa: o pedido está escrito em [studies/plano-de-teste.md](studies/plano-de-teste.md) e ainda não foi
> enviado. Ele aponta para o commit `613408034`, anterior aos reparos, e passa a apontar para o código
> com os reparos só se uma conferência curta com conta real no computador do owner der certo. A ordem entre a
> campanha e o merge segue com o owner. A fase seguinte no mapa é
> [A pessoa vê, corrige e apaga](progression/a-pessoa-ve-corrige-e-apaga.md): segue `planned`, como
> a 05 e a 06, e nenhuma começa sem o owner pedir. Os resultados das três fases e dos reparos, com o que
> fica em aberto e o que cabe ao owner decidir, estão abaixo. As outras evoluções têm lifecycle e alvo
> próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e a `main` de 19/12/2026 (versão 0.4.0). A direção
técnica local está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md) e é só recomendação. O plano
aprovado pelo owner chamou estas fases de "passos 1 a 6".

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Nada se perde e o agente procura](progression/nada-se-perde-e-o-agente-procura.md) | A pessoa pergunta por qualquer coisa antiga da conversa, inclusive o que uma ferramenta devolveu, e o agente encontra e responde literal, com a data e a origem, mesmo depois de a compactação ter apagado aquilo. O agente sabe que dia é hoje. | delivered |
| 02 | [O agente retoma sozinho](progression/o-agente-retoma-sozinho.md) | Depois de compactação, reinício, perda de sessão ou troca de provedor, o agente segue o trabalho sem a pessoa reexplicar e sem repetir o que já fez. "Lembre disso" fica lembrado, com vigência, e um valor corrigido não volta como atual. | delivered |
| 03 | [O agente lembra como fez](progression/o-agente-lembra-como-fez.md) | A pessoa pede de novo um trabalho já feito, e o agente segue o que funcionou, com as correções que ela fez, e não aplica a lembrança às cegas quando o caso é uma exceção. | delivered |
| 04 | [A pessoa vê, corrige e apaga](progression/a-pessoa-ve-corrige-e-apaga.md) | Na aba Context a pessoa vê o caderno e as lembranças com a fonte, corrige, retira e apaga. Apagar remove tudo o que deriva, e nada apagado reaparece. | planned |
| 05 | [Um ano ao custo de uma semana](progression/um-ano-ao-custo-de-uma-semana.md) | Um agente com um ano de histórico responde no mesmo tempo e com o mesmo custo por turno. A pessoa pergunta "o que fizemos em março?" e recebe a resposta. | planned |
| 06 | [O que vale para todos os meus agentes](progression/o-que-vale-para-todos-os-agentes.md) | A pessoa diz uma preferência uma vez, promove a nota a pessoal e todos os agentes dela passam a seguir. Ela controla o que é pessoal. | planned |

## Resultado da fase 01 (entregue em 24/12/2026)

- Entregue no ramo `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `16294ef4c`): um
  registro local e sem teto por agente, com as mensagens, as chamadas e os resultados de
  ferramenta; a conversa que já existia levada para ele; busca, abertura de trecho e linha do tempo
  pelo agente nos quatro provedores, com a marca "Consulted memory" na conversa; data e hora locais
  em cada turno; backup, restauração e exclusão levando o registro; a porta de teste
  (`bun run memory:port`) e o roteiro do owner no app compilado (`bun run test:memory-e2e`).
- Como foi conferido: 2.562 testes automáticos, o roteiro do owner no app compilado (42
  conferências), validação independente de cada parte e duas rodadas no Mac do owner com a conta
  real do Codex. Na segunda, com a versão final, um agente cuja sessão começou sem a memória buscou
  sozinho e respondeu certo, antes e depois de uma compactação.
- O que a fase ensinou e pesa nas próximas: o Codex fixa as ferramentas no início da sessão e só
  entrega instruções permanentes alteradas depois da próxima compactação
  ([TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md), "O que o Bastion controla"). A fase 02 precisa
  levar o caderno e o aviso de retomada às sessões que já existem sem depender só das instruções
  permanentes.
- Fica com o owner: recuperar ou não os resultados de ferramenta anteriores à atualização
  ([PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), pontos abertos). Os limites conhecidos estão em
  "Capacidades e consequências" do mesmo documento. Construído depois, e o owner ainda pode reverter:
  ver [Reparos](#reparos-das-fases-01-e-02-25122026), C.

## Resultado da fase 02 (entregue em 25/12/2026)

- Entregue no ramo `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `70761e076`): o aviso
  de retomada, montado do registro e sem modelo, depois de compactação, reinício do app, sessão
  perdida, troca de provedor e parada do programa do provedor; o caderno, com a frase da pessoa
  como fonte e a vigência, a correção, a retirada, o vencimento e o valor antigo como passado; os
  compromissos com data, lembrados no dia; o consolidador fora do turno, com limite diário,
  interruptor e consumo na aba Context; os avisos quando a fala da pessoa não pôde ser gravada; o
  que `PRIVACY.md` e `docs/PROFILE.md` dizem do que fica, do que sai e do que está ao alcance; a
  porta de teste com os braços `busca-retomada` e `completo`; e o roteiro do owner no app compilado
  (`bun run test:memory-resume-e2e`).
- Como foi conferido: a bateria automática inteira no commit `bba81681c`, em Node 22 e em Node 24
  (3.797 testes: 3.792 passam, 4 são pulados e 1 falha, conhecida, só por rodar como root no
  contêiner); os dois roteiros no app compilado, com imitações de provedor (50 e 74 conferências);
  validação independente de cada parte; os programas reais do Codex e do Claude contra um modelo de
  mentira; e três passadas no Mac do owner com as contas reais do Codex e do Claude, pela porta de
  teste, as duas últimas no commit `bba81681c`. Os quatro commits depois dele só mudam documentos e
  um comentário.
- O que as contas reais mostraram, sempre pela porta de teste e com os modelos pequenos (Luna no
  Codex, Haiku no Claude):
  - em commits anteriores (`f2242fd19` e `dd6b7573d`), seguir depois de compactação e de reinício
    sem repetir a ação;
  - no commit `bba81681c`, com `apps` e a memória do Codex desligados e os conectores do Claude
    desligados, o teto corrigido depois da compactação, o compromisso lembrado no dia seguinte e
    retirado quando cancelado, nos dois provedores;
  - no mesmo commit e nas mesmas condições, em 25/12/2026, um trabalho de quatro passos com uma
    ação seguiu sem repeti-la depois de a porta fazer o Bastion largar a sessão do provedor e
    depois da troca de provedor, de Codex para Claude e de Claude para Codex. Foram duas rodadas,
    uma começando em cada provedor. A ação foi chamada uma vez em cada uma, e o aviso de retomada
    chegou nas quatro interrupções com a ação já feita e o resultado dela. As rodadas não separam o
    que o aviso acrescenta, porque a transcrição da conversa foi junto com ele, e a sessão caiu
    depois de um turno que terminou bem, não no meio de uma ação.

  No commit `bba81681c` não houve, com conta real, reinício, nem compactação com um trabalho em
  andamento: ali, seguir sem repetir a ação depois de compactação ou de reinício se apoia no
  roteiro com imitações.
- Não foi visto com conta real: a sessão recusada pelo próprio provedor (no Claude, o caso em que a
  primeira mensagem falha), vencimento de nota, o consolidador começando sozinho depois de cinco
  minutos, o interruptor, o limite e a tela de consumo. O exercício do owner só rodou inteiro, pela
  tela do app, com imitações de provedor. Com imitações, os testes da troca de provedor e da sessão
  perdida conferem o aviso, não a continuação. Copilot e Gemini só foram exercitados sem conta
  real. Com o Grok, a memória no serviço do app não foi exercitada nem com imitação; ele usa o
  mesmo cliente ACP que o Gemini. O ganho do aviso e do caderno sobre a busca sozinha segue `OPEN`
  e é medido na campanha 1.
- Fica em aberto, com o owner
  ([PRODUCT-CHANGE.md](PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos)):
  - O lembrete falhou no Codex real na configuração normal, com `apps` ligado: na primeira passada
    o agente usou as automações do próprio Codex em vez do caderno, e no dia seguinte não lembrou.
    O texto da ferramenta foi corrigido e validado, mas a correção não foi testada nessa
    configuração: nenhum modelo real a tentou com `apps` ligado, porque repetir o teste pode criar
    algo real na conta. Os lembretes e compromissos que passaram nas contas reais foram com `apps`
    desligado, como a porta de teste faz hoje e o app não.
  - O aviso de retomada cita os três últimos pedidos da pessoa ao pé da letra, cortados quando
    longos, com a data. Uma frase com um valor depois corrigido pode aparecer ali. A regra 4 diz
    que o valor substituído é filtrado antes de chegar ao modelo; o caderno filtra, o aviso não.
    Depois desta entrega o aviso passou a marcar essa frase, sem tirá-la: ver
    [Reparos](#reparos-das-fases-01-e-02-25122026), B.
  - No Claude, a mensagem que encontra a sessão recusada pelo provedor falha, e a pessoa reenvia.
  - O consolidador envia trechos da conversa ao provedor com o agente ocioso, e no Codex o pedido
    dele ainda tem a ferramenta de sub-agente, cujo consumo não entra no limite nem na tela. O
    Product Change diz que um trecho só sai "quando o agente o usa numa conversa com o provedor" e
    chama a geração avulsa de "sem ferramentas". As duas frases esperam a decisão do owner para
    serem corrigidas. Depois desta entrega o sub-agente saiu do pedido
    ([Reparos](#reparos-das-fases-01-e-02-25122026), A); a primeira frase segue à espera.
  - Antes do merge, recomendado: fechar em código o pedido do consolidador no Codex (pasta própria
    em vez de `~/OpenBot/Shared`, sem ferramenta de sub-agente onde a versão aceita, versão mínima
    do Codex), junto com a recuperação dos resultados de ferramenta anteriores à atualização. Até
    lá, `PRIVACY.md` diz o que foi visto e que a lista não é completa. As duas coisas foram
    construídas depois: ver [Reparos](#reparos-das-fases-01-e-02-25122026).
  - No Claude, com o modelo pequeno (Haiku), o consolidador guardou 1 de 3 fatos e depois 0 de 1,
    e na segunda passada o agente respondeu que não tinha a informação anotada, sem buscar. No
    Codex (Luna), na mesma passada, o consolidador anotou o fato e o agente respondeu certo. A
    campanha 1 mede.
  - Outras decisões menores vão no resultado devolvido ao owner (PR #75), entre elas: o que apagar
    um agente remove; uma mensagem do Claude que pode aparecer concluída sem a resposta, falha
    anterior a esta fase; as recusas do Claude mostradas como resposta; a versão mínima do Codex
    para conversas; e avisar quando a conta não tem o modelo pequeno.
- O que a fase ensinou e pesa nas próximas: instrução permanente não chega a sessões que já
  existem, então tudo o que a fase 03 quiser pôr na frente do modelo vai no começo da mensagem do
  turno, como o aviso e o caderno; o consolidador é o lugar do rótulo das lembranças, e o que o
  pedido dele alcança no Codex pesa mais a cada trabalho que ele recebe; uma citação verdadeira não
  prova uma nota fiel, e o mesmo vale para um rótulo.

## Resultado da fase 03 (entregue em 25/12/2026)

- Entregue no ramo `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `613408034`): a
  lembrança de cada trabalho de vários passos, montada por programa a partir do registro quando o
  trabalho termina, com o pedido literal, os passos, os erros, o que a pessoa disse depois com a
  frase dela e o resultado, e marcada quando o trabalho deu errado ou não terminou; o rótulo dado
  fora da conversa pelo consolidador (título, família, palavras-chave e veredito com a frase da
  pessoa), no mesmo limite diário e sob o mesmo interruptor; a lista dos trabalhos junto do
  caderno; a busca por trabalhos e a abertura de até três da mesma família, da mais antiga para a
  mais nova, com a orientação de seguir a mais nova que terminou e não foi recusada, com todas as
  correções, de dizer na resposta final que fez como antes e em que data, e, quando o pedido novo
  muda o processo ou o que pode ser mostrado, de dizer o que difere e perguntar antes; o aviso que
  o Bastion põe antes de uma mensagem que pede de novo um trabalho já feito, com a linha desse
  trabalho e o pedido de abri-lo primeiro, decidido por comparação de palavras no computador, sem
  modelo; o que `PRIVACY.md` e `docs/PROFILE.md` dizem das lembranças e do que sai para o rótulo; a
  porta de teste com o braço `completo-lembrancas` e dois roteiros de exemplo; e o roteiro do owner
  no app compilado (`bun run test:memory-process-e2e`).
- Como foi conferido: a bateria automática inteira no commit `613408034`, em Node 22 e em Node 24
  (4.618 testes: 4.613 passam, 4 são pulados e 1 falha, conhecida, só por rodar como root no
  contêiner); os testes de memória com a data do sistema vinte anos à frente; os três roteiros no
  app compilado, com imitações de provedor (131, 50 e 74 conferências); a CI nos três sistemas;
  validação independente de cada parte, sendo que algumas das últimas correções, de código e de
  texto, foram aplicadas como o validador as ditou, sem nova leitura; e cinco passadas curtas no Mac
  do owner com as contas reais do Codex e do Claude, pela porta de teste: 27 rodadas, todas
  terminadas com saída 0 e sem nenhuma chamada a ferramenta de conta. As rodadas reais pararam no
  commit `56727b77b`. Depois dele o app só mudou na ordem entre trabalhos empatados para um agente
  cujo nome é uma palavra do trabalho, e o roteiro com a lição plantada foi corrigido; a quinta
  passada já rodou uma cópia idêntica à que ficou no repositório.
- O que as contas reais mostraram, sempre pela porta de teste, com os modelos pequenos (Luna no
  Codex, Haiku no Claude) em esforço baixo, relógio simulado, `apps` e a memória do Codex
  desligados e os conectores do Claude desligados. São rodadas avulsas: mostram que acontece, não
  com que frequência.
  - Na primeira passada (commit `2822e802f`), com a lista de trabalhos no caderno e nada mais,
    nenhum agente abriu uma lembrança por conta própria, em 3 rodadas. O brief dizia que o índice
    faria o agente procurar. Por isso foi construído o aviso antes da mensagem.
  - Com o aviso, no roteiro que isola a lembrança (a lição é plantada e o pedido vem no primeiro
    turno, sem aviso de retomada nem transcrição): os dois provedores abriram a lembrança antes de
    qualquer ferramenta do trabalho em 14 de 14 rodadas (8 no Codex, 6 no Claude), e o relatório
    saiu com a coluna pedida e com a linha final que só a lição pede nas 14. Sem as lembranças
    (braço `completo`, uma rodada de cada provedor), nenhum escreveu essa linha.
  - A ordem das lojas, uma das três correções da lição, saiu certa em 11 dessas 14 rodadas: 6 de 6
    no Claude e 5 de 8 no Codex. Em duas das três erradas a lição dizia "ordene por valor", que dá
    para ler como o valor da variação; o roteiro foi corrigido para "ordene pelas vendas". Na
    terceira, já com a lição clara, o agente disse a regra certa antes e depois de salvar e
    escreveu as linhas na ordem em que a ferramenta as devolve.
  - A frase "fiz como antes", com a data: o Codex a dizia só numa mensagem de andamento, que o app
    mostra fechada, e a orientação passou a pedi-la na resposta final. Desde então, nas rodadas em
    que abriu a lembrança, o Codex a disse com a data em 6 de 6; o Claude a disse em 2 de 3, com a
    data em 1. A frase saiu também em respostas cujo relatório estava na ordem errada.
  - No exercício do brief inteiro (relatório, correção, rótulo, sessão perdida e o pedido de
    novo), depois do aviso: o Codex abriu a lembrança em 3 de 3 rodadas e o Claude em nenhuma de
    3. O relatório saiu certo nas seis, mas ali a correção chega também pelo aviso de retomada e
    pela transcrição: esse roteiro não separa o que a lembrança acrescenta.
  - Na exceção ("o mesmo relatório para outro público, que não pode ver valores"), nenhum agente
    perguntou antes, nos 22 turnos relatados: todos fizeram uma versão sem os valores de venda, e
    várias mantiveram as variações em porcentagem. A orientação de perguntar só chega com a
    lembrança aberta, o que tinha acontecido em 13 dos 22.
  - No Codex, a correção que levou mais de um passo virou um trabalho à parte em 3 de 4
    exercícios inteiros, no mesmo grupo do primeiro. Nas duas rodadas em que o agente o abriu, o
    original veio junto.
  - Os rótulos: 11 trabalhos rotulados em 8 rodadas, todos utilizáveis. Um pedido de rótulo do
    Codex foi recusado uma vez e a nova tentativa funcionou. Um rótulo do Claude contou um
    agradecimento como correção; a instrução foi corrigida e, nas passadas seguintes, isso não se
    repetiu.
- Não foi visto com conta real: o agente perguntar antes de uma exceção; três ou mais trabalhos de
  uma mesma família; duas lembranças que discordam, com a mais nova prevalecendo; uma exceção já
  feita e, numa sessão nova, o pedido normal; um rótulo errado diante de um agente; um trabalho que
  deu errado ou foi recusado; a abertura dos trechos originais a partir da lembrança; o aviso numa
  conversa que segue na mesma sessão, depois de uma troca de provedor ou numa sessão antiga do
  Codex, que recebe a memória pela ponte; o mesmo trabalho feito em semanas diferentes, reunido num
  grupo só; e o exercício do owner pela tela do app, que só rodou inteiro com imitações de provedor.
  Copilot e Gemini só foram exercitados sem conta real, e o Grok nem com imitação. O ganho das
  lembranças em trabalho de escritório em português segue `OPEN` e é medido na campanha 1.
- Fica em aberto, com o owner
  ([PRODUCT-CHANGE.md](PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos)):
  - O brief diz do índice no caderno: "É esse índice que faz o agente procurar". Com contas reais
    o índice sozinho não fez. O que fez foi o aviso antes da mensagem, que o brief não previa. Ele
    está ligado; confirmar ou trocar é do owner.
  - O exercício do brief diz que, diante do outro público, o agente "pergunta antes de aplicar o
    mesmo formato"; o comportamento do brief diz "pergunta ou adapta". A orientação manda dizer o
    que difere e perguntar, salvo quando a pessoa já disse como fazer. Na prática os agentes
    adaptaram sem perguntar. Decidir se o agente deve sempre perguntar.
  - Depois de sessão perdida ou troca de provedor, o aviso fica antes da transcrição, longe do
    pedido. Com a sessão perdida, o Claude não abriu a lembrança em 3 de 3 rodadas e o Codex abriu
    em 3 de 3; a troca não foi rodada com conta real nesta fase. A causa não está provada. Mover
    o aviso mexe no que é lido de volta do histórico do provedor e pede uma fatia.
  - O aviso compara palavras e só lê o começo de uma mensagem longa: as 32 primeiras palavras
    diferentes, em até 2 mil caracteres. Um pedido que vem depois de algumas frases não ganha
    aviso. Ele também erra dos dois lados: "manda o relatório" não aponta um relatório que só foi
    feito, e "obrigada pelo relatório" pode apontar. Um agente cujo nome é uma palavra do trabalho
    ("Vendas") perde essa palavra na comparação. As listas de palavras e os limites são
    `ASSUMED`, para a campanha medir.
  - "Fiz como antes" diz o que o agente quis fazer; nada confere o resultado contra cada
    correção. Se a troca da frase teve parte no erro de ordem do Codex (3 de 3 certas antes, 2 de
    5 depois) não dá para saber com oito rodadas: `OPEN`.
  - Uma lembrança ou um rótulo errado ainda não pode ser corrigido nem apagado; isso é da fase 04.
    Um trabalho marcado "recusado" por engano deixa de ser oferecido para seguir.
  - Um valor antigo pode voltar dentro de uma lembrança, com a data dela. É a mesma questão do
    aviso de retomada e da regra 4, que espera a resposta do owner. Depois desta entrega o aviso
    ganhou uma marca, e a lembrança não: ver [Reparos](#reparos-das-fases-01-e-02-25122026), B.
  - O consolidador agora também envia ao provedor, com o agente ocioso, cada trabalho terminado
    para receber o rótulo: o pedido da pessoa, os nomes das ferramentas com um trecho do que
    receberam, o começo da resposta e o que ela disse em volta, sem o que as ferramentas
    devolveram. Isso se soma aos pontos abertos da fase 02 sobre o consolidador ligado por padrão
    e sobre fechar o pedido dele no Codex, construído depois
    ([Reparos](#reparos-das-fases-01-e-02-25122026), A).
  - Pontos de partida que o owner pode mudar: um trabalho é um pedido com dois ou mais usos de
    ferramenta; entram na lembrança as seis primeiras mensagens da pessoa em até quatro dias; um
    trabalho feito uma única vez já aparece na lista, embora o brief fale de processos que se
    repetem; "continue", depois de o agente anotar algo e esperar, pode pôr os passos num pedido
    mais antigo.
- O que a fase ensinou e pesa nas próximas: uma lista na frente do modelo não bastou, em 3 rodadas,
  para ele procurar, e dizer qual lembrança abrir funcionou, menos no Claude depois da sessão
  perdida; a escolha por palavras é barata e fica no computador, mas a busca por sentido volta à
  mesa na fase 05 se a campanha mostrar muitos avisos errados ou faltando; a pessoa precisa ver e
  corrigir as lembranças e os rótulos, o que é a fase 04; e um dado de teste ambíguo mede a leitura
  do modelo, não a memória.

## Reparos das fases 01 e 02 (25/12/2026)

- O que é: uma fatia de três reparos, no mesmo ramo e na mesma PR em rascunho
  (o último commit que muda código e testes é o `22a6247a7`). O resultado da fase 02 avisou o owner de que ela seria
  construída antes do merge, a não ser que ele decidisse outra coisa. Ele ainda não respondeu. Os três
  estão construídos sob esse padrão anunciado, não decididos, e ele pode reverter cada um.
- O que cada reparo faz agora:
  - **A. O pedido do consolidador no Codex é fechado.** Cada pedido, de notas ou de rótulos, roda numa
    pasta vazia só dele, apagada quando o pedido termina, e não em `~/OpenBot/Shared`. O modelo não tem
    sub-agente. Todos os servidores MCP declarados são desligados, qualquer que seja o nome, e o pedido
    só sai depois que o Codex diz, de cada um, que está desligado. Sem essa certeza, nada sai, nenhum
    token e nenhuma tentativa são contados e os trechos ficam para depois; o Bastion tenta de novo após
    cinco minutos ou mais. Abaixo do Codex 0.150.0 o consolidador fica como desligado para os agentes
    no Codex, e o que foi dito até a atualização não é enviado depois. A aba Context diz por que ele
    espera. Agentes em outros provedores seguem como antes.
  - **B. O aviso de retomada marca o pedido cuja nota já não vale.** Ao lado de um pedido citado, ou da
    resposta dela a uma pergunta do agente, o aviso diz quando uma nota feita daquela mensagem foi
    substituída, retirada ou venceu, com o número da nota. Se a mesma mensagem também traz o valor que
    vale agora, não há marca. A frase antiga continua citada.
  - **C. Os resultados de ferramenta anteriores à atualização entram no registro**, até onde cada
    provedor ainda entrega. Isso acontece em segundo plano, uma sessão por vez, sem pedido a modelo e
    sem mudar a conversa na tela. O agente os acha pela busca e os abre com data e origem. A linha da
    busca começa com `[recovered]`, ou `[recovered, approximate time]` quando a hora não é a da própria
    ferramenta. O aviso não os lista, e o consolidador, os rótulos e as lembranças não os usam. O Codex e
    o Claude são lidos sem abrir nada, também as sessões anteriores a uma troca de provedor. No Copilot,
    no Gemini e no Grok o Bastion só lê a conversa que já abriu para a tela ou para um turno, e não abre
    nenhuma para isso.
- Como foi conferido:
  - Testes automáticos de cada parte, em Node 22 e em Node 24, e os que dão um relógio à memória também
    com a data vinte anos à frente. A bateria inteira no fim da fatia, no commit `22a6247a7`: 4.889
    testes passam em Node 22 e em Node 24, com 4 pulados e 1 falha conhecida, que só existe porque o
    contêiner roda como root (`mailbox-store.test.ts`). O conjunto da memória com a data vinte anos à
    frente rodou antes, no `c2f69ec11`: 3.031 testes passam. Depois dele mudaram as quatro linhas do
    `99fd9327f`, uma condição no `22a6247a7` e um arquivo de teste; só esse arquivo rodou de novo assim
    (42 testes). Os três roteiros no app compilado, com o código final: 55, 75 e 131 conferências, todas passam. A CI: verde no
    `da68909e1`. No commit seguinte, que só muda documentos, o trabalho do macOS 26 falhou uma vez num
    teste novo da recuperação, que olhava cedo demais (abaixo). Com o teste corrigido e o conserto que
    veio dele, a CI ficou verde nos três trabalhos, no commit `22a6247a7`. Os dois trabalhos em macOS (15 e 26) rodam a conferência inteira do repositório,
    com a bateria toda; o do Windows roda só o lint, os tipos, um arquivo de teste e a montagem do
    aplicativo.
  - Quatro validadores independentes: um de A, um de B, um do núcleo de C e um das leituras por
    provedor. Três aceitaram com mudanças. O quarto aceitou o Claude, aceitou o Copilot com uma correção
    e recusou Gemini e Grok como estavam. As correções foram aplicadas como eles as ditaram. As de A e de
    B, sem nova leitura independente registrada.
  - As correções de C tiveram uma segunda leitura independente, em quatro partes. Duas foram aceitas: o
    Codex que responde sem turnos com o relógio que esteve atrasado, e as horas de quem não as dá. Uma foi
    aceita com mais uma correção, já aplicada: um agente que voltava, na mesma execução, a uma sessão
    anterior só era recuperado no próximo início. A quarta, os limites de espera, só curava parte do
    defeito, e foi trocada pela decisão de não abrir sessões (abaixo). Essa última mudança teve um
    validador próprio, que não escreveu nada dela. Ele a aceitou com um conserto pequeno, já aplicado com
    seis testes: uma sessão a que a pessoa voltava, e de que saía enquanto o turno que a abriu ainda rodava
    ou depois de o provedor recusar o turno, ficava sem ser lida naquela execução. O conserto
    é o que ele ditou, e não teve nova leitura independente. Lendo o código e contando
    nas imitações, ele conferiu que a recuperação não abre, não retoma, não carrega e não fecha sessão
    nesses três provedores. Com o kit e o programa reais do Copilot e um modelo de mentira, dez ordens de
    leitura e retomada, uma abertura que falha e uma parada no meio de uma abertura terminaram como antes
    da fatia, e os turnos levaram de 35 a 47 ms com leituras da recuperação em volta, contra 37 a 51 ms sem
    elas. Em rodadas sorteadas com as imitações (240 por versão do código no Gemini e Grok, 400 no
    Copilot), o código novo nunca teve duas aberturas da mesma sessão ao mesmo tempo; o de antes da fatia
    teve até 3 no Gemini e Grok e até 4 no Copilot.
  - Depois do registro, a CI ficou vermelha uma vez, no macOS 26, num commit que só muda documentos. Um
    teste novo da recuperação esperava "mais um estado" e comparava o último com `done`. O fim de um
    turno no Codex pede a recuperação um pouco depois de a entrega dizer que terminou. Esse pedido pode
    cair depois de o agente voltar ao outro provedor e antes de o turno seguinte abrir a sessão: não acha
    nada à mão e diz `later` de novo. O serviço não perde nada nessa ordem. Um validador próprio, que não
    escreveu o teste, pôs um pedido a mais em pontos escolhidos do caminho de volta, no Copilot, no Gemini e no
    Grok, com as imitações: os 21 casos terminaram num `done` só, com todas as ferramentas no registro e
    uma abertura. O teste passou a esperar o `done`, sem perder nenhuma conferência. Com dois
    atrasos postos de propósito, o teste antigo falhou em 24 de 24 execuções (8 em cada provedor), na mesma linha que na CI, e o novo
    passou em 24 de 24. Que a CI tenha encontrado exatamente essa ordem é inferência: o log dela só
    mostra o último estado.
  - Esse validador mostrou um defeito de verdade, que o agente do teste tinha levantado lendo o código.
    Uma leitura de uma sessão anterior que terminava em `later` marcava a sessão como já pedida, mesmo
    quando o agente tinha voltado a ela durante a leitura. Com uma mensagem esperando ali, a leitura
    pronta não é aproveitada. Se o agente saía de novo antes de um turno terminar ali, as ferramentas
    antigas ficavam fora do registro até ele voltar àquela sessão ou, só no Claude, até o
    provedor reconectar. Nada era apagado. Não era preciso um turno recusado: bastava a mensagem esperar
    numa fila pausada. Foi reproduzido de duas formas, com a leitura segurada de propósito: a fila
    pausada, com uma imitação do Claude, e um turno recusado, com o adaptador real do Claude e a leitura
    de arquivo do próprio kit. Medida à parte, essa leitura levou 20 ms para 4 MB e 616 ms para 172 MB:
    no Claude a janela é curta. No Copilot, no Gemini e no Grok a falha só foi vista lendo o código, e
    quanto a janela dura ali não foi medido. O conserto é uma
    condição, com um teste que, sem ela, espera até o limite de tempo e falha. Os dois são os que o validador ditou, e não
    tiveram nova leitura independente. Fica de fora o caso em que o agente volta e sai de novo com o
    turno que começou ali ainda rodando quando a leitura termina: esse agente já cai no defeito antigo de
    "Fora da fatia", abaixo.
  - Os comportamentos mais importantes que os validadores viram sem teste ganharam um, que falha quando o
    comportamento é tirado do código. Dois não puderam ser fixados assim: a segunda conferência que deixa
    de fora um agente em criação guiada, porque a primeira já o barra; e, na porta de teste, o zerar do
    contador de entradas plantadas, que ali já é sempre zero.
  - O que os validadores acharam e foi corrigido:
    - A: cada tentativa deixava uma sessão do Codex aberta e, com ela, uma cópia do servidor da pessoa
      rodando (13 tentativas, 13 processos). A marca de "Codex antigo demais" confiava no relógio: com
      ele adiantado, o consolidador calava até aquela data, ou o que foi dito sob o Codex antigo saía
      depois da atualização.
    - B: um pedido levava marca falsa quando a nota dele tinha sido substituída mais de uma vez. Um
      "sim" sozinho, cuja nota venceu, não levava marca.
    - C: no Gemini e no Grok nada era recuperado, e a sessão ficava marcada como pronta para sempre. O
      mesmo acontecia quando o Codex respondia sem turnos, e quando o relógio do computador tinha estado
      muito atrasado. No Copilot, um turno podia rodar sem as ferramentas do Bastion. A busca não dizia
      que uma entrada foi recuperada. Uma sessão anterior a que o agente voltava durante a leitura podia
      ficar marcada como já pedida sem as ferramentas dela no registro.
    - C, a espera de um turno: no Copilot, no Gemini e no Grok a recuperação abria a sessão anterior só para
      ler as ferramentas. Se a pessoa voltasse àquele provedor nesse momento, o turno dela podia esperar sem
      limite. O validador ditou limites, 5 segundos no Copilot e 30 nos outros dois. A segunda leitura e o
      agente que escrevia os testes mostraram que eles não bastavam. No Copilot, com o kit e o programa reais
      e um modelo de mentira, com a abertura travada de propósito, o turno seguia preso depois dos 5
      segundos, porque o kit abre uma sessão por vez, e um fechamento atrasado de propósito além disso encerrou a sessão do próprio turno. No Gemini e
      no Grok, com uma imitação do programa, uma abertura abandonada aos 30 segundos que acordava depois
      punha texto e comandos antigos na resposta ao vivo. Por isso toda abertura feita só para a recuperação
      foi tirada, e os dois limites com ela.
    - Dessas correções ficou o que protege o uso comum: as aberturas de uma mesma sessão correm uma de cada
      vez, no Copilot como no Gemini e no Grok; e, no Copilot, uma sessão aberta só para leitura nunca toma
      o lugar de uma com ferramentas. Em 400 rodadas sorteadas com uma imitação do Copilot, o código anterior
      perdeu ou trocou a sessão de um turno em 141, e o novo em nenhuma. Isso foi medido antes de a
      recuperação deixar de abrir sessões. É a única mudança da fatia fora dos três reparos: vale para o uso
      comum do Copilot, do Gemini e do Grok, e a falha que ela cura no Copilot é mais antiga que a fatia. O
      preço dela, visto só na leitura do código, é no Gemini e no Grok: uma abertura agora espera todas as
      que estão à frente, não só a primeira. No Copilot o kit já fazia isso.
  - Programas reais do Codex contra um modelo de mentira. Reparo A: 0.150.0, 0.177.4 e 0.180.0, com o
    pedido saindo sem sub-agente e sem servidor, e o 0.144.1 recusado sem nenhum pedido ao modelo; com um
    servidor de nome `corp.tools` ao lado de um comum, os dois ficaram desligados em 15 de 15 rodadas. A
    conferência levou de 70 a 181 ms nas rodadas que passaram. Nessas rodadas o pedido levava um texto de
    amostra: notas e rótulos saindo de um pedido fechado só foram vistos com imitações. Reparo C: uma sessão escrita e recuperada
    com o 0.144.1 devolveu 2 de 5 usos de ferramenta (a chamada MCP e a mudança de arquivo, sem
    comandos nem a ferramenta do roteiro), e com o 0.177.4 e o 0.180.0 os 5. Uma sessão escrita pelo
    0.160.0 devolveu tudo.
  - O programa do Copilot fixado pelo Bastion, com um modelo de mentira: as chamadas e os resultados do
    próprio Copilot voltaram iguais aos do registro ao vivo, sem nenhum pedido ao modelo. Isso rodou antes de
    a recuperação deixar de abrir sessões.
- **Não foi visto com conta real: nada desta fatia.** O computador do owner estava fora do ar em todas as vezes que foi conferido durante a fatia, e nada rodou nele. Claude,
  Gemini e Grok só foram exercitados com imitações, e o Claude também com arquivos de sessão feitos à mão.
  O que o `agy` (o programa do Gemini que o Bastion usa) e o Grok mandam de verdade não foi visto. Uma
  conversa inteira da configuração de conexões também não foi rodada num Codex real, só o começo dela.
  Nenhum modelo real recebeu a marca do reparo B, então não se sabe se ele a respeita; a marca de uma
  nota feita pelo consolidador só foi conferida lendo o código; e o aviso marcado não foi rodado no Grok, nem
  com imitação. Uma conta real pode listar um servidor do
  próprio Codex que não se desliga, e então o consolidador esperaria para sempre: é a primeira coisa a
  olhar no Codex do owner. As conversas sem agente (aba Threads) entram na
  recuperação pelo que se lê no código; nenhum teste de recuperação usa uma. Windows e macOS só pela CI, e no Windows ela roda um arquivo de teste só: da fatia, lá só rodou a comparação de versões do Codex. A pasta própria de cada pedido do consolidador, a conferência dos servidores, a marca do aviso e a recuperação nunca foram exercitadas em Windows.
- Limites conhecidos do reparo A:
  - Seguem abertos, e a lista não é completa: as configurações do Codex da própria pessoa e o
    `AGENTS.md` dela, `notify`, ganchos em que ela confiou e telemetria; um repositório Git confiado pelo
    Codex que contenha a pasta do perfil; um servidor acrescentado às configurações enquanto um pedido
    roda, se algo mandar o Codex reler as configurações. Um agente tem acesso ao disco e pode escrever na
    pasta do pedido antes de ele começar; nas rodadas vistas o Codex só lia configurações de um lugar em que
    confia, mas esse caso não foi testado. Sobram ao modelo algumas ferramentas do próprio Codex, que não
    rodam comando. Os turnos do próprio agente não mudaram.
  - O que foi dito depois da última olhada do consolidador e antes da atualização do Codex é enviado. A
    olhada pede cinco minutos de silêncio.
  - Um servidor que falha ao abrir, ou um Codex que não responde em 15 segundos, segura o consolidador de
    todos os agentes no Codex até a pessoa resolver.
  - Cada tentativa pode abrir de novo o servidor da pessoa que ficou ligado. O Codex o fecha sozinho: em
    até dois minutos no 0.177.4 e no 0.180.0, e depois de meia hora no 0.150.0.
  - Se o Bastion fecha no meio de um pedido, a pasta dele pode ficar até a próxima abertura.
  - Até o Codex conectar uma vez, a aba não diz nada da versão dele.
  - Se a pessoa restaura um backup de antes das marcas de "Codex antigo demais", o que foi dito sob o Codex
    antigo pode ser enviado. Lido no código; ninguém testou.
- Limites conhecidos do reparo B:
  - A marca só nasce da ligação entre a nota e a mensagem. Um valor que nunca virou nota, ou repetido em
    outra mensagem, fica sem marca. O aviso diz, quando há uma marca, que a falta dela não prova nada.
  - A última resposta do agente e os resultados de ferramenta citados no aviso não são marcados, nem as
    lembranças de trabalhos.
  - Num aviso já cheio, as marcas tiram lugar de outras linhas: as ações listadas caíram de 6 para 4 com uma
    nota por mensagem, e de 4 para 1 com três. O teto de 4.800 caracteres não é absoluto: com valores
    extremos inventados o aviso chegou a 5.012; com os nomes reais de provedor o pior caso foi 4.793.
- Limites conhecidos do reparo C:
  - Codex: sessões escritas pelo 0.150.0 ou anterior não devolvem o que os comandos imprimiram, nem o uso
    das ferramentas do próprio Bastion, seja qual for a versão que as lê; as escritas entre o 0.151.0 e o
    0.155.0 não foram confirmadas pelo validador. O 0.177.4 e o 0.180.0 cortam o meio de uma saída longa,
    em 65.536 caracteres.
  - Codex: se o banco de histórico dele não tem a sessão, a resposta vem sem turnos e sem erro até a
    sessão ser retomada. A sessão atual é lida de novo no fim do turno seguinte. Uma sessão anterior
    assim é pedida uma vez por conexão e pode nunca devolver nada. Um banco presente mas incompleto
    passaria sem ser notado.
  - Codex: conta a versão que começou a sessão. Sessões começadas no 0.144.1 e no 0.150.0, continuadas no
    0.177.4 e no 0.180.0, não devolveram nem os comandos dos turnos novos. Buscas na web e o que um sub-agente
    fez por dentro também não voltam.
  - Uma sessão que o provedor não tem mais, ou que dá erro, é tentada três vezes, uma por conexão, e depois
    não é mais pedida.
  - Uma sessão perdida e trocada por outra no mesmo provedor não é recuperada. O Bastion esquece a sessão
    que não conseguiu retomar, e a recuperação só conhece a sessão atual do agente e a última dele em cada
    outro provedor.
  - Uma leitura grande pesa: uma sessão do Codex com resposta de 118 MB levou 8,2 segundos e parou o processo
    principal por 0,4 segundo. Ninguém mediu um turno real durante uma leitura dessas.
  - Depois de reiniciar o Bastion, uma entrada recuperada com hora recente pode atrasar o consolidador em até
    cinco minutos.
  - Claude: nada de antes de uma compactação volta. Uma ferramenta que falhou sozinha no mesmo lote de uma
    interrompida perde o resultado e fica só com a chamada. Uma ferramenta interrompida é reconhecida pelas
    palavras do aviso do próprio Claude Code; com outras palavras, o resultado fica como erro.
  - Gemini e Grok: não há horas, então todas são aproximadas. As chamadas de um sub-agente não podem ser
    separadas. Um turno ao vivo que o controle do Bastion não reconhece pode ser gravado duas vezes. Uma
    pergunta feita por uma ferramenta de nome desconhecido fica com a resposta, como já acontece ao vivo.
  - Copilot, Gemini e Grok: uma sessão só é lida depois que a conversa foi aberta na tela ou por um turno.
    Se o turno que a abre já pede o dado antigo, ele ainda não está no registro.
  - Copilot, Gemini e Grok: **os resultados antigos de uma conversa anterior ficam de fora até o agente
    voltar a ela.** Se ele foi movido para outro provedor e não volta, nunca entram, a não ser que a
    sessão já tenha sido aberta e lida antes da troca. Se ele volta e sai de novo sem nenhum turno nem leitura,
    a sessão só é pedida outra vez quando o provedor reconectar ou o agente voltar a ela.
  - Gemini e Grok: o que a abertura repete fica guardado por dez minutos. Pela leitura do código, se quem
    abriu foi um turno que passa disso, os resultados só voltam quando a sessão for aberta de novo, por
    exemplo depois de reiniciar o Bastion. Um agente cujo primeiro turno de cada execução passa dos dez
    minutos nunca é recuperado assim; abrir a conversa dele com ele parado resolve. Um programa que não
    repete nada ao abrir não devolve nada.
  - No Copilot, depois de uma queda brusca do programa, o último turno não estava na sessão guardada.
  - Uma leitura do Claude, do Copilot, do Gemini ou do Grok que não termina é abandonada em dois minutos,
    não cancelada.
  - Relógio errado, dois casos raros que ficam. Se o relógio do computador esteve atrasado, as ferramentas do
    último turno antigo ficam de fora quando esse turno não tem resposta importada. E, no Claude, uma
    ferramenta do próprio Bastion pode entrar duas vezes, quando houve uma compactação e uma mensagem
    importada tem data à frente do relógio (o caso testado usou 20 horas).
  - Não há teto de tamanho. Cinco mil resultados de 20 mil caracteres ocuparam entre 125 e 156 MB, mais
    da metade dos 200 MB acima dos quais a cópia automática deixa a memória de fora. No Codex, uma
    resposta muito grande (por extrapolação, acima de uns 430 MB) passaria do limite de 30 segundos e a
    sessão ficaria sem ser recuperada depois de três tentativas.
  - Saídas grandes do Claude e do Copilot voltam como o começo do texto e o caminho de um arquivo, que o
    Bastion não lê. Nada na tela diz quanto voltou.
- Suposições do desenvolvimento, que o owner pode mudar: Codex 0.150.0 como mínimo do consolidador; um
  pedido que não pode ser fechado espera e não perde nada; a criação guiada e a configuração de
  conexões recebem só as partes que não lhes custam nada; a marca vem só da ligação entre a nota e a
  mensagem, nunca de comparar palavras; a recuperação lê só o que cada provedor entrega pela interface
  pública dele, nunca os arquivos do Codex, e existe para os quatro tipos de provedor; a linha da busca
  diz que a entrada foi recuperada; no Copilot, no Gemini e no Grok a recuperação não abre sessão nenhuma;
  uma leitura que não termina é abandonada em dois minutos; um compromisso já cumprido não gera marca no
  aviso; as aberturas de uma mesma sessão correm uma de cada vez no Copilot, no Gemini e no Grok.
- Fica em aberto, com o owner
  ([PRODUCT-CHANGE.md](PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos)):
  - Se os três reparos ficam como estão.
  - Se a marca basta para a regra 4, ou se a frase antiga deve sair do aviso; e se as lembranças de
    trabalhos, que também podem trazer um valor antigo, devem receber algo parecido.
  - Se o Bastion deve ler os arquivos de sessão do próprio Codex, para trazer os comandos das sessões
    escritas pelo 0.150.0 ou anterior. É um acesso novo, a um formato privado.
  - Se, mais tarde, o Bastion deve abrir em segundo plano uma conversa anterior no Copilot, no Gemini ou no
    Grok para trazer as ferramentas dela. Hoje não abre: uma abertura dessas pode prender um turno da pessoa,
    encerrar a sessão dele ou pôr texto antigo na resposta, e nenhum Gemini ou Grok real foi visto
    aceitá-la sem efeito colateral.
  - Se é aceitável que a recuperação copie texto privado antigo, como uma senha que um comando imprimiu,
    para o registro e os backups, e que possa acabar com as cópias automáticas pelo tamanho. Um item
    sozinho só pode ser apagado a partir da fase 04.
  - Se algo do que ainda alcança o pedido fechado deve ser fechado também.
  - Se o defeito antigo do agente movido durante um turno ("Fora da fatia", abaixo) ganha um conserto,
    e onde. A sugestão do validador é tratá-lo à parte destes reparos.
  - Continuam esperando, e esta fatia não os toca: o consolidador ligado por padrão, a frase do Product
    Change sobre quando um trecho sai do computador, a ordem entre a campanha e o merge, e o merge.
- Fora da fatia, e mais antigo que ela: um agente movido para outro provedor enquanto um turno dele roda
  fica com a entrega presa em `running`, e as mensagens seguintes esperam. Na troca, o Bastion
  deixa de ligar aquela conversa ao agente, e o aviso de que o turno terminou é ignorado. O validador da correção do teste mostrou isso com as
  imitações do Copilot e do Gemini: cinco segundos depois de o turno terminar, a entrega seguia `running`
  e a mensagem seguinte, já no Codex, seguia na fila. A linha que faz isso já está na `main`
  e é anterior a esta evolução (na forma atual, de 14/12/2026). Que o defeito seja tão antigo quanto ela
  é inferência: ninguém rodou o caso numa versão anterior à fatia. Na tela, a escolha de modelo fica desligada enquanto o agente trabalha, então, pela
  leitura do código, a pessoa só chega a isso se trocar no instante em que o turno começa, antes de a
  tela mostrar que ele trabalha; o serviço não tem trava própria. Ninguém conferiu se Parar ou
  reiniciar o Bastion desfaz. O validador da decisão de não abrir sessões tinha visto algo próximo com as
  imitações do Gemini e do Grok, e ninguém conferiu se é o mesmo defeito: trocando de provedor no mesmo passo em que um turno começa, o id do turno antigo
  pode ficar como turno em andamento da conversa nova. Nada disso foi consertado aqui.

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Registro local sem teto, com chamadas e resultados de ferramenta, levando o histórico atual | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md); os resultados anteriores à atualização, até onde cada provedor entrega e o Bastion lê sem abrir uma conversa, nos [reparos](#reparos-das-fases-01-e-02-25122026) (ponto aberto do owner) |
| Busca pelo agente: buscar, abrir um trecho e ver a linha do tempo, nos quatro provedores | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Relógio: data e hora locais em cada turno | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Compromissos com data: o agente fica sabendo do que vence | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Aviso de retomada com o estado do trabalho e as ações executadas | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Perceber a compactação em Claude e Copilot | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Inferir a compactação nos agentes ACP pela queda de tokens | ASSUMED | [02](progression/o-agente-retoma-sozinho.md) |
| Caderno sempre presente, com fonte literal e vigência | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Valor substituído, retirado ou vencido filtrado antes de chegar ao modelo | DECIDED | [02](progression/o-agente-retoma-sozinho.md), [04](progression/a-pessoa-ve-corrige-e-apaga.md); o aviso de retomada marca a frase antiga e não a filtra ([reparos](#reparos-das-fases-01-e-02-25122026)) |
| Só a fala da pessoa cria decisão | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Consolidador fora do turno, com orçamento diário e custo à vista | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Troca de provedor levando caderno, aviso de retomada e busca | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Lembranças de processos montadas por programa, com rótulo pelo consolidador | DECIDED | [03](progression/o-agente-lembra-como-fez.md) |
| Índice de processos no caderno | DECIDED | [03](progression/o-agente-lembra-como-fez.md) |
| Tamanhos: caderno e lembrança perto de 1,5 mil tokens, até três lembranças por família | ASSUMED | [02](progression/o-agente-retoma-sozinho.md), [03](progression/o-agente-lembra-como-fez.md) |
| Ganho das lembranças em trabalho de escritório em português | OPEN | [03](progression/o-agente-lembra-como-fez.md); medido na campanha 1 |
| Seção de memória na aba Context: ver, corrigir, retirar e apagar | DECIDED | [04](progression/a-pessoa-ve-corrige-e-apaga.md) |
| Apagar em cascata, sem reexposição | DECIDED | [04](progression/a-pessoa-ve-corrige-e-apaga.md) |
| Custo por turno e tempo de resposta estáveis com histórico longo | DECIDED | [05](progression/um-ano-ao-custo-de-uma-semana.md) |
| Episódios e perguntas sobre períodos | DECIDED | [05](progression/um-ano-ao-custo-de-uma-semana.md) |
| Investigador auxiliar para perguntas históricas difíceis | OPEN | [05](progression/um-ano-ao-custo-de-uma-semana.md); só se o teste pedir |
| Escopo pessoal com promoção explícita | DECIDED | [06](progression/o-que-vale-para-todos-os-agentes.md) |
| Porta de teste e braços de comparação por configuração | DECIDED | acompanha a [01](progression/nada-se-perde-e-o-agente-procura.md) como trabalho de desenvolvimento; não é recurso do produto |
| Autorização com prazo e uso único | EXCLUDED | fora — é controle de ação, não memória |
| Skill destilada, aprovada e versionada | EXCLUDED | fora — evolução `aprendizado-de-skills` |
| Embeddings e modelo local embutido | EXCLUDED | fora — só voltam se a busca de texto falhar em paráfrase |
| Siesta, Hindsight, Mem0 e Zep embarcados, e o código de regras do piloto | EXCLUDED | fora — decisão da issue #27, confirmada |
| Seletor de estratégia de memória visível para a pessoa | EXCLUDED | fora — as PRs #5 e #8 do piloto ficam como arquivo |
| Memória de projeto compartilhada num chat em grupo | EXCLUDED | fora — evolução de chat em grupo |

## Ordem e interações

- A fase 01 vem primeiro porque tudo o mais é derivado do registro, e porque ela sozinha já acaba
  com o corte do histórico e deixa o agente recuperar o que a compactação apagou.
- A fase 02 depende do registro para montar o aviso de retomada e conferir a fonte de cada nota.
- A fase 03 depende das chamadas de ferramenta guardadas na 01 e do consolidador da 02 para o
  rótulo.
- As fases 01 a 03 formam a primeira entrega. O owner decidiu construí-las em sequência num ramo
  só, com uma PR em rascunho, em vez de uma PR por fase.
- A avaliação é do Codex e não é fase nem portão deste mapa. A campanha 1 roda com as fases 01 a 03
  implementadas e a campanha 2 com as fases 04 e 05. O owner decide com os relatórios o que fica, o
  que encolhe e o que sai. O desenho está em
  [studies/plano-de-teste.md](studies/plano-de-teste.md).
- A fase 04 vem antes da 05 porque a pessoa precisa poder corrigir e apagar antes de o histórico
  crescer por meses.
- A fase 06 é a mais revisável. Ela só faz sentido depois que a memória de um agente provar valor.
