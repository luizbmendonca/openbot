# Publicação por conector pessoal

## Resultado

Em uma frase: o resultado de um trabalho chega ao e-mail da pessoa, uma única vez.

O caso que o owner quer ver funcionando: uma rotina roda às 8h, o agente responde na conversa dele
e a resposta chega no Gmail da pessoa. Se o app não sabe se o envio aconteceu, ele confere o
recibo no Gmail antes de tentar de novo, e a pessoa nunca recebe o mesmo resultado duas vezes.

## O que é enviado

- `[DECIDED]` O conteúdo enviado é a resposta do agente na conversa dele. Numa rotina, é a resposta
  ao pedido daquele disparo, porque a fase 02 decidiu que o trabalho e a resposta ficam na
  conversa do agente. O app envia o texto da resposta como está. Ele não compõe nem resume.
- `[ASSUMED]` O destino desta fase é só o próprio endereço da conta Gmail ligada. Mandar para
  outras pessoas fica para depois, porque muda o risco de um envio errado.
- `[ASSUMED]` O e-mail diz de qual rotina (ou conversa) e de qual disparo veio, para a pessoa
  reconhecer na caixa de entrada.

## Comportamentos incluídos

- A pessoa liga a conta Gmail dela uma vez. O conector mostra qual conta o autorizou e o que
  acontece se ela desligá-lo: os envios pendentes param e nada é enviado até religar.
- A credencial do envio fica com o app, fora do alcance do agente. O agente não envia e-mail por
  conta própria. Quem envia é o app, depois da aprovação.
- Uma rotina pode ter "enviar o resultado por e-mail". Esse destino faz parte da versão da rotina:
  aprovar a rotina aprova também o envio, e mudar o destino exige aprovar de novo (regra da
  fase 02).
- Numa conversa, a pessoa escolhe uma resposta do agente e manda por e-mail. Ela vê o destino e o
  texto antes de confirmar, e a confirmação é a aprovação daquele envio.
- Cada envio tem estado visível: aguardando, enviado com recibo, falhou sem enviar, ou incerto.
  O recibo mostra a conta, o destino, a hora e a identificação da mensagem no Gmail.
- Com o conector desligado e zero envios feitos, religar permite enviar a mesma ocorrência, sem
  criar outra.
- Quando o Gmail já aceitou e a resposta se perdeu (rede caiu, app fechou), o app consulta o Gmail
  pela identificação daquele envio. Se encontra, registra o recibo e não reenvia.
- Uma resposta ambígua deixa o envio incerto até a reconciliação. Só um envio confirmado como não
  feito pode ser repetido.

## Como o owner exercita

Liga uma conta Gmail de teste. Cria uma rotina diária para um agente com "enviar o resultado por
e-mail", aprova e dispara à mão. Confere a resposta na conversa e um único e-mail na caixa, com o
recibo no app. Depois dispara de novo, derruba a rede logo após o envio e reinicia o app: o envio
aparece incerto, a reconciliação encontra o e-mail no Gmail e não manda outro. Por fim, manda uma
resposta de uma conversa por e-mail à mão.

## Base acumulada

A fase 02 (rotinas e webhooks), já na `main`: rotinas, ocorrências, aprovação da versão exata e
estado incerto com reconciliação. A fase não depende das fases 01 e 03.

## Fora desta fase

- Slack, Discord, Telegram e WhatsApp, que o piloto tinha. Entram depois, um por vez.
- Outros provedores de e-mail além do Gmail, e enviar para outras pessoas.
- O agente decidir sozinho enviar e-mail no meio de um trabalho. Isso pede a autorização com prazo
  da fase 05.
- Ferramentas por MCP (evolução `conexoes-mcp`). Uma conexão MCP de Gmail, se existir, não é o
  caminho do envio desta fase, porque ela fica ao alcance do agente.
- Anexos e formatação rica. O e-mail leva o texto da resposta.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) · Invariante "Uma ação, uma entrega" · Cenários I04 e R03
do piloto. Referência no branch do Codex: `operator-connectors.ts` (Gmail com recibo pelo
identificador da mensagem) e `routine-publisher.ts`.

Como a conta é ligada (autorização do Google pelo navegador ou senha de app) fica para o
Development, desde que a pessoa ligue uma vez, veja a conta e a credencial não chegue ao agente.
Se a escolha exigir cadastro pago, conta de desenvolvedor do owner ou revisão do Google, ela volta
ao owner antes de seguir.
