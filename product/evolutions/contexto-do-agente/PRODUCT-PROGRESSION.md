---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-27T13:00:00Z"
---

# Product Progression — Criação guiada e contexto do agente

> **Próximo alvo:** [Notas e arquivos como contexto](progression/notas-e-arquivos.md)
>
> A fase 01 está `delivered` desde 14/12/2026. Em 27/12/2026 o owner pediu para continuar a
> evolução. A fase 02 está `delivered` e a linha está `ready_for_deploy`. Uma tarefa de Development
> executa uma fase por vez. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md). Ele não remapeia o produto que não muda.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Criação guiada e prompt na aba Context](progression/criacao-guiada-e-prompt.md) | A pessoa cria um agente com nome e propósito, responde a até três perguntas, revisa o prompt proposto e salva. Na aba Context, ao lado de Subagents, ela vê e edita esse prompt, e a próxima resposta já segue a versão nova. | delivered |
| 02 | [Notas e arquivos como contexto](progression/notas-e-arquivos.md) | Na aba Context a pessoa acrescenta notas e arquivos ao agente. O agente segue as notas, lê um arquivo quando a tarefa pede, diz qual item usou, para de usar o que foi removido, e sugere notas que só entram com aprovação. | delivered |
| 03 | [Ajustar o agente conversando](progression/ajustar-conversando.md) | Da aba, a pessoa pede ao agente para refinar o prompt. Ele pergunta, mostra o que muda, e ela aceita, edita ou descarta. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Criação guiada com nome, propósito e modelo | DECIDED | [01](progression/criacao-guiada-e-prompt.md) |
| Agente faz até três perguntas na criação | DECIDED | [01](progression/criacao-guiada-e-prompt.md) |
| Prompt inicial proposto pelo agente e salvo só com confirmação | DECIDED | [01](progression/criacao-guiada-e-prompt.md) |
| Aba Context ao lado de Subagents, com o prompt editável | DECIDED | [01](progression/criacao-guiada-e-prompt.md) |
| Description de hoje vira o prompt, sem perda | ASSUMED | [01](progression/criacao-guiada-e-prompt.md) |
| Notas e arquivos de contexto por agente | DECIDED | [02](progression/notas-e-arquivos.md) |
| Agente diz qual item de contexto usou | INFERRED | [02](progression/notas-e-arquivos.md) |
| Ajustar o prompt conversando, com prévia do que muda | INFERRED | [03](progression/ajustar-conversando.md) |
| Agente sugerir uma nota durante o trabalho, com aprovação da pessoa | DECIDED | [02](progression/notas-e-arquivos.md) |
| Memória própria, caderno e passagem entre provedores | EXCLUDED | fora — [issue #27](https://github.com/luizbmendonca/openbot/issues/27) |
| Contexto compartilhado entre agentes | EXCLUDED | fora — a pasta compartilhada já cobre |

## Ordem e interações

- A fase 01 vem primeiro porque cria o lugar (a aba) e o primeiro conteúdo dele (o prompt). Sem
  ela, notas e arquivos não têm onde morar.
- A fase 03 vem por último porque reaproveita as perguntas da fase 01 sobre um agente que já existe
  e já tem contexto.
- A aba nasce ao lado da lista **Subagents** da fase 03 da evolução `operador-individual`
  ([PR #35](https://github.com/luizbmendonca/openbot/pull/35)). Se essa lista ainda não estiver na
  `main`, a aba abre sozinha no painel direito. Não bloqueia.
