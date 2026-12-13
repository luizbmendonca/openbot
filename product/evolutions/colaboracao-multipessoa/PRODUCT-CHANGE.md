---
schema_version: "product-change/1"
product_id: "bastion"
evolution_id: "colaboracao-multipessoa"
updated_at: "2026-12-13T20:00:00Z"
---

# Product Change — Bastion para várias pessoas

> **Leitura atual:** Esta mudança começa quando uma segunda pessoa precisa acessar o mesmo trabalho
> com identidade e autoridade próprias. O caso de referência: Ana prepara um relatório com seus
> agentes e Bruno revisa. Os dois precisam saber qual versão está em análise, quem decide sobre o
> envio e quem pode ler o material de origem. O primeiro marco é Ana e Bruno concluírem juntos uma
> entrega rastreável. Recomendação: manter como proposta até existir um fluxo real do piloto com
> duas pessoas.

Migrado do [plano da Parte 3](https://github.com/luizbmendonca/openbot/blob/1d55d1d59/docs/evolucoes/colaboracao-multipessoa/PLANO-MULTIPESSOA.md)
de 10/12/2026, sem mudança de escopo.

## Base e o que não muda

- Base: o [Product Prototype](../../PRODUCT-PROTOTYPE.md) do Bastion, sobre o OpenBot v0.1.11.
- `[EVIDENCED]` A v0.1.11 é de uma pessoa só: não tem contas, equipes nem convites.
- O uso individual continua como está. Uma pessoa sozinha não precisa de equipe para usar o Bastion.
- Os invariantes do Prototype continuam valendo, agora por pessoa: cada uma só age dentro da sua
  autoridade, e a autorização é conferida no momento da ação.

**Dependências declaradas:**

- `operador-individual` (Parte 1): um operador com vários agentes, provedores, conectores e rotinas.
- `conexoes-mcp` (Parte 2): ferramentas autorizadas por pessoa.
- A publicação de habilidades (fase 09) depende de `aprendizado-de-skills`.

## Mandato da mudança

- `[DECIDED]` Vem depois das Partes 1 e 2.
- `[DECIDED]` Cada pessoa usa sua própria sessão e aparece como autora das próprias ações.
- `[DECIDED]` O primeiro piloto usa duas sessões independentes, com identidades de teste distintas,
  conectadas ao mesmo host em ambiente controlado.
- `[DECIDED]` A decisão de iniciar depende de um fluxo do piloto que precise de pelo menos duas
  pessoas e de alguém responsável por definir participantes, acesso ao histórico e autoridade para
  aprovar.

## Tese e resultado pretendido

`[INFERRED]` O propósito "agir como uma equipe" cresce quando a pessoa precisa de outra pessoa para
revisar ou aprovar. Sem identidade e autoridade por pessoa, compartilhar o trabalho apaga quem
preparou, quem aprovou e quem podia ver o quê. O uso desse primeiro fluxo orienta qual canal
externo ou dispositivo merece o próximo incremento.

## Experiência que muda

**Primeira entrega compartilhada:**

- **Convite:** quem é responsável pela equipe convida uma pessoa pelo nome. Um convite cancelado já
  não permite entrar.
- **Canal:** Ana cria um canal interno, escolhe participantes humanos e agentes e compartilha um
  relatório. Ao incluir alguém, o canal informa qual histórico fica visível. Conversas diretas e
  documentos privados continuam visíveis só para seus destinatários.
- **Revisão:** o relatório passa de preparação para revisão. Cada etapa tem um responsável, e a
  aprovação identifica arquivo, versão e destino. Se o arquivo ou o destino mudar, a nova versão
  volta para revisão.
- **Revogação:** o responsável retira uma pessoa do canal ou da equipe. O host reaplica o acesso nas
  sessões abertas, nos links de arquivo e nas ações pendentes, inclusive de agentes em execução. O
  histórico preserva a autoria das ações anteriores.

**Expansão conforme o piloto:**

- Delegação e memória compartilhadas entre pessoas, com autor, fonte, escopo e correções.
- Um host da equipe que conserva fila, rotinas e aprovações com o notebook de Ana desligado,
  primeiro com um segundo desktop pela rede interna ou VPN e depois com um cliente web.
- Um primeiro conector com várias pessoas, escolhido entre os serviços que a equipe já usa (Slack,
  Discord, Telegram, WhatsApp ou e-mail), respeitando destinatários, visibilidade e poder de
  aprovação.
- Revisão pelo telefone, primeiro pela web móvel.
- Publicação de uma habilidade num catálogo interno, com autoria e versão, sem expor as conversas e
  os arquivos usados para criá-la.

## Escopo e limites

- `[EXCLUDED]` Arquivos já baixados por alguém antes da revogação. Eles ficam sob a política da
  empresa, fora do alcance do host.
- `[EXCLUDED]` Apps de telefone dedicados nesta evolução. A web móvel vem primeiro, e o piloto
  orienta se apps são necessários.

## Evidência e alternativas

- `[EVIDENCED]` A revisão `a6fe240` do OpenBot (Apache 2.0, posterior à v0.1.11) tem membros e
  conversas diretas entre duas pessoas
  ([contratos de equipe](https://github.com/luizbmendonca/openbot/blob/a6fe240209e58ffe5a5fc749d61f306a7218c326/packages/contracts/src/ipc-team-host.ts),
  [mensagens diretas](https://github.com/luizbmendonca/openbot/blob/a6fe240209e58ffe5a5fc749d61f306a7218c326/src/backend/team-chat-store.ts)).
  Esse código pode ser avaliado e adotado em partes, porque também está sob Apache 2.0.
- `[OPEN]` Autorizações por canal, resumos derivados e consultas em nome de outra pessoa não estão
  em nenhuma das duas revisões e precisam ser feitos aqui.

## Capacidades e interações

- Identidade por pessoa e sessão própria em cada cliente.
- Audiência conferida no host antes de preparar contexto ou efetivar um envio.
- Versão, responsável e destino ligados a cada aprovação.
- Um host que continua rodando sem o computador de quem criou a tarefa.

Direção técnica: [TECHNICAL-DIRECTION.md](TECHNICAL-DIRECTION.md).

## Decisões, suposições e pontos abertos

- `[ASSUMED]` Ana e Bruno são identidades sintéticas de teste. Contas reais entram só em ensaios
  autorizados pela pessoa.
- `[OPEN]` Qual conector externo vem primeiro. Depende do serviço que a equipe do piloto já usa.
- `[OPEN]` Se a revisão pelo telefone precisa de app dedicado. Depende do uso da web móvel.

## Decisão do owner

Em 13/12/2026, o owner disse que esta parte ainda é proposta. O merge desta definição na `main`
será a aprovação (`proceed`). Até lá, a PR fica aberta.
