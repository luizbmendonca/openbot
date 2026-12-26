---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-13T20:00:00Z"
---

# Technical Direction — Bastion para várias pessoas

> **Direção em resumo:** o host é a fonte da verdade sobre quem é cada pessoa, o que ela pode ver e
> o que ela pode aprovar. Toda leitura, preparação de contexto, notificação e envio confere a
> audiência vigente no host, inclusive o trabalho de agentes já em andamento. Aprovações apontam
> para uma versão e um destino exatos. As escolhas concretas ficam com o Development.

## Leitura e autoridade

Leia o [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) e o [Product Prototype](../../PRODUCT-PROTOTYPE.md).
Este documento é só uma recomendação. Nada aqui bloqueia o desenvolvimento.

## Direções por capacidade

### Identidade e convite

- **Necessidade:** cada pessoa entra com sua sessão e assina suas ações.
- **Direção recomendada:** convites de uso único com expiração e cancelamento. Cada ação registra o
  autor. As sessões de cliente são independentes e conectam ao mesmo host.
- **Fica com o Development:** o formato do convite e onde a sessão é guardada.
- **Falha:** um convite cancelado ou vencido é recusado, sem revelar se o nome existe.

### Audiência por canal e conversa

- **Necessidade:** cada pessoa vê só o que foi compartilhado com ela.
- **Invariante:** conversas diretas e documentos privados ficam com seus destinatários.
- **Direção recomendada:** a audiência é calculada no host a cada leitura, busca, anexo e montagem de
  contexto para um agente, nunca só no cliente. O histórico visível ao entrar segue a política
  escolhida no convite ao canal.
- **Por quê:** um agente pode juntar material de várias fontes numa síntese, e a síntese não pode
  vazar o que o destinatário não podia ler.
- **Fica com o Development:** como representar a política e como filtrar a busca.

### Revisão com versão e destino

- **Necessidade:** saber quem preparou, quem aprovou, o quê e para onde.
- **Invariante:** uma ação, uma entrega (Prototype).
- **Direção recomendada:** cada aprovação aponta para o hash ou ID da versão e para o destino. Se a
  versão ou o destino mudar, a aprovação deixa de valer e a entrega volta para revisão. Duas pessoas
  tentando assumir ou aprovar ao mesmo tempo resolvem para uma decisão vigente identificável.
- **Fica com o Development:** o controle de concorrência.

### Revogação durante uma tarefa

- **Necessidade:** retirar alguém e ter efeito imediato.
- **Direção recomendada:** a revogação vale para sessões abertas, links de arquivo, notificações,
  ações pendentes e o retorno tardio de agentes. A autorização vigente é conferida de novo antes de
  preparar contexto e antes de efetivar o envio. O histórico guarda a autoria anterior.
- **Falha:** material já baixado fica registrado como cópia anterior, fora do alcance do host.

### Host da equipe

- **Necessidade:** o trabalho continua sem o computador de quem o criou.
- **Direção recomendada:** um host conserva fila, rotinas, aprovações e versões. Clientes desktop e
  web reconectam e veem o mesmo estado. Restaurar um backup reapresenta fila, versão, responsável,
  autorização e pendência de forma coerente.
- **Fica com o Development:** onde o host roda, como a rede é exposta e o formato do backup.

## Interação com a base e com outras evoluções

- A v0.1.11 é de uma pessoa só. Partes de equipe da revisão `a6fe240` (Apache 2.0) podem ser
  avaliadas e adotadas, mantendo o desktop individual utilizável.
- O conector com várias pessoas estende as conexões por pessoa da evolução `conexoes-mcp`.
- A publicação de habilidades usa as versões de skill da evolução `aprendizado-de-skills`.

## Implicações para a Progression

A audiência no host e a aprovação por versão aparecem nas primeiras fases e são reutilizadas por
todas as seguintes.

## Estudos opcionais

- [Cenários de teste T01–T07](studies/cenarios-de-teste.md). **Leia quando:** for entregar uma fase,
  para escolher os cenários que demonstram o resultado.
