# Conversar em grupo com agentes e conversas

## Resultado

A pessoa junta agentes e o trabalho que está nas conversas deles num grupo, toca em Iniciar e vê
os participantes responderem uns aos outros, com ela no controle, sem copiar e colar contexto e
sem mudar nenhuma conversa de origem.

## Comportamentos incluídos

- **Novo grupo** no **+** da lista de Threads. O grupo aparece na lista com ícone próprio, título,
  prévia e estado, e nunca em seletores de agentes.
- **Adicionar ao grupo…** no agente (lista e cabeçalho) e na conversa do agente. Escolhe um grupo
  existente ou cria um.
- Participante **agente**: entra com nome, avatar, papel e modelo, sem a conversa privada.
- Participante **conversa de agente**: entra como continuação, com a pergunta e a última resposta
  concluída sugeridas. A pessoa confere, reduz ou amplia o trecho. Uma resposta ainda sendo gerada
  não entra.
- **Prévia** antes de Iniciar: o que cada participante traz, o que vai ver (integrantes, histórico
  do grupo, trechos compartilhados) e para qual provedor. Nenhuma chamada de modelo antes de
  Iniciar. Convidar de novo a mesma origem abre revisão, não duplica.
- **Iniciar** abre uma rodada: cada participante relevante pode falar, uma fala por vez, citar uma
  fala anterior, responder a um colega ou passar a vez. Até N + 2 falas automáticas por pergunta
  aberta; para antes se ninguém tiver nada novo. Só a pessoa abre outra rodada.
- Cada fala mostra nome, origem ("Bia · Planejamento, conversa") e a fala citada. A pessoa vê quem
  está respondendo e pode pular.
- **Intervir**: a mensagem da pessoa entra antes de qualquer outra fala e corrige a pergunta; uma
  resposta à versão antiga é descartada. **@nome** chama só os mencionados.
- **Pausar** e **Retomar**, sem parar nenhuma conversa de origem.
- As vozes **usam as ferramentas** que a origem já tem (pesquisa, navegador, leitura de conexões),
  e a fala mostra o que foi usado. Uma ação com efeito (enviar, escrever, rodar workflow) aparece
  como cartão no grupo e só acontece se a pessoa confirmar.
- Falha de um provedor mostra "não respondeu", com pular ou tentar de novo.
- O consumo da rodada fica visível (falas e tokens; custo quando o provedor informa).
- Grupo, participantes e falas sobrevivem ao reinício; uma rodada interrompida volta pausada, sem
  fala duplicada e na mesma ordem.

## Como o owner exercita

Na conversa da Bia, pede um plano de piloto para 40 clientes. No Caio, pergunta quem atende o
suporte. Cria o grupo "Piloto" a partir da conversa da Bia, adiciona o Caio e a conversa dele,
confere a prévia e toca em Iniciar. Vê o Caio responder ao plano da Bia citando a fala dela. No
meio da rodada escreve "e se forem 5 clientes?" e confere que nenhuma resposta ao número antigo
aparece depois. Pergunta "@caio, dá para atender?" e só o Caio responde. Pede ao grupo "alguém
confere a previsão do tempo de sexta?" e vê uma voz pesquisar, com o uso na fala. Pede "manda isso
por e-mail ao time", vê o cartão de confirmação, recusa e confere que nada saiu. Pausa, fecha o app, abre
de novo: o grupo está lá, pausado, na mesma ordem. Abre as conversas da Bia e do Caio e confere que
nada do grupo apareceu nelas.

## Base acumulada

A `main` com agentes, conversas e provedores. Não depende de Threads soltas; se a lista de Threads
ainda não existir quando a fase começar, o grupo usa a mesma lista assim que ela chegar, e até lá
fica numa lista de grupos no mesmo lugar.

## Fora desta fase

- Pesquisas, tentativas de etapa e threads soltas como participantes, e o aviso de resultado novo
  (fase 02).
- Resumir com fonte e registrar decisão (fase 03).
- Opiniões independentes (fase 04).
- Perguntar à sessão original viva (fora da evolução).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" itens 1 a 4 e 7, e "Decisões,
suposições e pontos abertos" · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "O grupo é um
dono de conversa próprio", "Fala com ferramentas, ações confirmadas" e "Rodada, intervenção e falha".
