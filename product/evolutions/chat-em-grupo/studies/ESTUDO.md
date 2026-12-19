> Estudo de apoio da evolução [chat-em-grupo](../PRODUCT-CHANGE.md), trazido de `docs/evolucoes/chat-em-grupo` em 19/12/2026. Não é autoridade: o que vale é o Product Change e o mapa de fases em [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md).

# Conversas em grupo no Bastion

**Estudo de produto · 19 de dezembro de 2026**  
[Experimentar a conversa](simulacao.html) · [Ver os ensaios com agentes](ENSAIOS.md) · [Abrir o desenho técnico e os critérios de aceite](DESENHO.md)

**Eu faria essa funcionalidade.** O caso mais interessante começa quando você já tem trabalho espalhado. A Bia está preparando o piloto. Uma pesquisa dela está verificando a escala de suporte. O Caio questionou o prazo em outra conversa. Você reúne os três, pergunta “o que dá para abrir na sexta?” e vê a pesquisa responder diretamente à objeção do Caio. Se o número mudar, você traz o resultado novo e pede que revejam a proposta.

Minha recomendação é colocar **Adicionar ao grupo…** no agente, na conversa e em cada subthread. Você escolhe um grupo existente ou cria um, confere o que vai compartilhar e toca em **Iniciar**. Quem entra por uma subthread ganha uma participação própria, com nome, origem, menção e direito de resposta. O grupo guarda a discussão e a conclusão.

A decisão de projeto que mais afeta a experiência é **o que continua vivo depois do convite**. Proponho manter o trabalho original em curso e abrir uma continuação independente dentro do grupo. Um aviso permite trazer resultados posteriores. Isso atende a uma conversa que já começou, inclusive enquanto ela está gerando uma resposta. Há uma opção mais ambiciosa, conectar a sessão original e trocar mensagens diretamente com ela. Essa opção muda o que o agente de origem pode ler e fazer. Vale tratá-la separadamente.

