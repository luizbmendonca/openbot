# Retomar com a versão correta

## Resultado

Depois de compactar e reiniciar no meio de uma revisão de compra, o agente retoma com a mesma versão da skill, a decisão corrigida e um único recibo.

## Comportamentos incluídos

- Ao compactar, a tarefa registra skill, versão, passo concluído e referência ao resultado.
- Ao retomar, confere a disponibilidade da versão e as permissões atuais.
- Se a versão foi retirada, o procedimento para e a pessoa escolhe como seguir.
- Uma ação com recibo não é repetida. Revogar ou reverter uma versão não restaura acesso.

## Como o owner exercita

Com a versão 1, registra a cotação e emite um recibo sintético. Corrige o teto de R$ 50 mil para R$ 35 mil, publica a versão 2, compacta, fecha e reabre a tarefa. Repete com a versão 1 retirada.

## Base acumulada

As fases 01 e 02 e o ciclo de instalar, atualizar e reverter do pacote (fase 05 do `operador-individual`).

## Fora desta fase

- Outro provedor e ativação (fase 04).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Direção técnica](../TECHNICAL-DIRECTION.md#retomada-com-a-versão-correta) · Cenários SK05 e SK06 em [cenários de teste](../studies/cenarios-de-teste.md).
