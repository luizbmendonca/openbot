# Primeira conexão reaproveitada

## Resultado

A pessoa escolhe um MCP que já está autorizado no Codex, e o agente lê um recurso pelo próprio
Codex, sem novo login e sem que o Bastion receba a credencial do serviço.

## Comportamentos incluídos

- Detectar o que a versão instalada do Codex App Server oferece.
- Listar os MCPs já configurados no Codex com o estado de autenticação.
- Selecionar uma conexão para a tarefa e fazer a leitura pelo harness, numa thread dedicada.
- Mostrar o estado correto quando a conta venceu ou a versão é incompatível.

## Como o owner exercita

Com um MCP de leitura já autorizado no Codex, seleciona essa conexão no Bastion e pede uma leitura
de um recurso com marcador sintético da conta. Depois deixa a autorização vencer e confere o estado.

## Base acumulada

A fase 01: catálogo, concessão por tarefa e verificação no host.

## Fora desta fase

- Outros harnesses e importação de configuração (fase 03).
- Uso por especialistas e modelos locais (fase 04).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Reuso pelo harness](../TECHNICAL-DIRECTION.md#reuso-pelo-harness-de-origem) ·
Cenários MCP04, MCP02 e MCP05.
