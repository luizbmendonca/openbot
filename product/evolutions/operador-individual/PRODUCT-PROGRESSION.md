---
schema_version: "product-progression/1"
product_id: "bastion"
status: "shaping"
updated_at: "2026-12-14T01:15:00Z"
---

# Product Progression — Um operador que continua o trabalho

> **Próximo alvo proposto:** [Modelos locais na mesma conversa](progression/modelos-locais-na-mesma-conversa.md)
>
> O mapa está em `shaping` e todas as fases estão `planned`. O owner escolhe ou ajusta o alvo. A
> recomendação é começar depois do merge da PR #25, que mexe na mesma região do código.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e o OpenBot v0.1.11. O código do piloto no branch
`codex/implementacao-operador-individual` é a referência de implementação de cada fase.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Modelos locais na mesma conversa](progression/modelos-locais-na-mesma-conversa.md) | A pessoa conversa com Ollama ou LM Studio sem internet e troca de provedor sem perder a conversa. | planned |
| 02 | [Autorizações, prazos e recibos](progression/autorizacoes-prazos-e-recibos.md) | A pessoa autoriza com prazo, define a guarda de uma informação e vê o recibo. O app confere na hora da ação. | planned |
| 03 | [Pesquisa delegada com fontes](progression/pesquisa-delegada-com-fontes.md) | O agente pesquisa numa sessão filha e a conversa recebe achados, fontes e lacunas. | planned |
| 04 | [Rotinas e webhooks](progression/rotinas-e-webhooks.md) | O mesmo trabalho dispara à mão, por agenda ou por evento, com uma entrega por disparo. | planned |
| 05 | [Publicação por conector pessoal](progression/publicacao-por-conector-pessoal.md) | A pessoa envia um resultado por e-mail com aprovação, e um envio incerto é reconciliado. | planned |
| 06 | [Mais provedores](progression/mais-provedores.md) | Gemini, Grok e GitHub Copilot entram pelo mesmo contrato, com modelo de reserva e consumo visível. | planned |
| 07 | [Pacote e atualização](progression/pacote-e-atualizacao.md) | A pessoa instala o Bastion por um pacote próprio e atualiza sem perder o perfil. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Memória da conversa é a do provedor, sem seletor | DECIDED | todas |
| Modelos locais e troca de provedor na mesma conversa | DECIDED | [01](progression/modelos-locais-na-mesma-conversa.md) |
| Agente diz que falta a fonte depois de uma troca | EVIDENCED | [01](progression/modelos-locais-na-mesma-conversa.md) |
| Autorização com prazo e uso único, conferida na ação | DECIDED | [02](progression/autorizacoes-prazos-e-recibos.md), [05](progression/publicacao-por-conector-pessoal.md) |
| Prazo de guarda por fonte, com recibo | DECIDED | [02](progression/autorizacoes-prazos-e-recibos.md) |
| Pedido de prazo interpretado pelo modelo e validado pelo app | ASSUMED | [02](progression/autorizacoes-prazos-e-recibos.md) |
| Pesquisa em sessão filha com fontes | DECIDED | [03](progression/pesquisa-delegada-com-fontes.md) |
| Rotinas por agenda e evento, uma entrega por disparo | DECIDED | [04](progression/rotinas-e-webhooks.md) |
| Publicação com recibo e reconciliação | DECIDED | [05](progression/publicacao-por-conector-pessoal.md) |
| Gemini, Grok, Copilot, modelo de reserva e consumo | DECIDED | [06](progression/mais-provedores.md) |
| Pacote e atualização próprios | OPEN | [07](progression/pacote-e-atualizacao.md) |
| Memória própria, seletor de estratégia e Siesta | EXCLUDED | fora — [issue #27](https://github.com/luizbmendonca/openbot/issues/27) |
| Conexões MCP | EXCLUDED | fora — evolução `conexoes-mcp` |
| Aprendizado de skills | EXCLUDED | fora — evolução `aprendizado-de-skills` |

## Ordem e interações

- A fase 01 vem primeiro porque as outras precisam funcionar em qualquer provedor.
- A fase 02 vem antes de 03, 04 e 05 porque elas usam autorização e recibo.
- As fases 04 e 05 são as mais fáceis de trazer do piloto, porque não dependem da memória OpenBot.
  O owner pode adiantá-las sem quebrar a ordem das demais.
- Cada fase é uma PR própria contra a `main`.
