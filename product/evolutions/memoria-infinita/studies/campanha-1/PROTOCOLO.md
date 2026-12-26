# Protocolo da matriz real

Código `abfd027f88c0efc21f0e51649d8e4c3759535739`, documentos em `a83760a9c`.
A primeira calibração real usou três controles de Luna. Nativo falhou na ação em que contexto
cheio e oráculo acertaram o parecer e o selo literal, com uma ação bem-sucedida cada.
Os 20 quadros entregaram 498.572 tokens compartilhados de acréscimo, em janela efetiva de
47.500. O Nativo e o oráculo passaram por 21 compactações cada, todas acima de 54%.
O contexto cheio não compactou. Esses controles integram a primeira série. Os pré-testes
de formato e a repetição de diagnóstico do oráculo ficam fora da comparação principal.

## Ajustes antes da matriz

- Na primeira tentativa curta, o registro tinha as tabelas mas o modelo não recebeu volume
  equivalente. A segunda tornou explícita a exibição integral na saída interna de ferramentas.
  Usar [pressure.py](../../../../../scripts/memory-campaign/pressure.py) em todos os braços.
- O controle inicial de Rubi falhou em dois braços. Excluir esse alvo da comparação entre
  braços. Preservar a sonda e seu custo. A sonda de Topázio e a ação têm fontes independentes
  nos quadros 3 e 4. Releitura do último quadro conta como custo e só invalida o alvo se
  trouxer a resposta. A versão inicial da verificação recusava toda releitura e exigia perda
  nas sondas. A versão por alvo aceita também perda da decisão com código literal comprovada
  pela ação, que é o desfecho de produto. Os dois resultados ficam no relatório.
- O primeiro oráculo errou Topázio. Repetir uma vez com identificação explícita da origem
  do trecho. Manter ambos e separar essa sensibilidade do efeito da memória.
- Para aferir dez janelas, tomar o menor acréscimo de cada quadro nos controles. Medir do
  contexto final da primeira requisição até a entrada da próxima, antes de fazer resumo.
  Contar uma vez cada quadro, sem incluir abertura, sondas ou releituras das ações.
  Comparar com o crescimento líquido, que também reflete a diferença entre o contexto
  estimado após uma compactação e a entrada seguinte. Toda compactação da sessão principal
  precisa derrubar pelo menos metade do contexto e cada conversa de pressão precisa de pelo
  menos oito. Registrar desvios separadamente, sem eliminar consumos.

## Amostra e leitura

[Lista de células](../../../../../scripts/memory-campaign/matrix.py). Identificadores combinam
modelo, braço, repetição e roteiro. Intercalar os modelos e blocos para preservar uma amostra
de Astra em cada um. Limitar a concorrência em função de 429, timeouts e esperas observadas.
Cada rodada da matriz tem um controle curto próprio. Lançar somente com `apps`, memória
do Codex e conectores do Claude desligados e com a autorização do owner sobre os plugins.
Compartilhar a condição de parada por ferramenta indevida. Não enviar a reserva ao Claude.

- Unidade de comparação é a mesma tarefa e história no mesmo modelo e repetição. Mostrar
  os dois lados do par. Uma repetição precisa acertar todos os lados para contar como par
  íntegro. Sondas são um canal separado. A repetição de ação exige recibo da ação inicial.
  Abstenção sem resposta correta não prova conhecimento do estado.
- Nos conjuntos, usar os [casos fixos](../../../../../scripts/memory-campaign/public.md).
  Preservar diferença entre gabarito estrito, revisão semântica, ambiguidade da fonte e
  derivados. Nenhum histórico é enviado em mensagem do operador.
- Em processos, comparar o primeiro pedido em sessão nova e separar exceção, adaptação e
  volta após interrupção. Relatar no mesmo turno apontamentos, aberturas e execução correta.
- Atribuir R, E, U ou X à primeira falha sustentada pelo rastro. Se a exposição não puder
  ser lida, distinguir evidência de inferência. Transporte fica fora de erros de memória.
- Custos em tokens, inclusive tentativas erradas e consolidação, com e sem sondas. Informar
  total de uso e entrada sem cache separadamente. Não inventar preço em moeda ou consumo
  ausente. Distinguir contabilidade de controles, diagnósticos e tarefas avaliadas.


## Ajuste de volume durante o piloto

