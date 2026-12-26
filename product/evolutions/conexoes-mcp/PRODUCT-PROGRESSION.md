---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_deploy"
updated_at: "2026-12-26T11:10:00Z"
---

# Product Progression — Conexões MCP de um operador

> **Próximo alvo:** [Conexões que se mantêm](progression/conexoes-que-se-mantem.md) (fase 03)
>
> Entre 19 e 26/12/2026 a fase 02B foi entregue: testes automatizados, validação independente com revalidação e o exercício no Mac do owner passaram (catálogo com exigências antes de começar, explicação da Figma, passo a passo do Google até o formulário de login com provedor e escopo de leitura preenchidos, Home Assistant explicando que a página pública ainda não responde, arquivos locais salvos com leitura de teste, e Linear pelo endereço só de leitura, Atlassian v2, Stripe e Slack chegando ao login certo nos servidores reais). Ficam com o owner, sem bloquear a entrega: o login real no Google com o app dele, o Slack com um app interno e o DNS e a publicação de `bastion.oddworks.space`. Em 19/12/2026 o owner confirmou que nesta versão cada pessoa cria o próprio app; o app oficial do Bastion fica para quando produtizar ([issue #68](https://github.com/luizbmendonca/openbot/issues/68)). Linha `ready_for_deploy`, fase 02B `delivered`.
>
> Em 19/12/2026 o owner pediu para continuar conexões. As fases 01, 02A, 02A2 e 02C continuam `delivered`; o Development começou a fase 02B: linha e fase 02B `in_development`.
>
> Em 16/12/2026 o owner pediu para juntar a 02A2 e a 02C no mesmo PR. Entre 16 e 19/12/2026 as duas fases foram entregues: testes automatizados, validação independente de cada parte e o exercício no Mac do owner passaram (14 passos: servidor aberto, dois cabeçalhos e edição sem recriar, login com cliente próprio e URL de retorno fixa, provedor digitado à mão com escopo fixo, cabeçalho com login, recusa em http de rede local, leitura por agentes Codex e Claude, reinício do app, três grupos, "Link all" do Codex, busca em outros programas, ligação por referência que pausa quando o comando muda, entrada com segredo indo para o cadastro direto e conector do claude.ai explicado). Os três problemas achados no exercício foram corrigidos e conferidos de novo no Mac. Linha `ready_for_deploy`, fases 02A2 e 02C `delivered`. O próximo alvo na ordem decidida é a 02B.
>
> Em 15/12/2026, com a 02A2 implementada, validada e aguardando o exercício no Mac do owner, o Development começou a 02C a pedido do owner: fase 02C `in_development`; a 02A2 continua `in_development` até o exercício.
>
> Em 15/12/2026 o owner pediu para começar a próxima fase na ordem planejada. A fase 02A continua `delivered`; o Development começou a fase 02A2: linha e fase 02A2 `in_development`.
>
> Em 14/12/2026 o owner aprovou o plano de conectar qualquer MCP direto pelo Bastion e pediu para
> seguir o fluxo. Em 14/12/2026 o Development começou a fase 02A: linha e fase 02A `in_development`. Em 14/12/2026 a fase 02A foi entregue: testes automatizados, validação independente e o exercício no Mac do owner passaram (servidor local de arquivos por comando confirmado, Notion por login no navegador, GitHub por token no campo seguro depois da explicação de que ele não aceita registro automático, leituras por um agente Claude e um Codex, e as três conexões e o login mantidos depois de reiniciar). Linha `ready_for_deploy`, fase 02A `delivered`. A fase 02 foi dividida em 02A, 02B e 02C, e a 02A é o alvo (na época, linha e fase 02A
> `ready_for_development`). A fase 01 continua `delivered`. A linha estava `ready_for_deploy`; este
> mapa não registra se a fase 01 já foi para produção.
>
> Em 13/12/2026 o owner disse que a Parte 2 está pronta para desenvolvimento e pediu para começar
> já, em paralelo à Parte 1. A linha e a primeira fase ficaram `ready_for_development`; em 13/12/2026 o Development começou a fase 01 (linha e fase `in_development`). Em 13/12/2026 a fase 01 foi entregue: testes automatizados, validação independente e o exercício MCP04 na máquina do owner (Codex 0.171 logado, Google Drive real, agentes Codex e Claude) passaram. Linha `ready_for_deploy`, fase 01 `delivered`. Ainda em 13/12/2026, antes do merge, o owner incluiu na fase 01 "trazer todos os MCPs do Codex de uma vez"; linha e fase voltaram para `in_development`. Em 14/12/2026 o "trazer todos" passou no Mac do owner (15 conexões, 14 disponíveis); apps de finanças e controle da conta vêm desmarcados e os servidores internos do Codex não são oferecidos. Linha `ready_for_deploy`, fase 01 `delivered`. Uma tarefa de Development executa uma fase por vez. As outras evoluções têm lifecycle e alvo próprios.

## Base da mudança

Este mapa cobre só a mudança descrita em [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md), sobre o
[Product Prototype](../../PRODUCT-PROTOTYPE.md) e o OpenBot v0.1.11. A direção técnica local está
em [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md). Ele não remapeia o produto que não muda.

## Mapa completo das fases

| Ordem | Fase | O que fica usável e testável | Estado |
| --- | --- | --- | --- |
| 01 | [Assistente de configuração e primeira ligação com o Codex](progression/assistente-e-primeira-ligacao-codex.md) | A pessoa pede numa conversa um MCP que já está no Codex, confirma a prévia, e qualquer agente lê um documento sintético por ele, sem novo login e sem nada copiado. Também traz todos os MCPs do Codex de uma vez, numa prévia única. | delivered |
| 02A | [Qualquer endereço ou comando, direto no Bastion](progression/qualquer-endereco-ou-comando.md) | A pessoa cola um endereço ou um comando e o Bastion descobre o que o servidor exige: login no navegador, chave num campo seguro, nada, ou um comando local confirmado. A conexão aparece em "configurados direto" e qualquer agente a usa. | delivered |
| 02A2 | [MCP interno ou caseiro](progression/mcp-interno-ou-caseiro.md) | A pessoa conecta um MCP que ela mesma fez, na própria máquina, na rede interna ou atrás de um login que ela controla, dizendo ela mesma como ele conecta: cabeçalhos, login com um cliente dela ou login informado à mão. | delivered |
| 02B | [Serviços com app próprio e catálogo de serviços conhecidos](progression/servicos-com-app-proprio-e-catalogo.md) | A pessoa escolhe um serviço num catálogo e é conduzida até a conexão, inclusive nos serviços que exigem um app criado por ela, como Google e Slack. | delivered |
| 02C | [Qualquer origem, inclusive ferramenta corporativa e plugins](progression/qualquer-origem-e-ferramenta-corporativa.md) | Conexões vira o lugar central com três grupos. A pessoa liga um ou todos os MCPs de outro programa, de um plugin ou de uma ferramenta corporativa. | delivered |
| 03 | [Conexões que se mantêm](progression/conexoes-que-se-mantem.md) | As conexões sobrevivem ao reinício, avisam quando um login vai vencer ou precisa ser refeito, ferramentas de mesmo nome mostram a origem, a pessoa remove uma ligação sem mexer na origem e vê, só para consulta, os MCPs configurados direto no Claude. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Assistente conversacional de configuração com instruções embutidas | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02A](progression/qualquer-endereco-ou-comando.md), [02A2](progression/mcp-interno-ou-caseiro.md), [02B](progression/servicos-com-app-proprio-e-catalogo.md), [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Ligar à origem sem copiar segredos, com a origem renovando as permissões | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Codex como primeira origem | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) |
| Conexão direta como caminho normal de cadastro | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md), [02A2](progression/mcp-interno-ou-caseiro.md), [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Qualquer MCP conecta: login direto, chave de acesso, servidor aberto e comando local | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) |
| O Bastion descobre sozinho o que um servidor fora do catálogo exige | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md), [02A2](progression/mcp-interno-ou-caseiro.md) |
| MCP interno ou caseiro da pessoa conecta, com OAuth e as outras formas importantes | DECIDED | [02A2](progression/mcp-interno-ou-caseiro.md) |
| Login com um cliente criado pela pessoa (o OAuth do pedido do owner) | DECIDED | [02A2](progression/mcp-interno-ou-caseiro.md) |
| A pessoa diz como o servidor conecta: vários cabeçalhos, login informado à mão com escopos, cabeçalho e login juntos, regra para endereço sem criptografia e certificados do sistema | INFERRED | [02A2](progression/mcp-interno-ou-caseiro.md) |
| Editar uma conexão direta sem recriar | INFERRED | [02A2](progression/mcp-interno-ou-caseiro.md) |
| Valores secretos só por campo seguro, guardados no armazenamento seguro do sistema | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) |
| Serviços que exigem app criado pela pessoa, com passo a passo | DECIDED | [02A2](progression/mcp-interno-ou-caseiro.md) (login com um cliente informado), [02B](progression/servicos-com-app-proprio-e-catalogo.md) (passo a passo por serviço) |
| Catálogo de serviços conhecidos, de trabalho e pessoais | DECIDED | [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Servidores comunitários no catálogo, com aviso | EXCLUDED | fora — [issue #51](https://github.com/luizbmendonca/openbot/issues/51) |
| Página de retorno e ficha pública do Bastion em `bastion.oddworks.space` | DECIDED | [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Prévia de um servidor direto destaca as ferramentas que escrevem ou apagam | INFERRED | [02A](progression/qualquer-endereco-ou-comando.md) |
| Conexões continuam cadastradas depois de reiniciar o app | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) (conexão direta), [03](progression/conexoes-que-se-mantem.md) (estado e novo teste) |
| Origem genérica: outro app ou ferramenta corporativa | DECIDED | [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Plugins de outros programas como origem dos MCPs que trazem | DECIDED | [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Tela central de Conexões com ligados, disponíveis nas origens e configurados direto | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) (grupo "configurados direto"), [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) (os três grupos) |
| Ligar todos os MCPs de uma origem de uma vez | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) (Codex), [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) (outras origens e pela tela) |
| Conectores do ChatGPT e do claude.ai | OPEN | [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Consulta aos MCPs configurados direto no Claude na mesma tela | INFERRED | [03](progression/conexoes-que-se-mantem.md) |
| Prévia antes de salvar e teste de leitura antes de "disponível" | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02A](progression/qualquer-endereco-ou-comando.md) |
| Estados disponível, precisa conectar e indisponível, com motivo | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02A](progression/qualquer-endereco-ou-comando.md), [03](progression/conexoes-que-se-mantem.md) |
| Aviso antes de um login direto vencer e nova revisão quando as ferramentas mudam | DECIDED | [03](progression/conexoes-que-se-mantem.md) |
| Todas as conexões disponíveis para todos os agentes | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) |
| Ferramentas de mesmo nome distinguíveis pela origem | DECIDED | [03](progression/conexoes-que-se-mantem.md) |
| Remover a ligação sem revogar na origem | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) (conexão direta), [03](progression/conexoes-que-se-mantem.md) (ligação pela origem) |
| Controle por agente e tarefa, escrita confirmada e reconciliação | EXCLUDED | fora — [issue #23](https://github.com/luizbmendonca/openbot/issues/23) |
| App oficial do Bastion já aprovado em cada serviço | EXCLUDED | fora — depende dos fornecedores, fica para depois |
| Formas avançadas de servidores internos: acesso de máquina, cabeçalho gerado por comando, certificado desconhecido ou de cliente, login gerenciado pela empresa | ASSUMED | fora por enquanto, a confirmar com o owner |
| Instruções e automações de plugins nos agentes do Bastion | EXCLUDED | fora — outra mudança de produto |
| Conexões compartilhadas entre pessoas | EXCLUDED | fora — Parte 3 |

## Ordem e interações

- A fase 01 entrega o ciclo completo com uma origem só (Codex). A 02A entrega sozinha o "conectar
  direto" para os servidores que não exigem app próprio e deixa prontos o login, o campo seguro e o
  grupo "configurados direto", de que as fases seguintes dependem. A 02A2 acrescenta o que um MCP
  interno ou caseiro precisa, inclusive o login com um cliente informado pela pessoa. A 02B
  reaproveita esse login e acrescenta o passo a passo dos serviços com app próprio, entre eles o
  Google, e o catálogo. A 02C transforma
  Conexões no lugar central e generaliza a ligação para outras origens e plugins. A 03 cuida do que
  acontece com o tempo.
- Ajuste de 14/12/2026 (manhã): o owner pediu a tela central e o cadastro direto como caminho
  normal. As fases 02 e 03 foram ampliadas.
- Ajuste de 14/12/2026 (plano aprovado): a fase 02 foi dividida em três porque, com catálogo, chave
  de acesso e plugins, ela deixava de ser pequena e testável. O conteúdo da antiga fase 02 está
  todo coberto por 02A, 02B e 02C. O brief da 02C mantém o arquivo da antiga fase 02.
- Ajuste de 14/12/2026 (respostas do owner): entrou a fase 02A2, MCP interno ou caseiro, logo
  depois da 02A. `[DECIDED]` O owner escolheu em 14/12/2026 a posição antes da 02B, porque o
  login com um cliente informado é a base do passo a passo da 02B. Com isso, esse login saiu da 02B
  e foi para a 02A2, e o passo a passo do Google vem uma fase depois. Os servidores da
  comunidade saíram do catálogo e foram para a [issue #51](https://github.com/luizbmendonca/openbot/issues/51). O brief da 02A não mudou.
- Ajuste de 15/12/2026: `[DECIDED]` o owner pediu que a 02C (outras fontes) venha logo depois da
  02A2, antes da 02B. A ordem de entrega passa a ser 02A2, 02C, 02B, 03. Enquanto a 02B não chega,
  a 02C oferece como alternativa o cadastro direto das fases 02A e 02A2, sem o catálogo.
- `[DECIDED]` Com conexão direta, um agente passa a poder escrever em serviços como Slack e Stripe.
  O owner confirmou em 14/12/2026 que o controle por agente e a confirmação de escrita vêm logo
  depois da 02B, com um modo de acesso total para quem não quiser ser perguntado a cada vez. Isso continua fora desta evolução. `[INFERRED]` Entra como evolução própria a partir da
  [issue #23](https://github.com/luizbmendonca/openbot/issues/23). A
  [issue #37](https://github.com/luizbmendonca/openbot/issues/37) trata o mesmo cuidado para
  workflows.
- A 02A é a maior das fases novas: quatro formas de conectar, campo seguro e o grupo novo. Ela fica
  inteira porque as quatro formas usam o mesmo caminho e só juntas entregam "colar qualquer
  endereço ou comando". O Development a entrega em incrementos internos.
- Sem dependência de outra evolução. Usa os agentes que o Bastion já entrega e pode correr em
  paralelo à Parte 1.
