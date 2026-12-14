---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-14T16:00:00Z"
---

# Product Progression — Um operador que continua o trabalho

> **Próximo alvo:** nenhuma fase pendente. A linha está `ready_for_deploy`.
>
> Em 13/12/2026 o owner ordenou as fases e escolheu começar por mais provedores. A linha e a fase
> 01 ficam `ready_for_development`. Uma tarefa de Development executa uma fase por vez.
>
> Em 14/12/2026 o owner decidiu desenvolver as fases 01 e 02 em paralelo, cada uma numa tarefa
> própria. A fase 02 também fica `ready_for_development`, com a `main` como base. O próximo alvo
> continua sendo a fase 01; a fase 02 é a segunda tarefa em paralelo.
>
> Em 14/12/2026 a fase 02 foi implementada, testada e validada de forma independente. A linha
> continua `ready_for_development` porque a fase 01 ainda está em desenvolvimento.
>
> Em 14/12/2026 o owner liberou a fase 03 para definição e desenvolvimento em paralelo com a 01,
> numa tarefa própria com a `main` como base. A fase 03 fica `ready_for_development`. O próximo
> alvo continua sendo a fase 01.
>
> Em 14/12/2026 o owner pediu para definir e desenvolver a fase 04 em tarefa própria, em paralelo
> com as outras. A fase 04 fica `ready_for_development`, com a `main` como base. O caso dele: uma
> rotina roda às 8h e o resultado chega no Gmail, sem envio duplicado.
>
> Em 14/12/2026 o desenvolvimento da fase 03 começou, e a linha passou a `in_development`. No
> mesmo dia a fase 03 foi implementada, testada no app real e validada de forma independente. A
> linha continua `in_development` porque as fases 01 e 04 ainda estão em desenvolvimento.
> Depois de ver a primeira versão, o owner pediu a sessão filha com as ferramentas do agente,
> leitura de qualquer página e uma barra lateral com as sessões filhas do agente. A fase 03 voltou
> a `in_development` e, no mesmo dia, a nova versão foi implementada, testada no app real e
> validada de forma independente. A fase 03 fica `delivered`.
>
> Em 14/12/2026 a fase 04 foi implementada, testada e validada de forma independente, e o roteiro
> do owner rodou no app real com Gmail simulado. Falta conferir com uma conta Gmail real que o
> Gmail mantém o identificador da mensagem e a encontra na busca. A linha continua
> `in_development` porque as fases 01 e 03 ainda estão em desenvolvimento.
>
> Em 14/12/2026 o owner reordenou o fim do plano. O instalador passa a ser o próximo passo e
> fecha a primeira versão empacotada, para ele testar no mundo real. A antiga fase 05
> (autorizações, prazos e recibos) saiu: a data de fim de uma rotina virou um ajuste do agendador,
> o prazo de guarda foi para a [issue #27](https://github.com/luizbmendonca/openbot/issues/27) e a
> autorização com prazo ou uso único espera uma ação de risco maior. Os modelos locais viraram a
> evolução própria [`modelos-locais`](../modelos-locais/PRODUCT-PROGRESSION.md). A fase de pacote
> fica `ready_for_development` e começa quando as fases 01 e 03 terminarem.
>
> Em 14/12/2026 o owner pediu ajustes no agendador, já entregue na PR #32: agenda por intervalo e
> por dias da semana, pergunta ao reabrir sobre disparos perdidos, webhook com conteúdo e data de
> fim. A fase 02 volta a `in_development` até esses ajustes entrarem.
>
> Em 14/12/2026 o Development começou a fase 01 pelo GitHub Copilot como agente completo, escolha
> do owner (fase 01 `in_development`).
>
> Em 14/12/2026 os ajustes do agendador foram implementados, validados de forma independente e
> testados no Mac do owner com o Codex respondendo de verdade. A fase 02 volta a `delivered`.
>
> Em 14/12/2026 o owner pediu para começar a fase 05 já, com o modelo de reserva e o Grok na
> `main`, sem esperar o fim da fase 01. O Development da fase 05 começou (fase 05
> `in_development`).
> O owner decidiu que, no Mac, o Bastion só avisa da versão nova e abre o download: sem Developer
> ID, o Mac não aceita uma atualização instalada pelo próprio app. No Windows a atualização
> continua dentro do app. No mesmo dia a fase foi implementada, testada e validada de forma
> independente. Falta o owner instalar o pacote no Mac e exercitar a atualização e a restauração,
> então a fase continua `in_development`.
>
> Em 14/12/2026 a fase 05 foi entregue (PRs #48 e #50, release v0.2.0 instalada pelo owner). A
> fase 05 fica `delivered`. O teste de atualização da 0.2.0 para a 0.2.1 fica para quando a 0.2.1
> sair com o Grok.
>
> Em 14/12/2026 o GitHub Copilot (PR #31) e o modelo de reserva (PR #42) entraram na `main`,
> testados no Mac do owner. O teste do Gemini no Mac mostrou que o Google não aceita mais login
> pessoal no Gemini CLI desde 18/06/2026, então o Gemini passou a rodar pelo Antigravity CLI
> (`agy acp`), com o mesmo adaptador ACP e a conta Google da pessoa. O owner não tem Gemini,
> Antigravity nem Grok, e decidiu que Gemini e Grok entram implementados sem teste real, marcados
> como beta no app, com uma issue para testar cada um depois. Gemini e Grok foram entregues na
> mesma PR (#49), e não uma por provedor, porque ambos usam o mesmo adaptador e nenhum tem teste
> real a separar. A fase foi implementada, testada por testes automatizados e validada de forma
> independente. A fase 01 fica `delivered`, e a linha passa a `ready_for_deploy`.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e o OpenBot v0.1.11. O código do piloto no branch
`codex/implementacao-operador-individual` é a referência de implementação de cada fase.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Mais provedores](progression/mais-provedores.md) | GitHub Copilot, Gemini e Grok viram opções de provedor de um agente, com modelo de reserva e consumo visível. | delivered |
| 02 | [Rotinas e webhooks](progression/rotinas-e-webhooks.md) | O agendador: o mesmo trabalho dispara à mão, por agenda ou por evento, com uma entrega por disparo. | delivered |
| 03 | [Pesquisa delegada com fontes](progression/pesquisa-delegada-com-fontes.md) | O agente abre uma sessão filha para pesquisar e a conversa recebe achados, fontes e lacunas. | delivered |
| 04 | [Publicação por conector pessoal](progression/publicacao-por-conector-pessoal.md) | O resultado de uma rotina ou conversa chega ao Gmail da pessoa, com aprovação, recibo e sem envio duplicado. | delivered |
| 05 | [Pacote e atualização](progression/pacote-e-atualizacao.md) | A pessoa instala a primeira versão do Bastion por um pacote próprio e atualiza sem perder agentes e conversas. | delivered |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Memória da conversa é a do provedor, sem seletor | DECIDED | todas |
| GitHub Copilot, Gemini, Grok, modelo de reserva e consumo | DECIDED | [01](progression/mais-provedores.md) |
| Rotinas por agenda e evento, uma entrega por disparo | DECIDED | [02](progression/rotinas-e-webhooks.md) |
| Pesquisa em sessão filha com fontes | DECIDED | [03](progression/pesquisa-delegada-com-fontes.md) |
| Publicação com aprovação e reconciliação | DECIDED | [04](progression/publicacao-por-conector-pessoal.md) |
| Data de fim de uma rotina | DECIDED | ajuste do agendador, antes da [05](progression/pacote-e-atualizacao.md) |
| Pacote e atualização próprios, primeira versão para uso real | DECIDED | [05](progression/pacote-e-atualizacao.md) |
| Autorização com prazo e uso único, conferida na ação | EXCLUDED | fora — volta com a primeira ação de risco maior (envio a terceiros, compra, revisão entre pessoas) |
| Prazo de guarda de uma informação, com recibo | EXCLUDED | fora — depende de memória própria, [issue #27](https://github.com/luizbmendonca/openbot/issues/27) |
| Modelos locais e troca de provedor na mesma conversa | EXCLUDED | fora — evolução [`modelos-locais`](../modelos-locais/PRODUCT-PROGRESSION.md) |
| Memória própria, seletor de estratégia e Siesta | EXCLUDED | fora — [issue #27](https://github.com/luizbmendonca/openbot/issues/27) |
| Conexões MCP | EXCLUDED | fora — evolução `conexoes-mcp` |
| Aprendizado de skills | EXCLUDED | fora — evolução `aprendizado-de-skills` |

## Ordem e interações

- A ordem é a prioridade do owner: provedores, agendador, pesquisa delegada, e o resto depois.
- As fases 01 e 02 correm em paralelo por decisão do owner em 14/12/2026. A fase 02 não usa os
  provedores novos: uma rotina fala com o agente pelo provedor que ele já tiver. Quem chegar
  depois na `main` faz o rebase dos arquivos compartilhados.
- A fase 03 também corre em paralelo com a 01, por decisão do owner em 14/12/2026. A pesquisa usa o
  provedor que o agente já tiver.
- A fase 01 é quase toda construção nova. O piloto não tem versão autenticada desses provedores.
- A fase 02 é a mais importante para o owner e a mais fácil de trazer do piloto, porque não depende
  da memória OpenBot.
- A fase 04 só faz sentido depois da 02, porque o envio mais comum é o resultado de uma rotina.
  Com a 02 na `main`, a 04 corre em paralelo com as fases 01 e 03.
- Em 14/12/2026 o owner decidiu que a fase 05 (pacote) vem logo depois das fases 01 e 03, e que a
  primeira versão para uso real sai sem modelos locais.
- Antes do pacote entra um ajuste pequeno do agendador, numa PR própria: a rotina pode ter data de
  fim ("todo dia às 8h até 15 de janeiro"). Depois dela, nenhum disparo acontece. A fase 02
  continua `delivered`; o ajuste não muda o que ela entregou.
- Cada fase é uma PR própria contra a `main`.
