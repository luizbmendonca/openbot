# Estudo · Como cadastrar um MCP direto no Bastion

> **Leia quando:** for entregar a conexão direta das fases
> [02A](../progression/qualquer-endereco-ou-comando.md),
> [02A2](../progression/mcp-interno-ou-caseiro.md) e
> [02B](../progression/servicos-com-app-proprio-e-catalogo.md). É material de apoio, não
> decide escopo nem ordem. Escrito em 14/12/2026 a pedido do owner, antes de qualquer código.

## Pergunta

Hoje a pessoa consegue conectar, por exemplo, o MCP do Google direto pelo Bastion? Se não, como
fazer para que cadastrar um MCP direto seja um caminho normal?

## Resposta curta

**Hoje não.** A fase 01 só liga MCPs que já estão no Codex: o Bastion pede ao Codex App Server que
faça a chamada, e o login fica no Codex. No código, a única forma de referência é
`origin-app-server` (`src/backend/connections/connection-store.ts`). O Bastion não tem cliente MCP
próprio, fluxo OAuth nem um tipo de conexão "direta".

O que já existe e serve:

- **O portão único das ferramentas.** Todo agente (Codex, Claude e Copilot) recebe as mesmas duas
  ferramentas, `bastion_connections.list_connections` e `call_connection_tool`, e o host despacha a
  chamada (`connections-service.ts`). Uma conexão direta entra como um novo tipo de referência atrás
  desse portão. Nenhum runtime de agente precisa mudar.
- **O cofre seguro.** `secret-vault.ts` cifra com o `safeStorage` do Electron e recusa guardar
  segredos quando o sistema não oferece cofre real. Já guarda a credencial do Gmail.
- **O assistente, a prévia, o teste de leitura e os estados** da fase 01.

## Como funciona o login de um MCP por HTTP

A especificação de autorização do MCP (versão 2026-07-28) define o fluxo para servidores HTTP. Para
`stdio`, a credencial vem do ambiente do processo, sem OAuth.

1. O cliente chama o servidor sem token e recebe `401` com `WWW-Authenticate`.
2. Lê o *Protected Resource Metadata* do servidor e, por ele, descobre o servidor de autorização.
3. Obtém um client ID por um destes caminhos: **Client ID Metadata Document** (recomendado: o
   client ID é uma URL HTTPS com um JSON do cliente), **cliente pré-registrado** (a pessoa informa
   client ID e secret) ou **Dynamic Client Registration** (agora marcado como legado).
4. Abre o navegador com PKCE, `resource` (RFC 8707) e os escopos pedidos pelo servidor. Recebe o
   código no retorno, confere o `iss` e troca por token de acesso e, quando o servidor dá, token de
   renovação.
5. Manda `Authorization: Bearer` em toda requisição. Num `403 insufficient_scope`, pede os escopos
   que faltam somando aos que já tinha.

Fonte: [MCP · Authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization).

## O caso Google

