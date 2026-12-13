# Identidade visual do Bastion

## Logo oficial

A Mesa é o símbolo principal. O tampo é liso, com quatro assentos ao redor, incluindo o assento em terracota. Abaixo do símbolo, a palavra **Bastion** começa com o **B estilizado da Planta**, alinhado com as demais letras. Essa é a versão escolhida para representar o produto.

## Arquivos de produção

O pacote de marca inclui a logo em PNG de 512, 1024 e 1536 px de largura e o B em 25 tamanhos de 16 a 1024 px, com versões transparentes e brancas. Também inclui ICNS para macOS, ICO para Windows e PNG para Linux. O acervo visual fica fora do repositório.

Os arquivos usados por esta linha de build estão listados com seus SHA-256 em [bastion-overlay.json](../../../bastion-overlay.json). Informe `BASTION_MAIN_BRAND_DIR` com o diretório local dos arquivos ou `BASTION_MAIN_BRAND_URL` com seu endereço HTTPS. Execute `node scripts/prepare-bastion-overlay.mjs /caminho/da/copia-de-build` antes de empacotar a cópia de build. O script verifica o manifesto antes de escrever os arquivos no destino.

Para os lançadores, a área opaca do ícone conserva o contraste do B. Os arquivos transparentes servem bem para composições sobre superfícies claras, e as camadas adaptativas mantêm o recorte que o Android aplica.

## Ícone do aplicativo

O ícone do Bastion é **somente o B estilizado da Planta**, a mesma inicial usada na logo oficial. As aberturas da planta e o detalhe em terracota fazem parte dessa referência.

O Electron usa os arquivos de `build/` para os pacotes de macOS, Windows e Linux. O app móvel usa a versão com fundo branco no launcher padrão e camadas separadas no ícone adaptativo do Android. Os ícones do Wear OS, do app web e da extensão seguem o mesmo B. Os novos ícones nativos entram nos binários quando eles forem recompilados.

## Ícones dentro do aplicativo

A **Mesa inteira** pode funcionar como um ícone interno. Os **elementos da Mesa também podem virar ícones distintos**. O tampo assimétrico, um assento isolado ou uma combinação dessas formas podem representar funções diferentes. Cada aplicação será definida conforme as telas forem desenhadas.

## Estudos preservados

| Estudo | O que reúne |
| --- | --- |
| Planta, Portal e Mesa | As três propostas originais, cada uma com seu símbolo. |
| Planta com Mesa | Dois testes. Em um, a Mesa ocupa uma sala da Planta. No outro, o tampo forma o traço central do B. |
| Mesa com B vazado | O B da Planta aparece em negativo dentro do tampo. |
| Comparação com o lettering da Planta | Planta, Mesa e Mesa com B vazado lado a lado, usando o mesmo lettering da primeira Planta. |
| Logo oficial | Mesa com tampo liso e B estilizado como a inicial do nome. |
