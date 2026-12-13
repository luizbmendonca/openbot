---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-13T20:00:00Z"
---

# Technical Direction — Conexões MCP de um operador

> **Direção em resumo:** um catálogo no host que trata cada conexão como uma origem identificável,
> com conta, estado e ferramentas. A chamada passa pelo host, que confere a concessão daquela
> tarefa na hora. Quando há uma interface oficial, quem autentica é o harness de origem; quando não
> há, a conexão é direta e as credenciais ficam no armazenamento seguro da pessoa. As escolhas
> concretas ficam com o Development.

## Leitura e autoridade

Leia o [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) e o [Product Prototype](../../PRODUCT-PROTOTYPE.md).
O Prototype define a base, o Product Change define a mudança, e este documento é só uma
recomendação. Nenhuma recomendação, estudo ou incerteza aqui bloqueia o desenvolvimento.

## Direções por capacidade

### Catálogo de conexões e origem

- **Necessidade:** a pessoa vê de onde vem cada ferramenta e qual conta ela usa.
- **Invariante:** duas ferramentas com o mesmo nome em servidores ou contas diferentes continuam
  distinguíveis.
- **Direção recomendada:** cada conexão tem um ID lógico estável que junta origem (harness,
  arquivo importado ou cadastro direto), servidor, transporte, conta conhecida ou incerta e estado.
  Uma ferramenta é identificada pelo par conexão + nome.
- **Por quê:** a escolha liga conta, ferramenta e servidor à operação. Sem isso, um nome repetido
  leva a chamada para a conta errada.
- **Fica com o Development:** o formato de armazenamento, a interface e a forma de listar.
- **Falha:** se a origem não informar a conta, o estado mostra "conta não confirmada" até um teste
  com recurso sintético.

### Reuso pelo harness de origem

- **Necessidade:** usar uma conexão já autorizada sem novo login.
- **Invariante:** o Bastion não recebe nem copia o token do serviço nessa modalidade.
- **Direção recomendada:** o host pede ao harness que liste os servidores, mostre o estado da
  autenticação e faça a chamada numa thread dedicada ao Bastion. Comece pelo Codex App Server e
  detecte os recursos da versão instalada antes de oferecer a opção.
- **Por quê:** a autenticação continua sob os controles do harness e da organização.
- **Fica com o Development:** como detectar a versão, o ciclo de vida da thread dedicada e o
  mapeamento de erros.
- **Falha:** uma versão incompatível ou uma conta vencida aparece com o estado correto. O Bastion
  não tenta contornar por outra via sem a escolha da pessoa.

### Importação de configuração e conexão direta

- **Necessidade:** aproveitar a configuração existente e conectar quando o reuso não existe.
- **Invariante:** valores secretos, cabeçalhos de autorização e sessões não são importados. Um
  comando local importado fica inativo até a pessoa habilitar.
- **Direção recomendada:** a importação gera uma prévia só com nome, transporte e endereço ou
  programa. A conexão direta usa `stdio` ou Streamable HTTP. O OAuth segue o fluxo do servidor, e as
  credenciais ficam no armazenamento seguro do sistema.
- **Fica com o Development:** os parsers de cada formato, o armazenamento seguro de cada plataforma
  e o fluxo de OAuth.
- **Falha:** se o fluxo de autorização falhar, a conexão fica em "precisa conectar", e a pessoa pode
  cancelar o cadastro ou a autorização.

### Concessão e verificação no momento da chamada

- **Necessidade:** cada agente usa só o que foi concedido para aquela tarefa.
- **Invariante:** a autorização é conferida no momento da ação (Prototype).
- **Direção recomendada:** toda chamada MCP passa por um ponto do host que confere identidade da
  pessoa, agente, ferramenta e tarefa antes de chamar. Isso vale para especialistas e para modelos
  locais quando o adaptador suportar ferramentas. O host registra cada chamada.
- **Por quê:** o harness de origem pode expor mais ferramentas do que a tarefa concedeu.
- **Fica com o Development:** o formato da concessão e onde fica o registro.
- **Falha:** quando uma tarefa local vai chamar uma ferramenta que envia dados para fora, a pessoa
  é avisada antes.

### Desligar, revogar, escrever e recuperar

- **Necessidade:** retirar acesso e não duplicar efeitos.
- **Invariante:** uma ação, uma entrega (Prototype).
- **Direção recomendada:** "desligar no Bastion" e "revogar no provedor" são ações diferentes, cada
  uma com seu efeito. Uma escrita leva um ID de operação. Se o serviço aceitou mas a resposta se
  perdeu, o host consulta o recibo quando houver ou marca o resultado como incerto para a pessoa
  decidir antes de repetir.
- **Fica com o Development:** como consultar o recibo em cada serviço.
- **Falha:** depois de desligar ou revogar, uma nova chamada é recusada, inclusive após reinício.

## Interação com a base

Os MCPs internos que a v0.1.11 já registra no Claude continuam funcionando. O catálogo novo trata
de servidores externos. A concessão por tarefa depende do controle de ferramentas por tarefa da
Parte 1 e o estende.

## Implicações para a Progression

O ID lógico da conexão e o ponto de verificação no host aparecem desde a primeira fase. As fases
seguintes reutilizam os dois.

## Estudos opcionais

- [Cenários de teste MCP01–MCP06](studies/cenarios-de-teste.md). **Leia quando:** for entregar
  qualquer fase, para escolher os cenários que demonstram o resultado.
