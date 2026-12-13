# Catálogo e primeira leitura

## Resultado

A pessoa cadastra um servidor MCP local e um remoto, vê de onde vem cada um e o que oferece, libera
só uma ferramenta de leitura para um agente, e esse agente lê um documento sintético.

## Comportamentos incluídos

- Cadastrar um servidor local (`stdio`) e um remoto (Streamable HTTP).
- Ver servidor, transporte, capacidades e ferramentas de cada conexão, com seu estado.
- Uma ferramenta só aparece como utilizável depois de uma chamada bem-sucedida.
- Liberar uma ferramenta de leitura para um agente numa tarefa. O host confere a liberação na hora
  da chamada.
- Duas ferramentas com o mesmo nome em servidores diferentes continuam distinguíveis.

## Como o owner exercita

Cadastra um servidor de teste local e um remoto, libera só a leitura para um agente e pede que ele
encontre um documento sintético. Depois cadastra um segundo servidor com uma ferramenta de mesmo
nome e confere que cada uma mostra sua origem.

## Base acumulada

O Bastion sobre a v0.1.11 com o agente funcional e o controle de ferramentas por tarefa da Parte 1.

## Fora desta fase

- Reuso de conexões de outro app (fase 02).
- Importação e OAuth (fase 03).
- Escritas (fase 05).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Catálogo de conexões](../TECHNICAL-DIRECTION.md#catálogo-de-conexões-e-origem) ·
[Concessão e verificação](../TECHNICAL-DIRECTION.md#concessão-e-verificação-no-momento-da-chamada) ·
Cenários MCP01, MCP02 e MCP06 em [cenários de teste](../studies/cenarios-de-teste.md#cenários-planejados).
