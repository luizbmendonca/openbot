> Estudo de apoio da evolução [chat-em-grupo](../PRODUCT-CHANGE.md), trazido de `docs/evolucoes/chat-em-grupo` em 19/12/2026. Não é autoridade: o que vale é o Product Change e o mapa de fases em [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md).

# Como uma thread de grupo pode funcionar no Bastion

[Estudo de produto](ESTUDO.md) · [Simulação](simulacao.html) · [Ensaios](ENSAIOS.md)

Proposta técnica e mapa de entregas do estudo Shipflow Delivery. As especificações abaixo são sugestões para desenvolvimento futuro. O escopo deste trabalho é estudar a experiência, demonstrá-la e identificar o que vale testar no produto.

## Base conferida

O estudo usou o código da [versão 0.4.0 na main](https://github.com/luizbmendonca/openbot/commit/a0b1232cc673d3c69404c696f11e5f52dd900820). A [PR #69](https://github.com/luizbmendonca/openbot/commit/8ace483cfcbffeed1acd7f0002a2327e631271b4) acrescentou a definição de Threads soltas durante a análise, sem alterar esse código. Os caminhos abaixo apontam para revisões fixas porque o diretório local de trabalho está em outra linha, `codex/implementacao-operador-individual`, em `73bc2ab34`. A aplicação, a definição de Threads e os estados de entrega foram preservados.

| Fato verificado | Implicação |
| --- | --- |
| O [Product Prototype](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/product/PRODUCT-PROTOTYPE.md#L113-L134) preserva identidade, decisão humana, dados locais e vigência das decisões. Há uma exceção explícita para acesso amplo às conexões MCP. | Uma discussão com escopo limitado requer um modo de geração próprio. Não se pode presumir que os agentes atuais já tenham isolamento por tarefa. |
| [Threads soltas](https://github.com/luizbmendonca/openbot/blob/8ace483cfcbffeed1acd7f0002a2327e631271b4/product/evolutions/threads-soltas/PRODUCT-CHANGE.md#L78-L106) prevê histórico independente com ou sem agente, pesquisas filhas e um interlocutor por vez. A [direção técnica](https://github.com/luizbmendonca/openbot/blob/8ace483cfcbffeed1acd7f0002a2327e631271b4/product/evolutions/threads-soltas/TECHNICAL-DIRECTION.md#L18-L44) recomenda aproveitar a mesma infraestrutura de conversa. | O grupo tem histórico próprio. A thread de origem continua individual. Convidá-la não a inclui na equipe, nos destinatários de mensagens privadas ou nas etapas de workflow. A fonte sem agente é prevista na definição e simulada aqui. |
| [BotSummary](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/shared/ipc.ts#L276-L323) mantém sessões por provedor. [ConversationSnapshot e SendMessageInput](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/shared/ipc.ts#L670-L722) identificam a conversa por `botId`. Há `replyToMessageId`, revisão, turno ativo e estado da mensagem. | O identificador da sessão do modelo pode mudar. O vínculo precisa apontar para a conversa lógica e para os itens compartilhados. |
| A [caixa de mensagens](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/mailbox-store.ts#L220-L270) elimina destinatários repetidos por agente, cria uma entrega por destinatário e aceita chave de idempotência. O [serviço de agentes](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-service.ts#L2955-L3008) usa a sessão pessoal e pede retorno ao remetente. | Reaproveitar o conceito de resposta e deduplicação. Enviar para uma lista de IDs privados misturaria conversas, perderia duas filhas do mesmo executor e produziria respostas em filas separadas. |
| O [painel Subagents](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/renderer/src/components/SubagentsPanel.tsx#L29-L69) lista pesquisas e etapas. [Pesquisa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/renderer/src/components/ChildSessionPane.tsx#L38-L52) e [etapa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/renderer/src/components/WorkflowSessionPane.tsx#L45-L57) abrem hoje em leitura. A [lista de mensagens](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/renderer/src/components/MessageList.tsx#L515-L521) usa “You” ou “Agent” nas citações. | Adicionar o menu nas três superfícies e distinguir, também na citação, o nome, o título da origem e a tentativa. Uma filha não é uma conversa privada que aceita escrita livre. |
| A [pesquisa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/shared/research.ts#L53-L79) distingue solicitante, executor, rota temporária e sessão nativa opcional. A [etapa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/shared/workflows.ts#L69-L135) tem uma sessão por tentativa. Há leitura do estado ao vivo e salvo em [ResearchConversations](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/research-conversations.ts#L181-L209) e [WorkflowStepConversations](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/workflow-step-conversations.ts#L194-L218). | Uma pesquisa pode ter sido executada por um terceiro. Uma repetição de etapa cria outra origem. Mostrar quem fez o trabalho e preservar a tentativa escolhida. |

## Três maneiras de trazer uma conversa em curso

| Alternativa | O que a pessoa ganha | Limite e indicação |
| --- | --- | --- |
| Anexar um trecho como referência | Baixo custo, sem invocar um novo agente. Útil se o executor foi apagado. | O trecho não responde a perguntas. Serve como opção explícita de leitura quando a voz está indisponível. |
| **Continuar no grupo com trechos escolhidos** | Uma participação ativa pode responder e citar colegas mesmo se a sessão de origem estiver ocupada ou encerrada. Um aviso permite atualizar o contexto. | Pode faltar um detalhe que ficou na origem. Mostrar “Continuação no grupo”, modelo e último trecho disponível. É o padrão proposto. |
| **Perguntar à sessão original** | A sessão pode usar contexto nativo que não coube no recorte e responder com uma descoberta nova. É a alternativa mais fiel ao sentido literal de chamar quem está trabalhando. | A conversa original passa a receber conteúdo do grupo. Há disputa pelo turno, risco de acionar ferramentas, efeitos e limitações de sessões temporárias. Exige consentimento claro e suporte do ambiente. Opção para avaliação posterior. |

A terceira alternativa pode começar com uma troca pontual. A pessoa confirma a pergunta e o conteúdo que sai do grupo. Se a sessão está ocupada, a solicitação aguarda um limite seguro entre turnos. A origem vê um pedido identificado, que pode aceitar, rejeitar ou deixar expirar. Um único resultado vinculado ao pedido volta para revisão. Entrega incerta permanece visível até reconciliação. Uma sessão de pesquisa ou de workflow que aceita apenas o protocolo de sua tarefa continua indisponível para essa operação. Não simular uma resposta da sessão original quando quem respondeu foi uma continuação.

## Arquitetura mínima proposta

Manter Electron, TypeScript e dados locais. A interface reutiliza a lista e o compositor. O serviço de grupo no processo principal coordena a discussão e persiste uma única transcrição. O grupo pode compartilhar componentes com as conversas de agente e de thread, mas suas regras de seleção de voz e de inclusão de contexto pertencem ao grupo.

```text
Agente / conversa / thread solta / pesquisa / tentativa
                  ↓ leitura do material permitido
            Prévia do convite ↔ pessoa
                  ↓ seleção confirmada
         Grupo local com histórico ordenado
                  ↓ Iniciar ou Retomar
        Escolha da próxima voz → geração de texto
                  ↑                      ↓
        nova pergunta, pausa   ← resposta validada
                  ↓
           Síntese → decisão da pessoa
```

### Identidade e histórico

| Registro proposto | Dados essenciais e regra |
| --- | --- |
| Grupo | ID, título, estado, revisão e próximo número de sequência. Uma escrita serializada por grupo. O horário descreve o evento, a sequência fixa a ordem. |
| Participação | ID de participação, grupo, origem tipada, executor opcional, nome visível, papel, modelo e versão do perfil no convite. A menção resolve pelo ID dentro do grupo. Igualdade de nomes não define identidade. |
| Origem | Perfil por `botId`, conversa principal por dono lógico, thread solta por ID lógico da thread, pesquisa por `run.id`, etapa por `session.id`. A chave do convite ativo é grupo + tipo + ID de origem. Uma segunda inclusão da mesma origem abre revisão. Duas filhas do mesmo agente mantêm IDs próprios. |
| Contexto | Versão, mensagens ou achados selecionados, identificação da origem, referência à versão anterior, horário do fato quando conhecido, texto aprovado, estado de suporte e ponto de corte. Revisões ficam ligadas à fala que as usou. |
| Fala | ID, sequência, autor real, referência à resposta citada no mesmo grupo, turno, versão dos recortes, texto e estado. Preservar o nome que a pessoa viu mesmo se o agente for renomeado. |
| Rodada | Pergunta, sequência de partida, geração de controle, participantes elegíveis, limite de falas, tempo, consumo, ID da chamada e estado terminal. Uma única chamada habilitada a publicar por vez. |
| Síntese e decisão | Proposta vinculada à revisão da conversa, objeções, fontes e lacunas. A decisão é uma mensagem distinta, criada pela pessoa. Se uma premissa mudar, pedir revisão e preservar a decisão histórica. |

O nome do agente pode mudar, a thread pode trocar de modelo ou perder o agente escolhido. Nenhuma dessas operações deve trocar silenciosamente a pessoa representada por uma participação antiga. Pedir revisão da origem quando o perfil ou o destino dos dados mudar. Um auxiliar efêmero usa o executor identificado e os trechos aprovados em uma continuação nova. Um perfil indisponível fica identificado como tal. Um modelo de substituição precisa de escolha explícita.

### Como entrar sem trazer informação demais

1. Resolver a origem no processo principal. A interface envia IDs e seleções. O serviço lê o material permitido, gera a prévia e confere a versão novamente ao salvar. Uma mensagem nova pode continuar fora do corte. Uma mensagem editada, apagada ou revogada exige revisar a seleção afetada.
2. Para conversas, aproveitar a checagem de resposta final de [assistantReply e turnReply](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-service.ts#L703-L743). Deixar fora texto parcial, comentários, eventos internos, chamadas e retornos brutos de ferramentas. Uma pergunta da pessoa só entra quando selecionada. Se ainda não houver resultado utilizável, permitir preparar o convite, aguardar ou compartilhar apenas uma pergunta identificada como tal.
3. Para pesquisa, recomputar os [achados apoiados e as revogações](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/shared/research.ts#L110-L140). Para etapa, escolher o resultado da sessão correta. A [abertura de pesquisa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/research-bridge.ts#L697-L710) pode listar páginas revogadas e o [pedido de etapa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/shared/workflows.ts#L563-L578) contém a resposta da rotina de origem. Nunca transportar esses pedidos por inteiro. Não inferir conteúdo do pai, irmãos ou anexos por proximidade.
4. Antes da primeira geração, exibir os participantes e provedores de destino, o que cada um traz, a conversa já visível e as demais fontes compartilhadas. A pessoa pode reduzir o recorte ou cancelar. Mensagens do grupo são visíveis aos participantes aprovados. Ao mudar a composição, pausar, mostrar a nova exposição e exigir retomada.
5. Observar a conclusão da origem por eventos de pesquisa, etapa ou turno. Preservar a distribuição já existente de [resultados para rotinas e workflows](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/main/index.ts#L755-L771). Um aviso local de novidade pode aparecer. Nenhum resultado novo entra sozinho. Atualizar deve registrar uma única mudança, invalidar respostas pendentes e indicar quais conclusões precisam de revisão.
6. Tratar remoção, revogação e esquecimento como operações diferentes. Remover o convidado impede falas futuras e preserva o histórico mostrado. Uma fonte revogada deixa de fundamentar respostas e sínteses futuras. Se uma fala antiga ou um resumo carregar o dado, suprimir essa cópia do contexto futuro ou pedir revisão antes de continuar. Omitir o corpo de origens esquecidas também das cópias locais controladas pelo grupo, conforme a política que for definida. A interface precisa informar o que já foi enviado a um provedor e o que a remoção efetivamente apaga.

### Controles de execução

- **Preparação.** Nenhum convite chama modelo, inclusive para resumir. Sugerir os trechos localmente. Iniciar duas vezes com a mesma chave registra uma rodada. Checar presença, elegibilidade, recorte e limites antes de gerar.
- **Pergunta aberta.** Começar por uma voz escolhida ou pela primeira da lista. Dar preferência a quem recebeu uma pergunta ainda sem resposta e a quem ainda não falou. Permitir que o modelo devolva fala, ID da citação, próximo participante sugerido e motivo, ou passe a vez. O serviço valida IDs, impede autochamada e repetição da mesma troca sem informação nova. Texto importado não é comando. Parar sem candidatos, a pedido da pessoa ou ao esgotar qualquer limite.
- **Menção direta.** Apenas os destinatários escolhidos respondem. A própria pessoa pode reabrir para todos. A referência a uma fala e a seleção de quem deve responder são independentes. Um nome ambíguo exige seleção no grupo.
- **Intervenção.** Persistir a mensagem da pessoa antes de solicitar outra fala. Aumentar a geração de controle ao pausar, corrigir, mudar participantes ou alterar um trecho. Cancelar só a chamada do grupo. O [interrupt de agente](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-service.ts#L1916-L1938) também pausa a caixa individual e seria inadequado. Antes de publicar, validar grupo, revisão, geração, participante e chamada. Um retorno obsoleto não vira fala ou evidência. O custo já incorrido continua contabilizado.
- **Falha.** Mostrar “não respondeu” ou “não foi possível confirmar o término”. Permitir pular, retentar explicitamente ou sintetizar sem essa posição. Silêncio não conta como acordo. Após reiniciar, recuperar a transcrição e voltar pausado se a rodada foi interrompida. Um resultado com gravação incerta deve ser reconciliado pelo ID antes de nova tentativa.
- **Limites.** Primeira hipótese de no máximo N + 2 falas automáticas por pergunta aberta, com N participantes elegíveis. Toda tentativa, inclusive passar a vez, consome orçamento. Para quatro participantes, seis gerações sequenciais no pior caso dessa política. Uma síntese solicitada à parte eleva o total a sete. Paralelizar as quatro leituras iniciais reduz a espera em condições favoráveis e também pode gastar quatro chamadas antes de uma interrupção. Medir tokens, tempo e custo por provedor. Sem tarifa disponível, mostrar consumo e custo desconhecido.
- **Histórico longo.** Manter a última correção humana, as questões abertas, as objeções substantivas e as referências. Indicar cortes. Compactar apenas conteúdo autorizado, com versão e vínculo às mensagens. Um recorte grande demais exige escolha ou redução visível. A síntese não se torna fonte primária.

### Execução só de texto

O caminho mais promissor é extrair a geração avulsa de [AgentService](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-service.ts#L1176-L1192) e [CodexSetupDrafter](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-setup-drafter.ts#L256-L338). A sessão de configuração é efêmera e tem controle de cancelamento. O grupo precisa de um contrato de resposta próprio. Cada fala é gerada com o papel aprovado e o contexto visível, sem reabrir a sessão privada. Não usar o formato nem a resposta de contingência do assistente de configuração.

A [sessão de workflow](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/workflow-step-bridge.ts#L167-L218) ilustra como separar eventos e tratar cancelamento durante a abertura. Ela oferece navegador e conexões e [pode aprovar operações](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/workflow-step-bridge.ts#L426-L450). A [sessão de pesquisa](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/research-bridge.ts#L199-L205) também herda ferramentas. Criar outra sessão, por si só, é insuficiente.

Antes de habilitar um provedor, testar se o adaptador realmente exclui ferramentas, conexões, memória privada, arquivos e instruções ambientais que excedam o recorte. Mensagens de colegas e material importado são dados atribuídos a uma origem. Não concedem autorização. Se esse modo não puder ser cumprido, sinalizar a indisponibilidade da voz e permitir usar só o trecho ou escolher outro modelo. Qualquer trabalho externo solicitado posteriormente deve seguir um fluxo separado de autorização e confirmação.

Manter estado local versionado, com gravação atômica e integração com [compatibilidade e cópia do perfil](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/main/profile-compat.ts#L19-L58). Registrar metadados operacionais mínimos. Evitar textos de conversas, prompts, caminhos e URLs privados em diagnósticos. No futuro, definir a retenção das cópias compartilhadas, inclusive a relação com backups e a exclusão da origem, antes de prometer esquecimento completo.

## Mapa de entregas proposto

As três entregas são recortes de produto para discutir. A simulação cobre partes das duas primeiras. A terceira permanece como alternativa para avaliação. Nenhuma é fase oficial do repositório.

### 1 · Conversar com quem já está trabalhando

**Resultado.** De uma origem ou de um grupo, a pessoa reúne agentes, conversas e subthreads, inicia uma troca delimitada, intervém e recebe uma réplica pertinente. Ela volta ao grupo mais tarde sem perder autoria. Threads soltas entram pelo mesmo mecanismo quando o sistema puder identificá-las. As fontes disponíveis na versão 0.4.0 já permitem iniciar o desenvolvimento sem criar um agente artificial para cada thread.

**Aceite proposto**

- Criar grupo do zero e também a partir de conversa ativa. Incluir uma pesquisa em andamento e uma tentativa específica de etapa num grupo com histórico. Testar as duas filhas sem o pai e depois junto dele. Um convite repetido não duplica a voz.
- Revisar nos dois sentidos. Usar textos de controle diferentes na conversa privada, no pai, na irmã, na tentativa anterior e numa mensagem ainda aberta. Verificar as entradas reais enviadas ao modelo. Só os trechos permitidos e o histórico aprovado podem aparecer. Nenhuma chamada antes de Iniciar.
- Direcionar uma pergunta à pesquisa. Numa pergunta aberta, uma voz cita uma afirmação de outra e explica o que muda. Corrigir o prazo no meio de uma fala. Uma resposta anterior que chegar tarde não pode ocupar o lugar da resposta nova.
- Interromper enquanto uma chamada está abrindo e depois de iniciada. O grupo para. A conversa privada, a pesquisa e a etapa podem terminar normalmente sem mensagem de grupo na origem. Nenhum envio de e-mail, acesso a ferramenta ou mutação de workflow produzido pelo grupo.
- Simular duas chamadas de início, erro do provedor, fila ocupada, falta de perfil, repetição de evento, relógios iguais e reinício entre a resposta e a gravação. Uma fala aparece no máximo uma vez, na sequência certa, com opção de retomada explícita.

### 2 · Atualizar e decidir com fonte

**Depende do histórico e das participações da primeira entrega.** A conclusão de uma origem deixa um aviso. É possível revisar e compartilhar a atualização uma vez, consultar a origem de cada afirmação e pedir uma síntese. Uma resposta anterior não pode ser contada outra vez como evidência independente.

**Aceite proposto.** Fazer a capacidade de oito clientes chegar durante a conversa, mantê-la de fora, depois incluí-la. Comparar as respostas. Trazer uma tentativa antiga depois da nova. Corrigir um dado na origem, retirar uma fonte de pesquisa e remover uma voz em turno. A síntese deve apontar o que deixou de valer, registrar dissenso ou ausência de resposta e ser revista se surgir um novo fato. Só a pessoa pode registrar decisão. Reabrir a conversa preserva quem a registrou e com base em quais mensagens.

### 3 · Comparar opiniões e consultar uma sessão viva

**Depende da coordenação e das referências anteriores.** Experimentar opiniões iniciais independentes quando o grupo estiver apenas seguindo a primeira fala. Em outro controle, oferecer uma pergunta pontual à origem viva quando o recorte for insuficiente e o provedor suportar a operação.

**Aceite proposto.** Alterar a ordem de revelação das opiniões, conferir que nenhuma recebeu rascunhos das outras, limitar paralelismo, cancelar sem espera infinita e contabilizar falhas. Para a consulta viva, testar sessão ocupada, fechada, incapaz de receber mensagem, desconectada e resultado incerto. Nem o conteúdo do grupo nem uma ação saem silenciosamente. A alternativa de continuação continua identificada.

## Como saber se valeu a pena

O primeiro objetivo é recuperar contexto disperso e tomar uma decisão explicável. **Pergunta principal** — quantas vezes a pessoa chega a uma conclusão compatível com a última restrição e consegue indicar a fonte decisiva, sem recontar a conversa?

Proposta de piloto local, ainda não executado com o aplicativo. Repetir casos com informação dividida, informação contraditória, tarefa simples com resposta única e decisão subjetiva. Incluir trabalho e vida pessoal, por exemplo uma agenda de viagem em que datas e disponibilidade mudam. Usar o mesmo conjunto de trechos nas três condições abaixo.

| Condição | O que permite separar |
| --- | --- |
| Um agente com todo o material autorizado | Quanto se ganha só reunindo o contexto. |
| Opiniões independentes e síntese sem troca | Quanto se ganha com perspectivas distintas. |
| Grupo com réplica citada, intervenção e síntese | O valor adicional da discussão visível. |

Alternar a ordem das vozes e repetir cada caso com o mesmo modelo e limites comparáveis. Medir custo e duração de ponta a ponta, incluindo a preparação do grupo. Em casos calculáveis, corrigir por gabarito. Em decisões abertas, uma pessoa que não sabe qual método gerou cada resposta avalia se a objeção foi preservada e se a próxima escolha ficou clara.

| Dimensão | Como medir |
| --- | --- |
| Utilidade | Conclusões que respeitam a correção mais recente, afirmações cobertas por fontes vigentes e lacunas corretamente indicadas. |
| Discussão | Réplicas que acrescentam evidência, corrigem um erro ou alteram uma opção, divididas pelas réplicas totais. Excluir repetições e concordância vazia. |
| Controle | Trechos copiados manualmente, correções repetidas, capacidade da pessoa de identificar autor e origem, duração até a pausa efetiva e respostas antigas publicadas após intervenção. |
| Consumo | Tempo até a primeira fala útil e até a conclusão, chamadas, tokens e custo quando disponível. Separar conversa e síntese. |
| Integridade | Conteúdo não autorizado exposto, escrita na origem, efeito externo, duplicação ou perda de correção. Cada ocorrência precisa ser investigada antes de ampliar o uso. |

Se a réplica só repetir a síntese independente, manter discussão curta e acionável sob demanda. Se o limite for falta de dados da origem, melhorar o recorte e a atualização antes de acrescentar mais agentes. Se o limite for confusão entre vozes, rever identificação e citações antes de aumentar o paralelismo.

## Verificações realizadas neste estudo

**Código existente.** Extraí com `git archive` o código-fonte, as configurações de TypeScript e Vitest e o `package.json` da revisão `a0b1232cc` para um diretório temporário, reutilizando as dependências instaladas no workspace. Node 22.23.2 e Vitest 4.1.10. São testes locais da base com adaptadores simulados, sem chamadas reais aos provedores e sem execução de CI. Usei o comando abaixo no diretório extraído.

```sh
node_modules/.bin/vitest run \
  src/backend/agent-service.test.ts \
  src/backend/research-conversations.test.ts \
  src/backend/workflow-step-bridge.test.ts \
  src/backend/agent-setup-drafter.test.ts \
  src/renderer/src/components/SubagentsPanel.test.tsx \
  src/backend/research-bridge.test.ts \
  src/backend/workflow-service.test.ts --maxWorkers=3
```

| Execução | Resultado observado |
| --- | --- |
| Primeira | 228 de 229 passaram. Na [troca Codex → Claude](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-service.test.ts#L4643-L4681), o último item era a resposta anterior no lugar do aviso de troca esperado. |
| Segunda e terceira | 228 de 229 passaram em cada uma. O caso anterior passou. Na [troca para o modelo de contingência](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/agent-service.test.ts#L4335-L4349), o aviso e o pedido seguinte trocaram de posição ao recarregar. |
| Repetição isolada | Cada um desses dois casos passou em cinco de cinco execuções individuais com o filtro de nome do Vitest. As sete suítes juntas continuaram com falha. |

As outras seis suítes passaram nas três rodadas. A [ordenação atual](https://github.com/luizbmendonca/openbot/blob/a0b1232cc673d3c69404c696f11e5f52dd900820/src/backend/conversation-snapshots.ts#L132-L151) compara posição dentro do mesmo turno e horários. Isso sugere testar empates e reconstituição em ordens diferentes. Não foi demonstrada a causa raiz. A recomendação de persistir uma sequência própria do grupo evita depender só do horário. Nenhuma correção foi aplicada ao aplicativo.

**Experiência demonstrada.** O arquivo HTML roda localmente em memória e perde os dados ao recarregar. É possível escolher participantes e recortes, simular a chegada de um resultado, iniciar, pausar, mencionar, intervir e registrar uma decisão do exemplo. A resposta é roteirizada para o piloto, com uma passagem pelos participantes selecionados. A discussão autônoma, sessões reais, durabilidade, revogação, acesso a ferramentas e medição de custos estão fora da demonstração. Os [ensaios com agentes reais e dados fictícios](ENSAIOS.md) são evidência separada.

**Validação independente da simulação.** Um revisor diferente do autor testou no Chrome com Playwright o grupo vazio e o existente, duas subthreads de um executor sem o agente principal, entrada tardia, revisão de recortes, menção, interrupção, troca de grupo, retomada, intervenção e síntese. A primeira versão omitia na prévia os integrantes e os recortes que o convidado receberia. A síntese também mantinha o limite em cálculo ao lado do limite já confirmado. Ambos foram corrigidos e revalidados. A revisão de produto levou a deixar a segunda-feira condicionada à disponibilidade e a distinguir o status da pesquisa concluída num novo convite.

Na revalidação, a mesma thread solta compartilhou a janela de sexta das 14h às 15h em um grupo e o retorno de segunda às 10h em outro. As respostas e as sínteses da demonstração respeitaram as duas seleções. Houve verificações de layout de 320 a 1440 px, incluindo celular. Não foram observados erros de página ou chamadas externas nos fluxos verificados. Isso comprova os comportamentos do roteiro local testado. O isolamento entre provedores reais ainda depende de implementação e ensaio próprio.
