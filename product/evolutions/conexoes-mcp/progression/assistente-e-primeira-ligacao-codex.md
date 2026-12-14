# Assistente de configuração e primeira ligação com o Codex

## Resultado

A pessoa pede numa conversa um MCP que já está autorizado no Codex, confirma o que vai ser ligado,
e qualquer agente do Bastion, de Codex ou de Claude, lê um documento sintético por ele, sem novo login e sem que o Bastion
guarde a credencial.

## Comportamentos incluídos

- Em **Conexões → Configurar**, a pessoa conversa com um assistente que já vem com instruções para
  encontrar e ligar MCPs. Ela não precisa explicar o que é MCP.
- Ao pedido "quero usar o MCP X do Codex", o assistente lista o que o Codex instalado oferece e
  identifica o servidor pedido, ou diz que não encontrou e por quê.
- Ao pedido "traz todos os MCPs do Codex", o assistente propõe de uma vez tudo o que o Codex libera,
  numa prévia única com um item por MCP. Quando um servidor do Codex agrupa vários apps (como
  `codex_apps`), cada app vira um item e uma conexão própria. A pessoa pode desmarcar itens, confirma
  uma vez, e cada conexão faz a sua leitura de teste e ganha o seu estado. (Incluído em 13/12/2026 a
  pedido do owner; estava no pedido original e ficou fora da definição.)
- Antes de salvar, a pessoa vê uma prévia: nome, origem (Codex), ferramentas e a forma como o
  Bastion vai chegar até ela. Nenhum valor secreto aparece.
- Valores secretos da origem nunca são enviados ao modelo do assistente nem gravados no histórico da
  conversa.
- Depois da confirmação, a conexão aparece na lista com a origem e fica disponível para todos os
  agentes. Um agente com uma conversa já aberta pode precisar de uma conversa nova ou retomada para
  ver a ferramenta.
- O Bastion faz uma leitura de teste. A conexão só aparece como **disponível** depois que a leitura
  devolve o resultado esperado. Senão aparece **precisa conectar na origem** (por exemplo, o login
  no Codex venceu) ou **indisponível** (por exemplo, a versão do Codex não oferece isso), com o
  motivo.
- A chamada é feita pelo Codex, que continua cuidando do login e da renovação das chaves.

## Como o owner exercita

Com um MCP de leitura já autorizado no Codex, abre Configurar, pede "pega o MCP de documentos do
Codex", confere a prévia e confirma. Depois pede a um agente qualquer que leia um documento
sintético por essa conexão, uma vez com um agente Codex e outra com um agente Claude. Por fim, confere que o Bastion não pediu login e não guardou nenhum
token.

Se o Codex instalado não oferecer a chamada pela origem (suposição do
[Product Change](../PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos)), mostrar
"indisponível" com o motivo é o comportamento certo, mas a fase não está entregue: volte ao owner
para decidir a primeira origem.

## Base acumulada

O Bastion sobre o OpenBot v0.1.11, com os agentes que ele já entrega.

## Fora desta fase

- Conexão direta, catálogo, outras origens e ferramentas corporativas (fases 02A, 02B e 02C).
- Reinício, mesmo nome em origens diferentes e remover ligação (fase 03).
- Controle por agente ou tarefa ([issue #23](https://github.com/luizbmendonca/openbot/issues/23)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Assistente de configuração](../TECHNICAL-DIRECTION.md#assistente-de-configuração) ·
[Ligar pela origem](../TECHNICAL-DIRECTION.md#ligar-pela-origem) ·
Cenários MCP01, MCP02 e MCP04 em [cenários de teste](../studies/cenarios-de-teste.md#cenários-planejados).
