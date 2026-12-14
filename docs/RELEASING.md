# Releasing Bastion

Releases are published through GitHub Releases on `luizbmendonca/openbot`. GitHub Actions builds
both platforms; release packages are not built on a developer machine.

Both platforms ship without paid code signing for now:

- **macOS ARM64** builds carry only the ad-hoc signature that Apple Silicon requires. They are not
  signed with a Developer ID or notarized. On first launch macOS blocks the downloaded app; the user
  allows it in System Settings > Privacy & Security > Open Anyway, or runs
  `xattr -cr /Applications/Bastion.app`. The app cannot replace itself: when a new version is out
  it tells the user and opens the release page, and the user quits Bastion, then drags the new
  Bastion over the old one in Applications. Data is kept. macOS may then ask for **Bastion Safe
  Storage** in the Keychain; **Always Allow** keeps the saved Gmail app password and the embedded
  browser's cookies (website sign-ins) readable.
- **Windows x64** builds use an unsigned NSIS installer. Users can see an `Unknown publisher` or
  SmartScreen warning (**More info → Run anyway**). Updates download and install in the app.

The release workflow checks that each package has the expected signing state, so an unexpected signing
configuration fails before publication. To add paid signing later, set a Developer ID identity and
notarization in `electron-builder.yml` with the Apple secrets in a `release` environment, or Windows
signing with Azure Artifact Signing or an Authenticode certificate, and replace the unsigned checks.

## Dry run

Run the **Release desktop** workflow manually from `main` (Actions > Release desktop > Run workflow).
It builds and verifies both packages and keeps them as workflow artifacts for seven days, without
creating a tag or a GitHub Release.

## Publish a version

Start from a clean, up-to-date `main` branch. For the first release, `package.json` and
`CHANGELOG.md` are already prepared as `0.1.0`; after CI passes, create its annotated tag directly:

```bash
git tag -a v0.1.0 -m "Bastion v0.1.0"
git push origin v0.1.0
```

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
git push origin main
bun run release:preflight
git tag -a vX.Y.Z -m "Bastion vX.Y.Z"
git push origin vX.Y.Z
```

Pushing the version tag runs the **Release desktop** workflow (`.github/workflows/release.yml`).

The workflow:

1. verifies the tag matches `package.json`;
2. runs the complete offline repository check;
3. builds ad-hoc signed ARM64 DMG and ZIP artifacts on a GitHub macOS runner;
4. builds an unsigned Windows x64 NSIS installer on a GitHub Windows runner;
5. verifies each unpacked application, update metadata, and the expected signing state;
6. generates platform SPDX SBOMs and GitHub build-provenance attestations;
7. publishes one non-draft GitHub Release only after both platform jobs pass.

Users can verify a downloaded artifact with
`gh attestation verify <file> --repo luizbmendonca/openbot`.

Installed Bastion builds check for updates shortly after launch and every four hours, and from
**Check for Updates…** in the app menu. On macOS the account popover and the menu say a version is
available and open its release page; nothing is downloaded. On Windows the update downloads in the
app and installs on restart or quit. The first launch of each new version copies the profile into
`backups/` (see [PROFILE.md](PROFILE.md)); a version that finds a profile written by a newer one
refuses to open it instead of resetting it.

If a release is bad, publish a newer patch version. Do not replace an already published version with
different binaries.

## Preflight checklist

Before creating the first tag or any later release:

1. run `bun run release:preflight` and resolve every reported repository gate;
2. run the release dry run above on `main` and confirm both platform jobs pass;
3. run `bun install --frozen-lockfile` and `bun run check` from a clean clone;
4. run `bun run package:verify` and launch the generated `dist/mac-arm64/Bastion.app`. The packaged
   app always uses the real data folder (`~/Library/Application Support/OpenBot`), so its smoke test
   and your launch open your own profile, and a newer build may migrate it. Prefer the CI run of
   this step; if you run it locally, choose **Back up data…** in the installed Bastion first;
5. confirm that the Windows x64 job passes on `main`; it builds and launches the Windows package on
   a GitHub-hosted Windows runner;
6. smoke-test sign-in/setup, chat streaming, queues, attachments, agent messaging, browser control,
   context compaction, the update popover, and backup and restore from the account menu;
7. confirm `CHANGELOG.md` describes the version and the working tree is clean;
8. create and push the version commit and tag only after CI passes on `main`.

Checksums and GitHub build attestations prove which workflow built each file. They do not remove
the macOS Gatekeeper prompt or the Windows publisher warning.
