---
schema_version: "product-progression/1"
product_id: "bastion"
status: "ready_for_development"
updated_at: "2026-12-14T14:20:00Z"
---

# Product Progression — Conexões MCP de um operador

> **Próximo alvo:** [Qualquer endereço ou comando, direto no Bastion](progression/qualquer-endereco-ou-comando.md) (fase 02A)
>
> Em 14/12/2026 o owner aprovou o plano de conectar qualquer MCP direto pelo Bastion e pediu para
> seguir o fluxo. A fase 02 foi dividida em 02A, 02B e 02C, e a 02A é o alvo: linha e fase 02A
> `ready_for_development`. A fase 01 continua `delivered`. A linha estava `ready_for_deploy`; este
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
| 02A | [Qualquer endereço ou comando, direto no Bastion](progression/qualquer-endereco-ou-comando.md) | A pessoa cola um endereço ou um comando e o Bastion descobre o que o servidor exige: login no navegador, chave num campo seguro, nada, ou um comando local confirmado. A conexão aparece em "configurados direto" e qualquer agente a usa. | ready_for_development |
| 02B | [Serviços com app próprio e catálogo de serviços conhecidos](progression/servicos-com-app-proprio-e-catalogo.md) | A pessoa escolhe um serviço num catálogo e é conduzida até a conexão, inclusive nos serviços que exigem um app criado por ela, como Google e Slack. | planned |
| 02C | [Qualquer origem, inclusive ferramenta corporativa e plugins](progression/qualquer-origem-e-ferramenta-corporativa.md) | Conexões vira o lugar central com três grupos. A pessoa liga um ou todos os MCPs de outro programa, de um plugin ou de uma ferramenta corporativa. | planned |
| 03 | [Conexões que se mantêm](progression/conexoes-que-se-mantem.md) | As conexões sobrevivem ao reinício, avisam quando um login vai vencer ou precisa ser refeito, ferramentas de mesmo nome mostram a origem, a pessoa remove uma ligação sem mexer na origem e vê, só para consulta, os MCPs configurados direto no Claude. | planned |

## Cobertura da mudança

| Resultado da mudança | Status | Fase(s) |
| --- | --- | --- |
| Assistente conversacional de configuração com instruções embutidas | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02A](progression/qualquer-endereco-ou-comando.md), [02B](progression/servicos-com-app-proprio-e-catalogo.md), [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Ligar à origem sem copiar segredos, com a origem renovando as permissões | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md), [02C](progression/qualquer-origem-e-ferramenta-corporativa.md) |
| Codex como primeira origem | DECIDED | [01](progression/assistente-e-primeira-ligacao-codex.md) |
| Conexão direta como caminho normal de cadastro | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md), [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Qualquer MCP conecta: login direto, chave de acesso, servidor aberto e comando local | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) |
| O Bastion descobre sozinho o que um servidor fora do catálogo exige | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md), [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Valores secretos só por campo seguro, guardados no armazenamento seguro do sistema | DECIDED | [02A](progression/qualquer-endereco-ou-comando.md) |
| Serviços que exigem app criado pela pessoa, com passo a passo | DECIDED | [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Catálogo de serviços conhecidos, de trabalho e pessoais | DECIDED | [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Servidores comunitários no catálogo, com aviso | ASSUMED | [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
| Página de retorno e ficha pública do Bastion num endereço HTTPS | OPEN | [02B](progression/servicos-com-app-proprio-e-catalogo.md) |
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
| Instruções e automações de plugins nos agentes do Bastion | EXCLUDED | fora — outra mudança de produto |
| Conexões compartilhadas entre pessoas | EXCLUDED | fora — Parte 3 |

## Ordem e interações

- A fase 01 entrega o ciclo completo com uma origem só (Codex). A 02A entrega sozinha o "conectar
  direto" para os servidores que não exigem app próprio e deixa prontos o login, o campo seguro e o
  grupo "configurados direto", de que as fases seguintes dependem. A 02B acrescenta os serviços com
  app próprio, entre eles o Google, e o catálogo. A 02C transforma
  Conexões no lugar central e generaliza a ligação para outras origens e plugins. A 03 cuida do que
  acontece com o tempo.
- Ajuste de 14/12/2026 (manhã): o owner pediu a tela central e o cadastro direto como caminho
  normal. As fases 02 e 03 foram ampliadas.
- Ajuste de 14/12/2026 (plano aprovado): a fase 02 foi dividida em três porque, com catálogo, chave
  de acesso e plugins, ela deixava de ser pequena e testável. O conteúdo da antiga fase 02 está
  todo coberto por 02A, 02B e 02C. O brief da 02C mantém o arquivo da antiga fase 02.
- `[ASSUMED]` Com conexão direta, um agente passa a poder escrever em serviços como Slack e Stripe.
  O plano recomenda tratar o controle por agente e a confirmação de escrita logo depois da 02B. A
  confirmar com o owner. Isso continua fora desta evolução e entra como evolução própria a partir da
  [issue #23](https://github.com/luizbmendonca/openbot/issues/23). A
  [issue #37](https://github.com/luizbmendonca/openbot/issues/37) trata o mesmo cuidado para
  workflows.
- A 02A é a maior das fases novas: quatro formas de conectar, campo seguro e o grupo novo. Ela fica
  inteira porque as quatro formas usam o mesmo caminho e só juntas entregam "colar qualquer
  endereço ou comando". O Development a entrega em incrementos internos.
- Sem dependência de outra evolução. Usa os agentes que o Bastion já entrega e pode correr em
  paralelo à Parte 1.
