# Esperar várias rotinas

## Resultado

O workflow reúne as respostas de duas ou mais rotinas independentes e só chama a etapa quando
todas as respostas da mesma rodada chegaram. A pessoa vê o que falta e nunca recebe uma rodada
parcial como se fosse completa.

## Comportamentos incluídos

- A pessoa acrescenta mais de uma entrada **Usar resultado de rotina**. Nesta fase cada rotina
  observada tem um horário por dia. A lista mostra "esperar por todas" entre as entradas e a etapa.
- Uma rodada reúne as ocorrências previstas para o mesmo dia, num fuso de referência. Ela abre no
  primeiro horário previsto, mesmo que nenhuma rotina responda.
- A chegada da última resposta válida libera a etapa na hora, e a etapa recebe todas as respostas
  uma única vez, em qualquer ordem de chegada.
- A pessoa define um prazo. A tela calcula o próximo encontro e avisa quando um horário fica depois
  do prazo ou quando as rotinas não coincidem nos dias escolhidos.
- Enquanto falta uma fonte, a rodada mostra "1 de 2" e qual falta. Passado o prazo, ela continua
  identificada como incompleta, e a pessoa pode continuar esperando ou encerrar sem síntese.
- A resposta de ontem não preenche a rodada de hoje. Ausência de resposta nunca vira "nenhuma
  pendência".
- Uma resposta que chega atrasada a uma rodada que ainda espera segue uma vez. Numa rodada
  encerrada ou cancelada, o retorno tardio só fica registrado.
- `[ASSUMED]` A pessoa pode rodar de novo, pela rodada, uma rotina que falhou. Esse disparo conta
  para a rodada do dia. O workflow continua sem disparar rotinas por conta própria.
- `[ASSUMED]` Há uma rodada ativa por workflow. No corte seguinte, a rodada vencida é arquivada
  como incompleta e a lacuna fica visível.
- O último resultado completo continua acessível em Resultados quando existe uma rodada incompleta
  mais recente.
- Com o computador fechado, vale a política de disparos perdidos de cada rotina, e a rodada mostra
  a lacuna.

## Como o owner exercita

Monta um workflow com duas rotinas diárias de teste e uma etapa de síntese. Faz as rotinas
terminarem em ordem inversa e confere uma síntese, com duas referências e nenhum segundo disparo.
No dia seguinte deixa uma das rotinas parada: a rodada mostra "1 de 2", continua assim depois de
reiniciar o app e não usa a resposta da véspera. Roda de novo a fonte que faltava e confere que a
mesma rodada segue uma vez.

## Base acumulada

A fase 01: workflow com uma entrada e uma etapa, rodada, Resultados e envio por e-mail.

## Fora desta fase

- Rotinas com vários horários no dia ou em intervalos como fonte (fase 05).
- Prévia parcial gerada sem todas as fontes.
- Pular a síntese quando todas as fontes voltam vazias (fase 05, depende do formato).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), seções "Experiência que muda" e "Evidência e
alternativas" (Airflow) · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), seção "Rodada
durável" · [Estudo inicial](../studies/estudo-inicial.md), "E se a origem atrasar?" e "Duas formas
de começar uma rodada".
