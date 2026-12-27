---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "contexto-do-agente"
updated_at: "2026-12-14T09:25:00Z"
---

# Product Change — Criação guiada e contexto do agente

> **Leitura atual:** Ao criar um agente, a pessoa diz o nome e para que ele serve. O agente faz até
> três perguntas e propõe o prompt inicial, que ela revisa antes de salvar. Esse prompt fica numa
> aba **Context** na barra lateral direita, ao lado de **Subagents**. Ali a pessoa vê e edita o
> prompt a qualquer momento e acrescenta informações e arquivos que o agente consulta quando
> precisa. O contexto é escrito pela pessoa, fica visível e vale até ela mudar. Não é a memória
> própria do Bastion ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)): o Bastion
> não extrai nada da conversa e o agente não grava nada sozinho.
> Recomendação: começar pela fase 01, que já entrega a criação guiada e a aba com o prompt.

Pedido do owner em 14/12/2026, numa thread do projeto Bastion.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, sobre o OpenBot v0.1.11, com
  o que já está na `main` em 14/12/2026.
- `[EVIDENCED]` Hoje o **+** abre o seletor de agentes e **Create new agent** cria na hora um agente
  chamado "New agent", sem formulário. A conversa mostra um roteiro: escolher o modelo e depois
  "What do you want me helping with most?", com três focos prontos ou "Something else". A escolha
  vira o título e a descrição do agente e é enviada como primeira mensagem da conversa. O nome
  continua "New agent" até a pessoa mudar. (`createAgent` e `completeOnboarding` em
  `src/renderer/src/App.tsx`.)
- `[EVIDENCED]` Não existe campo de prompt. O mais próximo é a **Description** (até 2.000
  caracteres) no painel **Settings** do agente, ao lado de Name, Title, avatar, modelo e
  notificações. Nome, título e descrição entram nas instruções fixas que o agente recebe em cada
  turno, como "standing remit". Mudar qualquer um vale a partir da próxima mensagem
  (`developerInstructions` em `src/backend/agent-service.ts`).
- `[EVIDENCED]` Cada agente já tem um workspace próprio no computador, e as mensagens já aceitam
  anexos (imagem, PDF, texto). Um anexo vale para aquela mensagem, não para o agente.
- Agentes, conversas, provedores, filas, conexões MCP e rotinas continuam como estão. A memória da
  conversa continua sendo a do provedor.

