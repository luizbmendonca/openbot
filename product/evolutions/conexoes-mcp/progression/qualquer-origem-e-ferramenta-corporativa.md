# Qualquer origem, inclusive ferramenta corporativa

## Resultado

A pessoa usa o mesmo assistente para ligar um MCP de outro programa ou de uma ferramenta
corporativa que já libera e renova autenticações, e, quando ligar não é possível, conecta o
servidor direto ou entende a limitação.

## Comportamentos incluídos

- A pessoa nomeia qualquer programa ("a ferramenta de MCP da empresa", "o Claude Desktop"). O
  assistente procura a configuração ou a documentação desse programa e explica como ele expõe os
  MCPs.
- Quando a origem expõe um endereço ou um comando local que cuida da autenticação, o Bastion liga a
  esse endereço ou comando. A origem continua renovando as permissões, e a ligação não quebra
  quando isso acontece.
- Um comando local encontrado pelo assistente só roda depois que a pessoa revisa e confirma.
- Quando não dá para ligar, o assistente oferece conectar o servidor direto, com o login do próprio
  servidor, e as credenciais ficam no armazenamento seguro do sistema. Se nem isso for possível,
  ele explica a limitação.
- Para conectores do ChatGPT e do claude.ai, o assistente diz se a ligação foi possível naquela
  conta. Cada origem tem resultado próprio.
- A pessoa pode cancelar a configuração a qualquer momento sem deixar nada salvo.

## Como o owner exercita

Pede ao assistente para ligar um MCP da ferramenta corporativa que já usa, confere a prévia e lê um
recurso de teste por ele com um agente. Depois tenta um conector que só existe dentro de outro app
e confere que o assistente oferece a conexão direta ou explica por que não dá.

## Base acumulada

A fase 01: assistente, prévia, ligação com o Codex e estados da conexão.

## Fora desta fase

- Reinício, mesmo nome em origens diferentes e remover ligação (fase 03).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Ligar pela origem](../TECHNICAL-DIRECTION.md#ligar-pela-origem) ·
[Conexão direta](../TECHNICAL-DIRECTION.md#conexão-direta) ·
Cenários MCP01, MCP02 e MCP05.
