# Releasing OpenBot

OpenBot updates are published through GitHub Releases and installed with `electron-updater`.
macOS requires every auto-updatable build to be signed with a Developer ID Application certificate.
The release workflow also notarizes and staples the application before publishing it. Windows x64
builds use an unsigned NSIS installer. GitHub Actions builds macOS arm64 and x64, Windows x64, and Linux x64 AppImage for releases. Local pilot builds can be generated without publishing.

## One-time GitHub setup

Create the `release` environment in `luizbmendonca/openbot`, then add these environment secrets:

- `CSC_LINK` — a base64-encoded Developer ID Application `.p12` file.
- `CSC_KEY_PASSWORD` — the `.p12` export password.
- `APPLE_ID` — the Apple Account used for notarization.
- `APPLE_APP_SPECIFIC_PASSWORD` — a dedicated app-specific password for `notarytool`.
- `APPLE_TEAM_ID` — the Apple Developer team ID.

Do not use an Apple Development certificate. Direct distribution and native macOS updates require a
Developer ID Application certificate. Never commit signing credentials to the repository.

Windows does not need a signing secret in the current workflow. The workflow requires the generated
installer to have the `NotSigned` Authenticode state. This makes an unexpected signing configuration
fail before publication. Users can see an `Unknown publisher` or SmartScreen warning. Add Windows
signing later with Azure Artifact Signing or a suitable Authenticode certificate, and then remove the
explicit unsigned checks from `electron-builder.yml` and the release workflow.

## Publish a version

Start from the Apache integration branch `codex/evolucao-apache`. Choose a version tag unused in the fork.

For later releases, add the release notes under `Unreleased`, then choose the appropriate semantic
version bump:

```bash
bun run release:patch
# or: bun run release:minor
# or: bun run release:major
```

The command updates `package.json` and moves the unreleased changelog entries under the new dated
version heading. Review and publish that preparation before creating the tag:

```bash
git add package.json CHANGELOG.md
git commit -m "release: prepare vX.Y.Z"
git push origin codex/evolucao-apache
bun run release:preflight
git tag -a vX.Y.Z -m "OpenBot vX.Y.Z"
git push origin vX.Y.Z
```

Pushing the version tag runs `.github/workflows/release.yml`.

The workflow checks the version tag and Apache integration branch ancestry, then runs the offline repository checks. It builds four targets and publishes one GitHub Release when all required jobs pass.

| Target | Downloads | Verification in CI |
|---|---|---|
| macOS arm64 | Signed, notarized DMG and ZIP, channel `operador` | Launch, identity, notarization, update metadata, SPDX SBOM and provenance |
| macOS x64 | Signed, notarized DMG and ZIP, channel `operador-intel` | Architecture of bundled executables, launch, identity, notarization and metadata |
| Windows x64 | Unsigned NSIS for manual installation. The builder emits metadata for `operador`. | Native launch, manual upgrade, unsigned state, metadata, SPDX SBOM and provenance |
| Linux x64 | AppImage for manual installation | Smoke launch under Xvfb |

The release includes SHA-256 checksums for all four targets. For ARM macOS and Windows the attestation can be verified with `gh attestation verify <file> --repo luizbmendonca/openbot`.

For a local pilot use `bun run dist:mac`, `bun run dist:mac:intel`, `bun run dist:linux`, or `bun run dist:win` on Windows. A cross-built Windows pilot on macOS uses `bun run build` followed by `bun scripts/package-platform.ts win32`. Each cross-build installs the native Copilot SDK for its target in a temporary directory. In the installed app, the account menu shows the version, architecture, revision, profile path, repository and update channel.

Installed macOS builds check their GitHub Release channel after launch and every four hours. The operator starts the download from the account menu. Squirrel checks the downloaded app against the installed app’s signing requirement before the menu offers to restart.

The current Windows release uses the NSIS installer for manual upgrades. The app reports the update channel as disabled. Enabling automatic updates in a future Windows release requires Authenticode signing, a pinned publisher in the updater configuration and verification on Windows before enabling that channel. Linux releases use manual AppImage replacement.

If a release is bad, publish a newer patch version. Do not replace an already published version with
different binaries.

## Preflight checklist

Before creating the first tag or any later release:

1. run `bun run release:preflight` and resolve every reported signing or repository gate;
2. confirm the `release` environment contains all five secrets above;
3. run `bun install --frozen-lockfile` and `bun run check` from a clean clone;
4. run `bun run package:verify` and launch the generated `dist/mac-arm64/OpenBot Operador.app`;
5. confirm that the Windows x64 job passes on `codex/evolucao-apache`; it builds and launches the Windows package on
   a GitHub-hosted Windows runner;
6. smoke-test sign-in/setup, chat streaming, queues, attachments, agent messaging, browser control,
   context compaction, and the update popover;
7. confirm `CHANGELOG.md` describes the version and the working tree is clean;
8. create and push the version commit and tag only after CI passes on `codex/evolucao-apache`.

The unsigned local macOS package is a development artifact. It does not prove Gatekeeper,
notarization, or auto-update readiness. Those are proven only by the signed release workflow's
`codesign`, `spctl`, and `stapler` checks. The Windows package stays unsigned until Windows signing is
configured. Its SHA-256 checksum and GitHub build attestation prove which GitHub workflow built the
file, but they do not remove the Windows publisher warning.

After publishing the first signed fork build, keep one installed copy and use the first signed patch of the fork as the
end-to-end updater acceptance test: check, download, restart, and confirm the version changed without
losing local agents or queues. This cannot be proven with an unsigned development build because macOS
updaters require both versions to share a valid Developer ID signature.