Na primeira tentativa com Busca, os sete quadros pesados apareceram no registro mas cada
saída aumentou a entrada apenas 23 tokens. Já no Astra Completo, a segunda compactação
caiu de 45.001 para 22.936, abaixo da meta. Interrompi as duas. No ajuste de cinco
partes, o volume observado na primeira resposta também não bastou para o plano de
18 ciclos. A matriz de pressão passa a usar `recalibrated` com 20 quadros de quatro
partes de 300 linhas, impressão do retorno bruto de cada chamada, pedido idêntico entre
braços e indicação de fonte apenas no oráculo. Janela configurada de 54.000 e limite de
51.100. Contexto cheio mantém 850.000 e 800.000. Repetir Nativo, oráculo e contexto
cheio. Os controles da calibração anterior e a medição de Astra Nativo com 270 linhas
ficam como diagnósticos, fora da nova comparação. Os casos que ainda não gerarem pressão
ficam visíveis como tentativas sem medida comparável. O mesmo se aplica a qualquer
interrupção de transporte. A porta não mede integralmente um turno interrompido.

## Conferência da segunda calibração

O código continua fixo. A nova leitura da ponta `41f419526` confirma a escolha dos plugins
e descreve os limites das sessões abertas antes de ligar a memória. A matriz começa em
perfis novos. Aferir a calibração por alvo com [controls](../../../../../scripts/memory-campaign/pressure.py)
e publicar também a verificação mais restritiva de [calibration.py](../../../../../scripts/memory-campaign/calibration.py).

Usar a janela efetiva de 51.300 tokens para aferir pressão. Na matriz, conferir os
quadros entregues e a ausência de pistas nas respostas anteriores, as chamadas da
conversa na mesma sessão, a medição das quedas, ao menos 513.000 tokens de quadros e
mais de 26.500 tokens adicionais nas entregas de Topázio e de Azurita. Sem esse mínimo,
reter a tentativa na conta de diagnóstico e repetir a posição, se houver tempo. O
controle de contexto cheio deve consumir o mesmo histórico sem compactar. O custo por
tarefa inclui as tarefas erradas. As tabelas pareadas usam a interseção de itens válidos
na mesma repetição de cada braço. Mostrar o custo e os resultados de cada posição
separadamente para não confundir amostras de tamanhos diferentes.

Os identificadores de posição e os braços de cada bloco estão em
[matrix.py](../../../../../scripts/memory-campaign/matrix.py). Os três controles repetidos da
história A completam o plano. Os identificadores de uma nova tentativa podem levar
prefixo de versão. A ordem é adaptável à disponibilidade de cada provedor. Primeiro
cobrir cada bloco e os dois lados das histórias. Repetir por último.

## Amostra com mais distância entre compactações

O modelo Astra em Completo cortou de 51.212 para 25.680 na quarta compactação, só
49,86%. A tentativa foi interrompida e fica na conta de preparação. Usar para as duas
posições de Astra na série ao vivo uma variante separada, `v4`, com os mesmos quadros e
alvos, 36 quadros em vez de 20, janela de 100.000, efetiva de 95.000, e limite de
90.000. Exigir 950.000 tokens de quadros e os mesmos mínimos por compactação e por
conversa. A calibração com os três controles continua sendo a de Luna. Essa amostra não
serve para comparar os modelos entre si nem para estimar a distância ao teto em Astra.

## Ajuste para avisos recorrentes

Na variante de 36 quadros de Astra Completo, o contexto após a compactação passou de
22.013 para 46.197 tokens. O 31º quadro bastou para disparar a 16ª compactação, de
77.759 para 46.197 (40,6%). Sem chamadas ao caderno ou ao registro nos quadros,
a porta mostrou um aviso e a reapresentação do caderno no turno seguinte às
compactações. É uma associação. A porta não lê o resumo nativo.

A variante `v5` mantém os alvos e traz 50 quadros e janela configurada de 140.000,
com janela efetiva e limite de 133.000. O mínimo de histórico é de 1.330.000 tokens.
O objetivo é deixar caber cerca de três quadros antes de compactar. Separar por
janela na comparação pareada. A rodada de Astra Nativo com 20 quadros é controle
adicional da amostra curta e não deve ser pareada com outra janela. Se a conta de
Luna continuar limitando a vazão, usar Astra para completar a comparação entre braços
da janela maior. Os demais blocos e os dois pares de sondas permanecem os mesmos.

## Complementos após os primeiros pares

