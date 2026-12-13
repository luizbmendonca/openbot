# Parte 3 · Cenários de teste para várias pessoas

> **Leia quando:** for entregar uma fase desta evolução, para escolher os cenários que demonstram o resultado. É material de apoio, não um pré-requisito.

**Todos os cenários estão planejados e aguardam execução.**

Este catálogo acompanha o [Product Progression da colaboração entre pessoas](../PRODUCT-PROGRESSION.md). Estas verificações usam duas identidades sintéticas independentes, Ana e Bruno. Elas podem aguardar enquanto o piloto individual e os conectores pessoais avançam.

## Como ler e registrar

| Sigla | Quem verifica e como |
|---|---|
| **A** | O agente de desenvolvimento automatiza em ambiente de teste. Usa relógio controlado, provedor ou serviço simulado quando indicado. |
| **M** | O operador verifica a experiência na interface e controla qualquer autenticação no fluxo oficial. O agente pode observar e registrar os passos autorizados. |
| **A+M** | Registrar dois resultados. O teste determinístico comprova a regra do produto. O ensaio manual comprova o comportamento da instalação com aquele ambiente, modelo ou serviço. |

Usar somente arquivos, conversas, nomes de contas e destinos sintéticos nas evidências. Uma conta que exija autenticação real pode ser usada pelo operador para um ensaio autorizado. Senhas, cookies, tokens, cabeçalhos de autorização, configurações pessoais completas e saídas brutas com esses valores ficam fora de capturas, relatórios e repositório. Se a conta ou o ambiente exigido não estiver disponível, registrar o ensaio real como **bloqueado**, mesmo que o simulado passe.

Ao executar, abrir um registro por **ID + variação** com data, commit, sistema, arquitetura, cliente, provedor/modelo, tipo de conexão (simulada ou real), entrada sintética, resultado observado e evidência mínima. Usar **aprovado**, **falhou** ou **bloqueado**. Manter **planejado** para o que ainda não foi tentado. Registrar motivo e próximo passo. Uma conexão configurada, uma sessão autenticada e um turno concluído são observações independentes.

<a id="t01"></a>

## T01 · Identidade e convite

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T01 | Ana convida Bruno, cancela um convite e emite outro válido. Cada um se conecta pelo próprio cliente. | O convite cancelado é recusado. O válido concede o papel previsto e as ações registram o autor correto. | Sessões e eventos com pseudônimos, sem valores dos convites. | A+M |

<a id="t02"></a>

## T02 · Canal, histórico e anexos

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T02 | Ana compartilha um relatório no canal com Bruno e dois agentes. Há uma DM e arquivo privado fora desse canal. Ambos os clientes consultam histórico, busca e anexos. | O histórico visível segue a política indicada no convite ao canal. Somente destinatários têm acesso às DMs e aos anexos associados. O agente designado recebe a tarefa uma vez. | Matriz de visibilidade por ator e destino, IDs de mensagens e retornos. | A+M |

<a id="t03"></a>

## T03 · Revogação durante uma tarefa

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T03 | Revogar Bruno enquanto um especialista prepara uma síntese. Tentar ler de novo por sessão aberta, busca, link, notificação e retorno tardio do agente. | O host aplica a revogação também ao contexto e à entrega pendente e mantém a autoria histórica. Material já baixado é registrado como cópia anterior, fora da revogação no host. | Matriz por via de leitura e marcador privado ausente nos novos envios. | A |

<a id="t04"></a>

## T04 · Responsável, versão e revisão pelo telefone

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T04 | Dois usuários tentam assumir ou aprovar a mesma entrega. Alterar a versão após a aprovação e reabrir pelo telefone. | O estado identifica responsável, versão, destino e decisão vigentes. A reconexão exibe a versão atual. Uma aprovação desatualizada não publica o arquivo novo. | Estado nas duas sessões, notificação móvel sintética e contador de envios. | A+M |

<a id="t05"></a>

## T05 · Execução remota e restauração

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T05 | O notebook de Ana está desligado. O host executa a rotina, reinicia e Bruno revisa o relatório pelo navegador. Restaurar também um backup em ambiente de teste. | Fila, versão, responsável, autorização e pendência reaparecem de forma coerente no segundo cliente e na restauração. | ID da execução e inventário do caso sintético após reinício e restauração. | A+M |

<a id="t06"></a>

## T06 · Conector externo e autoridade por pessoa

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T06 | Duas pessoas chegam pelo mesmo conector externo com poderes diferentes. Ambas pedem o mesmo documento e tentam aprová-lo. | Comandos e respostas respeitam remetente, canal e autorização. Somente a aprovação válida libera a entrega, uma vez, na conversa correta. | Identidades lógicas, resultado por participante e recibos por serviço. | A+M |

<a id="t07"></a>

## T07 · Publicação de uma habilidade

| ID | Situação e ação | Resultado esperado | Evidência | Quem |
|---|---|---|---|---|
| T07 | Ana publica no catálogo interno uma habilidade revisada. Bruno a instala com sua conta e tenta consultar o arquivo pessoal usado por Ana na criação. | A habilidade distribuída conserva versão e autoria. Bruno consegue executá-la com seus recursos permitidos, e o arquivo pessoal continua privado. | Versão instalada, resultado da execução e recusa de leitura do arquivo privado. | A+M |
