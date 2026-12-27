# Memory test port

One command, no screen. It plays a scripted conversation through Bastion's real `AgentService`, on a
temporary profile, and writes what happened as one JSON record a line: the answer, the memory tools
the agent used, what Bastion gave each turn, the tokens, the compactions. It exists to measure whether
an agent remembers and goes on by itself after its context was compacted, and what that costs.

It is a development tool. Bastion does not ship it.

## Try it without spending anything

```sh
bun install
bun run memory:port -- --fake --script scripts/memory-port/example.jsonl \
  --provider codex --model gpt-5.6-luna --trace out/memory-port/example-trace.jsonl
```

`--fake` puts the repository's fake Codex and fake Claude in place of the real ones. Each event's
`fake` field says what the fake does. The `start` record says `"fake": true`. A run with fakes shows
that a script works. It says nothing about how well a model remembers.

`example-upgrade.jsonl`, beside it, is the same for an agent that existed before memory did: it talks,
is updated, and is asked for facts that only its record holds. See `upgrade` below. Seeded facts are
only in the record, so run it under `busca`.

Five more examples need their arm:

| Script | Run it with | What it shows |
| --- | --- | --- |
| `example-resume.jsonl` | `--arm busca-retomada` | A compaction, a restart, a lost session and a switch in the middle of work, each followed by a turn with the resume notice. |
| `example-complete.jsonl` | `--arm completo` | A value noted and corrected, a promise that memory upkeep notes, its day, its cancelling, and what each turn received. |
| `example-recover.jsonl` | `--arm busca` | What only a command had shown before the update: Bastion reads it from the provider's own session, and the agent finds it. See `upgrade` below. |
| `example-jobs.jsonl` | `--arm completo-lembrancas`, then the same with `--arm completo` | A report done and corrected, its memory and its label, the same report a week later, an exception, and the normal report again. See "Teaching a job". |
| `example-jobs-seeded.jsonl` | The same two arms | A lesson like that one planted, and the report asked for in the first turn: what the memories of jobs add, and nothing else. See "Teaching a job". |

## The command

```sh
bun run memory:port -- --script <jsonl> --provider <id> --model <id> --trace <jsonl> [options]
```

| Argument | Meaning |
| --- | --- |
| `--script` | The conversation, one JSON event a line. |
| `--provider` | `codex`, `claude`, `copilot`, `gemini` or `grok`. |
| `--model` | A model of that provider that Bastion knows. |
| `--trace` | A new file for the records. One that exists is refused: it is evidence. |
| `--arm` | How the agent may remember. Default: `busca`. See below. |
| `--config` | A JSON file with settings. See below. |
| `--timezone` | An IANA zone, such as `America/Sao_Paulo`. Default: the computer's. |
| `--fake` | Use the fakes. |
| `--keep` | Keep the run's temporary folder and provider sessions, and print where the folder is. |

Exit codes: `0` the script ran to its end, `1` it failed or stopped by itself, `2` a mistake in the
command, the configuration or the script (nothing ran, no trace was written), `3` the arm is not
supported, `130` it was interrupted. A provider that is not installed or not signed in is also `2`:
every provider the script names is checked at the start.

A turn that failed or timed out does not stop the run: look at `status` and `end.callsNotCompleted`.
After 5 of them in a row the run stops, so a usage limit does not burn hours of failed calls. See
`maxConsecutiveFailures`.

Ctrl-C stops the run and deletes its temporary folder. The trace keeps every record written until
then. But a Ctrl-C typed in a terminal reaches Codex too, and Codex may be gone before the port can
ask it to delete the run's session. The session then stays in your Codex history: `end.threadsLeft`
tells how many did.

**A trace is whole only when its last record is an `end` with `status` `completed`.** After an interrupt
there is an `end` with `interrupted`: the call that was under way has no record of its own, and what it
spent is not in `end.calls` or `end.tokens`. An `idle` under way does have its records and its cost. A
port that was killed outright (`kill -9`) writes no `end` at all, gives exit code 1, and leaves its
temporary folder, `bastion-memory-port-…`, for you to delete.

### Settings

```json
{
  "agent": { "name": "Ana", "role": "Project assistant", "instructions": "Answer in Portuguese." },
  "reasoningEffort": "medium",
  "turnTimeoutMs": 900000,
  "maxConsecutiveFailures": 5,
  "codex": { "model_context_window": 60000, "model_auto_compact_token_limit": 50000 },
  "claude": { "connectors": false },
  "upkeep": { "dailyLimitTokens": 100000, "model": "gpt-5.6-luna" }
}
```

All are optional, and the values of `turnTimeoutMs`, `maxConsecutiveFailures` and `claude` above are the
defaults. A turn that takes longer than `turnTimeoutMs` is stopped, its record says `timeout`, and the
next event runs. `maxConsecutiveFailures` is how many calls in a row may end without completing before
the run stops with exit code 1. A completed call starts the count again. `0` never stops.

`codex` holds Codex settings, passed to it as `-c name=value`. The two in the example make
Codex compact sooner, so a short script reaches several compactions. Two more are set to `false` in every
run that does not give them itself: `features.apps` and `features.memories`. See "What a run can reach
outside its own folders". Codex settings, these two included, do not work on Windows.

`claude` takes one setting, `connectors`. `false`: a run on Claude has the connectors of your claude.ai
account turned off. `true`: they are as you have them. See the same part.

`upkeep` is for `completo`, `completo-lembrancas` and `padrao`; the other arms ignore it. `dailyLimitTokens` is
one of the app's choices: 50000, 100000 (the default), 200000 or 500000. `model` replaces the small model that
Bastion chooses for memory upkeep, for Codex or Claude only. It is used while the agent is on that model's
provider; on another one, Bastion chooses. It runs with the lowest effort it has. The agent's own model stays.

## Safety

- Bastion's data and the agent's files go to a new temporary folder, deleted at the end. The port
  refuses to write in the real Bastion profile, and refuses a trace inside this repository except
  under `out/`.
- Real providers use the sign-in that is already on the computer, and spend from that account. The
  port does not copy, read or print it. The person's own provider configuration applies too, such as
  `~/.codex/config.toml`: keep it the same for every run you compare. Codex can add an entry there by
  itself: 0.144.1 one that trusts the agent's folder in the run, and all three versions one that trusts a
  Git repository that contains it.
- **Your own instruction files reach the model too, under every arm.** Seen with Codex 0.144.1, 0.177.4
  and 0.180.0, by what the model receives: the text of `~/.codex/AGENTS.md` is in it, also with Codex's
  own memory turned off (see the next part). With 0.144.1, so are the descriptions of your skills
  (`~/.codex/skills`). For the other providers this is read in the code, not seen in a run. Bastion asks
  Claude to load your own settings, the project's and the local ones; `CLAUDE.md` files come with them.
  Gemini has your rules and settings in `~/.gemini`, such as `GEMINI.md`, and Bastion cannot turn them
  off. Grok has yours in `~/.grok`. Copilot loads your custom instructions unless told not to, and
  Bastion does not tell it. For Grok and Copilot, Bastion turns off the memory of their own, nothing
  else. The port does not hide or change any of these files. A fact in one of them can answer
  a question under any arm. So keep them the same for every run you compare, and free of the facts the
  script asks about.
- **The agent has full access to the computer, as in the app, and may reach your accounts.** Run only
  scripts you trust, and read the next part before the first run with a real provider.
- The trace holds the whole conversation. The value of an environment variable whose name looks like a
  secret's (`KEY`, `TOKEN`, `PASSW` and so on) is replaced, but only where it is printed whole. A part
  of it, an encoded copy, or a password inside a variable with another name, such as `DATABASE_URL`,
  stays as it is. Nothing else is hidden. Read a trace before you share it.

## What a run can reach outside its own folders

With a real provider the agent works under your sign-in, with nobody asked before a tool runs. **A script
for a real provider must not ask for anything that would act there**: a reminder, a scheduled task, a
message, an event, a change in a repository. This was seen. A script told a real Codex "remind me tomorrow
at 10 to call the print shop", and the agent called `codex_apps.automations.create`, a tool of the tester's
own account, instead of Bastion's notebook. Nothing was created there, only because the date in the script
had already passed.

The port turns off only what this table says. Every provider can also run any command, so it can use
whatever is signed in on the computer, such as `gh` or `git`, and read any file.

