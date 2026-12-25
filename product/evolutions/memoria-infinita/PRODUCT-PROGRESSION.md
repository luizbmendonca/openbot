---
schema_version: "product-progression/1"
product_id: "bastion"
status: "in_development"
updated_at: "2026-12-25T15:12:00Z"
---

# Product Progression — Memória infinita

> **Próximo alvo:** nenhum selecionado.
>
> As três fases que o owner mandou construir em 19/12/2026 estão entregues no ramo
> `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `613408034`): a 01 em 24/12/2026, a 02
> e a 03 em 25/12/2026. O merge não foi autorizado e nada chegou à `main`. A linha voltou a
> `in_development` em 25/12/2026 para três reparos das fases 01 e 02, que o resultado da fase 02
> devolvido ao owner anunciou como a fatia de antes do merge, a não ser que ele decida outra coisa:
> fechar o pedido do consolidador no Codex, marcar no aviso de retomada o pedido cuja nota já não
> vale e recuperar os resultados de ferramenta anteriores à atualização. As três fases seguem
> `delivered`, e o owner pode mudar ou parar a fatia. No plano aprovado, o que vem depois das três
> fases é a campanha 1 do teste, com o Codex, que não é fase deste mapa: o pedido está escrito em
> [studies/plano-de-teste.md](studies/plano-de-teste.md) e ainda não foi enviado. A ordem entre a
> campanha e os reparos segue com o owner. A fase seguinte no mapa é
> [A pessoa vê, corrige e apaga](progression/a-pessoa-ve-corrige-e-apaga.md): segue `planned`, como
> a 05 e a 06, e nenhuma começa sem o owner pedir. Os resultados das três fases, com o que fica em
> aberto e o que cabe ao owner decidir, estão abaixo. As outras evoluções têm lifecycle e alvo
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
  "Capacidades e consequências" do mesmo documento.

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
  - No Claude, a mensagem que encontra a sessão recusada pelo provedor falha, e a pessoa reenvia.
  - O consolidador envia trechos da conversa ao provedor com o agente ocioso, e no Codex o pedido
    dele ainda tem a ferramenta de sub-agente, cujo consumo não entra no limite nem na tela. O
    Product Change diz que um trecho só sai "quando o agente o usa numa conversa com o provedor" e
    chama a geração avulsa de "sem ferramentas". As duas frases esperam a decisão do owner para
    serem corrigidas.
  - Antes do merge, recomendado: fechar em código o pedido do consolidador no Codex (pasta própria
    em vez de `~/OpenBot/Shared`, sem ferramenta de sub-agente onde a versão aceita, versão mínima
    do Codex), junto com a recuperação dos resultados de ferramenta anteriores à atualização. Até
    lá, `PRIVACY.md` diz o que foi visto e que a lista não é completa.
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
    aviso de retomada e da regra 4, que espera a resposta do owner.
  - O consolidador agora também envia ao provedor, com o agente ocioso, cada trabalho terminado
    para receber o rótulo: o pedido da pessoa, os nomes das ferramentas com um trecho do que
    receberam, o começo da resposta e o que ela disse em volta, sem o que as ferramentas
    devolveram. Isso se soma aos pontos abertos da fase 02 sobre o consolidador ligado por padrão
    e sobre fechar o pedido dele no Codex.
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

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Registro local sem teto, com chamadas e resultados de ferramenta, levando o histórico atual | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Busca pelo agente: buscar, abrir um trecho e ver a linha do tempo, nos quatro provedores | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Relógio: data e hora locais em cada turno | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Compromissos com data: o agente fica sabendo do que vence | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Aviso de retomada com o estado do trabalho e as ações executadas | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Perceber a compactação em Claude e Copilot | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Inferir a compactação nos agentes ACP pela queda de tokens | ASSUMED | [02](progression/o-agente-retoma-sozinho.md) |
| Caderno sempre presente, com fonte literal e vigência | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Valor substituído, retirado ou vencido filtrado antes de chegar ao modelo | DECIDED | [02](progression/o-agente-retoma-sozinho.md), [04](progression/a-pessoa-ve-corrige-e-apaga.md) |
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
