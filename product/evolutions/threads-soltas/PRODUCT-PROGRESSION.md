---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-27T14:10:00Z"
---

# Product Progression — Threads soltas

> **Próximo alvo:** [Rotinas e transformar em agente](progression/rotinas-e-transformar.md)
>
> As fases 01 (PR #73, 19/12/2026) e 02 (PR #83, 26/12/2026) estão na `main`. O owner pediu para
> finalizar as threads em 27/12/2026, e a fase 03, a última deste mapa, foi construída e validada
> nesse dia. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e a `main` de 19/12/2026 (versão 0.4.0). A direção
técnica local está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md) e é só recomendação.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Abrir uma thread solta](progression/abrir-thread-solta.md) | Threads fica abaixo de Agents. A pessoa abre uma thread sem criar agente, escolhe o modelo e conversa com tudo o que a conversa de um agente tem. Subagents mostra a pesquisa delegada da thread e Context guarda um prompt só dela. Renomear, apagar e reiniciar o app funcionam. Nenhum agente novo aparece. | delivered |
| 02 | [Escolher um agente na thread](progression/agente-na-thread.md) | A pessoa escolhe, troca ou tira um agente da thread. A thread segue o prompt, o contexto e as conexões dele, com histórico próprio e nota a cada troca. A conversa principal do agente não muda. | delivered |
| 03 | [Rotinas e transformar em agente](progression/rotinas-e-transformar.md) | A aba Routines da thread cria rotinas que entregam o pedido na thread. Uma thread que vale a pena vira agente, com o histórico. | delivered |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Área Threads abaixo de Agents, com lista, busca e estados | DECIDED | [01](progression/abrir-thread-solta.md) |
| Abrir thread solta sem criar agente | DECIDED | [01](progression/abrir-thread-solta.md) |
| Conversa igual à de um agente (fila, anexos, navegador, compactação, provedor) | DECIDED | [01](progression/abrir-thread-solta.md) |
| Painel com Subagents e Context na thread | DECIDED | [01](progression/abrir-thread-solta.md) |
| Aba Routines na thread | DECIDED | [03](progression/rotinas-e-transformar.md) |
| Título automático, renomear e apagar | ASSUMED | [01](progression/abrir-thread-solta.md) |
| Pasta de trabalho própria da thread | ASSUMED | [01](progression/abrir-thread-solta.md) |
| Escolher um agente na thread | DECIDED | [02](progression/agente-na-thread.md) |
| Histórico próprio com agente escolhido | DECIDED | [02](progression/agente-na-thread.md) |
| Trocar e tirar o agente, com nota no histórico | ASSUMED | [02](progression/agente-na-thread.md) |
| Context da thread com agente edita o agente | ASSUMED | [02](progression/agente-na-thread.md) |
| Transformar thread em agente | ASSUMED | [03](progression/rotinas-e-transformar.md) |
| Subagentes que são agentes específicos, vários ao mesmo tempo | DECIDED | [01](progression/abrir-thread-solta.md) |
| Vários agentes respondendo juntos na conversa principal (chat em grupo ou `@`) | EXCLUDED | fora — a conversa principal segue um agente por vez; subagentes não são limitados. O owner achou a ideia boa para uma evolução futura |
| Thread como membro da equipe (mensagens, pesquisa recebida, workflow) | EXCLUDED | fora — quem recebe trabalho é agente |
| Pastas, projetos, arquivar e fixar | EXCLUDED | fora — lista única com busca |

## Ordem e interações

- A fase 01 já entrega o pedido central (thread solta com o mesmo painel) e é a maior, porque nela
  a mesma máquina de conversa passa a servir agente e thread.
- A fase 02 vem em seguida porque é a segunda parte do pedido e depende só da 01.
- A fase 03 junta Routines e "Transformar em agente": as duas fecham o "tudo igual" e são as mais
  revisáveis.
- Cada fase é uma PR própria contra a `main`.
