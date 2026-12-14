---
schema_version: "product-prototype/1"
product_id: "bastion"
product_name: "Bastion"
status: "ready"
owner_decision: "proceed"
updated_at: "2026-12-13T20:00:00Z"
---

# Product Prototype — Bastion

> **Leitura atual:** Bastion dá a uma pessoa a capacidade de agir como uma equipe, na vida e no
> trabalho. A pessoa escolhe o que quer fazer acontecer e monta uma equipe de agentes de IA que
> dividem as responsabilidades, seguem a forma de trabalhar que ela ensina e trazem de volta o que
> precisa da sua atenção. O produto parte do OpenBot v0.1.11, um app desktop local já publicado, e
> evolui por pacotes independentes: primeiro uma pessoa com seus agentes, depois as ferramentas que
> ela já conectou em outros apps e, por último, várias pessoas trabalhando juntas.

## Mandato do produto

A postura é top-down. O owner já decidiu o propósito, o nome, a base de código e a ordem das
evoluções. Este documento consolida essas decisões. As fontes são o
[propósito do Bastion](../docs/PRODUCT-PURPOSE.md), a [identidade visual](../docs/brand/bastion/README.md)
e os planos das evoluções.

- `[DECIDED]` O propósito é "dar a uma pessoa a capacidade de agir como uma equipe, na vida e no
  trabalho", com os três desejos descritos abaixo. Aprovado pelo owner em 13/12/2026 (PR #9).
