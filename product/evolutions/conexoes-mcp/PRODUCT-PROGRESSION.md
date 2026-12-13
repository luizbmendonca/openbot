---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_development"
updated_at: "2026-12-13T20:00:00Z"
---

# Product Progression — Conexões MCP de um operador

> **Próximo alvo:** [Catálogo e primeira leitura](progression/catalogo-e-primeira-leitura.md)
>
> O owner disse que a Parte 2 está pronta para desenvolvimento, e o merge desta definição na `main`
> é a aprovação. A linha e a primeira fase ficam `ready_for_development`. Uma tarefa de
> Development executa uma fase por vez. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md). A direção técnica local está em
[TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md). Ele não remapeia o produto que não muda.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Catálogo e primeira leitura](progression/catalogo-e-primeira-leitura.md) | A pessoa cadastra um servidor local e um remoto, vê origem e ferramentas, libera uma ferramenta de leitura, e o agente lê um documento sintético. | ready_for_development |
| 02 | [Primeira conexão reaproveitada](progression/primeira-conexao-reaproveitada.md) | A pessoa escolhe um MCP já autorizado no Codex e o agente lê pelo harness, sem novo login. | planned |
| 03 | [Outra origem e conexão direta](progression/outra-origem-e-conexao-direta.md) | A pessoa importa a configuração de outro app com prévia, ou conecta direto com autorização própria. | planned |
| 04 | [Uso por outros modelos e especialistas](progression/uso-por-outros-modelos-e-especialistas.md) | Um especialista ou um modelo local usa a leitura concedida à tarefa, e o host confere a permissão na hora. | planned |
| 05 | [Revogação, escrita e recuperação](progression/revogacao-escrita-e-recuperacao.md) | A pessoa desliga ou revoga uma conexão, confirma escritas, e uma escrita incerta é reconciliada antes de repetir. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Catálogo com origem, transporte, conta e estado | DECIDED | [01](progression/catalogo-e-primeira-leitura.md), [02](progression/primeira-conexao-reaproveitada.md), [03](progression/outra-origem-e-conexao-direta.md) |
| Ferramentas homônimas continuam distinguíveis | DECIDED | [01](progression/catalogo-e-primeira-leitura.md) |
| Reuso pelo harness sem copiar credenciais | DECIDED | [02](progression/primeira-conexao-reaproveitada.md) |
| Importação de configuração sem segredos | DECIDED | [03](progression/outra-origem-e-conexao-direta.md) |
| Conexão direta com autorização própria | DECIDED | [03](progression/outra-origem-e-conexao-direta.md) |
| Concessão por agente e tarefa, conferida na chamada | DECIDED | [01](progression/catalogo-e-primeira-leitura.md), [04](progression/uso-por-outros-modelos-e-especialistas.md) |
| Aviso quando o modo local envia dados para fora | OPEN | [04](progression/uso-por-outros-modelos-e-especialistas.md) |
| Desligar, revogar, escrita confirmada e recuperação | DECIDED | [05](progression/revogacao-escrita-e-recuperacao.md) |
| Conexões compartilhadas entre pessoas | EXCLUDED | fora — Parte 3 |

## Ordem e interações

- A ordem segue o plano original (M1 a M5). A fase 01 cria o catálogo e o ponto de verificação no
  host que as outras reutilizam.
- Depende da evolução `operador-individual`: agente funcional e controle de ferramentas por tarefa.
