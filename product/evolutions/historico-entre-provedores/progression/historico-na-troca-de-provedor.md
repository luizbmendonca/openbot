# Histórico na troca de provedor

## Resultado

A pessoa troca o modelo de um agente para outro provedor, como de Codex para Claude, e a conversa
continua: ela segue visível na tela, o novo modelo recebe o que foi dito, e voltar ao provedor
anterior retoma a sessão que ele já tinha.

## Comportamentos incluídos

- Trocar para um modelo de outro provedor não limpa a conversa. As mensagens anteriores continuam
  na tela, e uma nota marca onde a troca aconteceu e para qual modelo.
- **Transcrição na troca.** Na primeira mensagem depois da troca, o Bastion manda ao novo provedor
  o texto da conversa que ele ainda não viu, palavra por palavra: o que a pessoa escreveu e o que o
  agente respondeu, com quem disse e quando. Não vão resultados de ferramenta nem o conteúdo de
  anexos, só o nome do anexo. O Bastion não resume, não extrai e não reescreve nada.
- A transcrição tem um teto de tamanho. Quando a conversa passa dele, vão as mensagens mais
  recentes, e o começo fica de fora. O modelo recebe o aviso de que o começo foi cortado, e a nota
  da troca na tela diz quantas mensagens ficaram de fora.
- **Uma sessão por provedor.** O agente guarda a sessão nativa de cada provedor que já usou. Voltar
  a um provedor retoma a sessão dele, com ferramentas e tudo, e a transcrição leva só o que foi dito
  enquanto o agente estava em outro provedor.
- Depois de uma troca, se uma decisão não chegou ao novo modelo, porque ficou antes do corte, o
  agente diz que falta a fonte e não inventa. A pessoa aponta a mensagem com **Responder**.
- O fallback de provedor, quando a pessoa confirma a troca, leva o histórico do mesmo jeito.
- Trocar de modelo dentro do mesmo provedor continua como hoje: a mesma sessão, sem transcrição.
- Tudo isso sobrevive a um reinício do Bastion: a conversa visível, as sessões por provedor e uma
  transcrição que ainda não foi mandada.

## Como o owner exercita

No agente com Codex, diz "o teto da compra é R$ 35 mil" e conversa mais um pouco. Troca o modelo
para Claude e confere que a conversa continua na tela, com a nota da troca. Pergunta "qual é o
teto?" e confere que o Claude responde R$ 35 mil. Diz ao Claude "o fornecedor escolhido é a Acme".
Volta ao Codex e pergunta o teto e o fornecedor: os dois vêm certos, o primeiro pela sessão do
próprio Codex e o segundo pela transcrição. Fecha e abre o Bastion e confere que nada sumiu.

## Base acumulada

O que está na `main` em 14/12/2026: Codex, Claude e Copilot no contrato comum de provedores, a nota
de troca de provedor e o fallback confirmado pela pessoa.

## Fora desta fase

- Resumo, caderno ou memória extraída da conversa
  ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).
- Resultados de ferramenta ou conteúdo de anexos na transcrição.
- Medir a janela exata de cada modelo. O teto é fixo e conservador.
- Modelos locais (evolução `modelos-locais`).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md). Teto inicial em torno de 60 mil caracteres, ajustável
pela Development (`ASSUMED`).
