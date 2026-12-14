# Integração da marca nos builds

O acervo fica no ChatGPT Sites. Os artefatos já saem do build com os ícones embutidos e podem ser instalados sem acessar o acervo. Os scripts validam os arquivos pelo SHA-256 antes de copiá-los. Para revisar a marca, publique um novo diretório de versão e atualize os endereços e os hashes no código.

## Desktop Bastion baseado no piloto individual

| Destino | Arquivo que entra no build |
| --- | --- |
| macOS · app, Dock e DMG | [icon.icns](https://bastion-assets.bmn-luiz.chatgpt.site/v1/icon.icns) |
| Windows · app, atalhos e NSIS | [icon.ico](https://bastion-assets.bmn-luiz.chatgpt.site/v1/icon.ico) |
| Linux · AppImage e menu de aplicativos | [icon.png](https://bastion-assets.bmn-luiz.chatgpt.site/v1/icon.png) |
| Janela do app | [O mesmo PNG](https://bastion-assets.bmn-luiz.chatgpt.site/v1/icon.png), incluído localmente pelo Vite. |

A [branch do piloto](https://github.com/luizbmendonca/openbot/tree/codex/bastion-piloto) usa `scripts/prepare-bastion-assets.ts` antes de empacotar, com o diretório HTTPS `https://bastion-assets.bmn-luiz.chatgpt.site/v1/` como padrão. `BASTION_BRAND_URL` permite informar um espelho com os mesmos arquivos. `BASTION_BRAND_DIR` permite usar uma cópia local. O nome exibido na instalação e no app é **Bastion**.

## Desktop Bastion nesta base

`bun run brand:prepare` baixa os ícones para `build/bastion/` e o pacote de avatares para
`build/bastion/avatar-pack.generated.json`, ambos fora do Git, e falha se o acervo estiver
inacessível ou um hash divergir. Os scripts de empacotamento e de distribuição o executam antes do
build. `bun run dev` e `bun run build` usam `--optional`: sem cache válido e sem origem
configurada, não acessam a rede, e o app mostra um "B" e as silhuetas internas.

| Variável | Uso |
| --- | --- |
| `BASTION_BRAND_DIR` / `BASTION_BRAND_URL` | Cópia local ou espelho HTTPS de `icon.icns`, `icon.ico` e `icon.png`. |
| `BASTION_AVATAR_PACK` / `BASTION_AVATAR_PACK_URL` | Arquivo local ou URL HTTPS do `pack.json`. |
| `BASTION_BRAND_CHECKSUMS` / `BASTION_AVATAR_PACK_SHA256` | Só para testes com arte que não é a publicada: substituem os hashes fixados e avisam no log. Aceitas apenas com `--optional`; o modo estrito (empacotamento e release) as recusa. |
