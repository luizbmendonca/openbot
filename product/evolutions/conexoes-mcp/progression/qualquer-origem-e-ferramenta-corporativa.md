# Qualquer origem, inclusive ferramenta corporativa e plugins

## Resultado

Conexões vira o lugar central: a pessoa vê o que está ligado, o que está disponível nas origens e
o que foi configurado direto no Bastion. Ela liga um ou todos os MCPs de outro programa, de um
plugin ou de uma ferramenta corporativa que já libera e renova autenticações.

## Comportamentos incluídos

- A tela de Conexões mostra três grupos: **ligados ao Bastion**, **disponíveis nas origens** e
  **configurados direto no Bastion**. No grupo das origens, cada MCP (ou app, quando a origem
  agrupa vários) tem "ligar", e cada origem tem "ligar todos", com a mesma prévia, os mesmos
  itens de risco desmarcados e o mesmo teste de leitura da fase 01. Os internos da origem não
  aparecem. Uma origem que não é o Codex entra nesse grupo depois que o assistente a encontra pela
  primeira vez; dali em diante a lista dela é atualizada sozinha.
- A pessoa nomeia qualquer programa ("a ferramenta de MCP da empresa", "o Claude Desktop"). O
  assistente procura a configuração ou a documentação desse programa e explica como ele expõe os
  MCPs.
- Quando a origem expõe um endereço ou um comando local que cuida da autenticação, o Bastion liga a
  esse endereço ou comando. A origem continua renovando as permissões, e a ligação não quebra
  quando isso acontece.
- Um comando local encontrado pelo assistente só roda depois que a pessoa revisa e confirma.
- O que o assistente encontra na configuração de outro programa entra como origem e, ligado, fica
  em "ligados ao Bastion". Um endereço que a própria pessoa cola, inclusive o de um gateway da
  empresa, é uma conexão direta e fica em "configurados direto".
- **Plugins instalados em outro programa** (Codex, Claude Code) contam como origem. O Bastion lê
  os MCPs que o plugin traz. Se o MCP já está logado na origem, oferece ligar. Se não, oferece
  cadastrar direto, com o endereço e o tipo de login que o plugin declara. O Bastion não instala
  nem executa o plugin, e não traz as instruções e automações dele.
- Um MCP configurado em outro programa com um valor secreto no arquivo não é copiado. O Bastion
  pede a credencial de novo no campo seguro e a conexão vira "configurada direto".
- Quando não dá para ligar pela origem, o assistente oferece o cadastro direto das fases 02A, 02A2 e 02B.
  Se nem isso for possível, ele explica a limitação.
- Para conectores do ChatGPT e do claude.ai, o assistente diz se a ligação foi possível naquela
  conta. Cada origem tem resultado próprio.
- A pessoa pode cancelar a configuração a qualquer momento sem deixar nada salvo.

## Como o owner exercita

Abre Conexões e confere os três grupos. No grupo das origens, usa "ligar todos" de uma origem que
já usa, que pode ser a ferramenta corporativa ou outro programa (ou "ligar" num item só), confere a
prévia e lê um recurso de teste com um agente. Liga um MCP que veio de um plugin do Codex e um configurado no Claude Desktop. Depois tenta
um conector que só existe dentro de outro app e confere que o assistente oferece a conexão direta
ou explica por que não dá.

## Base acumulada

As fases 01, 02A, 02A2 e 02B: assistente, prévia, ligação com o Codex, conexão direta por endereço,
comando ou catálogo, e os estados da conexão.

## Fora desta fase

- Reinício, mesmo nome em origens diferentes, remover ligação e a consulta aos MCPs configurados
  direto no Claude ([fase 03](conexoes-que-se-mantem.md)).
- Trazer para os agentes do Bastion as instruções e automações de um plugin. É outra mudança de
  produto.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Ligar pela origem](../TECHNICAL-DIRECTION.md#ligar-pela-origem) ·
[Plugins e outros programas como origem](../TECHNICAL-DIRECTION.md#plugins-e-outros-programas-como-origem) ·
[Lista de conexões e origem](../TECHNICAL-DIRECTION.md#lista-de-conexões-e-origem) ·
Cenários MCP01, MCP02 e MCP05.
