---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "conexoes-mcp"
updated_at: "2026-12-14T01:45:00Z"
---

# Product Change — Conexões MCP de um operador

> **Leitura atual:** A pessoa abre "Conexões", diz numa conversa de onde quer trazer uma
> ferramenta ("pega o MCP do Notion que já está no Codex", "usa o gateway da minha empresa") e um
> assistente de configuração encontra essa origem, mostra o que vai ligar e, com a confirmação
> dela, cria uma conexão que **aponta para a origem** em vez de copiar credenciais. Quem renova o
> login e as permissões continua sendo a origem. Todos os agentes podem usar as conexões ligadas.
> Conexões é o lugar central: mostra o que está ligado, o que está disponível nas origens para
> ligar (um ou todos) e o que foi cadastrado direto no Bastion, que é um caminho normal de cadastro.
> A fase 01 (Codex, um ou todos) está entregue; a próxima é a fase 02.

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
- `[DECIDED]` Sem controle de acesso por agente nesta evolução. Toda conexão ligada fica disponível
  para todos os agentes. O controle fica registrado como desejo futuro na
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
8. A pessoa pode cadastrar um MCP direto no Bastion pelo mesmo assistente, mesmo quando ele não
   vem de nenhuma origem.
9. Remover uma conexão do Bastion tira só a ligação. O acesso na origem continua como estava, e a
   pessoa vê essa diferença.

## Escopo e limites

Dentro: assistente de configuração conversacional, ligação por referência com Codex, com outros
programas e com ferramentas corporativas, ligar um ou todos os MCPs de uma origem, conexão direta
como caminho normal de cadastro, a tela central de Conexões com os três grupos e a consulta aos
MCPs nativos do Claude, lista com origem e estado, e remover a ligação.

- `[INFERRED]` Os MCPs configurados direto no Claude aparecem só para consulta, como leitura do
  pedido do owner de "ver tudo num lugar só". O Bastion não os edita nem os desliga, e eles
  continuam disponíveis só para os agentes Claude, como na base. Os do Codex já estão em
  "disponíveis nas origens". A confirmar com o owner.

- `[EXCLUDED]` Controle de quais agentes ou tarefas usam cada ferramenta, retirada de concessão e
  aviso de envio externo por modelos locais. Desejo futuro na
  [issue #23](https://github.com/luizbmendonca/openbot/issues/23).
- `[EXCLUDED]` Confirmação de escritas e reconciliação de escritas incertas feitas por MCP. Também
  fica para a issue #23.
- `[EXCLUDED]` Conexões compartilhadas entre pessoas. Isso é da Parte 3.
- `[EXCLUDED]` Copiar ou importar valores secretos, abrir sessão em nome da pessoa por dedução e
  alterar a configuração da origem sem pedido dela.

**Consequência aceita.** O invariante "A pessoa decide" do Prototype continua sendo a direção do
produto, mas esta evolução não o aplica às ferramentas MCP, assim como a base v0.1.11 também não
aplica. Uma ferramenta ligada que escreve em outro sistema pode ser usada por qualquer agente sem
confirmação. O owner aceitou isso para simplificar o lançamento.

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

Direção técnica: [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).

## Decisões, suposições e pontos abertos

- `[ASSUMED]` A versão local do Codex expõe `mcpServerStatus/list` e `mcpServer/tool/call` para os
  servidores da configuração dele. Se não expuser, a [fase 01](progression/assistente-e-primeira-ligacao-codex.md)
  mostra a conexão como indisponível com o motivo, e a ligação direta fica para a
  [fase 02](progression/qualquer-origem-e-ferramenta-corporativa.md).
- `[ASSUMED]` Uma ferramenta corporativa típica expõe seus MCPs por um endereço HTTP ou por um
  comando local que já cuida da autenticação. Se uma ferramenta não oferecer nenhum dos dois, o
  assistente explica a limitação.
- `[OPEN]` Se conectores do ChatGPT (`app/*`) e do claude.ai podem ser ligados. Depende do login e
  da conta e é verificado na fase 02, origem por origem.
- `[OPEN]` Qual ferramenta corporativa o owner usa primeiro. Não muda o desenho genérico.

## Decisão do owner

Em 13–14/12/2026, depois de usar a fase 01, o owner pediu: trazer todos os MCPs de uma origem de
uma vez (entrou na fase 01 antes do merge), um lugar central para ver tudo o que os agentes podem
usar, e cadastrar MCPs direto no Bastion como caminho normal. Os dois últimos entram nas fases 02 e
03.

Em 13/12/2026, o owner disse que a Parte 2 está pronta para desenvolvimento. No mesmo dia,
simplificou a mudança: sem controle de acesso por agente (que virou a issue #23), configuração por
um assistente conversacional genérico, ligação à origem sem copiar nada, e início do
desenvolvimento em paralelo à Parte 1, com ajustes antes do merge se houver retrabalho.
