# Integração da marca nos builds

O acervo fica no ChatGPT Sites. Os artefatos já saem do build com os ícones embutidos e podem ser instalados sem acessar o acervo. Os scripts validam os arquivos pelo SHA-256 antes de copiá-los. Para revisar a marca, publique um novo diretório de versão e atualize os endereços e os hashes no código.

## Desktop Bastion baseado no piloto individual

| Destino | Arquivo que entra no build |
| --- | --- |
| macOS · app, Dock e DMG | [icon.icns](https://bastion-assets.bmn-luiz.chatgpt.site/v2/icon.icns) |
| Windows · app, atalhos e NSIS | [icon.ico](https://bastion-assets.bmn-luiz.chatgpt.site/v2/icon.ico) |
| Linux · AppImage e menu de aplicativos | [icon.png](https://bastion-assets.bmn-luiz.chatgpt.site/v2/icon.png) |
| Janela do app | [O mesmo PNG](https://bastion-assets.bmn-luiz.chatgpt.site/v2/icon.png), incluído localmente pelo Vite. |

A [branch do piloto](https://github.com/luizbmendonca/openbot/tree/codex/bastion-piloto) usa `scripts/prepare-bastion-assets.ts` antes de empacotar, com o diretório HTTPS `https://bastion-assets.bmn-luiz.chatgpt.site/v2/` como padrão. `BASTION_BRAND_URL` permite informar um espelho com os mesmos arquivos. `BASTION_BRAND_DIR` permite usar uma cópia local. O nome exibido na instalação e no app é **Bastion**.

## Desktop Bastion nesta base

`bun run brand:prepare` baixa os ícones para `build/bastion/` e o pacote de avatares para
`build/bastion/avatar-pack.generated.json`, ambos fora do Git, e falha se o acervo estiver
inacessível ou um hash divergir. Os scripts de empacotamento e de distribuição o executam antes do
build.

`bun install` (no `postinstall`), `bun run dev`, `bun run build` e, por consequência, os testes e2e
que abrem `require("electron")` executam `bun run brand:prepare:optional`
(`scripts/prepare-bastion-brand.ts`). Sem cache válido e sem origem configurada, ele baixa a arte do
acervo padrão e confere os mesmos hashes fixados. Se o acervo estiver inacessível ou um hash
divergir, nada é gravado: o script avisa uma vez, termina com sucesso e o app mostra um "B" e as
silhuetas internas. Uma origem configurada por variável continua falhando com erro.

No macOS, o mesmo comando marca o `node_modules/electron/dist/Electron.app` de desenvolvimento:
troca `CFBundleName` e `CFBundleDisplayName` para **Bastion**, substitui `electron.icns` pelo
`icon.icns` (só se bater com o hash fixado; `BASTION_BRAND_CHECKSUMS` não vale aqui), assina de novo ad hoc e toca o bundle para o Dock atualizar. O
identificador e o executável continuam os do Electron. Uma marca em
`node_modules/electron/dist/.bastion-brand.json` evita repetir o trabalho; uma falha restaura o `Info.plist` e o
`electron.icns` originais e só gera aviso.
O empacotamento não usa esse bundle: o electron-builder extrai o próprio zip do Electron e reescreve
o `Info.plist` e o ícone. Depois de reinstalar o `node_modules` fora do `bun install`, rode
`bun run brand:prepare:optional` de novo.

Por ser outro bundle assinado, o Electron de desenvolvimento reassinado pode pedir acesso ao chaveiro
uma vez (`safeStorage`) e zerar as permissões já concedidas ao app em desenvolvimento; para não
marcá-lo, defina `BASTION_SKIP_DEV_ELECTRON_BRAND=1`.

| Variável | Uso |
| --- | --- |
| `BASTION_BRAND_DIR` / `BASTION_BRAND_URL` | Cópia local ou espelho HTTPS de `icon.icns`, `icon.ico` e `icon.png`. |
| `BASTION_AVATAR_PACK` / `BASTION_AVATAR_PACK_URL` | Arquivo local ou URL HTTPS do `pack.json`. |
| `BASTION_SKIP_DEV_ELECTRON_BRAND=1` | Não marca o `Electron.app` de desenvolvimento no macOS (só registra uma mensagem informativa). |
| `BASTION_BRAND_CHECKSUMS` / `BASTION_AVATAR_PACK_SHA256` | Só para testes com arte que não é a publicada: substituem os hashes fixados e avisam no log. Aceitas apenas com `--optional`; o modo estrito (empacotamento e release) as recusa. |
