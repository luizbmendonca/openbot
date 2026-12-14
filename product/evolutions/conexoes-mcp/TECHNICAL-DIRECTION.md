---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-14T01:45:00Z"
---

# Technical Direction — Conexões MCP de um operador

> **Direção em resumo:** um assistente de configuração, que é um agente com instruções e
> ferramentas fixas, encontra a origem e propõe uma **referência**. O Bastion guarda só essa
> referência: qual origem, qual servidor e como chamá-lo. A chamada passa pela origem (Codex App
> Server) ou vai ao endereço ou comando que a origem gerencia. Assim, login e renovação de chaves
> ficam na origem. As escolhas concretas ficam com o Development.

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

- **Necessidade:** conectar um servidor direto no Bastion, como caminho normal de cadastro ou
  quando nenhuma origem permite ligar.
- **Invariante:** valores secretos de outros programas não são importados.
- **Direção recomendada:** `stdio` ou Streamable HTTP. Para HTTP, o OAuth 2.1 do servidor, com
  registro de cliente por Client ID Metadata Documents e Dynamic Client Registration só como
  fallback. Credenciais no armazenamento seguro do sistema. Versão e capacidades por requisição,
  com fallback para servidores que ainda usam `initialize`.
- **Fica com o Development:** o fluxo de OAuth e o armazenamento seguro de cada plataforma.
- **Falha:** se a autorização falhar, a conexão fica em "precisa conectar", e a pessoa pode
  cancelar.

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
