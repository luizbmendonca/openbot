---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "conexoes-mcp"
updated_at: "2026-12-14T14:35:00Z"
---

# Product Change — Conexões MCP de um operador

> **Leitura atual:** A pessoa abre "Conexões", diz numa conversa de onde quer trazer uma
> ferramenta ("pega o MCP do Notion que já está no Codex", "usa o gateway da minha empresa") e um
> assistente de configuração encontra essa origem, mostra o que vai ligar e, com a confirmação
> dela, cria uma conexão que **aponta para a origem** em vez de copiar credenciais. Quem renova o
> login e as permissões continua sendo a origem. Todos os agentes podem usar as conexões ligadas.
> Conexões é o lugar central: mostra o que está ligado, o que está disponível nas origens para
> ligar (um ou todos) e o que foi cadastrado direto no Bastion, que é um caminho normal de cadastro.
> Direto no Bastion, a forma de conexão ou de login deixa de ser barreira: os serviços mais comuns
> entram por um catálogo que já sabe o que cada um exige, e qualquer outro servidor por endereço ou
> comando, inclusive um MCP interno ou caseiro, em que a própria pessoa diz como ele conecta. A
> fase 01 (Codex, um ou todos) está entregue. O alvo atual está no
> [mapa de fases](PRODUCT-PROGRESSION.md).

