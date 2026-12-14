# Autorizações, prazos e recibos

## Resultado

A pessoa autoriza uma ação com prazo ou uso único e define até quando uma informação pode ser
guardada. O app mostra o recibo e confere a autorização na hora da ação, em qualquer provedor.

## Comportamentos incluídos

- Um pedido como "guarde este código até 9 de março" gera um recibo com a fonte e o instante do
  vencimento, seja qual for a ordem das palavras. Uma data ambígua gera uma pergunta.
- Depois do vencimento, a informação não é enviada ao modelo nem publicada. Se a sessão do
  provedor ainda a carrega, o app abre uma sessão nova.
- Uma autorização vencida, revogada ou já usada não produz efeito. A pessoa vê o motivo.
- A pessoa abre a mensagem de origem de qualquer recibo.

## Como o owner exercita

Informa um marcador com prazo de guarda e um teto sem prazo na mesma mensagem. Avança a data e
pede os dois. Confere que só o teto aparece. Dá uma autorização de uso único, usa uma vez e tenta
de novo.

## Base acumulada

As fases 01 a 04. Passa a valer também para rotinas e publicações já entregues.

## Fora desta fase

- Lembrar decisões entre sessões além do que o provedor lembra ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Invariantes "A pessoa decide" e "Decisões com fonte e
vigência" do Prototype. Referência no branch do Codex: `source-retention.ts`,
`purchase-authority.ts` e o roteiro Arco de Mel. Os padrões de frase do piloto são referência de
casos, não o mecanismo a copiar.
