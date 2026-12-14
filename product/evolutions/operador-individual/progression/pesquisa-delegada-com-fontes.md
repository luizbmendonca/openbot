# Pesquisa delegada com fontes

## Resultado

É o mesmo padrão de um coordenador que abre uma frente de trabalho separada e recebe só o resultado.
A pessoa pede uma pesquisa na conversa de um agente e o agente a executa numa sessão filha. A
conversa principal recebe os achados, a fonte de cada um, as contradições e o que ficou sem
resposta. O trabalho intermediário (páginas lidas, rascunhos, capturas) fica na sessão filha e não
enche a conversa principal.

## O que uma pesquisa é

- `[DECIDED]` A pessoa pede a pesquisa em linguagem natural, na conversa do agente. A sessão filha
  pode ler qualquer página, inclusive as que ela mesma encontrar, sem pedir aprovação página por
  página. O owner decidiu assim em 14/12/2026, depois de ver a primeira versão, que só lia páginas
  liberadas uma a uma.
- `[DECIDED]` A sessão filha é uma conversa própria do mesmo provedor do agente, separada da
  conversa principal, com as mesmas ferramentas que o agente executor tem. Ela não é trancada num
  conjunto mínimo de ferramentas. A única restrição é de profundidade: uma sessão filha não abre
  outra sessão filha nem delega para outro agente. Decisão do owner em 14/12/2026.
- O resultado volta para a conversa principal como uma única mensagem de resultado, com seções de
  achados com fonte, contradições e pendências.

## Comportamentos incluídos

- O agente escolhe a rota e diz qual escolheu e por quê: responde direto (pergunta curta sobre o
  que já está na conversa), cria um auxiliar efêmero (comparar páginas longas) ou chama um agente
  existente da pessoa que aceita pesquisas.
- A sessão filha navega em janela própria do navegador do app. Páginas e capturas ficam com ela, e
  a pessoa pode abri-las a partir do resultado.
- `[DECIDED]` Na tela do agente, uma barra lateral lista as sessões filhas que ele abriu, com o
  estado de cada uma, no mesmo estilo de uma lista de frentes de trabalho de um coordenador. Clicar
  numa sessão abre, na lateral, o chat dela com os mesmos detalhes do chat principal (mensagens,
  ferramentas usadas, páginas). Decisão do owner em 14/12/2026.
- Cada achado mostra a página de onde veio e o trecho que o sustenta. Uma comparação só aparece como
  completa quando cada conclusão tem fonte. Sem fonte, ela aparece como parcial e o que falta vai
  para as pendências.
- Quando duas páginas se contradizem, o resultado mostra a contradição com as duas fontes, em vez de
  escolher uma em silêncio.
- A pessoa vê as pesquisas do agente e o estado de cada uma: em andamento, concluída, parcial,
  cancelada ou interrompida.
- A pessoa pode revogar uma página. A pesquisa para de usar essa página, e um achado que dependia
  dela deixa de aparecer como sustentado.
- Cancelar, reiniciar o app no meio ou um retorno tardio da sessão filha resultam numa única entrega
  válida. Uma pesquisa cancelada não entrega nada depois. Uma pesquisa interrompida pelo reinício
  aparece como interrompida e a pessoa pede de novo, sem entrega duplicada.
- Reabrir o app conserva as pesquisas, as fontes, os trechos e as páginas autorizadas ou revogadas.

## Como o owner exercita

Pede a um agente de teste a comparação de três páginas de fornecedores fictícios. Confere a rota
que o agente disse ter escolhido, vê a sessão filha na barra lateral do agente com o estado, abre o
chat dela na lateral e confere a fonte de cada conclusão no
resultado. Revoga uma página e pede de novo: o achado daquela página some ou vira pendência.
Cancela uma pesquisa no meio e confere que nada chega depois. Reinicia o app e confere que as
pesquisas e as fontes continuam lá.

## Base acumulada

A `main` atual, com o agendador da fase 02. A pesquisa usa o provedor que o agente já tiver, então
não depende da fase 01. As fases 01 e 03 correm em paralelo por decisão do owner em 14/12/2026; quem
chegar depois na `main` faz o rebase dos arquivos compartilhados. Não depende de recibos (fase 05)
nem de modelos locais (fase 06).

## Fora desta fase

- Mais de um nível de delegação: uma sessão filha não abre outra.
- Pesquisa disparada por uma rotina. Pode vir depois, já que a rotina entrega um pedido na conversa
  do agente.
- Enviar o resultado por e-mail ou outro conector (fase 04).
- Limite de custo por pesquisa ou por equipe, e delegação entre pessoas (Parte 3).
- Memória própria do Bastion. No piloto, a pesquisa consultava `task-memory.ts`; aqui a sessão filha
  recebe só o pedido e as páginas, e a conversa principal usa a memória do provedor.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Capacidade "isolar uma sessão filha e devolver só
achados e fontes" · Cenários G01 e G05 a G07 do piloto. Referência no branch do Codex:
`research-service.ts`, `research-passages.ts`, `research-browser.ts`, `shared/research.ts` e
`ResearchPanel.tsx`. O roteamento do piloto dependia de `task-memory.ts`, que não entra na `main`.
