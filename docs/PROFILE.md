# Your Bastion profile

Everything Bastion keeps lives on your computer. This page lists where, what a backup holds, and how
to restore one.

## Where your data is

### App data (userData)

- macOS: `~/Library/Application Support/OpenBot`
- Windows: `%APPDATA%\OpenBot`

The folder keeps its pre-Bastion name so updates never move or orphan your data. A development build
uses `OpenBot Dev` instead.

A backup carries every item of this table that is not marked "Not in a backup".

| Item | What it holds |
| --- | --- |
| `bots.json` | Agents: name, role, instructions, model, avatar, workspace path, the provider thread id and a snapshot of each conversation; for a thread, the agent it follows and when that changed. |
| `conversation-log.json` | The text of each agent's and thread's conversation, word for word: what you or your routines wrote, what the agent answered, and the messages between it and other agents, with their times and the names of attached files. It keeps the newest 2,000 messages of each, up to 4 million characters. Deleting an agent or a thread removes its part; what it wrote to other agents stays in theirs. |
| `mailbox.json` | Inbox and queues: messages between you and agents, deliveries and their state, attachment indexes. |
| `routines.json` | Routines: schedules, webhooks, missed runs. |
| `research.json` | Delegated research runs and their state. |
| `research/` | Each research run's captures and its own copy of the research chat. |
| `workflows.json` | Workflows, their versions and their runs, with each run's result. See [WORKFLOWS.md](WORKFLOWS.md). |
| `workflows/` | The saved chat of each workflow step session. |
| `groups.json` | Groups: who takes part, the parts of an agent's conversation you chose to share, what was said, the rounds, and the actions proposed. The shared parts are copies: deleting the agent does not remove them. |
| `group-voices/` | An empty folder for each group whose voices have run: they run there. Not in a backup. |
| `connections.json` | Connectors (MCP servers) the agents may use. Holds no secret values. |
| `connection-secrets.json` | The access of servers connected directly: keys, sign-ins, secret values, and addresses that hold a secret. Each is encrypted by the OS keychain. It belongs to the connector, not to an agent: removing the connector removes it, deleting an agent does not. Not in a backup. |
| `connection-origins.json` | Where Bastion found connectors: the program or file on this computer, and the path it reads there. No secret values. Deleting an agent does not change it. |
| `publication.json` | The connected Gmail address, its app password encrypted by the OS keychain, and every email send. |
| `openbot-setup-v2.json` | First-launch setup: the preferred provider. |
| `openbot-browser-state-v1.json` | Embedded browser tabs. |
| `attachment-drafts/` | Files attached to a message you have not sent yet. |
| `memory/` | Agent memory: one folder per agent, and per standalone thread, with `registro.sqlite`, a database with the searchable record of that agent's or thread's whole conversation, tool calls and results included, and its notebook, and its memories of the jobs it did. Of the tools used before the update that brought agent memory, it has what Bastion could read from the provider, which may be shortened or nothing: see [Privacy](../PRIVACY.md#tool-results-from-before-the-update). While Bastion runs, SQLite keeps `registro.sqlite-wal` and `registro.sqlite-shm` beside it, and the latest writes are only there. |
| `memory-removed-<id>/` | The memory of an agent or thread you deleted, on its way out. It is there for a moment; when Bastion cannot remove all its files at once, what is left can still hold the record, the notebook and the memories of jobs, and Bastion tries again at each launch. If `memory/` is a link to another disk, this folder can be beside the folder it links to. Not in a backup. |
| `memory.json` | The format version of the `memory/` folder. |
| `memory-work.json` | Memory upkeep, the jobs Bastion labels and, when that is turned on, the notes it adds while an agent is idle: whether each of the two is on, their one daily limit, and today's runs with what kind each was, how it ended, how many notes or job labels were accepted and how many refused, the tokens it used and whether that is an estimate, and a random id of the run. It also holds agent ids, the agents waiting for their turn, provider and model names, times, and when each of the two was last switched on: no text and no agent's name. |
| `upkeep-requests/` | An empty folder for each request that memory upkeep makes on Codex, there only while the request runs. One left by a crash is removed at the next launch. Not in a backup. |
| `profile.json` | Which Bastion version last wrote this profile, each file's version and, after a restore, where it came from. |
| `research.v1.bak.json` | A copy of `research.json` in its first format, written once when Bastion migrated it. Kept, never read. Not in a backup. |
| `restore-pending.json` | A restore you confirmed that runs (or resumes, or rolls back) at the next launch. Present only until it finishes. Not in a backup. |
| `restore-staging-<time>/` | The checked backup waiting for that restore. Removed when the restore finishes or is abandoned; one left by a crash (its name can end in `.partial`) is removed at a later launch. Not in a backup. |
| `restore-failed-<time>.json` | The record of a restore that was rolled back or could not run. Your data is as before it; safe to delete. Not in a backup. |
| `backup-snapshots-<id>/` | Copies of agent memory made while a backup is being written. Removed when the backup ends; one left by a crash is removed at the next launch. Not in a backup. |
| `backups/before-<version>-<time>/` | Automatic copies taken before a new version first opens the profile. One left half made by a crash (`.before-<version>-<time>.partial/`) is removed at the next launch. Not in a backup. |
| `acp-sessions/` | For each Gemini and Grok session: the ids of the session and its turns, how each turn ended, the length and a digest (a fingerprint) of what was sent, whether files were attached, and the path of the agent's folder. No text of any message. Not in a backup. |
| `copilot-runtime/` | The GitHub Copilot runtime Bastion downloads. Rebuilt when missing. Not in a backup. |
| `<file>.<id>.tmp` | A new copy of one of the `.json` files above, while Bastion writes it. A crash or a failed write can leave it there with everything the file holds, conversations included. Bastion does not remove it, not even when you delete the agent: quit Bastion and delete it yourself. Not in a backup, unless it is inside `research/` or `workflows/`. |
| `.updaterId` | A random id that the update check makes for this installation, in an installed build. It goes to GitHub with each check for updates. Not in a backup. |
| Everything else | Chromium's own files: browser cookies, sign-ins, cache, local storage (with the size of Bastion's panels). Not in a backup. |

