# Conexões que se mantêm

## Resultado

As conexões ligadas continuam funcionando depois de reiniciar o app e de a origem renovar as
chaves, mostram quando a origem precisa de novo login, e a pessoa remove uma ligação sabendo que o
acesso na origem continua como estava. A tela de Conexões também mostra, só para consulta, os MCPs
configurados direto no Claude, então a pessoa vê num lugar só tudo o que os agentes podem usar.

## Comportamentos incluídos

- Depois de reiniciar o Bastion, as conexões voltam com o mesmo estado e testam a leitura de novo.
- Quando o login na origem vence, a conexão aparece como **precisa conectar na origem**, com o
  caminho para resolver lá. Quando a origem volta, a conexão volta sem nova configuração.
- Duas ferramentas com o mesmo nome em origens diferentes aparecem com a origem, e o agente usa a
  que foi pedida.
- A tela de Conexões ganha um grupo de consulta com os MCPs configurados direto no Claude, que só
  os agentes Claude usam. Os do Codex já aparecem em "disponíveis nas origens". O Bastion não os edita nem os desliga, e nenhum valor secreto
  aparece.
- Remover a ligação no Bastion tira a conexão da lista e dos agentes. A tela deixa claro que o
  acesso na origem não foi revogado.

## Como o owner exercita

Reinicia o app e confere as conexões. Deixa o login do Codex vencer, confere o estado e renova no
Codex. Liga dois servidores com uma ferramenta de mesmo nome e pede a um agente que use a de uma
origem específica. Remove uma ligação e confere que ela some do Bastion, mas continua no Codex. Confere que os MCPs que
configurou direto no Claude aparecem no grupo de consulta.

## Base acumulada

As fases 01 e 02.

## Fora desta fase

- Controle por agente ou tarefa e escrita confirmada ([issue #23](https://github.com/luizbmendonca/openbot/issues/23)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Lista de conexões e origem](../TECHNICAL-DIRECTION.md#lista-de-conexões-e-origem) ·
Cenários MCP02, MCP05 e MCP06.
