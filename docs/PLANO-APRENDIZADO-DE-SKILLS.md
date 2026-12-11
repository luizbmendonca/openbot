# Parte 1 · Etapa 2A · Aprender procedimentos com o uso

**Decisão que o piloto precisa responder.** Quando o operador ensina uma forma de trabalhar, o OpenBot consegue reconhecê-la, propor uma skill e aplicá-la na próxima tarefa, mesmo depois de compactar a conversa? O primeiro resultado esperado é um rascunho que a pessoa possa conferir. A ativação depende de demonstrar que o procedimento ajuda em um caso novo.

Esta etapa começa depois que o operador consegue executar o fork Apache `v0.1.11` e que a etapa 2 recupera decisões corrigidas com suas fontes (M01–M03). Começa com um provedor e dados locais sintéticos. A troca de modelo entra conforme os adaptadores da etapa 3 passarem no piloto. O ciclo de instalar, atualizar e reverter continua associado a I03 da etapa 5. A execução cabe ao operador individual, antes das partes de MCP e de colaboração entre pessoas. A PR de documentação tem como destino a `main` do fork. [Plano do operador e etapas de referência](https://github.com/luizbmendonca/openbot/pull/1) · [Catálogo desta etapa](TESTES-APRENDIZADO-DE-SKILLS.md)

## O que preservar

| O que o operador diz | O que o OpenBot deve fazer |
|---|---|
| “O teto aprovado do projeto mudou para R$ 35 mil.” | Atualizar a memória do projeto, com a fonte e a decisão substituída. |
| “Em revisões de compra, conferir a cotação e a aprovação vigente antes de apontar divergências.” | Propor um procedimento com condição de uso, passos e resultado observável. A skill consulta a decisão vigente a cada compra. |
| “Só hoje, mande a revisão para a Ana.” | Restringir destinatário e autorização à tarefa atual. Uma nova compra começa com suas próprias permissões. |

Um pedido pode conter os três elementos. O agente classifica cada trecho e conserva a ligação com a mensagem de origem. Uma correção de método pode revisar uma skill existente. Um trecho vindo de um anexo pode servir de evidência, mas só uma instrução ou confirmação do operador concede autoridade para alterar a forma de trabalho.

## Incrementos e critérios de saída

| Incremento | Entrega no piloto | Cenários |
|---|---|---|
| 1 · Detectar um procedimento | Analisar exemplos em português e guardar a decisão de propor, atualizar ou ignorar. Comparar o resultado com a classificação feita pelo operador. Conferir as fontes na conversa original. Um pedido explícito pode gerar rascunho na primeira sessão. Na detecção por repetição, começar com três sessões distintas e verificar os IDs no histórico. Essa contagem é uma hipótese do piloto. | [SK01](TESTES-APRENDIZADO-DE-SKILLS.md#sk01) · [SK02](TESTES-APRENDIZADO-DE-SKILLS.md#sk02) |
| 2 · Revisar e encontrar | Mostrar o rascunho com origem, escopo, condição de uso, passos, saída e um exemplo em que ele seria inadequado. O operador pode editar, rejeitar ou aprovar uma revisão identificável. A conversa recebe um índice curto das skills disponíveis ao agente. Somente a selecionada tem suas instruções lidas, localmente e por versão. | [SK03](TESTES-APRENDIZADO-DE-SKILLS.md#sk03) · [SK04](TESTES-APRENDIZADO-DE-SKILLS.md#sk04) |
| 3 · Retomar com a versão correta | Ao compactar, registrar o ID e a versão selecionados, o passo concluído e a referência ao resultado. Ao retomar, verificar a disponibilidade da revisão e as permissões atuais. Se ela foi retirada, interromper o procedimento e permitir que o operador escolha como continuar. Conferir o recibo antes de repetir uma ação. | [SK05](TESTES-APRENDIZADO-DE-SKILLS.md#sk05) · [SK06](TESTES-APRENDIZADO-DE-SKILLS.md#sk06) |
| 4 · Medir transferência | Comparar a solução de compras novas com a skill aprendida, com uma skill escrita pelo operador e com skills desligadas. Incluir tarefas em que a skill deveria ficar fechada. Registrar o resultado por provedor, inclusive quando o ensaio real estiver bloqueado. | [SK07](TESTES-APRENDIZADO-DE-SKILLS.md#sk07) · [SK08](TESTES-APRENDIZADO-DE-SKILLS.md#sk08) |

## O que experimentar antes de integrar

Na tag Apache, o adaptador do Claude já lê configurações do usuário e do projeto. A inspeção dessa base não identificou uma biblioteca do OpenBot que aprenda procedimentos entre sessões e os entregue a vários provedores. A `main` posterior já documenta revisão de skills nos modos automático, sob confirmação e desligado. Esses comportamentos servem de comparação para o piloto Apache. [Adaptador da tag](https://github.com/luizbmendonca/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/claude-client.ts#L199-L220) · [Revisão na main](https://github.com/luizbmendonca/openbot/blob/58feb208742fa54c54522bf02d446896bc8da4f9/docs/architecture/providers.md#L264-L303)

**MemSearch (MIT)** é o primeiro candidato para gerar rascunhos. O módulo Python lê registros de sessões, propõe procedimentos novos ou revisados e mantém os candidatos inativos até a instalação. A primeira prova será fora do aplicativo, com um conjunto sintético exportado pelo piloto. O OpenBot verificará os IDs e as ocorrências em seu próprio histórico. O código do MemSearch recebe esses dois campos do modelo. A adoção do pacote no desktop é uma decisão posterior ao ensaio. [Fluxo documentado](https://github.com/zilliztech/memsearch/blob/9cc2d70ad467692cc32102b240724ada4e969969/docs/home/skills-from-memory.md#L40-L106) · [Tratamento das fontes](https://github.com/zilliztech/memsearch/blob/9cc2d70ad467692cc32102b240724ada4e969969/src/memsearch/skills.py#L194-L216)

**SkillOpt-Sleep (MIT, em prévia)** oferece uma referência para comparar uma revisão com a anterior em tarefas reservadas e só então propor a adoção. **LangWatch Scenario** e a suíte pública do autor do relato da LangWatch mostram como testar uma retomada pelo estado deixado na tarefa. No piloto, interessa verificar qual aprovação foi usada, qual destinatário recebeu a revisão e quantas vezes ocorreu o envio. [Protocolo do SkillOpt-Sleep](https://github.com/microsoft/SkillOpt/blob/3734a6f76efb33c2a4f26c6e0bcdfedde1ddef62/docs/sleep/README.md#L15-L36) · [Experimento da LangWatch](https://github.com/langwatch/langwatch/blob/9af9f9824a9f60765330fff2cbd31ba71714d4d4/dev/docs/blog/skills-from-traces.md#L25-L43) · [Suíte de retomada](https://github.com/0xdeafcafe/skills/blob/f8f17c4f6af2c936d952f1ba04d59990739fe726/evals/v2/README.md#L9-L49)

## Quando avançar

O ensaio reserva compras e tarefas negativas que o gerador nunca viu. Antes de gerar a candidata, congelar as entradas, a rubrica, o número de repetições e o orçamento de contexto por modelo. Nas três condições, manter a mesma memória factual, permissões e ferramentas. Registrar acertos, seleções indevidas, ações repetidas ou sem permissão e tokens por tarefa. Separar o custo de gerar e revisar a skill do custo de usá-la. Os estudos publicados orientam esse desenho. Seus resultados variam por tarefa e provedor. [SkillLearnBench](https://arxiv.org/html/2604.20087v1#S5.T3) · [SkillFlow](https://zhangzi-a.github.io/SkillFlow-project-page/)

Propor a integração para um provedor quando a candidata superar a condição sem skill em casos inéditos de forma repetível, respeitar o orçamento e passar nos casos de exceção, revogação e retomada. A skill humana serve como referência de qualidade. Se o ganho for inconclusivo ou restrito aos exemplos de origem, manter a criação sob pedido e registrar o motivo. Uma falha de autorização ou um envio duplicado bloqueia a ativação daquela revisão. O ensaio de cada novo provedor tem sua própria decisão.
