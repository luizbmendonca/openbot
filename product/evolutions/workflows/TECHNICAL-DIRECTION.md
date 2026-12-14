---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-14T23:00:00Z"
---

# Technical Direction — Workflows

> **Direção em resumo:** o workflow é um registro durável no backend local, e o app é quem avança a
> rodada. Ele reutiliza o que já existe: a fila de cada agente, o aviso de fim de turno, a sessão
> filha da pesquisa delegada, o envio por e-mail e o relógio do agendador. Cada avanço é gravado
> antes de acontecer e tem uma chave estável, de modo que reiniciar o app ou receber um aviso
> repetido nunca roda uma etapa duas vezes. As escolhas concretas ficam com o Development.

## Leitura e autoridade

Leia o [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) e o [Product Prototype](../../PRODUCT-PROTOTYPE.md).
O Prototype define a base, o Product Change define a mudança, e este documento é só uma
recomendação. Nenhuma recomendação, estudo ou incerteza aqui bloqueia o desenvolvimento. Os
arquivos citados são pontos de partida na `main` de 14/12/2026, e não um desenho obrigatório.

## Direções por capacidade

### Saber quando uma resposta está pronta

- **Necessidade:** o workflow precisa saber que a resposta de uma rotina ou de uma etapa chegou,
  qual é ela e como o turno terminou.
- **Invariante:** uma entrega por rodada. A resposta nunca é inferida pela última mensagem do
  agente.
- **Direção recomendada:** distribuir o aviso de fim de turno a mais de um consumidor. Hoje
  `setTurnResultListener` (`src/backend/agent-service.ts`) guarda um ouvinte só, usado pela ponte
  de e-mail (`src/backend/routine-email.ts`). Trocar esse ouvinte quebraria o e-mail. Cada
  consumidor deve receber o aviso de forma independente e reconhecer o que é dele pela chave de
  idempotência da entrega.
- **Por quê:** a ponte de e-mail já resolve o mesmo problema para uma rotina: liga a resposta à
  ocorrência, cobre o caso em que o turno termina antes do registro da entrega e recupera pela
  fila o que perdeu com o app fechado. O workflow precisa do mesmo padrão.
- **Pesquisa delegada:** o turno que pede a pesquisa termina com um aviso, e o resultado chega
  como outra entrega, com outra chave (`src/backend/research-service.ts`). Registrar o vínculo
  entre a entrega de origem, a pesquisa e a entrega do resultado ao abrir a pesquisa. Na fase 01
  basta saber que o turno abriu uma pesquisa, para parar a rodada em "a revisar".
- **Fica com o Development:** a forma da distribuição, e se a ponte de e-mail e o workflow
  compartilham o código de recuperação.
- **Falha:** um aviso perdido é recuperado pela fila ao reabrir o app. Um aviso repetido ou fora
  de ordem não avança a rodada duas vezes.

### Rodada durável

- **Necessidade:** a rodada sobrevive ao reinício, fixa a versão do workflow e avança cada etapa
  uma vez.
- **Invariante:** "Uma ação, uma entrega" do Product Prototype.
- **Direção recomendada:** gravar a intenção de chamar uma etapa antes de enfileirar, com uma chave
  estável por rodada, etapa e tentativa, como as ocorrências de rotina fazem
  (`src/backend/routine-service.ts`). Fazer a passagem de "aguardando" para "pronta" numa única
  atualização gravada, e não depender da ordem dos eventos da tela. A identidade da rodada vem da
  ocorrência observada (fase 01), do período previsto (fase 02), do pedido manual ou do evento.
  Uma tentativa nova exige falha confirmada e invalida a anterior.
- **Por quê:** é o padrão que já dá uma entrega por disparo no agendador e no e-mail.
- **Fica com o Development:** onde os registros ficam, o formato e a migração de versões.
- **Falha:** um despacho interrompido pelo reinício aparece como incerto e é reconciliado pela
  fila antes de qualquer repetição.

### Etapa em sessão própria

- **Necessidade:** a etapa roda com as instruções e as conexões do agente, fora da conversa
  pessoal, e a pessoa vê a sessão junto do agente.
- **Invariante:** decisão do owner de 14/12/2026: rotina e etapa de workflow são fluxos distintos.
- **Direção recomendada:** reutilizar o mecanismo da sessão filha da pesquisa delegada
  (`startChild` em `src/backend/research-bridge.ts`): uma thread efêmera do mesmo provedor, com as
  ferramentas do agente, sem o espaço de nomes que abre outras sessões, e com política de sandbox
  própria. A barra lateral de sessões filhas já mostra essas sessões.
