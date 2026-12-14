# Mais provedores

## Resultado

GitHub Copilot, Gemini e Grok entram como provedores de um agente, ao lado de Codex e Claude. A
pessoa escolhe um modelo de reserva e vê o consumo quando o provedor informa.

## Comportamentos incluídos

- Cada provedor mostra o que suporta e qual conta o autorizou.
- Em falha do provedor, uma ação já enviada é reconciliada antes de qualquer repetição.
- Uma tarefa marcada como local só vai a um provedor remoto por escolha da pessoa.
- O consumo distingue medidas informadas de indisponíveis.

## Como o owner exercita

Conecta um dos três provedores, conversa, derruba o provedor e confere a troca para a reserva só
depois de confirmar.

## Base acumulada

OpenBot v0.1.11 e o que estiver na `main`.

## Fora desta fase

- Preço em reais quando a assinatura não informa.
- Ollama e LM Studio (fase 06).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Cenários I01 a I03 do piloto. Um provedor por PR, começando pelo GitHub Copilot, que o owner considera fundamental. O
piloto não tem variação autenticada desses três, então a referência de código é parcial.
