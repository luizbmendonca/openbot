# Pacote e atualização

## Resultado

A pessoa baixa um pacote do Bastion, instala num perfil próprio e atualiza para a versão seguinte
sem perder agentes e conversas.

## Comportamentos incluídos

- O pacote identifica versão e origem, e usa feed de atualização próprio.
- Atualizar preserva o perfil. Voltar à versão anterior informa o que ela não consegue ler.
- O inventário e a restauração do perfil ficam documentados.

## Como o owner exercita

Instala a versão anterior, cria uma conversa, atualiza e confere a conversa. Restaura um backup.

## Base acumulada

Todas as fases anteriores.

## Fora desta fase

- Linux desktop e Mac Intel.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Cenários E01 a E03 do piloto. `[OPEN]` Reavaliar o
escopo contra o que a `main` já entrega em CI e release antes de marcar como alvo.
