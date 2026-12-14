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
- Fora do catálogo, o login com um cliente informado já existe desde a
  [fase 02A2](mcp-interno-ou-caseiro.md). Aqui, quando o Bastion detecta que um serviço exige app
  próprio, o assistente também procura a documentação do serviço para orientar.
- Quando o serviço depende do admin da empresa, o assistente diz o que pedir ao admin. O Bastion
  não contorna.
- O catálogo prefere o endereço só de leitura quando o serviço oferece um. Ele traz só servidores
  mantidos pelo próprio serviço ou pelo projeto MCP, como o de arquivos locais.
- A primeira leva do catálogo: Google, Notion, GitHub, Linear, Slack, Atlassian, Stripe, Zapier,
  Home Assistant e arquivos locais. Microsoft 365 entra depois de conferido na documentação oficial.
- Um serviço que só aceita clientes aprovados pelo fornecedor aparece no catálogo com essa
  explicação e com o caminho de ligar pela origem, quando existe.
- `[DECIDED]` O Bastion passa a ter o endereço `bastion.oddworks.space`, com a ficha pública do
  Bastion como cliente e uma página de retorno. O Home Assistant conecta pela ficha. Um serviço que
  não aceita retorno para o próprio computador conecta pela página de retorno. `[OPEN]` Não está
  confirmado se o Google e o Slack aceitam o retorno local; se um deles não aceitar, usa essa
  página. O registro de DNS e a publicação das duas páginas dependem do owner. Enquanto o endereço
  não responde, os serviços que dependem dele aparecem com a limitação explicada. Ver o
  [Product Change](../PRODUCT-CHANGE.md#decisões-suposições-e-pontos-abertos).

## Como o owner exercita

Abre o "adicionar", busca "Google", segue o passo a passo do modo pessoal do Google Cloud, informa
Client ID e secret no campo seguro e faz o login. Confere Gmail, Drive e Agenda em "configurados
direto" e lê um e-mail e um arquivo sintéticos com um agente. Repete com o Slack usando um app
interno do workspace. Busca "Figma" e confere a explicação de que só clientes aprovados conectam.
Com o registro de DNS feito, abre `bastion.oddworks.space` no navegador e confere que a ficha
pública e a página de retorno respondem. Se tiver um Home Assistant, conecta por ele.

## Base acumulada

As fases 01, 02A e 02A2: conexões pelo Codex, conexão direta por endereço ou comando, com campo
seguro, prévia e leitura de teste, e o login com um cliente informado pela pessoa.

## Fora desta fase

- Outras origens, plugins, "ligar todos" pela tela e a tela central completa
  ([fase 02C](qualquer-origem-e-ferramenta-corporativa.md)).
- Aviso antes de o login vencer ([fase 03](conexoes-que-se-mantem.md)).
- Um app do Bastion já aprovado em cada serviço, que dispensaria a pessoa de criar o dela. Depende
  de programas de aprovação dos fornecedores e fica fora desta evolução.
- Servidores mantidos pela comunidade no catálogo ([issue #51](https://github.com/luizbmendonca/openbot/issues/51)). Colar o comando de um deles continua
  funcionando pelo comando local da fase 02A.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Conexão direta](../TECHNICAL-DIRECTION.md#conexão-direta) ·
[Catálogo de serviços](../TECHNICAL-DIRECTION.md#catálogo-de-serviços) ·
[Estudo do catálogo](../studies/catalogo-de-servicos.md) ·
Cenários MCP01, MCP02 e MCP05.
