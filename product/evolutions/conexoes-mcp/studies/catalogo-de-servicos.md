# Estudo · Catálogo de serviços e o que cada um exige

> **Leia quando:** for entregar a [fase 02B](../progression/servicos-com-app-proprio-e-catalogo.md)
> ou acrescentar um serviço ao catálogo, para saber o que cada serviço pede da pessoa. Também serve
> à [fase 02A](../progression/qualquer-endereco-ou-comando.md) para escolher os serviços do ensaio.
> É material de apoio, levantado em 14/12/2026. Não decide escopo nem ordem, e envelhece: confira a
> fonte antes de confiar numa linha.

## Os seis tipos de conexão

Todo servidor MCP cai num destes tipos. Quem cobre os seis cobre qualquer MCP.

| Tipo | Como o servidor funciona | O que a pessoa faz | Exemplos |
| --- | --- | --- | --- |
| 1. Login direto | HTTP com OAuth e registro automático do cliente | Clica em conectar e faz login no navegador | Notion, Linear |
| 2. Login com app próprio | HTTP com OAuth, mas só aceita um cliente já registrado no serviço | Cria um app no painel do serviço uma vez e informa Client ID e secret | Google, Slack, Microsoft, HubSpot |
| 3. Chave de acesso | HTTP com um token fixo no cabeçalho | Gera a chave no painel do serviço e informa no campo seguro | GitHub (token pessoal), Stripe, Zapier |
| 4. Aberto | HTTP sem login | Só confirma | Servidores de documentação |
| 5. Comando local | Um programa que roda na máquina e conversa por `stdio` | Revisa e confirma o comando; às vezes informa uma chave | Arquivos locais, Obsidian |
| 6. Pela origem | O MCP já está logado em outro app | Escolhe ligar | Apps do Codex (fase 01), gateway da empresa |

Um sétimo caso não tem solução dentro do Bastion: o servidor que só aceita clientes aprovados pelo
fornecedor, como a Figma. Resta ligar pela origem ou pedir a aprovação.

## Trabalho

Quase todos os serviços corporativos mais pedidos são do tipo 2.