### Agent files

- `~/OpenBot/Bots/<agent>` (Windows: `%USERPROFILE%\OpenBot\Bots`): each agent's workspace.
- `~/OpenBot/Threads/<thread>`: each standalone thread's workspace. Deleting the thread removes it.
- `~/OpenBot/Shared`: files shared between agents, including message transfers.
- `~/OpenBot/Downloads`: embedded browser downloads.

### Elsewhere

- **Keychain item "Bastion Safe Storage"** (macOS): the key that encrypts the Gmail app password and
  the access of servers connected directly (`connection-secrets.json`). Windows uses DPAPI
  for your user account.
- **Provider CLI homes**: `~/.codex` (Codex) and `~/.claude` (Claude) hold your provider sign-ins and
  the full history of every conversation. Bastion reads them but does not own them. GitHub Copilot
  keeps its history in `~/.copilot`; Gemini and Grok may keep theirs in `~/.gemini` and `~/.grok`.
  A folder is elsewhere if you moved it with the program's own variable, such as `CODEX_HOME`.
  What Bastion adds to an agent's turns is in that history too, and deleting the agent does not remove
  it: see [Privacy](../PRIVACY.md#the-providers-own-copy).

## Back up

Open the account menu (your name at the bottom of the sidebar) and choose **Back up data…**. Bastion
saves one ZIP file with:

- `manifest.json`: format version 2, Bastion version, date, platform, each file's version, and a
  SHA-256 checksum for every file.
- `userData/`: every item of the table above that is not marked "Not in a backup".
- `workspace/`: `~/OpenBot/Bots`, `~/OpenBot/Threads` and `~/OpenBot/Shared`.

While Bastion writes the ZIP, it is called `.<name>.<id>.partial` in the folder you chose; a Mac hides
files with such a name. A crash can leave it there with your data in it. Bastion does not remove it:
delete it yourself.

Agent memory is saved as a complete copy of each agent's `registro.sqlite`, taken while Bastion
runs: one file that opens on its own and holds everything recorded up to that moment. The
`registro.sqlite-wal` and `registro.sqlite-shm` files are never copied. Bastion makes these copies
in `backup-snapshots-<id>/` inside the app data folder and removes them when the backup ends, so a
backup needs free disk space there for one more copy of your agents' memory while it runs. Everything
below about an agent's memory holds for a standalone thread's too.

A backup never includes:

- **the Gmail app password.** It is encrypted for this computer's keychain and should not travel in
  a file. After a restore, Gmail shows as not connected: connect it again with the app password.
  Emails waiting to send wait for that connection.
- **the access of servers connected directly** (`connection-secrets.json`). After a restore on another
  computer, connect those servers again.
- **provider history and sign-ins** (`~/.codex`, `~/.claude`, `~/.copilot`, `~/.gemini`, `~/.grok`).
  See [Restoring on another computer](#restoring-on-another-computer).
- browser cookies and sign-ins, `~/OpenBot/Downloads`, the automatic copies in `backups/`,
  `node_modules` and `.git` folders, links (symlinks), and single files over 1 GB. The last four are
  listed in the manifest under `skipped`. A `.git` folder holds a repository's history, which you
  can clone again from its remote; the files checked out next to it are backed up.

The 1 GB limit applies to an agent's memory too: a `registro.sqlite` over it, or one Bastion could
not copy, is left out and listed under `skipped`, and the rest of the backup is saved. So is memory
you moved elsewhere and left a link to: Bastion does not follow the link. The **Backup saved**
message names the agents and threads whose memory was left out, then anything else. When `memory/`
itself is a link, it names all of them, whether or not they had memory yet. A `memory.json` that
Bastion cannot read is left out as well; a restore works without it. Old tool results that Bastion copied
from the provider count too, and nothing limits how many: they can take a record over 1 GB.

A backup larger than 3.5 GB, or with more than 65,534 files and folders, is refused before anything
is written. Move large files or repositories out of `~/OpenBot/Bots`, `~/OpenBot/Threads` and
`~/OpenBot/Shared` and try again. When agent memory is part of the cause, the message says how large
it is. If moving files would not be enough, quit Bastion and copy the app data folder and `~/OpenBot`
yourself.

### Deleted agents and older copies

Deleting an agent or a thread removes its memory from the profile, not from copies made before.
Backups, the automatic copies in `backups/` and `before-restore` folders still hold its record, as
they hold the rest of its data. Delete those copies too if nothing of it should remain. The provider's
program keeps a copy of the agent's turns as well, which Bastion does not remove: see
[Privacy](../PRIVACY.md#the-providers-own-copy). An agent deleted while a backup is being written may be
in that backup or not.

**More of a deleted agent stays in Bastion's own files:**

- **Its folder** in `~/OpenBot/Bots`, with every file in it. The folder is named after the agent's id,
  such as `bot-…`, not after the name you gave it.
- **Its routines**, in `routines.json`. They no longer run, and **Routines** shows them with "Deleted
  agent".
- **Its research**, in `research.json` and `research/`: the questions, the text and pictures of the pages,
  the results and the chats. `research.v1.bak.json`, when it is there, can hold older runs.
- **The workflows that used it, with their runs**, in `workflows.json` and `workflows/`: the reply of its
  routine, and the chat and result of each step it did.
- **What it and other agents wrote to each other**, in the conversations and the memory of those agents.
  The files it sent them stay in `~/OpenBot/Shared/Transfers`.
- **The emails made from its answers**, in `publication.json`, with their text.
- **Files it saved anywhere else**, such as `~/OpenBot/Shared` and `~/OpenBot/Downloads`, and the tabs it
  left open in the embedded browser, with that browser's cookies and sign-ins.

Deleting a standalone thread does remove its folder. A thread has no routines or workflow steps and cannot
write to agents, but its research, the emails made from its answers, the files it saved elsewhere and its
browser tabs stay in the same way.

If nothing of it should remain, remove these yourself:

- Delete its folder in `~/OpenBot/Bots` and the files it saved elsewhere.
- Close its browser tabs before you delete it: afterwards the app no longer shows them. To remove them
  then, quit Bastion and delete `openbot-browser-state-v1.json`, which holds the tabs of all your agents.
- Delete its routines in **Routines**. The request of each time a routine ran still stays in
  `routines.json`.
- The app cannot delete one research run, one workflow run or one email. Removing a workflow keeps its
  runs. To remove them, quit Bastion and delete `research.json`, `research.v1.bak.json` and `research/`;
  `workflows.json` and `workflows/`; `publication.json`; and `routines.json`. **Each of these holds what
  belongs to all your agents**: you also lose the others' research, every workflow and every routine, and
  Gmail has to be connected again.
  **Never delete `publication.json` without `routines.json`**: Bastion would no longer know which results it
  has emailed, and once Gmail is connected again, it emails you again the past results of your other agents'
  routines that email their result, and their texts are back in the file.
- What other agents have of it goes only when you delete those agents too.

## Restore

### In the app

Choose **Restore from backup…** in the account menu and pick a backup ZIP. Bastion checks it first:
every path must belong to the profile, every checksum must match, and every file must be readable by
this version. A backup from a newer Bastion, a damaged file, or an export from an earlier Bastion
(format 1, `openbot-data.json`) is refused and nothing changes.

Bastion then tells you where your current data will go and restarts. Before anything opens, it moves:

- the items of the table above that a backup carries to `<userData>.before-restore-<time>` next to the
  app data folder, for example `~/Library/Application Support/OpenBot.before-restore-20261215T093000000Z`;
- `~/OpenBot/Bots`, `~/OpenBot/Threads` and `~/OpenBot/Shared` to `~/OpenBot.before-restore-<time>`;

and puts the backup's files in their place. Nothing is deleted. What the table marks "Not in a
backup", such as Chromium's files, `connection-secrets.json` and `backups/`, is not moved, and neither
is `~/OpenBot/Downloads`. If the restart is interrupted, the next launch finishes the restore; if a
move fails, Bastion puts your data back and says the backup was not restored. If putting it back is
interrupted too, the next launch finishes putting it back, never the restore.

Agent memory moves as a whole folder, so a restored `registro.sqlite` is never left next to a
`-wal` file of the memory it replaced. A backup made before Bastion kept agent memory has none: the
restore moves your current `memory/` and `memory.json` aside with everything else and puts nothing
in their place.

- A backup that carries `-wal`, `-shm` or `-journal` files in `memory/`, or a `registro.sqlite` under
  another spelling, was not made by Bastion and is refused.
- A backup whose `memory.json` has no valid version is refused as damaged. So is one with a
  `registro.sqlite` that is neither empty nor an SQLite database. Bastion checks only how the file
  starts, not everything in it.
- The memory of an agent or thread that the backup's `bots.json` does not list is not restored.
- If the backup was saved without an agent's memory, the confirmation names that agent before you
  restore. Its current memory goes to the `before-restore` folder with everything else.

**With an older Bastion.** A version from before agent memory does not know `memory/`:

- It refuses a backup that holds memory, with the message "This file isn't a Bastion backup". The
  backup is fine: restore it with a newer Bastion.
- When it restores an older backup, it leaves your current `memory/` and `memory.json` where they
  are. A newer Bastion opened later would give that memory to the restored agents. Move both out of
  the app data folder first, or restore with the newer version.

**Memory upkeep.** `memory-work.json` is backed up and restored like the other files. A backup
without it restores as well: upkeep then starts with its default settings, which means that it names
jobs and adds no notes, and nothing used today. A file from a version that had one switch for both
keeps that switch for the jobs, and adds no notes until you turn them on. If Bastion cannot read the
file, it leaves it as it is and does no upkeep; to start again, quit Bastion and move the file away.
The naming of jobs is then on, also if you had switched it off, and a job done while it was off can
be sent to the agent's provider; notes are off. A version that had one switch for both reads only
that one, and adds notes too while it is on. A version from before this file refuses a backup that
holds it.

When you no longer need the `before-restore` folders, delete them yourself.

### By hand

Quit Bastion, then:

1. Move the items of the table above that a backup carries out of the app data folder, and
   `~/OpenBot/Bots`, `~/OpenBot/Threads` and `~/OpenBot/Shared` out of `~/OpenBot`.
2. Unzip the backup. Copy the contents of `userData/` into the app data folder and the contents of
   `workspace/` into `~/OpenBot`.
3. Open Bastion and connect Gmail again.

The same works with a `backups/before-<version>-<time>/` folder or a `before-restore` folder: copy its
files back into the app data folder while Bastion is closed.

Move `memory/` out as a whole folder before you copy another one in. Never copy a `registro.sqlite`
over one that has `registro.sqlite-wal` or `registro.sqlite-shm` beside it: SQLite would apply those
files to the wrong database. A `before-restore` folder may hold such files next to its own
`registro.sqlite`; they belong together, so copy the agent's whole folder.

### Restoring on another computer

A backup restores agents, routines, workflows, inbox, research, email history, agent memory and
workspaces. Each agent keeps its provider thread id, but the full conversation history stays in the
provider's own folder (see [Elsewhere](#elsewhere)) on the computer that made it. On the same computer,
conversations continue where they were.

On another computer, the provider does not have the thread. Bastion shows the conversation it saved, and
your next message starts a new session and sends the provider up to 60,000 characters of that
conversation (see [Privacy](../PRIVACY.md#resume-notice)). With Claude, that message fails first: send it
again, and the new session starts. If you need the provider's history there, copy the provider's own
folder yourself before you write to the agent.

Agent memory (`memory/`) is Bastion's own record and comes with the backup. Agent workspace paths assume
the same home folder.

## Automatic copies before a new version

The first time a new Bastion version opens your profile, it copies the `.json` files that a
backup carries (and `research/` while under 50 MB) into `backups/before-<version>-<time>/`. It keeps
the three newest copies. If the new version misbehaves, install the previous version and copy one of
these folders back as described in [By hand](#by-hand).

Agent memory joins the copy while all of `memory/` is under 200 MB, as one complete
`registro.sqlite` per agent. Above that size the copy has `memory.json` but no `memory/` folder,
and Bastion's console log says that memory was left out; your `memory/` folder itself is not
touched. The old tool results that Bastion copies from the provider after the update that brought agent
memory can by themselves take `memory/` over that size. Use **Back up data…** to keep a copy of a larger
memory.

## Agent memory in the diagnostics file

The diagnostics export holds six numbers about memory and nothing it says: `agents` (how many
records there are, counting agents and standalone threads), `events`, `notes` (all notes, past ones
included), `bytes`, `unreadable` (records that could not be read) and `upkeepRunsToday` (today's runs
of memory upkeep; empty when `memory-work.json` cannot be read or written). A record with nothing in it
yet is not unreadable.

## "Bastion can't open this profile"

Bastion refuses to open a profile that a newer version wrote, instead of resetting or overwriting
it. The message names the version that wrote it and what this version can't read. Nothing was
changed. Either:

- install that version of Bastion or a newer one from
  [GitHub Releases](https://github.com/luizbmendonca/openbot/releases); or
- quit, move the profile aside, and restore an older backup or a `backups/before-*` copy by hand.

This check covers Bastion's own files, which stay untouched. Chromium's files in the same folder
(browser cookies, local storage) are opened by Electron before Bastion checks anything, so after
going back to an older version the embedded browser may have lost its website sign-ins. Sign in to
those websites again.
