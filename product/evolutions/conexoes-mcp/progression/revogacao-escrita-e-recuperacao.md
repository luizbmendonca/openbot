# Revogação, escrita e recuperação

## Resultado

A pessoa desliga uma conexão no Bastion ou revoga no provedor e vê a diferença, confirma destino e
conteúdo de uma escrita, e uma escrita com resposta perdida é reconciliada antes de qualquer
repetição.

## Comportamentos incluídos

- Desligar a conexão no Bastion e revogar no provedor como ações distintas.
- Depois de desligar ou revogar, uma nova chamada é recusada, inclusive após reinício.
- Escritas confirmam destino e conteúdo conforme a política da tarefa, e o resultado fica registrado.
- Se o serviço aceitou a escrita mas a resposta se perdeu, o host consulta o recibo ou pede
  reconciliação antes de repetir.

## Como o owner exercita

Desliga uma conexão com uma chamada pendente e confere a recusa. Depois autoriza uma escrita num
destino de teste, simula a perda da resposta e confere que o Bastion pede decisão em vez de repetir.

## Base acumulada

As fases 01 a 04.

## Fora desta fase

- Conexões compartilhadas entre pessoas (Parte 3).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Desligar, revogar, escrever e recuperar](../TECHNICAL-DIRECTION.md#desligar-revogar-escrever-e-recuperar) ·
Cenários MCP03, MCP05, MCP02 e MCP06.
