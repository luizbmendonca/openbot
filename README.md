# OpenBot Operador

[![CI](https://github.com/luizbmendonca/openbot/actions/workflows/ci.yml/badge.svg)](https://github.com/luizbmendonca/openbot/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

OpenBot is a local-first desktop workspace for persistent AI teammates. It supports the local
[Codex App Server](https://learn.chatgpt.com/docs/app-server) and
[Claude Code](https://code.claude.com/docs/en/overview). It gives every agent its own workspace and
conversation, and provides local queues, file transfers, an embedded browser, and agent-to-agent
messaging in one desktop app.

> [!WARNING]
> OpenBot is a development preview. Agents currently run with `danger-full-access` and
> `approvalPolicy: never`. They can read and modify files, run commands, use the network, and control
> the embedded browser without per-action confirmations after the explicit first-launch consent.
> Run only agents and tasks you trust, keep backups, and review [Security](#security) before use.

## What works

- Persistent agents backed by independent Codex or Claude threads and local workspaces.
- Per-agent context monitoring with automatic compaction before long threads exhaust the model window.
- FIFO message queues with pause, resume, cancellation, and crash-safe persistence.
- Agent-to-agent messages, replies, reactions, images, and managed file transfers.
- A persistent embedded browser that agents can open, inspect, and control.
- Optional Computer Use integration for macOS through a locally installed Codex plugin.
- Per-agent model, reasoning, profile, notification, browser, and panel state.
- Local data and privacy-safe diagnostics exports from the account menu.
- No OpenBot cloud backend, account system, telemetry service, or copied CLI credentials.

OpenBot is local-first, not offline-only. Codex connects to OpenAI, Claude connects to Anthropic,
visited pages use the network, and task integrations use their configured services. For Codex,
OpenBot exposes its embedded browser, agent messaging, the selected strategy’s memory tool and,
when installed and permitted on macOS, the bundled Computer Use plugin. It checks the active MCP
catalog when opening a session, before each model turn and before compaction. Models that expose
these tools through Codex’s local JavaScript dispatcher use the same conversation permissions. The first turn after this change starts a fresh
Codex session for an older conversation and keeps its OpenBot history. Web research uses OpenBot’s
browser and task-scoped research flow. This catalog check was validated with Codex CLI
`0.171.0-alpha.13.2`. If startup reports an unsupported feature or the CLI lacks `config/read`
or `mcpServerStatus/list`, update the local Codex CLI and retry the conversation.

## Install

PR #5 builds the individual operator pilot from the fork’s Apache-2.0 baseline at upstream v0.1.11 (`e9cae2a`). The implementation targets `codex/operador-individual`; `a6fe240` is a separate Apache snapshot used for comparison and migration. For a local build, the pilot was verified with Bun 1.3.11 and Node 22.23.2, then run `bun install --frozen-lockfile` and `bun run dev`. On Apple Silicon, `bun run dist:mac` creates the pilot disk image under `dist/`. The pilot has separate development and installed profiles. Use `--user-data-dir=/absolute/path` when launching the desktop with disposable data. The local development build (`bun run dev` or `bun run build:pilot`) includes the pinned Siesta engine. Downloadable builds offer Native and OpenBot and show the availability reason for Siesta. The upstream revision declares a private license. See [Siesta 0.1.2](https://github.com/langwatch/siesta/blob/881bc46028bdc095b1451c3a7705e23a7506611e/README.md#license). For a pilot build, follow [Development](#development) or download the artifact from the [fork’s CI runs](https://github.com/luizbmendonca/openbot/actions/workflows/ci.yml). Select the manual run for the implementation commit. Its artifacts include `macos-e01-arm64` and, with Windows inference enabled, `windows-e01-installers`. Extract the archive and check its bundled `SHA256SUMS` (`shasum -a 256 -c SHA256SUMS` on macOS or `Get-FileHash -Algorithm SHA256` on Windows). The artifacts are retained for seven days. Release signing and notarization are tracked separately in the execution report.

In agent settings, choose a local or hosted model, inspect task memory and its sources, authorize research pages, manage skill versions and configure workflow deliveries. The [pilot execution report](docs/evolucoes/operador-individual/EXECUCAO.md) covers all 31 scenarios, measured results, installer checksums and the remaining account and platform checks.

OpenBot supports macOS 12 or newer on Apple Silicon and Windows 10 or newer on x64 systems.

### macOS

1. Download the signed `OpenBot-Operador-*.dmg` when available from [fork releases](https://github.com/luizbmendonca/openbot/releases).
2. Drag OpenBot to Applications and open it.

### Windows

1. Download the `OpenBot-Operador-*-x64.exe` when available from [fork releases](https://github.com/luizbmendonca/openbot/releases).
2. Run the installer and open OpenBot.

Install subsequent Windows versions with the NSIS installer. Automatic updates on Windows require a signed publisher for this channel.

> [!IMPORTANT]
> The Windows preview is not code-signed. Windows can show an `Unknown publisher` or SmartScreen
> warning. Check the release checksum or GitHub build attestation before you run the installer.

### Agent setup

Choose an installed local model or configure a provider. For the original Codex or Claude runtimes, install the corresponding CLI.

Codex CLI on macOS:

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

Claude CLI on macOS:

```bash
curl -fsSL https://claude.ai/install.sh | bash
```

On Windows, install the native CLI and make sure `codex` or `claude` is available in PowerShell.
Claude Code also requires Git for Windows. Then run `codex login` or `claude auth login` and restart
OpenBot. Each available provider appears in the agent model list.

Bun and Node.js are not required when using an installed release. Screen Recording and Accessibility
permissions are needed only for the optional Computer Use plugin.

OpenBot uses the existing local CLI login. It does not copy tokens from `~/.codex` or `~/.claude`.
See the official Codex and Claude authentication documentation for account setup.

For setup problems, data reset, and uninstall instructions, see
[Troubleshooting](docs/TROUBLESHOOTING.md). OpenBot's data and network behavior is documented in
[Privacy](PRIVACY.md).

## Development

The pilot used [Bun](https://bun.sh/) 1.3.11 and Node.js 22.23.2. For chat, configure a supported model in the desktop or install the CLI for your chosen native provider.

```bash
git clone --branch codex/implementacao-operador-individual https://github.com/luizbmendonca/openbot.git
cd openbot
bun install --frozen-lockfile
bun run dev
```

For a Codex setup, `bun run codex:doctor` checks the CLI version, App Server handshake, ChatGPT login, and Computer Use plugin
without starting a model turn.

To reset only the local development state, quit the dev app and run `bun run dev:reset`. The command
deletes the development state. It does not change agent workspaces or CLI sessions.

## Commands

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start Electron with renderer HMR. |
| `bun run dev:reset` | Delete the local development state. |
| `bun run check` | Run Biome, both typechecks, offline tests, the browser smoke test, and the production build. |
| `bun run test:backend` | Run backend tests only. |
| `bun run test:browser` | Run the local embedded-browser smoke test. |
| `bun run test:codex` | Probe the real CLI handshake and account without starting a paid turn. |
| `bun run package` | Build the local ARM64 application and the ZIP that generates its fork update metadata. |
| `bun run package:verify` | Build and verify the real ARM64 app bundle, icon, metadata, ASAR, and fuses. |
| `bun run package:win` | Build an unpacked local Windows x64 application on Windows. |
| `bun run package:win:verify` | Build and verify the Windows x64 application on Windows. |
| `bun run release:preflight` | Verify version, Git state, Apple signing, and GitHub release secrets before tagging. |
| `bun run dist:mac` | Build unsigned local ARM64 DMG and ZIP update artifacts. |
| `bun run dist:win` | Build an unsigned Windows x64 NSIS installer on Windows. |
| `bun run release:patch` | Create the next patch version commit and tag. |
| `bun run test:filesystem` | **Online/manual:** run a real full-access Codex filesystem turn. |
| `bun run test:imagegen` | **Online/manual:** run a real full-access image-generation turn. |

The normal `check` command is offline and uses a fake App Server. Manual smoke scripts may use the
signed-in subscription and must not run in CI.

## Architecture

```text
Electron main
├── local Codex App Server process over stdio JSONL
├── local Claude Agent SDK session over stream JSON
├── persistent bot and mailbox stores
├── secure typed IPC handlers
└── sandboxed WebContentsView browser host
    ↕ typed preload bridge
SolidJS renderer
```

- `src/main` owns the Electron lifecycle, window security, local protocol, and IPC registration.
- `src/backend` owns provider adapters, persistence, message scheduling, transfers, and the browser host.
- `src/preload` exposes only the typed `window.openbot` API.
- `src/renderer` contains the SolidJS interface.
- `src/shared` contains process-boundary contracts.

## Local data and network boundaries

- `~/OpenBot Operador/Bots/<bot-id>` — one working directory per agent.
- `~/OpenBot Operador/Shared` — files intentionally shared between agents.
- `~/OpenBot Operador/Downloads` — embedded-browser downloads.
- Electron `userData` — on macOS, `~/Library/Application Support/OpenBot Operador`; on Windows, `%APPDATA%\OpenBot Operador`. Includes bot metadata, mailbox, per-task databases in `task-memory/`, research and workflow receipts. Development uses `OpenBot Operador Dev` in both profile and workspace paths. With `--user-data-dir=/absolute/path`, the profile lives there and workspaces are in its `Workspace/` subdirectory.
- `~/.codex` — login and thread history managed exclusively by Codex CLI.
- `~/.claude` — login and session history managed exclusively by Claude CLI.

Electron communicates with local CLI processes over stdio. Enabling a workflow webhook starts an HTTP listener on IPv4 loopback (`127.0.0.1`). The first activation selects an available port and stores it for the next launch. Copy the origin from workflow settings. The listener accepts signed workflow events while the desktop is running. The embedded browser uses a separate sandboxed Electron session and cannot access
`window.openbot` or managed local attachments.

## Security

Read [SECURITY.md](SECURITY.md) before reporting a vulnerability. Do not put credentials, private
files, conversation contents, or sensitive diagnostics in a public issue.

Full local access is an explicit current product decision, not a security boundary. Reports are
especially useful when remote content can reach Electron privileges, managed attachment paths can
escape their roots, IPC sender validation can be bypassed, or an agent can act outside the access
described above.

## Releases

Releases are tag-driven. `bun run release:patch`, `release:minor`, or `release:major` prepares the
version and changelog. After review, commit, preflight, and tag the release; pushing the tag builds a
signed and notarized macOS ARM64 release and an unsigned Windows x64 release in GitHub Actions.
Installed macOS builds check the fork’s GitHub Releases channel. The account menu offers a download, then a restart after Squirrel verifies the signature. Windows uses manual NSIS upgrades and Linux uses manual AppImage replacement. [Release procedure and signing requirements](docs/RELEASING.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). By contributing, you agree that your contribution is licensed
under Apache-2.0. Community behavior is governed by the [Code of Conduct](CODE_OF_CONDUCT.md).

## License and attribution

Copyright 2026 Norbert Bodziony.

Licensed under the [Apache License 2.0](LICENSE). You may use, modify, and distribute the code under
that license, provided its license and attribution notices are preserved. See [NOTICE](NOTICE).

OpenBot is an independent open-source project and is not affiliated with, endorsed by, or
sponsored by OpenAI. OpenAI, ChatGPT, and Codex are used only to describe compatibility with their
respective products and services.
