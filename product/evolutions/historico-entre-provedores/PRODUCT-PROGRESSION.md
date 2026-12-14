---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-14T15:40:00Z"
---

# Product Progression — Histórico entre provedores

> **Próximo alvo:** [Histórico na troca de provedor](progression/historico-na-troca-de-provedor.md)
>
> Em 14/12/2026 o owner escolheu esta mudança e pediu o desenvolvimento em seguida. Ainda em
> 14/12/2026 o Development começou a fase 01 (linha e fase `in_development`). No mesmo dia a fase 01
> foi entregue: testes automatizados, validação independente e o exercício do owner no Mac
> (Codex → Claude → Codex → reiniciar, com teto e fornecedor certos) passaram. Linha
> `ready_for_deploy`, fase 01 `delivered`. Uma tarefa de
> Development executa uma fase por vez. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md). Ele não remapeia o produto que não muda.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Histórico na troca de provedor](progression/historico-na-troca-de-provedor.md) | A pessoa troca o agente de Codex para Claude ou Copilot, e de volta, sem perder a conversa: ela fica na tela, o novo modelo recebe a transcrição e cada provedor retoma a própria sessão. | delivered |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Conversa visível na troca de provedor | DECIDED | [01](progression/historico-na-troca-de-provedor.md) |
| Transcrição literal na troca, com teto e aviso de corte | DECIDED | [01](progression/historico-na-troca-de-provedor.md) |
| Uma sessão nativa por provedor | DECIDED | [01](progression/historico-na-troca-de-provedor.md) |
| Agente diz que falta a fonte quando ela ficou antes do corte | DECIDED | [01](progression/historico-na-troca-de-provedor.md) |
| Resumo, extração ou caderno de memória | EXCLUDED | fora — [issue #27](https://github.com/luizbmendonca/openbot/issues/27) |
| Modelos locais | EXCLUDED | fora — evolução [`modelos-locais`](../modelos-locais/PRODUCT-PROGRESSION.md) |

## Ordem e interações

- Uma fase só: a transcrição sem a sessão por provedor deixaria a volta ao provedor anterior pior
  do que a ida, e as duas mexem no mesmo ponto da troca.
- Sem dependência declarada. A evolução `modelos-locais` pode reaproveitar esta fase depois.
