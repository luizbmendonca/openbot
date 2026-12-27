# Privacy

OpenBot is local-first and has no OpenBot-operated account, cloud backend, telemetry service, or
remote conversation store.

## Data stored on your Mac

- `~/OpenBot/Bots` contains one workspace per agent.
- `~/OpenBot/Shared` contains managed transfers shared between agents.
- `~/OpenBot/Downloads` contains files downloaded by the embedded browser.
- `~/Library/Application Support/OpenBot` contains agent metadata, message queues, attachment drafts,
  the shared browser profile, cookies, and application preferences.
- `agent-context.json` in that folder holds the notes you add to an agent in its Context tab. They
  are part of the instructions of the agent and of each thread that follows it, so the AI provider of
  each receives them with every message, until you remove them. What was already sent stays in the
  provider's history. The names of the last 20 notes and files you removed from an agent, not what
  they said, are kept there and sent too, so that it stops using them. Deleting the agent deletes all
  of this. A thread without an agent has none. A backup includes them. A note an agent suggests waits
  there for your answer; dismissing it deletes it.
- `agent-context/` in that folder holds a copy of each file you add there; your original is never
  changed. A second copy goes into the agent's own workspace, and into the one of each thread that
  follows it, in `bastion-context/`, where the agent can read it. Its AI provider receives what the
  agent reads from a file, when a task needs it. For a PDF, the text it contains is read on this
  computer and kept next to each copy. Removing a file deletes every copy and that text.
- `~/.codex` is owned by Codex CLI and contains its login and thread data. OpenBot does not copy or
  manage Codex credentials.
- `~/.claude` is owned by Claude CLI and contains its login and session data. OpenBot does not copy
  or manage Claude credentials.

Attachments copied into OpenBot remain in managed storage after their original file is moved or
deleted. All agents share the embedded browser profile, including cookies and website sessions.

## Network connections

OpenBot itself does not open a listening HTTP port. Network traffic may still occur when:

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

The account menu can export a local ZIP containing agent profiles, conversation snapshots, queues,
and managed message attachments. It intentionally excludes CLI credentials, browser cookies, and
agent workspace files.

The diagnostics export contains application and CLI versions, capability states, and aggregate queue
counts. It contains no conversations, visited URLs, account email, file contents, or local file paths.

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
