---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-14T01:45:00Z"
---

# Product Progression — Conexões MCP de um operador

> **Próximo alvo:** [Assistente de configuração e primeira ligação com o Codex](progression/assistente-e-primeira-ligacao-codex.md)
>
> Em 13/12/2026 o owner disse que a Parte 2 está pronta para desenvolvimento e pediu para começar
> já, em paralelo à Parte 1. A linha e a primeira fase ficaram `ready_for_development`; em 13/12/2026 o Development começou a fase 01 (linha e fase `in_development`). Em 13/12/2026 a fase 01 foi entregue: testes automatizados, validação independente e o exercício MCP04 na máquina do owner (Codex 0.171 logado, Google Drive real, agentes Codex e Claude) passaram. Linha `ready_for_deploy`, fase 01 `delivered`. Ainda em 13/12/2026, antes do merge, o owner incluiu na fase 01 "trazer todos os MCPs do Codex de uma vez"; linha e fase voltaram para `in_development`. Em 14/12/2026 o "trazer todos" passou no Mac do owner (15 conexões, 14 disponíveis); apps de finanças e controle da conta vêm desmarcados e os servidores internos do Codex não são oferecidos. Linha `ready_for_deploy`, fase 01 `delivered`. Uma tarefa de
> Development executa uma fase por vez. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e o OpenBot v0.1.11. A direção técnica local está
em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md). Ele não remapeia o produto que não muda.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Assistente de configuração e primeira ligação com o Codex](progression/assistente-e-primeira-ligacao-codex.md) | A pessoa pede numa conversa um MCP que já está no Codex, confirma a prévia, e qualquer agente lê um documento sintético por ele, sem novo login e sem nada copiado. Também traz todos os MCPs do Codex de uma vez, numa prévia única. | delivered |
| 02 | [Qualquer origem, inclusive ferramenta corporativa](progression/qualquer-origem-e-ferramenta-corporativa.md) | Conexões vira o lugar central com três grupos (ligados, disponíveis nas origens, configurados direto). A pessoa liga um ou todos os MCPs de outro programa ou de uma ferramenta corporativa, e cadastra um MCP direto no Bastion como caminho normal. | planned |
| 03 | [Conexões que se mantêm](progression/conexoes-que-se-mantem.md) | As conexões sobrevivem ao reinício, mostram quando a origem precisa de novo login, ferramentas de mesmo nome mostram a origem, a pessoa remove uma ligação sem mexer na origem e vê, só para consulta, os MCPs configurados direto no Claude. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Assistente conversacional de configuração com instruções embutidas | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Ligar à origem sem copiar segredos, com a origem renovando as permissões | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Codex como primeira origem | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) |
| Origem genérica: outro app ou ferramenta corporativa | DECIDED | [02](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Tela central de Conexões com ligados, disponíveis nas origens e configurados direto | DECIDED | [02](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Ligar todos os MCPs de uma origem de uma vez | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) (Codex), [02](progression/qualquer-origem-e-ferramenta-corporativa.md) (outras origens e pela tela) |
| Consulta aos MCPs configurados direto no Claude na mesma tela | INFERRED | [03](progression/conexoes-que-se-mantem.md) |
| Conexão direta como caminho normal de cadastro | DECIDED | [02](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Prévia antes de salvar e teste de leitura antes de "disponível" | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) |
| Estados disponível, precisa conectar na origem e indisponível, com motivo | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [03](progression/conexoes-que-se-mantem.md) |
| Todas as conexões disponíveis para todos os agentes | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) |
| Ferramentas de mesmo nome distinguíveis pela origem | DECIDED | [03](progression/conexoes-que-se-mantem.md) |
| Remover a ligação sem revogar na origem | DECIDED | [03](progression/conexoes-que-se-mantem.md) |
| Conectores do ChatGPT e do claude.ai | OPEN | [02](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Controle por agente e tarefa, escrita confirmada e reconciliação | EXCLUDED | fora — [issue #23](https://github.com/luizbmendonca/openbot/issues/23) |
| Conexões compartilhadas entre pessoas | EXCLUDED | fora — Parte 3 |

## Ordem e interações

- A fase 01 entrega o ciclo completo com uma origem só (Codex). A fase 02 transforma Conexões no
  lugar central e generaliza o mesmo assistente para qualquer origem e para o cadastro direto. A
  fase 03 cuida do que acontece com o tempo e completa a visão com os MCPs configurados direto no Claude.
- Ajuste de 14/12/2026: o owner pediu a tela central e o cadastro direto como caminho normal. As
  fases 02 e 03 foram ampliadas; a ordem não mudou.
- Sem dependência de outra evolução. Usa os agentes da v0.1.11 e pode correr em paralelo à Parte 1.
