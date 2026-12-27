---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-27T13:00:00Z"
---

# Product Progression — Chat em grupo de agentes

> **Próximo alvo:** [Trazer subthreads e novidades](progression/subthreads-e-novidades.md)
>
> O owner aprovou a definição e liberou o desenvolvimento da fase 01 em 19/12/2026. A fase 01 foi
> entregue na PR 77 (testes, validação independente e roteiro com Codex e Claude reais no Mac,
> 26/12/2026). Em 27/12/2026 o owner pediu a fase 02, com a promoção de qualquer chat a grupo e um
> lugar para acessar os vários chats; ela foi entregue no mesmo dia, com testes, validação
> independente e o roteiro no app com provedores simulados (ainda sem contas reais). As fases 03 e 04
> seguem `planned`; nenhuma começa sem o owner pedir. As outras evoluções têm lifecycle e
> alvo próprios; Threads soltas só entra pela dependência declarada na fase 02.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e a `main` de 19/12/2026. A direção técnica local
está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md) e é só recomendação. O estudo de origem
está em [studies/](studies/ESTUDO.md).

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Conversar em grupo com agentes e conversas](progression/grupo-com-agentes.md) | A pessoa cria um grupo na lista de Threads ou a partir de um agente ou conversa, convida agentes e conversas de agentes com prévia do que cada um traz e vê, toca em Iniciar e acompanha uma rodada curta com réplicas citadas. As vozes podem pesquisar e ler conexões; ações pedem confirmação. Intervém, menciona, pausa e retoma. O grupo sobrevive ao reinício e nenhuma origem muda. | delivered |
| 02 | [Trazer subthreads e novidades](progression/subthreads-e-novidades.md) | Pesquisas, tentativas de etapa e threads soltas entram no grupo como vozes próprias, inclusive duas do mesmo agente. Uma origem que conclui algo novo mostra "Há um resultado novo · Revisar", e a pessoa traz a nova versão sem duplicar. Qualquer chat pode ser promovido a grupo a qualquer momento, e a lista de Threads filtra threads e grupos. | delivered |
| 03 | [Concluir com fonte e decidir](progression/concluir-com-fonte.md) | Resumir mostra proposta, objeções, fonte vigente de cada ponto, fontes superadas e quem não respondeu. A pessoa registra a decisão; se uma premissa mudar, a decisão pede revisão. Remover voz e retirar fonte funcionam. | planned |
| 04 | [Ouvir todos primeiro](progression/ouvir-todos-primeiro.md) | Numa pergunta, cada participante prepara a resposta sem ver as outras; o grupo revela todas juntas e abre réplicas só sobre as diferenças. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Grupo como lugar próprio, na lista de Threads | ASSUMED | [01](progression/grupo-com-agentes.md) |
| Adicionar ao grupo a partir de agente e conversa | DECIDED | [01](progression/grupo-com-agentes.md) |
| Adicionar ao grupo a partir de subthread | DECIDED | [02](progression/subthreads-e-novidades.md) |
| Promover qualquer chat a grupo, a qualquer momento | DECIDED | [02](progression/subthreads-e-novidades.md) |
| Um lugar com threads e grupos, com filtro | DECIDED (o lugar), ASSUMED (o filtro) | [02](progression/subthreads-e-novidades.md) |
| Participante agente (identidade e papel) | DECIDED | [01](progression/grupo-com-agentes.md) |
| Participante conversa de agente, como continuação com trecho | DECIDED | [01](progression/grupo-com-agentes.md) |
| Participantes pesquisa e tentativa de etapa, separados mesmo do mesmo agente | DECIDED | [02](progression/subthreads-e-novidades.md) |
| Participante thread solta (com ou sem agente) | DECIDED | [02](progression/subthreads-e-novidades.md), depende de Threads soltas 01 |
| Prévia do que cada um traz e vê, sem chamar modelo | INFERRED | [01](progression/grupo-com-agentes.md), ampliada na [02](progression/subthreads-e-novidades.md) |
| Iniciar, rodada com limite, réplica citada, passar a vez | DECIDED | [01](progression/grupo-com-agentes.md) |
| Intervir, @menção, pausar e retomar | DECIDED | [01](progression/grupo-com-agentes.md) |
| Vozes com ferramentas da origem; ação com efeito pede confirmação | DECIDED | [01](progression/grupo-com-agentes.md) |
| Ordem própria do grupo e recuperação após reinício | INFERRED | [01](progression/grupo-com-agentes.md) |
| Novidade da origem com revisão e versão do trecho | DECIDED | [02](progression/subthreads-e-novidades.md) |
| Resumo com fonte, divergência e quem não respondeu | DECIDED | [03](progression/concluir-com-fonte.md) |
| Decisão registrada só pela pessoa | DECIDED | [03](progression/concluir-com-fonte.md) |
| Remover voz e retirar fonte | INFERRED | [03](progression/concluir-com-fonte.md) |
| Consumo por rodada visível | INFERRED | [01](progression/grupo-com-agentes.md) |
| Opiniões independentes antes da discussão | INFERRED | [04](progression/ouvir-todos-primeiro.md) |
| Perguntar à sessão original viva | EXCLUDED | fora — evolução separada, se os trechos não bastarem |
| Grupo escrever na origem, ser membro da equipe ou ser disparado por rotina | EXCLUDED | fora — o grupo é um lugar da pessoa |
| Coordenador por modelo | EXCLUDED | fora — regra local primeiro |

## Ordem e interações

- A fase 01 já é um grupo útil: a pessoa junta o trabalho de agentes que está em conversas e vê
  uma objeção ser respondida, sem copiar e colar. É a maior, porque cria o grupo, a fala com
  ferramentas e confirmação de ações, e o controle de rodadas.
- A fase 02 vem em seguida porque subthreads são o diferencial do pedido e dependem do grupo e do
  convite da 01. A thread solta entra aqui porque depende de Threads soltas 01, em desenvolvimento.
- A fase 03 usa as versões de trecho da 02 para dizer qual fonte vale.
- A fase 04 é a mais revisável: só vale se o uso mostrar o grupo seguindo a primeira fala.
- Cada fase é uma PR própria contra a `main`. O teste de cada fase deve rodar com provedores
  simulados, para o Codex conseguir repetir.
