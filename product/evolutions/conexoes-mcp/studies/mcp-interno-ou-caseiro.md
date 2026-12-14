# Estudo · O que um MCP interno ou caseiro precisa para conectar

> **Leia quando:** for entregar a fase
> [MCP interno ou caseiro](../progression/mcp-interno-ou-caseiro.md). É material de apoio, não
> decide escopo nem ordem. Escrito em 14/12/2026, depois que o owner pediu para liberar também um
> MCP dele, interno ou caseiro, com OAuth e com as outras formas importantes.

## Pergunta

Um servidor conhecido, como o do Notion, anuncia sozinho como conecta. Um servidor feito em casa ou
dentro de uma empresa muitas vezes não anuncia, roda num endereço que não é público e usa o login
que a empresa já tem. Que formas de conexão o Bastion precisa aceitar para não deixar esses
servidores de fora?

## O que as fases 02A e 02B já cobrem

| Situação | Onde está |
| --- | --- |
| Script ou programa local por comando | 02A (comando local) |
| Servidor HTTP sem login | 02A (aberto) |
| Uma chave num cabeçalho | 02A (chave de acesso) |
| Login no navegador quando o servidor aceita registrar o cliente sozinho | 02A (login direto) |
| Login com Client ID e secret criados pela pessoa | Estava só na 02B, junto do catálogo |

## O que faltava

A referência é a documentação do
[Claude Code para servidores MCP](https://code.claude.com/docs/en/mcp.md), lida em 14/12/2026. Ela
tem uma opção para cada situação abaixo. `[INFERRED]` Isso sugere que são situações comuns; a página
não diz com que frequência cada uma aparece.

| Situação | O que outros clientes oferecem | O que o Bastion faz |
| --- | --- | --- |
| Endereço na própria máquina, na rede interna ou numa VPN | Aceitam o endereço que a pessoa configura. O login falha quando o endereço do provedor é `http://` fora da própria máquina | Aceita quando foi a pessoa quem digitou. Sem criptografia, login e valor secreto só na própria máquina |
| Proxy de acesso que exige mais de um cabeçalho | Vários cabeçalhos com nome livre (`--header`, `headers`) | Um ou mais cabeçalhos, valores no campo seguro |
| Provedor de login que não aceita registro automático | Cliente criado pela pessoa (`--client-id`, `--client-secret`), com porta de retorno fixa (`--callback-port`), porque o provedor confere a URL de retorno letra por letra | Login com um cliente dela, com URL de retorno estável e mostrada na tela |
| Cliente público, sem secret | Só o Client ID | Secret opcional |
| Servidor que não anuncia o login, ou anuncia errado | Endereço dos metadados do provedor informado à mão (`authServerMetadataUrl`) | Login informado à mão |
| Provedor que oferece mais permissões do que a pessoa quer dar | Escopos fixados (`oauth.scopes`) | A pessoa fixa os escopos |
| Servidor com login atrás de um gateway que exige um cabeçalho | Cabeçalho configurado vai também nas chamadas de login para o mesmo endereço, menos o `Authorization` | Cabeçalho e login juntos |
| Login interno da empresa que gera credencial de curta duração (Kerberos, SSO interno) | Um comando que devolve os cabeçalhos na hora de conectar (`headersHelper`), repetido uma vez quando o servidor responde `401` ou `403` | Fora por enquanto, a confirmar com o owner |
| Servidor que ainda usa o transporte antigo (SSE) | Tentam o novo e caem para o antigo | Já está na direção técnica da conexão direta |

Duas formas vêm das extensões oficiais de autorização do MCP:

- [OAuth Client Credentials](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials.md):
  acesso de máquina, sem login no navegador, com Client ID e secret ou com uma chave privada. A
  página recomenda a chave privada e avisa que o secret é uma credencial de longa duração. A
  especificação ainda está em rascunho. Fica fora por enquanto, a confirmar com o owner.
- [Enterprise-Managed Authorization](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization.md):
  o provedor de identidade da empresa decide quem acessa cada MCP, sem tela de permissão por
  servidor. Exige que a pessoa esteja logada no próprio cliente com a conta da empresa e que um
  admin configure o provedor. Fica fora por enquanto.

## O que este estudo não confirmou

- `[INFERRED]` O tratamento de certificado interno é proposta deste estudo: confiar no que o
  sistema confia entra na fase, e perguntar à pessoa diante de um certificado desconhecido fica
  fora por enquanto. A página do Claude Code lida aqui não descreve essa parte.
- Nenhum provedor de login específico (Keycloak, Auth0, Entra, Okta, Cognito) foi testado. O
  Development confere com o que o owner usar.
- A extensão de acesso de máquina está em rascunho e pode mudar.
