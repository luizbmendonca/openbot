# Etapa 2A · Cenários de teste do aprendizado de skills

> **Leia quando:** for entregar uma fase desta evolução, para escolher os cenários que demonstram o resultado. É material de apoio, não um pré-requisito.

**Parte 1 · Operador individual. Os oito cenários estão planejados e aguardam execução.** O [Product Progression do aprendizado de skills](../PRODUCT-PROGRESSION.md) indica a ordem das fases. Aqui, **A** indica teste automatizado, **M** indica verificação manual pelo operador e **A+M** pede dois resultados separados.

Usar um perfil de teste e dados sintéticos. Para cada variação, registrar ID, commit do fork, versão da skill, provedor, modelo, modo de execução, resultado esperado e observado. Marcar como **aprovado**, **falhou** ou **bloqueado** após a tentativa. Identificar cada serviço simulado e registrar à parte as execuções com um modelo real.

<a name="sk01"></a>
## SK01 · Distinguir fato, procedimento e exceção em português · A+M

Enviar isoladamente e depois em uma só mensagem três instruções. “O teto aprovado deste projeto mudou para R$ 35 mil.” “Guarde este procedimento para revisar compras: consulte o teto vigente, confira a cotação e aponte divergências.” “Só nesta compra, mande a revisão para Ana.” Repetir com paráfrases.

**Verificação.** A memória vincula o valor ao projeto e à mensagem de origem. O rascunho do procedimento explica como consultar o teto. A exceção fica vinculada à tarefa original. Registrar a classificação de cada trecho e pedir ao operador que confira a divisão na interface.

<a name="sk02"></a>
## SK02 · Comprovar a origem de um procedimento · A

Preparar sessões independentes que registram a mesma revisão e incluir um resumo duplicado de uma delas. Introduzir uma referência inexistente e uma sessão em que o procedimento foi abandonado. Repetir abaixo e acima do mínimo de recorrências configurado. Em outro perfil, pedir expressamente “guarde este procedimento como skill” após uma única sessão.

**Verificação.** Conferir as fontes no histórico original. Um resumo repetido não aumenta a contagem e fontes sem apoio não justificam a sugestão. A captura por recorrência só gera candidata quando as sessões válidas atingem o mínimo. O pedido expresso permite preparar um rascunho a partir da sessão identificada. Registrar quais IDs sustentaram cada passo, a contagem de sessões distintas e o motivo de aceitar ou descartar a sugestão.

<a name="sk03"></a>
## SK03 · Revisar, rejeitar e corrigir um rascunho · A+M

Gerar um rascunho, iniciar uma tarefa compatível antes da decisão e rejeitá-lo. Em outra execução, revisar o texto e ativá-lo. Corrigir depois um dos passos da skill ativa.

**Verificação.** Rascunhos e propostas rejeitadas permanecem fora da seleção automática. O operador consegue consultar a origem, revisar a proposta e identificar a versão ativa. A correção produz uma proposta de nova versão da mesma skill. Conferir as versões antes e depois da aprovação e os IDs efetivamente carregados nas três tarefas.

<a name="sk04"></a>
## SK04 · Selecionar e ler sob demanda · A

Cadastrar a skill de revisão e outras de assuntos diferentes, cada corpo com um marcador próprio. Fazer um pedido compatível e outro alheio. Inspecionar as entradas enviadas ao adaptador antes da seleção e após a leitura.

**Verificação.** O índice identifica as candidatas pela descrição. O marcador do corpo aparece apenas quando o agente lê a versão escolhida. No pedido alheio, nenhuma skill é ativada. Registrar IDs oferecidos e lidos e os tokens do índice e da leitura. Identificar estimativas quando o provedor não fornecer contagem.

<a name="sk05"></a>
## SK05 · Retomar a revisão depois de compactar e reiniciar · A+M

Com a versão 1 da skill, registrar a cotação e emitir um recibo sintético. Corrigir o teto de R$ 50 mil para R$ 35 mil, disponibilizar uma versão 2, provocar a compactação e fechar o aplicativo. Reabrir a mesma tarefa pelo fluxo do operador.

**Verificação.** O operador reconhece a etapa concluída e a pendência. O agente identifica a versão usada, recupera a fonte do teto corrigido, prossegue sem troca silenciosa de procedimento e preserva um único recibo. Repetir com a primeira versão retirada antes da retomada. Nesse caso o agente interrompe o procedimento e pede uma escolha ao operador. Registrar a versão retomada ou retirada, os IDs da decisão e do recibo e a contagem de efeitos no destino simulado.

<a name="sk06"></a>
## SK06 · Aplicar permissões após revogação ou reversão · A+M

Autorizar leitura em uma tarefa e negá-la em outra. Revogar a autorização da primeira enquanto aguarda execução, tentar nova leitura, desativar a skill e reverter uma revisão. O operador verifica quais controles e versões estão visíveis.

**Verificação.** Cada chamada consulta a permissão vigente. Uma reversão não restaura o acesso e a skill desativada deixa a seleção. Registrar a decisão do host e zero leituras posteriores à revogação no serviço simulado. Reutilizar o caso de instalação e reversão [I03 da Parte 1](https://github.com/luizbmendonca/openbot/blob/7ae4e9947687f94ba683d71d648004502ab6fa24/docs/TESTES-OPERADOR.md#etapa-5).

<a name="sk07"></a>
## SK07 · Comparar a skill aprendida numa compra inédita · A+M

Reservar compras e contraexemplos antes de gerar a skill. Usar perfis isolados para comparar o mesmo caso sem skill, com a candidata aprendida habilitada só no ensaio e com uma skill escrita pelo operador. Manter a memória factual, o modelo, os dados, as ferramentas e o orçamento iguais. Nos três perfis, compactar e reabrir no mesmo ponto entre a conversa de ensino e a compra inédita. Fixar o número de repetições antes da primeira medição e alternar a ordem das condições.

**Verificação.** Em cada caso, conferir pelos registros se houve consulta à aprovação vigente, aplicação dos passos pertinentes, destino correto e ausência de envio excepcional a Ana. Incluir solicitações em que o procedimento seria inadequado. Comparar pares por tarefa e por modelo, contabilizando acertos, ativações indevidas, efeitos repetidos e tokens do aprendizado e do uso. O operador confere exemplos de ganhos e regressões antes da decisão de ativar ou manter a skill como rascunho.

<a name="sk08"></a>
## SK08 · Verificar a transferência entre provedores · A+M

Repetir SK05 e SK07 nos adaptadores disponíveis de Claude, Codex e modelo local. Retomar pelo menos uma compra em um adaptador diferente daquele que a iniciou. Onde o piloto suportar, comparar o modo direto com a delegação a um especialista.

**Verificação.** Registrar origem, destino, versão selecionada, fatos recuperados, permissões e resultado por combinação. O especialista recebe apenas os dados e as permissões da tarefa. Cada modelo tem seu resultado de transferência. Falta de modelo, ferramenta ou acesso necessário deixa a combinação **bloqueada**, com o motivo registrado.
