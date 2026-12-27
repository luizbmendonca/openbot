# Trazer subthreads e novidades

## Resultado

A pessoa leva para o grupo o trabalho que está acontecendo em subthreads e threads soltas, e
quando uma origem descobre algo novo, traz essa novidade para a discussão com um toque.

## Comportamentos incluídos

- **Adicionar ao grupo…** em cada subthread da aba Subagents e em cada thread solta.
- **Promover um chat a grupo**, a qualquer momento, pela mesma ação: em **Adicionar ao grupo…**,
  Novo grupo já vem com o título do chat, e o grupo abre na revisão do trecho. O chat original
  continua como estava; promover cria um grupo a partir dele, não o converte (pedido do owner em
  27/12/2026; a leitura "cria, não converte" é suposição).
- **Um lugar para os chats:** a lista de Threads reúne threads e grupos e ganha o filtro Tudo,
  Threads e Grupos. As conversas principais dos agentes seguem na lista de Agents (suposição).
- A lista de participantes dentro do grupo também oferece threads soltas.
- Participante **pesquisa**: entra com os achados que têm fonte, contradições e lacunas, e mostra
  quem pediu e quem executou. Pode ser mencionado e contestado.
- Participante **tentativa de etapa**: entra com o resultado daquela tentativa ("Bia · Convites ·
  tentativa 2"). Uma nova tentativa é outra origem. Conversar não reexecuta a etapa nem faz o que
  ela faria.
- Participante **thread solta**: entra pelo título; se a thread tiver agente, mostra o agente. O
  grupo não transforma a thread em agente nem em membro da equipe.
- Duas subthreads do mesmo agente entram como vozes separadas, com ou sem o agente principal.
- Uma origem ainda trabalhando pode ser convidada; o convite mostra o trecho disponível agora e
  permite esperar o fim.
- Quando a origem conclui algo novo, o participante mostra **Há um resultado novo · Revisar**. Nada
  entra sozinho. Ao aceitar, o grupo guarda a nova versão do trecho, ligada à anterior, e respostas
  pendentes à versão antiga são descartadas. Se a novidade chega entre a prévia e o Iniciar, o que
  foi revisado fica preservado e o aviso aparece.
- Cada fala mostra qual versão do trecho usou.

## Como o owner exercita

Pede à Bia uma pesquisa sobre a capacidade do suporte e, enquanto ela roda, adiciona a pesquisa ao
grupo "Piloto" pela aba Subagents. Roda um workflow cuja etapa falha e repete; adiciona a tentativa
2. Inicia a rodada e pergunta "@suporte, quantos clientes cabem?". Quando a pesquisa termina, vê o
aviso, revisa, traz o resultado novo e confere que a próxima fala usa o número novo. Cria outro
grupo só com as duas subthreads, sem a Bia. Adiciona uma thread solta "Agenda da equipe" e pergunta
a ela sobre horários. Confere que nem a pesquisa nem a etapa nem a thread receberam mensagens do
grupo.

## Base acumulada

A fase 01: grupo, convite com prévia, rodadas, intervenção, menção, pausa e reinício. Para a thread
solta, a fase 01 de [Threads soltas](../../threads-soltas/progression/abrir-thread-solta.md) na
`main`; se ainda não estiver, esse tipo de participante fica para quando estiver.

## Fora desta fase

- Resumo com fonte e decisão (fase 03).
- Perguntar à sessão original viva (fora da evolução).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Mandato da mudança" e "Experiência que muda" itens 2
e 5 · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Participação, origem e trecho".