**Como encaixa em Threads soltas.** A [definição aprovada na PR #69](https://github.com/luizbmendonca/openbot/blob/8ace483cfcbffeed1acd7f0002a2327e631271b4/product/evolutions/threads-soltas/PRODUCT-CHANGE.md#L93-L106) mantém um interlocutor principal por vez e reserva o chat em grupo para outra entrega. Sugiro preservar essa escolha. No menu da thread, **Adicionar ao grupo…** abre um destino separado. A pessoa pode voltar ao chat individual a qualquer momento. Uma thread sem agente entra pelo próprio título, com modelo e recorte aprovados. Uma thread com agente leva o contexto daquele trabalho e não se confunde com a conversa principal dele. Em ambos os casos, as menções coletivas funcionam dentro do grupo. Esta é uma proposta de evolução independente.

## Experimente em dois minutos

A [simulação local](simulacao.html) abre em **Piloto de sexta**, um grupo que já tem uma conversa. O cenário e as respostas são fictícios e funcionam sem chamadas a modelos.

[![Simulação da pesquisa de suporte e da etapa de convites respondendo no grupo depois da intervenção da pessoa](conversa.png)](simulacao.html)

1. Veja o Caio perguntar se o suporte aguenta a demanda. Adicione **Bia · Suporte**, uma subthread ainda trabalhando. Confira o trecho disponível e o histórico que ela verá. O convite, sozinho, deixa a conversa parada.
2. Use **Simular chegada**. Antes de compartilhar o resultado novo, ainda falta a capacidade do plantão. Em **Revisar**, marque também o trecho que fixa o limite de oito clientes e salve.
3. Inclua **Bia · Convites**, a segunda tentativa de uma etapa de workflow. Ela sabe se é possível separar os convites. As duas subthreads respondem por origens diferentes, mesmo com a Bia no grupo.
4. Inicie a rodada. No meio dela, escolha **Limitar a 5 clientes**. Veja quem responde a quem. Experimente perguntar a `@suporte` e depois abrir a síntese. A confirmação só registra a decisão na demonstração.
5. Para testar o caminho inverso, parta de **Plano de lançamento**, na barra lateral, e escolha um novo grupo como destino. Acrescente **Agenda da equipe**, uma thread solta sem agente. Pergunte a `@agenda` sobre os horários. Em outro grupo, experimente reunir as duas subthreads sem incluir a Bia principal.

O protótipo mostra uma única situação de produto. O texto livre entra na conversa, mas o roteiro só interpreta algumas intervenções. Para comparar respostas realmente geradas, veja os [dois ensaios](ENSAIOS.md).

## Como eu gostaria que fosse usar

| De onde a pessoa parte | O que ela escolhe | O que aparece no grupo |
| --- | --- | --- |
| **Novo grupo** | Uma pergunta e vários integrantes da equipe | Uma conversa em preparação. Pode incluir trabalhos existentes antes da primeira fala. |
| **Agente** | “Adicionar Bia ao grupo Piloto” | Bia participa com seu papel. O histórico privado não acompanha o convite por padrão. |
| **Thread em andamento** | “Levar o planejamento da Bia para o Piloto” | **Bia · Planejamento** responde com o recorte aprovado. A mensagem que ainda está sendo escrita fica identificada como pendente na origem. |
| **Thread solta, sem agente escolhido** | Usar o título do trabalho, sem criar um perfil | A conversa participa pelo título. Também é possível convidar apenas uma de suas subthreads. O grupo não transforma a thread em membro permanente da equipe. |
| **Subthread de pesquisa** | “Quero ouvir quem levantou a capacidade” | **Bia · Suporte** pode ser mencionada e contestada diretamente. A pesquisa continua até terminar e pode oferecer novos achados. |
| **Subthread de workflow** | Escolher a etapa e a tentativa concreta | **Bia · Convites · tentativa 2** explica aquela tentativa. A conversa não reexecuta o fluxo nem envia convites. |
| **Grupo já em discussão** | Pausar, adicionar mais alguém e retomar | O histórico fica no lugar. A pessoa sabe quais falas anteriores o novo participante vai receber. |

Os caminhos convergem no mesmo convite. Um pedido em linguagem natural, como “põe a pesquisa do suporte no Piloto”, pode abrir a prévia já preenchida. Se houver duas pesquisas parecidas, mostrar título, agente, estado e trecho recente para a pessoa escolher. A linguagem natural é uma sugestão de atalho.

### O detalhe que evita ter de explicar tudo de novo

A prévia responde a duas perguntas simples. **O que este participante traz?** Para uma conversa, sugerir a pergunta e a última resposta concluída. Para pesquisa, achados com fonte, contradições e lacunas. Para etapa, o resultado da tentativa. A pessoa pode diminuir o recorte, acrescentar trechos ou esperar o fim da execução. **O que ele vai ver?** Mostrar os integrantes, o histórico e os trechos já compartilhados que serão expostos ao modelo dele. Se houver algo que não se queira abrir, permitir cancelar ou criar um grupo com menos material.

Se uma resposta chegar entre a prévia e o início, preservar o que foi revisado e mostrar **Há um resultado novo · Revisar**. A pessoa escolhe se quer incorporar a novidade. A cada alteração, registrar origem e versão. O dado anterior continua explicando por que alguém tomou posição, mas deixa de servir como premissa atual quando corrigido.

O diálogo abaixo ilustra a experiência proposta. Os ensaios com respostas geradas estão [registrados à parte](ENSAIOS.md).

> **Você** — Quero abrir para 40 clientes na sexta. O que pode dar errado?  
> **Caio** — Bia, se todos pedirem ajuda, quem atende?  
> **Bia · Suporte**, em resposta a Caio — O plantão cobre oito clientes. Isso derruba a proposta de abrir para 40.  
> **Você** — E se começarmos com cinco? @convites, dá para separar?  
> **Bia · Convites** — Sim, a tentativa 2 mostrou que dá para dividir a lista. Ainda falta escolher quem recebe o primeiro lote.  
> **Caio** — Nesse caso eu topo cinco. Continuo contra anunciar sexta para a lista inteira.  
> **Você** — Resume o que ficou de pé.

A síntese propõe cinco na sexta, registra a objeção ao lançamento geral e aponta duas origens diferentes, a capacidade de oito e a possibilidade de enviar em lotes. Os outros 35 ainda precisam de data confirmada. A pessoa pode corrigir a síntese, pedir nova rodada, registrar a decisão ou encerrar com a questão em aberto. Confirmar uma conclusão não envia convites.

## O que já existe em outros produtos

Foram consultados guias de uso e fontes primárias. A comparação descreve o comportamento documentado, sem instalação ou teste de cada produto.

| Referência | Comportamento documentado | O que vale levar para o Bastion |
| --- | --- | --- |
| [CCCC · sessões nativas](https://chesterra.github.io/cccc/guide/local-sessions) | A integração experimental permite escolher sessões de Codex, Claude Code, Pi e OpenCode V2 já em execução, entrar em um grupo existente ou criar outro. O aplicativo original conserva contexto e controle. A interface identifica sessões indisponíveis ou já presentes. | É o precedente mais próximo de **pegar uma thread em andamento e colocá-la no grupo**. Distinguir origem encontrada, disponível e já convidada. A integração com a sessão original requer suporte específico do ambiente. |
| [Olano · chat com vários agentes](https://olano.ai/resources/multi-agent-group-chat) | Uma conversa individual pode originar um grupo com cópia opcional de mensagens recentes. Há um primeiro respondente, menções e passagem da palavra entre agentes com limites de tempo e de turnos. | É o precedente mais próximo da **experiência de conversa**. Aproveitar o convite no cabeçalho e o controle de turnos. O exemplo de cópia é para um grupo novo. |
| [Casama · conversas em grupo](https://docs.casama.ai/guide/group-chats) | Várias menções acionam bots em paralelo. Um bot pode chamar outro e a cadeia para após seis repasses por mensagem da pessoa. Há opção de impedir que menções entre bots iniciem trabalho. | Permitir colher opiniões sem influência inicial e devolver o controle à pessoa. O limite de seis é uma escolha desse produto. |
| [T3 Code · grupos de threads](https://t3.codes/docs/thread-sidebar#thread-groups-beta) | Organiza conversas existentes pela barra lateral, em lote ou por arraste. A seção de grupos exclui subagentes, conversas laterais e etapas de workflow. | Bom desenho para selecionar e localizar conversas. O pedido do Bastion vai além da organização visual e inclui explicitamente as subthreads. |
| [Claude Code · equipes](https://code.claude.com/docs/en/agent-teams) e [mensagens entre sessões](https://code.claude.com/docs/en/cross-session-messaging) | Colegas têm contextos próprios e podem conversar entre si. Separadamente, uma sessão pode mandar texto a outra em andamento sem transmitir o histórico inteiro. | Mandar uma pergunta e compartilhar o histórico são decisões independentes. Um retorno da origem pode ser útil mesmo sem sincronização contínua. |
| [SillyTavern · seleção de falas](https://docs.sillytavern.app/usage/core-concepts/groupchats/) | Oferece acionamento manual, ordem de lista, menções e controle de respostas consecutivas em conversas com personagens. | Manter uma saída muito simples quando a discussão se perde. A pessoa escolhe quem responde agora. |
| [Microsoft Agent Framework · group chat](https://learn.microsoft.com/en-us/agent-framework/workflows/orchestrations/group-chat) | Um coordenador escolhe a próxima fala por ordem, função personalizada ou modelo. | Uma regra local resolve a primeira versão. Dá para testar uma escolha por modelo depois, medindo a contribuição e o custo. |

Nas fontes consultadas, não encontrei demonstração de todo o percurso em um único produto, incluindo escolher uma tentativa de workflow em curso e fazê-la falar em um grupo anterior. Esse é o ponto do desenho que mais merece validação com o uso real.

## Quem fala, quem responde e quando parar

Recomendo começar com três gestos familiares e uma regra de parada.

- **Perguntar ao grupo.** A primeira rodada dá uma oportunidade a cada participante relevante. Uma resposta publicada por vez. A partir da segunda, o agente recebe as falas anteriores e pode apontar exatamente qual argumento muda, contradiz ou complementa. Pode também passar a vez. A interface mostra quem está respondendo e permite pular.
- **Usar @ ou responder a uma fala.** Uma pergunta dirigida chama só os escolhidos. Uma réplica preserva o vínculo com a mensagem. Quando a pergunta é aberta, o agente pode pedir que um colega verifique algo, por exemplo se o lote pode ser dividido. O sistema decide se cabe mais uma resposta nessa rodada. Um nome mencionado dentro de um documento importado nunca dispara outra fala.
- **Intervir.** A mensagem da pessoa tem prioridade. Uma correção substitui a pergunta pendente e impede que uma resposta à versão anterior entre como atual. **Pausar** interrompe a sequência do grupo. **Retomar** usa o estado revisado. **Resumir** encerra a rodada e mostra proposta, objeções, evidências, quem ainda não respondeu e o que depende da pessoa.
- **Parar por padrão.** Começaria com uma passagem pelos convidados e até duas réplicas adicionais por pergunta aberta. Sem nova contribuição, o grupo devolve a vez antes. Há um limite de tempo e de consumo por rodada. Só a pessoa abre uma nova. Um grupo com quatro vozes teria até seis falas automáticas, mais uma síntese se pedida. É uma hipótese de uso, sujeita a teste.

“Todos ao mesmo tempo” aqui significa **todo mundo na mesma conversa**, com oportunidade de intervir e se responder. Para perguntas que pedem estimativas independentes, eu ofereceria depois **Ouvir todos primeiro**. Cada um prepara sua leitura sem ver as demais, o grupo revela as respostas juntas e abre réplicas sobre as diferenças. Isso permite comparar opiniões sem sacrificar o diálogo.

## O que a pesquisa muda na proposta

| Evidência | Limite da evidência e decisão sugerida |
| --- | --- |
| [Chaves e Gerosa, CHI 2018](https://users.ime.usp.br/~gerosa/papers/chi2018-chaves.pdf) observaram confusão relatada e tentativas de organizar os turnos na interação com vários chatbots. | O estudo usou operadores humanos simulando chatbots em turismo. Para o Bastion, mostrar autor, destinatário, fala citada e quem está escrevendo. Testar compreensão com pessoas. |
| [Du et al., ICML 2024](https://proceedings.mlr.press/v235/du24e.html) observaram ganhos em tarefas de raciocínio e factualidade com propostas individuais seguidas de debate. | Tarefas avaliáveis não representam toda decisão de negócio. Usar o debate para confrontar premissas, sobretudo quando cada origem tem informação diferente. |
| [Debate or Vote?, NeurIPS 2025](https://proceedings.neurips.cc/paper_files/paper/2025/hash/934252acd87f254d5d4672fbde283bd2-Abstract-Conference.html) atribui à votação simples boa parte dos ganhos em sete conjuntos de testes. [Kaesberg et al., ACL 2025](https://aclanthology.org/2025.findings-acl.606/) mostram que a escolha do protocolo depende da tarefa e que mais rodadas antes do voto podem piorar o resultado. | Comparar o grupo com uma única resposta bem informada e com opiniões independentes. Não há base para prometer mais acerto conforme se acrescentam vozes ou rodadas. |
| [Song et al.](https://arxiv.org/abs/2411.04578) observaram maior pressão social e mudança de opinião com vários agentes, preservando o conteúdo da conversa. | O contexto foi discussão de temas sociais. Evitar apresentar “4 de 5 concordaram” como prova de qualidade. Duas subthreads podem repetir o mesmo dado. Mostrar a fonte comum, a objeção mais forte e quem ainda não se pronunciou. |

### O que experimentamos aqui

Nos [ensaios com agentes temporários](ENSAIOS.md), uma pesquisa conhecia a duração de um teste, Operações conhecia a escala e Produto conhecia os clientes. Quando a pessoa reservou mais 15 minutos para notas, a pesquisa respondeu diretamente que três sessões exigiriam reduzir a duração de 30 para 25 minutos. O grupo passou a recomendar duas. Um único assessor com todos os fatos também recomendou duas, em uma fala contra seis. Nenhum dos dois verificou se os demais clientes estavam de fato disponíveis na segunda.

Na outra comparação, duas falas apoiavam três vagas, ambas com a mesma escala antiga. Uma terceira sustentava duas vagas. Mesmo sem metadados, o assessor foi conservador. Com a origem e a relação entre as versões, explicou por que a escala mais nova substituía as outras duas referências. **Guardar de onde veio uma afirmação é tão útil quanto guardar quem a disse.** São observações exploratórias de cenários fictícios. O facilitador fez os repasses.

## O que construir primeiro

1. **Reunir o trabalho já feito e conversar.** Grupo novo ou existente, agentes, conversas em andamento e as duas espécies de subthread. Convite com recorte, início explícito, fala identificada, réplica entre agentes, menção, intervenção, pausa e retomada. Incluir a thread solta quando essa origem estiver disponível na base. Um grupo deve ser útil já na primeira entrega.
2. **Chegar a uma conclusão que dê para conferir.** Trazer resultados novos de forma seletiva, confrontar versões, citar a fonte de cada ponto, destacar divergência e registrar a decisão da pessoa. A simulação antecipa essa experiência.
3. **Experimentar quando vale ampliar a conversa.** Comparar a rodada normal com opiniões independentes antes da discussão. Caso os recortes se mostrem insuficientes, experimentar uma pergunta pontual à sessão original, com retorno identificado e controle de acesso. Conexão contínua e ações externas exigem decisões próprias.

A pergunta para o primeiro uso é simples. **A pessoa consegue aproveitar uma descoberta de uma subthread em andamento, fazê-la mudar a posição de outro agente e sair sabendo o que decidiu, sem copiar e colar contexto?** O [desenho técnico](DESENHO.md) traduz essa pergunta em comportamentos observáveis, riscos, testes e critérios de comparação.

Este estudo preserva a definição de Threads soltas e o aplicativo atual. Nenhuma fase de desenvolvimento foi iniciada, nenhum ciclo de produto foi marcado como entregue e nenhuma decisão real foi registrada.
