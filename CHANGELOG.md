# Changelog

All notable changes to Bastion will be documented here. The project follows
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- A workflow can wait for several routines that run once a day: one round per day opens at the
  first scheduled time, shows "1 of 2" and what is missing, and calls the step once, with every
  reply, when the last one arrives. Past its deadline a round shows as incomplete; close it without
  the step, or **Run again** a routine that failed. Results lists incomplete rounds and keeps the
  last complete result. Days missed while Bastion was closed show as a gap; nothing is caught up.
- A thread can follow an agent: choose one in the thread's header, or start with **New thread with an
  agent…**. From the next message the thread answers with that agent's name, role and prompt, keeps
  its own history, folder and model, and marks each change with a note. The agent's own conversation
  does not change. Deleting the agent leaves the thread without one.
- A workflow waits when the routine's agent delegates a research: the run shows "Waiting for
  research" and links to it, and the step starts once, after the agent answered with the result. The
  step receives the findings, their sources and what is still pending. A research that was cancelled
  or interrupted stops the run and says why. After a partial one, choose **Continue with partial
  result** or run the routine again; Results and the result's e-mail then say it is partial.
- A workflow step can delegate a research. The step shows "Waiting for research" without holding its
  agent's other steps, then answers in a second session with the findings and their sources: one
  result and one e-mail, after the research. The research never enters the agent's conversation.
  Stopping the step cancels it; closing Bastion while it runs stops the step with the reason.
- A thread can have routines, in its **Routines** tab or in Routines, by hand, on a schedule or from a
  webhook, and a workflow can continue from their result. Deleting the thread stops them; they can be
  pointed to another agent or thread.
- **Turn into agent…** makes an agent out of a thread, with a name, avatar, title and prompt of its
  own. It keeps its history, folder, model, queue and routines, and an agent it followed does not
  change. On Codex, an agent made from a thread started by an earlier version cannot message other
  agents in that conversation, and says so.
- Threads, delegated researches and workflow step attempts can join a group, each as its own voice, with
  **Add to group…** on the thread, in Subagents and in the open session. **New group** starts from any
  chat, already named after it; the chat stays as it was.
- When something in a group finishes a newer result, the group shows **There's a new result · Review**.
  Nothing joins until you use it, and each message shows which version of the excerpts it used.
- The Threads list filters **All**, **Threads** and **Groups**.

### Changed

- `groups.json` is now version 2. The version 1 file is kept as a copy until a group is deleted; an
  older Bastion refuses to open the new one. A participant now follows its agent's or thread's
  current name.
- `workflows.json` is now version 3 (a workflow may have several inputs, and a run may wait for
  delegated research). It is read from versions 1 and 2 and written as version 3 at the first
  change; an older Bastion refuses to open it.

### Fixed

- Opening a conversation while Bastion was still loading could erase the saved history of every
  conversation.
- On Codex and Claude, a change to an agent's prompt now reaches a conversation that already started.
  Both kept the instructions of the first message, also after a restart. On Claude, a command such
  as `/compact` sent right after the change still runs.
- Changing an agent's provider while it works no longer leaves its queue stuck: Bastion asks you to
  stop the current reply first. A message sent during the change goes to the new provider, and one
  cut off by a provider that stopped ends as interrupted instead of holding the next ones.
- Stopping a Claude reply no longer leaves "[Request interrupted by user]" or "No response
  requested." in the conversation as if someone had said it. Those already there are removed.
- Compacting a Claude conversation, with `/compact` or on its own, no longer shows Claude Code's
  summary and "Compacted" output as messages, nor repeats earlier replies. Those already there are
  removed.
- When the Claude API refuses a reply (usage limit, sign-in, credit or server error), the reply now
  fails instead of showing the error as something the agent said. On every provider, a failed
  message now says why next to "Failed", also after a restart. Bastion offers the
  switch to another provider, and routines, workflows and other agents do not take the error as a
  result.

## [0.4.0] - 2026-12-19

### Added

- Workflows: when a routine gets its reply, another agent continues the work with it. Create one
  from Workflows in the side menu or from "Use in workflow" on a routine, read the plan in
  plain words, then activate. Later edits stay a draft until activated again. Workflows run only
  while Bastion is open.