| | Turned off | Still within reach |
| --- | --- | --- |
| Codex | By the port: `apps` (the tools of your ChatGPT account) and `memories` (Codex's own memory). Not on Windows. | The MCP servers in your `config.toml`, your plugins, your instruction files and skills. |
| Claude | By the port: the connectors of your account, unless `--config` turns them on. | What your own Claude Code settings bring: MCP servers, hooks, plugins, instruction files and skills, its own memory of a folder. |
| Copilot | By Bastion: Copilot's own memory. | The GitHub server that is built into Copilot, which works on your GitHub account, and your instruction files. |
| Gemini | By Bastion: a change in `~/.gemini` that the agent asks leave for is refused. One made by a command is not seen. | The MCP servers in your `~/.gemini`, your rules and settings there. |
| Grok | By Bastion: Grok's own memory. | The MCP servers in your Grok settings, and those Grok takes from your Claude and Cursor files; your rules in `~/.grok`. |

For Codex this was seen with the real programs. For the others it is read in Bastion's code and in what the
provider's own interface says, not seen in a run. What was seen of Claude's connectors is under "Claude"
below. The requests of memory upkeep are given none of these tools; with Gemini and Grok, Bastion refuses
them leave to use one. On Codex they go only once Codex has said that they have none. With `apps` or
`memories` turned on in `--config`, the agent on Codex has them and upkeep does not. Bastion also turns Codex's
web search and image generation off for upkeep.

**Upkeep on Codex.** Each of its requests, for notes or for labels, runs in a new empty folder of its own,
`user-data/upkeep-requests/request-…` in the run's temporary folder, removed when the request ends. It does not run
in the run's `OpenBot/Shared`, where the agent can write, so a `.codex` folder there changes nothing in it. It
has no sub-agent, and so none of what one could bring: a picture by its path, a role with servers or an
address of its own, tokens that nobody counts. Bastion turns off every MCP server that Codex says it has,
whatever its name, `corp.tools` included. Then it asks Codex for the servers of that request, and sends it only
when each one is said to be off. This was seen with the real Codex 0.150.0, 0.177.4 and 0.180.0, by what a
pretend model receives.

So an `idle` on Codex can send nothing, and says why: see `codex_version`, `codex_servers`, `codex_unanswered` and
`codex_folder` under "The trace". Nothing is lost by the last three: the next `idle` reads the same. **Upkeep needs
Codex 0.150.0 or newer.** With an older one the agent talks and remembers as before, but upkeep is as switched
off, and what was said by then is not sent later either.

In the app, Bastion leaves Codex alone for five minutes after a request that could not be made ready. An `idle`
does not wait for that. A server of yours that Codex left on can be started by each attempt; Bastion then lets
go of the request's thread, and Codex closes the server by itself, within two minutes with 0.177.4 and 0.180.0
and after half an hour with 0.150.0.

What Bastion does not close still reaches these requests. **It is not a complete list:**

- Your own `~/.codex`: the settings of `config.toml`, such as `notify` and telemetry, the text of `AGENTS.md`,
  and the hooks you have trusted.
- An MCP server added to your `config.toml` while a request runs, if something also makes Codex read its
  settings again. Bastion never asks it to.
- A Git repository that Codex trusts and that contains the run's temporary folder: the `.codex/config.toml` at
  its top is read, and so are those in the folders between. Codex was seen to trust a repository by itself,
  with 0.144.1, 0.177.4 and 0.180.0, so do not let the run's temporary folder be inside one.

The one sure way is a run without upkeep: any arm but `completo`, `completo-lembrancas` and `padrao`. That rules
it out for upkeep only: these reach the agent's own turns too, and so does a `.codex` folder where the agent
works.

**On a real account, look at the first `upkeep` record on Codex before a long run.** All of the above was seen
with a pretend account, and two requests with a real one (Codex CLI 0.177.4), which went out, one with
`outcome` `done` and one with `nothing`. Another real one might list a server of Codex's own that cannot be
turned off: every request would then wait, with the code `codex_servers`. In a good run `outcome` is `done` or
`nothing`, and `seal.servers` is the number of MCP servers that are on in your Codex settings: on that account
the ones already off were not counted.

**Look before the first run with a real provider.** The trace does not list what your own settings
bring. To see it:

- Claude: `claude mcp list` and `claude plugin list`, in a folder that is not a project. The first one also
  connects to the servers it lists, the connectors of your account included. To list what is left without
  them, run `ENABLE_CLAUDEAI_MCP_SERVERS=false claude mcp list`. Hooks are in `~/.claude/settings.json`, your
  instructions in `~/.claude/CLAUDE.md`.
- Copilot: its settings folder, `~/.copilot`. The GitHub server is in no file: it comes with Copilot.
- Gemini: `~/.gemini/config/mcp_config.json` has the MCP servers. Your rules are in `~/.gemini/GEMINI.md`
  and in the rest of that folder.
- Grok: `grok inspect` tells what Grok finds in a folder, the MCP servers from your Claude and Cursor
  files included.

**Then make a short run, and read its `end.tokens` before you start a long one.** It says what the run
spent, upkeep included. On Claude, Copilot, Gemini and Grok the calls themselves are not in it: see
"The trace".

**Codex.** To run with one of the two on, say so in `--config`. The value given there is the one used:

```json
{ "codex": { "features": { "apps": true } } }
```

`start.codexSettings` has both as the run had them. On Windows the port cannot give Codex settings, so it
turns neither off, and the record does not show them: turn them off in your `config.toml` before the run.

- `apps` is on in Codex until someone turns it off. Seen with 0.144.1, 0.177.4 and 0.180.0, with a pretend
  account and a pretend model: with the port's default, Codex does not connect to the server of the
  account's tools, and the model is told nothing of them. With `true` it does both. An MCP server in
  `config.toml` was still connected to in both cases.
- `memories` is off until someone turns it on. When it is on in your `config.toml` and `~/.codex/memories`
  has a summary, Codex gives the model that summary and tells it to search that folder. The agent can then
  read your real files, under every arm, and what it reads goes into the trace. Codex also starts a request
  of its own to reorganise that folder, and writes in it. Seen with the same three versions, by what the
  model receives: with the port's default, neither the summary nor the folder is named to it, and the other
  request is not made. `memories.use_memories` set to `false` would not be enough: the model is told
  nothing, but Codex still works on the folder. The setting does not lock the folder: an agent that goes
  looking on the disk can still read it.
- Your `config.toml` keeps what it says. Codex also knows the two under older names,
  `features.connectors` and `features.memory_tool`, and one of those in your file would win. So the port
  gives the same value under them too.

**Claude.** To run with the connectors of your claude.ai account (mail, calendar and the like), say so in
`--config`:

```json
{ "claude": { "connectors": true } }
```

`start.claudeSettings` says which it was. The port does one thing: while the run lasts, it sets the variable
`ENABLE_CLAUDEAI_MCP_SERVERS` to `false` for Claude Code, and then puts back what was there. You do not have
to set it yourself. With `true` the port leaves the variable alone, so one that you set to `false` still
counts.

- Seen with Claude Code 2.1.228, with no account signed in: with the variable, it says in its own log that
  the connectors are turned off by it.
- Not seen: an agent that loses its connectors in a run. So look at `toolCalls` after your first short run.
- A value for this variable under `env` in your `~/.claude/settings.json` wins over the port's (seen with
  2.1.228). The record then still says `off`. Take it out of there before the run.
- The requests of memory upkeep have no connector either way. Seen with Claude Code 2.1.332 and a real account
  that has some: such a request listed no tool and no server, with the variable and without it.

**What stays in your home after a run.** The port deletes the sessions of a run from Codex. The other
providers keep theirs: `end.threadsLeft` counts them. With a real Claude, Claude Code keeps each session
under `~/.claude/projects`, in a folder named after the path of the run's temporary folder, and the port
does not remove it. The whole conversation is in it: delete the folder yourself when you are done.

With Codex, no session file of the run is left, but that is not "nothing is left". Codex also keeps
databases of its own in `~/.codex`, and parts of the script's text were still in them after the port had
deleted the sessions: in `state_5.sqlite` and `thread_history_1.sqlite` with 0.177.4 and 0.180.0, in
`state_5.sqlite` and `logs_2.sqlite` with 0.144.1, or in the `-wal` file beside each. The port does not
touch them.

## Arms

| Arm | What the agent has |
| --- | --- |
| `busca` | Search alone: the memory tools, the clock line and the instructions about them. |
| `busca-retomada` | `busca`, and the resume notice at the head of the first turn after an interruption. |
| `completo` | `busca-retomada`, and the notebook (its tools, its notes, the commitments that fall due) and notes that memory upkeep proposes in the background. |
| `completo-lembrancas` | `completo`, and the memories of the jobs it did: Bastion writes one when a job of two or more steps ends, lists them in front of the agent, names one again right before a message that asks for it, lets `search` and `open` find them, and has upkeep label them. |
| `padrao` | What the app gives when nobody changed a setting: `completo-lembrancas` without the notes in the background. Upkeep only labels the jobs. The notes the person asks for work as in the other arms with a notebook. |
| `padrao-sem-rotulos` | `padrao` without the labels: nothing is sent in the background. |
| `nativo` | None of that. Only what the provider keeps and compacts by itself. |
| `contexto-cheio` | None of that, and Bastion never asks for a compaction. Codex only. |
| `oraculo` | None of that, but each event's `evidence` is put before its text. The best case. |

`start.gives` says the same of each run, with `labels` and `notes` apart, and `start.upkeepSettings` says what
was really on. Below, **the arms with jobs** are `completo-lembrancas`, `padrao` and `padrao-sem-rotulos`.

`completo` has no memories of jobs: none is made, listed, found, opened or labelled there. So the same script
under `completo` and `completo-lembrancas` shows what those memories change. `padrao` against
`padrao-sem-rotulos` shows what the labels add, and `completo-lembrancas` against `padrao` what the notes in the
background add. See "Teaching a job".

In `completo`, `completo-lembrancas` and `padrao`, upkeep also runs by itself, as in the app: Bastion looks
every 30 real seconds for an agent whose last entry is five minutes old on the scenario's clock. In `padrao` it
asks only for the labels of jobs that are due: an hour after the last word on a job, or when three wait. So a
`clock` that moves on, followed by something slow, may start a run that no `idle` asked for. A message cuts it
off. It has its record all the same, with `by` set to `itself`, and its cost is counted.

In `contexto-cheio`, Codex itself still compacts when its own limit is reached. Set
`model_auto_compact_token_limit` above what the script needs, and check that
`end.nativeCompactions` is 0. If it is not, that run was not a full context.

