---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-14T14:35:00Z"
---

# Technical Direction — Conexões MCP de um operador

> **Direção em resumo:** um assistente de configuração, que é um agente com instruções e
> ferramentas fixas, encontra a origem e propõe uma **referência**. O Bastion guarda só essa
> referência: qual origem, qual servidor e como chamá-lo. A chamada passa pela origem (Codex App
> Server) ou vai ao endereço ou comando que a origem gerencia. Assim, login e renovação de chaves
> ficam na origem. Na **conexão direta**, o próprio Bastion fala MCP com o servidor, descobre o que
> ele exige, conduz o login e guarda a credencial no armazenamento seguro do sistema. As duas formas
> chegam aos agentes pelo mesmo canal. As escolhas concretas ficam com o Development.

## Leitura e autoridade

Leia o [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) e o [Product Prototype](../../PRODUCT-PROTOTYPE.md).
O Prototype define a base, o Product Change define a mudança, e este documento é só uma
recomendação. Nenhuma recomendação, estudo ou incerteza aqui bloqueia o desenvolvimento.

## Direções por capacidade

### Assistente de configuração

- **Necessidade:** a pessoa diz em linguagem natural de onde quer trazer um MCP, e o Bastion
  resolve, para qualquer origem.
- **Invariante:** o assistente não altera a configuração da origem, não mostra valores secretos e
  não salva nada sem a confirmação da pessoa.
- **Direção recomendada:** um agente do Bastion com instruções embutidas de configuração (o que é
  uma origem, como achar a configuração e a documentação dela, como propor uma referência) e um
  conjunto pequeno de ferramentas: ler arquivos de configuração conhecidos, ler documentação,
  consultar a origem (por exemplo `mcpServerStatus/list` no Codex), propor uma conexão e testar uma
  leitura. Valores secretos são mascarados antes de chegarem ao modelo e ao histórico da conversa (isso é
  comportamento da fase 01, não só recomendação). Salvar é uma
  ação da interface, depois da prévia.
- **Por quê:** um formulário por programa não cobre ferramentas corporativas desconhecidas. As
  instruções embutidas dão o direcional mesmo quando a origem é genérica.
- **Fica com o Development:** qual runtime executa o assistente, o texto das instruções, quais
  arquivos ele pode ler e a forma da prévia.
- **Falha:** se o assistente não encontrar a origem, ele diz o que procurou e onde, e nada é salvo.

### Ligar pela origem

- **Necessidade:** usar uma conexão já autorizada sem novo login e sem quebrar quando a origem
  renovar as chaves.
- **Invariante:** o Bastion não recebe, copia nem guarda o token do serviço. Guarda só a referência.
- **Direção recomendada:** três formas de referência, na ordem de preferência:
  1. **Pela origem:** o host pede ao Codex App Server (`mcpServer/tool/call` no contexto de uma
     thread) que faça a chamada. Detecte os recursos da versão instalada antes de oferecer.
  2. **Pelo endereço ou comando da origem:** quando uma ferramenta (como um gateway corporativo)
     expõe um endereço HTTP local ou um comando `stdio` que já cuida da autenticação, o Bastion
     chama esse endereço ou roda esse comando. A ferramenta renova as permissões sozinha.
  3. **Pela configuração da origem:** quando o servidor é definido num arquivo da origem, o Bastion
     guarda o caminho e o nome da entrada e lê a definição a cada uso, em vez de copiá-la. Só vale
     quando a definição não tem valores secretos (tokens, cabeçalhos ou variáveis com credenciais).
     Caso contrário, a chamada tem que ser feita pela origem.
- **Por quê:** a autenticação continua sob os controles da origem e da empresa, e uma renovação na
  origem não exige reconfigurar o Bastion.
- **Fica com o Development:** como detectar a versão do Codex, o ciclo de vida da thread usada nas
  chamadas, o mapeamento de erros e como representar cada tipo de referência.
- **Falha:** origem incompatível ou login vencido aparecem como estado com motivo. O Bastion não
  tenta contornar por outra via sem a escolha da pessoa.

### Conexão direta

- **Necessidade:** conectar qualquer servidor direto no Bastion, como caminho normal de cadastro ou
  quando nenhuma origem permite ligar.
- **Invariantes:** valores secretos de outros programas não são importados. Um valor secreto que a
  pessoa informa não passa pela conversa nem chega ao modelo. Cada credencial só é enviada ao
  servidor para o qual foi emitida.
- **Direção recomendada — um cliente MCP no host:** `stdio` e Streamable HTTP, com a forma antiga
  (SSE) como reserva para servidores que ainda a usam. Versão e capacidades por requisição, com
  fallback para servidores que ainda usam `initialize`. A biblioteca oficial
  `@modelcontextprotocol/sdk` cobre os transportes e o fluxo de autorização do cliente.
