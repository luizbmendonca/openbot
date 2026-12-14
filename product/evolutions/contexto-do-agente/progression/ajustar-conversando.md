# Ajustar o agente conversando

## Resultado

Na aba **Context**, **Refine with the agent** reabre as perguntas sobre um agente que já existe. O
agente propõe uma versão nova do prompt mostrando o que muda, e a pessoa aceita, edita ou descarta.

## Comportamentos incluídos

- A pessoa pode dizer numa linha o que quer mudar ("ele está formal demais") ou deixar o agente
  perguntar.
- O agente lê o prompt atual e as notas, faz até três perguntas e propõe o prompt novo.
- A prévia mostra o que entra e o que sai em relação ao prompt atual.
- **Accept** salva e põe "Instructions updated" na conversa. **Edit** abre o texto proposto para a
  pessoa ajustar antes de salvar. **Discard** mantém o prompt atual.
- O refino não acontece no meio da conversa principal: as perguntas e a proposta ficam na aba, e a
  conversa só recebe a linha de atualização.
- Funciona para agentes criados antes da fase 01.

## Como o owner exercita

No "Revisor de contratos", clica em **Refine with the agent** e escreve "quero resumos mais curtos,
em tópicos". Responde a uma pergunta, vê a prévia com a frase nova, aceita e confere que o próximo
resumo vem em tópicos. Repete com outra mudança e descarta; o prompt continua o anterior.

## Base acumulada

Fases 01 e 02: criação guiada, aba Context com prompt, notas e arquivos.

## Fora desta fase

- O agente sugerir mudanças no prompt por conta própria durante o trabalho (as notas sugeridas são
  da fase 02).
- Histórico de versões do prompt com volta a uma versão antiga.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md). Reaproveita as perguntas e a proposta da fase 01.
