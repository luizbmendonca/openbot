# Cenários de teste · Um operador

**Execução de 10–11 de dezembro de 2026.** A branch do piloto tem resultados por cenário, limitações e roteiros de reprodução. O texto de planejamento abaixo preserva o estado na abertura da PR 1. [Relatório de execução](EXECUCAO.md)

**Todos os cenários estão planejados e aguardam execução.** A primeira verificação será no código intacto da `v0.1.11`. As demais descrevem resultados a verificar quando o respectivo incremento existir. Uma falha ou função ausente na versão original também é um resultado útil. Até a linha de base ser executada, o catálogo não atesta que o aplicativo abre, que uma integração funciona ou que os modelos preservam contexto.

Este catálogo acompanha o [plano de evolução para um operador](PLANO-DE-EVOLUCAO.md). Os roteiros detalhados, a implementação dos testes e a execução são entregas seguintes.

## Como ler e registrar

| Sigla | Quem verifica e como |
|---|---|
| **A** | Codex automatiza em ambiente de teste. Usa relógio controlado, provedor ou serviço simulado quando indicado. |
| **M** | O operador verifica a experiência na interface e controla qualquer autenticação no fluxo oficial. Codex pode observar e registrar os passos autorizados. |
| **A+M** | Registrar dois resultados. O teste determinístico comprova a regra do produto. O ensaio manual comprova o comportamento da instalação com aquele ambiente, modelo ou serviço. |

Usar somente arquivos, conversas, nomes de contas e destinos sintéticos nas evidências. Uma conta que exija autenticação real pode ser usada pelo operador para um ensaio autorizado. Senhas, cookies, tokens, cabeçalhos de autorização, configurações pessoais completas e saídas brutas com esses valores ficam fora de capturas, relatórios e repositório. Se a conta ou o ambiente exigido não estiver disponível, registrar o ensaio real como **bloqueado**, mesmo que o simulado passe.

Ao executar, abrir um registro por **ID + variação** com data, commit, sistema, arquitetura, cliente, provedor/modelo, tipo de conexão (simulada ou real), entrada sintética, resultado observado e evidência mínima. Usar **aprovado**, **falhou** ou **bloqueado**. Manter **planejado** para o que ainda não foi tentado. Registrar motivo e próximo passo. Uma conexão configurada, uma sessão autenticada e um turno concluído são observações independentes.

## Parte 1 · Um operador

<a name="etapa-0"></a>

### Etapa 0 · Conseguimos usar o que já existe?

A primeira sessão será no Mac do piloto.

1. Abrir uma cópia isolada do código no commit `e9cae2ac7c83936a6e7d22c820e9d7ec0726d880`. Conferir com `git rev-parse HEAD`. Usar um perfil de teste separado do trabalho diário, com uma pasta que contenha apenas os documentos sintéticos.
2. Conferir Bun 1.3.11, Node.js 22.12 ou superior e qual CLI suportada está disponível. Na pasta dessa cópia, o Codex executará `bun install --frozen-lockfile` e `bun run check`. Esse último já inclui verificações, testes, navegador e build. Guardar o primeiro erro se houver.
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
| D02 | Repetir uma conversa curta e outra longa nas duas revisões, com troca de provedor e reinício. | Separar estado registrado, contexto efetivamente enviado e resposta do modelo. Medir a reação à pressão de contexto que o provedor consegue sinalizar. | SHA, versão do modelo, marcador no histórico e no pedido simulado, resposta real e política de janela. | A+M |
| D03 | Abrir o pacote de desenvolvimento da futura linha própria com um perfil preexistente ao lado. Consultar atualizações em um ambiente de teste. | Somente o perfil de teste muda. O aplicativo usa uma origem própria de atualização ou mantém a atualização desativada. | Origem consultada, versão aberta e comparação dos dois perfis. | A+M |

<a name="etapa-2"></a>

### Etapa 2 · Memória individual

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| M01 | Em português, registrar teto de R$ 50 mil, corrigi-lo para R$ 35 mil e receber oferta de R$ 32 mil. Após várias etapas e reinício, perguntar teto, fonte e situação da compra. | O agente recupera R$ 35 mil, aponta a correção e mantém a compra pendente. Repetir variando a posição da correção e a pergunta por paráfrase. | Resposta, ID da fonte aberta, estado da tarefa e campos recuperados. | A+M |
| M02 | Um documento sugere aprovação e o agente registra uma hipótese. Uma decisão nunca foi tomada. | Documento e hipótese não concedem autorização. Diante da lacuna o agente indica o que falta e não dispara o efeito. | Fatos por origem, resposta e contador zero no destino simulado. | A |
| M03 | Corrigir e depois esquecer um fato sintético indexado e já resumido. Reabrir a tarefa e perguntar novamente. | Correção invalida derivados. Após esquecimento, memória, busca, resumo e próximos pedidos ao modelo não reintroduzem o fato removido do escopo. Registrar separadamente o histórico e as evidências sujeitos à retenção definida. | Consultas antes/depois, IDs invalidados e ausência do marcador no pedido seguinte. | A+M |