- **Por quê:** evita um segundo tipo de sessão e aproveita a tela que a pessoa já conhece.
- **Fica com o Development:** o que da pesquisa é compartilhado, como a sessão recebe o contexto
  do agente (prompt e notas da aba Context) e quando a sessão é descartada.
- **Falha:** uma sessão interrompida conta como etapa falha, e a pessoa tenta de novo.

### Passagem de contexto

- **Necessidade:** cada etapa recebe só os resultados escolhidos, e o conteúdo de fontes externas
  não vira instrução.
- **Direção recomendada:** entregar os resultados delimitados e identificados como dado, com a
  referência de origem, e manter os detalhes extensos na origem. A partir da fase 05, validar no
  app o formato da saída e conferir que as referências pertencem às entradas da rodada.
- **Por quê:** a sessão da etapa roda com acesso amplo, e o conteúdo vem de e-mail, mensagens e
  páginas. A marcação reduz o risco e não o elimina. Restringir as ferramentas de uma etapa de
  síntese depende do que cada provedor aceita, e é um ponto aberto do Product Change.
- **Fica com o Development:** o texto das instruções, os limites de tamanho e o esquema do
  formato.

### Entrega do resultado

- **Necessidade:** o resultado da rodada chega ao próprio Gmail, uma vez, com recibo.
- **Direção recomendada:** estender o serviço de publicação (`src/backend/publication-service.ts`)
  com um envio de resultado de workflow, ao lado dos envios de rotina e de conversa, com chave
  estável por rodada. Os estados, o recibo e a conferência no Gmail continuam os mesmos.
- **Fica com o Development:** o assunto e a identificação do e-mail, e a forma do registro.

### Agenda própria

- **Necessidade:** a partir da fase 04, o workflow dispara pelo horário dele.
- **Direção recomendada:** reutilizar o cálculo de horários e a política de disparos perdidos do
  agendador (`src/backend/routine-schedule.ts`), em vez de um segundo relógio. A regra de rodada
  da fase 02 também usa os horários previstos das rotinas observadas, e não a hora de chegada.
- **Fica com o Development:** como workflow e rotinas compartilham o relógio.

### Escrita externa

- **Necessidade:** na fase 07, o app executa uma ferramenta de escrita de uma conexão MCP, com
  aprovação e recibo.
- **Invariante:** issue #37. A etapa não chama a ferramenta de escrita.
- **Direção recomendada:** a etapa devolve uma proposta estruturada. O app chama a ferramenta pela
  camada de conexões (`src/backend/connections/`), que já faz o teste de leitura, e guarda o
  recibo com a identificação devolvida pelo destino. A reconciliação de um envio incerto depende
  de a conexão ter uma ferramenta de consulta. Sem ela, o envio fica "a conferir".
- **Por quê:** uma etapa refeita depois de uma falha chamaria a ferramenta duas vezes. Só o app
  consegue garantir uma ação lógica por rodada.
- **Fica com o Development:** como a pessoa indica qual ferramenta escreve e qual consulta, e se
  esse executor serve depois à issue #23.

## Interação com a base

- O workflow observa rotinas e não muda o comportamento delas. Uma rotina observada mantém a
  conversa, a aprovação, a agenda e o e-mail.
- O envio por e-mail de uma rotina e o envio do resultado de um workflow são independentes. Uma
  rotina observada que já envia o próprio e-mail continua enviando.
- A fila de cada agente é serial. Dois pedidos ao mesmo agente aguardam a vez, e a rodada mostra a
  fila.
- As conexões MCP continuam disponíveis a todos os agentes, como decidido na evolução
  `conexoes-mcp`. A fase 05 só confere o estado delas antes de chamar o agente.

## Implicações para a progressão

- A fase 01 cria o que todas as outras usam: o registro durável, a distribuição do aviso de fim de
  turno, a etapa em sessão própria e o envio do resultado. Por isso é a maior.
- A distribuição do aviso de fim de turno mexe no caminho do e-mail da rotina. Os testes da ponte
  de e-mail são a rede de segurança dessa mudança.
- Nenhuma fase depende de uma prova técnica anterior. O que for incerto é resolvido dentro da fase
  que entrega o comportamento.

## Estudos opcionais

- [Estudo inicial de workflows](studies/estudo-inicial.md). **Leia quando:** for desenhar o
  contrato de execução de uma fase (rodada, entrada, resultado, efeito) ou escolher cenários de
  aceitação. Ele traz os objetos mínimos, os casos de atraso e sete cenários. Onde ele difere do
  Product Change, vale o Product Change.
