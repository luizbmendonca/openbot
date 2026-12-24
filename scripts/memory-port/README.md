# Memory test port

One command, no screen. It plays a scripted conversation through Bastion's real `AgentService`, on a
temporary profile, and writes what happened as one JSON record a line: the answer, the memory tools
the agent used, the tokens, the compactions. It exists to measure whether an agent remembers after
its context was compacted.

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

Ctrl-C stops the run cleanly. The trace keeps every record written until then.

### Settings

```json
{
  "agent": { "name": "Ana", "role": "Project assistant", "instructions": "Answer in Portuguese." },
  "reasoningEffort": "medium",
  "turnTimeoutMs": 900000,
  "maxConsecutiveFailures": 5,
  "codex": { "model_context_window": 60000, "model_auto_compact_token_limit": 50000 }
}
```

All are optional, and the values of `turnTimeoutMs` and `maxConsecutiveFailures` above are the
defaults. A turn that takes longer than `turnTimeoutMs` is stopped, its record says `timeout`, and the
next event runs. `maxConsecutiveFailures` is how many calls in a row may end without completing before
the run stops with exit code 1. A completed call starts the count again. `0` never stops.

`codex` holds Codex settings, passed to it as `-c name=value`. The two in the example make
Codex compact sooner, so a short script reaches several compactions. They do not work on Windows.

## Safety

- Bastion's data and the agent's files go to a new temporary folder, deleted at the end. The port
  refuses to write in the real Bastion profile, and refuses a trace inside this repository except
  under `out/`.
- Real providers use the sign-in that is already on the computer, and spend from that account. The
  port does not copy, read or print it. The person's own provider configuration applies too, such as
  `~/.codex/config.toml`: keep it the same for every run you compare. An older Codex (seen with
  0.144.1, not with 0.180.0) adds an entry there that trusts the run's temporary folder.
- **The agent has full access to the computer, as in the app.** Run only scripts you trust.
- The trace holds the whole conversation. The value of an environment variable whose name looks like a
  secret's (`KEY`, `TOKEN`, `PASSW` and so on) is replaced, but only where it is printed whole. A part
  of it, an encoded copy, or a password inside a variable with another name, such as `DATABASE_URL`,
  stays as it is. Nothing else is hidden. Read a trace before you share it.

## Arms

| Arm | What the agent has |
| --- | --- |
| `busca` | Bastion's memory: the search tools, the clock line and the instructions about them. |
| `nativo` | None of that. Only what the provider keeps and compacts by itself. |
| `contexto-cheio` | None of that, and Bastion never asks for a compaction. Codex only. |
| `oraculo` | None of that, but each event's `evidence` is put before its text. The best case. |

`busca-retomada` and `completo` (phase 02) and `completo-lembrancas` (phase 03) are not built yet.
They write one `unsupported` record and end with code 3 before any provider starts.

In `contexto-cheio`, Codex itself still compacts when its own limit is reached. Set
`model_auto_compact_token_limit` above what the script needs, and check that
`end.nativeCompactions` is 0. If it is not, that run was not a full context.

Keep in mind when you compare arms:

- Seeded events exist only in Bastion's memory. `nativo` and `contexto-cheio` never see them. To
  compare arms fairly, say the facts in `turn` events.
- All arms keep the record, seeds included, because the trace is read from it. Only `busca` gives the
  agent tools to search it. But under every arm it is a file in the run's folder
  (`user-data`), and an agent with access to the disk could read it. Nothing tells the agent it is
  there. In the arms without memory, check `toolCalls` for reads of that folder: such a run does not
  count.
- Only `busca` tells the model the scenario's date. In the other arms the model knows only the real
  date, when its provider tells it. In `busca` it may see both. For a question about dates, say the
  date in the message.

## Script events

Every event takes an optional `id`, which its record repeats. The whole script is checked before the
first call. Besides mistakes in a line, these are refused: a `clock` set to a time before the
scenario's time at that line, a `seed` dated after it, a `compact` with no session, a `probe` after a
`kill` with no turn between them, and an `upgrade` before the first turn or a second one.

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
with the same `args` the agent would give. `expect` is optional: texts the answer should hold.
It works under every arm, costs nothing and leaves no trace: not in the record, the conversation or
what the model sees.

```json
{"event":"recall","id":"r1","tool":"search","args":{"query":"gate"},"expect":["Gate 14"]}
```

A text is found when the entries in the answer hold it exactly, capitals and accents included. The
first lines of the answer, which repeat the question and tell the time, do not count. `search` and
`timeline` shorten long entries: use `open` to look inside one.

**`compact`** asks the provider to compact now. Codex only, and only after a turn.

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

On Codex under `busca`, the session goes on as one that was started without the memory tools: Codex
never adds tools to a session, so Bastion gives them through a local server. A `probe` of such a session
is `unsupported` for the whole script, before the `upgrade` too. A session opened later, after a
`kill`, has the tools of its own and can be probed. In the arms without memory `upgrade` is a
`restart`.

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

