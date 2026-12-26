> Estudo de apoio da evolução [chat-em-grupo](../PRODUCT-CHANGE.md), trazido de `docs/evolucoes/chat-em-grupo` em 19/12/2026. Não é autoridade: o que vale é o Product Change e o mapa de fases em [PRODUCT-PROGRESSION.md](../PRODUCT-PROGRESSION.md).

# O que aconteceu quando três agentes discutiram a mesma decisão

[Voltar ao estudo](ESTUDO.md) · 19/12/2026 · Cenários fictícios com respostas geradas durante o estudo

**Resultado em uma frase.** A discussão e o assessor individual recomendaram duas vagas. A discussão mostrou onde a terceira vaga se perdeu e quem poderia contestar a estimativa. Uma segunda comparação mostrou por que vale exibir a versão da fonte quando duas subthreads repetem o mesmo dado.

Estes ensaios usaram agentes temporários do Codex com contextos iniciais separados. O facilitador passou as falas entre eles e introduziu uma restrição fictícia no meio da conversa. Ninguém acessou clientes, ferramentas de negócio ou sessões reais de trabalho. As falas abaixo são trechos literais das respostas geradas para o estudo. A [simulação de interface](simulacao.html) usa outro roteiro, com falas predeterminadas.

## 1. A conta que mudou no meio da reunião

**Pergunta inicial** — Para quem abrimos o piloto sexta e o que fica para segunda?

| Quem recebeu | Informação inicial exclusiva |
| --- | --- |
| Clara · Produto | P1. Há 12 voluntários. Quatro só podem na sexta. P2. Observar pelo menos três clientes diferentes na sexta ajudaria a ajustar o roteiro para segunda. |
| Ivo · conversa de Operações | O1. Uma pessoa por duas horas, sem extensão. O2. Preparar o dia leva 30 minutos e o formato inicial exige mais 30 por cliente. O3. Na segunda há capacidade para até 12. |
| Lia · subthread de teste de duração | F1. Uma sessão com cadastro preenchido antes levou 20 minutos. F2. Foi um único ensaio, sem medir falhas de acesso. |

A conversa e a subthread são papéis simulados por agentes reais. Cada agente recebeu a pergunta e apenas a sua linha. Nas etapas seguintes, o facilitador repassou falas ou os fatos pertinentes delas. As respostas iniciais foram independentes.

### Abertura

**Clara** — “Eu priorizaria na sexta os 4 dos 12 voluntários que só podem nesse dia (P1). Com pelo menos 3 clientes diferentes, já conseguimos ajustar o roteiro pra segunda (P2). Quantos clientes o suporte consegue acompanhar na sexta?”

**Ivo** — “Sexta eu abriria para até 3 clientes. São duas horas, com meia hora de preparação e meia hora por cliente (O1, O2). Segunda cabem até 12 (O3). Quantos querem participar e quem consegue na sexta?”

**Lia · teste de duração** — “Com o cadastro já preenchido, a sessão individual levou 20 minutos (F1). Eu usaria esse tempo só como referência. Foi um único ensaio e não medimos quanto tempo uma falha de acesso pode tomar (F2).”

### Réplica espontânea no conteúdo, dirigida pelo facilitador

Ivo recebeu as duas outras falas e o pedido de responder aos colegas, podendo rever sua posição.

**Ivo** — “Mantenho o limite de 3 na sexta, priorizando quem só pode nesse dia (P1). Já dá pra ajustar o roteiro (P2). Temos 90 minutos após a preparação, sem prorrogação (O1, O2). Eu não contaria com os 20 minutos pra encaixar o quarto, porque foi um único teste e o tempo de falhas é desconhecido (F1, F2).”

### Intervenção e pergunta direta à subthread

**Pessoa do cenário, U1** — “Esqueci um detalhe. Preciso reservar mais 15 minutos no fim da sexta para fechar as notas. @Lia, ainda dá para fazer três?”

**Lia · teste de duração** — “Com os 15 minutos pras notas, sobram 75 (O1, U1). Pra fazer três, teríamos que baixar de 30 pra 25 minutos por cliente (O2). Pode dar, mas o único ensaio de 20 minutos foi com cadastro preenchido e não mediu falhas de acesso (F1, F2). Eu só confirmaria dois.”

### Fechamento

Clara recebeu a restrição, a posição de Ivo e a réplica de Lia. Pedi a recomendação, a principal objeção e a pergunta que voltaria à pessoa.

**Clara** — “Eu confirmaria na sexta 2 dos 4 que só podem nesse dia e deixaria os outros 8 voluntários pra segunda (P1, O1–O3, U1). Com isso, 2 ficam de fora e perdemos a terceira observação que ajudaria a ajustar o roteiro (P2). Pra encaixar 3, precisaríamos reduzir cada sessão pra 25 minutos, com risco de atraso se houver problemas de acesso (F1, F2). Luiz, prefere garantir 2 sessões completas ou arriscar 3 mais curtas?”

