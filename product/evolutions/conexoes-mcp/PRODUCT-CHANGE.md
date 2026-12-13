---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "conexoes-mcp"
updated_at: "2026-12-13T20:00:00Z"
---

# Product Change — Conexões MCP de um operador

> **Leitura atual:** Uma pessoa que já conectou uma ferramenta em outro app, como o Codex, deve
> poder escolher essa conexão no Bastion e usá-la numa tarefa autorizada, sem fazer login de novo
> quando a autorização de origem basta. Ela vê qual conexão e qual conta farão a chamada, escolhe
> quais agentes podem usá-la e consegue retirar a permissão. O mesmo catálogo também aceita
> servidores MCP novos. Recomendação: seguir para o desenvolvimento, começando pelo catálogo e pela
> primeira leitura.

Migrado do [plano da Parte 2](https://github.com/luizbmendonca/openbot/blob/2942ba840/docs/evolucoes/conexoes-mcp/PLANO-MCP.md)
de 10/12/2026, sem mudança de escopo.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, sobre o OpenBot v0.1.11.
- `[EVIDENCED]` Na v0.1.11, o app inicia os runtimes locais de Codex e Claude. No Claude, registra
  servidores MCP internos e lê as configurações de usuário, projeto e local. No Codex, fornece
  ferramentas dinâmicas ao abrir ou retomar uma sessão. Fonte: inspeção do código
  ([adaptador Claude](https://github.com/luizbmendonca/openbot/blob/e9cae2ac7c83936a6e7d22c820e9d7ec0726d880/src/backend/claude-client.ts#L199-L220)).
  A execução dos conectores no fork ainda não foi verificada.
- `[EVIDENCED]` A base não tem um catálogo geral com servidores externos, ferramentas, conta
  efetiva, estado da conexão e concessão por agente.
- O login no provedor do modelo e o acesso ao serviço conectado por MCP são verificações
  diferentes, e continuam separados.
- Continuam valendo os invariantes do Prototype: a autorização é conferida no momento da ação, e
  cada ação lógica gera uma única entrega.

**Dependência declarada:** a evolução `operador-individual` (Parte 1). Esta mudança começa quando
a Parte 1 tiver um agente funcional e controle de ferramentas por tarefa (etapas 3 e 5 do
[plano da Parte 1](https://github.com/luizbmendonca/openbot/blob/7b76194c3/docs/evolucoes/operador-individual/PLANO-DE-EVOLUCAO.md#ordem-de-trabalho)).
A etapa 5 da Parte 1 delega a esta evolução o catálogo de MCPs, o reuso de conexões e a
autorização por servidor.

## Mandato da mudança

- `[DECIDED]` Reaproveitar conexões que a pessoa já autorizou em outro harness, mantendo a
  autenticação no harness de origem sempre que ele oferecer uma interface oficial para isso.
- `[DECIDED]` Nunca copiar segredos, cabeçalhos de autorização ou sessões de outro cliente.
- `[DECIDED]` O Codex App Server é o primeiro harness candidato ao reuso.
- `[DECIDED]` Vem depois da Parte 1 e antes da colaboração entre pessoas (Parte 3).

## Tese e resultado pretendido

A pessoa já tem ferramentas autorizadas em outros apps. Refazer cada conexão no Bastion é atrito e
multiplica credenciais. `[INFERRED]` Reusar a conexão de origem reduz esse atrito e mantém o token
fora do Bastion. Quando o reuso não for possível, uma conexão própria com autorização direta é a
alternativa.

**Primeiro marco.** A pessoa usa um MCP que já estava conectado ao Codex para ler um documento
sintético pelo Bastion, escolhe qual agente pode fazer a leitura e consegue retirar a permissão.

## Experiência que muda

| O que o outro harness oferece | O que a pessoa vê e faz no Bastion |
| --- | --- |
| Conexão autorizada e interface oficial para usá-la | Seleciona a origem e as ferramentas. O Bastion pede ao harness que faça a chamada, e a autenticação fica nele. |
| Arquivo ou exportação com a configuração do servidor | Vê uma prévia com nome, transporte e endereço público ou programa local. Só a configuração permitida é importada. Um comando local fica inativo até a pessoa revisar e habilitar. A conexão é concluída pelo método que o serviço suporta. |
| Conector disponível só dentro de outro app ou conta | O Bastion verifica se o runtime autorizado realmente o expõe. Se não, oferece conexão direta quando o serviço aceitar esse cliente; senão, mostra a limitação. |
| Servidor MCP novo | Cadastra um processo local ou um servidor remoto, vê as capacidades e as ferramentas. Quando o remoto exigir OAuth, usa o fluxo dele. |

- Cada conexão aparece num destes estados: **descoberta**, **precisa conectar**, **disponível para
  esta tarefa** ou **indisponível**.
- A pessoa vê qual conta fará a chamada. Se a origem não informar a conta, o Bastion mostra essa
  incerteza e permite confirmar a identidade com um recurso sintético conhecido.
- Uma ferramenta só é declarada utilizável depois de uma chamada consentida que devolve o resultado
  esperado na conta escolhida.
- A pessoa concede cada ferramenta por agente e por tarefa. Escritas pedem confirmação de destino e
  conteúdo conforme a política da tarefa.
- Desligar a conexão no Bastion é diferente de revogar o acesso no provedor de origem, e a pessoa
  vê a diferença.

## Escopo e limites

Dentro: catálogo de conexões, reuso via harness, importação de configuração, conexão direta,
concessão por agente e tarefa, uso por outros modelos e especialistas, desligar, revogar, escrita
confirmada e recuperação de chamadas incertas.

- `[EXCLUDED]` Conexões compartilhadas entre pessoas. Isso é da Parte 3.
- `[EXCLUDED]` Abrir sessão em nome da pessoa por dedução, ampliar permissões além do concedido ou
  importar valores secretos.

## Evidência e alternativas

- `[EVIDENCED]` A documentação do [Codex App Server](https://learn.chatgpt.com/docs/app-server)
  descreve listar servidores e o estado de autenticação por thread, e chamar uma ferramenta no
  servidor configurado daquela thread.
- `[EVIDENCED]` O Claude Code documenta a [importação de configurações do Claude Desktop](https://code.claude.com/docs/en/mcp#import-mcp-servers-from-claude-desktop)
  e o uso de [conectores do claude.ai](https://code.claude.com/docs/en/mcp#use-mcp-servers-from-claudeai).
  O método de login, os controles da organização e o tipo de conector alteram a disponibilidade.
- `[EVIDENCED]` O protocolo MCP define [transportes](https://modelcontextprotocol.io/specification/latest/basic/transports)
  `stdio` e Streamable HTTP e um fluxo de [autorização](https://modelcontextprotocol.io/specification/latest/basic/authorization).
- `[INFERRED]` Uma integração que funciona num harness não prova nada sobre os outros. Cada harness
  e servidor tem resultado próprio.

## Capacidades e interações

- Falar MCP pelos dois transportes e negociar capacidades.
- Pedir a um harness que faça uma chamada em nome do Bastion.
- Conferir permissões no host no momento da chamada, mesmo que o harness exponha mais ferramentas.
- Guardar credenciais de conexões diretas no armazenamento seguro da pessoa.

Direção técnica: [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).

## Decisões, suposições e pontos abertos

- `[ASSUMED]` A versão local do Codex expõe as capacidades de MCP do App Server descritas na
  documentação. Se não expuser, M2 cai para conexão direta ou para a limitação visível. Isso se
  confirma no início de M2.
- `[OPEN]` Quais harnesses, além de Codex e Claude, entram depois. Depende do uso no piloto.
- `[OPEN]` Como o modo local avisa que uma ferramenta enviará dados a um serviço externo. É decidido
  em M4.

## Decisão do owner

Em 13/12/2026, o owner disse que a Parte 2 está pronta para começar o desenvolvimento. O merge
desta definição na `main` é a aprovação (`proceed`), e a primeira fase fica pronta para
desenvolvimento.
