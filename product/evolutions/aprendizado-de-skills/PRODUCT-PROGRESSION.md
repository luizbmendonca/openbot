---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_development"
updated_at: "2026-12-14T08:50:00Z"
---

# Product Progression — Aprender procedimentos com o uso

> **Próximo alvo:** [Detectar um procedimento](progression/detectar-um-procedimento.md)
>
> O merge desta definição na `main` é a aprovação do owner. Com ele, a linha e a primeira fase ficam
> `ready_for_development`. Enquanto a PR estiver aberta, este mapa é uma proposta. Uma tarefa de
> Development executa uma fase por vez. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md). A direção técnica local está em
[TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Detectar um procedimento](progression/detectar-um-procedimento.md) | A pessoa ensina um fato, um procedimento e uma exceção na mesma mensagem, e o Bastion guarda cada um no lugar certo e propõe um rascunho de skill com as fontes conferidas. | ready_for_development |
| 02 | [Revisar e encontrar](progression/revisar-e-encontrar.md) | A pessoa revisa um rascunho, rejeita ou aprova uma versão identificável, e o agente encontra e lê só a skill aprovada que serve ao pedido. | planned |
| 03 | [Retomar com a versão correta](progression/retomar-com-a-versao-correta.md) | Depois de compactar e reiniciar no meio de uma revisão de compra, o agente retoma com a mesma versão da skill, a decisão corrigida e um único recibo. | planned |
| 04 | [Usar em outro provedor e ativar](progression/usar-em-outro-provedor-e-ativar.md) | A pessoa usa a mesma skill em Claude, Codex e um modelo local, retoma uma compra num provedor diferente do que a começou e decide, por provedor, se ativa a skill aprendida com base na comparação. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Separar fato, procedimento e exceção com origem | DECIDED | [01](progression/detectar-um-procedimento.md) |
| Sugestão por pedido explícito ou por repetição conferida | DECIDED (mínimo de três sessões: ASSUMED) | [01](progression/detectar-um-procedimento.md) |
| Revisar, rejeitar e aprovar versões | DECIDED | [02](progression/revisar-e-encontrar.md) |
| Índice curto e leitura só da versão escolhida | DECIDED | [02](progression/revisar-e-encontrar.md) |
| Retomar com a versão correta e um único recibo | DECIDED | [03](progression/retomar-com-a-versao-correta.md) |
| Permissões após revogação ou reversão | DECIDED | [03](progression/retomar-com-a-versao-correta.md) |
| Transferência entre provedores | DECIDED | [04](progression/usar-em-outro-provedor-e-ativar.md) |
| Ativação por provedor só com ganho demonstrado | DECIDED | [04](progression/usar-em-outro-provedor-e-ativar.md) |
| Se a skill aprendida supera a condição sem skill | OPEN | [04](progression/usar-em-outro-provedor-e-ativar.md) |
| Publicar skills para outras pessoas | EXCLUDED | fora — Parte 3 |

## Ordem e interações

- As fases seguem os incrementos 1 a 3 do plano original.
- O incremento 4 do plano ("medir transferência") era uma medição. No Shipflow, uma fase precisa
  deixar algo usável, e um benchmark não pode ser fase nem pré-requisito. Por isso a fase 04 entrega
  o uso em outro provedor e a decisão de ativar, e a comparação (SK07) vira a evidência dessa
  decisão. A regra do owner continua a mesma: só ativa com ganho demonstrado.
- Depende da evolução `operador-individual` (provedores da fase 01 e pacote da fase 05) e da
  memória própria do Bastion ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)). A fase 04 depende também da evolução `modelos-locais`.