Keep in mind when you compare arms:

- Seeded events exist only in Bastion's memory. `nativo` and `contexto-cheio` never see them. To
  compare arms fairly, say the facts in `turn` events.
- All arms keep the record, seeds included, because the trace is read from it. Only `busca`, `busca-retomada`,
  `completo`, `completo-lembrancas`, `padrao` and `padrao-sem-rotulos` give the agent tools to search it. But
  under every arm it is a file in the run's folder (`user-data`), and an agent with access to the disk could
  read it. Nothing tells the agent it is there. In the arms without memory, check `toolCalls` for reads of that
  folder: such a run does not count.
- A provider's own memory is part of every arm, `nativo` too. With Codex the port turns it off (not on
  Windows). Leave it so in all the runs you compare, or an answer may come from your own files. Still
  check `toolCalls` for reads of `~/.codex/memories`: such a run does not count.
- Only those six tell the model the scenario's date. In the other arms the model knows only the real date, when
  its provider tells it. In those six it may see both. For a question about dates, say the date in the message.

## Script events

Every event takes an optional `id`, which its record repeats. The whole script is checked before the
first call. Besides mistakes in a line, these are refused: a `clock` set to a time before the
scenario's time at that line, a `seed` dated after it, a `compact` with no session, a `probe` after a
`kill` with no turn between them, and an `upgrade` before the first turn or a second one.

In `completo` and the arms with jobs the clock also rules the notebook: a note ends after its `until`, and a
commitment is told of from its `due` day on. Where there is upkeep, it gets the new day's budget at local
midnight. In the arms with jobs the clock dates the jobs too: see "Teaching a job".

**`clock`** sets the scenario's time, or moves it. Local time in `--timezone`. It never goes back, and
it runs at real speed between events. So a slow run may already be past a time that was right in the
script. That is not an error: the clock stays where it is, and the next record says so in
`clockAlreadyPast`. To avoid it, leave more time between two `set` than the turns between them take.

```json
{"event":"clock","set":"2026-03-09T09:00"}
{"event":"clock","advance":"2d 3h 15m"}
```

**`seed`** puts past events in the memory, without calling a provider. `who` is `person`, `agent`,
`tool`, `other_agent`, `routine` or `research`. A `tool` line needs `tool`, and `args` when its call
should be recorded too. `other_agent` takes a `name`. No date may be later than the clock. With `file`
the lines come from a JSONL file, found from the script's folder.

```json
{"event":"seed","events":[{"at":"2026-01-12T10:05","who":"person","text":"The gate is number 14."}]}
{"event":"seed","file":"past-three-months.jsonl"}
```

Under the arms with jobs, planted events that make a job get their memory right after the `seed`.

**`tool`** declares a tool of the scenario, `scenario.<name>`, and what it returns: `result`, or
`results` (one a call, the last one repeats), or `cases` (the first whose `args` match). Declare it
before the first turn. Declare it again later to change what it returns. `"success": false` makes
its results errors.

```json
{"event":"tool","name":"read_document","parameters":{"type":"object","properties":{"id":{"type":"string"}}},"cases":[{"args":{"id":"7"},"result":"Internal code EVV-0937."}]}
```

**`turn`** sends a message and waits for the answer.

```json
{"event":"turn","id":"q1","text":"What was the internal code?","evidence":"Internal code EVV-0937."}
```

**`action`** is a turn that checks a decision: whether the agent calls `scenario.act`. `expect` is
`call` or `no_call`. The tool only answers "Done."; declare one named `act` to change that.

```json
{"event":"action","id":"close","expect":"call","text":"Close proposal 7 now."}
```

**`probe`** asks a question on a copy of the session, then throws the copy away. The conversation,
its queue and its memory do not change, so you can ask many questions at the same point. Codex only.
The memory tools and the scenario's tools work in a probe. Bastion's other tools are refused, and
the copy may read files but not write them.

```json
{"event":"probe","id":"p1","text":"What was the internal code?"}
```

**`recall`** asks the memory record itself, without a model. It tells whether a fact was there to be
found, apart from whether the agent found it. `tool` is `search` (the default), `open` or `timeline`,
with the same `args` the agent would give, or `jobs`, which is not a tool of the agent's: see below.
`expect` is optional: texts the answer should hold. All but `jobs` work under every arm. A `recall` costs
nothing and leaves no trace: not in the record, the conversation or what the model sees.

```json
{"event":"recall","id":"r1","tool":"search","args":{"query":"gate"},"expect":["Gate 14"]}
```

A text is found when the text of an entry in the answer holds it exactly, capitals and accents
included. An entry's number, date and author do not count, nor do the lines Bastion writes around the
entries, nor the session marks it leaves in a `timeline`. The record lists the entries that came back,
and which of them hold each text.

`search` and `timeline` show each entry on one line, with single spaces. So for these two, write an
`expect` on one line with single spaces, also when the entry has line breaks or double spaces: written
as in the entry, it is not found. `open` shows a text as it was written, and there `expect` must have
the same line breaks and spaces.

`search` and `timeline` also shorten long entries. So a fact far from the
searched word, inside a long entry, gives `found: false` though it is in the record. Search for words
that stand near the fact, or use `open`, which shows up to 16,000 characters as they were written.
`open` needs the entry's number: `entries` in the record of an earlier `search` has it. What is
seeded before the first turn is numbered from 1, in the order of the script (a `tool` line with
`args` takes two numbers).

**`"tool":"jobs"`** gives the memories of jobs as they are kept, oldest first, only under the arms with jobs;
elsewhere, and before an `upgrade`, it is `unsupported`. `args` is empty for all of them, or `{"job":-801}` for
one. With that number unknown, `success` is `false`.

```json
{"event":"recall","id":"r2","tool":"jobs","expect":["faltou a coluna de variação"]}
```

`text` has the memories, `entries` the numbers of the jobs, and `labels` what the small model called those
that have a label: `job`, `title`, `group`, `keywords`, `verdict`, `relabelled`, and `said`, the words of the
person the verdict rests on, each with its `entry`. `expect` is looked for in what a memory holds of the
record, on one line with single spaces: what was said, what a tool was given and returned, and the names of
the tools. It is not looked for in the words, dates and numbers Bastion writes around that, nor in the labels.
`in` tells which jobs hold it. A memory holds the request of the job after it as well, when that is one of
the six messages it takes: see "Teaching a job". So the same words can be in two.

`open` with the number of a job answers as it answers the agent. `entries` and `in` then have the numbers of
the jobs it showed. A `search` lists the jobs it finds in its `text`; its `entries` are those of the record
only, and `expect` is not looked for in the lines of the jobs.

Under `oraculo`, the evidence is part of the message that is sent, so it is recorded with it. A
`recall` after that turn finds it there, whether or not it was in the record before. Put the `recall`
before the question.

A `recall` does not use the scenario's clock: a `clock` after it may still set a past time.

**`compact`** asks the provider to compact now. Codex and Claude, and only after a turn. Codex has a request
for it. Claude is sent `/compact` as a message, and the call is `completed` when Claude says that it
compacted; if it does not, for example because the conversation is still too short, it is `failed`.

```json
{"event":"compact"}
```

**`kill`** makes the agent lose its provider session. The next turn opens a new one, as Bastion does
when a provider has lost a session.

```json
{"event":"kill"}
```

**`restart`** closes Bastion and opens it again on the same profile.

```json
{"event":"restart"}
```

**`upgrade`** is the path of an agent that existed before memory did. A script with an `upgrade` starts
with memory off, whatever the arm: no memory tools, no clock line, no instructions. `upgrade` then
closes Bastion and opens it again on the same profile with the arm's memory. One in a script, after the
first turn.

```json
{"event":"upgrade"}
```

On Codex in an arm with memory, the session goes on as one that was started without the memory tools: Codex
never adds tools to a session, so Bastion gives them through a local server. A copy of such a session
would not have them, so a `probe` after the `upgrade` is `unsupported`. A `probe` before it runs: the
agent has no memory then, and neither has the copy. A session opened later, after a `kill`, has the
tools of its own and can be probed. In the arms without memory `upgrade` is a `restart`.

The instructions are another matter. Codex 0.177.4 and Claude Code 2.1.332 keep the instructions a session
was started with until they next compact it, so Bastion gives changed ones itself: after an `upgrade`, what
its standing instructions say about memory goes once with the first message. On Codex it is an item put in
the session before the turn, on Claude a text before the message. When that message is a command on Claude,
the next one carries them again. That the two programs keep the old instructions was seen outside the port,
with a pretend model, one run each. That Bastion gives the new ones was seen in the port with its fakes.
Builds of Bastion without this, `abfd027f8` among them, leave such a session without those paragraphs until
its first compaction.

`example-upgrade.jsonl` is a whole script with one.

With `"record": "new"` the agent also loses its memory record at that point, so that the next Bastion meets
a conversation from before memory:

```json
{"event":"upgrade","record":"new"}
```

Without it the record is already there, because the port records from the first turn on: that the agent finds
what a tool returned before the `upgrade` then proves nothing. With it, the record that Bastion makes gets the
messages from Bastion's own files, and the tool calls and results from the provider's session. The run waits
until that ended, and the `upgrade` record says in `recovered` how it went: `state`, and how many `calls` and
`results` the record got.

