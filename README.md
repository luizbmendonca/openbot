# OpenBot

[![CI](https://github.com/NorbertBodziony/openbot/actions/workflows/ci.yml/badge.svg)](https://github.com/NorbertBodziony/openbot/actions/workflows/ci.yml)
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
- Workflows: when a routine gets its reply, another agent continues the work in a session of its
  own, and the result is kept in Results and can be emailed once. They run only while the app is
  open. See [docs/WORKFLOWS.md](docs/WORKFLOWS.md).
- A persistent embedded browser that agents can open, inspect, and control.
- Optional Computer Use integration for macOS through a locally installed Codex plugin.
- Agent memory on your computer: a searchable record of each conversation, a notebook of decisions,
  facts and commitments, a short memory of how each job of several steps was done, and a notice that
  tells the agent where it was after an interruption. While an agent is idle, memory upkeep names those
  jobs, usually with a small model of the agent's own provider, and adds notes to its notebook if you
  turn that on. Naming jobs is on by default, both have one daily limit, and both can be turned off. See
  [Privacy](PRIVACY.md#agent-memory).
- Per-agent model, reasoning, profile, notification, browser, and panel state.
- Complete local backup and restore from the account menu.
- No OpenBot cloud backend, account system, telemetry service, or copied CLI credentials.

OpenBot is local-first, not offline-only. Codex connects to OpenAI, Claude connects to Anthropic,
visited pages use the network, and installed plugins may connect to their own services. Memory upkeep
sends excerpts of the jobs an agent did, and of its conversation if you turn on notes in the background,
to that agent's own provider in the background: see [what it sends, what it costs and how to turn it
off](PRIVACY.md#memory-upkeep).

## Install

Bastion supports macOS 12 or newer on Apple Silicon and Windows 10 or newer on x64 systems. Download
it from [GitHub Releases](https://github.com/luizbmendonca/openbot/releases).

### macOS

1. Download the latest `Bastion-*-arm64.dmg`.
2. Open it and drag Bastion to Applications.
3. Open Bastion. macOS blocks it the first time: the build is ad-hoc signed, without an Apple
   Developer ID. Open **System Settings → Privacy & Security** and choose **Open Anyway** next to
   the Bastion message, then confirm.

Updates: Bastion tells you when a new version is available and opens its download page. Download
the new DMG, quit Bastion, then drag Bastion to Applications, replacing the old one. Your data is
kept. On the first launch of a new version macOS may ask to allow access to **Bastion Safe Storage**
in the Keychain: choose **Always Allow**. That key protects the saved Gmail app password and the
embedded browser's cookies; without it you must enter the Gmail app password again and sign in to
websites again.

### Windows

1. Download the latest `Bastion-*-x64.exe`.
2. Run the installer and open Bastion.

> [!IMPORTANT]
> The Windows build is not code-signed. SmartScreen can show `Windows protected your PC` or
> `Unknown publisher`: choose **More info → Run anyway**. Check the release checksum or GitHub build
> attestation before you run the installer.

Updates download and install in the app.

### Your data

Agents, conversations and settings stay on your computer. **Back up data…** and **Restore from
backup…** in the account menu save and restore all of it. See [docs/PROFILE.md](docs/PROFILE.md) for
where each file lives and what a backup includes.

### Agent setup

Install at least one supported CLI. You can install both.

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

Development requires [Bun](https://bun.sh/) 1.3.11, Node.js 22.12 or newer, and at least one
supported agent CLI.

```bash
git clone https://github.com/NorbertBodziony/openbot.git
cd openbot
bun install --frozen-lockfile
bun run codex:doctor
bun run dev
```

`codex:doctor` checks the CLI version, App Server handshake, ChatGPT login, and Computer Use plugin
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
| `bun run test:workflows-e2e` | Build, then run the workflows scenario in the real app with a fake Codex and a fake Gmail. |
| `bun run test:codex` | Probe the real CLI handshake and account without starting a paid turn. |
| `bun run package` | Build an unpacked local ARM64 application. |
| `bun run package:verify` | Build and verify the real ARM64 app bundle, icon, metadata, ASAR, and fuses. |
| `bun run package:win` | Build an unpacked local Windows x64 application on Windows. |
| `bun run package:win:verify` | Build and verify the Windows x64 application on Windows. |
| `bun run release:preflight` | Verify version, changelog, and Git state before tagging. |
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

- `~/OpenBot/Bots/<bot-id>` — one working directory per agent.
- `~/OpenBot/Shared` — files intentionally shared between agents.
- `~/OpenBot/Downloads` — embedded-browser downloads.
- Electron `userData` (`~/Library/Application Support/OpenBot`) — bot metadata, queues, drafts,
  routines, workflows, research, email sends, attachment indexes, and agent memory: a record of each
  conversation with the agent's notebook and its memories of jobs, and the settings and daily use of
  memory upkeep. See [docs/PROFILE.md](docs/PROFILE.md).
- `~/.codex` — login and thread history managed exclusively by Codex CLI.
- `~/.claude` — login and session history managed exclusively by Claude CLI.

Electron communicates with local CLI processes over stdio. OpenBot also opens local HTTP ports that
listen only on this computer (`127.0.0.1`): a bridge that gives OpenBot's tools to Gemini and Grok
agents, and the memory and notebook tools to Codex conversations started without them; the webhook
of routines that have a key; and the browser's return from signing in to a server connected directly.
The bridge requires a secret. See [Privacy](PRIVACY.md#network-connections). The embedded browser uses
a separate sandboxed Electron session and cannot access `window.openbot` or managed local attachments.

## Security

Read [SECURITY.md](SECURITY.md) before reporting a vulnerability. Do not put credentials, private
files, conversation contents, or sensitive diagnostics in a public issue.

Full local access is an explicit current product decision, not a security boundary. Reports are
especially useful when remote content can reach Electron privileges, managed attachment paths can
escape their roots, IPC sender validation can be bypassed, or an agent can act outside the access
described above.

## Releases

Releases are tag-driven. `bun run release:patch`, `release:minor`, or `release:major` prepares the
version and changelog. After review, commit, preflight, and tag the release; pushing the tag builds an
ad-hoc signed macOS ARM64 release and an unsigned Windows x64 release in GitHub Actions and publishes
them on [luizbmendonca/openbot](https://github.com/luizbmendonca/openbot/releases). Installed builds
check GitHub Releases for updates: macOS opens the download page, Windows downloads and installs in
the app. The complete procedure is documented in [docs/RELEASING.md](docs/RELEASING.md).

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
