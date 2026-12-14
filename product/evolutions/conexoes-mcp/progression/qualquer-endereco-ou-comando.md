# Qualquer endereço ou comando, direto no Bastion

## Resultado

A pessoa cadastra um MCP direto no Bastion colando um endereço ou um comando, mesmo que ele não
esteja em nenhum outro programa. O Bastion descobre sozinho o que o servidor exige, e qualquer
agente passa a usar a conexão.

## Comportamentos incluídos

- Em Conexões, a pessoa informa um endereço HTTP ou um comando local, pelo assistente ou por um
  "adicionar". O Bastion identifica o tipo de conexão antes de pedir qualquer coisa:
  - **Login direto:** o servidor aceita registrar o Bastion sozinho. O navegador abre, a pessoa faz
    login e volta para o app.
  - **Chave de acesso:** a pessoa informa a chave num campo seguro do app.
  - **Aberto:** a pessoa só confirma.
  - **Comando local:** a pessoa vê o comando completo, o pacote, a versão e o que ele pede, e ele só
    roda depois da confirmação.
- Chaves e outros valores secretos entram só pelo campo seguro, ficam no armazenamento seguro do
  sistema e nunca aparecem na conversa, na prévia nem no histórico. Onde o sistema não oferece
  armazenamento seguro de verdade, o Bastion recusa guardar e explica.
- A mesma prévia e a mesma leitura de teste da fase 01. A conexão só aparece como **disponível**
  depois que a leitura funciona. `[INFERRED]` Como um servidor direto é um item só, a prévia destaca
  as ferramentas que escrevem ou apagam, e a pessoa decide conectar ou não o servidor.
- A conexão aparece num grupo **configurados direto no Bastion**, com o endereço ou comando visível
  e o estado. O login direto se renova sozinho. Quando a renovação falha, o estado vira **precisa
  conectar**, com um "conectar de novo". A conexão e a credencial continuam guardadas depois de
  reiniciar o app.
- Quando o servidor não aceita registrar o Bastion sozinho, o Bastion diz isso com clareza e não
  deixa nada salvo. Há duas causas: o serviço exige um app criado pela pessoa (caminho da fase
  seguinte) ou só aceita clientes aprovados pelo fornecedor. Quando o Bastion não consegue saber
  qual das duas, diz as duas.
- A pessoa remove uma conexão direta. O Bastion apaga a credencial guardada e avisa que o acesso
  concedido no serviço pode precisar ser revogado lá.
- A pessoa pode cancelar a qualquer momento sem deixar nada salvo.

## Como o owner exercita

Conecta o Notion pelo endereço e faz o login no navegador. Conecta o GitHub com um token pessoal
no campo seguro. Conecta um servidor local de arquivos confirmando o comando. Pede a um agente
Codex e a um agente Claude que leiam por cada conexão. Confere que os três aparecem em
"configurados direto" e que nenhum valor secreto aparece na conversa. Reinicia o app e confere que
os três continuam lá. Por fim, cola o endereço de um servidor que não aceita registrar o Bastion
sozinho e confere que termina numa explicação clara, sem nada salvo.

## Base acumulada

A fase 01: assistente, prévia, leitura de teste, estados e as conexões ligadas pelo Codex, que
continuam funcionando como estão.

## Fora desta fase

- Serviços que exigem um app criado pela pessoa (Google, Slack, HubSpot) e o catálogo de
  serviços conhecidos ([fase 02B](servicos-com-app-proprio-e-catalogo.md)).
- Outras origens, plugins, "ligar todos" pela tela e a tela central completa com os três grupos
  ([fase 02C](qualquer-origem-e-ferramenta-corporativa.md)).
- Reinício, aviso antes de o login vencer e mesmo nome em conexões diferentes
  ([fase 03](conexoes-que-se-mantem.md)).
- Controle por agente e confirmação de escrita ([issue #23](https://github.com/luizbmendonca/openbot/issues/23)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Conexão direta](../TECHNICAL-DIRECTION.md#conexão-direta) ·
[Lista de conexões e origem](../TECHNICAL-DIRECTION.md#lista-de-conexões-e-origem) ·
[Estudo da conexão direta](../studies/conexao-direta.md) ·
Cenários MCP01 e MCP02 em [cenários de teste](../studies/cenarios-de-teste.md#cenários-planejados).
