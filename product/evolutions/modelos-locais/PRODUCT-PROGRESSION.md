---
schema_version: "product-progression/1"
product_id: "bastion"
status: "shaping"
updated_at: "2026-12-14T08:45:00Z"
---

# Product Progression — Modelos locais na mesma conversa

> **Próximo alvo:** [Modelos locais na mesma conversa](progression/modelos-locais-na-mesma-conversa.md)
>
> Proposta. O owner separou esta mudança da evolução `operador-individual` em 14/12/2026 e decide
> quando começar, depois de usar a primeira versão empacotada. As outras evoluções têm lifecycle e
> alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md).

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Modelos locais na mesma conversa](progression/modelos-locais-na-mesma-conversa.md) | A pessoa conversa com Ollama ou LM Studio sem internet e troca de provedor sem perder a conversa. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Modelos locais e troca de provedor na mesma conversa | DECIDED | [01](progression/modelos-locais-na-mesma-conversa.md) |
| Agente diz que falta a fonte depois de uma troca | EVIDENCED | [01](progression/modelos-locais-na-mesma-conversa.md) |
| Memória própria na troca | EXCLUDED | fora — [issue #27](https://github.com/luizbmendonca/openbot/issues/27) |

## Ordem e interações

- Depende da evolução `operador-individual` entregue.
- A fase 04 da evolução `aprendizado-de-skills` usa um modelo local e passa a depender desta
  evolução.