- **Direção recomendada — descobrir o tipo antes de perguntar:** dado um endereço, uma sonda chama o
  servidor sem credencial. Resposta normal: servidor aberto. `401`: ler o *Protected Resource
  Metadata* e os metadados do servidor de autorização. Se ele aceita registro automático, é login
  direto. Se não, o serviço exige um cliente informado pela pessoa. Sem metadados de autorização,
  oferecer chave de acesso num cabeçalho. A sonda só segue endereços HTTPS públicos, salvo quando a
  própria pessoa digitou um endereço local.
- **Direção recomendada — login:** o OAuth 2.1 do servidor com PKCE, parâmetro `resource`,
  conferência do emissor e retorno num endereço local do próprio app. Ordem de registro do cliente:
  **cliente informado pela pessoa** (Client ID e secret), depois Client ID Metadata Document, e
  Dynamic Client Registration só como fallback. O cliente informado é obrigatório para Google,
  Slack e HubSpot, que não têm registro automático. O Microsoft 365 parece seguir o mesmo caminho
  (fonte secundária, a conferir). A sonda nem sempre distingue "exige app próprio" de "só aceita
  clientes aprovados"; nesse caso a mensagem diz as duas possibilidades. Renovação automática e serializada
  por conexão; alguns serviços trocam o token de renovação a cada uso. Falha na renovação vira
  "precisa conectar".
- **Direção recomendada — MCP interno ou caseiro:** a forma que a pessoa informa vale mais do que
  a sonda. Guardar por conexão uma lista de cabeçalhos com nome e valor, e não um só. No login com
  cliente informado, o secret é opcional (cliente público) e a URL de retorno usa uma porta fixa,
  porque os provedores conferem essa URL letra por letra. Aceitar o endereço dos metadados do
  provedor de login informado à mão e escopos fixados pela pessoa. Quando há cabeçalhos e login,
  mandar os cabeçalhos, menos o `Authorization`, também nas chamadas de login para o mesmo endereço
  do servidor. Não fazer login nem mandar valor secreto por endereço sem criptografia fora da
  própria máquina. Certificados: usar os que o sistema já confia e nunca desligar a verificação.
  Acesso de máquina, cabeçalho gerado por comando e certificado desconhecido ficam fora por
  enquanto. Se entrarem: a extensão oficial de acesso de máquina recomenda a chave privada em vez
  do secret; o comando que gera cabeçalhos roda ao conectar, com tempo limite, e de novo uma vez
  quando o servidor responde `401` ou `403`; e a confiança num certificado desconhecido vale só
  para aquela conexão.
- **Direção recomendada — valores secretos:** um campo do próprio app, fora da conversa, que grava
  direto no armazenamento seguro do sistema (o cofre que já guarda a credencial do Gmail). Onde o
  sistema não tem cofre real, recusar.
- **Direção recomendada — comando local:** mostrar comando, pacote, versão e variáveis pedidas
  antes de rodar. Fixar a versão. Passar valores secretos como variáveis de ambiente vindas do
  cofre. Encerrar o processo junto com a conexão.
- **Por quê:** os tipos mudam só na forma de obter a credencial. Um cliente e uma sonda cobrem
  todos, e os agentes não mudam, porque já chamam as conexões por um canal único que o host
  despacha.
- **Fica com o Development:** a forma do retorno local, o desenho do campo seguro, como a sonda e o
  cliente se dividem, o armazenamento seguro de cada plataforma, e como a pessoa informa e edita a
  forma de conexão de um MCP interno.
- **Decisão do owner:** o Bastion usa `bastion.oddworks.space` para a ficha pública do cliente
  (Client ID Metadata Document) e para uma página de retorno, a partir da fase 02B. São dois
  arquivos estáticos. A recomendação é hospedá-los no GitHub Pages, num repositório público
  pequeno. Antes disso, servidores que só aceitam esse registro e serviços que não aceitam retorno
  local aparecem com a limitação explicada.
- **Falha:** se a autorização falhar, a conexão fica em "precisa conectar", e a pessoa pode
  cancelar. Servidor que só aceita clientes aprovados pelo fornecedor: explicar e não salvar.

### Catálogo de serviços

- **Necessidade:** a pessoa escolhe um serviço conhecido e sabe, antes de começar, o que ele vai
  exigir.
- **Invariante:** o catálogo é atalho. Um servidor fora dele conecta pelo mesmo caminho da conexão
  direta.
- **Direção recomendada:** um arquivo de dados que acompanha o app, sem código por serviço. Cada
  entrada guarda nome, grupo (trabalho ou pessoal), quem mantém o servidor, endereço ou comando
  com versão fixada, tipo de conexão, o guia do app próprio (link
  do painel, passos, URL de retorno, escopos), endereço só de leitura quando existe, o que vem
  desmarcado por risco, exigências que a pessoa não resolve sozinha (admin, plano, conta de
  trabalho), prazo de validade do login, e fonte com data da última conferência.