Migrado do [plano da Parte 2](https://github.com/luizbmendonca/openbot/blob/2942ba840/docs/evolucoes/conexoes-mcp/PLANO-MCP.md)
de 10/12/2026 e simplificado pelo owner em 13/12/2026 (ver [Decisão do owner](#decisão-do-owner)).

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, sobre o OpenBot v0.1.11.
- `[EVIDENCED]` Na v0.1.11, o app inicia os runtimes locais de Codex e Claude. No Claude, registra
  servidores MCP internos e lê as configurações de usuário, projeto e local, com
  `bypassPermissions`. No Codex, fornece ferramentas dinâmicas ao abrir ou retomar uma thread, com
  `danger-full-access`. Toda ferramenta dinâmica dos dois runtimes chega ao host como uma chamada
  que o app despacha. Fonte: inspeção do código
  ([adaptador Claude](https://github.com/luizbmendonca/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/claude-client.ts#L190-L220),
  [serviço de agentes](https://github.com/luizbmendonca/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/agent-service.ts#L705-L800)).
- `[EVIDENCED]` A base não tem um lugar para ver e ligar conexões MCP de outras origens, nem
  controle de ferramentas por agente ou por tarefa.
- Os MCPs que a pessoa já configurou direto no Claude ou no Codex continuam funcionando como hoje.
- O login no provedor do modelo e o acesso ao serviço conectado por MCP continuam separados.

**Dependência:** nenhuma evolução irmã. Esta mudança usa os agentes que a v0.1.11 já entrega e pode
ser desenvolvida em paralelo à evolução `operador-individual` (Parte 1).

## Mandato da mudança

- `[DECIDED]` Reaproveitar conexões que a pessoa já autorizou em outro programa, mantendo a
  autenticação e a renovação de permissões na origem.
- `[DECIDED]` Ligar, não copiar. O Bastion guarda só uma referência à origem (qual programa, qual
  servidor, como chamá-lo). Nunca copia segredos, tokens, cabeçalhos de autorização ou sessões.
- `[DECIDED]` A configuração acontece numa conversa com um assistente que já vem com instruções
  para resolver esse problema, de forma genérica: Codex, outro app ou uma ferramenta corporativa
  que já libera e renova autenticações de vários MCPs.
- `[DECIDED]` O Codex é a primeira origem.
- `[DECIDED]` **Conexões é o lugar central** para ver e cuidar de tudo o que os agentes podem
  usar por MCP, em três grupos: o que está **ligado ao Bastion**, o que está **disponível nas
  origens** e ainda não foi ligado (com "ligar" por item e "ligar todos"), e o que foi
  **configurado direto no Bastion**. Decidido pelo owner em 13–14/12/2026.
- `[DECIDED]` Configurar um MCP direto no Bastion, com login próprio do servidor, é um caminho
  normal de cadastro, não só o plano B de quando ligar a uma origem não é possível.
- `[DECIDED]` Nenhum servidor MCP fica de fora por causa da forma como se conecta ou faz login. O
  cadastro direto cobre login no navegador, serviços que exigem um app criado pela pessoa, chave de
  acesso, servidor aberto e comando local. Decidido pelo owner em 14/12/2026, com o
  [plano aprovado](#decisão-do-owner). Uma exceção fica fora do alcance do Bastion, e ele a explica
  em vez de falhar em silêncio: o servidor que só aceita clientes aprovados pelo fornecedor. Os
  serviços que dependem do endereço HTTPS do Bastion conectam a partir da fase 02B, quando esse
  [endereço](#decisões-suposições-e-pontos-abertos) passa a existir. `[ASSUMED]` Algumas formas
  avançadas de servidores internos também ficam fora por enquanto, com a mesma explicação, até o
  owner confirmar (ver [Escopo e limites](#escopo-e-limites)).
- `[DECIDED]` Um **MCP interno ou caseiro** da pessoa conecta direto no Bastion, com OAuth e com as
  outras formas importantes. Pedido do owner em 14/12/2026. `[INFERRED]` É leitura desse pedido:
  quais são as outras formas, que o mesmo vale para um MCP mantido pela empresa da pessoa, e que
  ela diz como o servidor conecta quando o Bastion não descobre sozinho. O detalhe está na
  [fase própria](progression/mcp-interno-ou-caseiro.md).
- `[DECIDED]` Um **catálogo de serviços conhecidos**, de trabalho e pessoais, é atalho e não cerca:
  diz o que cada serviço exige e conduz a pessoa, e um servidor fora dele conecta pelo mesmo
  caminho, só com mais perguntas.
- `[DECIDED]` Valores secretos que a pessoa informa (chave, Client ID e secret) entram só por um
  campo seguro do app e ficam no armazenamento seguro do sistema. Não passam pela conversa nem
  chegam ao modelo.
- `[DECIDED]` Plugins e conectores de outros programas são tratados como origens: o Bastion lê os
  MCPs que eles trazem e liga ou cadastra cada um. Não instala nem executa o plugin.
- `[DECIDED]` Sem controle de acesso por agente nesta evolução. Toda conexão ligada fica disponível
  para todos os agentes. O controle fica para depois desta evolução, na
  [issue #23](https://github.com/luizbmendonca/openbot/issues/23).

## Tese e resultado pretendido

A pessoa já tem ferramentas autorizadas em outros programas, e em empresas é comum uma ferramenta
corporativa liberar e renovar o acesso a vários MCPs. Refazer cada conexão no Bastion é atrito e
multiplica credenciais. `[INFERRED]` Apontar para a origem reduz esse atrito, mantém o token fora
do Bastion e evita que a conexão quebre quando a origem renova as chaves. Um assistente
conversacional resolve a variedade de origens sem o Bastion precisar de uma tela específica para
cada programa.

**Primeiro marco.** A pessoa pede ao assistente um MCP que já está conectado ao Codex, confirma a
ligação, e um agente qualquer lê um documento sintético por ele, sem novo login.

## Experiência que muda

1. A pessoa abre **Conexões → Configurar** e cai numa conversa com o assistente de configuração.
2. Ela diz de onde quer trazer a ferramenta. O assistente procura a origem (a configuração ou a
   documentação do programa indicado) e explica o que encontrou.
3. Antes de salvar, mostra uma prévia: nome, origem, como o Bastion vai chegar até ela e quais
   ferramentas aparecem. Nenhum valor secreto aparece nem é guardado.
4. A pessoa confirma. A conexão aparece na lista de Conexões, com a origem visível, e passa a estar
   disponível para todos os agentes.
5. O Bastion testa uma leitura e só então mostra a conexão como **disponível**. Os outros estados
   são **precisa conectar na origem** e **indisponível**, cada um com o motivo.
6. Quando a origem não permite ligar, o assistente também oferece conectar o servidor direto (com o login
   do próprio servidor) ou explica a limitação.
7. A tela de Conexões mostra tudo num lugar só, em três grupos: **ligados ao Bastion**,
   **disponíveis nas origens** (cada um com "ligar", e "ligar todos" por origem) e **configurados
   direto no Bastion**. `[INFERRED]` A pessoa também vê, só para consulta, os MCPs configurados
   direto no Claude, que só os agentes Claude usam. Os servidores da configuração do Codex já
   aparecem em "disponíveis nas origens", então não se repetem aí.
8. A pessoa pode cadastrar um MCP direto no Bastion pelo mesmo assistente ou por um "adicionar" na
   tela, mesmo quando ele não vem de nenhuma origem. Ela escolhe um serviço no catálogo ou cola um
   endereço ou um comando.
   - Pelo catálogo, o Bastion já sabe o que o serviço exige e mostra isso antes de ela começar.
   - Por endereço, o Bastion consulta o servidor e descobre se basta o login no navegador, se o
     serviço exige um app criado por ela, se precisa de uma chave, ou se é aberto.
   - Quando o serviço exige um app próprio, o assistente mostra o passo a passo e ela informa
     Client ID e secret num campo seguro.
   - Um comando local só roda depois que ela revisa o comando, o pacote e a versão.
      - `[INFERRED]` Para um MCP interno ou caseiro, ela pode dizer como ele conecta: um ou mais
     cabeçalhos, login com um cliente criado por ela (o OAuth do pedido do owner), login informado
     à mão com escopos fixados, ou cabeçalho e login juntos. Um endereço sem criptografia vale na
     própria máquina; fora dela, só para servidor aberto, com aviso. O Bastion confia nos
     certificados em que o sistema já confia. Ela edita a conexão depois sem recriar.
   - Em todos os casos valem a prévia e a leitura de teste. `[INFERRED]` A prévia de um servidor
     direto destaca as ferramentas que escrevem ou apagam. Quando vários itens são propostos de uma
     vez, os de risco vêm desmarcados, como na fase 01.
9. Remover uma conexão do Bastion tira só a ligação. O acesso na origem continua como estava, e a
   pessoa vê essa diferença. Numa conexão direta, o Bastion apaga a credencial guardada e avisa que
   o acesso concedido no serviço pode precisar ser revogado lá.
10. Com o tempo, as conexões continuam cadastradas depois de reiniciar o app. Um login direto com
    prazo avisa antes de vencer e, vencido, pede só um novo login. Quando as ferramentas de um
    servidor mudam depois da prévia, a conexão pede nova revisão. Ferramentas de mesmo nome em
    conexões diferentes aparecem com a origem.

## Escopo e limites

Dentro: assistente de configuração conversacional, ligação por referência com Codex, com outros
programas, com plugins e com ferramentas corporativas, ligar um ou todos os MCPs de uma origem,
conexão direta como caminho normal de cadastro para qualquer tipo de servidor, inclusive um MCP
interno ou caseiro, o catálogo de serviços conhecidos mantidos pelo próprio serviço, o campo seguro
para valores secretos, a tela central de Conexões com os três
grupos e a consulta aos MCPs nativos do Claude, lista com origem e estado, e remover a ligação.

- `[EXCLUDED]` Servidores mantidos pela comunidade no catálogo (por exemplo para Spotify, Obsidian
  e apps da Apple). O owner tirou isso desta evolução em 14/12/2026 e pediu uma issue própria, a
  [issue #51](https://github.com/luizbmendonca/openbot/issues/51), com os riscos e a experiência proposta. A pessoa continua podendo colar o comando de qualquer
  servidor, pelo caminho do comando local, que mostra o comando, o pacote e a versão antes de
  rodar.

- `[INFERRED]` Os MCPs configurados direto no Claude aparecem só para consulta, como leitura do
  pedido do owner de "ver tudo num lugar só". O Bastion não os edita nem os desliga, e eles
  continuam disponíveis só para os agentes Claude, como na base. Os do Codex já estão em
  "disponíveis nas origens". A confirmar com o owner.

- `[EXCLUDED]` Controle de quais agentes ou tarefas usam cada ferramenta, retirada de concessão e
  aviso de envio externo por modelos locais. Fica para a
  [issue #23](https://github.com/luizbmendonca/openbot/issues/23), logo depois da fase 02B.
- `[EXCLUDED]` Confirmação de escritas e reconciliação de escritas incertas feitas por MCP. Também
  fica para a issue #23.
- `[EXCLUDED]` Conexões compartilhadas entre pessoas. Isso é da Parte 3.
- `[EXCLUDED]` Trazer para os agentes do Bastion as instruções e automações que um plugin carrega
  além dos MCPs. É outra mudança de produto.
- `[EXCLUDED]` Um app do Bastion já aprovado em cada serviço (Google, Slack, Figma), que dispensaria
  a pessoa de criar o dela. Depende de programas de aprovação dos fornecedores. O owner confirmou em
  14/12/2026 que fica para depois.
- `[ASSUMED]` Formas avançadas de servidores internos ficam fora por enquanto: acesso de máquina sem login no navegador, cabeçalho gerado por um comando, certificado que o sistema não conhece, certificado de cliente (mTLS) e login gerenciado pela empresa. Quando um
  servidor pede uma delas, o Bastion diz qual é. A confirmar com o owner, que pode puxar qualquer
  uma para a [fase do MCP interno](progression/mcp-interno-ou-caseiro.md#fora-desta-fase).
- `[EXCLUDED]` Copiar ou importar valores secretos, abrir sessão em nome da pessoa por dedução e
  alterar a configuração da origem sem pedido dela.

**Consequência aceita.** O invariante "A pessoa decide" do Prototype continua sendo a direção do
produto, mas esta evolução não o aplica às ferramentas MCP, assim como a base v0.1.11 também não
aplica. Uma ferramenta ligada que escreve em outro sistema pode ser usada por qualquer agente sem
confirmação. O owner aceitou isso para simplificar o lançamento. Com a conexão direta esse risco
cresce (mandar mensagem no Slack, pedir reembolso na Stripe). A aceitação de 13/12/2026 foi dada
antes da conexão direta, para as conexões ligadas pela origem. O que esta evolução faz é destacar
na prévia as ferramentas que escrevem, manter desmarcados os itens de risco quando vários são
propostos de uma vez e preferir o endereço só de leitura quando o serviço oferece. `[DECIDED]` O
owner confirmou em 14/12/2026 que a issue #23 vem logo depois da fase 02B. Ele pediu que ela tenha
também um modo de acesso total, em que a pessoa escolhe não ser perguntada a cada vez.

## Evidência e alternativas

- `[EVIDENCED]` O [Codex App Server](https://learn.chatgpt.com/docs/app-server) documenta
  `mcpServerStatus/list` (lista servidores, ferramentas e estado de autenticação),
  `mcpServer/tool/call` (chama uma ferramenta no servidor configurado de uma thread) e
  `mcpServer/oauth/login`. O reuso documentado vale para os servidores da configuração MCP do
  próprio Codex. Os conectores do ChatGPT são outra família (`app/*`).
- `[EVIDENCED]` O Claude Code documenta a [importação de configurações do Claude Desktop](https://code.claude.com/docs/en/mcp#import-mcp-servers-from-claude-desktop)
  (só macOS e WSL) e o uso de [conectores do claude.ai](https://code.claude.com/docs/en/mcp#use-mcp-servers-from-claudeai),
  que exigem login com conta claude.ai e são reautorizados no próprio claude.ai.
- `[EVIDENCED]` A especificação MCP vigente (2026-07-28) mantém os [transportes](https://modelcontextprotocol.io/specification/latest/basic/transports)
  `stdio` e Streamable HTTP e define [autorização OAuth 2.1](https://modelcontextprotocol.io/specification/latest/basic/authorization)
  só para HTTP. Um servidor `stdio` recebe credenciais do ambiente, o que permite a uma ferramenta
  local (por exemplo, um gateway corporativo) cuidar da autenticação.
- `[EVIDENCED]` Vários serviços corporativos comuns não aceitam registrar um cliente sozinho: a
  pessoa ou o admin cria um app e informa Client ID e secret. Vale para o
  [Google Workspace](https://developers.google.com/workspace/guides/configure-mcp-servers?hl=en),
  o [Slack](https://docs.slack.dev/ai/slack-mcp-server.md) e o
  [HubSpot](https://developers.hubspot.com/docs/apps/developer-platform/build-apps/integrate-with-the-remote-hubspot-mcp-server.md).
  [Notion](https://developers.notion.com/guides/mcp/build-mcp-client.md) e
  [Linear](https://linear.app/docs/mcp) aceitam o registro automático. A
  [Figma](https://developers.figma.com/docs/figma-mcp-server/remote-server-installation) só aceita
  clientes que ela aprovou. O levantamento completo, com o que ficou por conferir, está no
  [estudo do catálogo](studies/catalogo-de-servicos.md).
- `[EVIDENCED]` A documentação do [Claude Code](https://code.claude.com/docs/en/mcp.md) tem opções
  próprias para servidores internos: vários cabeçalhos, cabeçalho gerado por um comando, cliente OAuth informado com porta de
  retorno fixa, endereço do provedor de login informado à mão, escopos fixados e login atrás de um
  gateway. O MCP tem uma extensão oficial para
  [acesso de máquina](https://modelcontextprotocol.io/extensions/auth/oauth-client-credentials.md),
  ainda em rascunho. `[INFERRED]` A existência dessas opções sugere que são situações comuns em
  servidores internos; as páginas não dizem com que frequência. Detalhes no
  [estudo](studies/mcp-interno-ou-caseiro.md).
- `[INFERRED]` Uma ligação que funciona com uma origem não prova nada sobre as outras. Cada origem
  tem resultado próprio.
- Alternativa descartada: uma tela de importação com formulário para cada programa. Exige um
  formato por origem e não cobre ferramentas corporativas desconhecidas.

## Capacidades e interações

- Um assistente com instruções de configuração embutidas, que lê configurações e documentação da
  origem indicada sem alterá-las.
- Pedir à origem que faça a chamada (Codex App Server), ou chamar o servidor pelo endereço ou
  comando que a origem gerencia.
- Falar MCP pelos dois transportes, com fallback para servidores em revisões anteriores do
  protocolo.
- Guardar só referências e, na conexão direta, credenciais no armazenamento seguro do sistema.
- Descobrir, a partir de um endereço, o que o servidor exige para conectar.
- Conduzir o login no navegador e renová-lo, inclusive com um app informado pela pessoa.
- Um campo seguro fora da conversa para valores secretos.
- Aceitar a forma de conexão que a pessoa informa quando o servidor não a anuncia, em endereços
  locais e internos, e editar uma conexão direta sem recriar.
- Um catálogo de serviços conhecidos que acompanha o app e pode ser conferido contra os servidores.
- Ler os MCPs que plugins e outros programas trazem.

Direção técnica: [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).

## Decisões, suposições e pontos abertos

- `[ASSUMED]` A versão local do Codex expõe `mcpServerStatus/list` e `mcpServer/tool/call` para os
  servidores da configuração dele. Se não expuser, a [fase 01](progression/assistente-e-primeira-ligacao-codex.md)
  mostra a conexão como indisponível com o motivo, e a ligação direta fica para a
  [fase 02A](progression/qualquer-endereco-ou-comando.md).
- `[ASSUMED]` Uma ferramenta corporativa típica expõe seus MCPs por um endereço HTTP ou por um
  comando local que já cuida da autenticação. Se uma ferramenta não oferecer nenhum dos dois, o
  assistente explica a limitação.
- `[OPEN]` Se conectores do ChatGPT (`app/*`) e do claude.ai podem ser ligados. Depende do login e
  da conta e é verificado na fase 02C, origem por origem.
- `[DECIDED]` O Bastion tem um endereço HTTPS, `bastion.oddworks.space`, com duas páginas
  estáticas: a ficha pública do Bastion como cliente (alguns servidores, como o Home Assistant, só
  aceitam esse tipo de registro automático) e uma página de retorno para serviços que não aceitam
  retorno para o próprio computador. Decidido pelo owner em 14/12/2026, no domínio dele. Entra a
  partir da fase 02B. O registro de DNS é uma ação do owner. Esse endereço passa a ser a identidade
  do Bastion nesses serviços, e trocá-lo depois obriga as pessoas a refazer o login.
- `[OPEN]` Não está confirmado se o Google e o Slack aceitam retorno para o próprio computador. Se
  um deles não aceitar, conectá-lo usa a página de retorno do endereço acima.
- `[DECIDED]` A pessoa continua criando o próprio app nos serviços que exigem. Dos programas de
  aprovação, só a entrada na lista de espera da Figma acontece agora, e é uma ação do owner, fora
  do Development. Um app oficial do Bastion no Google e no Slack fica para depois. Decidido pelo
  owner em 14/12/2026.
- `[ASSUMED]` O levantamento de 14/12/2026 leu a documentação oficial da maior parte dos serviços,
  mas o Microsoft 365 veio de fonte secundária e alguns serviços vieram de uma lista comunitária. O
  catálogo só recebe um serviço depois de conferido na fonte oficial ou contra o próprio servidor.
- `[OPEN]` Qual ferramenta corporativa o owner usa primeiro. Não muda o desenho genérico.

## Decisão do owner

Em 14/12/2026, o owner perguntou se dava para conectar um MCP como o do Google direto pelo Bastion,
pediu um plano para ter uma lista dos MCPs comuns no trabalho e na vida pessoal, com o que cada um
exige, e para tratar também plugins e MCPs fora dessa lista. Ele aprovou o plano resultante ("esse
plano é o plano que eu quero") e pediu para seguir o fluxo. O plano traz: cliente MCP próprio,
catálogo como dados, descoberta automática para o que está fora dele, plugins como origens, a
divisão da fase 02 em 02A, 02B e 02C, e a primeira leva do catálogo (Google, Notion, GitHub, Linear,
Slack, Atlassian, Stripe, Zapier, Home Assistant e arquivos locais; Microsoft 365 depois de conferir
a documentação oficial; Home Assistant dependia do endereço HTTPS, então em aberto). O plano também
previne o login vencido sem aviso e a mudança de ferramentas depois da prévia.

O plano listou sete decisões com uma recomendação em cada. A aprovação cobre a direção, a divisão
das fases e a primeira leva. Ficaram a confirmar com o owner, então marcadas como `[OPEN]` ou `[ASSUMED]`: o endereço HTTPS do Bastion, a issue #23 logo depois da 02B, os programas de
aprovação de fornecedores e a entrada de servidores comunitários no catálogo.

Ainda em 14/12/2026, o owner respondeu a essas quatro. O endereço HTTPS fica em
`bastion.oddworks.space`. A issue #23 vem logo depois da 02B, com um modo de acesso total para quem
não quiser ser perguntado a cada vez. A pessoa continua criando o próprio app, e por ora só se pede
a entrada na lista de espera da Figma. Os servidores da comunidade saem desta evolução e vão para a
[issue #51](https://github.com/luizbmendonca/openbot/issues/51). No mesmo recado, ele pediu para liberar também um MCP dele, interno ou caseiro, com OAuth e
com as outras formas importantes. Isso virou a fase
[MCP interno ou caseiro](progression/mcp-interno-ou-caseiro.md). `[INFERRED]` O owner não disse onde
ela entra na ordem. O Product Lead propõe logo depois da 02A e antes da 02B, e passa para ela o
login com um cliente informado, que estava na 02B aprovada. A consequência é que o passo a passo do
Google, o pedido original, vem uma fase depois. O owner pode inverter.

Em 13–14/12/2026, depois de usar a fase 01, o owner pediu: trazer todos os MCPs de uma origem de
uma vez (entrou na fase 01 antes do merge), um lugar central para ver tudo o que os agentes podem
usar, e cadastrar MCPs direto no Bastion como caminho normal. Os dois últimos entraram nas fases 02
e 03 (a 02 foi depois dividida em 02A, 02B e 02C).

Em 13/12/2026, o owner disse que a Parte 2 está pronta para desenvolvimento. No mesmo dia,
simplificou a mudança: sem controle de acesso por agente (que virou a issue #23), configuração por
um assistente conversacional genérico, ligação à origem sem copiar nada, e início do
desenvolvimento em paralelo à Parte 1, com ajustes antes do merge se houver retrabalho.
