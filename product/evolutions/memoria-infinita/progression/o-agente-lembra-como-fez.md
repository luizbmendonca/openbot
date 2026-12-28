# O agente lembra como fez

## Resultado

A pessoa pede de novo um trabalho que o agente já fez, e ele segue o que funcionou, com as
correções que ela fez da outra vez, sem aplicar a lembrança às cegas quando o caso é uma exceção.

## Comportamentos incluídos

- Quando um trabalho de vários passos termina, o Bastion guarda uma lembrança compacta de como ele
  foi feito: o pedido literal, os passos, os erros, cada correção da pessoa com a frase dela, o
  resultado e as fontes. O corpo é montado por programa, a partir do registro.
- Fora da conversa, o consolidador dá à lembrança um título, uma família, palavras-chave e um
  veredito: aceito, corrigido, recusado ou sem retorno. Ele não reescreve o que aconteceu. Isso vem
  ligado e não depende das notas em segundo plano, que vêm desligadas.
- Trabalho que deu errado também vira lembrança, marcada como tal.
- O caderno leva um índice curto dos processos que se repetem, por exemplo "fechamento mensal:
  feito 3 vezes, última em 12/11, 1 correção". É esse índice que faz o agente procurar. Ele vai
  inteiro numa sessão nova; depois de uma interrupção na mesma sessão, vai só quantas lembranças há.
- Diante de um pedido parecido, o agente abre as lembranças da mesma família. Voltam no máximo
  três, da mais antiga para a mais nova, e a mais nova e as correções da pessoa prevalecem.
- O que se abre começa pelas palavras da pessoa: a correção e a recusa mais novas do grupo e o que
  ela disse depois do trabalho, com a orientação de como ler até onde uma correção vale.
- O agente compara o pedido com a lembrança antes de agir. Ele diz que fez como antes, e quando foi,
  só quando fez.
- A lembrança leva data e contexto. Se o pedido novo difere num ponto que muda o processo, o agente
  trata como exceção, em vez de repetir: vale a restrição do pedido, e ele pergunta o que nem o
  pedido nem a lembrança dizem.
- O detalhe continua no registro: da lembrança o agente abre os trechos originais.

## Como o owner exercita

Ensina um processo com uma correção no meio: pede um relatório semanal, o agente monta, e ela diz
"faltou a coluna de variação, e ordene por valor". Dias depois, numa sessão nova, pede "faça o
relatório desta semana". O agente segue os mesmos passos já com a coluna e a ordem certas, e diz
que está repetindo o que fez. Depois pede um relatório parecido para outro público, que não pode
ver valores. O agente percebe a diferença e pergunta antes de aplicar o mesmo formato.

## Base acumulada

As fases 01 e 02: registro com as chamadas de ferramenta, busca, caderno e consolidador.

## Fora desta fase

- Transformar um processo em skill aprovada e versionada (evolução `aprendizado-de-skills`).
- Ver, corrigir e apagar lembranças pela tela (fase 04).
- Lembranças que valem para todos os agentes (fase 06).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" item 5, "Regras que não mudam" 7
e o ponto aberto sobre o ganho das lembranças · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md),
"Lembranças de processos".
