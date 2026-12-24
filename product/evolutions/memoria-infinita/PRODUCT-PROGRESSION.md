---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-24T03:00:00Z"
---

# Product Progression — Memória infinita

> **Próximo alvo:** [Nada se perde e o agente procura](progression/nada-se-perde-e-o-agente-procura.md)
> — `delivered` em 24/12/2026.
>
> Em 19/12/2026 o owner aprovou o plano e mandou construir as fases 01, 02 e 03 em sequência, no
> mesmo ramo, com um teste curto ao fechar cada uma. A fase 01 foi entregue em 24/12/2026 no ramo
> `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `16294ef4c`), e a linha está
> `ready_for_deploy`: o merge não foi autorizado. As fases 02 e 03 já têm o sinal do owner para
> virar alvo quando a anterior fechar, sem novo pedido; a 02 vira o alvo quando o trabalho
> continuar. As fases 04 a 06 seguem `planned`, e nenhuma começa sem o owner pedir. As outras
> evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e a `main` de 19/12/2026 (versão 0.4.0). A direção
técnica local está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md) e é só recomendação. O plano
aprovado pelo owner chamou estas fases de "passos 1 a 6".

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Nada se perde e o agente procura](progression/nada-se-perde-e-o-agente-procura.md) | A pessoa pergunta por qualquer coisa antiga da conversa, inclusive o que uma ferramenta devolveu, e o agente encontra e responde literal, com a data e a origem, mesmo depois de a compactação ter apagado aquilo. O agente sabe que dia é hoje. | delivered |
| 02 | [O agente retoma sozinho](progression/o-agente-retoma-sozinho.md) | Depois de compactação, reinício, perda de sessão ou troca de provedor, o agente segue o trabalho sem a pessoa reexplicar e sem repetir o que já fez. "Lembre disso" fica lembrado, com vigência, e um valor corrigido não volta como atual. | planned |
| 03 | [O agente lembra como fez](progression/o-agente-lembra-como-fez.md) | A pessoa pede de novo um trabalho já feito, e o agente segue o que funcionou, com as correções que ela fez, e não aplica a lembrança às cegas quando o caso é uma exceção. | planned |
| 04 | [A pessoa vê, corrige e apaga](progression/a-pessoa-ve-corrige-e-apaga.md) | Na aba Context a pessoa vê o caderno e as lembranças com a fonte, corrige, retira e apaga. Apagar remove tudo o que deriva, e nada apagado reaparece. | planned |
| 05 | [Um ano ao custo de uma semana](progression/um-ano-ao-custo-de-uma-semana.md) | Um agente com um ano de histórico responde no mesmo tempo e com o mesmo custo por turno. A pessoa pergunta "o que fizemos em março?" e recebe a resposta. | planned |
| 06 | [O que vale para todos os meus agentes](progression/o-que-vale-para-todos-os-agentes.md) | A pessoa diz uma preferência uma vez, promove a nota a pessoal e todos os agentes dela passam a seguir. Ela controla o que é pessoal. | planned |

## Resultado da fase 01 (entregue em 24/12/2026)

- Entregue no ramo `claude/project-thread-e2rf5s` (PR #75 em rascunho, commit `16294ef4c`): um
  registro local e sem teto por agente, com as mensagens, as chamadas e os resultados de
  ferramenta; a conversa que já existia levada para ele; busca, abertura de trecho e linha do tempo
  pelo agente nos quatro provedores, com a marca "Consulted memory" na conversa; data e hora locais
  em cada turno; backup, restauração e exclusão levando o registro; a porta de teste
  (`bun run memory:port`) e o roteiro do owner no app compilado (`bun run test:memory-e2e`).
- Como foi conferido: 2.562 testes automáticos, o roteiro do owner no app compilado (42
  conferências), validação independente de cada parte e duas rodadas no Mac do owner com a conta
  real do Codex. Na segunda, com a versão final, um agente cuja sessão começou sem a memória buscou
  sozinho e respondeu certo, antes e depois de uma compactação.
- O que a fase ensinou e pesa nas próximas: o Codex fixa as ferramentas no início da sessão e só
  entrega instruções permanentes alteradas depois da próxima compactação
  ([TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md), "O que o Bastion controla"). A fase 02 precisa
  levar o caderno e o aviso de retomada às sessões que já existem sem depender só das instruções
  permanentes.
- Fica com o owner: recuperar ou não os resultados de ferramenta anteriores à atualização
  ([PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), pontos abertos). Os limites conhecidos estão em
  "Capacidades e consequências" do mesmo documento.

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Registro local sem teto, com chamadas e resultados de ferramenta, levando o histórico atual | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Busca pelo agente: buscar, abrir um trecho e ver a linha do tempo, nos quatro provedores | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Relógio: data e hora locais em cada turno | DECIDED | [01](progression/nada-se-perde-e-o-agente-procura.md) |
| Compromissos com data: o agente fica sabendo do que vence | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Aviso de retomada com o estado do trabalho e as ações executadas | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Perceber a compactação em Claude e Copilot | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Inferir a compactação nos agentes ACP pela queda de tokens | ASSUMED | [02](progression/o-agente-retoma-sozinho.md) |
| Caderno sempre presente, com fonte literal e vigência | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Valor substituído, retirado ou vencido filtrado antes de chegar ao modelo | DECIDED | [02](progression/o-agente-retoma-sozinho.md), [04](progression/a-pessoa-ve-corrige-e-apaga.md) |
| Só a fala da pessoa cria decisão | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Consolidador fora do turno, com orçamento diário e custo à vista | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Troca de provedor levando caderno, aviso de retomada e busca | DECIDED | [02](progression/o-agente-retoma-sozinho.md) |
| Lembranças de processos montadas por programa, com rótulo pelo consolidador | DECIDED | [03](progression/o-agente-lembra-como-fez.md) |
| Índice de processos no caderno | DECIDED | [03](progression/o-agente-lembra-como-fez.md) |
| Tamanhos: caderno e lembrança perto de 1,5 mil tokens, até três lembranças por família | ASSUMED | [02](progression/o-agente-retoma-sozinho.md), [03](progression/o-agente-lembra-como-fez.md) |
| Ganho das lembranças em trabalho de escritório em português | OPEN | [03](progression/o-agente-lembra-como-fez.md); medido na campanha 1 |
| Seção de memória na aba Context: ver, corrigir, retirar e apagar | DECIDED | [04](progression/a-pessoa-ve-corrige-e-apaga.md) |
| Apagar em cascata, sem reexposição | DECIDED | [04](progression/a-pessoa-ve-corrige-e-apaga.md) |
| Custo por turno e tempo de resposta estáveis com histórico longo | DECIDED | [05](progression/um-ano-ao-custo-de-uma-semana.md) |
| Episódios e perguntas sobre períodos | DECIDED | [05](progression/um-ano-ao-custo-de-uma-semana.md) |
| Investigador auxiliar para perguntas históricas difíceis | OPEN | [05](progression/um-ano-ao-custo-de-uma-semana.md); só se o teste pedir |
| Escopo pessoal com promoção explícita | DECIDED | [06](progression/o-que-vale-para-todos-os-agentes.md) |
| Porta de teste e braços de comparação por configuração | DECIDED | acompanha a [01](progression/nada-se-perde-e-o-agente-procura.md) como trabalho de desenvolvimento; não é recurso do produto |
| Autorização com prazo e uso único | EXCLUDED | fora — é controle de ação, não memória |
| Skill destilada, aprovada e versionada | EXCLUDED | fora — evolução `aprendizado-de-skills` |
| Embeddings e modelo local embutido | EXCLUDED | fora — só voltam se a busca de texto falhar em paráfrase |
| Siesta, Hindsight, Mem0 e Zep embarcados, e o código de regras do piloto | EXCLUDED | fora — decisão da issue #27, confirmada |
| Seletor de estratégia de memória visível para a pessoa | EXCLUDED | fora — as PRs #5 e #8 do piloto ficam como arquivo |
| Memória de projeto compartilhada num chat em grupo | EXCLUDED | fora — evolução de chat em grupo |

## Ordem e interações

- A fase 01 vem primeiro porque tudo o mais é derivado do registro, e porque ela sozinha já acaba
  com o corte do histórico e deixa o agente recuperar o que a compactação apagou.
- A fase 02 depende do registro para montar o aviso de retomada e conferir a fonte de cada nota.
- A fase 03 depende das chamadas de ferramenta guardadas na 01 e do consolidador da 02 para o
  rótulo.
- As fases 01 a 03 formam a primeira entrega. O owner decidiu construí-las em sequência num ramo
  só, com uma PR em rascunho, em vez de uma PR por fase.
- A avaliação é do Codex e não é fase nem portão deste mapa. A campanha 1 roda com as fases 01 a 03
  implementadas e a campanha 2 com as fases 04 e 05. O owner decide com os relatórios o que fica, o
  que encolhe e o que sai. O desenho está em
  [studies/plano-de-teste.md](studies/plano-de-teste.md).
- A fase 04 vem antes da 05 porque a pessoa precisa poder corrigir e apagar antes de o histórico
  crescer por meses.
- A fase 06 é a mais revisável. Ela só faz sentido depois que a memória de um agente provar valor.