- **Direção recomendada — manutenção:** curadoria manual a partir do
  [estudo do catálogo](studies/catalogo-de-servicos.md). Uma rotina de conferência roda a sonda em
  cada endereço e aponta quando o tipo de login mudou ou o servidor saiu do ar. O registro oficial
  de MCPs pode alimentar a busca de servidores fora do catálogo, sempre tratados como não
  conferidos.
- **Fora por decisão do owner:** nesta evolução o catálogo só traz servidores mantidos pelo próprio
  serviço. Os da comunidade ficam para a [issue #51](https://github.com/luizbmendonca/openbot/issues/51).
- **Fica com o Development:** o formato do arquivo, onde a rotina de conferência roda e como o
  catálogo é atualizado entre versões do app.
- **Falha:** uma entrada desatualizada cai no caminho da sonda, que é a fonte da verdade na hora de
  conectar.

### Plugins e outros programas como origem

- **Necessidade:** aproveitar os MCPs que a pessoa já tem em plugins e em outros programas.
- **Invariante:** o Bastion não instala nem executa o plugin, não altera a configuração do outro
  programa e não copia valores secretos de lá.
- **Direção recomendada:** um leitor por formato conhecido de lista de servidores (plugins do Codex
  e do Claude Code, configuração do Claude Desktop e de editores). Para cada servidor encontrado:
  se a origem já o mantém logado e permite a chamada, ligar pela origem. Se a entrada não tem
  segredo, referenciar a definição. Se tem segredo ou ainda não tem login, oferecer a conexão
  direta com o endereço e o tipo de login que a entrada declara.
- **Fica com o Development:** quais formatos ler primeiro e como detectar que um plugin mudou.
- **Falha:** formato desconhecido cai no assistente, que procura a documentação do programa.

### Lista de conexões e origem

- **Necessidade:** a pessoa vê num lugar só de onde vem cada ferramenta e em que estado ela está:
  o que está ligado, o que está disponível nas origens e ainda não foi ligado, o que foi
  configurado direto no Bastion e, só para consulta, os MCPs configurados direto no Claude.
- **Direção recomendada para o grupo "disponíveis nas origens":** reaproveitar a mesma consulta
  que o assistente usa (por exemplo `mcpServerStatus/list` no Codex, com um item por app quando o
  servidor agrupa vários) e os mesmos critérios da fase 01: internos da origem não são oferecidos,
  apps de risco vêm desmarcados em "ligar todos", e o Bastion escolhe a leitura de teste. Ligar pela
  tela e ligar pelo assistente produzem a mesma conexão.
- **Direção recomendada para a consulta dos MCPs nativos do Claude:** ler a lista que o runtime
  Claude já expõe (`settingSources`) sem gravar nada nem mostrar valores secretos. Os servidores
  da configuração do Codex aparecem só uma vez, em "disponíveis nas origens".
- **Invariante:** duas ferramentas com o mesmo nome em origens diferentes continuam distinguíveis.
- **Direção recomendada:** cada conexão tem um ID estável que junta origem, servidor, forma de
  referência e estado. Uma ferramenta é identificada pelo par conexão + nome. Toda conexão ligada é
  oferecida a todos os agentes. Como o Codex fixa as ferramentas dinâmicas ao abrir ou retomar uma
  thread, uma conexão nova pode só aparecer para um agente na próxima thread ou retomada.
- **Fica com o Development:** o armazenamento, a interface e como oferecer as ferramentas aos dois
  runtimes.
- **Falha:** depois de remover a ligação, uma nova chamada por ela é recusada, inclusive após
  reinício.

## Interação com a base

Os MCPs internos que a v0.1.11 registra no Claude, e os MCPs que a pessoa configurou direto no
Claude ou no Codex, continuam funcionando como hoje. O controle de acesso por agente ou tarefa
fica fora desta evolução ([issue #23](https://github.com/luizbmendonca/openbot/issues/23)). Toda
ferramenta dinâmica já chega ao host como uma chamada despachada por ele, que é o ponto natural para
esse controle no futuro.

## Implicações para a Progression

O assistente, a referência à origem e o ID estável da conexão aparecem desde a fase 01. As fases
seguintes reutilizam os três.

## Estudos opcionais

- [Cenários de teste MCP01–MCP06](studies/cenarios-de-teste.md). **Leia quando:** for entregar
  qualquer fase, para escolher os cenários que demonstram o resultado.
- [Como cadastrar um MCP direto](studies/conexao-direta.md). **Leia quando:** for entregar a fase 02A, a 02A2 ou a 02B, para o fluxo de login, o caso Google e as opções descartadas.
- [Catálogo de serviços e o que cada um exige](studies/catalogo-de-servicos.md). **Leia quando:**
  for entregar a fase 02B ou acrescentar um serviço ao catálogo.
- [O que um MCP interno ou caseiro precisa para conectar](studies/mcp-interno-ou-caseiro.md).
  **Leia quando:** for entregar a fase 02A2.