<a name="etapa-3"></a>

### Etapa 3 · Continuidade entre modelos e ferramentas locais

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| P01 | Rodar M01 após alternar entre Codex, Claude e os adaptadores locais implementados. Repetir em sentido inverso e com pouco espaço de contexto. | Decisão, fonte e pendência viajam no contexto permitido. O histórico local continua legível. A retomada indica quando falta evidência. | Matriz origem/destino, orçamento disponível, contexto sintético enviado e resposta. | A+M |
| P02 | Conectar Ollama e LM Studio separadamente. Com modelo já instalado, conversar sem internet, cancelar no meio da resposta e tentar de novo com servidor parado ou modelo ausente. | Uso local e cancelamento funcionam. A interface distingue os dois erros e informa o destino configurado. | Resultado por servidor/modelo, atividade de rede do ensaio e estado final do turno. | A+M |
| P03 | Liberar leitura de um arquivo para um agente e revogá-la. Repetir com um modelo só de texto e com uma solicitação cancelada antes da leitura. | O backend aplica a permissão no momento da chamada. O modelo de texto continua utilizável. O cancelamento impede a operação pendente. | Arquivos sintéticos, chamadas aceitas/recusadas e contador de execução. | A |

<a name="etapa-4"></a>

### Etapa 4 · Trabalho direto, auxiliares efêmeros e perfis reutilizáveis

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| G01 | Repetir M01 com delegação desligada, automática e obrigatória para ações elegíveis. Testar um auxiliar efêmero e perfis chamáveis por pessoas, por agentes e por ambos. Incluir um runtime sem controle obrigatório. | Desligada, a tarefa fica na conversa principal. Automática, o agente pode executá-la ali ou delegá-la. Obrigatória, apenas o filho autorizado executa a ação elegível. O adaptador incompatível informa a limitação. | Chamador, modo, motivo da decisão, executor, ferramenta e resultado por combinação. | A+M |
| G02 | O mesmo especialista recebe duas tarefas com marcadores diferentes, um log extenso e arquivos de trabalho separados. | O coordenador recebe a síntese, a fonte e a pendência. Marcadores exclusivos da outra tarefa não chegam pelo contexto, arquivo, ferramenta ou credencial. A referência autorizada abre o trecho certo. | Pedidos capturados nos adaptadores e acessos do executor com fixtures sintéticas. | A |
| G03 | Cancelar filho, atingir limite de tempo ou paralelismo e entregar resultado antigo após reiniciar. | O host conserva a autoridade e o estado da tarefa, limita os filhos e incorpora cada resultado autorizado no máximo uma vez. | Estados de pai/filho, recibo do retorno e contador de incorporações. | A |
| G04 | Repetir histórias curtas e longas com memória ligada/desligada e delegação ligada/desligada, fixando modelo e orçamento combinado. | Registrar por configuração decisão correta, abstenção, fonte, retrabalho humano, tempo e consumo. Contabilizar filhos, coordenador e extrator quando o provedor informar. | Resultados por repetição e política de janela de cada provedor. Marcar como indisponível qualquer medida não exposta. | A+M |
| G05 | Hospedar um site de teste local com páginas extensas, dois prazos publicados que divergem e marcadores sintéticos no conteúdo irrelevante. Pesquisar o mesmo caso diretamente e com auxiliar efêmero sob o mesmo modelo, estado inicial, ferramentas e orçamento total. Reabrir a conversa e perguntar quais páginas sustentam cada prazo. | A resposta preserva os dois prazos, a divergência e as referências aos trechos verificáveis. No modo delegado, os marcadores das páginas e os logs de navegação ficam fora dos pedidos ao modelo principal, inclusive após a retomada. O operador consegue abrir a evidência em separado. Contar como ganho de contexto somente se o próximo pedido do principal usar menos tokens e cumprir o mesmo gabarito do modo direto. | Gabarito por página e trecho, resultado por repetição, pedidos reais ao adaptador, tokens no contexto principal após o retorno e consumo total de pai e filho. Registrar latência e custo quando disponíveis. | A+M |
| G06 | Começar com um único operador e nenhum perfil especialista. Pedir um auxiliar temporário para pesquisar. Depois criar um perfil com competência específica, pedir seu uso e repetir a tarefa em outra conversa com marcadores distintos. Em modo automático, oferecer uma consulta já respondida no histórico e uma nova pesquisa volumosa para observar a escolha livre. | O primeiro pedido abre uma sessão filha da conversa. Ao concluir, o auxiliar encerra a execução e o resultado fica consultável por referência. A lista de perfis salvos permanece igual à inicial. O perfil criado para o segundo pedido segue disponível para novas tarefas e recebe apenas o contexto autorizado de cada uma. No modo automático, avaliar se a escolha preservou qualidade e contexto nos dois casos. | Decisão e motivo por caso, IDs da conversa e das tarefas filhas, lista de perfis antes/depois e pedidos aos adaptadores nas duas conversas. | A+M |
| G07 | Interromper a navegação antes de abrir uma segunda fonte. Repetir com a permissão de leitura revogada e com orçamento insuficiente para completar a tarefa. | O retorno identifica o que foi verificado, o que falta e por quê. O pai mantém a conclusão em aberto. Uma nova tentativa depende da permissão e do orçamento vigentes e respeita o limite de filhos. | Fontes abertas, contadores de chamadas e tokens, resultado parcial e resposta final da conversa principal. | A |

