# Site público do Bastion (`bastion.oddworks.space`)

Duas páginas estáticas, publicadas no GitHub Pages pelo workflow `.github/workflows/pages.yml`:

- `/` e `/oauth/client-metadata.json`: a ficha pública do Bastion como cliente OAuth (Client ID
  Metadata Document, com marcação IndieAuth para o Home Assistant).
- `/oauth/callback`: a página de retorno. Ela repassa o retorno do login para
  `http://127.0.0.1:27180/callback`, no computador que começou o login. Não guarda nada.

O `client_id` e o endereço de retorno estão fixados em `src/shared/connections.ts` e conferidos por
`src/backend/bastion-site.test.ts`. Trocar o domínio obriga as pessoas a refazer o login.

## Passos do owner

1. No DNS de `oddworks.space`, crie um registro `CNAME` de `bastion` para
   `luizbmendonca.github.io`.
2. No repositório, abra **Settings → Pages** e escolha **Source: GitHub Actions**.
3. Em **Custom domain**, informe `bastion.oddworks.space`, espere a verificação do DNS e marque
   **Enforce HTTPS**.
4. Em **Settings → Secrets and variables → Actions → Variables**, crie a variável de repositório
   `BASTION_SITE_ENABLED` com o valor `true`. Sem ela, o workflow não publica nada.
5. Em **Actions → Pages**, rode o workflow (**Run workflow**). Depois disso, ele roda a cada push na
   `main` que mude `site/`.
6. Confira que estes endereços abrem:
   - <https://bastion.oddworks.space/oauth/client-metadata.json>
   - <https://bastion.oddworks.space/oauth/callback> (sem `.html`)

Num deploy pelo GitHub Actions, o domínio vale pelo que está em Settings → Pages. O arquivo `CNAME`
fica como registro, e este `README.md` não é publicado.
