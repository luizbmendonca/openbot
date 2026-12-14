# Troubleshooting Bastion

## Bastion says agent CLI setup is required

Open Terminal and verify the CLI:

```bash
codex --version
```

If the command is missing, install Codex using the official installer:

```bash
curl -fsSL https://chatgpt.com/codex/install.sh | sh
```

Then run `codex login`, sign in with ChatGPT, fully quit Bastion, and open it again.

You can use Claude instead. Verify and install Claude CLI:

```bash
claude --version
curl -fsSL https://claude.ai/install.sh | bash
claude auth login
```

If Codex is installed in a non-standard location, launch Bastion with `OPENBOT_CODEX_PATH` set to
the absolute Codex executable path.

For a non-standard Claude location, set `OPENBOT_CLAUDE_PATH` to the absolute Claude executable path.

## Computer Use is unavailable

Computer Use requires a compatible local Codex plugin plus macOS Screen Recording and Accessibility
permissions. Open **System Settings → Privacy & Security**, grant the permissions requested by the
plugin, then restart Bastion. Bastion does not bypass macOS prompts or plugin safety hand-offs.

## "Bastion can't open this profile"

A newer Bastion wrote your data, and this version can't read part of it. Bastion stops instead of
resetting or overwriting anything, and the message names the version that wrote the profile. Install
that version or a newer one from [GitHub Releases](https://github.com/luizbmendonca/openbot/releases).
To go back to this version instead, restore an older backup or a `backups/before-*` copy by hand:
see [PROFILE.md](PROFILE.md#by-hand).

Bastion's own data is untouched by this check. Chromium's files in the same folder (browser cookies,
local storage) are opened by Electron before Bastion checks anything, so after going back to an
older version the embedded browser may have lost its website sign-ins: sign in again.

## Restore a backup

Choose **Restore from backup…** in the account menu and pick a ZIP made with **Back up data…**.
Bastion checks the file, says where your current data will be kept, and restarts. Your current data
moves to `~/Library/Application Support/OpenBot.before-restore-<time>` and
`~/OpenBot.before-restore-<time>`; nothing is deleted. Connect Gmail again afterwards: backups never
carry its app password.

A restore is refused when the backup is from a newer Bastion, is damaged, or is an export from an
earlier Bastion (`openbot-data.json`). If Bastion says the backup was not restored after the
restart, your data is as it was. [PROFILE.md](PROFILE.md) lists every file and how to restore by
hand.

## Reset Bastion

Quit Bastion before moving data, and consider **Back up data…** first. To reset application state
and the shared browser profile while keeping agent workspaces, move this folder somewhere safe:

```text
~/Library/Application Support/OpenBot
```

To also reset agent workspaces, managed transfers, and downloads, move this folder as well:

```text
~/OpenBot
```

Bastion creates fresh folders on the next launch. Review and back up their contents first. Do not
remove `~/.codex` or `~/.claude` unless you intentionally want to manage CLI login and history.

## Uninstall

Quit Bastion and remove `Bastion.app` from Applications. If you also want to remove local Bastion
data, follow the reset steps above. Agent CLIs and their data are independent and are not removed
with Bastion.

## Report a problem

Use [GitHub Issues](https://github.com/luizbmendonca/openbot/issues) for reproducible bugs. Include
the Bastion version, macOS version, Apple Silicon model, provider and CLI version, and minimal
reproduction steps. Never publish tokens, `~/.codex`, `~/.claude`, conversations, private files,
Electron user data, or full unreviewed diagnostics.
