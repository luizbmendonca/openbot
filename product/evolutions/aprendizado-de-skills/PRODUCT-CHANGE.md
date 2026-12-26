---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "aprendizado-de-skills"
updated_at: "2026-12-14T08:50:00Z"
---

# Product Change — Aprender procedimentos com o uso

> **Leitura atual:** Quando a pessoa ensina uma forma de trabalhar, o Bastion reconhece o
> procedimento, propõe uma skill que ela pode conferir e a aplica na próxima tarefa, mesmo depois de
> compactar a conversa. O primeiro resultado é um rascunho revisável. Uma skill aprendida só passa a
> ser usada automaticamente quando a pessoa a ativa, e ativar depende de mostrar que ela ajuda em
> casos novos. Recomendação: manter como proposta até a memória própria do Bastion ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)) estar validada.

Migrado do [plano da Etapa 2A](https://github.com/luizbmendonca/openbot/blob/9118cbf9c/docs/evolucoes/aprendizado-de-skills/PLANO-APRENDIZADO-DE-SKILLS.md)
de 11/12/2026. A única mudança de forma está em
[ordem e interações](PRODUCT-PROGRESSION.md#ordem-e-interações): a comparação de transferência
virou critério de ativação e deixou de ser uma fase.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, sobre o OpenBot v0.1.11.
- `[EVIDENCED]` Na v0.1.11, o adaptador do Claude já lê configurações de usuário e de projeto, mas
  não existe uma biblioteca que aprenda procedimentos entre sessões e os entregue a vários
  provedores ([adaptador](https://github.com/luizbmendonca/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/claude-client.ts#L199-L220)).
- Os fatos ficam numa memória de decisões com fonte, e não na skill. Uma skill guarda o método, e
  consulta a decisão vigente a cada uso. `[EVIDENCED]` Essa memória saiu da Parte 1 em 13/12/2026:
  lá a memória da conversa é a do provedor, e a memória própria do Bastion virou a [issue #27](https://github.com/luizbmendonca/openbot/issues/27).

**Dependências declaradas:**

- `operador-individual` (Parte 1): os provedores da fase 01 e o pacote com atualização da fase 05,
  que dá o ciclo de instalar, atualizar e reverter.
- A memória própria do Bastion ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)). `[ASSUMED]` Esta mudança começa depois que essa memória
  recupera decisões corrigidas com suas fontes (os antigos cenários M01 a M03). A alternativa,
  guardar os fatos só no histórico do provedor, perde a fonte e a decisão substituída, e fica para o
  owner decidir se for preciso começar antes.
- `modelos-locais`: só a fase 04, que usa um modelo local.

## Mandato da mudança

- `[DECIDED]` É executada pelo operador individual, antes das Partes 2 e 3.
- `[DECIDED]` Só uma instrução ou confirmação da pessoa concede autoridade para mudar a forma de
  trabalho. Um trecho de anexo pode servir de evidência, mas não de autoridade.
- `[DECIDED]` Rascunhos e propostas rejeitadas nunca são selecionados automaticamente.
- `[DECIDED]` A ativação de uma skill aprendida, por provedor, depende de mostrar que ela ajuda em
  casos novos e passa nos casos de exceção, revogação e retomada. Uma falha de autorização ou um
  envio duplicado impede a ativação daquela versão.

## Tese e resultado pretendido

`[INFERRED]` O desejo "quero que as coisas funcionem do meu jeito" exige que a equipe aprenda o
método da pessoa, e não só os fatos. Separar fato, procedimento e exceção evita que uma exceção de
hoje vire regra, e que uma regra antiga sobreviva a uma correção.

| O que a pessoa diz | O que o Bastion faz |
| --- | --- |
| "O teto aprovado do projeto mudou para R$ 35 mil." | Atualiza a memória do projeto, com a fonte e a decisão substituída. |
| "Em revisões de compra, conferir a cotação e a aprovação vigente antes de apontar divergências." | Propõe um procedimento com condição de uso, passos e resultado observável. A skill consulta a decisão vigente a cada compra. |
| "Só hoje, mande a revisão para a Ana." | Restringe destinatário e autorização à tarefa atual. Uma nova compra começa com suas próprias permissões. |

Um pedido pode conter os três. O agente classifica cada trecho e mantém o vínculo com a mensagem de
origem. Uma correção de método pode revisar uma skill existente.

## Experiência que muda

- A pessoa pede "guarde este procedimento como skill" e recebe um rascunho na mesma sessão. Ou o
  Bastion percebe o mesmo procedimento em sessões distintas e sugere um rascunho.
- O rascunho mostra origem, escopo, condição de uso, passos, saída e um exemplo em que ele seria
  inadequado. A pessoa edita, rejeita ou aprova uma versão identificável.
- O agente recebe um índice curto das skills disponíveis e lê só a versão escolhida, quando precisa.
- Ao compactar ou reiniciar, a tarefa lembra qual skill e versão estava usando e em que passo parou.
  Se a versão foi retirada, o procedimento para e a pessoa escolhe como seguir.
- A mesma skill funciona em outro provedor, e a pessoa ativa cada provedor depois de ver a
  comparação.

## Escopo e limites

- `[EXCLUDED]` Publicar skills para outras pessoas. Isso é da Parte 3 (`colaboracao-multipessoa`).
- `[EXCLUDED]` Ativação automática de uma skill aprendida sem decisão da pessoa.

## Evidência e alternativas

- `[EVIDENCED]` O **MemSearch** (MIT) lê registros de sessões, propõe procedimentos novos ou
  revisados e mantém os candidatos inativos até a instalação
  ([fluxo](https://github.com/zilliztech/memsearch/blob/9cc2d70ad467692cc32102b240724ada4e969969/docs/home/skills-from-memory.md#L40-L106)).
  O código recebe do modelo os IDs de sessão e as ocorrências
  ([fontes](https://github.com/zilliztech/memsearch/blob/9cc2d70ad467692cc32102b240724ada4e969969/src/memsearch/skills.py#L194-L216)).
- `[EVIDENCED]` O **SkillOpt-Sleep** (MIT, prévia) compara uma revisão com a anterior em tarefas
  reservadas antes de propor a adoção ([protocolo](https://github.com/microsoft/SkillOpt/blob/3734a6f76efb33c2a4f26c6e0bcdfedde1ddef62/docs/sleep/README.md#L15-L36)).
- `[EVIDENCED]` O **LangWatch Scenario** e uma [suíte pública de retomada](https://github.com/0xdeafcafe/skills/blob/f8f17c4f6af2c936d952f1ba04d59990739fe726/evals/v2/README.md#L9-L49)
  testam a retomada pelo estado deixado na tarefa
  ([experimento](https://github.com/langwatch/langwatch/blob/9af9f9824a9f60765330fff2cbd31ba71714d4d4/dev/docs/blog/skills-from-traces.md#L25-L43)).
- `[EVIDENCED]` Estudos publicados mostram que o ganho de skills aprendidas varia por tarefa e por
  provedor ([SkillLearnBench](https://arxiv.org/html/2604.20087v1#S5.T3), [SkillFlow](https://zhangzi-a.github.io/SkillFlow-project-page/)).
- `[EXCLUDED]` A revisão de skills da `main` PolyForm posterior. O plano original a citava como
  comparação. Ela está sob licença não comercial e não entra como referência de implementação.

## Capacidades e interações

- Classificar trechos de um pedido em fato, procedimento e exceção, com vínculo à origem.
- Conferir no histórico as sessões que sustentam uma sugestão.
- Guardar skills com versões e ler o corpo só quando selecionado.
- Registrar na tarefa a skill e a versão em uso, para retomar depois de compactar.

Direção técnica: [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).

## Decisões, suposições e pontos abertos

- `[ASSUMED]` Três sessões distintas como mínimo para sugerir um procedimento por repetição. É uma
  hipótese do piloto. Se for alta ou baixa demais, o número muda sem mudar o produto.
- `[ASSUMED]` O MemSearch é o primeiro candidato para gerar rascunhos, testado fora do app com dados
  sintéticos. Adotá-lo no desktop é uma decisão posterior.
- `[OPEN]` Se a skill aprendida supera a condição sem skill em casos novos. Se o ganho for
  inconclusivo ou restrito aos exemplos de origem, a criação fica só sob pedido e o motivo é
  registrado.

## Decisão do owner

Em 13/12/2026, o owner disse que esta etapa ainda é proposta. O merge desta definição na `main` será
a aprovação (`proceed`). Até lá, a PR fica aberta.
