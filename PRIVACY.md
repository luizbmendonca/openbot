# Privacy

OpenBot is local-first and has no OpenBot-operated account, cloud backend, telemetry service, or
remote conversation store.

## Data stored on your Mac

- `~/OpenBot/Bots` contains one workspace per agent.
- `~/OpenBot/Shared` contains managed transfers shared between agents.
- `~/OpenBot/Downloads` contains files downloaded by the embedded browser.
- `~/Library/Application Support/OpenBot` contains agent metadata, message queues, attachment drafts,
  the shared browser profile, cookies, and application preferences.
- `memory/` in that same folder contains the memory record of each agent and of each standalone thread.
  See [Agent memory](#agent-memory).
- `~/.codex` is owned by Codex CLI and contains its login and thread data. OpenBot does not copy or
  manage Codex credentials.
- `~/.claude` is owned by Claude CLI and contains its login and session data. OpenBot does not copy
  or manage Claude credentials.

Attachments copied into OpenBot remain in managed storage after their original file is moved or
deleted. All agents share the embedded browser profile, including cookies and website sessions.

## Agent memory

OpenBot keeps a record of each agent's and each standalone thread's whole conversation, so that the
agent can search it later. The record is one database file per agent or thread:
`~/Library/Application Support/OpenBot/memory/<agent>/registro.sqlite` (on Windows,
`%APPDATA%\OpenBot\memory\<agent>\registro.sqlite`).

- It holds your messages, the agent's answers, and the agent's tool calls with their results, as the
  agent's provider gives them to OpenBot. Some providers shorten large outputs, and then the record
  may hold only part of them.
- It keeps no images, only the names of attached files, and never your answer to a question the agent
  marked as secret. No other private text is filtered out, and the file is not encrypted.
- If a conversation began before OpenBot kept this record, what tools returned before then is not in
  it.
- **A secret that a command prints stays in the record**, and in backups made after that. The same
  goes for a password or key you type in a message. If that happens, change the secret.
- It stays on your computer. What an agent finds when it searches its own record goes to its provider,
  like the rest of its conversation.
- A backup includes it, unless that record is over 1 GB or cannot be copied; OpenBot then tells you.
  So do the automatic copies made before an update, unless memory is over 200 MB or cannot be copied,
  and the folders a restore sets aside.
- Deleting the agent or the thread removes its record. Copies made before that still hold it: delete
  them too if you want nothing to remain.

[docs/PROFILE.md](docs/PROFILE.md) lists every file and copy.

## Network connections

OpenBot opens local HTTP ports for the uses below. They listen only on this computer (`127.0.0.1`),
so other computers cannot connect to them:

- **Tools for agents.** Gemini and Grok agents reach OpenBot's tools through a local bridge. A Codex
  conversation that was started without the memory tools, such as one from before OpenBot had them,
  gets those tools through a bridge of the same kind. Each conversation has its own secret, which
  OpenBot gives to the agent's program, and the bridge refuses any request without it.
- **Routine webhooks.** While a routine has a webhook key, OpenBot listens for its events. It refuses
  an event whose signature does not match that routine's key.
- **Sign-in to a server connected directly.** OpenBot listens for your browser to come back from the
  sign-in page, for five minutes at most, and accepts only the answer to that sign-in.

Network traffic may also occur when:

- the local Codex App Server connects to OpenAI;
- the local Claude Agent SDK connects to Anthropic through Claude CLI;
- you or an agent visits a page in the embedded browser;
- a locally installed Codex plugin connects to its service;
- an installed build checks GitHub Releases for updates;
- you open an explicitly labeled external support or setup link.

Account usage shown in OpenBot is requested through the local Codex App Server. OpenBot does not send
that usage to its maintainer.

## Agent access

Agents currently use `danger-full-access` with `approvalPolicy: never`. They can read and modify local
files, run programs, use the network, and control the embedded browser without an OpenBot confirmation
dialog. This is an explicit product behavior, not a host security boundary. Keep backups and do not
give an agent a task you would not allow a local command-line tool to perform.

On first launch, OpenBot explains this access and does not start the agent services until you
explicitly accept it. The acceptance record stays in OpenBot's local application-support directory.

Computer Use is provided by a separately installed local Codex plugin. macOS permission prompts and
any plugin safety hand-offs remain controlled by macOS and that plugin.

## Exports

The account menu can save a backup: a local ZIP containing agent profiles, conversation snapshots,
agent memory, queues, email history, managed message attachments, and agent workspace files. It is not
encrypted. It intentionally excludes CLI credentials, browser cookies, the Gmail app password, and the
access of servers connected directly.

The diagnostics export contains application and CLI versions, capability states, aggregate queue
counts, and four numbers about agent memory: records, events, bytes, and records that could not be read. It contains no conversations, visited URLs, account email, file contents, or local file paths.

## Delete your data

Quit OpenBot, then remove the OpenBot folders listed above. Removing
`~/Library/Application Support/OpenBot` also removes the embedded browser's cookies and logins.
Removing `~/OpenBot` removes agent workspaces, transfers, and downloads. OpenBot does not delete
`~/.codex` or `~/.claude`; use each CLI's own controls if you also want to remove its local data.

Review folders before deleting them and keep a backup of anything you need. Deleted OpenBot data is
not recoverable through an OpenBot cloud service because no such service exists.

## Questions

Use [GitHub Discussions](https://github.com/NorbertBodziony/openbot/discussions) for privacy questions.
Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), without attaching
credentials, conversations, or unrelated private files.
