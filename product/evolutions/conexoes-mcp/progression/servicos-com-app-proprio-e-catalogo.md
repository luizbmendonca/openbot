# Serviços com app próprio e catálogo de serviços conhecidos

## Resultado

A pessoa escolhe um serviço conhecido num catálogo e o Bastion a conduz até a conexão, inclusive
nos serviços que exigem um app criado por ela, como o Google e o Slack.

## Comportamentos incluídos

- O "adicionar" de Conexões tem uma busca num **catálogo de serviços conhecidos**, de trabalho e
  pessoais. Cada serviço mostra o que vai exigir da pessoa antes de ela começar: só login, um app
  próprio, uma chave, aprovação do admin, conta de trabalho ou plano pago.
- Para um serviço que exige app próprio, o assistente mostra o passo a passo daquele serviço: o
  link do painel, o que criar, a URL de retorno a cadastrar e onde copiar o Client ID e o secret. A
  pessoa informa os dois no campo seguro, faz o login no navegador e segue para a prévia.
- Um app criado uma vez serve para os vários servidores do mesmo serviço. No Google, um cliente
  conecta Gmail, Drive e Agenda, e cada um vira uma conexão própria.
- Fora do catálogo, quando o Bastion detecta que um servidor exige app próprio, pede Client ID e
  secret do mesmo jeito, e o assistente procura a documentação do serviço para orientar.
- Quando o serviço depende do admin da empresa, o assistente diz o que pedir ao admin. O Bastion
  não contorna.
- O catálogo prefere o endereço só de leitura quando o serviço oferece um. `[ASSUMED]` Servidores
  mantidos pela comunidade, e não pelo próprio serviço, entram no catálogo marcados como tal. A
  confirmar com o owner.
- A primeira leva do catálogo: Google, Notion, GitHub, Linear, Slack, Atlassian, Stripe, Zapier e
  arquivos locais. Home Assistant entra se o endereço HTTPS do Bastion existir. Microsoft 365 entra
  depois de conferido na documentação oficial.
- Um serviço que só aceita clientes aprovados pelo fornecedor aparece no catálogo com essa
  explicação e com o caminho de ligar pela origem, quando existe.
- `[OPEN]` Um serviço que não aceita retorno para o próprio computador só conecta se o Bastion tiver
  uma página de retorno hospedada. Não está confirmado se o Google e o Slack aceitam esse retorno
  local. Se um deles não aceitar, o exercício com ele depende desse endereço. Ver o
  [Product Change](../PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos).

## Como o owner exercita

Abre o "adicionar", busca "Google", segue o passo a passo do modo pessoal do Google Cloud, informa
Client ID e secret no campo seguro e faz o login. Confere Gmail, Drive e Agenda em "configurados
direto" e lê um e-mail e um arquivo sintéticos com um agente. Repete com o Slack usando um app
interno do workspace. Busca "Figma" e confere a explicação de que só clientes aprovados conectam.

## Base acumulada

As fases 01 e 02A: conexões pelo Codex e conexão direta por endereço ou comando, com campo seguro,
prévia e leitura de teste.

## Fora desta fase

- Outras origens, plugins, "ligar todos" pela tela e a tela central completa
  ([fase 02C](qualquer-origem-e-ferramenta-corporativa.md)).
- Aviso antes de o login vencer ([fase 03](conexoes-que-se-mantem.md)).
- Um app do Bastion já aprovado em cada serviço, que dispensaria a pessoa de criar o dela. Depende
  de programas de aprovação dos fornecedores e fica fora desta evolução.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Conexão direta](../TECHNICAL-DIRECTION.md#conexão-direta) ·
[Catálogo de serviços](../TECHNICAL-DIRECTION.md#catálogo-de-serviços) ·
[Estudo do catálogo](../studies/catalogo-de-servicos.md) ·
Cenários MCP01, MCP02 e MCP05.