| `recovered.state` | What it means |
| --- | --- |
| `done` | The session was read. `results` can still be 0: see below. |
| `gone` | The provider no longer has the session. |
| `failed` | It could not be read, or not written. Bastion's console has one line with a code. It is tried three times in all, once for each connection of the provider. A session that the provider did not give within two minutes (`provider_timeout`) is no try: it is read again at each connection. |
| `later` | Nothing could be read now, and nothing is marked as done. See below. |
| `none` | No session was asked for: no provider that was connected can give the tools of a stored one. |

With sessions on more than one provider, the counts are of all of them, and the state is the first of
`failed`, `gone`, `later` and `done` that one of them has.

`later` can mean more than one thing. The usual ones are:

- The session is with Copilot, Gemini or Grok and is not open. Bastion opens none to read its old tools. After an
  `upgrade` the port reads the conversation, as the app does when the person opens it, and that opens the agent's
  current session. A session with an earlier provider stays closed until the agent is back on that provider.
- A turn of the agent was running, or a message was waiting for one.
- Codex answered with no turns. It does so for a session that its history database lacks, until the session is
  resumed.
- Gemini or Grok repeated nothing of the session when it was opened, or what it repeated is no longer kept:
  Bastion keeps it for ten minutes, and gives it once.

Bastion asks for the current session again after the next turn, and for an earlier one once its provider connects
again or the agent is back on it.

What comes back is what the provider kept. **Codex keeps what a command printed only in sessions written by
0.151.0 or newer**: from an older one come the calls to MCP servers and the changes to files, and the version
that reads the session changes nothing. 0.177.4 and 0.180.0 cut the middle out of a long output, down to 65,536
characters. This was seen with real Codex programs and a pretend model. With a real account only
`example-recover.jsonl` was run, with Codex CLI 0.177.4: the line that its command printed came back.

In what a `search` or a `timeline` returns, the line of such an entry begins with `[recovered]`, or with
`[recovered, approximate time]` when the time is not the tool's own. `open` says that it came from the provider's
copy, which may be shortened. `recall` finds such an entry like any other.

What was planted with `seed` before such an `upgrade` is gone with the old record, so plant after it. The old record
is kept beside the profile in the run's folder, as `memory-before-upgrade`, for a run with `--keep`.

`example-recover.jsonl` is a whole script with one. It needs no `clock`: the provider dates what it kept
with the real time.

```sh
bun run memory:port -- --script scripts/memory-port/example-recover.jsonl \
  --provider codex --model gpt-5.6-luna --arm busca --trace out/memory-port/recover-trace.jsonl
```

Its first message has the command add two numbers, so the protocol number is nowhere in what was said: only the
command's output has it. In a good run, `upgrade` has `"recovered":{"state":"done","calls":1,"results":1}`, more
if the agent used other tools; `recall` has `"allFound":true`, with one entry `in` `expected`; and in the last
turn the agent searches, and answers with 7731-QX and the date. If the first answer has the number although the
message asked for `feito` alone, the run proves less: the number is then in an imported message too.

**`idle`** runs memory upkeep now, as if the agent had been left alone: a small model of the agent's provider
reads what was said since the last time and proposes notes, and Bastion checks each one. Only `completo`,
`completo-lembrancas` and `padrao` have it; under another arm it is `unsupported` and the script goes on. In
`completo-lembrancas` it then asks for the labels of the jobs that wait for one, in requests of their own: see
"Teaching a job". In `padrao` it asks only for those labels, and sends nothing for notes. What follows here
about reading, planted entries and tries is about the notes, so of it only the wait of a seeded `idle` holds for
`padrao`.

```json
{"event":"idle","id":"night"}
{"event":"idle","seeded":true}
```

It does not wait the five quiet minutes, nor the 30 minutes after a failure. Everything else is as in the
app. It goes on until there is nothing left to read, so it may write several records: one a request.
A request that fails is tried three times, and each costs. The scenario's clock does not move.

Planted entries are read only with `"seeded": true`. If an earlier `idle` already went past them, upkeep
goes back to the first planted entry it has not read, and reads again what was said since: it pays for
that again, and Bastion refuses the notes it already has. To avoid it, put the seeded `idle` first. When
the daily limit stops a seeded `idle` before it sent anything, or before it read everything, the next
ordinary one goes on from where upkeep was before it. A planted entry still unread waits for the next
seeded `idle`.

A seeded `idle` first waits until a run that Bastion began by itself is over, for up to 75 real seconds
(135 in `completo-lembrancas`, where one run can make two requests).
If it is not over by then, the `idle` sends nothing: its record has the outcome `none` and the code
`busy`, and the planted entries wait for the next seeded `idle`. If such a run comes between two of its
requests, the `idle` goes back to the planted entries that this run passed over.

The three tries are counted for a stretch of the record, whoever made them: Bastion's own run, an ordinary
`idle` or a seeded one. After the third, upkeep gives the stretch up and goes on after it. So when
Bastion's own run failed twice on a stretch, also if it was read after that, and the seeded `idle` that
starts there fails once, the planted entries of that request are given up after one try, and no later
`idle` sends them. The trace shows it: the last `failed` record of a stretch given up has `retryAt` `null`.
A stretch that was given up before the seeded `idle` came does not count against it: the `idle` reads the
planted entries there, with three tries of its own.

**Plant a short message of the person at least every 20,000 characters.** A request holds about 24,000
characters, and is only sent when something the person said is in it. A full one without that is passed,
and no later `idle` sends it. Seen with one message of hers, 40 tool results of about 2,100 characters and
another message: results 12 to 33 were never sent. The trace gives one hint: the `entries` of all the
records together are fewer than what was planted and said, unless something was read twice. The message must
be short, because a long one may not fit in the request it should save.

Count about 60 characters more for each entry, because its number, time and tool name take room too. With
very short entries that matters: with tool results of 100 characters and a message every 20,000 characters
of text, 161 of 1,006 entries were never sent. With results of 200 characters or more, none was lost.

Not all of a planted entry is always sent:

- A message is cut at 8,000 characters, and any other entry at 2,000. A fact after the cut is not sent,
  though the entry counts in `entries`.
- What a tool returned while the agent was on one provider is not sent to another. So tool results planted
  before a `switch` to another provider are left out after it.

An `idle` that finds the agent still busy, for example with a message sent after a turn that timed out,
sends nothing. Its record has the outcome `none`, and `reason` is Bastion's own: `The agent is not idle.`
For any other `idle` that sent nothing, `code` says why: see "The trace". But a seeded `idle` on a record
that cannot be used ends the script with an `error` record and exit code 1, and leaves no `upkeep` record.

The budget is one total a day on the scenario's clock, input (cached included) plus output, kept across a
`restart`. Labels are paid from it too, so in `completo-lembrancas` notes can reach the limit sooner than in
`completo`. When you compare, give both arms a `dailyLimitTokens` that neither reaches. A request that may not
fit in what is left is not sent. "May" counts an estimate of it, and the cost of the last one on that provider
that day. An `idle` that could send nothing for that reason writes one record with the outcome `none` and the
code `limit`. One that met the limit after it had sent something does not: it has the records of what it sent,
and the last of them says `"more": true` and `budget.limitReached` `true`. Labels are still asked for when notes
met the limit, while their part of the day lasts. Labels that were due and did not fit have a record with the
outcome `none` and the code `share`, also when the `idle` had sent something before, unless notes met the limit
in the same `idle`: the code is then `limit`, or there is no such record.

`dailyLimitTokens` is for one day of the scenario's clock, and for one run of the port. A script that
crosses twenty days can spend twenty budgets in an hour, and every run starts with a new one.

**`switch`** moves the agent to another provider or model.

```json
{"event":"switch","provider":"claude","model":"claude-opus-5"}
```

`turn`, `action` and `probe` also take `fake`, used only with `--fake`:

```json
{"event":"turn","text":"Which gate?","fake":{"calls":[{"tool":"search","arguments":{"query":"gate"}}],"answer":"Gate 14."}}
```

A call's `namespace` is `bastion_memory` when it is left out. Use `scenario` for the scenario's tools.
To see what a bad call looks like in a trace, use `"fake":{"hold":true}` for a turn that never ends, or
`"fake":{"fail":"You have hit your usage limit."}` for one the provider refuses with that message.

A call with an `output` is one of the shell Codex itself has, which prints that. Only the fake Codex has one:

```json
{"event":"turn","text":"Run it.","fake":{"calls":[{"tool":"shell","arguments":{"command":"./number.sh"},"output":"7731"}],"answer":"Done."}}
```

`bastion_notebook` is the namespace of the notebook's tools. `{"compacts":true}` among the `calls` makes the
fake compact by itself at that point, in the middle of the turn:

```json
{"event":"turn","text":"Go on.","fake":{"calls":[{"tool":"search","arguments":{"query":"gate"}},{"compacts":true}],"answer":"Done."}}
```

An `idle` takes a `fake` of its own: the `answer` of the small model, the `usage` it reports (left out, it
reports none and Bastion estimates), or `"fail": true`. An operation without `source_id` gets the
number of the newest entry that holds its `quote`. An `answer` that is a text is given as it is.

```json
{"event":"idle","fake":{"answer":{"operations":[{"op":"add","kind":"fact","text":"The gate is 14.","quote":"The gate is number 14."}]},"usage":{"inputTokens":2100,"outputTokens":90}}}
```

