# Uso por outros modelos e especialistas

## Resultado

Um especialista ou um modelo local usa a leitura concedida à tarefa e devolve evidência, e o host
confere a permissão no momento de cada chamada.

## Comportamentos incluídos

- Cada chamada fica vinculada à pessoa, ao agente, à ferramenta e à tarefa.
- Um especialista recebe só a leitura concedida à tarefa.
- Modelos locais e outros provedores usam ferramentas quando o adaptador suporta.
- O host recusa uma ferramenta não concedida, mesmo que o harness a exponha.
- O modo local avisa quando a ferramenta enviará dados a um serviço externo.

## Como o owner exercita

Concede a leitura a um especialista numa tarefa e nega a outra tarefa. Repete com um modelo local
habilitado para ferramentas e confere o aviso de envio externo.

## Base acumulada

As fases 01 a 03 e a delegação a especialistas da Parte 1.

## Fora desta fase

- Desligar, revogar e escrever (fase 05).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Concessão e verificação](../TECHNICAL-DIRECTION.md#concessão-e-verificação-no-momento-da-chamada) ·
Cenários MCP03 e MCP04. A forma do aviso no modo local é `[OPEN]` e é decidida nesta fase.
