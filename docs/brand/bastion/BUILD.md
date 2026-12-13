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

## Linha principal deste fork

O [manifesto do fork](../../../bastion-overlay.json) lista os 52 caminhos de build e seus hashes. O diretório padrão é `https://bastion-assets.bmn-luiz.chatgpt.site/main-v1/`.

| Destino | Pontos em que os ícones entram |
| --- | --- |
| Electron macOS | ICNS do app e do DMG, PNGs da área segura do Dock, opções de cor do ícone e PNGs monocromáticos da bandeja. |
| Electron Windows | ICO do aplicativo e dos instaladores NSIS, PNGs usados pelo aplicativo. |
| Electron Linux | PNG transparente do AppImage e do lançador, PNGs usados pelo aplicativo. O piloto usa a versão com fundo branco. |
| Android, iOS e Wear OS | Diretórios `apps/mobile/assets/icons/` e `apps/mobile/wear/src/main/res/mipmap-*/`, incluindo o ícone adaptativo e os formatos nativos do iOS. |
| Site e app web | Favicons, Apple touch icon e ícones com fundo branco do manifesto em `apps/auth-api/public/`. |
| Extensão do navegador | Ícones transparentes de 16, 32, 48 e 128 px em `apps/browser-extension/public/icons/`. |

No Electron, `electron-builder.yml` chama [o preparador](../../../scripts/prepare-bastion-overlay.mjs) antes de empacotar. O cache em `.openbot-build/bastion/` fica fora do controle de versão. O executável legado no Windows, os nomes de arquivo esperados pelos atualizadores desta linha, o armazenamento local e os identificadores de instalação mantêm os valores anteriores.

Os workflows que compilam mobile, site e extensão aplicam seus arquivos no checkout de build antes de gerar os artefatos. Para reproduzir localmente, use uma cópia descartável do repositório. Informe `mobile`, `web` ou `extension` para preparar só aquela superfície. Sem o argumento de superfície, o script aplica o manifesto inteiro.

```sh
node scripts/prepare-bastion-overlay.mjs /caminho/da/copia-de-build mobile
```

`BASTION_MAIN_BRAND_URL` substitui o endereço HTTPS. `BASTION_MAIN_BRAND_DIR` dá precedência a uma cópia local com a mesma estrutura.