- Each run's step works in a session of its own, listed in the agent's Subagents tab; the agent's
  main conversation receives nothing. A failed or interrupted step is retried alone ("Retry
  step"), and a step that does not end can be stopped ("Stop step").
- Results in the side menu lists what each run produced, with links to the routine's reply and
  to the step session.
- A workflow can send each result to your own Gmail, exactly once per run, with a receipt. A send
  cut by a restart is checked in Gmail before anything is sent again.
- Connections: connect an internal or homemade MCP server, and MCP servers from any origin.
- Claude Haiku 4.5 is listed among the Claude connection's models.

### Changed

- A side menu of icons at the left edge of the window, always visible, opens Agents, Workflows,
  Routines, Results, Connections (MCP servers), Providers and Email in one click; these left the
  account menu, which keeps usage, updates, backup and feedback. Agents shows or hides the agent
  list.
- First-run setup asks you to add your providers instead of choosing one. Connect at least one
  to start, add as many as you like, and pick which one new agents use. Each provider connects
  with the same steps as the Providers screen.
- Providers being checked are listed under "Checking", apart from those not checked yet, and
  commands quoted in a provider's message show as code.

## [0.3.0] - 2026-12-14

### Added

- Gemini and Grok as agent providers, in beta, through the ACP adapter.
- A Providers screen that lists every provider, its status, and how to connect more.
- Connect any MCP server directly in Bastion, by address or command, without going through Codex.
- Conversation history across providers: switching an agent's provider keeps the conversation,
  with a transcript and one session per provider.

## [0.2.0] - 2026-12-14

### Added

- Routines: run an agent's task by hand, on a schedule (daily, by interval or weekdays, with an
  optional end date) or from a local webhook, with one delivery per run and a prompt about missed
  runs after reopening.
- Delegated research: an agent opens a child session to research and returns findings, sources
  and gaps; child sessions appear in the sidebar.
- Send a routine or conversation result by Gmail, with approval, receipt and no duplicate sends.
- GitHub Copilot as an agent provider, and a backup model with a confirmed switch.
- Guided agent creation with an editable prompt in the Context tab, and avatar choice on the name
  card.
- Installed builds show their version and origin (`luizbmendonca/openbot`) in the account menu.
  On macOS a new version is announced and its release page opens; on Windows it downloads and
  installs in the app.
- The first launch of a new version copies the profile into `backups/` (last three kept). A
  version that finds a profile written by a newer one lists what it can't read and changes nothing.
- Back up data… in the account menu saves a complete backup (format 2): agents, conversation
  snapshots, inbox, routines, research, connectors, email history, setup, and the `~/OpenBot/Bots`
  and `~/OpenBot/Shared` folders, with a SHA-256 checksum per file. The Gmail app password is never
  included; `node_modules` and `.git` folders are left out, and a backup over 65,534 files is
  refused before anything is written.
- Restore from backup… checks the backup (safe paths, checksums, versions this build reads), then
  restarts and swaps it in before anything opens. The data it replaces moves to
  `OpenBot.before-restore-<time>` folders; nothing is deleted. An interrupted restore resumes on the
  next launch and a failed one puts the data back.
- `docs/PROFILE.md` lists every file of the profile, what a backup includes, and how to restore by
  hand.

### Changed

- Show the product as Bastion: app and installer name, window title, setup and sidebar mark, and
  messages. User data stays in the existing `OpenBot` folders and the app id is unchanged.
- Use the 13 Bastion agent avatar shapes and an automatic color that follows each shape's approved
  palette. Saved legacy shapes are read as their Bastion equivalents.
- Download the Bastion icons and avatar pack at build time and verify them by SHA-256; builds
  without the art fall back to a "B" mark and the built-in silhouettes.

- Publish releases and look for updates on `luizbmendonca/openbot`.
- Replace the data export (format 1, `openbot-data.json`) with the complete backup; format 1 exports
  can't be restored.
- Install and update instructions for Bastion in the README, releasing and troubleshooting guides.
- Build the macOS release without a paid Developer ID; the release workflow can also run as a dry run.

### Fixed

- Wait for pending bot and mailbox writes when the agent service stops.

## [0.1.11] - 2026-08-16

### Added

- Render Markdown and plain web links with site favicons, safe fallbacks, and system-browser opening.

