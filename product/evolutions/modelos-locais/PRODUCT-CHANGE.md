---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "modelos-locais"
updated_at: "2026-12-14T08:45:00Z"
---

# Product Change — Modelos locais na mesma conversa

> **Leitura atual:** A pessoa escolhe um modelo que roda no próprio computador, como Ollama ou
> LM Studio, conversa sem internet e troca entre o modelo local e um provedor na nuvem sem perder a
> conversa. Esta mudança saiu da evolução `operador-individual` em 14/12/2026, por decisão do
> owner: a primeira versão empacotada vai para o uso real sem modelos locais, e eles entram depois.
> Recomendação: começar depois que o owner usar a primeira versão no dia a dia.

Separado da fase 06 do [plano do operador individual](../operador-individual/PRODUCT-CHANGE.md),
sem mudança de escopo.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, com a evolução
  `operador-individual` entregue.
- `[EVIDENCED]` A base não tem modelos locais.
- A memória da conversa continua sendo a do provedor. O Bastion não acrescenta memória ao pedido
  ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).

**Dependência declarada:** a evolução `operador-individual`, pelo contrato comum de provedores da
fase 01 e pelo pacote da fase 05.

`[INFERRED]` A evolução [`historico-entre-provedores`](../historico-entre-provedores/PRODUCT-CHANGE.md),
decidida depois, leva a transcrição e a sessão por provedor para Codex, Claude e Copilot. Quando
esta evolução começar, ela pode reaproveitar isso nas trocas com modelos locais. Não é dependência
declarada.

## Mandato da mudança

- `[DECIDED]` Vem depois da primeira versão empacotada do operador individual.
- `[DECIDED]` Trocar de provedor mantém o agente, a conversa visível e o workspace.
- `[DECIDED]` Depois de uma troca, o agente nunca inventa uma decisão que o novo modelo não recebeu:
  ele diz que falta a fonte, e a pessoa aponta a mensagem.

## Tese e resultado pretendido

`[INFERRED]` Escolher onde o modelo roda importa para quem trabalha com material que não quer
mandar para a nuvem, ou sem internet. A troca entre local e nuvem precisa ser segura antes de ser
esperta: sem memória própria, o certo é admitir o que falta.

## Experiência que muda

1. A pessoa escolhe Ollama ou LM Studio como provedor de um agente e vê quais modelos aceitam
   ferramentas.
2. Ela conversa sem internet.
3. Ela troca entre o modelo local e Codex ou Claude no meio da conversa. Quando o novo modelo não
   recebeu uma decisão antiga, o agente diz que falta a fonte.

## Escopo e limites

Dentro: provedores locais, troca de provedor na mesma conversa e recusa de mensagem maior que a
janela do modelo.

- `[EXCLUDED]` Memória própria na troca de provedor ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).

## Evidência e alternativas

- `[EVIDENCED]` Na troca Ollama → LM Studio → Ollama, a memória nativa pediu a fonte de novo.
  [Trocas entre modelos reais](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/P01-ESTRATEGIAS-LOCAIS.json).

## Capacidades e interações

- Rodar provedores locais pelo mesmo contrato dos provedores remotos da fase 01 do operador.
- A evolução `aprendizado-de-skills` usa um modelo local na sua última fase.

## Decisões, suposições e pontos abertos

- `[OPEN]` Quando começar. O owner decide depois de usar a primeira versão empacotada.

## Decisão do owner

Em 14/12/2026 o owner decidiu que os modelos locais viram uma evolução própria, depois da primeira
versão empacotada do operador individual.