| Serviço | Servidor oficial | Tipo | O que a pessoa precisa | Limites |
| --- | --- | --- | --- | --- |
| [Google Workspace](https://developers.google.com/workspace/guides/configure-mcp-servers?hl=en): Gmail, Drive, Docs, Sheets, Slides, Agenda, Chat, Tasks | `https://<produto>mcp.googleapis.com/mcp/v1`, um por produto | 2 | Criar um cliente OAuth no Google Cloud pelo "modo pessoal" e informar Client ID e secret | Sem registro automático. O admin pode bloquear a criação de projeto ou o app |
| [Microsoft 365](https://fenbs.ai/blog/work-iq-mcp): Outlook, Agenda, Teams, SharePoint, OneDrive | Work IQ: `https://workiq.svc.cloud.microsoft/mcp`, ou local com `npx -y @microsoft/workiq mcp` | 2 ou 5 | Conta de trabalho, app registrado no Entra e consentimento do admin | [O Entra não tem registro automático](https://particula.tech/blog/mcp-server-entra-id-oauth-client-registration). Fontes secundárias, contraditórias sobre licença Copilot. **A conferir na documentação da Microsoft** |
| [Slack](https://docs.slack.dev/ai/slack-mcp-server.md) | `https://mcp.slack.com/mcp` | 2 | Um app Slack interno do workspace, com Client ID e secret, aprovado pelo admin | Sem registro automático. Só apps internos ou do Marketplace |
| [GitHub](https://docs.github.com/en/copilot/how-tos/provide-context/use-mcp-in-your-ide/set-up-the-github-mcp-server) | `https://api.githubcopilot.com/mcp/` | 3 | Um token pessoal com as permissões desejadas | Em empresa, o admin libera a política de MCP. O login OAuth para um cliente novo não está documentado |
| [Atlassian](https://developer.atlassian.com/cloud/rovo-mcp/guides/authentication-and-authorization/): Jira, Confluence | Rovo MCP, em `mcp.atlassian.com` | 1 ou 3 | Login no navegador, ou um API token se o admin habilitar | **A conferir** se um cliente novo consegue registro automático |
| [Notion](https://developers.notion.com/guides/mcp/build-mcp-client.md) | `https://mcp.notion.com/mcp` | 1 | Só o login | O login vale no máximo 180 dias, ou 30 dias sem uso. O token de renovação muda a cada uso |
| [Linear](https://linear.app/docs/mcp) | `https://mcp.linear.app/mcp` | 1 ou 3 | Login, ou uma API key | Tem endereço só de leitura: `/mcp/readonly` |
| [Salesforce](https://developer.salesforce.com/docs/platform/hosted-mcp-servers/guide/client-connection-overview.html) | Servidores hospedados na própria organização | 2 | O admin registra o cliente na organização e passa a consumer key | Depende do admin. O endereço varia por organização |
| [HubSpot](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server.md) | `https://mcp.hubspot.com` | 2 | Criar um "MCP connector" na conta HubSpot, cadastrar a URL de retorno e informar Client ID e secret | Retorno em localhost precisa ser cadastrado à mão |
| [Stripe](https://docs.stripe.com/mcp) | `https://mcp.stripe.com` | 1 ou 3 | Login, ou uma "agent API key" | O login expira em 14 dias. Mexe com dinheiro: reembolsos e transferências |
| [Figma](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation) | `https://mcp.figma.com/mcp` | Fechado | Nada que a pessoa resolva sozinha | Só clientes aprovados pela Figma conectam, e a entrada é por uma lista de espera, sem prazo. Até lá, só pela origem (o Codex é aprovado) |
| [Zapier](https://docs.zapier.com/mcp/get-started/authentication.md) | `https://mcp.zapier.com/api/v1/connect` | 3 | Criar um servidor no Zapier e gerar um token | Ponte para apps que não têm MCP próprio |
| Box, ClickUp | `mcp.box.com`, `mcp.clickup.com/mcp` | 2 | App registrado no serviço | **A conferir** na documentação de cada um |
| Sentry, Intercom, monday.com, Asana, Airtable, Canva, Miro, Zoom | Servidor oficial de cada um | 1 | Só o login | **A conferir** na documentação de cada um |
| Supabase, Neon, Cloudflare, Vercel | Servidor oficial de cada um | 1 | Só o login | **A conferir** na documentação de cada um |
| Sistemas internos da empresa | O endereço do gateway ou do servidor interno | Qualquer | O endereço e a credencial que a empresa fornecer | Pode exigir VPN |

As três linhas marcadas "a conferir na documentação de cada um" vêm de uma
[lista comunitária de servidores remotos](https://github.com/jaw9c/awesome-remote-mcp-servers/) e
não foram abertas na fonte oficial.

## Pessoal

Há menos servidores oficiais abertos. Boa parte só existe como programa local mantido pela
comunidade, ou como conector fechado dentro de outro app. Em 14/12/2026 o owner tirou os servidores
da comunidade do catálogo desta evolução. As linhas marcadas "comunitário" ficam aqui como
levantamento para a [issue #51](https://github.com/luizbmendonca/openbot/issues/51).

| Serviço | Servidor | Tipo | O que a pessoa precisa | Limites |
| --- | --- | --- | --- | --- |
| Google pessoal: Gmail, Agenda, Drive | Os mesmos do Google Workspace | 2 | Cliente OAuth criado no "modo pessoal", feito para uma conta só | Um cliente serve para vários produtos |
| Notion | `https://mcp.notion.com/mcp` | 1 | Só o login | O mesmo do uso de trabalho |
| Todoist | `https://ai.todoist.net/mcp` | 1 | Só o login | **A conferir** na documentação |
| Microsoft pessoal: Outlook.com, OneDrive | Sem servidor oficial | 5, comunitário | App registrado pela pessoa | O Work IQ exige conta de trabalho |
| [Spotify](https://chatforest.com/reviews/spotify-mcp-server/) | Sem servidor oficial aberto. O conector oficial só existe dentro do Claude | 5, comunitário | App de desenvolvedor no Spotify, com Client ID e secret. Premium para controlar a reprodução | Projetos comunitários com manutenção irregular |
| [WhatsApp](https://thenewstack.io/meta-mcp-whatsapp-business-claude/) | O servidor oficial da Meta cobre só contas Business e está em beta | Login na conta Meta | Conta WhatsApp Business | Para WhatsApp pessoal só há pontes não oficiais, com risco para a conta |
| [Home Assistant](https://www.home-assistant.io/integrations/mcp_server/) | `/api/mcp` na instalação da própria pessoa | 1 | Home Assistant com a integração MCP ligada | Aceita só o registro por Client ID Metadata Document. Tem opção só de leitura |
| Arquivos e notas locais: pastas (servidor do projeto MCP), Obsidian (comunitário) | Programa local | 5 | Escolher a pasta e confirmar o comando | Roda com as permissões da pessoa na máquina |
| Apple: Notas, Lembretes, Calendário | Sem servidor oficial | 5, comunitário | Dar as permissões do macOS ao programa | Não pesquisado a fundo |
| [Mercado Pago](https://www.mercadopago.com.br/developers/pt/docs/mcp-server/overview.md) e Mercado Livre | Servidor oficial remoto | Login OAuth | Conta de vendedor ou desenvolvedor | Voltado a quem integra pagamentos, não a consultar o extrato pessoal |
| Reuniões e agenda: Granola, Otter, Fireflies, Calendly | Servidor oficial de cada um | 1 | Só o login | **A conferir** na documentação de cada um |
| Zapier | `https://mcp.zapier.com/api/v1/connect` | 3 | Um token gerado no Zapier | Ponte para apps pessoais sem MCP |

Bancos e cartões pessoais no Brasil não foram pesquisados.

## O que este levantamento não confirmou

- Se os servidores do Google publicam os metadados de login ou se o cliente precisa conhecer o
  servidor de autorização de antemão.
- Quais serviços do tipo 2 aceitam retorno em `127.0.0.1` e quais exigem HTTPS. Só o HubSpot foi
  lido: aceita, se cadastrado.
- Se o GitHub e a Atlassian aceitam login OAuth de um cliente novo.
- As exigências reais do Microsoft 365.

## Outras fontes

- [MCP · Authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization)
  (versão 2026-07-28): Client ID Metadata Documents recomendado, cliente pré-registrado, e Dynamic
  Client Registration como legado.
- [Registro oficial de MCPs](https://modelcontextprotocol.io/registry/about.md): em prévia. Confirma
  quem publicou cada servidor, mas não analisa o código, e é pensado para agregadores.
- [Formato de plugin do Codex](https://developers.openai.com/plugins/build/plugins.md): um plugin
  traz um arquivo de servidores MCP e declara o tipo de login de cada um.