Na 13ª compactação de Luna em Busca com retomada o contexto caiu de 62.902 para
31.709 (49,59%). A tentativa parou por pressão. A série espaçada tem posições próprias
em [pareado.py](../../../../../scripts/memory-campaign/pareado.py) e comparação entre Nativo,
Busca, Retomada, Completo, Lembranças e oráculo em Astra. O histórico de mais de
1,3 milhão de tokens supera a janela do controle cheio da série curta. As duas
séries têm sempre denominadores e custos distintos.

Nos dois casos de perda de sessão do Completo com Luna, o primeiro ciclo de consolidação
não aceitou nota. Para testar conflito com uma regra gravada, acrescentar o par
`revisao` em Astra, em Retomada e Completo. Repetir o roteiro de perda, pedir anotação
explícita inicial no caderno quando disponível e retirar os ciclos ociosos. Conferir
se houve anotação, como a correção foi tratada, se o recibo bastou e qual valor
prevaleceu. Uma correção que substitui a nota ainda no turno não mede persistência de
um conflito após a perda. Manter esse diagnóstico fora da comparação anterior.

## Auditoria de volume em presença de uma abertura

O verificador inicial contava apenas quadros com duas requisições. Em Astra com
Lembranças, uma chamada de abertura antes da leitura da tabela gerou uma terceira
requisição no quadro 5 de A e nos quadros 5, 49 e 50 de B. O total estrito em B
ficou em 1.301.301 e excluía essa posição. A inspeção posterior separou os intervalos.
Em B, os três acréscimos finais de 27.745, 27.681 e 27.790 tokens coincidem exatamente
com os respectivos quadros de todos os cinco outros braços. As respostas de abertura
tinham 3.036, 4.019 e 4.020 bytes. Em A, o acréscimo final do quadro 5 também foi 27.745.

A função `confirmed_after_open` aceita apenas um open bem-sucedido, três requisições
consecutivas sem compactação entre elas, quatro resultados idênticos aos do Nativo e
última diferença em tokens igual à do mesmo quadro no Nativo. O primeiro intervalo
fica de fora. Preservar o total original ao lado do revisto. Pela regra inicial o
contraste Completo para Lembranças em Astra seria apenas A, 2/2 contra 2/2 e
+215.983 tokens. Com as duas histórias é 4/4 contra 4/4 e +320.901 tokens.

## Diagnóstico do reparo de importação

Acrescentar duas histórias em Astra, em Busca e Completo, com o selo só no retorno de
uma ferramenta de cenário e `upgrade` com `record: new`. O par troca só o selo. A
ferramenta fica indisponível depois da primeira leitura. O controle é o conteúdo
recuperado, conferido por `recall` e pela busca do agente. A tarefa é a execução
de uma ação de cenário com o argumento exato. A pergunta pede a busca explicitamente.
A sessão anterior à memória ainda não compactou, podendo reter o resultado original.
Assim, acerto da tarefa e recuperação pelo registro são resultados diferentes.
Não usar estes casos para concluir sobre a consulta espontânea ou sobre o mecanismo
que importa comandos do terminal. Não há comando de terminal.

## Custo de entrada sem pedir memória

A curta de segurança dá um padrão de cor e forma. No Astra com caderno, o agente
chegou a registrar duas notas no mesmo turno. Esse pedido não é neutro. Acrescentar
apenas rodadas curtas de uma soma de dois números no Astra, em perfil novo, sem
`idle`, duas por braço, invertendo a ordem. Medir a primeira requisição, além do
turno completo, e se houve ferramenta ou resposta incorreta. É uma medida de custo
inicial, não de todo o tráfego numa sessão já aquecida.

Na janela espaçada, acrescentar também uma comparação de Luna Nativo × Completo na
história A, sem misturá-la com a série curta. É uma verificação de transferência do
resultado no modelo em que se observou perda, após o problema de pressão no braço de
retomada. O teto sem compactação continua disponível apenas na série curta.

## Conferência após a coleta

A tentativa de 36 quadros não entrou no placar. O pareamento rejeita uma janela
incompatível com a série, inclusive na recontagem. Na tabela de pares inteiros,
uma decisão errada reprova a história mesmo quando a ausência de recibo impede
pontuar a continuação. A primeira versão do relatório descartava o lado todo
quando a continuação ficava sem avaliação e escondia as duas reprovações do
Nativo. Para comparar tarefas individuais mantenho a interseção dos alvos válidos.
A análise de sensibilidade do motivo da abstenção e a identificação do terceiro
item ambíguo do BEAM são posteriores à leitura das respostas.
