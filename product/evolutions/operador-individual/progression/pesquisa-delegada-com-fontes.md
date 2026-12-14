# Pesquisa delegada com fontes

## Resultado

É o mesmo padrão de um coordenador que abre uma frente de trabalho separada e recebe só o resultado.
A pessoa pede uma pesquisa e o agente a executa numa sessão filha. A conversa principal recebe os
achados, a fonte de cada um, as contradições e o que ficou sem resposta.

## Comportamentos incluídos

- O agente resolve direto, cria um auxiliar efêmero ou chama um agente existente, e diz qual rota
  escolheu.
- A sessão filha navega em janela própria. Páginas e capturas ficam com ela, e a pessoa pode
  abri-las.
- Uma comparação só aparece como completa quando cada conclusão tem fonte.
- Cancelar, reiniciar ou um retorno tardio resultam numa única entrega válida.
- Reabrir o app conserva as fontes e as permissões da pesquisa.

## Como o owner exercita

Pede a comparação de três páginas de fornecedores fictícios. Confere as fontes de cada conclusão,
revoga uma página e pede de novo. Cancela uma pesquisa no meio e confere que nada chega depois.

## Base acumulada

As fases 01 e 02. Não depende de recibos nem de modelos locais.

## Fora desta fase

- Limites de custo por equipe e delegação entre pessoas (Parte 3).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Cenários G01 e G05 a G07 do piloto. Referência no
branch do Codex: `research-service.ts`, que hoje depende de `task-memory.ts`.
