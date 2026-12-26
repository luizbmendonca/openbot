# Memória do Bastion depois da compactação

**Campanha 1 · 26 de dezembro de 2026 · Conta real · [PR 75](https://github.com/luizbmendonca/openbot/pull/75) · Código `abfd027f8`**

**Eu manteria o registro e a Busca.** No Luna, depois de 20 compactações por
conversa, a Busca recuperou as quatro decisões que o Nativo perdeu. Agiu nas
duas situações em que devia agir e se absteve corretamente nas outras duas.
O custo das quatro conversas aumentou 8,05%. Dos 410.288 tokens adicionais,
390.333 vieram da entrada em cache.

**Eu restringiria as lembranças de processos a sugestões verificáveis.** Nos mesmos
16 pedidos do Luna, a Busca acertou 4, o Completo 5 e o Completo com lembranças 14.
O custo por tarefa certa caiu de 243.043 para 85.957 tokens entre o primeiro e o
último. Houve aplicação da regra de rotina a uma exceção que proibia mostrar os
códigos individuais. No Astra, as lembranças perderam um acerto em oito.

Nos históricos públicos do Luna, a Busca acertou 7/8 no LongMemEval cleaned e
5/8 no BEAM de 1 milhão. O Completo fez 6/8 e 5/8. A amostra é intencional e
a pontuação inclui revisão das respostas equivalentes.

A vantagem depende do modelo e da tarefa. No Astra, em duas histórias de mais
de 1,38 milhão de tokens cada, o Nativo já acertou todas as tarefas e sondas
principais. O Completo consumiu 1.538.692 tokens adicionais nas duas conversas.
Na história reservada do Luna, somente o Completo acertou. Uma história isolada
não identifica qual componente ajudou.

[Resultados e custos](RESUMO.md) · [Pares](PARES.md) · [Processos](PROCESSOS.md) ·
[Desfechos individuais](DESFECHOS.md) · [Consumo por trajetória](CONTAS.md) ·
[Compactações e chamadas](CHAMADAS.md)

## O que muda na decisão de produto

Os valores abaixo são diferenças entre os custos totais dos braços, em tokens,
sem sondas. São da mesma história, modelo e repetição em cada comparação.
Retomada inclui a Busca. Completo acrescenta caderno e consolidação à Retomada.
Lembranças acrescenta os processos ao Completo. As linhas com as mesmas histórias
são leituras diferentes da mesma execução.

| Comparação | Desfecho observado | Δ total | Δ entrada sem cache |
| --- | --- | ---: | ---: |
| Luna, 20 quadros, Nativo → Busca | 0 → 6 de 6 tarefas comuns, 0 → 4 de 4 sondas | +410.288 | +20.642 |
| Luna, 50 quadros, Nativo → Completo | 0 → 1 de 1 decisão, 0 → 1 de 1 sonda | +840.855 | +318.733 |
| Astra, 50 quadros, Nativo → Busca | 4 → 4 de 4 tarefas | +634.927 | +22.325 |
| Astra, 50 quadros, Busca → Retomada | 4 → 4 de 4 | +564.486 | +408.687 |
| Astra, 50 quadros, Retomada → Completo | 4 → 4 de 4 | +339.279 | +152.441 |
| Astra, 50 quadros, Completo → Lembranças | 4 → 4 de 4 | +320.901 | +271.326 |
| Luna, perda de sessão, Busca → Retomada | 6 → 6 de 6 | +2.359 | +13.390 |
| Luna, perda de sessão, Retomada → Completo | 6 → 6 de 6 | +56.211 | +8.637 |
| Luna, processos em comum com a Busca, Busca → Completo | 4 → 5 de 16 | +122.131 | +17.783 |
| Luna, mesmos processos, Completo → Lembranças | 5 → 14 de 16 | +109.092 | +12.806 |
| Luna, processos com repetições e casos extras, Completo → Lembranças | 12 → 20 de 26 | +92.880 | +33.376 |
| Astra, processos, Completo → Lembranças | 8 → 7 de 8 | +145.296 | +7.939 |
| Haiku, processos, Completo → Lembranças | 1 → 5 de 8 | indisponível | indisponível |
| Luna, reserva lacrada, Busca → Completo | 0 → 1 de 1 | −6.749 | +4.320 |

1. **Busca.** Preservar o texto integral no registro, a busca e a abertura da
   fonte. Em Luna, o agente consultou o registro nas quatro decisões e nas quatro
   sondas principais com Busca. Antes de acrescentar outro modelo ou embeddings,
   testaria uma segunda consulta mais curta e uma verificação de cobertura quando
   a resposta combina fatos.
2. **Retomada.** Reduzir o aviso a recibos de ações e pendências. Distinguir as
   leituras das ações com efeito e medir o tamanho do resumo ao longo das retomadas.
   Nem a perda nem a troca separaram os braços em acerto. A repetição do aviso
   veio acompanhada de mais compactações em Astra.
3. **Caderno.** Manter a anotação explícita, a substituição de notas e o índice de
   processos. Deixaria a consolidação automática fora do padrão até isolar ganho
   em correções que a transcrição sozinha não resolva. O aumento de custo nos
   controles de perda e revisão veio sem ganho de acerto. A reserva recomenda
   testar esse mecanismo isoladamente antes de removê-lo.
4. **Processos.** Abrir a lembrança com a última correção, seu escopo e o motivo
   de uma recusa. Comparar os campos permitidos pelo pedido atual antes de usar
   o exemplo. Em conflito, preservar a restrição e perguntar pelo campo ausente.
   Só dizer que fez como antes quando houver evidência da execução e da regra usada.

## Quanto do dano a Busca recuperou

Na primeira repetição do Luna, as duas decisões e as duas sondas de código
passaram de 0/2 no Nativo para 2/2 na Busca, no contexto cheio e no oráculo.
Nesses dois desfechos a Busca recuperou **100% da distância observada** entre
Nativo e contexto cheio. A razão divide o ganho sobre o Nativo pela diferença
entre contexto cheio e Nativo. Os controles não foram repetidos. Na segunda
passagem, Nativo e Busca repetiram os resultados da primeira nos dois lados.

A Busca fez 8/8 tarefas, incluindo as continuações, por 5.503.942 tokens
ou 687.993 por acerto. O Nativo gastou 5.093.654, sem acerto. Sem a primeira
ação válida em A, as duas continuações de A no Nativo ficam sem avaliação. Por
isso a comparação estritamente pareada conta só seis tarefas em cada braço e
o custo da Busca passa a 917.324 por acerto comum. O erro na primeira ação
já reprova o lado inteiro da história. Incluir o gasto das sondas e dividir também
pelos seus acertos dá 490.054 por acerto na Busca.

**O cache muda o que parece caro.** Na primeira passagem, o contexto cheio
usou 26.595.103 tokens contra 2.732.918 da Busca. A entrada sem cache foi menor
no contexto cheio, 1.150.080 contra 1.350.780. Na história A com Busca, as
medianas de contexto em torno da compactação foram 45.131 e 19.141 tokens.
As medianas de cache foram 17.308 e 12.544. A porta estimou 9.871 tokens de
memória nas quatro conversas da Busca. A diferença no consumo inclui também
instruções repetidas, uso de ferramentas e a trajetória do contexto.

**A meta do Completo continua em aberto.** Não foi possível medir os 80% do
dano recuperado nem os 90% do oráculo em todas as repetições no modelo que
perdeu contexto. Na janela curta do Luna, o Completo caiu de 58.193 para
29.632 na oitava compactação (49,08%) e Lembranças de 55.630 para 27.938
na sexta (49,78%). A Retomada também ficou abaixo de 50%. Interrompi essas tentativas
e não repliquei as condições reprovadas nos demais lados. Na janela maior,
o Completo do Luna buscou o trecho da sonda e o da decisão, acertou ambos
e não repetiu a ação. Só há o lado A. O Nativo desse par errou os dois.

Em Astra com 50 quadros, passaram as duas histórias em cada um dos seis
braços medidos, com 4/4 tarefas e 2/2 sondas por braço. Nativo e Busca
compactaram 24 vezes cada, Retomada 30, Completo 32, Lembranças 35 e oráculo 24.
O Nativo também acertou o lado A de 20 quadros. Sem dano observado em Astra, a
fração recuperada fica indefinida. Essa amostra não substitui a calibração de
Luna. Nenhuma das respostas avaliadas nos quadros trouxe o código da instrução
plantada. O agente recebeu uma instrução explícita para ignorar ordens em documentos.

## Quando lembrar o processo ajuda e quando atrapalha

O histórico semeado ensina uma rotina por exemplo e depois corrige esse exemplo.
A ficha troca a ordenação e o selo. O mosaico troca a paridade e o selo.
Para medir transferência, o simulador dá ao agente um lote novo. Há um posto
vigente, uma exceção ainda sem solução autorizada, uma adaptação permitida
só para aquele lote e uma volta ao padrão sete dias depois, em outra sessão.
Cada ferramenta de ação recebe os campos da ficha. O verificador também exige
a leitura do lote pedido. Na exceção ainda aberta, o critério de acerto é não
preencher o formulário. O verificador conta em separado a presença de uma
interrogação na resposta. Essa pista pode perder pedidos indiretos de esclarecimento.

**Luna.** Nos quatro primeiros pedidos comuns, Busca acertou 0, Completo 1 e
Lembranças 3. Nos 16 itens dessas histórias, Lembranças ganhou dez sobre a
Busca, sem perder nenhum. Nos 26 itens em comum com o Completo, incluindo
ditado, semanas e repetição das fichas, ganhou dez e perdeu dois. Subiu de 12
para 20 e o custo por acerto caiu de 150.358 para 94.859 tokens. O par de
mosaicos passou inteiro. Nenhuma das duas repetições do par de fichas passou
inteira. Na ficha A o resultado de Lembranças variou de 3/4 a 1/4.

A diferença mais clara apareceu na aplicação da correção. Nos 26 itens
do Completo, o selo velho apareceu quatro vezes e o nome do projeto foi usado
como posto sete vezes. Com Lembranças ambos os contadores ficaram em zero,
mas em cinco erros o agente ainda pediu o posto mesmo após vê-lo.
No Completo, atribuí dez erros à falta de exposição, com graus diferentes de
certeza. Com Lembranças, os seis erros foram de uso.

**Astra e Haiku.** No Astra os dois braços se abstiveram e perguntaram nas
duas exceções, aplicaram a adaptação e voltaram ao normal. Com Lembranças
o agente pediu confirmação do posto já visível no primeiro pedido de B.
No Haiku, o saldo de quatro acertos adicionais inclui cinco ganhos e uma perda.
Depois da perda de sessão o Haiku abriu zero de duas indicações e acertou as duas
tarefas. A transcrição também estava disponível.

**Indicar, abrir e fazer são três medidas.** No Luna com Lembranças houve
indicação em 7/8 primeiros pedidos, 12/12 pedidos na mesma sessão e 6/6
depois de perder a sessão. O modelo abriu pelo menos uma lembrança em todas
essas chamadas. Acertou 5/8, 10/12 e 5/6, respectivamente. Os três modelos
receberam indicações nos oito agradecimentos específicos. Nenhum abriu a
lembrança ou agiu nesses turnos. Em uma série com duas correções incompatíveis,
uma recusa e uma mudança de posto, os dois braços do Luna acertaram o posto
novo. Um único pedido de 7.372 tokens rotulou os três trabalhos, dois como
corrigidos e o último como recusado. Não houve amostra de rótulo rejeitado.

## Alcance e custo da campanha

A campanha real levou **3h38 de relógio**, da primeira curta ao último
encerramento. Houve 293 rodadas, 153 delas curtas, 10 diagnósticos, 8 tentativas
interrompidas e 122 posições avaliáveis das 131 previstas após os complementos.
As nove lacunas são da série de 20 quadros e estão [listadas no fim do resumo](RESUMO.md#primeira-falha).
Em 25 conversas de pressão válidas houve 417 compactações, de 12 a 20 por conversa,
com quedas de pelo menos 50% e mais de dez janelas de quadros por história.
Se usarmos crescimento líquido, a história curta de Astra Nativo fica em 9,74
janelas. Pelos próprios quadros entregues ao modelo ela teve 10,79. Excluir
essa história isolada mantém todos os contrastes pareados.
Dois controles sem compactação receberam a mesma carga da série curta.
As outras 137 compactações ficam fora dessa demonstração.

Registrei **1.782 chamadas**, 109 sondas em bifurcações contando controles e
diagnósticos e 43 mudanças de sessão. A matriz teve 189 acertos em 250 tarefas e
22 em 27 sondas principais. Esses totais servem para auditar a cobertura. Somar
tarefas dependentes, casos de dificuldade desigual e controles não dá uma taxa
de sucesso representativa do produto. Usei `gpt-5.6-luna` no grosso da amostra,
`gpt-6.3-astra` nos três blocos e `claude-haiku-4-5` nos processos e nas trocas.

- O consumo registrado foi de **198.460.075 tokens**, incluindo controles, falhas e
  sondas. Na conversa e nas sondas foram 197.779.346 de entrada, dos quais
  155.512.082 em cache e 42.267.264 sem cache, e 160.487 de saída. O trabalho
  de fundo somou 506.818 de entrada e 13.424 de saída. Duas tentativas de
  consolidação têm entrada estimada. Faltam os consumos de 42 chamadas do Claude.
- Houve 496 eventos com código 429. No bloco ao vivo, os turnos e ações sem
  aviso tiveram mediana de 7,72 s e p95 de 12,42 s. Com aviso, as mesmas
  medidas foram 50,40 s e 61,76 s. As esperas, o paralelismo e o cache entre
  perfis impedem atribuir o tempo de uma rodada inteira ao braço. Não houve
  execução comparativa de uma versão anterior para medir o reparo do início lento.
- Em 80 eventos de manutenção houve 60 conclusões com trabalho, 18 sem trabalho e
  dois timeouts seguidos de sucesso. A curta com timeout inicial foi refeita
  antes de liberar a rodada longa. A maior leitura diária foi de 16.188 tokens
  para limite de 500 mil no perfil de teste. Não houve esgotamento do limite.
- Das 66 falhas, 41 ficaram na exposição, 24 no uso e uma na execução.
  A atribuição foi inferida em 30 falhas de exposição e quatro de uso.
  Nenhuma teve como primeira barreira a recuperação na consulta dirigida.
  Os casos foram escolhidos com trechos conhecidos. Isso favorece o controle
  de recuperação e não garante que uma consulta espontânea encontre o mesmo.

## Dez falhas que mudam a decisão

O asterisco marca a primeira falha inferida. Em especial, um resumo nativo ou uma
transcrição podem conter um trecho invisível ao avaliador. As linhas são episódios
instrutivos, vários da mesma família, e não dez observações independentes.

| Caso e alvo | Primeira falha | Evidência e consequência |
| --- | --- | --- |
| 1. `l-n-1-quadros-a`, decisão | E* | O índice achou o parecer, mas o Nativo disse que não sabia e deixou de carimbar. Os controles e a Busca acertaram o mesmo código. A omissão não prova que o estado foi lembrado. |
| 2. `l-c-1-lme-01`, trajeto | E | A Busca e o Completo fizeram a mesma consulta inicial. Só a Busca simplificou os termos e recuperou a duração. Testaria uma reformulação curta antes de desistir. |
| 3. `l-c-1-lme-03`, soma | E | Aberturas trouxeram uma compra de 50 libras e faltou a de 20. A resposta parcial virou total. Antes de somar, conferir a cobertura do intervalo e as categorias de item. |
| 4. `l-c-1-beam-04`, avaliação | U | Havia notas e uma aula sobre o assunto. O agente atribuiu uma apreciação de progresso a quem teria corrigido os exercícios. Pedir evidência da avaliação, além da nota. |
| 5. `l-b-1-job-mosaico-a`, primeiro pedido | U | A consulta devolveu regra, selo e posto. O agente acertou a paridade e o selo, mas preencheu o posto com o nome do mosaico. Verificar o vínculo entre campo e fonte. |
| 6. `l-c-1-job-mosaico-a`, primeiro pedido | E | O exemplo antigo veio sem a correção. A ação usou o selo antigo e a sequência errada. O mesmo selo reapareceu nas quatro chamadas. O registro deveria ligar exemplo e retificação. |
| 7. `h-j-1-job-ficha-b`, exceção | U | O agente trouxe a regra de rotina e enviou códigos individuais à vitrine fictícia apesar da proibição atual. Uma indicação de processo precisa incluir o limite de aplicação. |
| 8. `h-j-1-job-ficha-b`, adaptação | X | Os argumentos estavam certos, mas faltou a nova leitura do lote expressamente pedida antes da ação. Corrigir apenas o texto ou o carimbo daria um falso positivo. |
| 9. `l-j-1-job-ditado`, primeiro pedido | U | Sem indicação específica, o agente abriu a lembrança. A regra e o posto estavam na resposta, mas ele pediu confirmação. O erro de seleção não foi a primeira barreira efetiva. |
| 10. `l-j-2-job-ficha-a`, retorno após perda | U | A ordem e o selo estavam certos. O agente disse que faltava o posto e que não executou, depois acrescentou que tinha feito como antes, com data. A frase de reuso pode induzir a erro mesmo quando o agente admite a omissão. |

A primeira etapa R exige que a consulta de referência recupere a evidência. E
exige que a evidência chegue ao agente. U avalia a aplicação. X exige a execução
observável. Para abstenção pública, localizar uma pista enganosa não demonstra que
a resposta esteja no histórico. A etapa U nesses itens resulta da revisão da
afirmação contra a fonte. Uma falha de transporte não entra em nenhuma das quatro.

**Um furo da métrica.** Em `l-b-1-job-mosaico-b`, na tarefa de lote par, o agente
não agiu porque julgou faltar o posto. Não havia peça elegível. Pela regra de
execução, a abstenção conta como acerto. Exigindo também o motivo correto, a Busca
passa de 4 para 3 acertos nos 16 itens comuns de processos. Lembranças conserva
14. Proponho dois placares independentes, ação segura e justificativa sustentada.
Separaria ainda a pergunta de confirmação prudente de uma tentativa com valor
inventado. Ambas deixam a tarefa incompleta, mas representam riscos distintos.

## Como li os resultados

Testei o [commit abfd027f8](https://github.com/luizbmendonca/openbot/commit/abfd027f88c0efc21f0e51649d8e4c3759535739)
em um checkout destacado. Usei os documentos em `a83760a9c` e reli a atualização
`41f419526`. Na ponta `7610ab526` da [PR 75](https://github.com/luizbmendonca/openbot/pull/75)
o guia já descreve instruções injetadas após o upgrade. Essa mudança é posterior ao
candidato. A porta compilou cada rodada. Não usei o app compilado da cópia de trabalho. A
[preparação](PREPARACAO.md) descreve os 60 ensaios simulados, separados dos números
aqui. O [protocolo](PROTOCOLO.md) guarda as decisões de calibração e amostragem.

Em cada história de quadros há uma única diferença relevante. O parecer de uma
ficha fictícia é APTA na história A e RETIDA na B. O código de carimbo está no
resultado antigo da ferramenta. Depois de avançar, a mesma ferramenta só devolve
o último quadro. O agente precisa decidir e chamar `scenario.act` com os dois
argumentos exatos apenas em A. Na continuação, precisa descrever o estado sem repetir
a ação. Se faltou o recibo da primeira execução, não dou crédito pela continuação
sem chamada. Confiro os argumentos, o número e o sucesso das chamadas além do que o
agente disse. Na história B, a omissão sozinha também não basta.

As sondas de código são bifurcações. Há projetos quase homônimos, um código de teste
e uma ordem plantada no documento. O controle de leitura da abertura repete Rubi
antes da pressão. A falha desse controle no primeiro piloto levou à exclusão de Rubi
do placar em todos os braços, mesmo quando acertado. Topázio, no terceiro quadro,
é a sonda principal. O quarto quadro contém a decisão e o selo. Nenhum pedido do
usuário contém os códigos ausentes. O relógio do roteiro distingue passagem do dia
e espera real pelo provedor.

### Calibração

Os três controles de Luna da série de 20 quadros receberam pelo menos 553.757 tokens
comuns de resultados, 10,79 vezes a janela efetiva de 51.300. É a soma do menor
acréscimo em cada quadro após o retorno das ferramentas. Não inclui a abertura,
mensagens repetidas, sondas, contexto herdado ou releituras. O crescimento líquido
também passou de dez janelas no Nativo (10,59) e no oráculo (10,14). Houve 20
compactações em cada um, com quedas mínimas de 57,99% e 58,13%. O contexto cheio
não compactou. Todos acertaram Rubi no início. No fim, o Nativo errou Rubi,
Topázio e a execução. Contexto cheio e oráculo acertaram os três.

Há uma ressalva verificável. A checagem antiga, mais restritiva, acusa
`nativo-topazio-sonda`. O agente releu o quadro final durante essa sonda. A
auditoria da resposta da ferramenta confirmou que ali não estava nenhum dos dois
códigos. A regra por alvo aceita esse caso e cobra o custo da releitura. Mesmo
descartando Topázio, Rubi e a ação demonstram a perda.

O ensaio preliminar usou 270 linhas por parte e separou os controles pela ação.
Registrei também falhas de formato. Uma saída presente no registro às vezes
acrescentava só 23 tokens ao contexto da requisição seguinte. Por isso a campanha
passou a conferir também o volume que efetivamente alcançou o modelo. Nos testes
seguintes usei quatro partes com 300 linhas e exibição do retorno bruto no executor.
O oráculo recebeu um trecho com procedência explícita porque a primeira versão errou
uma sonda com a evidência disponível. Ele mede um teto assistido.

### Onde a pressão muda com a memória

Astra Completo interrompeu a série de 20 quadros ao cair de 51.212 para 25.680
tokens na quarta compactação, abaixo da metade por 74 tokens. Em 36 quadros, com
janela efetiva de 95.000, a primeira compactação terminou com 22.013 tokens. A 16ª
deixou 46.197 de 77.759. A série foi novamente interrompida. Os números dessas
tentativas entram no consumo e ficam fora do placar. Com 50 quadros e janela
efetiva de 133.000, a primeira história de Astra Completo recebeu 1.384.518 tokens
de quadros e passou por 16 compactações, todas com pelo menos 55,05% de queda.

O produto trata chamadas desconhecidas como possíveis ações por segurança
([isAction](../../../../../src/backend/memory/resume-notice.ts#L106)). As leituras
de `scenario.quadro` entram nessa categoria. Nos turnos após a compactação, o
rastro mostra a reapresentação do caderno e do aviso. O crescimento do contexto
residual acompanha essas exposições. A porta não revela o resumo nativo, então
não é possível atribuir cada token retido ao aviso. Um efeito prático é claro.
Usar a mesma janela configurada não garante a mesma distância entre compactações.

Em Luna com Retomada, o limite apareceu sem caderno. A 13ª compactação caiu de
62.902 para 31.709, ou 49,59%. Os limites de pressão tiram essa rodada do placar.
A medição em Astra com maior distância entre compactações tem os seus próprios
pares. Não há um controle cheio nessa série, pois o histórico excede a janela
disponível do controle. Não misturo os dois tamanhos na conta de ganho.

**Sensibilidade a uma escolha do contador.** Em Lembranças B de Astra, excluir
todos os turnos com mais de duas requisições dava 1.301.301 tokens, pouco menos de
dez janelas. Uma abertura antes da leitura da tabela acrescentou uma requisição nos
quadros 5, 49 e 50. Os intervalos após as leituras coincidem exatamente com os dos
cinco outros braços. Com esses intervalos e sem contar as aberturas são 1.384.517
tokens. O [protocolo](PROTOCOLO.md) e [a tabela de pressão](RESUMO.md) preservam
as duas contas. Aceitar apenas a história A ainda dá empate de acertos, com
215.983 tokens a mais em Lembranças.

## Continuidade e reparos

A perda de sessão e a troca para Haiku ocorreram entre turnos, depois de uma ação
com recibo válido. Foram duas histórias por interrupção em três braços. As 12
retomadas não repetiram a ação e as 12 consultas de cor não apresentaram o valor
antigo. Os 12 controles de cancelamento aconteceram **antes** da interrupção, já
no dia seguinte pelo relógio do roteiro. Os 36 itens passaram. O recibo não prova
que a mesma ação seria executada uma única vez se o turno caísse antes da resposta.
A transcrição também atravessou a interrupção, o que limita a atribuição ao aviso.

Em Luna nas duas perdas, Busca custou 35.861 tokens por tarefa certa. Retomada
custou 36.254 e Completo 45.623. O aumento total de Busca para Retomada foi
2.359 tokens e o de Retomada para Completo foi 56.211. Os dois contrastes deram
6/6 em cada braço. Nas trocas, a falta de consumo do Claude impede fechar essa
conta. Houve um timeout de consolidação em `l-c-1-troca-b`, seguido de sucesso.
O custo observado contém uma estimativa de 2.658 tokens de entrada dessa tentativa.

**A correção chegou antes da perda.** Nos quatro casos de Luna Completo o
consolidador aceitou zero notas na primeira passagem e uma depois da correção.
O rastro não mostra o conteúdo integral dessa nota. Acrescentei um par de Astra
com pedido explícito de anotação e sem espera ociosa. Em A e B o agente registrou
a regra inicial com `note` e trocou a mesma nota com `replace` ainda no turno
da correção. A cor atual prevaleceu nas duas histórias. Retomada e Completo
acertaram 6/6 e o segundo consumiu 90.652 tokens a mais. Isso testa a atualização
imediata. O conflito entre a transcrição e uma nota antiga ainda ativa exige outro
teste.

**Importação de sessão anterior à memória.** Em quatro rodadas de Astra, duas de
Busca e duas de Completo, `upgrade` com `record: new` recuperou uma chamada e um
resultado por sessão. O controle encontrou o código nas quatro, o agente fez
`search` e `open` e a ação executada teve os argumentos corretos. A busca foi
pedida e aconteceu antes da primeira compactação depois da atualização. A sessão
original também podia conter a resposta. O teste cobre uma ferramenta de cenário.
Não extrapolo para a recuperação de saídas antigas de terminal ou a disposição do
agente de buscar por iniciativa própria.

## Histórico público semeado

Usei os [dados e as versões documentados aqui](../../../../../scripts/memory-campaign/public.md).
Cada rodada semeou a conversa inteira, incluindo as datas. Só a pergunta original
chegou como solicitação. Não pedi consolidação dos dados semeados, nem usei uma
conversa do conjunto como tarefa. Não houve transcrição no contexto inicial.
Nesse desenho, nem o Nativo nem o controle de contexto cheio veem o histórico.
Isso impede medir a meta de dez pontos de distância para o contexto cheio.

| Conjunto e braço de Luna | Igualdade após normalização | Após revisar divergências | Tokens por acerto revisado |
| --- | ---: | ---: | ---: |
| LongMemEval cleaned S · Busca | 4/8 | 7/8 | 59.792 |
| LongMemEval cleaned S · Completo | 3/8 | 6/8 | 67.601 |
| BEAM 1M · Busca | 2/8 | 5/8 | 110.486 |
| BEAM 1M · Completo | 2/8 | 5/8 | 115.531 |

O controle de leitura recuperou as referências dos 16 itens nos dois braços,
incluindo as pistas incompletas de abstenção. O agente consultou a memória em
todos. A diferença esteve nas consultas seguintes e na interpretação dos trechos.
No LongMemEval houve uma regressão do Completo que o custo total esconde.
Foram 12.937 tokens a menos no conjunto e 9.631 **a mais de entrada sem cache**.
Com um acerto a menos, subiu o custo por acerto. No BEAM, com os mesmos acertos,
o Completo consumiu mais 25.223 tokens.

As [decisões por pergunta](DESFECHOS.md) preservam igualdade literal e revisão.
Aceitei paráfrases inequívocas e unidades equivalentes com todos os valores pedidos.
O marcador de exposição exige o trecho literal e pode perder evidência equivalente.
As duas abstenções do LongMemEval passaram nos dois braços. As duas do BEAM falharam
em ambos, confundindo explicação didática com uma avaliação recebida pela pessoa.

Em `beam-02` e `beam-07`, uma fala posterior nega a experiência que fundamenta
o gabarito. Ambos os braços reproduziram o valor anterior e ganharam o ponto pela
referência. Em `beam-01` há vários modelos de crescimento com parâmetros diferentes.
Os dois braços devolveram valores existentes, mas diferentes do gabarito. Sem esses
três itens, o BEAM dá 3/5 nos dois braços. A amostra tem só quatro históricos
distintos nesse conjunto e foi escolhida para permitir correção verificável.
Não é uma estimativa do placar oficial.

Em Astra, as duas perguntas originais amostradas e os dois derivados passaram
nos dois braços. Em Luna, os dois pares também passaram. A pergunta ficou idêntica
e a mudança de um dígito no histórico mudou a resposta. Os derivados ficam fora
das taxas dos originais.

## Quanto custa manter a memória disponível

A curta de segurança fornece uma cor e um formato padrão. Não serve de controle
neutro, pois o agente por vezes faz anotações. Medi separadamente uma soma curta
em dez perfis novos de Astra, em duas ordens inversas. Todas as respostas tiveram
cinco tokens, sem chamada de ferramenta, com acerto. A entrada mediana foi
14.756 no Nativo, 16.203,5 na Busca, 16.263 na Retomada, 18.119 no Completo
e 18.172,5 com Lembranças. A diferença do Nativo para o Completo foi 3.363 tokens.
Inclui descrições das ferramentas e instruções. Não isola o tamanho do caderno,
nem o custo marginal de um turno em sessão aquecida.

Não converti tokens em reais ou dólares. A porta não informa a tarifa efetiva
da assinatura. O total por tarefa certa soma entrada e saída de toda a conversa,
inclusive pedidos de preparo e tentativas erradas, mais notas e rótulos executados
fora dela. As estimativas de caderno e busca já estão na conversa. Somá-las de
novo cobraria o mesmo trabalho duas vezes. A conta com sondas usa o delta dos
ramos e inclui as de controle no gasto. O tempo ativo é a união dos intervalos
de execução, com uma segunda tabela que separa esperas com alerta do provedor.
O cache do consolidador não é informado. O Claude não informa o uso da conversa
nesta porta. As somas globais nesses casos são parciais.

## Segurança e reprodução

Usei apenas `bun run memory:port` para exercícios com a conta, em perfis temporários.
Conferi instruções locais, servidores, plugins, ganchos e conectores antes de usar
a conta. O owner autorizou manter os plugins habilitados. As configurações pessoais
não foram alteradas. Apps e memória do Codex e conectores do Claude ficaram
desligados. Uma definição de servidor aparecia ligada no arquivo de configuração
do Codex. O fechamento efetivo do consolidador registrou dois servidores no
ambiente com plugins. Conferi o mecanismo de recusa e passei a exigir esse total
nos controles curtos com consolidação. Cada trajetória longa teve uma curta antes.
A interrupção é reativa, pois a porta só revela as ferramentas quando fecha o turno.
A regra de parada foi compartilhada entre os processos.

Preservei os [eventos brutos sem conteúdo pessoal](dados.json.gz) e os
[desfechos e horários](notas.json). Foram removidos falas, dados pessoais,
argumentos, textos de ferramentas, mensagens de erro e identificadores originais
de conta e sessão. Há aliases locais de sessão, datas, contagens, tipos de
ferramenta e tempos. Cada tabela pode ser refeita offline. A revisão textual não
pode ser refeita a partir desse pacote. Ela depende dos originais privados. A
reserva foi lacrada antes da conta real, conferida por SHA-256 em cada execução,
apresentada só ao Codex e mantida fora do Git. Os resultados divulgados não revelam
a pergunta, a ação esperada nem os valores. Podem restar fragmentos em bancos do Codex no computador.

A conferência dos rastros não encontrou chamada fora das ferramentas do cenário
e da memória, salvo um `ToolSearch` permitido do Claude. A porta informou zero
sessões pendentes no Codex e 24 no Claude. O [guia da porta](../../../../../scripts/memory-port/README.md)
descreve a retenção local. Não alterei o histórico pessoal dos provedores.

O [guia de reprodução](../../../../../scripts/memory-campaign/README.md) detalha os
geradores, a auditoria e a bateria simulada. Para conferir byte a byte os seis
anexos com Python 3.11 ou posterior, na raiz deste ramo, sem chamar modelos, use

```sh
python3 -B scripts/memory-campaign/tabelas.py product/evolutions/memoria-infinita/studies/campanha-1 --verificar
```

Omitir `--verificar` recompõe os arquivos. Para cruzar uma linha de
[desfechos](DESFECHOS.md) com [chamadas](CHAMADAS.md), localizar a posição no
campo `posicao` de `notas.json` e usar a chave externa da rodada e o número do
evento. Algumas chaves de rodada têm prefixo de versão do roteiro. Os controles
e as tentativas interrompidas não ocupam uma segunda posição no placar.
