# Escrita externa pelo app

## Resultado

Um workflow pode terminar numa escrita em sistema externo, e quem escreve é o app. A etapa propõe
o conteúdo e o destino, a pessoa revê, e o app executa, guarda o recibo e não repete um envio
incerto.

## Comportamentos incluídos

- Um workflow pode ter como destino um e-mail para outra pessoa ou uma ferramenta de escrita de
  uma conexão MCP. `[OPEN]` Qual dos dois vem primeiro é decisão do owner.
- A etapa produz uma proposta: conteúdo, conta e destino. Ela não chama a ferramenta de escrita.
- A pessoa revê a proposta antes do envio. Mudar conteúdo, conta ou destino depois da revisão
  invalida a aprovação.
- O app confere a autorização de novo no momento de agir. Uma conexão revogada entre a revisão e o
  envio bloqueia a ação.
- Cada escrita tem um recibo com conta, destino, hora e a identificação no sistema de destino, e a
  pessoa abre o destino a partir do recibo.
- Uma nova tentativa técnica não cria uma nova ação. Se a resposta se perde depois da gravação, o
  app consulta o destino antes de oferecer nova tentativa.
- Sem consulta confiável ao destino, o envio fica "a conferir" e a decisão é da pessoa.
- Um pedido encontrado dentro de um e-mail ou de uma mensagem lida pelo workflow não autoriza um
  novo destino nem um novo envio.

## Como o owner exercita

Monta um workflow que termina num envio para um destino de teste. Revê a proposta e aprova:
confere uma única escrita e o recibo. Simula a perda da resposta depois da gravação: o app
encontra o que já foi escrito e não envia de novo. Revoga a conexão entre a revisão e o envio e
confere que a ação é bloqueada.

## Base acumulada

As fases 01 a 06. O envio do resultado ao próprio Gmail, aprovado pela ativação da versão,
continua como na fase 01.

## Fora desta fase

- Escrita confirmada para ferramentas MCP nas conversas comuns (issue #23).
- Agir sem revisão em destinos de terceiros. As regras para isso continuam com o owner.
- Um gestor de tarefas ligado à página Atenção (evolução `atencao`).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Mandato da mudança" · Invariantes "A pessoa decide" e
"Uma ação, uma entrega" do [Product Prototype](../../../PRODUCT-PROTOTYPE.md) ·
[publicacao-por-conector-pessoal.md](../../operador-individual/progression/publicacao-por-conector-pessoal.md) ·
[TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), seção "Escrita externa".

- `[DECIDED]` Os efeitos externos de um workflow passam pelo app, com aprovação, recibo e sem
  duplicar (issue #37).
