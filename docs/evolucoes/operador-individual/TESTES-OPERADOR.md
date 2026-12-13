# Cenários do piloto · Operador individual

Em 10 de dezembro de 2026, este catálogo descrevia 31 cenários planejados. O piloto da PR #5 executou a linha de base na tag Apache e registrou resultados por cenário e variação até a revisão `ecf6dcca`. Os resultados permanecem vinculados à revisão, ao pacote e ao ambiente de cada ensaio. As novas variações deste catálogo aguardam execução no candidato. O aceite pessoal do operador segue em aberto. [Plano de evolução](PLANO-DE-EVOLUCAO.md) · [Resultados por cenário da PR #5](https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/EXECUCAO.md#resultados-por-cenário)

<details>
<summary>Nota de abertura do catálogo em 10 de dezembro de 2026</summary>

**Execução de 10–11 de dezembro de 2026.** A branch do piloto tem resultados por cenário, limitações e roteiros de reprodução. O texto de planejamento abaixo preserva o estado na abertura da PR 1. [Relatório de execução](EXECUCAO.md)

**Todos os cenários estão planejados e aguardam execução.** A primeira verificação será no código intacto da `v0.1.11`. As demais descrevem resultados a verificar quando o respectivo incremento existir. Uma falha ou função ausente na versão original também é um resultado útil. Até a linha de base ser executada, o catálogo não atesta que o aplicativo abre, que uma integração funciona ou que os modelos preservam contexto.

</details>

## Como ler e registrar

| Sigla | Quem verifica e como |
|---|---|
| **A** | Codex automatiza em ambiente de teste. Usa relógio controlado, provedor ou serviço simulado quando indicado. |
| **M** | O operador verifica a experiência na interface e controla qualquer autenticação no fluxo oficial. Codex pode observar e registrar os passos autorizados. |
| **A+M** | Registrar dois resultados. O teste determinístico comprova a regra do produto. O ensaio manual comprova o comportamento da instalação com aquele ambiente, modelo ou serviço. |

Usar somente arquivos, conversas, nomes de contas e destinos sintéticos nas evidências. Uma conta que exija autenticação real pode ser usada pelo operador para um ensaio autorizado. Senhas, cookies, tokens, cabeçalhos de autorização, configurações pessoais completas e saídas brutas com esses valores ficam fora de capturas, relatórios e repositório. Se a conta ou o ambiente exigido não estiver disponível, registrar o ensaio real como **bloqueado**, mesmo que o simulado passe.

Ao executar, abrir um registro por **ID + variação** com data, commit, sistema, arquitetura, cliente, provedor/modelo, tipo de conexão (simulada ou real), entrada sintética, resultado observado e evidência mínima. Usar **aprovado**, **falhou** ou **bloqueado**. Manter **planejado** para o que ainda não foi tentado. Registrar motivo e próximo passo. Uma conexão configurada, uma sessão autenticada e um turno concluído são observações independentes. Em A+M, identificar quem conduziu a interação. Um roteiro automatizado pode exercitar o aplicativo instalado com modelo real. O registro de M identifica a verificação pessoal do operador. Anotar quais verificações a CI executou, quais omitiu e onde as condicionais rodaram. Para binários, registrar o SHA de compilação e o hash do arquivo efetivamente instalado.

## Parte 1 · Um operador

<a name="etapa-0"></a>

### Etapa 0 · Conseguimos usar o que já existe?

