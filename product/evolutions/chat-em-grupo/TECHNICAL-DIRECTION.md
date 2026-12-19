---
schema_version: "technical-direction/1"
product_id: "bastion"
execution_policy: "advisory_non_blocking"
updated_at: "2026-12-19T13:00:00Z"
---

# Technical Direction — Chat em grupo de agentes

Recomendação, não decisão. O desenvolvimento pode escolher outro caminho se o código mostrar um
melhor, desde que o resultado de produto do [PRODUCT-CHANGE.md](PRODUCT-CHANGE.md) se mantenha.
Vale o Product Prototype, depois o Product Change, depois este documento. Nada aqui bloqueia uma
fase.

Estudo de apoio: [DESENHO.md](studies/DESENHO.md). `read_when`: ao planejar a fase 01 ou 02, para
os caminhos de código conferidos na versão 0.4.0, os registros propostos e os casos de teste.

## O grupo é um dono de conversa próprio

- Recomendação: um serviço de grupo no processo principal, com histórico próprio, que reaproveita
  a lista de mensagens e o compositor da tela de conversa. Não enviar o grupo pela caixa de
  mensagens entre agentes (`mailbox-store.ts`): ela deduplica por agente, perderia duas subthreads
  do mesmo executor e espalharia as respostas em filas separadas.
- Se Threads soltas introduzir um tipo de dono de conversa (agente ou thread), o grupo pode ser um
  terceiro tipo na mesma lista. Invariante: um grupo nunca aparece em seletores de agentes, de
  pesquisa delegada, de destinatários ou de etapas.
- Ordem: cada grupo tem uma sequência própria e uma escrita serializada por vez. O horário descreve
  o evento; a sequência fixa a ordem. Isso evita a instabilidade de ordenação observada nos testes
  da base.

## Participação, origem e trecho

- Uma participação tem id próprio no grupo e aponta para uma origem tipada: agente por `botId`,
  conversa de agente pelo dono lógico, thread solta pelo id da thread, pesquisa por `run.id`,
  etapa por `session.id` (tentativa). A chave do convite é grupo + tipo + id de origem; repetir o
  convite abre revisão, não duplica. Menção resolve pelo id da participação, não pelo nome.
- O trecho compartilhado é versionado e guarda de onde veio. Uma atualização cria nova versão
  ligada à anterior; a fala que usou a versão antiga continua apontando para ela.
- O processo principal resolve a origem e monta a prévia; a interface só envia ids e seleções.
  Deixar fora texto parcial, eventos internos e retornos brutos de ferramentas. Para pesquisa,
  recalcular os achados com fonte e as revogações; para etapa, usar o resultado da tentativa
  escolhida. Nunca levar o pedido inteiro da pesquisa ou da etapa.

## Fala só de texto

- `[INFERRED]` O caminho mais curto é extrair a geração avulsa que hoje existe para o assistente de
  configuração (`agent-setup-drafter.ts`) e para `AgentService`, com um contrato de resposta do
  grupo: texto, id da fala citada, próximo participante sugerido ou "passo a vez".
- Invariante: a fala sai sem ferramentas, conexões, memória privada, arquivos ou instruções do
  ambiente além do trecho. As sessões de pesquisa e de workflow hoje herdam ferramentas, então uma
  sessão nova não basta. Testar por provedor; se não for possível garantir, a voz fica indisponível
  nesse provedor, com aviso.
- Material de colegas e trechos importados entram como dados com origem, não como instruções. Um
  nome dentro de um trecho nunca dispara outra fala.

## Rodada, intervenção e falha

- Uma rodada tem pergunta, participantes elegíveis, limite de falas (N + 2 por padrão), limite de
  tempo e de consumo, e só uma chamada habilitada a publicar por vez. Preferir quem recebeu
  pergunta sem resposta e quem ainda não falou; impedir autochamada e repetição sem informação nova.
- Intervir, pausar, mudar participantes ou trechos aumenta uma "geração de controle". Antes de
  publicar, validar grupo, geração, participante e chamada; um retorno obsoleto é descartado (o
  consumo continua contado). Cancelar só a chamada do grupo, nunca o interrupt do agente, que
  pausaria a conversa individual.
- Falha mostra "não respondeu" com pular ou tentar de novo; silêncio não conta como acordo. Após
  reiniciar, a rodada volta pausada, e um resultado com gravação incerta é reconciliado pelo id
  antes de outra tentativa.

## Dados locais

Estado local versionado, com gravação atômica, incluído na compatibilidade e cópia de perfil
(`profile-compat.ts`). Diagnósticos guardam só metadados, sem texto de conversa, prompts ou
caminhos privados.

## Implicações para a progressão

A fase 01 concentra o risco técnico (fala só de texto, rodada e intervenção, ordem e recuperação).
A fase 02 acrescenta resolução de origens de subthread e versões de trecho. A fase 03 usa as
versões para o resumo com fonte. A fase 04 reaproveita a rodada com revelação simultânea.