O Google tem servidores MCP oficiais, por Streamable HTTP, para Gmail, Drive, Docs, Sheets, Slides,
Calendar, Chat, Tasks e People (`https://<produto>mcp.googleapis.com/mcp/v1`). Fonte:
[Configure the Google Workspace MCP servers](https://developers.google.com/workspace/guides/configure-mcp-servers?hl=en).

- **Não aceita registro automático.** O Google não tem Dynamic Client Registration, e a página não
  cita Client ID Metadata Documents. Um cliente que espera registro automático trava.
- **A pessoa cria um cliente OAuth no Google Cloud.** Existe um "modo pessoal" rápido: escolhe ou
  cria um projeto, dá um nome, registra a URL de retorno, marca "usar com agente de IA", e o console
  já liga as APIs e os serviços MCP. Não exige verificação do app nem tela de consentimento. Ela
  copia o Client ID e o Client Secret.
- **Token de renovação** só vem com `access_type=offline` (ou `offline_access`).
- **Empresa:** o admin pode bloquear a criação de projeto ou o acesso de apps OAuth.

Consequência: o caminho "cliente pré-registrado, informado pela pessoa" é obrigatório para o Google
e precisa entrar na direção técnica, que hoje fala só de metadata document e registro dinâmico.

## Opções de arquitetura

### A · Cliente MCP próprio no Bastion (recomendada)

O host do Bastion fala MCP direto com o servidor.

- **Nova referência** `direct`, com `transport: http | stdio`, ao lado de `origin-app-server`.
- **HTTP:** fluxo OAuth acima, com retorno em `http://127.0.0.1:<porta>/callback` e ordem de
  registro: cliente informado pela pessoa → metadata document do Bastion → registro dinâmico.
  Tokens e client secret no cofre. Renovação automática; se falhar, estado **precisa conectar**.
- **stdio:** comando, argumentos e variáveis. Valores secretos digitados pela pessoa vão para o
  cofre. O comando só roda depois que a pessoa revisa e confirma.
- **Agentes:** nada muda; o portão `bastion_connections` despacha para o cliente direto.
- **Biblioteca:** o SDK oficial `@modelcontextprotocol/sdk` já tem transporte Streamable HTTP,
  `stdio` e o fluxo OAuth do cliente. Hoje ele só entra como dependência do SDK do Claude.

Prós: é o que o produto decidiu ("configurado direto no Bastion"), funciona sem Codex, vale para os
três runtimes, e o segredo fica no cofre do sistema. Contras: o Bastion passa a ser dono de um fluxo
OAuth e da renovação de tokens.

### B · Pedir ao Codex que cadastre e faça o login

O Bastion roda `codex mcp add <nome> --url … --oauth-client-id …` e o login do Codex
(`mcpServer/oauth/login`), depois liga pela fase 01. O Codex já aceita client ID e secret fixos.
Fonte: [Codex · MCP](https://learn.chatgpt.com/docs/extend/mcp.md?surface=cli).

Prós: reaproveita quase tudo. Contras: depende do Codex instalado; mexe na configuração do Codex da
pessoa (o servidor aparece no Codex fora do Bastion); o Codex grava o client secret em texto no
`config.toml`; e a conexão vira "ligada pela origem", não "configurada direto". Não atende a
decisão do produto. Serve no máximo como atalho temporário.

### C · Cliente OAuth do Google embutido no Bastion

O Bastion traria um cliente Google próprio, e a pessoa só faria login. Exige verificação do app pelo
Google, e escopos restritos do Gmail exigem avaliação de segurança anual. Fica fora agora; pode
virar uma evolução depois, se o atrito do modo pessoal pesar.

## Como ficaria para a pessoa (opção A)

1. Na conversa ou na tela de Conexões: "conecta o Google Drive". O assistente reconhece o serviço,
   ou a pessoa cola a URL do servidor ou o comando.
2. Se o servidor aceita registro automático, segue direto para o login. No Google, o assistente
   explica o modo pessoal passo a passo, com o link e a URL de retorno para colar, e pede Client ID
   e Secret num campo seguro, nunca no texto da conversa.
3. O navegador abre o consentimento. Ao voltar, prévia, teste de leitura e a conexão aparece em
   **configurados direto no Bastion**.
4. Um cliente Google pode servir Gmail, Drive e Calendar. Cada servidor vira uma conexão própria.

## O que falta para implementar

- Produto e direção técnica: incluir o cliente informado pela pessoa (obrigatório no Google), o
  campo seguro para segredos e o caso stdio com segredos no cofre. É um ajuste pequeno no
  [PRODUCT-CHANGE](../PRODUCT-CHANGE.md), na [direção técnica](../TECHNICAL-DIRECTION.md#conexão-direta)
  e nos briefs das fases. Feito em 14/12/2026, depois da decisão do owner.
- Código: tipo de referência `direct`, cliente MCP (HTTP e stdio), fluxo OAuth com retorno local,
  tokens no cofre e renovação, despacho no `ConnectionsService`, passos novos no assistente, grupo
  "configurados direto" na tela.
- Testes: servidor MCP falso com OAuth (401, metadata, troca de código, renovação, `403` de escopo)
  para MCP01, MCP02 e MCP05, e ensaio real com o Google no Mac do owner.

## Dúvidas que o Development confirma ao entregar a fase 02B

Não é uma fase nem um portão. São as primeiras coisas a checar com o Google real no Mac do owner,
porque podem mudar o desenho do login:

1. Os servidores MCP do Google respondem `401` com *Protected Resource Metadata*, ou é preciso
   saber o servidor de autorização de antemão?
2. Um cliente "Desktop" do modo pessoal aceita retorno em `127.0.0.1` com porta livre, ou só um
   cliente "Web" com URL fixa?
3. O token de renovação do modo pessoal dura, ou vence em dias como apps em teste?
4. Um login só com escopos de Gmail, Drive e Calendar serve para os três servidores?

## O que o owner decidiu depois deste estudo

Em 14/12/2026 o owner aprovou o plano que adota a opção A, aceita o cliente criado pela pessoa no
Google e deixa o cliente embutido (opção C) fora. A fase 02 foi dividida: a conexão direta por
endereço ou comando é a [fase 02A](../progression/qualquer-endereco-ou-comando.md), e os serviços
com app próprio, como o Google, são a [fase 02B](../progression/servicos-com-app-proprio-e-catalogo.md).
Ainda em 14/12/2026 o owner decidiu publicar o metadata document e a página de retorno do Bastion em
`bastion.oddworks.space`, e pediu para liberar também um MCP interno ou caseiro dele. Isso virou a
fase [MCP interno ou caseiro](../progression/mcp-interno-ou-caseiro.md). O Product Lead propõe
colocá-la entre a 02A e a 02B, com o login com um cliente informado pela pessoa.
