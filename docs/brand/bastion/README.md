# Recursos da marca Bastion

## O que entra no aplicativo

O build usa três arquivos da versão `v1` do [acervo público](https://bastion-assets.bmn-luiz.chatgpt.site/). Todos trazem somente o B da Planta sobre fundo branco.

| Arquivo | Uso |
| --- | --- |
| `icon.icns` | Aplicativo e instalador do macOS. |
| `icon.ico` | Executável, instalador, desinstalador e atalhos do Windows. |
| `icon.png` | AppImage, janela do Linux e do Windows, aba inicial do app e ícone da conta local. |

O aplicativo usa os ícones que vieram com a instalação. A logo completa e os PNGs transparentes continuam disponíveis como material de marca para uso em superfícies claras. A Mesa e seus elementos seguem como referência para ícones de ações dentro do produto.

## Como fornecer os ícones

O build baixa automaticamente os arquivos de `https://bastion-assets.bmn-luiz.chatgpt.site/v1/`. Para usar uma cópia local, aponte `BASTION_BRAND_DIR` para a pasta que contém os três arquivos. Em CI, `BASTION_BRAND_URL` permite usar um espelho HTTPS com os mesmos hashes.

O comando `bun run brand:prepare` confere o SHA-256 de cada arquivo e prepara a pasta ignorada `build/bastion/`. Os comandos de empacotamento fazem essa checagem antes de gerar o binário. Para ver o ícone nos testes locais do desktop, execute `bun run brand:prepare` antes de `bun run dev`. Um build de desenvolvimento sem os arquivos ainda pode abrir com o nome Bastion no lugar do ícone.

## Compatibilidade

O nome exibido é Bastion. O identificador nativo, as pastas dos perfis do operador e o canal de atualizações continuam apontando para a instalação existente, para que a troca de nome preserve conversas e configurações.
