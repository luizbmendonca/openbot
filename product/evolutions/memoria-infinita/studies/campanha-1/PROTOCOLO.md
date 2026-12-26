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
