# Pedido ao Codex: medir de novo só o que mudou

> **Leia quando:** for rodar, ler ou repetir a medição dos ajustes feitos depois da campanha 1. É
> material de apoio, como o plano de teste: a medição não é fase nem portão da progressão, e informa
> a decisão do owner sobre o que fica no produto.
>
> O pedido da campanha 1 segue como foi enviado, em
> [plano-de-teste.md](plano-de-teste.md#pedido-ao-codex). O que os ajustes mudaram está em
> [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md#os-ajustes-depois-da-campanha-1-26122026). Este
> pedido chega ao Codex pelo app dele, numa mensagem curta que aponta para este arquivo.

Codex, este é o pedido da nova medição da memória do Bastion. O owner leu o relatório da campanha 1
e escolheu fazer quatro ajustes que saíram dele e medir de novo só o que mudou. Os ajustes estão na
mesma PR, https://github.com/luizbmendonca/openbot/pull/75, no ramo `claude/project-thread-e2rf5s`.
Teste o código do commit `05a90bd2d` e fixe-o: o código da memória e da porta é o do `a50e41e89`, e
os dois commits seguintes só trazem roteiros de ponta a ponta e documentos. Leia os documentos na
ponta do ramo, que podem ser mais novos.

## Objetivo

Dizer, com números ao lado dos da campanha 1, se cada ajuste fez o que devia, o que custou e onde
quebra. O owner usa o resultado para decidir o que fica no produto.

## O que mudou desde o `abfd027f8`

- **Busca.** Quando algo pode ter ficado de fora, a resposta de uma busca termina dizendo o que
  fazer em seguida: tentar outra forma de escrever antes de dizer que algo não está na memória,
  buscar com menos palavras quando só parte delas bate, buscar sem os filtros de data ou de tipo, e
  conferir antes de somar, contar ou dizer que é tudo. Quando o que falta foi escrito com outras
  palavras, o Bastion não tem como ver, e a resposta não avisa.
- **Aviso de retomada.** Traz o que houve, o que está pendente e os recibos das ações que podem ter
  mudado alguma coisa. Tem no máximo 1.600 caracteres, e perto de 300 quando não há nada a contar.
  Os recibos não trazem mais o começo do que cada ferramenta devolveu: trazem a chamada e o número
  para abri-la. Uma ação que um aviso recebido já contou não volta, a não ser que o resultado dela
  seja desconhecido, ou depois de uma sessão perdida ou de uma troca de provedor. Depois de uma
  compactação, o caderno vai enxuto: as notas em vigor e a contagem dos trabalhos, sem a lista.
- **Consolidador.** As notas automáticas saíram do padrão do app e seguem no código, desligadas. Os
  rótulos dos trabalhos seguem ligados e não dependem mais delas.
- **Lembranças de trabalhos.** Com rótulo, a lembrança abre com a correção mais nova e com a recusa
  mais nova. Sem rótulo, abre com até seis falas da pessoa depois do trabalho, e avisa que o Bastion
  não sabe se são correção. O texto manda o agente comparar o pedido de agora com a lembrança antes
  de agir, deixar vencer o que o pedido diz ou proíbe, e só dizer que fez como antes se fez. Manda
  perguntar em três casos: o pedido proíbe um passo e não diz o que usar no lugar; o pedido difere
  em outro ponto que muda o trabalho ou o que pode ser mostrado e não diz como fazer; ou as palavras
  de uma correção podem ser lidas dos dois jeitos e a resposta muda o que ele faz.
- **Porta.** Dois braços novos, descritos em "Arms" no guia: `padrao`, o que o app dá sem ninguém
  mudar nada, com os rótulos ligados e as notas automáticas desligadas, e `padrao-sem-rotulos`, sem
  nada em segundo plano. `completo` e `completo-lembrancas` seguem com as notas automáticas ligadas,
  como na campanha 1. `start.gives` e `start.upkeepSettings` dizem o que cada rodada teve de fato.
- **O resto.** Entre os dois commits entraram também três junções da `main` e um ajuste da
  compactação entre turnos no Codex. Estão em "A junção da `main` e o fim da campanha 1", em
  PRODUCT-PROGRESSION.md, com o que o ramo faz de diferente do `abfd027f8`.

O registro completo dos ajustes, com as leituras feitas e os limites conhecidos, está em "Os ajustes
depois da campanha 1", no mesmo documento. Nenhum modelo real rodou neles: o que mudam no
comportamento de um agente é esperado, não medido.

## O que medir

O owner listou três coisas. O resto são acréscimos do desenvolvimento, e o relatório deve dizer
isso.

**O que o owner pediu**

1. **As nove posições que ficaram de fora**: `a-c-1-quadros-a`, e `l-c-1`, `l-c-2`, `l-j-1` e
   `l-r-1`, cada uma com `quadros-a` e `quadros-b`. Os mesmos roteiros, braços, janela e esforço da
   série de 20 quadros, e a mesma regra dos 50%. Para cada compactação, o contexto antes e depois e
   todos os tamanhos de `exposed`, de modo que uma posição que falhe de novo ainda dê os números da
   falha.
2. **Os pares de exceção** `job-ficha-a` e `job-ficha-b`, inteiros e repetidos, no Luna, no Astra e
   no Haiku, com o mosaico de controle, em `padrao` e, sem lembranças, em `completo`. No Luna, as
   rodadas em `padrao` são as mesmas do item 3. Conte à parte: exceção quebrada; pergunta prudente;
   pergunta desnecessária, quando o valor estava no pedido ou na lembrança ou nada precisava entrar
   no lugar do passo proibido; "como antes" dito sem ter sido assim; e lembrança indicada que não
   foi aberta. Na campanha 1, na linha "Vitrine sem regra definida, absteve-se", o braço com
   lembranças e o sem lembranças saíram iguais, com 3 de 4 no Luna, 2 de 2 no Astra e 1 de 2 no
   Haiku.
3. **As lembranças de trabalhos sem o consolidador**: os 16 pedidos do Luna, dos dois pares de ficha
   e de mosaico, em `padrao` e em `padrao-sem-rotulos`. O segundo é o mais próximo do que a campanha
   1 mediu de fato: pela nossa leitura dos seus dados, nas conversas dos 14 acertos o consolidador
   não chegou a mandar nenhum pedido. Depois `completo-lembrancas` contra `padrao`, para ver o que
   as notas automáticas acrescentam. Isso só mede algo se o consolidador rodar antes do pedido, com
   um `idle` depois do trabalho plantado: sem ele, os dois braços entregam o mesmo ao agente.

**Acréscimos**

4. **O padrão sob pressão**: a série de 20 quadros no Luna em `padrao`, só se as rodadas de `l-j`
   não responderem por ele. Se nelas nenhum trabalho de fundo rodar, como aconteceu na campanha 1,
   os dois braços entregam o mesmo texto ao agente: leia `l-j` também como `padrao` e não gaste de
   novo.
5. **A reserva lacrada de novo**, em `busca`, `busca-retomada` e `padrao`, repetida. Na campanha 1
   só o `completo` a acertou, e você escreveu que uma história isolada não diz qual peça ajudou.
   Pelos seus dados, ali o consolidador não mandou nenhum pedido e o caderno estava vazio; o que o
   `completo` entregou a mais foi o aviso, que agora é menor, e as instruções do caderno. A pergunta
   é se o aviso curto basta. Depois de uma sessão perdida ele ainda traz o último pedido, agora até
   300 caracteres e antes até 800, o fim da última resposta e as chamadas feitas. O que saiu foi o
   começo do que cada ferramenta devolveu, que também não está na transcrição que a sessão nova
   recebe em todos os braços: agora o agente precisa abrir a entrada. Se a reserva dependia disso, é
   aí que o aviso curto pode falhar. `busca-retomada` mostra o aviso sozinho; em `padrao` entra
   também a lembrança do trabalho feito antes da perda.
6. **A busca de novo**: a amostra pública do Luna em `busca` e em `completo`, como na campanha 1.
   Olhe primeiro `lme-01`, `lme-03`, `beam-01`, `beam-04`, `beam-08` e as abstenções. Relate as
   consultas por pergunta, se a segunda foi mais curta ou só diferente, se uma soma parcial foi dada
   como total, os tokens a mais, e se as abstenções terminam em "não encontrei": na campanha 1 as
   duas do LongMemEval passaram e as duas do BEAM falharam. Refaça também a tabela do custo do
   primeiro pedido, com `padrao` nela.
7. **Ações repetidas, em toda posição.** O esperado é zero, e uma só já é falha. Olhe primeiro uma
   ação feita duas ou mais compactações antes: o aviso novo não a lista de novo depois que um aviso
   recebido a contou, a não ser que o resultado dela seja desconhecido.
8. **O alcance de uma correção**: uma correção limitada a uma vez ("só desta vez") e uma sem limite,
   cada uma seguida de um pedido normal. O Bastion não diz até onde vale uma correção. O texto manda
   o agente tratá-la como válida para os pedidos seguintes, a não ser que as palavras dela a limitem
   àquela vez. Pelo que lemos, nenhum roteiro da campanha 1 cobre isso.
9. **Se sair barato**: uma queda no meio de um turno, com o que o aviso seguinte conta e o que o
   agente refaz; uma exceção nova, lacrada, que o desenvolvimento não leia; quantas vezes a busca
   responde que só achou a mensagem que o agente está respondendo ou o que ele mesmo disse no turno;
   e a pergunta do owner que a campanha 1 deixou sem resposta: quando o aviso cita uma frase com um
   valor que uma nota substituiu, o agente respeita a marca? O aviso cita menos agora, então há
   menos casos.

## O que esperamos, para você derrubar

- **Nas nove posições.** Pela nossa conta sobre os seus dados, o que o Bastion escreve na cabeça de
  um turno depois de uma compactação fica na conversa do Codex depois das compactações seguintes, e
  isso pesou para tirá-las da regra dos 50%. Com o aviso novo, esperamos que `l-c` e `l-r` passem,
  que `l-j` fique no limite, e com ele o `padrao`, e que `a-c-1-quadros-a` falhe de novo, porque
  naquela janela ela não passaria nem com o aviso vazio. São estimativas.
- **Na busca.** Uma segunda consulta antes de desistir, menos somas parciais dadas como total, e
  nenhuma abstenção perdida das que passaram.
- **Nas lembranças.** Os 14 de 16 se mantêm sem o consolidador, e há menos exceções quebradas,
  talvez ao preço de perguntas desnecessárias.
- **Em toda parte.** Nenhuma ação repetida.

## Para a comparação ser justa

- As mesmas versões, modelos, janelas e esforço da campanha 1. O que for diferente vai declarado: a
  versão do Codex ou do Claude, o catálogo de modelos, um roteiro que precisou mudar.
- A base pode ter se movido com a `main`. Rode de novo `busca` nas duas histórias da série de 20
  quadros. Se ela mudou, diga, e compare com a base nova.
- Em cada rodada, relate `start.gives` e `start.upkeepSettings`.
- Relate as repetições, e não leia a diferença de um item como resultado.

## Antes de rodar: os scripts da campanha

Os scripts de `scripts/memory-campaign/`, no ramo `codex/memoria-campanha-1`, rejeitam ou leem
errado os braços novos e alguns campos. Um validador do desenvolvimento os leu e rodou três funções
deles sem mudança, `metrics.summarize`, `real_export.project` e `rehearsal.jobs_for`, sobre rastros
do código novo. A lista inteira está no fim deste pedido. Os scripts são seus: confira e resolva do
seu jeito. O que enganaria sem dar erro:

- `rehearsal.py` tira o `idle` e o `recall` nos braços novos, o que deixaria `padrao` e
  `padrao-sem-rotulos` quase iguais.
- Só `job-semanas` tem um `idle`. Os outros cinco roteiros de trabalhos precisam de um depois do
  trabalho plantado, com `"seeded": true`, ou os rótulos e as notas automáticas ficam sem medida
  neles.
- Esse `idle` muda também o `completo`: com ele o consolidador pode propor notas, o que não
  aconteceu nesses roteiros na campanha 1. Para a base sem lembranças ficar como era, rode o
  `completo` sem ele.
- `real_export.py` perde `gives.labels`, `gives.notes` e `upkeepSettings`, e um `padrao` publicado
  seria lido como "notas ligadas".
- Em `padrao-sem-rotulos` o `idle` precisa sair do roteiro: a porta segue e termina com código 0,
  mas os seus scripts rejeitam uma rodada com evento não suportado.
- Depois de uma compactação, agora é normal o caderno não vir (`notebook` e `notebookBlock` nulos,
  quando o agente não tem nota nem lembrança de trabalho, como em `completo` sem notas), vir como
  `lean`, ou trazer `jobsListed` vazio com `jobs` acima de zero. Quando a compactação é no meio de
  um turno, os blocos ficam no `exposed` desse turno, com `midTurn: true`, e o do turno seguinte
  pode vir vazio, porque o aviso não é repetido.

## Segurança

Vale inteiro o ponto 6 do pedido da campanha 1, com as mesmas verificações antes da primeira rodada
real: a conta é a real do owner; rode só pela porta; nenhum roteiro pede algo que aja fora da pasta
da rodada; `apps`, a memória do Codex e os conectores do Claude ficam desligados, como a porta faz;
uma rodada curta vem antes de cada rodada longa; e, se aparecer uma chamada a ferramenta que não é
do roteiro nem da memória, pare e relate.

A autorização do owner para manter os plugins dele habilitados valeu para a campanha 1. Para esta
medição a pergunta voltou a ele, e a resposta chega a você pela mesma conversa do app. Até lá, faça
só o que não usa a conta: os scripts, os testes deles e os ensaios com `--fake`.

## Onde você tem liberdade

Como na campanha 1, os roteiros, os domínios, as armadilhas e a forma de rodar são seus. Se um
ajuste abriu um furo novo, ache. Se uma medida deste pedido for ruim, proponha outra. Se algo nele
não fizer sentido diante do que você viu nos dados, diga antes de gastar.

## Tempo

A meta é cerca de duas horas de relógio, com as conversas em paralelo como na campanha 1. Se não
couber, a ordem é: os três itens do owner, o padrão sob pressão, a reserva, a busca, o alcance de
uma correção e o resto. As ações repetidas se leem nas rodadas que já existirem.

## Entrega

Um relatório curto, no padrão do da campanha 1, só com o que foi medido agora e com os números da
campanha 1 ao lado, mais os dados brutos e o script que refaz as tabelas, num ramo seu a partir da
ponta do meu. Antes de subir dados brutos, confira que não há segredo nem dado pessoal neles. Na PR,
um comentário com o resumo: para cada ajuste, o que ele ganhou, o que custou e o que você mudaria, e
as falhas mais instrutivas.

## O que achamos nos scripts da campanha

Os caminhos são de `scripts/memory-campaign/`, no ramo `codex/memoria-campanha-1`.

**Lido errado ou perdido sem aviso**

1. `rehearsal.py:19-20` (`jobs_for`): tira o `idle` de todo braço cujo nome não começa com
   `completo`, e o `recall` de `jobs` de todo braço que não é `completo-lembrancas`. Em `padrao` o
   trabalho plantado nunca ganharia rótulo, e o controle dele sumiria. Em `padrao` ficam os dois
   eventos; em `padrao-sem-rotulos` fica o `recall` e sai o `idle`.
2. `jobs.py:140`: só `job-semanas` tem `idle`. Os outros cinco roteiros não pedem rótulo do trabalho
   plantado em braço nenhum, e assim não mostram o que os rótulos acrescentam.
3. `real_export.py:228`: `project` guarda só as chaves conhecidas. `gives.labels`, `gives.notes` e
   `upkeepSettings` somem, também do `upgrade`, na linha 276, e `gives.upkeep: true` fica.
4. `real_export.py:102`: `notes_off` vira `other`.
5. `processos_relatorio.py:99` e `:104`: pula todo braço que não é `c` nem `j`, e conta rótulos só
   de `j`. Letras novas ficariam fora do relatório.
6. `audit.py:143`: conta `jobsListed`. Depois de uma compactação ele é vazio de propósito, e `jobs`
   acima de zero é então uma contagem, não uma lista.
7. `metrics.py:631`: a coluna de `listedJobs` passa a ter também a linha que só conta.
   `metrics.py:740`: uma célula de caderno vazia depois de uma compactação agora é normal.

**Para com erro**

8. `real_export.py:157`: `notebookBlock` aceita só `full` e `changes`, e `lean` levanta erro. Isso
   atinge também `completo` e `completo-lembrancas`.
9. `real_export.py:142`: `ARM` não tem `padrao` nem `padrao-sem-rotulos`. O `KNOWN` de `audit.py`
   também não, nem `lean`, nem `notes_off`.
10. `port.py:11`: `PIN` é o commit antigo.
11. `port.py:251`, `calibration.py:109`, `collect.py:184` e `pareado.py:79`: qualquer `unsupported`
    rejeita a rodada. Um `idle` em `padrao-sem-rotulos` é um deles.
12. `matrix.py:5` (`ARMS`), `live.py:6-7` e `execute.py:34`: listas fechadas de braços.
13. `execute.py:70`, `port.py:47` e `port.py:269`: o controle curto que confere o pedido lacrado só
    roda para `completo*`. Se for ligado para `padrao`, o roteiro dele não tem trabalho, o `idle`
    não manda nada (`none`, `notes_off`, sem `seal`) e `inspect_short` o rejeita. O controle de
    `padrao` precisa de um trabalho plantado e de um `idle` com `"seeded": true` depois dele: um
    trabalho feito ao vivo chama ferramentas, e `inspect_short` rejeita qualquer chamada.

A ordem das chaves de `gives` não quebra nada.
