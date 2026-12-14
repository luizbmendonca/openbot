# Criação guiada e prompt na aba Context

## Resultado

A pessoa cria um agente dizendo o nome e para que ele serve. O agente faz até três perguntas e
propõe o prompt inicial. Ela revisa, edita e salva. Depois, na aba **Context** da barra lateral
direita, ao lado de **Subagents**, ela vê e edita esse prompt, e a próxima resposta já segue a
versão nova.

## Comportamentos incluídos

- A criação guiada acontece inteira na conversa principal do agente novo, no lugar do roteiro de
  hoje. A pessoa não precisa abrir a aba Context para ser guiada.
- Depois do modelo, a conversa pede o nome e, numa linha, para que o agente serve. Os três
  focos de hoje (Work & projects, Research & writing, Sales & outreach) viram atalhos que preenchem
  essa linha. A escolha de modelo continua como hoje.
- Depois disso o agente faz até três perguntas pelo cartão de perguntas que o app já tem. A pessoa
  responde ou pula cada uma.
- O agente propõe o prompt inicial num cartão na conversa. A pessoa vê o texto inteiro, edita e
  salva ali mesmo. Nada é salvo sem a
  confirmação. Ela também pode escolher escrever o prompt ela mesma e pular as perguntas.
- O título do agente vem da linha de propósito, e a pessoa pode mudar no Settings.
- O botão do cabeçalho que abre **Subagents** passa a abrir o painel com duas abas: **Subagents** e
  **Context**. A aba Context mostra o prompt inicial, quando foi alterado pela última vez, e
  **Edit**.
- Salvar uma edição põe uma linha discreta "Instructions updated" na conversa. A mudança vale a
  partir da próxima mensagem, sem perder a conversa.
- A **Description** de hoje passa a ser o prompt inicial. Agentes existentes abrem a aba com a
  descrição atual como prompt. O campo sai do Settings.
- Fechar o app no meio da criação não deixa um agente pela metade com nome "New agent": ou a pessoa
  retoma de onde parou, ou o agente aparece com o que já foi salvo.

## Como o owner exercita

Clica em **+**, **Create new agent**, digita "Revisor de contratos" e "Revisa contratos de
fornecedor antes da assinatura". Responde a duas perguntas e pula a terceira. Lê o prompt
proposto, troca uma frase e salva. Manda um contrato e confere que a revisão segue o prompt. Abre
**Context**, acrescenta "sempre aponte a cláusula de multa" ao prompt, salva, manda outro contrato
e confere que a resposta aponta a multa. Abre um agente antigo e vê a descrição dele como prompt.

## Base acumulada

O produto na `main`. A barra lateral **Subagents** da fase 03 da evolução `operador-individual`,
se já estiver na `main`; se não, a aba Context abre sozinha no painel direito.

## Fora desta fase

- Notas e arquivos de contexto (fase 02).
- Refinar o prompt conversando depois de criado (fase 03).
- Memória própria do Bastion ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), em especial [Contexto não é
memória](../PRODUCT-CHANGE.md#contexto-não-é-memória). O owner decidiu em 14/12/2026 que o agente
pergunta e propõe o prompt. Referência no código atual: `createAgent` e `completeOnboarding` em
`src/renderer/src/App.tsx`, o roteiro em `Conversation.tsx` e `developerInstructions` em
`src/backend/agent-service.ts`.
