# A pessoa vê, corrige e apaga

## Resultado

Na aba Context a pessoa vê o que o agente sabe, cada item com a fonte, e corrige, retira ou apaga.
Apagar remove tudo o que deriva, e nada apagado reaparece.

## Comportamentos incluídos

- A aba Context ganha uma seção de memória, separada do que a pessoa escreveu. Ela lista as notas
  do caderno e as lembranças de processos, com a fonte, a vigência e a data.
- De cada item a pessoa abre o trecho original da conversa.
- A pessoa corrige o texto de uma nota, retira uma nota ou muda o prazo. A mudança vale a partir do
  próximo turno.
- A pessoa apaga uma mensagem, um resultado de ferramenta, uma nota ou uma lembrança. O que nasceu
  do item apagado some junto: notas, lembranças e entradas de busca.
- Depois de um apagamento, o agente começa uma sessão nova com o aviso de retomada, para que o
  conteúdo apagado não continue no contexto do modelo. A tela diz que o que já foi enviado ao
  provedor está fora do alcance do Bastion.
- A busca do agente passa a respeitar a vigência: o que foi substituído ou venceu volta marcado
  como passado, e o que foi apagado não volta.
- A seção reúne o consumo do trabalho em segundo plano e os dois controles de ligar e desligar, o do
  nome dos trabalhos e o das notas, que as fases anteriores já mostravam.

## Como o owner exercita

Abre a aba Context de um agente com semanas de uso. Vê uma nota errada, abre a fonte e corrige.
Apaga uma mensagem em que colou um dado que não devia. Confere que a nota e a lembrança que vinham
daquela mensagem sumiram. Pergunta ao agente pelo dado, e ele não o encontra.

## Base acumulada

As fases 01 a 03: registro, busca, caderno, consolidador e lembranças de processos.

## Fora desta fase

- Custo plano com histórico longo e episódios (fase 05).
- Promover uma nota a pessoal (fase 06).
- Apagar o que o provedor guardou do lado dele.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), "Experiência que muda" item 6 e "Regras que não mudam"
1 e 4 · [TECHNICAL-DIRECTION.md](../TECHNICAL-DIRECTION.md), "Ver, corrigir e apagar".

Esta fase é revisável. O relatório da campanha 1 pode mudar o que precisa aparecer na tela.
