# Notas e arquivos como contexto

## Resultado

Na aba **Context**, abaixo do prompt, a pessoa acrescenta notas de texto e arquivos ao agente. O
agente segue as notas em todo turno, lê um arquivo quando a tarefa pede, diz qual item usou, e para
de usar o que foi removido.

## Comportamentos incluídos

- **Add note**: um texto curto com título opcional. Pode ser editado e removido.
- **Add file**: a pessoa escolhe ou arrasta um arquivo dos tipos que a conversa já aceita como
  anexo (imagem, PDF, texto). O Bastion guarda uma cópia junto com o agente. A pessoa pode dar uma
  linha de descrição ao arquivo.
- Só agentes têm notas e arquivos. Uma thread que segue um agente usa os dele; uma thread sem agente
  tem apenas o prompt.
- Cada item mostra quando entrou e quando foi alterado.
- O agente sabe quais notas e arquivos existem. As notas entram em todo turno; os arquivos ele lê
  quando a tarefa pede, não em todo turno.
- Quando a resposta usa um item de contexto, o agente diz qual ("segundo a nota Clientes" ou "pela
  política em politica-compras.pdf").
- Remover um item vale a partir da próxima mensagem: o agente não lê mais o arquivo nem segue a
  nota.
- A aba mostra o limite de tamanho e de quantidade, e recusa com o motivo o que passa dele.
- Excluir o agente exclui o contexto dele.
- Durante o trabalho, o agente pode sugerir uma nota ("quer que eu guarde isto no contexto?"). A
  sugestão aparece como cartão na conversa com o texto proposto. **Add to context** grava, **Edit**
  deixa ajustar antes, **Dismiss** descarta sem gravar nada. O agente não grava nota sozinho.

## Como o owner exercita

No agente "Revisor de contratos", adiciona a nota "O cliente principal é a Acme; nunca cite preços
em resumos" e o PDF da política de compras. Pede a revisão de um contrato e confere que a resposta
não cita preços e aponta a regra da política, dizendo de onde veio. Remove o PDF, pergunta de novo
sobre a política e confere que o agente diz que não tem mais esse arquivo. Diz na conversa "a
partir de agora, todo resumo em tópicos", vê o agente sugerir uma nota, edita uma palavra e aprova;
a nota aparece na aba. Recusa uma segunda sugestão e confere que nada entrou.

## Base acumulada

Fase 01: a aba Context existe e tem o prompt inicial.

## Fora desta fase

- O agente gravar uma nota sem aprovação, ou guardar fonte, retirada e prazo da nota
  ([issue #27](https://github.com/luizbmendonca/openbot/issues/27)).
- Contexto compartilhado entre agentes.
- Manter a cópia sincronizada com o arquivo original.
- Busca semântica ou índice sobre os arquivos.

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md), seções "Contexto não é memória" e "Capacidades e
interações". O auxiliar temporário e a sessão filha da pesquisa delegada não recebem o contexto
automaticamente (`[ASSUMED]`).
