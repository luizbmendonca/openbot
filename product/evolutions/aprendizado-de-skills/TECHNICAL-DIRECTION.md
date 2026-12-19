---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-14T08:50:00Z"
---

# Technical Direction — Aprender procedimentos com o uso

> **Direção em resumo:** separar fato, procedimento e exceção no momento em que a pessoa fala, e
> guardar cada um no seu lugar com o vínculo à mensagem de origem. As skills ficam numa biblioteca
> local com versões. O agente vê um índice curto e lê o corpo só da versão escolhida. A tarefa guarda
> qual versão está em uso para retomar depois de compactar. O gerador de rascunhos é uma peça
> substituível. As escolhas concretas ficam com o Development.

## Leitura e autoridade

Leia o [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) e o [Product Prototype](../../PRODUCT-PROTOTYPE.md).
Este documento é só uma recomendação. Nada aqui bloqueia o desenvolvimento.

## Direções por capacidade

### Classificação e origem

- **Necessidade:** um pedido pode misturar fato, método e exceção.
- **Invariante:** só a pessoa concede autoridade para mudar a forma de trabalho (Product Change).
- **Direção recomendada:** classificar cada trecho e guardar a referência à mensagem de origem. O
  fato vai para a memória de decisões com fonte (issue #27). A exceção fica presa à tarefa. O procedimento vira
  rascunho de skill.
- **Fica com o Development:** o classificador e o modelo usado para ele.

### Sugestão por repetição

- **Necessidade:** sugerir uma skill quando o mesmo procedimento aparece em sessões distintas.
- **Direção recomendada:** o gerador propõe; o Bastion confere as sessões citadas no próprio
  histórico antes de aceitar. Um resumo repetido não conta como sessão nova, e uma fonte sem apoio
  não sustenta a sugestão. O mínimo de sessões é configurável e começa em três.
- **Por quê:** o MemSearch recebe IDs e ocorrências do modelo. Sem conferir, uma sugestão pode se
  apoiar em fontes inventadas.
- **Fica com o Development:** se o gerador é o MemSearch, outro pacote ou um módulo próprio.

### Biblioteca com versões e leitura sob demanda

- **Necessidade:** a pessoa revisa e aprova versões, e o agente usa só a escolhida.
- **Direção recomendada:** cada skill tem ID estável e versões. Rascunhos e rejeitadas ficam fora
  da seleção. O agente recebe um índice com nome e descrição, e o corpo só entra no contexto quando
  aquela versão é lida.
- **Por quê:** mantém o contexto pequeno e torna verificável qual versão foi usada.
- **Fica com o Development:** formato do arquivo, onde fica a biblioteca e como o índice entra em
  cada provedor.

### Retomada com a versão correta

- **Necessidade:** compactar ou reiniciar não troca o procedimento em silêncio.
- **Invariante:** uma ação, uma entrega (Prototype).
- **Direção recomendada:** ao compactar, a tarefa registra skill, versão, passo concluído e
  referência ao resultado. Ao retomar, confere se a versão ainda está disponível e as permissões
  atuais. Uma ação com recibo não é repetida.
- **Falha:** se a versão foi retirada, o procedimento para e a pessoa escolhe como seguir.

### Comparação para ativar

- **Necessidade:** a pessoa decide ativar uma skill aprendida por provedor.
- **Direção recomendada:** medir a mesma tarefa sem skill, com a skill aprendida e com uma escrita
  pela pessoa, com a mesma memória, as mesmas permissões e as mesmas ferramentas. Fixar entradas,
  rubrica, repetições e orçamento antes de gerar a candidata. Registrar acertos, seleções indevidas,
  ações repetidas ou sem permissão e tokens, separando o custo de aprender do custo de usar.
- **Por quê:** o ganho varia por tarefa e por provedor. A comparação informa a decisão da pessoa e
  não bloqueia o desenvolvimento das fases.

## Interação com a base e com outras evoluções

- Usa a memória de decisões da [issue #27](https://github.com/luizbmendonca/openbot/issues/27) e os provedores da evolução `operador-individual`.
- O ciclo de instalar, atualizar e reverter reutiliza o pacote da fase 05 do `operador-individual`.
- A fase 04 usa os modelos locais da evolução `modelos-locais`.
- As versões de skill são a base da publicação em equipe da evolução `colaboracao-multipessoa`.

## Implicações para a Progression

A classificação com origem e a biblioteca com versões aparecem nas primeiras fases. A comparação
para ativar acompanha a última fase como evidência para a decisão da pessoa.

## Estudos opcionais

- [Cenários de teste SK01–SK08](studies/cenarios-de-teste.md). **Leia quando:** for entregar uma
  fase, para escolher os cenários que demonstram o resultado.