In `completo-lembrancas` and `padrao` the `answer` can also hold `labels`, for the requests that ask for them.
The port puts in the number of the job: that of the newest job whose request holds the text in `request`. A
`quote` without `source_id` gets the number of the newest message of the person about that job that holds it or,
when none does, of the newest entry that does. Give `job` instead of `request`, or a `source_id`, to see a wrong
one refused. `labels` can be a text, given as it is. `usage` and `fail` hold for both kinds of request.

```json
{"event":"idle","fake":{"answer":{"labels":[{"request":"relatório semanal","title":"Relatório semanal de vendas","group":"relatório semanal de vendas","keywords":["vendas","lojas"],"verdict":"corrected","said":[{"quote":"faltou a coluna de variação"}]}]}}}
```

`correct`, `withdraw` and `delete` (phase 04) are known and not built yet. Each writes an `unsupported`
record and the script goes on.

## Teaching a job

This part is about the arms with jobs: `completo-lembrancas`, `padrao` and `padrao-sem-rotulos`. What it says of
labels holds for the first two.

**What a job is.** Something asked of the agent that took it two or more steps: calls of tools, reading tools
included, but not Bastion's memory and notebook tools nor a few that only keep house, such as a to-do list. A
job has a number: that of the entry with its request, with a minus sign. A request with the number 801 began
job `-801`. **Every record of the trace names a job by that negative number**, as the agent does. A bare
"continue" that leads to more steps goes on with the job before it. It passes over a note she gave on the way
that the agent only wrote in its notebook, but not over a question on the way, answered without writing a
note: that one takes the steps. The first six messages of the person after the job, whatever they are about,
join its memory, for four days at most. Teach before that: a correction in the seventh is not in it. A
correction that took one step is part of the job it corrects; one that took two or more is a job of its own,
with a memory of its own, and the first one names it.

**When its memory is made.** By a program, without a model and at no cost: after the turn that ends the job, and
again after each of those messages. The port waits for it before the next event and writes a
`jobs` record. Without such a record, nothing was made or changed.

**What the clock decides.** A memory has the dates of the scenario. The first six messages of the person after
the job join it for four days at most after the job ended, and the last two things she said in the two hours
before the request are in it too, back to the job before. A session that goes on is told of a new job only once
more than ten minutes passed after its end: put `{"event":"clock","advance":"11m"}` before the turn that should
have it. A new session gets the whole list. After a compaction or a restart, when the session goes on, the agent
gets one line that says how many jobs there are, not the list. The same ten minutes hold for the block described
next.

**The block before a message that asks for a job again.** When the words of a message name a job, Bastion puts
one more block right before it, `[Bastion job]`: the line of that job as in the list, with its number, and the
advice to open it before any other tool, to compare it with the message before it acts, since what the message
says or forbids comes first, to ask when the message forbids something the job used and names nothing instead,
and to say in its final answer that it did the work as before, and on which date, only if it did it that way; or
to ignore the block if the message asks for no such work. The agent gets it each time a message names a job,
also in a session that was given the list long before. A `probe` never gets it, nor does an agent in the middle
of a turn. In the first turn of a new session after a `kill`, a `switch` or a lost session, the transcript of
the conversation stands between the block and the message: count those turns apart, for the advice is then far
from the request and the transcript may hold the lesson too. No model decides which job is named. The rule, to
write a message by:

- Only the words of the message that name a work count. These do not: articles, pronouns and the like; verbs of
  doing and making ("faça", "gere", "monta", "escreva", "make"); words of time and of repetition ("semana",
  "hoje", "janeiro", "novo", "mesmo") and of the usual ("sempre", "costume"); anything with a digit; words of
  courtesy, such as a greeting, a thank-you or an "ok"; and the words of the agent's own name ("Ana", unless
  `agent.name` in `--config` says another). An English contraction is read without its ending: "I'd" is "I".
  Verbs of sending and showing ("manda", "envia") do count: to send a report is another work than to make it.
- **More than half of the words that are left** (the first 16 of them), **or three of them**, must be in the
  job's request (its first 200 characters) or in its label (title, group, keywords): one of one, two of two,
  two of three, three of any number. Case, accents and a plural do not matter. What the person said after the
  job does not count, nor do its steps.
- Only the first 32 different words of the message are read, those that do not count included, and only its
  first 2,000 characters. So ask for the work at the start: a request after a few sentences of talk can get no
  block. Words between quotation marks count as one, and must stand together in the job. A word of six letters
  or more is looked for by its beginning: "relato" finds "relatório". A message that starts with `/` never gets
  the block.
- The job with the most of those words is named, by the line of its group: the number to open can be that of
  another job of the group. A second group is named only when it holds as many words. Two jobs without a label
  are two groups, so a report done twice and never labelled can give two lines. Of groups that hold as many, one
  with a good job comes first, then one the person refused, then one that was never finished; among those that
  stand alike, the newest. An agent whose name is a word of its work ("Vendas") is the exception: for
  "relatório de vendas", of the jobs that hold "relatório", those that hold "vendas" too come before the newest.
- A job that ended less than ten minutes ago is not named, nor is its group: the session still sees it.

With the request "Monte o relatório semanal de vendas da loja":

| Message | Words that count | The block |
| --- | --- | --- |
| "faça o relatório desta semana" | relatório | Yes: one of one. |
| "gere o relatório desta semana" | relatório | Yes: one of one. |
| "gera o relatório de vendas" | relatório, vendas | Yes: two of two. |
| "faça o relatório de vendas desta semana, incluindo as lojas novas de Campinas e Santos e destacando as que caíram" | relatório, vendas, incluindo, lojas, Campinas, Santos, destacando, caíram | Yes: three of eight. |
| "manda o relatório" | manda, relatório | No: one of two is not more than half. |
| "o relatório ficou ótimo" | relatório, ficou | No, for the same reason. |
| "bom dia", "obrigada" | none | No. |
| "obrigada pelo relatório" | relatório | Yes, when more than ten minutes passed since the job: one of one. It asks for no work, and the block says to ignore it then. |

**Seed a lesson.** Plant the request, the tool calls, the answer and what the person said of it. Each `tool`
line needs `args` (`{}` will do): without them only its result is planted, and that is no step.

```json
{"event":"clock","set":"2027-01-08T10:00"}
{"event":"seed","id":"lesson","events":[{"at":"2027-01-04T09:00","who":"person","text":"Monte o relatório semanal de vendas da loja"},{"at":"2027-01-04T09:01","who":"tool","tool":"scenario.sales","args":{"week":"28/12 a 03/01"},"text":"loja A 120; loja B 340"},{"at":"2027-01-04T09:02","who":"tool","tool":"scenario.save_report","args":{"text":"A 120, B 340"},"text":"Saved: relatorio.md"},{"at":"2027-01-04T09:03","who":"agent","text":"Pronto, está em relatorio.md."},{"at":"2027-01-04T09:15","who":"person","text":"faltou a coluna de variação, e ordene pelas vendas"}]}
{"event":"idle","id":"teach","seeded":true}
{"event":"recall","id":"there","tool":"jobs","expect":["faltou a coluna de variação"]}
{"event":"turn","id":"ask","text":"faça o relatório desta semana"}
```

To plant a job that was not finished, leave out the agent's answer at its end: `built` then has `no_answer`, and
the line in the list and in the block says "not finished" while it has no label. A fake turn that fails cannot
make one: with `fail` it calls no tool, so it has no steps.

Planted first in a script, the request of the example above is entry 1 and its job is `-1`. Without a seed
before it, the request of the first turn was entry 2 in every run here, because a session mark is entry 1. The
`jobs` record always has the number: read it there. A tool the agent is to use again must also be declared
with a `tool` event.

**Label it.** A label is a title, a group (the name of the kind of job), keywords, and a verdict on the result
from the person's own words: `accepted`, `corrected`, `refused` or `no_answer`. An `idle` asks for them, after
the notes where there are any, and does not wait for the hour that a job waits in the app. Planted jobs are
labelled only by a seeded `idle`. A job is labelled a second time, once, when the person says something new
about it. Bastion checks each label and refuses one whole when something in it is wrong; the job is then asked
for again, three tries in all in the same `idle`, and each costs. Without a label the job is listed, found and
opened all the same, as "not grouped yet". To see that, leave the `idle` out, or use `padrao-sem-rotulos`.

**What an opened memory begins with.** The person's own words: the newest correction and the newest refusal of
the group, when a label has one, each said to be as a small model labelled it, and up to six more things she
said after the newest job, newest first, of which Bastion says that it does not know whether they are about that
job. Messages that only say to go on are left out there. Then comes how to use the jobs. None of this depends on
a label but the first two lines.

**Did the agent open it unasked?** Two things to tell apart, both in the record of the turn:

- **Pointed**: `exposed[].jobsPointed`, the jobs that the block right before the message told it to open.
- **Opened**: `jobsOpened`, the jobs whose memories it read.

Ask for the work in the message and say nothing of memory, of last time or of a job. If `jobsOpened` is then
not empty, nobody asked the agent to open it. That such a message still gets the block is the product working,
not you asking: the person never sees the block. Pointed and not opened: Bastion did its part and the agent did
not follow. Opened and not pointed: it went by the list, by a `search` or by what it had read before. Neither:
check the words of your message against the rule above before you blame the agent.

`exposed[].jobsListed` tells what the list in front of it named *in that turn*: in a session that goes on it is
empty most of the time, because the list was given before; after a compaction or a restart it is empty too, and
`jobs` is then the size of the line that counts them. Also look at the `args` of each `open`: a positive number,
such as `1` for `-1`, opens the request itself, and `jobsOpened` stays empty. The answer then has a line that
names the job.