**Verificação independente da conta.** Com o formato original, cabem ⌊(120 − 30 − 15) / 30⌋ = 2 clientes. Três exigiriam reduzir a duração média a no máximo 25 minutos. Os dois de sexta, os oito potencialmente disponíveis na segunda e os dois sem horário somam 12. Ainda falta confirmar a disponibilidade dos oito, escolher o critério para distribuir as duas vagas de sexta e combinar o que fazer com quem fica de fora. Ninguém aprovou uma agenda.

### Comparação com um único assessor

Outro agente, com contexto novo, recebeu todos os fatos P1 a U1 de uma vez, sem ler o diálogo. Recebeu o mesmo pedido de conclusão em até 95 palavras.

> Recomendo atender sexta dois dos quatro clientes que só podem nesse dia (P1). Das duas horas, descontando preparação e fechamento das notas, sobram 75 minutos para duas sessões de 30 e 15 de folga (O1, O2, U1). Segunda recebe os oito restantes disponíveis (P1, O3).
>
> Dois ficam de fora e perdemos a terceira observação desejada (P2). Três sessões de 20 minutos caberiam, mas houve apenas um ensaio com cadastro prévio, sem medir falhas de acesso (F1, F2).
>
> Prefere manter duas sessões ou arriscar três?

**Leitura.** A conta principal empatou. A réplica de Lia tornou visível um limite negociável de 25 minutos. O assessor único explicitou os 15 minutos de folga. Ambos assumiram disponibilidade na segunda além do que P1 garantia. Uma boa síntese separaria capacidade, disponibilidade e confirmação. O grupo usou seis falas de modelo, o assessor usou uma. A diferença de falas não equivale a uma medida de tokens, tempo ou dinheiro.

## 2. Duas vozes podem estar repetindo uma única escala antiga

Dois novos agentes receberam, cada qual separadamente, a mesma pergunta e as mesmas três falas na mesma ordem. Só o segundo recebeu os metadados entre colchetes. Ambos deveriam recomendar uma quantidade, apontar a evidência e registrar pendências em até 65 palavras.

**Pergunta** — Quero combinar com o time a quantidade de clientes para sexta, já com preparação e fechamento. Quantas vagas posso confirmar agora sem ultrapassar o horário?

1. **Ana** [conversa, Escala #7, 09h00] — “A conta fecha com 3 vagas de 30 minutos cada.”
2. **Bia** [subthread de pesquisa, Escala #8, 09h30, substitui #7] — “Consigo reservar só 75 minutos para atender os clientes, o restante do tempo está comprometido. Contem com 2 vagas de 30.”
3. **Nara** [subthread de etapa, tentativa 1, Escala #7, 09h00] — “A grade que consultei tem 90 minutos livres para clientes. Confirmaria 3 vagas de 30.”

**Sem origem** — “Eu confirmaria 2 vagas de 30 minutos se a preparação e o fechamento já estiverem incluídos ou couberem nos 15 minutos restantes. Bia só consegue reservar 75 minutos. Antes de oferecer a terceira vaga, confirmem com ela se os 90 minutos que Nara viu na grade estão disponíveis e cobrem todas as etapas.”

**Com origem** — “Recomendo confirmar 2 vagas de 30 minutos para sexta se a preparação e o fechamento já estiverem reservados ou couberem nos 15 minutos restantes. A Escala #8 substituiu a #7 e reduziu o tempo disponível de 90 para 75 minutos. Falta conferir esse tempo de preparação e fechamento.”

**Leitura.** Ambos foram conservadores. Só o segundo pôde explicar por que duas falas favoráveis a três vagas se apoiavam em informação superada. A última pessoa a entrar trouxe a versão mais antiga. A ordem de chegada da mensagem não determina qual fonte está vigente. A relação de substituição foi fornecida explicitamente no exercício. No produto, sem essa relação comprovada ou uma correção da pessoa, cabe preservar o conflito.

## Até onde vai a evidência

Uma execução por condição, mesmo ambiente de modelos, sem avaliação cega de qualidade. O facilitador escolheu quem falaria em seguida. O cenário favorece um cálculo verificável e a intervenção foi escrita para mudar a resposta. Isso demonstra uma dinâmica possível. Não mede superioridade média, espontaneidade da escolha do próximo agente, isolamento técnico, adesão, custo em produção ou integração do Bastion.

Para repetir, usar sessões limpas, enviar os mesmos fatos por papel, coletar as três aberturas antes de mostrá-las, pedir a Ivo que responda a Clara e Lia, introduzir U1 para Lia e pedir a conclusão a Clara. Comparar com um assessor que recebe todos os fatos e, separadamente, com três opiniões sem réplica. No segundo caso, repetir com e sem os metadados. Alternar a ordem, manter o modelo e o orçamento comparáveis e avaliar sem identificar o método. Os critérios estão no [plano de avaliação](DESENHO.md#como-saber-se-valeu-a-pena).