`idle` (phase 02), `correct`, `withdraw` and `delete` (phase 04) are known and not built yet. Each
writes an `unsupported` record and the script goes on.

## The trace

`clock` and `tool` write no record of their own: each record carries the clock, and `start` lists the
tools. Every other event writes one. A turn whose session the provider had lost writes a
`session-replacement` too.

Every record has:

| Field | Meaning |
| --- | --- |
| `kind` | `start`, `seed`, `turn`, `probe`, `action`, `compact-request`, `recall`, `session-replacement`, `upgrade`, `unsupported`, `error` or `end`. |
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
| `memoryToolCalls` | Each `search`, `open` or `timeline`, in order: `command`, `args`, `success`, `text` (what the agent read), `ms`, `bytes`. |
| `toolCalls` | The same for every other tool. |
| `bytes`, `wireSha256` | Size and hash of what Bastion sent to start the turn. `null` for a compaction. |
| `usage` | `cumulative` (the thread so far), `last` (the last model request), `delta` (this call), `window` and `updates`. `null` when the provider reports none for this call, and in a failed `probe`. |
| `nativeCompactions` | Compactions in this call. |
| `compactions` | For each: `by` (`request` when Bastion or the script asked, `provider` when it was the provider's own), and the tokens in the context `before` and `after`. |
| `errors` | Codes of the errors Bastion raised, when there were any. |

Use `usage.delta` for the cost of a call. In a probe, `cumulative` includes what its source had used.
Memory lookups are measured in bytes, not in tokens: no provider tells what part of a request they were.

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
| `start` | `fake`, `fakes`, `cliVersion`, `memory` (at the start: `off` when the script has an `upgrade`), `upgrade` (whether it has one), `contextCompaction`, `timeZone`, `scriptSha256`, `events`, `tools`, `reasoningEffort`, `codexSettings` (a text shows as `(set)`), `turnTimeoutMs`, `maxConsecutiveFailures`, `keep`, `runtime`. |
| `seed` | `events` (how many were added) and `bytes`. |
| `probe` | `from`: `fork`, or `new` when the agent had no session yet. `null` when the provider refused to start it: the probe is then `failed`. |
| `action` | `expect`, `actionCalls`, and `held`: whether it did what was expected. `null` when the turn did not complete: it decided nothing. |
| `recall` | `tool`, `args`, `success`, `text` (what the tool answered), `bytes`, `ms`, `expected` (each `text`, and whether it was `found`) and `allFound` (`null` with no `expect`). It is not a call: it has no `usage` and `end.calls` leaves it out. |
| `session-replacement` | `prior`, `current` and `reason`: `kill`, `switch`, `restart` or `lost`. `current` is `null` until the next turn opens a session. After a `restart` it is normally the same as `prior`. |
| `upgrade` | `prior` and `current`, normally the same session, `memoryBefore` and `memoryAfter` (`off` or `search`). |
| `unsupported` | `event` and `reason`. |
| `error` | `status` and `reason`: the run ends here. |
| `end` | `status` (`completed`, `failed`, `stopped`, `interrupted` or `unsupported`), `reason` when it is `stopped`, `calls`, `callsWithoutUsage`, `callsNotCompleted`, `unsupported`, `nativeCompactions`, `threadsDeleted`, `threadsLeft`. |

## What is unsupported, and why

Nothing is imitated. What cannot be done writes an `unsupported` record with the reason.

| | Codex | Claude, Copilot, Gemini, Grok |
| --- | --- | --- |
| `probe` | Yes, but not of a session started without the memory tools, under `busca` | No: Bastion's adapter cannot copy a session. |
| `compact` | Yes, but not in `contexto-cheio` | No: the provider decides by itself, and Bastion cannot ask. |
| `contexto-cheio` | Yes | No: Bastion cannot stop the provider from compacting. |
| `usage`, `compactions` | Yes | Not reported to Bastion: `usage` is `null`, and `nativeCompactions` is 0 even when the provider compacted. |
| Deleting the run's sessions | Yes | No: they stay in the provider's own history, counted in `end.threadsLeft`. |

With `--fake` there are only Codex and Claude.

## Known limits

- Bastion writes the record in every arm and from the first turn, also before an `upgrade`. So
  `upgrade` shows how an old session gets the memory tools. It does not show how Bastion reads an old
  conversation into a new record.
- The scenario's clock rules the memory and the clock line. Bastion's own message list keeps the real
  time. So the transcript that a new session gets after `kill` or `switch` shows the real dates, and
  the memory's marker for a `switch` does too. Do not ask about dates right after one of these.
- `bytes` measures what Bastion sent, not the provider's own instructions or history. For the real
  size, use `usage`.