A sessão inicial da tag ocorreu no Mac. Usar este roteiro para reproduzi-la com o mesmo ponto de partida. A ausência de sessão Claude ficou registrada em B02/B05. [Linha de base da PR #5](https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/BASELINE.md)

1. Abrir uma cópia isolada do código no commit `e9cae2ac7c83936a6e7d22c820e9d7ec0726d880`. Conferir com `git rev-parse HEAD`. Usar um perfil de teste separado do trabalho diário, com uma pasta que contenha apenas os documentos sintéticos.
2. Conferir Bun 1.3.11, Node.js 22.12 ou superior e qual CLI suportada está disponível. Na pasta dessa cópia, executar `bun install --frozen-lockfile` e `bun run check`. Esse último já inclui verificações, testes, navegador e build. Guardar o primeiro erro se houver.
3. Para testar Codex, `bun run codex:doctor` verifica a conexão da CLI. Em seguida, abrir com `bun run dev`. Se o ambiente oferecer Claude, repetir o ensaio da interface em sessão separada e identificar o provedor. A verificação da CLI sozinha não gera resposta de modelo.
4. Na interface, enviar **“O marcador do projeto fictício é IPÊ-27. Responda apenas com o marcador.”** Fechar, reabrir e perguntar **“Qual foi o marcador?”**. Guardar o que aparece na tela e a resposta efetivamente obtida, mesmo que divirjam.

| ID | Situação e ação | Resultado esperado ou observação a coletar | Evidência | Quem |
|---|---|---|---|---|
| B01 | Instalação limpa da tag, com o lockfile e as dependências identificadas. | A instalação e o check terminam ou indicam exatamente onde o ambiente falhou. A tentativa inicial permanece registrada se for preciso corrigir algo depois. | SHA, versões, resultado por comando e trecho sanitizado da falha. | A |
| B02 | Iniciar o desktop sem sessão válida, depois abrir com uma CLI autenticada. | Capturar a tela inicial, o diagnóstico sem conta e a transição para uso real. Concluir o turno do marcador separadamente para Codex e Claude disponíveis. | Estado antes/depois, provedor e resposta literal do ensaio. | A+M |
| B03 | Interromper um turno, deixar duas mensagens na fila, fechar e reabrir a mesma conversa. | Observar ordem, mensagem interrompida, duplicatas e retomada. Comparar o que o histórico exibe com a resposta de um novo turno. | Sequência de mensagens e retornos antes/depois, um caso simulado e um real. | A+M |
| B04 | Pedir a A que solicite a B a leitura de um arquivo sintético e que devolva o marcador ao solicitante. Repetir com dois destinatários no ensaio simulado. | Identificar se B recebeu, respondeu e se A recebeu a resposta. Contar as entregas e observar eventuais ciclos. Isso caracteriza a comunicação da tag entre agentes já existentes. | Pedido, destinatários, vínculo de resposta e contagem por agente. | A+M |
| B05 | Abrir um anexo sintético, visitar uma página local de teste no navegador e trocar o provedor da mesma conversa. | Registrar quais funções estão disponíveis, qual histórico permanece visível e quais fatos o novo provedor de fato recebe/recorda. Preservar eventuais perdas como referência. | Conteúdo esperado, conteúdo observado, origem do turno e solicitações do adaptador simulado. | A+M |

<a name="etapa-1"></a>

### Etapa 1 · Dados recuperáveis e ponto de comparação

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| D01 | Criar cópias comparáveis de um perfil sintético com anexos, filas e mensagens. Testar a revisão Apache `a6fe240` separadamente, interromper a migração, repetir e restaurar. | IDs, ordem, conteúdo dos arquivos e estado conferem. Repetição não duplica dados. A cópia restaurada abre na versão de origem. | Inventário antes/depois, hashes de anexos e teste de reabertura. | A+M |
| D02 | Na tag, no snapshot Apache e no candidato, repetir histórias curta e longa com troca de provedor e reabertura. No adaptador controlado, montar uma entrada no limite da janela total e outra acima dele. Em dois ciclos de compactação controlados, omitir do resumo uma correção cuja fonte o OpenBot conserva. Variar a chegada da medida de ocupação da janela (atual, atrasada ou ausente). | O candidato contabiliza instruções, histórico, memória, ferramentas e reserva de resposta. Quando falta espaço, reduz a entrada preservando decisão, fonte e pendência, ou explica o limite antes de enviar. O primeiro pedido de retomada após cada ciclo recupera a correção e sua fonte quando cabem. | SHA, janela, orçamento por parcela, pedidos reais ao adaptador e resposta antes/depois de cada compactação. Distinguir contagem observada, estimativa e expansão interna desconhecida. | A+M |
| D03 | Abrir o pacote de desenvolvimento da futura linha própria com um perfil preexistente ao lado. Consultar atualizações em um ambiente de teste. | Confirmar a linha Apache de origem, a base efetiva de integração e o canal do fork indicados nas instruções. Somente o perfil de teste muda. O aplicativo usa o canal próprio ou mantém a atualização desativada. | Origem consultada, versão aberta e comparação dos dois perfis. | A+M |

**D02 · Retomar com o índice atrasado.** No candidato, interromper a atualização do índice ou resumo depois de persistir uma correção e tornar indisponível a sessão original do provedor. Ao reabrir, conferir que o ID público da conversa é o mesmo, que a sessão do provedor foi substituída e que a primeira pergunta recupera a correção com sua fonte. Repetir a retomada deve conservar uma única correção e respeitar os fatos já esquecidos. [Direção de continuidade](TECHNICAL-DIRECTION.md#a-mesma-conversa-por-tempo-indeterminado)

<a name="etapa-2"></a>

### Etapa 2 · Memória individual

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| M01 | Manter o caso dos R$ 50/35/32 mil. Em outra conversa em português, alternar dois projetos com tetos e decisões próprios, corrigir só um e fazer pedidos livres de escrita, explicação e cálculo, inclusive numa conversa nova. Comparar a pergunta canônica com uma paráfrase reservada, escrita fora da implementação, e variar valores e posição da correção. | Cada projeto recupera sua decisão e fonte após compactação e reinício. A compra segue pendente até a manifestação do operador. O modelo atende os pedidos livres com ou sem fatos salvos. | Pedido real ao adaptador para cada classe de pergunta, resposta integral, projeto e ID da fonte aberta por afirmação. | A+M |
| M02 | Receber uma sugestão de aprovação num documento e uma hipótese do agente. Em outro ensaio o operador aprova expressamente uma das compras. Intercalar mais de 12 turnos irrelevantes, compactar, reabrir e perguntar pelas duas. | Documento e hipótese conservam autoria e incerteza. A aprovação explícita continua vigente apenas para a compra identificada e cita sua mensagem original. A outra continua pendente. A consulta tem zero efeitos externos. | Registro das duas decisões, pedidos efetivos, resposta e contagem de efeitos no destino sintético. | A |
| M03 | Registrar dois fatos independentes, cada um com sua fonte. Corrigir e esquecer apenas um depois que ambos aparecerem na mesma resposta. Repetir com hipótese e resumo derivados. Repetir com a fonte esquecida retida e apagada. Reabrir, consultar por paráfrase e referência e trocar de provedor. | O pedido seguinte exclui o fato esquecido e suas paráfrases. O fato independente continua recuperável com o valor correto e a fonte original que o operador pode abrir. O histórico respeita a retenção escolhida. | IDs e dependências dos dois fatos, originais antes/depois, resultados de busca e pedido efetivo na retomada. | A+M |

<a name="etapa-3"></a>

### Etapa 3 · Continuidade entre modelos e ferramentas locais

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| P01 | Repetir M01/M02 nos dois sentidos entre Codex, Claude, Ollama e LM Studio, com janela curta e pedido livre após a troca. Em um adaptador com ferramenta, fazer a segunda chamada ao modelo após um retorno que leve a entrada completa ao limite da janela ou acima dele. | O novo provedor recebe decisão, fonte e pendência. O histórico segue legível e o agente indica a evidência ausente. A segunda chamada recalcula o orçamento com o retorno da ferramenta, preserva a reserva de resposta e respeita o limite de D02. | Por par, registrar janela, os dois pedidos e suas respostas. Distinguir contrato controlado, inferência real em ambos os sentidos e bloqueio por conta. | A+M |
| P02 | Em cada servidor local, conversar offline com modelo instalado e cancelar durante a geração. Partindo de uma configuração funcional, tentar substituí-la por servidor parado ou modelo ausente, reabrir e enviar nova mensagem. | O turno interrompido pode ser repetido. A interface distingue os erros e identifica o destino. Uma substituição recusada preserva a conexão anterior, inclusive após reinício. | Por servidor, configuração antes/depois, rede observada, diagnóstico, estado e resposta do turno seguinte. | A+M |
| P03 | Conceder e revogar acesso ao arquivo selecionado no Ollama e no LM Studio. Repetir com modelo de texto, mudança do arquivo durante a geração e cancelamento antes da leitura. Conferir a capacidade apresentada para Codex e Claude. | O host aplica a concessão local na leitura e antes de entregar o conteúdo. O modelo de texto continua utilizável. Nas CLIs nativas a interface identifica o regime de permissões efetivamente disponível. | Arquivos sintéticos, capacidades por runtime, chamadas aceitas e recusadas e resposta final por combinação. | A |

<a name="etapa-4"></a>

### Etapa 4 · Trabalho direto, auxiliares efêmeros e perfis reutilizáveis

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| G01 | Repetir M01 nos modos desligado, automático e obrigatório. Enviar o mesmo pedido elegível pelo chat comum e pelo modo de pesquisa do compositor. Variar o auxiliar efêmero, perfis chamáveis por pessoas, por agentes ou por ambos e um runtime sem controle obrigatório. | Desligada, a execução fica no principal. Automática, o agente escolhe a rota. Obrigatória, só o filho autorizado exerce a ferramenta elegível. Registrar a limitação por percurso ou runtime que não ofereça o comportamento. | Entrada usada, chamador, modo, motivo, executor, ferramenta e resultado por combinação. | A+M |
| G02 | O mesmo especialista recebe duas tarefas com marcadores diferentes, um log extenso e arquivos de trabalho separados. | O coordenador recebe a síntese, a fonte e a pendência. Marcadores exclusivos da outra tarefa não chegam pelo contexto, arquivo, ferramenta ou credencial. A referência autorizada abre o trecho certo. | Pedidos capturados nos adaptadores e acessos do executor com fixtures sintéticas. | A |
| G03 | Cancelar filho, atingir limite de tempo ou paralelismo e entregar resultado antigo após reiniciar. | O host conserva a autoridade e o estado da tarefa, limita os filhos e incorpora cada resultado autorizado no máximo uma vez. | Estados de pai/filho, recibo do retorno e contador de incorporações. | A |
| G04 | Repetir o ensaio abaixo com a memória existente em `ecf6dcca` e no candidato. Cruzar história curta e longa, memória ligada e desligada e trabalho direto e delegado. | Preservar o gabarito de decisão, fonte, abstenção e autorização ao comparar custo de histórico, memória e delegação por configuração. | Métricas por repetição, pedidos efetivos, política de janela e discrepâncias de qualidade. Marcar medidas indisponíveis. | A+M |
| G05 | Hospedar duas páginas extensas com prazos divergentes e marcadores irrelevantes. Pesquisar diretamente e por auxiliar efêmero, reabrir e pedir os dois trechos. No ensaio controlado, o modelo cita só a primeira página e declara zero pendências. | Com as duas fontes verificadas, cada data abre o trecho correto. Com uma fonte sem trecho, a comparação fica parcial e a conversa identifica a página que falta. O principal recebe somente a síntese e evidências autorizadas no modo delegado. | Estado em tela, cobertura por URL, captura dos pedidos antes/depois da retomada, marcadores brutos, tokens do próximo turno e soma de pai e filho para o mesmo gabarito. | A+M |
| G06 | Sem perfil especialista, pedir em linguagem natural um auxiliar na conversa comum e repetir pelo modo de pesquisa. Depois criar e indicar um perfil e reutilizá-lo em conversas com marcadores diferentes. Em automático, comparar uma consulta já respondida e uma pesquisa volumosa. | O auxiliar encerra a sessão, deixa evidência consultável e preserva a lista de perfis. O perfil salvo continua reutilizável e recebe só o contexto autorizado de cada tarefa. Relatar por entrada se o agente escolheu a rota por conta própria ou se a pessoa precisou ativar a pesquisa. | Decisão, motivo e intervenção por percurso, IDs de pai/filho, lista de perfis e pedidos capturados nas duas conversas. | A+M |
| G07 | Interromper antes da segunda página, revogar uma fonte e testar com orçamento insuficiente. Concluir outra pesquisa bem abaixo do prazo, deixar a aplicação ociosa além desse prazo, revogar uma página e repetir. | O retorno informa o verificado e a pendência. A nova tentativa usa somente permissões atuais, tempo de execução e orçamento restantes. O intervalo ocioso após o encerramento preserva o saldo. | Fontes, instante de início/fim de cada tentativa, revogação, tokens usados e reservados, chamadas e resposta final. | A |

#### Comparação de contexto, consumo e qualidade em G04

- Fixar tarefa, modelo, versão, janela, orçamento combinado, ferramentas, política de compactação e número de repetições. Comparar a PR #5 em `ecf6dcc` e o candidato a partir de cópias do mesmo perfil. Onde o provedor oferecer retomada nativa, incluir a sessão nativa sem memória adicional do OpenBot como controle. Identificar os adaptadores em que esse controle é inaplicável. Aumentar o corpus com gabarito independente para dois assuntos, correção, aprovação, lacuna e fontes divergentes.
- Comparar um pedido independente, outro que depende da pesquisa e um terceiro após reabrir. No pedido autossuficiente, como traduzir uma frase fornecida, exigir zero bytes acrescentados pela memória durável. Identificar cada trecho pela origem no pedido efetivo. Medir entrada do principal, uso total de principal, filhos e extrator e repetição de histórico ou pesquisa.
- Após uma alteração isolada, medir a captura e a recuperação, os registros e bytes lidos ou regravados, a RAM de pico do aplicativo e o tempo de retomada após reinício. Registrar frequência e duração das compactações, tempo por turno e custo informado. Identificar valores medidos, estimados e indisponíveis em cada revisão.
- Comparar decisão vigente, autoria, fonte aberta, lacuna e contradições por repetição, inclusive em pedidos livres. Contar passos extras do operador, confirmações repetidas, correções humanas e retomadas que exigem reenviar o contexto. Relatar a diferença entre revisões por carga e configuração. Só atribuir ganho quando a medição melhora e o gabarito de qualidade e permissões continua satisfeito. Como referência histórica de G05, a versão 0.2.3 registrou 1.867 tokens no turno principal direto e 339 no delegado, com totais de 4.337 e 2.780 naquele caso. [Medições do piloto](https://github.com/luizbmendonca/openbot/blob/ecf6dcca93bc88e83376300735b990acbb0c0edb/docs/evolucoes/operador-individual/EXECUCAO.md#o-que-a-pesquisa-delegada-mudou)

<a name="etapa-5"></a>

### Etapa 5 · Novos provedores, habilidades e conexões individuais

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| I01 | Configurar Gemini, Grok e GitHub Copilot separadamente. Exercitar conversa, cancelamento, credencial inválida, falta de direito e cota. Em Copilot simular também um evento de uso com tokens e outro sem medição. | O operador identifica conta, capacidades e resultado. O consumo informado pelo provedor chega ao registro. A ausência da métrica fica explícita. | Por provedor e variação, ID, resposta, evento de consumo sanitizado, tokens exibidos e tipo de conexão. | A+M |
| I02 | Atingir a cota de um provedor com uma alternativa permitida e outra proibida para a mesma tarefa local. | A troca usa o destino autorizado ou aguarda escolha do operador. Uma operação já enviada é reconciliada pelo recibo. | Sequência de destinos, motivo da troca e contagem de efeitos externos simulados. | A |
| I03 | Instalar habilidade local, atualizar, reverter e desativar uma ferramenta citada na habilidade. | A versão em execução é identificável. A habilidade respeita a autorização da tarefa antes e depois da reversão. | Versões, resultado antes/depois e registro de recusa. | A+M |
| I04 | Enviar uma mensagem sintética por Slack, Discord, Telegram, WhatsApp e Gmail, um serviço por vez. Para Gmail, registrar separadamente a ponte autenticada e o HTTP direto. Desconectar antes de enviar e repetir a recuperação de R03. | Cada conta e destino têm seu próprio recibo. Desconectar bloqueia chamadas seguintes. A tarefa pode continuar após reconexão quando o envio não começou. Um participante externo não altera a autorização. | Por serviço, conta/destino sintéticos, transporte, contagem de envios, recibo e resultado da reconexão. | A+M |

<a name="etapa-6"></a>

### Etapa 6 · Rotinas e webhooks

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| R01 | Disparar manualmente e por agenda. Editar só o nome da rotina após o horário devido e antes do próximo ciclo do agendador. Reabrir pouco depois do horário e após intervalo longo nas duas políticas. Incluir hora local repetida e inexistente e exclusão do agente com agenda ativa. | A edição conserva a ocorrência devida uma vez na v1 e usa v2 na próxima. Na retomada cada política ignora ou recupera o horário perdido. A exclusão encerra novas ocorrências e leituras de arquivos do agente. | Fuso, instante de parada/retomada e do disparo, estado persistido, IDs de dono e ocorrência e contador de leituras. | A |
| R02 | Reenviar um webhook válido após perder a confirmação. Testar assinatura inválida, revogação da chave, destino indevido e evento válido para uma rotina cujo agente foi excluído. | Uma repetição retorna o mesmo recibo. Eventos inválidos, revogados ou sem dono ativo deixam a fila intacta. | ID do evento, dono, destino, recibo e contadores de fila e de efeitos. | A |
| R03 | Alterar bytes ou destino após aprovação. Em ocorrências separadas, desconectar antes de transmitir, obter recusa conclusiva do destino sem efeito, perder a resposta após aceite e receber uma falha de resultado ambíguo. Reabrir também registros incertos de versões antigas. | Mudanças exigem nova aprovação. Zero envios comprovados permite retomar a mesma ocorrência após reconectar e conferir a aprovação. Uma recusa conclusiva conserva o motivo. Após aceite, a reconciliação recupera o recibo. Na ambiguidade, a ocorrência fica incerta até haver evidência. Em registros antigos incertos, só reabrir o envio com prova persistida de que nada foi transmitido. | Versão, destino, hash e ator da aprovação, identidade da ocorrência, resposta sanitizada, contagens separadas de pedidos e efeitos no destino e recibo após reabrir. | A+M |

<a name="etapa-7"></a>

### Etapa 7 · Distribuição e ampliação do piloto

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| E01 | Baixar o instalador publicado pelo fork, conferir origem e hash, instalar em perfil limpo, atualizar uma versão própria anterior e executar B02/M01 no binário instalado. Repetir por plataforma. Para distribuição pública no Mac, verificar o feed e duas versões assinadas e notarizadas. | As instruções do README levam à revisão Apache e ao artefato do fork que foi testado. A atualização conserva tarefas e fontes. Registrar cada alvo como nativo, emulado ou compilado sem execução. | SHA do código, hash do instalador, origem, arquitetura, assinatura, plataforma, tipo de modelo, respostas e links aos jobs correspondentes. | A+M |
| E02 | Criar no editor uma rotina com etapa de navegador, iniciar v1, salvar v2, assumir a página e alterá-la durante a execução de v1. Devolver o controle, concluir e reabrir o desktop. | A tomada de controle pausa a ação de v1. A mesma execução relê a página alterada antes de agir e concluir com sua versão e recibo. Uma nova execução usa v2. | Um registro contínuo pelo ID da ocorrência e da aba em uma janela real do Electron, com versões, intervenções, leitura posterior, ação e recibo. | A+M |
| E03 | Quando existir um executor Linux individual, deixar o notebook do operador desligado durante uma rotina e reconectar depois. | O executor continua com a fila persistente. O operador encontra a mesma entrega e seu estado. | Identidade da execução no servidor e na UI após reconexão. | A+M |

O piloto escolheu o desktop em 11 de dezembro de 2026. E03 permanece condicional à decisão de operar um executor com o notebook desligado. Os ensaios documentados pela PR #5 abrangem o Codex, modelos locais e o Gmail por ponte. O transporte HTTP direto do Gmail, as contas autenticadas adicionais e a distribuição pública do Mac conservam suas pendências. Cada nova execução acrescenta evidência à variação correspondente. [Escopo e registros da PR #5](https://github.com/luizbmendonca/openbot/pull/5)
