# Escolher um agente na thread

## Resultado

A pessoa usa o jeito de um agente num assunto separado: escolhe o agente na thread e ele responde
com o prompt, o contexto e as conexões dele, sem misturar nada na conversa principal do agente.

## Comportamentos incluídos

- Um seletor no topo da thread lista os agentes. A pessoa escolhe ao criar a thread ou depois.
  O **+** da lista de threads também permite já começar com um agente.
- Com agente escolhido, a partir da próxima mensagem a thread segue o prompt, o contexto e as
  conexões dele. Uma nota marca a troca no histórico. O avatar do agente aparece na thread e na
  lista.
- O histórico é da thread. A conversa principal do agente não recebe mensagens e não muda.
- A pessoa troca de agente ou tira o agente, com nota a cada mudança. Sem agente, a thread volta a
  seguir o próprio Context.
- A aba Context mostra o contexto do agente e avisa que editar ali muda o agente.
- Apagar o agente deixa a thread solta, com nota, e não apaga a thread.
- A escolha sobrevive ao reinício.

## Como o owner exercita

Cria uma thread com a Lia, faz uma pergunta e confere que a resposta segue o prompt dela e que a
conversa da Lia não ganhou nada. Troca para outro agente no meio, vê a nota e a mudança de estilo.
Tira o agente e vê a thread voltar ao comportamento solto. Apaga um agente de teste escolhido numa
thread e confere que a thread continua.

## Base acumulada

A fase 01: thread solta com conversa completa, Subagents e Context.

## Fora desta fase

- Vários agentes respondendo juntos na conversa principal ou chamar um agente com `@` (fora da
  evolução). Subagentes com agentes específicos já funcionam desde a fase 01.
- Rotinas e "Transformar em agente" (fase 03).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" item 5 e "Decisões, suposições
e pontos abertos" · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Instruções de uma
thread".
