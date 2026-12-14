# Publicação por conector pessoal

## Resultado

Em uma frase: o agente manda o resultado de um trabalho para o e-mail da pessoa, uma única vez.
A pessoa envia um resultado por e-mail a partir de uma conversa ou de uma rotina, com aprovação, e
consegue conferir o recibo depois.

## Comportamentos incluídos

- O conector mostra qual conta o autorizou e o efeito de desligá-lo.
- O envio usa uma credencial fora do alcance direto do agente.
- Com o conector desconectado e zero envios, reconectar permite publicar a mesma ocorrência.
- Quando o destino já aceitou e a resposta se perdeu, o app consulta o recibo e não reenvia.
- Uma resposta ambígua mantém o estado incerto até a reconciliação.

## Como o owner exercita

Aprova um envio para uma caixa de teste, derruba a rede depois do aceite e reinicia. Confere um
único e-mail e o recibo.

## Base acumulada

A fase 02 (rotinas).

## Fora desta fase

- Slack, Discord, Telegram e WhatsApp. Entram depois, um por vez.
- Ferramentas por MCP (evolução `conexoes-mcp`).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Cenários I04 e R03 do piloto. Referência no branch do
Codex: `operator-connectors.ts` e `routine-publisher.ts`.