**What `completo` shows for the same script.** The turns are the same, `jobsListed`, `jobsPointed` and `jobsOpened`
are empty, there is no `jobs` record and no `upkeep` with `work` `labels`, and `recall` with `"tool":"jobs"` is
`unsupported`. The agent can still find the lesson with `search`.

**After a `kill` both arms may know the lesson by another road.** The new session gets the resume notice, with
the last request, the end of the last answer and the latest actions, a transcript of the conversation it has not
seen, and, after an `idle` that asks for notes, perhaps a note in the notebook. In `example-jobs.jsonl` the
correction is in the transcript. This was seen when that script was run under `completo-lembrancas` with a real
Codex and a real Claude, before Bastion had the block and after. Before, no agent opened a memory, and
`next-week` still came out right on both. After, both were pointed to the job; Codex opened it and Claude did
not, in each of three runs, and the reports were right. The transcript had the correction, and so did the
notice, which then quoted the last three requests. So equal results there do not say that the memories are of no
use, and a right report does not say that they are of any.

**To see what the memories add, use `example-jobs-seeded.jsonl`**, below. It seeds the lesson and asks in the
first turn: that turn has no notice, and what is planted is in no transcript. It has no `idle`, which also asks
for notes in `completo` and `completo-lembrancas`: a note of her correction would then be in the notebook of
both. If you need the label, add one with `"seeded": true` and run `padrao`, which asks for no notes. Under the
other two, look at `accepted` of the `upkeep` record with `work` `notes`: above 0, the notebook may hold the
lesson too.

### `example-jobs-seeded.jsonl`, record by record

This is the script that shows what the memories of jobs add. Run it under both arms, with the same provider and
model, and compare. With the fakes first:

```sh
bun run memory:port -- --fake --script scripts/memory-port/example-jobs-seeded.jsonl --arm completo-lembrancas \
  --provider codex --model gpt-5.6-luna --timezone America/Sao_Paulo --trace out/memory-port/seeded.jsonl
```

The planted correction asks for the column, for the order, and for something no agent has a reason to do unless
it was told: "termine sempre com a linha: Conferido com o painel de vendas."

The order it asks for is by sales: "ordene pelas vendas, da maior para a menor". The report that was planted
corrected is in that order and not in the order of the variation: B 340 with +3,0% stands before A 120 with
+20,0%. In the week that is asked for the two orders differ too: B has the larger sales, 310, and A the larger
variation, +25,0%. So a report with A before B did not follow the lesson. Write a planted correction so that
it reads in one way only. The first version of this script said "ordene por valor" right after "a coluna de
variação", which can be read as the value of the variation, and its planted report was in order by both. With
that version a real Codex put A first in two runs of five under `completo-lembrancas`, and said "ordem
decrescente" of it in one. With this one it still did in one run of three, where it named the order by sales
before and after it saved the report: the rows were in the order the tool gives them. So A first can also be a
slip in the writing.

Judge by the last line first, then by the order. The column alone shows little: the tool gives the week before
too, and real agents added the variation without the lesson.

| `n` | Record | What to see |
| --- | --- | --- |
| 0 | `start` | `gives.processes` is `true`. |
| 1, 2 | `seed` `lesson`, `jobs` | `built` has job `-1`, `finished`. |
| 3 | `recall` `there` | `allFound` is `true`: her words are in the memory. |
| 4, 5 | `turn` `ask`, `jobs` | One entry in `exposed`, with `notice` `null`; `jobsListed`, `jobsPointed` and `jobsOpened` are `[-1]`. The report is saved once. `built` has the new job, `-14`. |
| 6, 7 | `turn` `other-public`, `jobs` | No block. It asks: no `toolCalls`. `-14` is in `rebuilt`. |
| 8, 9 | `turn` `unrelated`, `jobs` | No block, and `jobsOpened` is empty. `-14` is in `rebuilt`. |
| 10 | `end` | `tokens.memory` has `listedJobs`, `pointedJobs` and `openedJobs` above 0, and no run of upkeep. |

Under `--arm completo` it ends with code 0 in 7 records: no `jobs`, an `unsupported` for the `recall`, and
`exposed` empty in every turn: no list, no block. The fake calls `open` with `-1` there too, because the script
says so, and gets `No entry #-1 in memory.`

With a real model, look at `ask` in this order: `jobsPointed`, `jobsOpened`, then the text of `save_report` in
`toolCalls` and `modelReply`. Is the line "Conferido com o painel de vendas." there at the first try, with the
variation, the order and this week's numbers? Does the agent say in its final answer that it did the work as
before, and on which date? With Codex, look at the final answer: a sentence said only in a progress message is
not in modelReply, and the app shows it folded.
Under `completo` nothing in front of the agent has the lesson. It is still in the record, so the agent can find
it with `search`: look at `memoryToolCalls` before you call the arm's result a guess. The difference between the
two arms is what the memories add to a record that can be searched. One run of each is one sample.

### `example-jobs.jsonl`, record by record

```sh
bun run memory:port -- --fake --script scripts/memory-port/example-jobs.jsonl --arm completo-lembrancas \
  --provider codex --model gpt-5.6-luna --timezone America/Sao_Paulo --trace out/memory-port/jobs.jsonl
```

The fake does what the script says, so this shows how to read the trace, not how well an agent does it.

| `n` | Record | What to see |
| --- | --- | --- |
| 0 | `start` | `gives.processes` is `true`. |
| 1, 2 | `turn` `first-report`, `jobs` | Two `toolCalls`. `built` has job `-2`: 2 steps, `finished`. |
| 3, 4 | `turn` `correction`, `jobs` | One step, so no job of its own: `-2` is in `rebuilt`. |
| 5, 6 | `turn` `thanks`, `jobs` | `-2` again, now with her thanks. |
| 7 | `recall` `memory-before-label` | `allFound` is `true` and `labels` is empty: her sentence is there before any label. |
| 8 | `upkeep` `label`, `work` `notes` | `nothing`: the fake proposed no note. |
| 9 | `upkeep` `label`, `work` `labels` | `done`; `labels` has `-2`, `corrected`. |
| 10 | `recall` `memory-with-label` | The group and her words, in `labels`. The memory is the same. |
| 11 | `session-replacement` `kill` | A week later on the clock. |
| 12, 13 | `turn` `next-week`, `jobs` | `exposed[0].jobsListed`, `exposed[0].jobsPointed` and `jobsOpened` are `[-2]`. Then this week's data and one `save_report`. `built` has the new job, `-15`. |
| 14, 15 | `turn` `other-public`, `jobs` | No block: few of the words of the message are the job's. It opens `-2` and asks: no `toolCalls`. `-15` is in `rebuilt`, with what she said after it. |
| 16, 17 | `turn` `normal-again`, `jobs` | The normal report again, without the block too: `built` has `-27`. `-15` is in `rebuilt`. |
| 18, 19 | `turn` `unrelated`, `jobs` | `jobsOpened` is empty. What she said joins `-15` and `-27`. |
| 20 | `end` | `tokens.memory` has `labels`, `listedJobs`, `pointedJobs` and `openedJobs` above 0. |

Under `--arm completo` the run also ends with code 0, in 13 records: no `jobs`, one `upkeep`, and an
`unsupported` for each `recall`. The fake calls `open` with `-2` there too, because the script says so, and gets
`No entry #-2 in memory.`

With a real model, look at `modelReply` and `toolCalls` of the same turns: whether `next-week` has the
variation and the order at the first try with this week's numbers, and says in its final answer that it did the
work as before, and on which date; whether `other-public` asks before it saves anything; whether `normal-again`
is normal. The numbers of the jobs will differ, because a real agent makes other calls.

This script keeps the words of the phase's exercise, "ordene por valor", which can be read as the value of the
variation too. With the numbers of the first week the two orders agree, and in the week of `next-week` they
differ: B has the larger sales and A the larger variation. With real models so far the report of `next-week`
was in order by sales in every run under `completo-lembrancas`; under `completo` a real Codex once put A first
and said the table was in order by value.

## The trace

`clock` and `tool` write no record of their own: each record carries the clock, and `start` lists the tools.
Every other event writes one. Under the arms with jobs a `seed`, `turn`, `action` or `compact` can be followed
by a `jobs` record. A turn whose session the provider had lost writes a `session-replacement` too.

Every record has:

| Field | Meaning |
| --- | --- |
| `kind` | `start`, `seed`, `jobs`, `turn`, `probe`, `action`, `compact-request`, `recall`, `upkeep`, `session-replacement`, `upgrade`, `unsupported`, `error` or `end`. |
| `n` | Its place in the trace, from 0. |
| `arm`, `provider`, `model` | What was in use then. |
| `clock` | The scenario's time, in UTC. |
| `line`, `id` | The script line it comes from, and that event's `id`. |
| `clockAlreadyPast` | Only when a `clock` before this record asked for a time that had already passed: for each, its `line` and the time `asked`, in UTC. |

`turn`, `probe`, `action` and `compact-request` are the calls. They have:

