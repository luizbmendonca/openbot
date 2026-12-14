# Formato, prévia e teste

## Resultado

A pessoa confia no que passa de uma etapa para a outra: a saída segue um formato que o app valida,
ela vê o que cada agente recebe, testa o workflow com amostra antes de ativar e sabe, antes de
cada rodada, se as conexões de que as etapas precisam estão disponíveis.

## Comportamentos incluídos

- Uma etapa pode pedir a saída num formato definido: um resumo e uma lista de itens com
  referência de origem. O app valida o formato e confere se as referências pertencem às entradas
  da rodada.
- Se a saída não segue o formato, o app guarda o original e a etapa pede correção. Nada é
  inventado, e o pedido da etapa não muda em silêncio.
- Antes de ativar, a prévia mostra quais campos cada agente vai receber.
- **Testar com amostra** roda o workflow com dados fixados e respostas definidas antes, sem
  consultar serviços nem chamar modelos, e pode ser repetido.
- Cada etapa declara as conexões MCP que usa. O app confere se estão disponíveis ao ativar e antes
  de chamar o agente. Uma conexão que pede novo login para a rodada com esse motivo.
- Rotinas com vários horários no dia ou em intervalos entram como fonte. A rodada reúne os lotes
  previstos para o corte, e um lote que falta aparece como lacuna, por origem.
- A cobertura de cada fonte (período e quantidade) aparece como **declarada pelo agente**. O app
  afirma só o que ele comprova: que a fonte respondeu.
- Uma fonte que responde "zero itens" com o período completo conta como coberta. Quando todas
  voltam vazias, a rodada registra "sem novidades" sem chamar a etapa de síntese.
- `[OPEN]` Uma etapa que só sintetiza roda sem ferramentas de escrita, nos provedores que permitem
  essa restrição. Onde o provedor não permite, a tela diz que a etapa roda com as ferramentas do
  agente.
- O formato de itens é o ponto de encontro com a evolução `atencao`: quando ela existir, Atenção
  passa a ser um destino do resultado.

## Como o owner exercita

Pede a uma etapa a lista de itens no formato pronto e confere que uma resposta fora do formato
fica guardada e pede correção. Roda **Testar com amostra** com a rede desligada. Desliga uma
conexão que uma etapa declara e confere que a rodada para antes de chamar o agente, com o motivo.
Usa como fonte uma rotina que roda a cada 30 minutos e outra a cada 15, e confere uma síntese por
corte, com a lacuna visível quando falta um lote.

## Base acumulada

As fases 01 a 04: workflows com várias etapas, disparo próprio, espera de fontes e retomada.

## Fora desta fase

- A página Atenção e o que a pessoa decide sobre cada item (evolução `atencao`).
- Um leitor do próprio app para comprovar que uma caixa ou um canal foi lido por inteiro.
- Controle por agente das ferramentas MCP nas conversas comuns (issue #23).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), seções "Escopo e limites" e "Decisões, suposições e
pontos abertos" · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), seções "Passagem de
contexto" e "Etapa em sessão própria" · [Estudo inicial](../studies/estudo-inicial.md), "Dados
mínimos e passagem de contexto" e "Frequências diferentes".
