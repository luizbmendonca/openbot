# Depois de uma rotina, um agente continua

## Resultado

A pessoa cria o primeiro workflow: quando uma rotina que já existe responde, outro agente continua
o trabalho com essa resposta, e o resultado aparece numa página própria e, se ela quiser, no Gmail
dela. É o exemplo da issue #37 de ponta a ponta: um agente levanta, outro resume, o resultado sai
por e-mail.

## Comportamentos incluídos

**Montar e ativar**

- A barra lateral ganha a página **Workflows**, com a lista dos workflows, o estado de cada um e a
  última rodada.
- A pessoa cria um workflow pela página ou pelo atalho **Usar em workflow** de uma rotina. O
  workflow desta fase tem uma entrada, **Usar resultado de rotina**, e uma etapa, **Pedir ao
  agente**, com um agente e um pedido próprios.
- A entrada vale para qualquer gatilho da rotina: à mão, agenda ou evento. O workflow observa a
  rotina e nunca a dispara. A rotina continua com a conversa, a agenda e o e-mail dela.
- Antes de ativar, a pessoa vê uma prévia do plano em linguagem comum: qual rotina é observada,
  qual agente recebe o quê, onde o resultado aparece e se vai por e-mail.
- Ativar congela uma versão. Editar cria um rascunho, e uma rodada em curso termina na versão em
  que começou. Pausar impede novas rodadas sem apagar a atual.

**Rodar**

- Cada ocorrência da rotina abre uma rodada do workflow. Reiniciar o app ou repetir o mesmo evento
  não cria outra rodada nem roda a etapa duas vezes.
- `[DECIDED]` A etapa roda numa sessão própria do agente, com as instruções e as conexões dele e
  sem a conversa pessoal. A sessão aparece junto do agente e pode ser aberta ao vivo. A conversa
  principal do agente não recebe nada.
- A resposta da rotina chega à etapa marcada como dado. Um pedido escrito dentro dela não muda o
  plano nem concede permissão.
- A rodada mostra uma linha para a entrada e uma para a etapa: horário, fila, início, fim e
  estado. De cada linha a pessoa abre a resposta de origem ou a sessão da etapa.

**Quando algo falha**

- Se a rotina falha, é interrompida, é cancelada ou termina sem resposta, a etapa não roda, e a
  rodada mostra o motivo e quem precisa agir.
- Se o agente da rotina delegou uma pesquisa naquele turno, a rodada para em "a revisar" com esse
  motivo. A etapa não recebe o aviso de que a pesquisa começou.
- Se a etapa falha, a pessoa pode tentar a etapa de novo. A rotina não roda outra vez.
- Se o agente ou a rotina que o workflow usa é excluído, o workflow para e pede revisão.

**Receber**

- A página **Resultados** guarda o resultado de cada rodada, com link para a resposta de origem e
  para a sessão da etapa, e o histórico por workflow.
- A pessoa pode marcar **enviar o resultado por e-mail**. O app envia o resultado ao próprio Gmail
  dela, uma vez, com recibo. `[ASSUMED]` Ativar a versão aprova esse envio, e mudar essa opção pede
  ativar de novo.
- O envio segue as regras do e-mail que já existe: estados visíveis, e um envio incerto é conferido
  no Gmail antes de qualquer nova tentativa.
- A tela avisa que o workflow só roda com o app aberto.

## Como o owner exercita

Cria uma rotina diária que pede um levantamento a um agente de teste. Em Workflows, cria um
workflow a partir dela, acrescenta uma etapa pedindo o resumo a outro agente, marca o envio por
e-mail, lê a prévia e ativa. Dispara a rotina à mão. Confere a rodada, abre a sessão da etapa junto
do agente, lê o resultado em Resultados e encontra um único e-mail no Gmail, com recibo no app.
Dispara de novo e reinicia o app enquanto a etapa trabalha: uma etapa, um resultado, um e-mail.
Interrompe o turno da rotina num terceiro disparo: a etapa não roda e a rodada diz por quê. Edita o
pedido da etapa durante uma rodada e confere que ela termina com o pedido antigo.

## Base acumulada

A `main` de 14/12/2026 (versão 0.3.0), com rotinas, sessões filhas e envio por e-mail já entregues
pela evolução `operador-individual`.

## Fora desta fase

- Mais de uma entrada e a espera entre elas (fase 02).
- Continuar a rodada depois que a pesquisa delegada entrega (fase 03).
- Mais de uma etapa, etapas em paralelo, disparo próprio do workflow, cancelar uma rodada e
  contagem de chamadas (fase 04).
- Formato de saída validado e teste com amostra (fase 05).
- Qualquer destino além de Resultados e do próprio Gmail (fase 07).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), seções "Mandato da mudança", "Experiência que muda" e
"Rotina e workflow" · Invariante "Uma ação, uma entrega" do
[Product Prototype](../../../PRODUCT-PROTOTYPE.md) ·
[TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), seções "Saber quando uma resposta está
pronta", "Rodada durável", "Etapa em sessão própria" e "Entrega do resultado".

- `[DECIDED]` Rotina e etapa de workflow são dois fluxos distintos (owner, 14/12/2026).
- `[DECIDED]` O workflow é um objeto próprio, com versão e rodadas (owner, 14/12/2026).