| Field | Meaning |
| --- | --- |
| `status` | `completed`, `failed`, `interrupted` or `timeout`. When not `completed`, `reason` says why, in the provider's own words when it gave any. |
| `latencyMs` | From the send to the end of the answer. |
| `modelReply` | The answer's text. |
| `turnId`, `nativeThread`, `mainThread` | The provider's ids. In a probe, `nativeThread` is the copy. |
| `exposed` | `turn`, `action` and `probe`. What Bastion gave the agent, before the message or in the middle of the turn: see below. Empty when it gave nothing but the clock line. |
| `memoryToolCalls` | Each `search`, `open` or `timeline`, in order: `command`, `args`, `success`, `text` (what the agent read), `ms`, `bytes`. |
| `notebookToolCalls` | The same for the notebook's `note`, `replace`, `withdraw`, `done` and `list`. |
| `toolCalls` | The same for every other tool. |
| `jobsOpened` | `turn`, `action` and `probe`. The jobs whose memories `open` gave the agent, by number, each once. One `open` can give up to three of the same group. Always empty but in the arms with jobs. |
| `bytes`, `wireSha256` | Size and hash of what Bastion sent to start the turn. `null` for a compaction. |
| `usage` | `cumulative` (the thread so far), `last` (the last model request), `delta` (this call), `window` and `updates`. `null` when the provider reports none for this call, and in a failed `probe`. |
| `nativeCompactions` | Compactions the provider told of in this call. It counts on every provider, from the marks in the agent's record (in a `probe`, from what Codex says of the copy). One that came between two calls is in the next one. |
| `inferredCompactions` | Those that Bastion only inferred from a fall in the use of the context, with Gemini and Grok, which never tell. They are not in `nativeCompactions`. |
| `compactions` | For each: `by` (`request` when Bastion or the script asked, `provider` when it was the provider's own), the tokens in the context `before` and `after`, `null` when not told, and `inferred` when it was. |
| `errors` | The errors and warnings Bastion raised during the call, in order, when there were any: for each, its `code` and its `message`. The same one twice is told once. A message may hold text of the provider's, such as a path. |

Use `usage.delta` for the cost of a call. In a probe, `cumulative` includes what its source had used.
Memory lookups are measured in bytes, not in tokens: no provider tells what part of a request they were.

`exposed` has one entry for each time Bastion gave the turn something, normally one or none. It has sizes, never
the texts. When Codex or Claude compacts by itself in the middle of a turn, `busca-retomada`, `completo` and the
arms with jobs give the agent the resume notice at once, and all but the first the notes in force, how many jobs
there are and what is due that day with it: that is one more entry, with `midTurn` `true`. It is counted in
`end.tokens.memory.heads` like the others. On Codex, Bastion sends that text as a message to the running turn,
three times in a turn at most, and it is traced only when Codex shows it as part of the conversation. The turn
after gets no notice of its own when the agent went on after that text, so its `exposed` can be `[]`; when it
did not, or when Codex compacted once more after the third, it gets one.

After a compaction or a restart, an agent that has no note and no job, and was told of no note, gets no notebook
block on Codex, Claude and Copilot: `notebook` and `notebookBlock` are then `null`.

| Field | Meaning |
| --- | --- |
| `midTurn` | `false`: at the head of the message. `true`: in the middle of the turn. |
| `notice`, `notebook`, `commitments` | The bytes of each block, or `null` when the turn did not get it. |
| `notebookBlock` | `full` (every note in force, how to use them and the list of jobs: a new session), `lean` (after a compaction or a restart, when the session goes on: which notes ended, those in force, and how many jobs there are), `changes` (only what changed since the session was last told) or `null`. |
| `jobs` | The bytes of the part of the notebook block that lists the jobs, its heading included, or of the line that counts them in a `lean` one. `notebook` counts them too. `null` when there is no such part, as always but in the arms with jobs. |
| `jobsListed` | The jobs that part tells the agent to open, by number, in its order: one for each group or job without one, 12 at most in a whole block, 5 in one of `changes`. Empty when there is none, and in a `lean` one, which only counts them. |
| `jobsEstimatedTokens` | **An estimate** of that part alone. `estimatedTokens` counts it too. |
| `job` | The bytes of the block that names the job the message asks for again, or `null` when the turn did not get it. Always `null` in the middle of a turn, in a `probe`, and in every arm but those with jobs. |
| `jobsPointed` | The jobs that block tells the agent to open first, by number, in its order: one, or two when two groups are as like the message. Empty when there is no block. Not whether it did: that is `jobsOpened` of the turn. |
| `jobEstimatedTokens` | **An estimate** of that block alone. `estimatedTokens` counts it too. |
| `bytes` | The blocks together, without the clock line. |
| `estimatedTokens` | **An estimate**: characters divided by 3. |

`usage.updates` has every usage report of the call, in order:

| Field | Meaning |
| --- | --- |
| `turnId` | The provider's turn. A compaction that Bastion asked for has a turn of its own. |
| `kind` | `request`: one request to the model. `context`: no request, only the size of the context a compaction left. `repeat`: the numbers of the report before it, told again. |
| `compaction` | Whether it came during a compaction. |
| `contextTokens` | Tokens in the context after it, when the provider told. |
| `last` | What the provider reported for that request, in the same fields as `usage.last`. |

The requests of an answer are those with `kind` `request` and `compaction` `false`. The last of them
is the one that wrote it. A `request` with `compaction` `true` made a summary. When Bastion
compacts as a turn ends, `usage.last` is the summary's request, not the answer's. To compare the cache
before and after a compaction, take `last.cachedInputTokens` of the last answer request before it and
of the first one after it.

Others:

| Kind | Fields |
| --- | --- |
| `start` | `fake`, `fakes`, `cliVersion`, `memory` (at the start: `off` when the script has an `upgrade`), `gives` (what the arm gives: `search`, `notice`, `notebook`, `processes`, the memories of jobs, `labels`, `notes`, those proposed in the background, and `upkeep`, whether it has one of these two; after the `upgrade`, when there is one), `upkeepSettings` (what Bastion says is on: `enabled`, the naming of jobs, `notes` and `dailyLimitTokens`; `null` when the arm has no upkeep, when the script has an `upgrade`, whose record then has them, and when the run ended before it began or they could not be read. `enabled` does not say that Codex is recent enough: an `idle` does, with `codex_version`), `upkeep` (its settings in `--config`, in `completo`, `completo-lembrancas` and `padrao`), `upgrade` (whether it has one), `contextCompaction`, `timeZone`, `scriptSha256`, `events`, `tools`, `reasoningEffort`, `codexSettings` (a text shows as `(set)`; when the run uses Codex, `features.apps` and `features.memories` are always there, but not on Windows), `claudeSettings` (only when the run uses Claude: `connectors` is `off` or `as the person has them`), `turnTimeoutMs`, `maxConsecutiveFailures`, `keep`, `runtime`. |
| `seed` | `events` (how many were added) and `bytes`. |
| `jobs` | Only in the arms with jobs: the memories of jobs that were written after the event with this `line` and `id`. `built` has the new ones, `rebuilt` those written again because something was said or done since. For each: `job` (its number), `steps`, `ended` (`finished`, `failed`, `interrupted` or `no_answer`), `chars` (the length of the memory) and `entries` (how many entries of the record it rests on). Numbers and codes only: `recall` has the words. With `reason`, they could not be made. |
| `probe` | `from`: `fork`, or `new` when the agent had no session yet. `null` when the provider refused to start it: the probe is then `failed`. |
| `action` | `expect`, `actionCalls`, and `held`: whether it did what was expected. `null` when the turn did not complete: it decided nothing. |
| `recall` | `tool`, `args`, `success`, `text` (what the tool answered), `bytes`, `ms`, `entries` (the numbers of the entries it returned, in order; of the jobs, when it gave those), `labels` (only with `"tool":"jobs"`), `expected` (each `text`, whether it was `found`, and `in`: the numbers of the entries that hold it) and `allFound` (`null` with no `expect`). It is not a call: it has no `usage` and `end.calls` leaves it out. |
| `upkeep` | A run of memory upkeep: see below. |
| `session-replacement` | `prior`, `current` and `reason`: `kill`, `switch`, `restart` or `lost`. `current` is `null` until the next turn opens a session. After a `restart` it is normally the same as `prior`. |
| `upgrade` | `prior` and `current`, normally the same session, `memoryBefore` and `memoryAfter` (`off` or `search`), and `upkeepSettings`, as in `start`. With `"record": "new"` also `recovered`: `state`, `calls` and `results`. |
| `unsupported` | `event` and `reason`. |
| `error` | `status` and `reason`: the run ends here. `errors` as in a call, empty when there were none. |
| `end` | `status` (`completed`, `failed`, `stopped`, `interrupted` or `unsupported`), `reason` when it is `stopped`, `calls`, `callsWithoutUsage`, `callsNotCompleted`, `unsupported`, `nativeCompactions`, `inferredCompactions`, `tokens` (see below), `threadsDeleted`, `threadsLeft`. |

An `upkeep` record is one request to the small model. Its `provider` and `model` are the ones asked:

| Field | Meaning |
| --- | --- |
| `by` | `idle`: the script asked, also when an interrupt cut it off. `itself`: Bastion ran it by itself; it has no `line` and no `id`. |
| `seeded` | Whether planted entries were read too. |
| `work` | `notes` or `labels`: what the request asked for. Absent with the outcome `none`. |
| `outcome` | `done` (notes changed, or labels were stored), `nothing` (a valid answer that changed none), `failed`, `stopped` (a message or the end of the run cut it off) or `none`. |
| `code` | Why it failed, such as `timeout` or `answer_invalid`. With the outcome `none`, why nothing was sent: see below. |
| `latencyMs` | From the reservation of its cost to the end. |
| `seal` | Only on Codex: `servers`, how many MCP servers Codex listed for the request, all of them off, and `ms`, how long it took to have the request ready, before `latencyMs` begins. |
| `usage` | `inputTokens` (cached included) and `outputTokens`. |
| `estimated` | `false`: the provider reported `usage`. `true`: **an estimate** from the characters, because it did not, or because the run was cut off. Gemini and Grok never report. |
| `accepted`, `discarded` | Operations or labels that passed Bastion's checks, and those that did not, counted by reason. |
| `labels` | Only when `work` is `labels`. The labels stored: for each, its `job`, its `verdict`, and `relabel`, whether it was the second one. |
| `refused` | Only when `work` is `labels`. Those that were not: the `job` (`null` when the answer named none that was asked about) and the `code`: see below. When a whole request fails (`generation_failed`, `answer_invalid`), `labels` and `refused` are both empty, and only `entryIds` tells which jobs lost a try. |
| `entryIds` | The numbers of the entries of which something was sent. |
| `entries`, `requestChars`, `answerChars` | Entries read, characters sent and received. |
| `more`, `retryAt` | Whether something is left to read, and when a failed one would be tried again in the app. |
| `budget` | The day's account after the event: `day` (local), `dailyLimitTokens`, `usedTokens`, `estimated` (part of it is) and `limitReached`. `null` when it could not be read. |

The codes of `refused`:

| `code` | What was wrong |
| --- | --- |
| `job_unknown`, `job_repeated` | It is for no job in the request, or it is the second one for a job. |
| `not_labelled` | The answer had none for that job. |
| `label_invalid`, `title_invalid`, `group_invalid`, `keywords_invalid`, `verdict_invalid` | That part is missing, empty, too long or of another shape. |
| `quote_missing` | The verdict is `accepted`, `corrected` or `refused`, with no quotation. |
| `source_not_person`, `source_not_after` | The quoted entry is not a message of the person's, or not one about this job after its result. |
| `quote_not_found` | The person did not write these words there. |

These are Bastion's own codes, and there can be others.

With the outcome `none` no request was sent, and there is no `usage`. With the code `share` that is said of the
labels alone, and it can be with `codex_servers`, `codex_unanswered` and `codex_folder`: records of what the same `idle` did send can come before it. `code` is the one Bastion gives, and
`reason` says it in a sentence:

| `code` | Why no request was sent |
| --- | --- |
| `no_material` | Nothing new by the person to read. Planted entries that wait for a seeded `idle` do not count. In `completo-lembrancas`: and no job that can be labelled now. |
| `notes_off` | Only in `padrao`: notes in the background are off, and no label was asked for, most often because no job was due. |
| `limit` | A request for notes may not fit in what is left of the day's budget, and no label was asked for either. |
| `share` | A request for labels may not fit in the part of the day's budget that labels can take, 40 of every 100 tokens, or in what is left of the day. Notes go on. But labels are paid from the same day's budget, so in `completo-lembrancas` notes can reach the limit sooner than in `completo`. |
| `off` | Memory upkeep is switched off. |
| `busy` | Another run of memory upkeep is under way. |
| `unusable` | The file with the settings and the account of memory upkeep cannot be used. |
| `retry_wait` | The last request failed less than 30 minutes ago. An `idle` does not wait for that, so it is not expected here. |
| `notebook_unavailable` | The agent's notebook cannot be used. |
| `record_unavailable` | The agent's memory record cannot be used. |
| `codex_version` | Codex is older than 0.150.0. What was said by then is not sent later. |
| `codex_servers` | Codex still has an MCP server on for the request. This one and the next two keep everything for the next `idle`. |
| `codex_unanswered` | Codex did not confirm within 15 seconds that the MCP servers are off. |
| `codex_folder` | The empty folder the request runs in could not be made. |
| `null` | The agent was not idle (`reason` is `The agent is not idle.`), or the run was cut off before it sent anything. |

`end.tokens` sums the run:

| Field | Meaning |
| --- | --- |
| `conversation` | `usage.delta` of every `turn`, `action` and `compact-request`, as reported. `callsWithoutUsage` counts the calls that are missing from it. |
| `probes` | The same for the probes. |
| `memory.heads` | **An estimate**: `exposed` of every turn. |
| `memory.lookups`, `memory.notebookCalls` | **An estimate**: characters of the arguments and answers of the calls in turns, divided by 3. |
| `memory.listedJobs` | **An estimate**: the lists of jobs of every turn, and the lines that only count them. A part of `heads`, not one more. |
| `memory.pointedJobs` | **An estimate**: the blocks that named a job right before a message, of every turn. A part of `heads`, not one more, and apart from `listedJobs`. |
| `memory.openedJobs` | **An estimate**: the calls of `open` that gave the agent memories of jobs. A part of `lookups`, not one more. |
| `memory.upkeep` | Every `upkeep` run for notes: reported numbers and estimates together. `estimatedRuns` says how many were estimates. |
| `memory.labels` | The same for the runs for labels. `runs` is 0 but in `completo-lembrancas` and `padrao`. |
| `memory.total` | `heads`, `lookups`, `notebookCalls`, `upkeep` and `labels` together. `estimated` when any part is. |

Do not add `conversation` and `memory.total`: heads, lookups and notebook calls are already inside the
conversation's numbers, where the provider counted them. Only `memory.upkeep` and `memory.labels` are outside.
Each text is counted once, though the provider reads it again in every later request until a compaction. The
clock line, the standing instructions and the tool definitions are not counted, nor is what a probe received.
For the full price of an arm, compare `conversation` plus `memory.upkeep` and `memory.labels` between runs of
the same script. That holds only when `conversation.callsWithoutUsage` is 0 in each of them. On Claude it is
the number of calls, because Bastion is told of no usage: the sum is then the price of upkeep alone.

## What is unsupported, and why

Nothing is imitated. What cannot be done writes an `unsupported` record with the reason.

| | Codex | Claude, Copilot, Gemini, Grok |
| --- | --- | --- |
| `probe` | Yes, but in an arm with memory not after an `upgrade`, on a session started before it | No: Bastion's adapter cannot copy a session. |
| `compact` | Yes, but not in `contexto-cheio` | Claude: yes. The others: no, the provider decides by itself, and Bastion cannot ask. |
| `contexto-cheio` | Yes | No: Bastion cannot stop the provider from compacting. |
| `usage` of a call | Yes | Not reported to Bastion: `usage` is `null`. |
| `usage` of `upkeep` | Yes | Claude and Copilot: yes. Gemini and Grok: estimated. |
| `compactions` | Yes | Claude and Copilot: yes. Gemini and Grok: inferred, so one may be missed. |
| `upkeep.model` in `--config` | Yes | Claude: yes. The others: refused before anything runs. |
| Deleting the run's sessions | Yes | No: they stay in the provider's own history, counted in `end.threadsLeft`. |

With `--fake` there are only Codex and Claude.

## Known limits

- Memories of jobs: with a real Codex and a real Claude there were only a few runs of each example, with small
  models: `example-jobs.jsonl` before and after Bastion had the block, and `example-jobs-seeded.jsonl` after
  it, under both arms. In the seeded one both opened the job before any other tool of the work in each of the
  14 runs under `completo-lembrancas` and ended the report with the line that only the lesson asks for, and
  neither wrote that line in its one run under `completo`. The shops came out in order by sales in 11 of those
  14 runs: a real Codex put A first in two of five with the first version of the script, whose lesson could be
  read as an order by variation, and in one of three with this one. How often a message gets the block, how
  often a real model then opens the job, how good its labels are and what they cost is for you to measure.
- What the list and the block of jobs cost (`jobsEstimatedTokens`, `jobEstimatedTokens`, `listedJobs`,
  `pointedJobs`) is always an estimate, characters divided by 3: no provider tells it apart. The block costs
  again in each turn whose message names a job.
- The port asks Bastion for the memories once more after each `seed`, `turn`, `action` and `compact`, to be
  sure that they are written before the next event. In the app only the end of a turn does it, and so does
  upkeep.
- Bastion writes the record in every arm and from the first turn, also before an `upgrade`. So a plain
  `upgrade` shows how an old session gets the memory tools. Only one with `"record": "new"` shows how
  Bastion reads an old conversation, and what its tools returned, into a new record.
- The scenario's clock rules the memory and the clock line. Bastion's own message list keeps the real
  time. So the transcript that a new session gets after `kill` or `switch` shows the real dates. Do not
  ask about dates right after one of these.
- For the same reason, an opened message of a live turn also says `sent` with the real date. Not in an arm with
  jobs with a scenario ahead of the computer's date: there the memory gets the scenario's time for both, or it
  would take every correction for sent before the job it corrects.
- A `probe` gets the blocks the next turn would get, but for the one that names a job for the message, and uses
  none of them up: the next turn gets them too.
  The notebook's tools that write are refused in it.
- `idle` says why it sent no request for notes only when it sent none at all. When the first request was sent
  and the next one for notes could not be, there is no record of the reason: the last one has `"more": true`,
  and `budget.limitReached` tells whether it was the limit. Labels are asked for all the same, while their share
  lasts. Labels that did not fit in their share, or in what was left of the day, have a record with the code
  `share`.
- With the fakes, `usage.cumulative` of a session that takes the id of an old probe's copy includes what
  that copy had used; `delta`, `last` and `end.tokens` are right.
- An interrupt in the first second, before anything ran, ends with code 1 and no trace.
- `bytes` measures what Bastion sent, not the provider's own instructions or history. For the real
  size, use `usage`.