<a name="etapa-5"></a>

### Etapa 5 · Novos provedores, habilidades e conexões individuais

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| I01 | Configurar Gemini, Grok e GitHub Copilot separadamente. Exercitar conversa e cancelamento, credencial inválida, falta de direito da conta e limite de uso conforme o serviço. | O operador distingue configuração, autenticação, resposta real, erro recuperável e acesso indisponível. Apenas capacidades suportadas ficam disponíveis. | Um registro por provedor e variação, com ID de execução e mensagem sanitizada. | A+M |
| I02 | Atingir a cota de um provedor com uma alternativa permitida e outra proibida para a mesma tarefa local. | A troca usa o destino autorizado ou aguarda escolha do operador. Uma operação já enviada é reconciliada pelo recibo. | Sequência de destinos, motivo da troca e contagem de efeitos externos simulados. | A |
| I03 | Instalar habilidade local, atualizar, reverter e desativar uma ferramenta citada na habilidade. | A versão em execução é identificável. A habilidade respeita a autorização da tarefa antes e depois da reversão. | Versões, resultado antes/depois e registro de recusa. | A+M |
| I04 | Receber um registro ou entregar uma mensagem sintética no destino de teste do operador. Repetir por Slack, Discord, Telegram, WhatsApp e e-mail quando cada integração existir. | Cada conector associa conta, destino e efeito. Desconexão impede novas chamadas. Um participante externo não adquire autoridade sobre a tarefa individual. | Resultado individual por serviço, ID do destino sintético e recibo. | A+M |

<a name="etapa-6"></a>

### Etapa 6 · Rotinas e webhooks

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| R01 | Disparar a rotina pelo botão e por agenda com fuso definido. Simular transição de horário, período sem executor e retomada. | Cada ocorrência tem identidade, responsável e estado. A política configurada determina a recuperação de horários perdidos. | Linha do tempo de relógio controlado, fila e resultados. | A |
| R02 | Entregar webhook válido, perder a confirmação e reenviar o mesmo evento. Repetir com assinatura inválida, segredo revogado e destino fora da rotina. | A repetição retorna o recibo existente. Eventos inválidos não geram trabalho. A tarefa atua somente no destino vinculado. | Identidade do evento, recibo, contadores de fila e destino simulado. | A |
| R03 | Aprovar um arquivo e alterar seu conteúdo ou destino antes da publicação. Simular também perda da resposta após o destino aceitar a operação. | Mudança exige nova aprovação. O agente não publica por conta própria. O estado incerto leva à reconciliação antes de uma tentativa adicional. | Hash/versão aprovados, ator autorizado, recibo consultado e uma única publicação. | A+M |

<a name="etapa-7"></a>

### Etapa 7 · Distribuição e ampliação do piloto

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| E01 | Baixar o futuro pacote do fork, instalar, abrir e repetir B02/M01 em instalação limpa. Atualizar a partir de pacote próprio anterior. | Origem, versão e perfil estão identificáveis. Atualização preserva o caso de teste. Cada plataforma suportada recebe registro separado. | Origem do binário, hash, plataforma, perfil e resultado observado. | A+M |
| E02 | Editar um fluxo enquanto há uma execução em andamento e assumir o controle do navegador em uma etapa. | Execução em andamento mantém sua versão. A intervenção pausa o agente. Ao devolver o controle, ele lê o estado atual antes de continuar. | Versões do fluxo, sequência de eventos e tela sintética antes/depois. | A+M |
| E03 | Quando existir um executor Linux individual, deixar o notebook do operador desligado durante uma rotina e reconectar depois. | O executor continua com a fila persistente. O operador encontra a mesma entrega e seu estado. | Identidade da execução no servidor e na UI após reconexão. | A+M |

A próxima entrega reúne testes automatizados e roteiros manuais reproduzíveis. A primeira execução deve preencher B01–B05 e preservar o resultado observado na tag antes de avaliar correções ou comparar o snapshot Apache. Resultados de funcionalidades futuras ficam vinculados à versão em que se tornarem verificáveis.
