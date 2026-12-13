# Outra origem e conexão direta

## Resultado

A pessoa traz a configuração de outro app com uma prévia, ou conecta um serviço direto com
autorização própria, e entende quando a conexão é mediada, importada à espera de login ou
indisponível.

## Comportamentos incluídos

- Verificar o caminho documentado do Claude para conectores e configurações.
- Prévia de importação com nome, transporte e endereço ou programa, sem segredos. Um comando local
  fica inativo até a pessoa habilitar.
- Conexão direta com OAuth para serviços compatíveis, com credenciais no armazenamento seguro.
- Cancelar o cadastro ou a autorização.

## Como o owner exercita

Importa a configuração de um servidor do Claude, revisa a prévia e conclui o login. Depois tenta
um conector que só existe dentro de outro app e confere que o Bastion mostra a limitação ou oferece
conexão direta.

## Base acumulada

As fases 01 e 02.

## Fora desta fase

- Uso por especialistas e modelos locais (fase 04).
- Revogação e escrita (fase 05).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · [Importação e conexão direta](../TECHNICAL-DIRECTION.md#importação-de-configuração-e-conexão-direta) ·
Cenários MCP01, MCP02 e MCP05.
