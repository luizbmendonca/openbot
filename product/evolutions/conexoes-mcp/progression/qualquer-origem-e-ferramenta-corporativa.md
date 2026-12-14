# Qualquer origem, inclusive ferramenta corporativa

## Resultado

Conexões vira o lugar central: a pessoa vê o que está ligado, o que está disponível nas origens e
o que foi configurado direto no Bastion. Ela liga um ou todos os MCPs de outro programa ou de uma
ferramenta corporativa que já libera e renova autenticações, e cadastra um MCP direto no Bastion
quando quiser ou quando ligar não é possível.

## Comportamentos incluídos

- A tela de Conexões mostra três grupos: **ligados ao Bastion**, **disponíveis nas origens** e
  **configurados direto no Bastion**. No grupo das origens, cada MCP (ou app, quando a origem
  agrupa vários) tem "ligar", e cada origem tem "ligar todos", com a mesma prévia, os mesmos
  itens de risco desmarcados e o mesmo teste de leitura da fase 01. Os internos da origem não
  aparecem. Uma origem que não é o Codex entra nesse grupo depois que o assistente a encontra pela
  primeira vez; dali em diante a lista dela é atualizada sozinha.
- A pessoa cadastra um MCP direto no Bastion pelo mesmo assistente, como caminho normal, mesmo
  quando ele não vem de nenhuma origem. A conexão aparece no grupo "configurados direto".

- A pessoa nomeia qualquer programa ("a ferramenta de MCP da empresa", "o Claude Desktop"). O
  assistente procura a configuração ou a documentação desse programa e explica como ele expõe os
  MCPs.
- Quando a origem expõe um endereço ou um comando local que cuida da autenticação, o Bastion liga a
  esse endereço ou comando. A origem continua renovando as permissões, e a ligação não quebra
  quando isso acontece.
- Um comando local encontrado pelo assistente só roda depois que a pessoa revisa e confirma.
- Quando não dá para ligar, o assistente também oferece conectar o servidor direto, com o login do próprio
  servidor, e as credenciais ficam no armazenamento seguro do sistema. Se nem isso for possível,
  ele explica a limitação.
- Para conectores do ChatGPT e do claude.ai, o assistente diz se a ligação foi possível naquela
  conta. Cada origem tem resultado próprio.
- A pessoa pode cancelar a configuração a qualquer momento sem deixar nada salvo.

## Como o owner exercita

Abre Conexões e confere os três grupos. No grupo das origens, usa "ligar todos" da ferramenta
corporativa que já usa (ou "ligar" num item só), confere a prévia e lê um recurso de teste com um
agente. Cadastra um MCP direto no Bastion pelo assistente e confere que ele aparece em
"configurados direto". Depois tenta um conector que só existe dentro de outro app
e confere que o assistente oferece a conexão direta ou explica por que não dá.

## Base acumulada

A fase 01: assistente, prévia, ligação com o Codex e estados da conexão.

## Fora desta fase

- Reinício, mesmo nome em origens diferentes, remover ligação e a consulta aos MCPs configurados
  direto no Claude (fase 03).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Ligar pela origem](../TECHNICAL-DIRECTION.md#ligar-pela-origem) ·
[Conexão direta](../TECHNICAL-DIRECTION.md#conexão-direta) ·
[Lista de conexões e origem](../TECHNICAL-DIRECTION.md#lista-de-conexões-e-origem) ·
Cenários MCP01, MCP02 e MCP05.