### Fixed

- Automatically unarchive stored Codex sessions before resuming work or reading conversation history.
- Use trusted Chromium input events and one consistent page and network identity in the embedded browser so X sign-in and account confirmation work.
- Send signed-out X landing pages to the stable login route while preserving signed-in sessions.

## [0.1.10] - 2026-08-14

### Fixed

- Detect Codex and Claude in current Windows installer locations and in npm paths that contain spaces.
- Report a CLI that exists but cannot start instead of incorrectly reporting it as not installed.

## [0.1.9] - 2026-08-14

### Fixed

- Allow Codex or Claude selection on the initial setup screen while provider checks run or setup is still required.

## [0.1.8] - 2026-08-14

### Added

- Add GitHub-hosted Windows x64 CI builds and unsigned NSIS release installers.
- Add Windows package launch, metadata, updater, and Electron fuse checks.

### Changed

- Publish macOS and Windows assets together only after both release jobs pass.
- Detect local Codex and Claude CLI installations and enable installed updates on Windows.
- Keep native window controls visible on Windows.

## [0.1.7] - 2026-08-14

### Changed

- Make the message composer grow up to six lines and preserve multiline typing and paste input.

### Fixed

- Prevent horizontal scrolling in chats and wrap long URLs and paths inside message bubbles.

## [0.1.6] - 2026-08-14

### Fixed

- Keep the first sent message visible and close onboarding after a successful send.

## [0.1.5] - 2026-08-14

### Changed

- Require an explicit model choice before a new empty agent can accept messages.
- Show the specialty step immediately after model selection and after creating an agent.
- Allow browser and settings panels to expand while keeping a usable conversation area.
- Close an agent settings panel when switching chats and use clearer provider marks in model pickers.

### Fixed

- Show complete Claude responses immediately when stream deltas are missing or incomplete instead of requiring a chat refresh.

## [0.1.4] - 2026-08-13

### Fixed

- Present embedded browser requests as standard Chrome requests so X login and signup flows work.
- Restart expired X onboarding routes from the stable login entry after an app restart.
- Persist embedded browser tabs, active tab selection, URLs, and agent ownership across app restarts.
- Revalidate top-level browser navigation to avoid stale cached pages.

## [0.1.3] - 2026-08-13

### Added

- Agent headers, settings, and onboarding now use one model picker with provider availability, CLI version, and account details.

### Changed

- Changing the preferred provider now updates the active account details and default model immediately.
- Development mode now watches source files for changes.

## [0.1.2] - 2026-08-13

### Changed

- New Claude agents now use Claude Opus 5 as their default model.
- Agent onboarding and runtime settings now use one consistent compact card layout.

### Fixed

- Creating an agent now opens its settings panel immediately.

## [0.1.1] - 2026-08-13

### Added

- Claude CLI support with automatic Codex and Claude availability checks.
- Per-agent provider and model selection during onboarding and in agent settings.
- First-launch provider selection with macOS permission status and later account-menu access.

### Changed

- Simplified provider selection to show clear availability without decorative provider cards.
- Development state reset now deletes `OpenBot Dev` state without creating a backup.

### Fixed

- Shutdown now waits for active queue writes before closing local storage.

## [0.1.0] - 2026-08-13

### Added

- Signed GitHub Releases update pipeline with in-app availability, download progress, and restart-to-install controls.
- Public repository documentation, community health files, CI, and draft release automation.
- Apache-2.0 licensing and an attribution notice for Norbert Bodziony.
- Local Codex App Server lifecycle and ChatGPT subscription authentication.
- Per-agent context-budget monitoring and proactive App Server thread compaction.
- Persistent agents with independent threads, workspaces, profiles, models, and reasoning settings.
- FIFO queues, agent-to-agent messaging, replies, reactions, attachments, and file transfers.
- Embedded browser control and optional macOS Computer Use integration.
- SolidJS desktop interface with resizable agent, browser, and settings panels.
- Explicit first-launch consent before the full-access Codex service can start.
- Local ZIP backups, privacy-safe diagnostics, release SBOMs, and multi-version macOS CI checks.

### Changed

- Standardized the product name and all user-facing branding as `OpenBot`.
- Replaced the remaining third-party-inspired avatar SVG with an original OpenBot placeholder mark.
