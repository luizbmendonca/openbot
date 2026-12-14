# MCP interno ou caseiro

## Resultado

A pessoa conecta um MCP que ela mesma fez, esteja ele na máquina dela, na rede interna ou atrás de
um login que ela controla. Quando o Bastion não descobre sozinho como o servidor conecta, ela mesma
diz.

`[DECIDED]` O owner pediu em 14/12/2026 poder adicionar um MCP interno dele, caseiro, com OAuth e
com as outras formas importantes. `[INFERRED]` Tudo o mais nesta fase é leitura desse pedido: quais
são as outras formas, que o mesmo vale para um MCP mantido pela empresa da pessoa, e que a pessoa
informa a forma quando o Bastion não a descobre. A lista vem do que outros clientes MCP oferecem
para servidores internos (ver o [estudo](../studies/mcp-interno-ou-caseiro.md)). O owner pode cortar
ou acrescentar.

## Comportamentos incluídos

Esta fase só acrescenta ao que a 02A já entrega. Endereço colado, comando local (inclusive um
script da própria pessoa), chave de acesso, servidor aberto e login direto continuam como lá.

- **Dizer como conecta.** Quando a descoberta automática não chega a uma resposta, ou quando a
  pessoa prefere, ela escolhe a forma: aberto, cabeçalhos ou login com um cliente dela.
- **Cabeçalhos.** Um ou mais cabeçalhos, cada um com nome e valor, e não só uma chave. Os valores
  entram pelo campo seguro. Serve, por exemplo, para o par de cabeçalhos que um proxy de acesso
  exige.
- **Login com um cliente dela.** `[DECIDED]` É o OAuth do pedido do owner. A pessoa cria um cliente
  no provedor de login que ela usa e informa o Client ID, e o secret quando existe. O Bastion mostra
  a URL de retorno exata para ela cadastrar lá, e essa URL não muda depois. Na 02A, um servidor que
  não aceita registrar o Bastion sozinho termina numa explicação. A partir desta fase, a mesma
  situação termina na oferta deste login.
- **Login informado à mão.** Quando o servidor não anuncia como é o login, a pessoa informa o
  endereço do provedor de login. Ela também pode fixar quais permissões (escopos) o Bastion pede.
- **Login atrás de um portão.** Um servidor pode exigir um cabeçalho e também login. Os dois
  funcionam juntos.
- **Endereço sem criptografia.** Um endereço `http://` vale na própria máquina. Fora dela, numa rede
  interna, o Bastion conecta um servidor aberto com um aviso, mas não faz login nem manda cabeçalho
  secreto por um endereço sem criptografia, e explica o motivo.
- **Certificado da empresa.** O Bastion confia nos certificados em que o sistema da pessoa já
  confia, o que cobre o certificado da empresa instalado na máquina.
- **Editar sem recriar.** A pessoa muda o endereço, os cabeçalhos, o cliente ou os escopos de uma
  conexão direta e testa de novo, sem apagar e cadastrar outra vez.
- Quando não conecta, o Bastion diz em que passo parou: o endereço não respondeu, o certificado não
  é confiável, o provedor recusou a URL de retorno ou falta uma permissão. Quando o servidor pede
  uma das formas que ficaram [fora desta fase](#fora-desta-fase), o Bastion diz qual é e não deixa
  nada salvo.
- Valem as regras da fase 02A: prévia, leitura de teste, nenhum valor secreto na conversa, cancelar
  sem deixar nada salvo, e remover apaga todas as credenciais da conexão.

## Como o owner exercita

Usa servidores caseiros dele ou os de exemplo que acompanham o exercício.

Sobe um MCP na própria máquina, sem login, e conecta pelo endereço local. Põe o mesmo servidor
atrás de dois cabeçalhos e conecta informando os dois no campo seguro. Conecta um MCP com login,
usando um cliente criado por ele no provedor de login, a URL de retorno que o Bastion mostrou e os
escopos que ele escolheu. Repete com um servidor que não anuncia o login, informando o endereço do
provedor, e com um que exige cabeçalho e login. Pede a um agente Codex e a um agente Claude que
leiam por cada conexão. Muda um cabeçalho de uma conexão e testa de novo sem recriar. Tenta fazer
login num endereço `http://` fora da própria máquina e confere a recusa explicada. Confere que
nenhum valor secreto aparece na conversa e que tudo continua lá depois de reiniciar o app.

## Base acumulada

As fases 01 e 02A: assistente, prévia, leitura de teste, estados, descoberta automática, login
direto, chave de acesso, servidor aberto, comando local, campo seguro e o grupo "configurados
direto".

## Fora desta fase

- `[ASSUMED]` Formas avançadas, que ficam fora por enquanto. A confirmar com o owner, que pode
  puxar qualquer uma:
  - Acesso de máquina, sem login no navegador, com Client ID e secret ou com chave privada. É uma
    credencial de longa duração que age sem o login de uma pessoa, e a extensão do MCP que a define
    ainda está em rascunho.
  - Cabeçalho gerado por um comando na hora de conectar, para login interno de empresa com
    credencial de curta duração.
  - Confiar num certificado que o sistema não conhece (autoassinado) e certificado de cliente
    (mTLS).
  - Login gerenciado pela empresa, em que o provedor de identidade libera os MCPs sem uma tela de
    permissão por servidor. Exige que o próprio Bastion tenha login corporativo.
- O passo a passo por serviço (Google, Slack) e o catálogo de serviços conhecidos
  ([fase 02B](servicos-com-app-proprio-e-catalogo.md)). O login com um cliente informado, entregue
  aqui, é a base que a 02B reaproveita.
- Construir ou hospedar o MCP. O Bastion conecta um servidor que já existe.
- Outras origens e plugins ([fase 02C](qualquer-origem-e-ferramenta-corporativa.md)), aviso antes
  de o login vencer ([fase 03](conexoes-que-se-mantem.md)) e controle por agente
  ([issue #23](https://github.com/luizbmendonca/openbot/issues/23)).

## Direção e decisões aplicáveis

[PRODUCT-CHANGE.md](../PRODUCT-CHANGE.md) ·
[Conexão direta](../TECHNICAL-DIRECTION.md#conexão-direta) ·
[Estudo do MCP interno ou caseiro](../studies/mcp-interno-ou-caseiro.md) ·
[Estudo da conexão direta](../studies/conexao-direta.md) ·
Cenários MCP01 e MCP02 em [cenários de teste](../studies/cenarios-de-teste.md#cenários-planejados).
