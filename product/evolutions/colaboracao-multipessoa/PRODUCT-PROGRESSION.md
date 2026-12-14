---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_development"
updated_at: "2026-12-13T20:00:00Z"
---

# Product Progression — Bastion para várias pessoas

> **Próximo alvo:** [Identidade e convite](progression/identidade-e-convite.md)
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
| 01 | [Identidade e convite](progression/identidade-e-convite.md) | Quem é responsável pela equipe convida Bruno pelo nome, Bruno entra com sua própria sessão e aparece como autor das próprias ações. | ready_for_development |
| 02 | [Canal e compartilhamento](progression/canal-e-compartilhamento.md) | Ana cria um canal com Bruno e dois agentes, compartilha um relatório, e cada pessoa vê só o histórico e os anexos que lhe cabem. | planned |
| 03 | [Revisão entre pessoas](progression/revisao-entre-pessoas.md) | O relatório passa de preparação para revisão com responsável em cada etapa, e Ana e Bruno conseguem apontar quem preparou e quem aprovou qual versão para qual destino. | planned |
| 04 | [Revogação](progression/revogacao.md) | O responsável retira Bruno do canal durante uma tarefa, e novas leituras, notificações e aprovações de Bruno param, inclusive o retorno tardio de um agente. | planned |
| 05 | [Delegação e memória compartilhadas](progression/delegacao-e-memoria-compartilhadas.md) | O coordenador delega a especialistas com as permissões da tarefa e retoma o relatório com a decisão compartilhada vigente, respeitando a audiência atual. | planned |
| 06 | [Execução remota da equipe](progression/execucao-remota-da-equipe.md) | Com o notebook de Ana desligado, uma rotina termina no host da equipe e Bruno revisa a entrega pelo navegador. | planned |
| 07 | [Primeiro conector com várias pessoas](progression/primeiro-conector-com-varias-pessoas.md) | Uma conversa num serviço que a equipe já usa chega ao agente designado, e a resposta volta uma vez à conversa de origem, respeitando o poder de cada participante. | planned |
| 08 | [Revisão pelo telefone](progression/revisao-pelo-telefone.md) | Bruno abre uma notificação no telefone e vê a versão que pede sua decisão e o estado atual da tarefa. | planned |
| 09 | [Distribuição de conhecimento](progression/distribuicao-de-conhecimento.md) | A equipe publica uma habilidade revisada num catálogo interno, e outra pessoa a instala com autoria e versão, sem acesso aos arquivos usados para criá-la. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Identidade, convite e autoria por pessoa | DECIDED | [01](progression/identidade-e-convite.md) |
| Canal com audiência e histórico visível definidos | DECIDED | [02](progression/canal-e-compartilhamento.md) |
| Aprovação com responsável, versão e destino | DECIDED | [03](progression/revisao-entre-pessoas.md), [08](progression/revisao-pelo-telefone.md) |
| Revogação reaplicada a sessões, links, pendências e agentes | DECIDED | [04](progression/revogacao.md), [05](progression/delegacao-e-memoria-compartilhadas.md) |
| Delegação e memória compartilhadas entre pessoas | DECIDED | [05](progression/delegacao-e-memoria-compartilhadas.md) |
| Host da equipe com cliente web | DECIDED | [06](progression/execucao-remota-da-equipe.md) |
| Primeiro conector com várias pessoas | OPEN (qual serviço) | [07](progression/primeiro-conector-com-varias-pessoas.md) |
| Revisão pelo telefone pela web móvel | DECIDED | [08](progression/revisao-pelo-telefone.md) |
| Apps de telefone dedicados | OPEN | fora — depende do uso da web móvel |
| Publicação de habilidade no catálogo interno | DECIDED | [09](progression/distribuicao-de-conhecimento.md) |
| Arquivos já baixados antes da revogação | EXCLUDED | fora — ficam sob a política da empresa |

## Ordem e interações

- As fases 01 a 04 são a primeira entrega compartilhada do plano original. As fases 05 a 09 são a
  expansão "conforme o piloto". O uso das primeiras orienta a ordem e o serviço das seguintes.
- Depende das evoluções `operador-individual` e `conexoes-mcp`. A fase 09 depende também de
  `aprendizado-de-skills`.