- `[DECIDED]` O nome do produto é **Bastion**. A logo oficial é a Mesa com o B estilizado da
  Planta (PR #9). Os avatares dos agentes seguem a coleção aprovada (PR #13).
- `[DECIDED]` A base de código é o OpenBot v0.1.11 (`e9cae2a`), a última versão publicada sob a
  licença Apache 2.0. Nada da história posterior, sob PolyForm Noncommercial, entra no produto.
  Decidido pelo owner em 13/12/2026.
- `[DECIDED]` O uso individual vem antes. As conexões com ferramentas de outros apps vêm depois do
  uso individual, e a colaboração entre pessoas vem por último. Em 13/12/2026 o owner decidiu que o
  desenvolvimento das conexões MCP pode começar em paralelo ao uso individual.
- O Product Lead pode recomendar como expressar cada evolução, mas não muda esses pontos sem uma
  decisão explícita do owner.

## Tese do produto e resultado pretendido

**Para quem.** Uma pessoa que já usa assistentes de IA e quer delegar trabalho de verdade, na casa e
no trabalho, sem perder o controle do que é decidido em seu nome. O primeiro piloto é o próprio
owner, num Mac, usando Codex e Claude. `[EVIDENCED]` pelo histórico do piloto da Parte 1.

**O que a pessoa quer.** O propósito descreve três desejos:

- **"Quero tirar coisa da cabeça."** Delegar o acompanhamento do que se repete, como compromissos,
  renovações e pendências, e receber cada coisa na hora certa.
- **"Quero tirar mais ideias do papel."** Dar os primeiros passos em projetos adiados: pesquisar,
  comparar opções, preparar um plano e adiantar parte da execução.
- **"Quero que as coisas funcionem do meu jeito."** Montar a equipe, distribuir responsabilidades e
  ensinar como cada trabalho deve ser feito. A pessoa define o que os agentes resolvem sozinhos, o
  que precisa da sua revisão e quais decisões ficam com ela.

**Promessa.** A equipe assume parte do trabalho cotidiano, ajuda a colocar ideias em prática e
preserva o poder de decisão de quem a montou. À medida que a pessoa distribui responsabilidades e
ajusta a forma de trabalhar, a equipe fica mais útil para os objetivos dela.

**Por que pode funcionar.** `[INFERRED]` Assistentes de conversa única esquecem decisões, não
dividem trabalho e não provam o que fizeram. O Bastion aposta em agentes persistentes, em memória
com fonte e vigência, em delegação com evidência e em autorização conferida no momento da ação.

**Horizonte de aprendizado.** `[OPEN]` Ainda não há evidência de mercado além do uso do owner. O
sinal útil no curto prazo é o owner conseguir manter uma tarefa longa com a decisão correta depois
de compactar, reiniciar ou trocar de modelo, e delegar uma pesquisa recebendo achados com fontes.

## Experiência pretendida

1. A pessoa instala o Bastion no computador e conversa com um agente principal. Os dados de
   trabalho ficam no computador dela.
2. Ela cria agentes com papéis, instruções e ferramentas próprias, ou deixa o agente principal abrir
   um auxiliar temporário para uma tarefa pontual.
3. Ela ensina decisões ("o teto do projeto agora é R$ 35 mil") e procedimentos ("em revisões de
   compra, confira a cotação e a aprovação vigente"). O Bastion guarda cada decisão com fonte,
   escopo e vigência, e ela pode corrigir ou esquecer qualquer uma.
4. Ela volta à mesma conversa dias depois, ou depois de trocar de modelo, e o agente retoma com a
   decisão vigente e mostra de onde ela veio.
5. Antes de uma ação externa, como enviar, publicar ou comprar, o Bastion confere a autorização
   vigente para aquela tarefa. Cada ação lógica gera uma única entrega com recibo. Se o resultado
   ficar incerto, a pessoa decide antes de qualquer repetição.
6. Rotinas e eventos disparam trabalho sem a pessoa presente, e o que precisa dela volta como
   pendência.

## Base entregue

`[EVIDENCED]` O OpenBot v0.1.11 já entrega um app desktop local para macOS 12+ (Apple Silicon) e
Windows 10+ (x64) com: agentes persistentes sobre threads independentes de Codex ou Claude, cada um
com seu workspace; monitoramento de contexto com compactação automática; filas de mensagens com
pausa, retomada e cancelamento persistentes; mensagens, respostas e arquivos entre agentes; um
navegador embutido que os agentes controlam; e exportação de diagnóstico sem dados privados. Não há
backend em nuvem, sistema de contas nem telemetria. Fonte: o `README.md` desta base.

`[EVIDENCED]` A base é uma prévia de desenvolvimento: os agentes rodam com `danger-full-access` e
sem confirmação por ação depois do consentimento inicial.

## Escopo e limites

O produto completo cobre uma pessoa com sua equipe de agentes e, depois, uma equipe de pessoas
compartilhando agentes, canais e aprovações. Cada parte evolui como um pacote independente em
`product/evolutions/`:

| Evolução | O que muda | Situação |
| --- | --- | --- |
| `operador-individual` (Parte 1) | Uma pessoa, modelos locais, autorizações com prazo e recibo, pesquisa delegada, rotinas, novos provedores e distribuição do app. A memória da conversa é a do provedor. | [Definição](evolutions/operador-individual/PRODUCT-CHANGE.md) em PR. O piloto fica preservado na linha `codex/operador-individual` e entra na `main` em fases. A memória própria é a [issue #27](https://github.com/luizbmendonca/openbot/issues/27). |
| `aprendizado-de-skills` (Etapa 2A) | O Bastion reconhece um procedimento ensinado, propõe uma skill e a reaplica em tarefas novas. | Definição em PR. Depende da Parte 1. |
| `conexoes-mcp` (Parte 2) | Um assistente de configuração liga ao Bastion conexões MCP que a pessoa já autorizou em outros apps ou numa ferramenta corporativa, sem copiar credenciais, e cadastra servidores novos. | Fase 01 entregue (PR #25). As próximas fases estão no [mapa](evolutions/conexoes-mcp/PRODUCT-PROGRESSION.md). Sem dependência. |
| `colaboracao-multipessoa` (Parte 3) | Uma segunda pessoa entra no mesmo trabalho com identidade e autoridade próprias. | Definição em PR. Depende das Partes 1 e 2. |

- `[EXCLUDED]` Hospedagem de dados de trabalho em nuvem do Bastion. Conversas, arquivos e dados da
  equipe ficam no computador ou no host que a pessoa controla.
- `[EXCLUDED]` Código, recursos e textos do OpenBot posteriores à v0.1.11. Eles estão sob licença
  não comercial.
- `[EXCLUDED]` O nome "OpenBot" como marca do produto. A licença Apache não concede a marca.

## Invariantes do produto

Estes pontos valem para todas as evoluções:

- **A pessoa decide.** Um agente só age dentro do que foi autorizado para aquela tarefa, e a
  autorização é conferida no momento da ação, não só no início.
- **Uma ação, uma entrega.** Reinício, reenvio ou retorno tardio não duplicam um efeito externo. Um
  resultado incerto é reconciliado antes de repetir.
- **Decisões com fonte e vigência.** Uma decisão lembrada aponta para a mensagem de origem e deixa
  de valer quando é corrigida, vence ou é esquecida.
- **Dados locais.** O trabalho fica no computador ou no host da pessoa. Provedores de modelo, páginas
  visitadas e ferramentas conectadas usam a rede só para o que a tarefa pede.
- **Agentes não são reiniciados para simplificar.** Um agente mantém workspace, conversa e identidade
  ao trocar de provedor ou reiniciar o app.

`[DECIDED]` Exceção decidida pelo owner em 13/12/2026: na evolução `conexoes-mcp`, as ferramentas MCP
ligadas ficam disponíveis para todos os agentes, sem autorização por tarefa, confirmação de escrita
nem reconciliação de escrita incerta. Esse controle é o desejo da
[issue #23](https://github.com/luizbmendonca/openbot/issues/23).

## Evidência e alternativas

`[EVIDENCED]` O piloto da Parte 1 já mediu a retomada de decisões corrigidas com Codex, Ollama e LM
Studio. Também comparou três estratégias de memória por conversa. Os resultados estão em
`docs/evolucoes/operador-individual/` na linha do operador.

`[OPEN]` Não houve pesquisa de mercado sobre o Bastion como produto para outras pessoas. Isso não
bloqueia as evoluções atuais, que atendem o owner. Antes de distribuir para outras pessoas, o menor
passo útil é uma pesquisa com o especialista de evidência sobre alternativas, como assistentes com
memória e plataformas de agentes.

## Capacidades que sustentam o produto

- Rodar vários provedores de modelo pelo mesmo contrato, incluindo modelos locais, sem perder a
  identidade da conversa.
- Guardar e recuperar decisões com fonte, escopo e vigência, em vez de depender só do histórico do
  modelo.
- Isolar o trabalho de um auxiliar e devolver só a síntese e as referências.
- Conferir permissões e recibos no host, independentemente do que o modelo pede.

`[OPEN]` A direção técnica raiz ainda não existe. Cada evolução traz a sua, em seu pacote.

## Decisão do owner

O owner aprovou o propósito, o nome e a marca (PRs #9 e #13) e a base v0.1.11 em 13/12/2026. Este
documento consolida essas decisões sem acrescentar escopo novo. O merge desta definição na `main` é
a decisão `proceed`. Revisão de fechamento: `NON_INDEPENDENT_CLOSURE_CHECK`, feita pelo Product
Lead na migração. Existe risco de viés de confirmação, mitigado pelo fato de o conteúdo vir de
decisões já registradas pelo owner.
