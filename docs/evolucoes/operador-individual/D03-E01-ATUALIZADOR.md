# D03 e E01 · Atualização pelo feed local

Em 11 de dezembro de 2026, o desktop arm64 rodou o atualizador de produção no macOS 26.7.3, com Electron 43.4.0, electron-updater 6.8.9 e Squirrel.Mac. O ensaio criou duas identidades locais efêmeras e usou apenas o feed HTTP em `127.0.0.1`. As cópias de teste tinham identificador, cache e perfil próprios. Os certificados ficaram fora dos chaveiros e da lista de confiança do sistema. Os pacotes originais permaneceram intactos.

| Controle | Observação no desktop instalado |
|---|---|
| SHA-512 incorreto | A 0.2.2 encontrou a 0.2.3 e solicitou o ZIP. O verificador recusou o checksum e manteve a 0.2.2. |
| Outra assinatura, SHA-512 correto | O segundo ZIP passou na verificação nativa de sua própria assinatura. Squirrel recusou a instalação porque o certificado diferia daquele exigido pelo aplicativo instalado. A versão permaneceu 0.2.2. |
| Mesmo assinante, SHA-512 correto | Squirrel aceitou a nova versão. O encerramento normal acionou a substituição da aplicação. Ao reabrir no mesmo local, a ponte de produção informou 0.2.3 e a janela recuperou o marcador gravado na 0.2.2. O pacote instalado passou em `codesign --verify --deep --strict`. |

Na primeira passagem, as cópias vieram da 0.2.2 `c72ad63` e da 0.2.3 `f42c5b9`. O ZIP aceito teve SHA-256 `338af1318a23eb9864f79ea34b633c7245a6f80b8ec40cafbffbe01046e5f298`. No controle com outro assinante, o pacote antigo chegou a oferecer a instalação enquanto Squirrel ainda verificava a assinatura. A biblioteca notificava o download concluído antes do resultado nativo.

O fork agora aguarda a confirmação nativa para oferecer a instalação. A repetição usou uma build temporária identificada como 0.2.2 com a correção incorporada em `adcb2c1` e o aplicativo da 0.2.3 `f42c5b9` como destino. A janela passou nos quatro passos do roteiro, incluindo as duas recusas sem habilitar a instalação e a reabertura depois da troca. O SHA-256 do ZIP local aceito foi `41edb5dfb1112bf7b65fd84958db8498c0ad72d0b98f3d420d06008c6f98df0e`. Cada execução cria certificados novos, por isso o hash do ZIP muda.

## Repetir no Mac arm64

Use Python 3.11+, Node 22.12+, OpenSSL 3, `ditto`, `codesign` e `rcodesign` 0.29.0. Passe duas aplicações empacotadas ou seus ZIPs com versões crescentes. Na versão de origem, o atualizador deve incluir a espera pela validação nativa descrita acima.

```sh
python3 scripts/pilot/macos-update-feed.py \
  "/caminho/origem/OpenBot Operador.app" \
  "/caminho/destino/OpenBot Operador.app" \
  --rcodesign /caminho/rcodesign
```

O roteiro confere os requisitos de assinatura criados para os dois pacotes, a recusa de outro certificado e a substituição do aplicativo pelo sistema. A verificação de integridade cobre os recursos e o código aninhado. A identidade do publicador que Squirrel aceita é definida pela assinatura do aplicativo instalado. [Documentação do Electron](https://www.electronjs.org/docs/latest/api/auto-updater) · [Validação do bundle no Squirrel.Mac](https://github.com/Squirrel/Squirrel.Mac/blob/main/Squirrel/SQRLCodeSignature.m)

## Distribuição pública

O teste comprova a atualização local com assinatura de ensaio. A entrega pública do Mac depende de duas versões assinadas com Developer ID compatível, notarização Apple e publicação do ZIP e dos metadados no canal do fork para cada arquitetura. O NSIS atual usa atualização manual. O painel explica a dependência de um publicador Windows assinado e a CI do NSIS verifica a recusa das operações automáticas. Para habilitar esse canal, a release precisa assinar o instalador com Authenticode, fixar o publicador e demonstrar a atualização no Windows. O AppImage segue com substituição manual. [Procedimento de release](../../RELEASING.md)
