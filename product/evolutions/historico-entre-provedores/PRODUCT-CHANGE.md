---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "historico-entre-provedores"
updated_at: "2026-12-14T15:40:00Z"
---

# Product Change — Histórico entre provedores

> **Leitura atual:** A pessoa troca o modelo de um agente para outro provedor, como de Codex para
> Claude, e a conversa continua. Ela segue visível na tela, o novo modelo recebe a transcrição
> literal do que foi dito, e voltar ao provedor anterior retoma a sessão nativa que ele já tinha. O
> Bastion não resume nem extrai nada: manda o texto como foi escrito, até um teto.
> Recomendação: uma única fase, que entrega a troca nos dois sentidos.

Pergunta e decisão do owner em 14/12/2026, numa thread do projeto Bastion: "pq quando eu troco de
llm eu perco histórico? Ele não pode mandar o histórico?"

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, com o que já está na `main`
  em 14/12/2026 (Codex, Claude e Copilot no contrato comum de provedores).
- `[EVIDENCED]` A memória da conversa é a sessão nativa do provedor. O agente guarda um único id de
  sessão (`threadId`). Trocar para um modelo de outro provedor zera esse id e o registro de
  "Instructions updated" (`updateBot` em `src/backend/bot-store.ts`).
- `[EVIDENCED]` Na troca, a conversa some da tela e aparece a nota "Switched to <modelo>. New
  conversation; earlier history stays with <provedor>." As entregas ainda pendentes passam para a
  conversa nova (`conversationBreak` e `#resetConversation` em `src/backend/agent-service.ts`).
- `[EVIDENCED]` Voltar ao provedor anterior também começa do zero, porque o id antigo foi perdido.
- `[EVIDENCED]` Trocar de modelo dentro do mesmo provedor mantém a sessão e o histórico.
- Agentes, workspace, prompt e contexto do agente, filas, fallback, conexões MCP e rotinas
  continuam como estão. Trocar de modelo dentro do mesmo provedor continua igual.

## Mandato da mudança

- `[DECIDED]` Trocar de provedor mantém a conversa visível.
- `[DECIDED]` Na troca, o novo provedor recebe a transcrição literal da conversa que ainda não viu,
  até um teto, com aviso quando o começo for cortado.
- `[DECIDED]` Cada provedor guarda a própria sessão nativa, e o agente a retoma quando volta a ele.
- `[DECIDED]` O agente nunca inventa uma decisão que não recebeu: se ela ficou antes do corte, ele
  diz que falta a fonte, e a pessoa aponta a mensagem com **Responder**.
- `[DECIDED]` Nada de resumo, extração ou caderno de memória. Isso continua na
  [issue #27](https://github.com/luizbmendonca/openbot/issues/27).

## Tese e resultado pretendido

`[INFERRED]` A pessoa troca de provedor por motivos práticos: cota esgotada, um modelo melhor para a
tarefa, uma falha. Perder a conversa nessa hora pune a troca e faz a pessoa repetir tudo. A
transcrição literal é a forma mais segura de passar o histórico: o novo modelo lê o que foi dito,
sem um resumo no meio que possa errar.

`[EVIDENCED]` No piloto da PR 5 ([relatório G04](https://github.com/luizbmendonca/openbot/blob/73bc2ab344c65a122cb817b56f87f5d5faad17b2/docs/evolucoes/operador-individual/G04-ESTRATEGIAS.md)),
a memória nativa perdeu a fonte na troca Ollama ↔ LM Studio, e o extrator por regras caiu para 25%
num roteiro novo. A transcrição não depende de regras nem de idioma.

**Primeiro marco.** A pessoa diz ao Codex o teto de R$ 35 mil, troca para o Claude por falta de
cota, e o Claude responde o teto sem ela repetir.

## Experiência que muda

1. **Trocar.** A pessoa escolhe um modelo de outro provedor no seletor do agente. A conversa
   continua na tela, com uma nota onde a troca aconteceu.
2. **Continuar.** Na próxima mensagem, o novo modelo recebe, antes dela, a transcrição do que ainda
   não viu: quem disse o quê e quando, com o nome dos anexos. Ele responde já sabendo do contexto.
3. **Conversa longa.** Se a conversa passa do teto, vai o trecho mais recente. A nota da troca diz
   quantas mensagens ficaram de fora, e o modelo sabe que o começo foi cortado.
4. **Voltar.** Ao voltar ao provedor anterior, o agente retoma a sessão dele, e a transcrição leva
   só o que foi dito enquanto estava no outro provedor.

## Escopo e limites

Dentro: conversa visível na troca, transcrição na primeira mensagem depois da troca, teto com aviso
de corte, uma sessão por provedor, e tudo isso depois de um reinício.

- `[EXCLUDED]` Resumo, extração ou caderno de memória (issue #27).
- `[EXCLUDED]` Resultados de ferramenta e conteúdo de anexos na transcrição. Vai só o nome do anexo.
- `[EXCLUDED]` Modelos locais. Isso é da evolução [`modelos-locais`](../modelos-locais/PRODUCT-CHANGE.md).
- `[EXCLUDED]` Medir a janela de cada modelo. O teto é fixo e conservador.
- `[EXCLUDED]` Levar subagentes de pesquisa e outros chats filhos para o novo provedor.

## Capacidades e interações

- A evolução `modelos-locais` pode reaproveitar a transcrição e a sessão por provedor nas trocas com
  Ollama e LM Studio. Isso fica como interação possível, não como dependência declarada aqui.
- O fallback de provedor (trocar quando o provedor falha) passa a levar o histórico também, porque
  usa a mesma troca de modelo.
- O prompt e o contexto do agente (evolução `contexto-do-agente`) já vão a todo provedor. A
  transcrição não os repete.

## Decisões, suposições e pontos abertos

- `[ASSUMED]` Teto inicial da transcrição em torno de 60 mil caracteres, o suficiente para dezenas
  de mensagens e seguro para as janelas de Codex, Claude e Copilot. A Development pode ajustar.
- `[ASSUMED]` A transcrição vai como contexto da primeira mensagem depois da troca, e não como
  mensagem visível na conversa.
- `[INFERRED]` Mensagens trocadas com outros agentes aparecem na transcrição como aparecem na tela,
  com o nome de quem mandou.

## Decisão do owner

Em 14/12/2026 o owner escolheu, num cartão, a transcrição na troca mais uma sessão por provedor, e
pediu que isso fosse um Product Change próprio, com o desenvolvimento numa thread separada.