**Dependência declarada:** a fase 03 da evolução `operador-individual` (pesquisa delegada, PR #35),
que cria a barra lateral direita com a lista **Subagents**. A aba **Context** nasce ao lado dela. Se
essa barra ainda não estiver na `main` quando a fase 01 começar, a aba abre sozinha no mesmo painel
direito e ganha a vizinha depois. Isso não bloqueia esta evolução.

## Mandato da mudança

- `[DECIDED]` A criação de um agente guia a pessoa: nome, para que ele serve e um prompt inicial,
  com o agente podendo fazer perguntas.
- `[DECIDED]` Existe uma aba de contexto na barra lateral direita, ao lado da lista de subagentes,
  onde fica o prompt inicial e onde a pessoa o edita.
- `[DECIDED]` Na mesma aba a pessoa acrescenta informações e arquivos que ficam disponíveis como
  contexto do agente.
- `[DECIDED]` A memória própria do Bastion continua fora (issue #27). Ver
  [Contexto não é memória](#contexto-não-é-memória).

## Tese e resultado pretendido

`[INFERRED]` Um agente só é útil se sabe o que precisa fazer. Hoje a pessoa escolhe um foco entre
três e o agente recebe uma frase genérica ("Primary focus: ..."). O que ele precisa saber de
verdade (o público, o tom, as regras, os documentos de referência) fica espalhado nas primeiras
mensagens e se perde quando a conversa é compactada. Dar à pessoa um lugar visível para escrever e
ajustar isso torna o agente previsível e fácil de corrigir.

**Primeiro marco.** A pessoa cria um agente de revisão de contratos respondendo a três perguntas,
lê o prompt que ele propôs, troca uma frase e salva. Uma semana depois abre a aba Context, muda uma
regra, e a próxima resposta já segue a regra nova.

## Experiência que muda

1. **Criar.** A pessoa clica em **+** e em **Create new agent**. Tudo o que segue acontece na
   conversa principal do agente novo, como o roteiro de hoje, sem abrir a aba Context. Ela escolhe
   o modelo, informa o nome e, numa linha, para que ele serve. Os três focos prontos de hoje
   continuam como atalhos para essa linha.
2. **Ser perguntada.** O agente lê a linha e faz até três perguntas no cartão de perguntas que o
   app já tem (com opções e resposta livre). Ela pode responder ou pular.
3. **Revisar o prompt.** O agente propõe o prompt inicial num cartão na própria conversa. A pessoa
   lê, edita e salva ali mesmo. Nada é salvo sem esse clique. Ela também pode escrever o prompt do
   zero. A aba Context é o lugar de ver e ajustar depois, e de acrescentar notas e arquivos.
4. **Ver e editar depois.** No cabeçalho da conversa, o mesmo botão que abre **Subagents** dá
   acesso à aba **Context**. Ali está o prompt inicial. A pessoa edita e salva; a conversa mostra
   uma linha discreta "Instructions updated", e a mudança vale a partir da próxima mensagem.
5. **Acrescentar contexto.** Na mesma aba ela adiciona uma nota de texto ("O cliente principal é a
   Acme; nunca cite preços") ou um arquivo (um PDF de política, uma planilha de referência). Cada
   item mostra quando entrou e pode ser editado ou removido. O agente sabe que os itens existem e
   lê um arquivo quando a tarefa pede. Quando usa um item, diz qual.
6. **Ajustar conversando.** Na aba, **Refine with the agent** reabre as perguntas. O agente propõe
   uma versão nova do prompt mostrando o que muda, e a pessoa aceita, edita ou descarta.

## Contexto não é memória

A [issue #27](https://github.com/luizbmendonca/openbot/issues/27) trata da memória própria do
Bastion: um caderno que o agente escreve por ferramenta, com uma nota por decisão e a mensagem de
origem, e um pacote de passagem entre provedores. O contexto desta evolução é outra coisa:

| | Contexto (esta evolução) | Memória própria (issue #27) |
| --- | --- | --- |
| Quem escreve | Só a pessoa. O agente pode sugerir uma nota ou um prompt, mas só a pessoa salva. | O agente, por ferramenta, durante o trabalho. |
| De onde vem | Do que a pessoa digita ou anexa na aba. | Do que acontece na conversa. |
| Vigência | Vale até a pessoa editar ou remover. Sem prazo. | Cada nota tem fonte, retirada e prazo. |
| Quando o modelo recebe | O prompt e as notas, em todo turno. Os arquivos, quando o agente decide ler. | Sob demanda, ou na troca de provedor. |
| Visível | Sempre, na aba Context. | A definir na issue #27. |

- `[DECIDED]` O Bastion não extrai, resume nem grava nada da conversa no contexto.
- `[DECIDED]` O contexto não traz decisões da conversa de volta depois de uma compactação ou de uma
  troca de provedor. Ele sobrevive a essas coisas só porque a pessoa o escreveu fora da conversa.
  A regra da evolução `modelos-locais` continua: se uma decisão da conversa não chegou ao novo
  modelo, o agente diz que falta a fonte.
- `[INFERRED]` Quando a issue #27 virar evolução, o caderno do agente pode aparecer como outra seção
  da mesma aba, separado do que a pessoa escreveu. Isso fica registrado como interação possível,
  não como dependência.

## Escopo e limites

Dentro: criação guiada com perguntas e proposta de prompt, aba Context com prompt inicial editável,
notas e arquivos de contexto por agente, e ajuste do prompt conversando com o agente.

- `[EXCLUDED]` Memória própria, caderno do agente, extração de decisões e passagem entre
  provedores. [Issue #27](https://github.com/luizbmendonca/openbot/issues/27).
- `[EXCLUDED]` O agente gravar no contexto sem a pessoa confirmar.
- `[EXCLUDED]` Contexto compartilhado entre vários agentes. A pasta compartilhada que todos os
  agentes já veem continua sendo o caminho para isso.
- `[EXCLUDED]` Modelos de agente prontos para baixar ou compartilhar (marketplace de agentes).
- `[EXCLUDED]` Sincronizar um arquivo de contexto com o original. O arquivo entra como cópia; para
  atualizar, a pessoa troca a cópia.
- `[EXCLUDED]` Busca semântica ou índice sobre os arquivos. O agente lê o arquivo que precisa.

## Evidência e alternativas

- `[EVIDENCED]` O roteiro de hoje só preenche título e descrição a partir de um de três focos e
  deixa o nome "New agent" (ver captura `pesquisa-delegada/08-barra-lateral-subagentes.png`, em que
  o agente de teste continua "New agent").
- `[INFERRED]` Produtos de agentes conhecidos seguem o mesmo desenho: instruções do agente separadas
  da conversa, arquivos de conhecimento anexados ao agente, e um assistente que entrevista a pessoa
  para escrever as instruções. Não há evidência de uso do Bastion além do owner.
- Alternativa descartada: só aumentar o campo Description do Settings. Resolve a edição, mas não
  guia a criação nem dá lugar a arquivos.
- Alternativa descartada: colocar arquivos como anexos fixos de cada mensagem. Encheria cada turno
  e repetiria o conteúdo inteiro a cada pedido.

## Capacidades e interações

- Guardar, por agente, o prompt inicial, as notas e as cópias dos arquivos no computador da pessoa,
  junto com o agente. Excluir o agente exclui o contexto dele.
- Entregar o prompt e as notas nas instruções fixas de cada turno, e a lista de arquivos (nome e
  uma linha de descrição) para o agente ler sob demanda. Mudanças valem a partir da próxima
  mensagem, como já acontece com a descrição.
- Mostrar perguntas e uma proposta de prompt que só é salva com a confirmação da pessoa.
- Funcionar igual com todos os provedores da evolução `operador-individual`.
- `[ASSUMED]` O auxiliar temporário e a sessão filha da pesquisa delegada não recebem o contexto
  automaticamente. O agente passa o que for preciso na tarefa, como hoje. Isso mantém a sessão
  filha isolada.
- `[ASSUMED]` Um agente que recebe mensagem de outro não vê o contexto do remetente.
- Dados locais: o contexto fica no computador. O conteúdo vai ao provedor do modelo quando entra
  num turno, como qualquer mensagem.

## Decisões, suposições e pontos abertos

- `[ASSUMED]` A **Description** de hoje vira o prompt inicial na aba Context, sem perda. O Settings
  fica com nome, título, avatar, modelo, notificações e o que a pesquisa delegada acrescentou.
- `[ASSUMED]` Agentes que já existem não passam pela criação guiada. Abrem a aba com a descrição
  atual como prompt e podem usar **Refine with the agent**.
- `[ASSUMED]` O prompt inicial cabe em cerca de 8.000 caracteres (hoje a descrição tem 2.000). Notas
  e arquivos têm limite de tamanho e quantidade por agente, definido no desenvolvimento e mostrado
  na aba.
- `[DECIDED]` Na criação, o agente pergunta e propõe o prompt: a pessoa dá nome e propósito, o
  agente faz até três perguntas e propõe o texto, e ela edita e salva. Dá para pular e escrever
  sozinha. Escolhido pelo owner em 14/12/2026, contra um formulário simples e uma entrevista do zero.
- `[DECIDED]` Durante o trabalho, o agente pode sugerir uma nota nova ("quer que eu guarde isto no
  contexto?"). A sugestão aparece como cartão com o texto proposto, e só entra no contexto quando a
  pessoa aprova, podendo editar antes. Recusar não grava nada. Decidido pelo owner em 14/12/2026.
  Isso não é memória própria: o agente não grava sozinho e a nota não guarda fonte, retirada nem
  prazo, que continuam na issue #27.
- `[DECIDED]` Threads soltas não levam notas nem arquivos, só agentes: uma thread sem agente tem
  apenas o próprio prompt. Decidido pelo owner em 27/12/2026.
- `[ASSUMED]` Uma thread que segue um agente usa as notas e os arquivos dele, porque é o agente que
  responde. O que se muda ali vale para o agente em todo lugar, com o aviso que a aba já mostra, e a
  nota sugerida ali vai para o agente. Quando a thread deixa de seguir o agente, tudo isso para de
  valer a partir da próxima mensagem.

## Decisão do owner

Em 14/12/2026 o owner pediu o shaping desta evolução para construir depois: criação de agente
guiada e uma aba de contexto ao lado da lista de subagentes, com o prompt inicial editável e
espaço para informações e arquivos. No mesmo dia decidiu que, na criação, o agente pergunta e
propõe o prompt, e a pessoa revisa antes de salvar; que o agente pode sugerir notas de contexto
para a pessoa aprovar; e escolheu a fase 01 como alvo.
