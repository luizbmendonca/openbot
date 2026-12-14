# Modelos locais na mesma conversa

## Resultado

A pessoa escolhe Ollama ou LM Studio como provedor de um agente, conversa sem internet e troca
entre provedor local e Codex ou Claude sem perder a conversa.

## Comportamentos incluídos

- A tela de provedores mostra os modelos locais instalados e distingue os que aceitam ferramentas
  dos que só respondem texto.
- Trocar o provedor mantém o agente, a conversa visível e o workspace.
- A memória é a do provedor. Depois de uma troca, se o novo modelo não recebeu uma decisão antiga,
  o agente diz que falta a fonte, e a pessoa aponta a mensagem com **Responder**.
- Uma configuração de provedor inválida não derruba a anterior.
- Uma mensagem maior que a janela do modelo é recusada com o motivo, sem envio parcial.

## Como o owner exercita

Com um modelo já baixado no Ollama, desliga a rede e conversa. Diz um teto de R$ 35 mil, troca para
o LM Studio e pergunta o teto. Confere que o agente responde ou pede a fonte, e nunca inventa.
Volta ao Codex e continua a conversa.

## Base acumulada

A evolução `operador-individual` entregue: os provedores da fase 01 e o pacote da fase 05.

## Fora desta fase

- Memória própria na troca de provedor ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Cenários P01 a P03 do piloto. Referência de código no
branch do Codex: `provider-chat.ts`, `chat-agent-client.ts` e `provider-settings.ts`, que precisam
ser religados sem `task-memory.ts` e `memory-answer.ts`.
