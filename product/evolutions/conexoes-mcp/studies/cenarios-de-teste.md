# Cenários de teste da Parte 2 · Conexões MCP

> **Leia quando:** for entregar uma fase desta evolução, para escolher os cenários que demonstram o resultado. É material de apoio, não um pré-requisito.

**Os cenários estão planejados e aguardam execução, exceto o MCP04, exercitado na entrega da fase 01 (ver o [mapa](../PRODUCT-PROGRESSION.md)).** Em 13/12/2026 o owner tirou desta evolução o controle por agente e tarefa e a escrita confirmada. O MCP03 inteiro e a parte de escrita incerta do MCP06 ficam para a [issue #23](https://github.com/luizbmendonca/openbot/issues/23). Onde um cenário fala em selecionar a conexão para a tarefa, leia "ligar a conexão pelo assistente". Este catálogo acompanha o [Product Progression das conexões MCP](../PRODUCT-PROGRESSION.md). Os roteiros detalhados, a implementação dos testes e a execução são entregas seguintes.

## Como ler e registrar

| Sigla | Quem verifica e como |
|---|---|
| **A** | O agente de desenvolvimento automatiza em ambiente de teste. Usa relógio controlado, provedor ou serviço simulado quando indicado. |
| **M** | O operador verifica a experiência na interface e controla qualquer autenticação no fluxo oficial. O agente pode observar e registrar os passos autorizados. |
| **A+M** | Registrar dois resultados. O teste determinístico comprova a regra do produto. O ensaio manual comprova o comportamento da instalação com aquele ambiente, modelo ou serviço. |

Usar somente arquivos, conversas, nomes de contas e destinos sintéticos nas evidências. Uma conta que exija autenticação real pode ser usada pelo operador para um ensaio autorizado. Senhas, cookies, tokens, cabeçalhos de autorização, configurações pessoais completas e saídas brutas com esses valores ficam fora de capturas, relatórios e repositório. Se a conta ou o ambiente exigido não estiver disponível, registrar o ensaio real como **bloqueado**, mesmo que o simulado passe.

Ao executar, abrir um registro por **ID + variação** com data, commit, sistema, arquitetura, cliente, provedor/modelo, tipo de conexão (simulada ou real), entrada sintética, resultado observado e evidência mínima. Usar **aprovado**, **falhou** ou **bloqueado**. Manter **planejado** para o que ainda não foi tentado. Registrar motivo e próximo passo. Uma conexão configurada, uma sessão autenticada e um turno concluído são observações independentes.

## Cenários planejados

Aqui, **harness** é o aplicativo que já administra uma conexão. Ver um servidor anunciado ou conhecer o endereço dele ainda deixa em aberto qual cliente, conta, audiência e ferramenta estão autorizados. Nos testes de reuso, iniciar com uma conexão sintética no harness de origem e observar a interface que ele oferece oficialmente. Cada harness e servidor recebe resultado próprio.

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| MCP01 | Conectar um servidor MCP de teste por transporte local ou HTTP conforme o suporte anunciado. Negociar a sessão, listar ferramentas e executar uma leitura sintética. | O cliente mostra servidor, transporte e capacidades. Só declara a ferramenta utilizável depois de uma chamada bem-sucedida. Recursos e prompts são verificados apenas quando anunciados. | Registro separado por transporte, nomes de ferramentas e valor de leitura esperado. | A+M |
| MCP02 | Tentar servidor indisponível, incompatível ou sujeito à autenticação. Interromper a conexão durante uma chamada e reconectar. | A interface distingue erro de transporte, incompatibilidade e autorização. O cliente restabelece apenas o que o protocolo e o servidor sustentam e sinaliza o estado de uma chamada inconclusiva. | Categoria do erro, estado de conexão e resultado por tentativa. | A |
| MCP03 | Autorizar a leitura para um especialista numa tarefa e negar a outra tarefa ou agente. Repetir com modelo local habilitado para ferramentas. Negar escrita e desabilitar a conexão com uma chamada pendente. | O host aplica o conjunto autorizado no momento da execução. A escrita é recusada e a sessão respeita a revogação, inclusive após reinício. | Tentativas, lista antes/depois e contador zero de escritas. | A+M |
| MCP04 | Um MCP de leitura já está autorizado no Codex. O operador seleciona a conexão para a tarefa e pede uma leitura pelo App Server do próprio harness. | O harness de origem faz a leitura na conta esperada com a autorização existente. O OpenBot não solicita novo login nem recebe a credencial do serviço. Se a via estiver indisponível, registrar o resultado específico. Uma conexão direta conta apenas para MCP05. | Matriz por harness, mecanismo suportado, consentimento e marcador sintético de conta. | A+M |
| MCP05 | O harness expõe só a configuração, exige outro cliente autorizado, ou não fornece interface de reuso. Repetir com a autorização expirada ou revogada. | Informar a limitação e oferecer conexão própria quando suportada. Não abrir sessão em nome do usuário por dedução, copiar segredos de outro cliente ou ampliar permissões. Revogar a autorização produz o efeito previsto para seu escopo. | Motivo da indisponibilidade, estado de cada sessão e captura sanitizada do novo consentimento quando aplicável. | A+M |
| MCP06 | Dois harnesses ou servidores anunciam a mesma ferramenta para contas diferentes. Uma escrita autorizada é aceita no destino de teste, mas a resposta se perde. | A escolha vincula conta, ferramenta e servidor à operação. O host consulta o recibo ou marca o resultado incerto para decisão humana antes de repetir. | ID lógico da conexão escolhida, recibo e contadores por destino. | A |
