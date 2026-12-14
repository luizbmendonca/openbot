# Várias etapas e disparo próprio

## Resultado

A pessoa monta um workflow com várias etapas, uma depois da outra ou em paralelo, e ele pode
começar sozinho: à mão ou pela agenda, sem depender de uma rotina. Quando uma etapa falha, ela
refaz só dali em diante.

## Comportamentos incluídos

- O botão **+ Etapa** oferece "depois" e "em paralelo". O menu de cada etapa permite mover,
  substituir e remover.
- Cada resultado chega à etapa seguinte por um nome legível, como **Menções → itens**. A pessoa
  escolhe quais resultados cada etapa recebe, sem escrever expressões.
- Se uma troca quebra uma entrada usada adiante, a tela aponta a etapa que a consome e pede outra
  fonte. O app impede ciclos e não ativa uma versão incompleta.
- A pessoa pode reaproveitar o texto de uma rotina como rascunho de uma etapa, sem herdar a agenda
  nem o envio dela. Se a rotina original continua marcada para o mesmo horário, o editor avisa
  sobre duas coletas. Desativá-la é escolha explícita.
- O bloco "quando começar" ganha **à mão** e **agenda**, com os mesmos tipos de agenda das rotinas.
  Uma entrada que observa uma rotina continua observadora.
- **Executar agora** diz quantos agentes serão chamados, o que será reutilizado e quais envios
  estão ativos. O disparo à mão cria uma rodada com identidade própria.
- Um grupo em paralelo espera todas as etapas dele. Dois pedidos ao mesmo agente aguardam a vez.
- **Refazer a partir daqui** roda de novo a etapa que falhou e as seguintes. As concluídas devolvem
  o resultado guardado. Uma tentativa nova só começa depois de a anterior estar confirmada como
  falha.
- Cancelar uma rodada interrompe o trabalho próprio que ainda puder ser interrompido e não cancela
  as rotinas observadas. Uma rodada cancelada não volta sozinha.
- A rodada mostra as chamadas de modelo que fez.

## Como o owner exercita

Monta um workflow com disparo diário próprio: dois agentes levantam propostas em paralelo e um
terceiro compara. Dispara à mão e confere uma rodada, com as duas etapas paralelas e uma
comparação. Faz uma etapa do meio falhar, usa **Refazer a partir daqui** e confere que as
concluídas não rodaram de novo. Troca uma etapa que alimenta outra e confere que o editor pede uma
nova fonte.

## Base acumulada

As fases 01 a 03: workflow com entradas que observam rotinas, uma etapa, espera pela pesquisa,
rodada, Resultados e envio por e-mail.

## Fora desta fase

- Disparo por evento e condição (fase 06).
- Formato de saída validado e teste com amostra (fase 05).
- Tela de nós com ligações livres.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), seções "Experiência que muda" e "Rotina e workflow" ·
[TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), seções "Rodada durável" e "Agenda própria" ·
[Estudo inicial](../studies/estudo-inicial.md), "A página de construção".
