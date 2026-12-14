---
schema_version: "product-progression/1"
product_id: "bastion"
status: "in_development"
updated_at: "2026-12-14T05:00:00Z"
---

# Product Progression — Um operador que continua o trabalho

> **Próximo alvo:** [Mais provedores](progression/mais-provedores.md)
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
> a `in_development`.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e o OpenBot v0.1.11. O código do piloto no branch
`codex/implementacao-operador-individual` é a referência de implementação de cada fase.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Mais provedores](progression/mais-provedores.md) | GitHub Copilot, Gemini e Grok viram opções de provedor de um agente, com modelo de reserva e consumo visível. | ready_for_development |
| 02 | [Rotinas e webhooks](progression/rotinas-e-webhooks.md) | O agendador: o mesmo trabalho dispara à mão, por agenda ou por evento, com uma entrega por disparo. | delivered |
| 03 | [Pesquisa delegada com fontes](progression/pesquisa-delegada-com-fontes.md) | O agente abre uma sessão filha para pesquisar e a conversa recebe achados, fontes e lacunas. | in_development |
| 04 | [Publicação por conector pessoal](progression/publicacao-por-conector-pessoal.md) | O resultado de uma rotina ou conversa chega ao Gmail da pessoa, com aprovação, recibo e sem envio duplicado. | ready_for_development |
| 05 | [Autorizações, prazos e recibos](progression/autorizacoes-prazos-e-recibos.md) | A pessoa autoriza com prazo, define a guarda de uma informação e vê o recibo. O app confere na hora da ação. | planned |
| 06 | [Modelos locais na mesma conversa](progression/modelos-locais-na-mesma-conversa.md) | A pessoa conversa com Ollama ou LM Studio sem internet e troca de provedor sem perder a conversa. | planned |
| 07 | [Pacote e atualização](progression/pacote-e-atualizacao.md) | A pessoa instala o Bastion por um pacote próprio e atualiza sem perder o perfil. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Memória da conversa é a do provedor, sem seletor | DECIDED | todas |
| GitHub Copilot, Gemini, Grok, modelo de reserva e consumo | DECIDED | [01](progression/mais-provedores.md) |
| Rotinas por agenda e evento, uma entrega por disparo | DECIDED | [02](progression/rotinas-e-webhooks.md) |
| Pesquisa em sessão filha com fontes | DECIDED | [03](progression/pesquisa-delegada-com-fontes.md) |
| Publicação com aprovação e reconciliação | DECIDED | [04](progression/publicacao-por-conector-pessoal.md) |
| Autorização com prazo e uso único, conferida na ação | DECIDED | [05](progression/autorizacoes-prazos-e-recibos.md) |
| Prazo de guarda por fonte, com recibo | DECIDED | [05](progression/autorizacoes-prazos-e-recibos.md) |
| Pedido de prazo interpretado pelo modelo e validado pelo app | ASSUMED | [05](progression/autorizacoes-prazos-e-recibos.md) |
| Modelos locais e troca de provedor na mesma conversa | DECIDED | [06](progression/modelos-locais-na-mesma-conversa.md) |
| Agente diz que falta a fonte depois de uma troca | EVIDENCED | [06](progression/modelos-locais-na-mesma-conversa.md) |
| Pacote e atualização próprios | OPEN | [07](progression/pacote-e-atualizacao.md) |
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
- A fase 05 chega depois e passa a valer para as rotinas e publicações já entregues.
- Cada fase é uma PR própria contra a `main`.
