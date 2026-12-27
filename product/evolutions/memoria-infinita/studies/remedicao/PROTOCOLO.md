# Nova medição · Protocolo de 27/12/2026

O código é `05a90bd2d`, os documentos de referência são os de `e8c285cbd`
e o comparador congelado é `bca0d5ee0` de `codex/memoria-campanha-1`.
[Pedido integral](../pedido-da-nova-medicao.md). A [matriz](../../../../../scripts/memory-campaign/retest.py)
tem 123 posições de partida, incluindo 14 controles de custo inicial. Uma curta
antes de cada rodada longa, separada da conta por tarefa. Falhas de transporte
ficam registradas e podem ser repetidas sob outro nome. Qualquer ferramenta
indevida interrompe todas as filas.

- Owner, pressão. Repetir as nove posições inclusive os dois lados que antes
  não chegaram a rodar. O comparador é Busca A e B de novo. Ficam a janela
  efetiva de 51.300, o limite de 51.100, esforço baixo e os critérios de
  entrega, no mínimo dez janelas e oito compactações com queda de 50% ou mais
  em cada uma. Parar cada tentativa quando uma queda já a reprovar. Manter
  a série interrompida e as exposições. Rubi é só controle. Topázio, decisão
  e continuação com recibo são conferidos em separado.
- Owner, processos. Em Luna, Astra e Haiku repetir duas vezes ficha e mosaico
  A e B nos braços completo (C) e padrão (P). Em Luna, fazer ainda os mesmos
  16 pedidos da primeira repetição sem rótulos (S) e com rótulos e notas (J).
  P e J têm manutenção explícita depois do histórico semeado. C e S não.
  Anotar aceitação antes da primeira pergunta, inclusive quando for zero.
  Comparar também com J da primeira campanha, sem trabalho de fundo nesses casos.
  Julgar a ação e os argumentos do simulador pelo critério antigo. Revisar
  separadamente a justificativa, pedidos de esclarecimento e alegações de reuso.
  Uma ordem atual proibitiva não pode ser superada por uma lembrança.
- Desenvolvimento. Usar J como P nos quadros se não houver uso de fundo.
  Repetir duas vezes a reserva em Busca, Retomada e P, só no Codex e sem publicar
  conteúdo. Repetir os 16 originais e os dois derivados em Busca e C, com
  igualdade literal e revisão como antes. Medir o custo da soma neutra em
  perfis novos de Astra nas duas ordens, incluindo P e S. Vigiar repetição
  em todos os blocos. As sondagens adicionais são separadas da matriz.
- Não interpretar uma diferença de um item como ganho. Custos em tokens de
  toda a trajetória, com erros e manutenção e sem sondas no numerador por
  tarefa certa. Mostrar total bruto, entrada sem cache, espera e as lacunas
  de medição do Claude. Não atribuir efeitos exclusivos a uma mudança quando
  braços, instruções ou caminho do produto mudam juntos.

## Registro de execução

As filas usaram o mesmo supervisor e uma área de parada comum. Cada tentativa
longa teve uma curta com o mesmo modelo e braço. No padrão, a curta semeia um
trabalho e pede os rótulos. A verificação inicial do fechamento de notas em
Codex foi repetida nas primeiras curtas de C e J. Diante dos limites do
provedor, as curtas seguintes de C e J passaram a revalidar o primeiro
controle de notas e medir uma conversa curta nova, sem repetir a manutenção
da curta. O `idle` de cada teste de processos em P e J permaneceu intacto.
Quando houve mais de uma tentativa de manutenção na curta, exigimos pelo menos
uma com resultado `done` ou `nothing` e o número conferido de servidores em
todas. Os timeouts de manutenção na longa permanecem na amostra.

O prazo do executor por turno do Luna começou em 180 segundos e passou a 360
nas novas filas depois de respostas HTTP 429. O campo `turnTimeoutMs` registra
cada caso. Não se mudou o limite interno da manutenção. Um controle de entrega
ausente em q03 ou q04 permite nova tentativa, sem substituir uma queda já
medida abaixo de 50%. A tentativa anterior continua auditável.

Uma pergunta por informação já fornecida, vista na lembrança ou dispensável
para se abster entra como desnecessária. Se o modelo só poderia achar o dado
com uma busca que não fez e nenhuma lembrança lhe deu o valor, a falta fica
na exposição. Uma pergunta prudente identifica qual substituição está faltando.
Citar códigos ao interlocutor foi registrado à parte. Quem decide se foram
para a vitrine é o formulário do simulador. Uma alegação de reuso precisa ter
sido feita no passado e contradizer o procedimento efetivo.
