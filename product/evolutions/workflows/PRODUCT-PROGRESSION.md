---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-27T14:15:00Z"
---

# Product Progression — Workflows

> **Próximo alvo:** [Pesquisa delegada dentro do fluxo](progression/pesquisa-delegada-no-fluxo.md)
>
> As fases 01 e 02 foram entregues em 15/12/2026 e 24/12/2026 e estão na `main`. O owner pediu a
> fase 03 em 27/12/2026, mantendo o plano como está. Ela está `delivered`: implementada, testada e
> validada de forma independente no mesmo dia, com os cenários principais passando no Mac com Codex
> e Claude reais. O mapa está `ready_for_deploy`. As outras fases seguem `planned`; nenhuma começa
> sem o owner pedir. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e a `main` de 14/12/2026 (versão 0.3.0). A direção
técnica local está em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md) e é só recomendação. O mapa
não remapeia o produto que não muda.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Depois de uma rotina, um agente continua](progression/depois-de-uma-rotina.md) | Na página Workflows, a pessoa cria um workflow a partir de uma rotina e acrescenta uma etapa com um agente e um pedido. Ela vê a prévia e ativa a versão. Quando a rotina responde, a etapa roda em sessão própria com a resposta como dado. A rodada mostra cada parte, o resultado fica em Resultados e pode ir para o próprio Gmail com recibo. | delivered |
| 02 | [Esperar várias rotinas](progression/esperar-varias-rotinas.md) | O workflow observa duas ou mais rotinas diárias e espera todas as respostas da mesma rodada, com prazo. A tela mostra "1 de 2" e qual falta, e a pessoa pode rodar de novo a fonte que falhou. | delivered |
| 03 | [Pesquisa delegada dentro do fluxo](progression/pesquisa-delegada-no-fluxo.md) | Quando o agente de uma rotina ou de uma etapa delega uma pesquisa, o workflow espera o resultado da pesquisa, e não o aviso de que ela começou. | delivered |
| 04 | [Várias etapas e disparo próprio](progression/varias-etapas-e-disparo-proprio.md) | A pessoa encadeia etapas e põe etapas em paralelo, com cada resultado chegando à seguinte por um nome legível. O workflow dispara sozinho, à mão ou pela agenda. Ela refaz a partir da etapa que falhou, cancela uma rodada e vê as chamadas de modelo. | planned |
| 05 | [Formato, prévia e teste](progression/formato-previa-e-teste.md) | Uma etapa devolve a saída num formato que o app valida. A pessoa vê o que cada agente recebe, testa com amostra, declara as conexões de cada etapa e usa rotinas com vários horários no dia como fonte. | planned |
| 06 | [Condição e casos](progression/condicao-e-casos.md) | Uma etapa roda só se uma condição simples valer. O workflow dispara por evento assinado, com uma rodada por caso. | planned |
| 07 | [Escrita externa pelo app](progression/escrita-externa-pelo-app.md) | Um workflow termina numa escrita em sistema externo. A etapa propõe, a pessoa revê e o app executa e guarda o recibo, sem repetir um envio incerto. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Workflow como objeto próprio, com etapas, versão ativada e rodadas | DECIDED | [01](progression/depois-de-uma-rotina.md) |
| Página Workflows e lista vertical de blocos | ASSUMED | [01](progression/depois-de-uma-rotina.md), [04](progression/varias-etapas-e-disparo-proprio.md) |
| Entrada que observa uma rotina sem dispará-la | DECIDED | [01](progression/depois-de-uma-rotina.md), [02](progression/esperar-varias-rotinas.md) |
| Etapa de workflow em sessão própria, distinta da rotina | DECIDED | [01](progression/depois-de-uma-rotina.md) |
| Prévia do plano, ativação, rascunho e pausa | ASSUMED | [01](progression/depois-de-uma-rotina.md) |
| Tela da rodada, com motivo de bloqueio e origem aberta | ASSUMED | [01](progression/depois-de-uma-rotina.md), [02](progression/esperar-varias-rotinas.md), [04](progression/varias-etapas-e-disparo-proprio.md) |
| Página Resultados fora dos chats | DECIDED | [01](progression/depois-de-uma-rotina.md), [02](progression/esperar-varias-rotinas.md) |
| Resultado no próprio Gmail, aprovado pela ativação da versão | ASSUMED | [01](progression/depois-de-uma-rotina.md) |
| Uma entrega por rodada, também depois de reiniciar | DECIDED | todas |
| Esperar várias fontes da mesma rodada, com prazo e resposta tardia | ASSUMED | [02](progression/esperar-varias-rotinas.md) |
| Rodar de novo a fonte que falhou, contando para a rodada | ASSUMED | [02](progression/esperar-varias-rotinas.md) |
| Esperar o resultado da pesquisa delegada | INFERRED | [03](progression/pesquisa-delegada-no-fluxo.md) |
| Etapas em sequência e em paralelo, com saídas nomeadas | ASSUMED | [04](progression/varias-etapas-e-disparo-proprio.md) |
| Disparo próprio à mão e por agenda | DECIDED | [04](progression/varias-etapas-e-disparo-proprio.md) |
| Refazer a partir da etapa que falhou e cancelar uma rodada | ASSUMED | [04](progression/varias-etapas-e-disparo-proprio.md) |
| Saída em formato validado e prévia dos campos | ASSUMED | [05](progression/formato-previa-e-teste.md) |
| Testar com amostra, sem serviços nem modelos | ASSUMED | [05](progression/formato-previa-e-teste.md) |
| Conexões MCP declaradas por etapa e conferidas antes de chamar o agente | ASSUMED | [05](progression/formato-previa-e-teste.md) |
| Fontes com vários horários no dia e cobertura declarada pelo agente | ASSUMED | [05](progression/formato-previa-e-teste.md) |
| Etapa que só sintetiza sem ferramentas de escrita | OPEN | [05](progression/formato-previa-e-teste.md) |
| Condição simples | ASSUMED | [06](progression/condicao-e-casos.md) |
| Disparo por evento, com uma rodada por caso | DECIDED | [06](progression/condicao-e-casos.md) |
| Escrita em sistema externo pelo app, com aprovação, recibo e sem duplicar | DECIDED | [01](progression/depois-de-uma-rotina.md) (próprio Gmail), [07](progression/escrita-externa-pelo-app.md) (terceiros e conexões MCP) |
| Primeiro destino externo de terceiros | OPEN | [07](progression/escrita-externa-pelo-app.md) |
| Página Atenção, tarefas e lembretes | EXCLUDED | fora — evolução `atencao`, a definir |
| Tela de nós com ligações livres | EXCLUDED | fora — a lista cobre os casos conhecidos |
| Pausa no meio da rodada para decisão humana | EXCLUDED | fora — a rodada termina num resultado |
| Rodar com o computador fechado | EXCLUDED | fora — o Product Prototype exclui hospedagem |
| Controle por agente das ferramentas MCP nas conversas comuns | EXCLUDED | fora — [issue #23](https://github.com/luizbmendonca/openbot/issues/23) |
| Prova, pelo app, de leitura completa de uma fonte | EXCLUDED | fora — quem lê é o agente, pela conexão |

## Ordem e interações

- A fase 01 cria o workflow, a página, a rodada e a sessão da etapa com o menor caso possível: uma
  entrada e uma etapa. Com uma entrada só, não existe o problema de decidir quais respostas
  pertencem à mesma rodada. Ela é a maior fase do mapa, porque as outras usam o que ela cria.
- O envio por e-mail fica na fase 01 porque fecha o exemplo da issue #37 (um agente levanta, outro
  resume, o resultado sai por e-mail) e reutiliza o envio que já existe.
- A fase 02 completa a primeira experiência descrita no estudo. O piloto de cinco manhãs sugerido
  ali cabe depois dela e não é pré-requisito de nada.
- A fase 03 vem antes de ampliar o editor porque corrige um resultado errado. Até ela, uma rodada
  cuja origem delegou pesquisa para em "a revisar".
- A fase 04 usa a agenda das rotinas (horários, intervalos e dias) para o disparo próprio.
- A fase 05 é o ponto de encontro com a evolução `atencao`: o formato de saída validado é o que
  permite a Atenção ser um destino.
- As fases 06 e 07 são as mais revisáveis. A ordem entre elas depende de qual caso real aparecer
  primeiro.
- Uso diário com fontes externas, sem ninguém olhando, fica mais confiável com a fase 03 da
  evolução `conexoes-mcp`, que mostra quando uma origem precisa de novo login. Isso não bloqueia
  nenhuma fase daqui.
- Cada fase é uma PR própria contra a `main`.
