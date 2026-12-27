# Privacy

OpenBot is local-first and has no OpenBot-operated account, cloud backend, telemetry service, or
remote conversation store.

## Data stored on your Mac

- `~/OpenBot/Bots` contains one workspace per agent.
- `~/OpenBot/Threads` contains one workspace per standalone thread.
- `~/OpenBot/Shared` contains managed transfers shared between agents.
- `~/OpenBot/Downloads` contains files downloaded by the embedded browser.
- `~/Library/Application Support/OpenBot` contains agent metadata, the text of your conversations,
  message queues, attachment drafts, the shared browser profile, cookies, and application preferences.
- `memory/` in that same folder contains the memory record of each agent and of each standalone thread,
  with its notebook and its memories of jobs. See [Agent memory](#agent-memory).
- `memory-work.json`, also there, contains the settings of [memory upkeep](#memory-upkeep) and what it
  used in the day: agent ids, provider and model names, times, counts, and what each run was for and how
  it ended, never a text or an agent's name.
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
- If a conversation began before OpenBot kept this record, OpenBot also copies into it what the agent's
  tools were given and returned before then, as far as the provider still gives it. See
  [Tool results from before the update](#tool-results-from-before-the-update).
- **A secret that a command prints stays in the record**, and in backups made after that. The same
  goes for a password or key you type in a message. If that happens, change the secret.
- The file stays on your computer. Parts of it go to the agent's provider: what the agent finds when it
  searches its own record, its [notebook](#notebook), its memories of [jobs](#jobs-the-agent-did), the
  [resume notice](#resume-notice), and the excerpts that [memory upkeep](#memory-upkeep) sends.
- A thread that follows an agent keeps its own record, notebook and jobs. It does not read the agent's
  memory, and the agent does not read the thread's. The agent's name, title and prompt go to the provider
  of the thread, which can be another one than the agent's. Deleting the agent leaves the thread and its
  memory.
- A backup includes it, unless that record is over 1 GB or cannot be copied; OpenBot then tells you.
  So do the automatic copies made before an update, unless memory is over 200 MB or cannot be copied,
  and the folders a restore sets aside.
- Deleting the agent or the thread removes its record. Copies made before that still hold it: delete
  them too if you want nothing to remain. The provider's program keeps a copy of the agent's turns as
  well, which OpenBot does not remove: see [The provider's own copy](#the-providers-own-copy).
- **Deleting an agent leaves more than copies**: its folder, its routines, its research, the runs of its
  workflows, the emails made from its answers, and what it and other agents wrote to each other. A
  deleted thread can leave some of these too. See
  [what stays and how to remove it](docs/PROFILE.md#deleted-agents-and-older-copies).

[docs/PROFILE.md](docs/PROFILE.md) lists every file and copy.

### Tool results from before the update

In a conversation that began before OpenBot kept a record, the agent used tools that the record did not see.
OpenBot reads them through what each provider's own software offers for that, and copies the old tool calls
and their results into the record. It does this in the background while the provider is connected, and asks no
model anything for it. A session that was read is not read again, and one that gives an error, or that the
provider no longer has, is tried three times in all. One that the provider did not give within two minutes
is read again the next time the provider connects. The conversation on screen stays as it was, and the app
does not tell you how much came back. There is no switch for this copying.

**Which conversations are read, and when.** OpenBot knows the agent's current session and, after a switch, the
last one it had with each earlier provider.

- **Codex and Claude:** all of these are read, without opening them.
- **GitHub Copilot, Gemini and Grok:** a session is read only once OpenBot has it open for another reason:
  because you opened the conversation on screen, or because the agent answered in it. **OpenBot opens no
  conversation with these three for this.** If you moved the agent from one of them to another provider, what
  its tools returned there is in the record only if OpenBot had that session open at some time since the update.
  If not, it stays out until you move the agent back and the conversation is opened there. With Gemini
  and Grok, when a message opened it and the agent works on that message for more than ten minutes, the old
  results may come only after OpenBot opens the session again, such as after a restart.

**What comes back is what the provider still gives, and that can be only part of it, or nothing.** This is what
we know, and the list is not complete:

- **Codex:** from sessions begun with Codex CLI 0.151.0 or newer, commands, calls to MCP servers and to
  OpenBot's own tools, and changes to files. With 0.177.4 and 0.180.0 the middle of a long output was cut out.
  From sessions begun with 0.150.0 or older, only the calls to MCP servers and the changes to files: what a
  command printed does not come back, also from messages you sent there with a newer version. When
  Codex's own history no longer has a session, it gives nothing until the agent answers in that session again.
- **Claude:** calls and results in the form the model got them, so a large output can be only its beginning.
  Nothing from before the last time Claude compacted the conversation.
- **GitHub Copilot:** calls and results as Copilot kept them, so a large output can be only its beginning.
- **Gemini and Grok:** what the program repeats when it opens the conversation. It gives no times, so OpenBot
  dates these entries by the messages around them. What a sub-agent did can be among them.

We ran this with the real Codex and a pretend model. For Copilot we ran the real program with a pretend model;
for Claude we used session files that we made ourselves; for Gemini and Grok, only a stand-in for the program.
With real accounts we ran only a short script in which one command prints one line. With Codex CLI 0.177.4
the line came back in all five runs made after we fixed a slow start; before that fix it came back in one run
of six. With Claude Code 2.1.332 it came back in the one run we made. The rest of this list was not run with a
real account.

- **An old secret can now be in the record.** If a command printed a password back then, and the provider still
  has it, it is now in the record, the agent can find it, and it is in the backups made from now on. OpenBot
  does not filter it out. If that happens, change the secret.
- Images are left out here too, and so is your answer to a question the agent marked as secret.
- The agent can tell such an entry apart. In a search its line starts with `[recovered]`, or with
  `[recovered, approximate time]` when the time is not the tool's own. When the agent opens the entry, it
  reads that it came from the provider's copy, which may be shortened.
- What the agent finds there goes to its provider, like the rest of the record, also after a switch to another
  one. OpenBot does not send it on its own: [memory upkeep](#memory-upkeep) leaves these entries out, no memory
  of a [job](#jobs-the-agent-did) is made from them, and the [resume notice](#resume-notice) at most gives the
  number of one. If the agent itself writes a note that rests on one, that note is like any other. What the
  agent repeats of one in an answer is part of that answer: memory upkeep can send it, and a memory of a job
  can hold it.
- **There is no limit on how much is copied, and it can end your automatic copies.** In our tests, 5,000 results
  of 20,000 characters took more than 100 MB. A record over 1 GB is left out of a backup, and when all memory
  together is over 200 MB the automatic copies made before an update leave it out.

### Notebook

Each agent and each standalone thread also has a small notebook of decisions, facts and commitments
(something promised for a date; a reminder you ask for is one too).

- Each note is one short text with its dates, the exact words it rests on, and which entry of the
  record they come from.
- The agent can write and change notes, for example when you ask it to remember something. If you turn on
  notes in the background, which are off at first, [memory upkeep](#memory-upkeep) can add, replace and
  withdraw notes too. The app has no list of the notes: ask the agent for them.
- The notebook is in the same file as the record, so what is said above about backups, copies and
  encryption holds for it too. A note that was replaced, was withdrawn or has expired stays in the file
  as a past one. Deleting the agent or the thread removes the notebook with the record.
- It goes to the agent's provider as part of the agent's turns: the notes in force, as many as fit, in a new
  session and after an interruption; between those, what changed; except in a new session, the numbers of the
  notes that ended since the agent was last told; commitments that are due or overdue; and any note the agent
  looks up, past ones included, with the exact words it rests on.

### Jobs the agent did

When an agent ends a job of two or more steps, OpenBot writes a short memory of how it was done, on your
computer and without a model. It holds who asked and what, the request of the job just before it, the steps
with the start of what each tool was given and returned, the errors, the end result and how the job ended,
what you said just before it, while it was being done and after it, with the agent's answers, the dates and
times with your time zone, the provider, and numbers that tell where in the record each part is. Here
"after it" means the messages the agent got in the four days after the job, with what you then answered or
added to one of them, even later. It also holds what other agents and research runs sent while it was being
done, and what the agent then did with what you said after it. What does not fit in 4,500 characters is cut
or only counted, such as the middle steps of a long job; of what you said after it, only the first messages
are there.

- It is in the same file as the record, so what is said above about backups, copies and encryption holds
  for it too. It is made of text the record already has: a password that a tool printed can be in it.
  What [memory upkeep](#memory-upkeep) adds to a job is kept there too, such as its title, its group, its
  keywords and what you said of the result, with your words quoted. Deleting the agent or the thread
  removes all of it.
- The app has no list of these memories yet, and one of them cannot be deleted by itself. If one is wrong,
  tell the agent.
- They go to the agent's provider as part of its turns. In a new session, a list of the jobs goes with the
  notebook: the start of what was asked or a group name, who asked when it was not you, the dates, how often
  it was done and how often you corrected it, whether it was not finished or you refused it, and a number to
  open it by. Later in that session the lines that are new go, and after an interruption that leaves the agent
  in the same session, only how many jobs there are. When a message that starts a turn, yours, a routine's,
  another agent's or a research run's, seems to ask for a job the agent did before, the line of that job or
  its group, written as in the list, can go before the message too, or two such lines. A text with them tells
  the agent to open that memory first if the message does ask for such work, and to compare it with the
  message before it acts: what the message says or forbids comes first. This can happen each time such a
  message comes, also for a job that the list did not show. To tell, OpenBot compares the words of the message
  with the jobs in the agent's memory, by the start of what was asked, the title, the group and the keywords.
  It does so on your computer and without a model: nothing is sent to find the job, and nothing is kept of the
  comparison. When the agent searches its record, up to three jobs that match are in the answer, each with its
  date, its group, how often you corrected jobs of that group, whether it was not finished or you refused it,
  and the start of what was asked. OpenBot also tells it how many entries match without the period or the
  types it asked for, or have only some of its words; that too is counted on your computer. A whole memory
  goes when the agent opens it, up to three at a time. It starts with your own words: the newest correction
  and the newest refusal in that group, when a small model labelled one, and up to six more things you said
  after its newest job, also when they were about something else, up to 400 characters of each. After that
  come its name and group, what you said of the result, with your words quoted, what you corrected or refused
  in other jobs of that group, and the numbers and dates of other jobs of it. **After a switch to another
  provider, the new one gets all this too**, with the start of what tools were given and returned under the
  earlier one.
- OpenBot makes them for jobs done since the update that brought them. Old tool results that OpenBot copied from
  the provider make none.

### Resume notice

After an interruption, OpenBot puts a notice before the next message the agent gets. An interruption is when
the provider compacts the conversation or stops during a turn, OpenBot is closed and opened again, the
provider's session is lost, or you switch the agent to another provider. Gemini and Grok do not say that they
compacted: OpenBot guesses it from the use they report. A message that starts with `/` goes without the
notice, and so does one for which it is not ready in time; a later message then carries it. When Codex or
Claude compacts in the middle of a turn, OpenBot can also give the notice during that turn. Once the agent
went on after it, the next message normally does not carry it again.

- OpenBot builds it from the agent's record on your computer, without a model. It holds what happened and what
  is still open: the request of the last turn, yours or that of a routine, another agent or research, if that
  turn did not come to its end, with your latest answer since then to a question the agent asked; after such a
  turn, also the newest later message of yours that got no turn, for example because the provider refused it,
  quoted as not answered, and how many more there were; how many messages wait; the open steps of the agent's
  plan; and a question you have not answered. It also holds what the agent did since the last notice it
  received that may have changed something: messages it sent, files it changed, commands and other tool calls,
  each with the start of what it was given or only counted. A call whose result is not known is told again,
  also an older one, back to the eighth of your latest requests, or to the request of the turn that was cut
  off when that is older. After a lost session or a switch, so is all that an earlier notice told of that
  time.
- The last request, when it is not open, and the end of the agent's last answer are in it only after a lost
  session or a switch, or when your new message only says yes or to go on.
- The whole notice is at most 1,600 characters. What does not fit is cut or only counted, and the agent can
  look it up in its record.
- **A request of yours that it quotes is as you wrote it, also when it holds something you corrected later.**
  When a note was made from a message it quotes, and that note was since replaced, withdrawn or has expired,
  the notice says so right after the quote, with the number of the note. The old words stay in it. If the same
  message also holds what is true now, there is no such mark. Nor is there one for an old value that was never
  noted or that you said again in another message, in what the notice quotes of the agent's last answer or of
  what tools were given, or when the notebook could not be read. We have not measured whether a model heeds
  the mark.
- It goes to the agent's provider with the message. The conversation on screen does not show it.
- **After a switch, the new provider gets it.** It then carries short excerpts of what the agent's tools were
  given under the earlier provider, up to 70 characters of each call or the names of up to five of its files,
  the names of up to five files that were changed, and whether a call failed, but not what the tools returned.
  The last request, a later message of yours that got no turn, the end of the last answer and the open steps
  of the plan can be longer, up to 300 characters each, and the question you have not answered, or your answer
  to one, up to 200. The notebook goes to the new provider too, with the start of the words its notes rest on,
  also when a tool returned those words under the earlier provider.
- **After a switch, the new provider also gets the conversation it has not seen**, with the next message:
  your messages and those of your routines, what the agent wrote, and the messages between it and other
  agents, with their times and the names of attached files. That is up to 60,000 characters; when there is
  more, the newest messages go. What tools returned and what attached files hold are not in this part. The
  same goes to a new session when the provider's session was lost.
- **After a switch, the agent can still look up what its tools returned before it.** That is in its record,
  and what the agent finds there goes to the new provider. It can read a whole result, not only an excerpt. The
  same goes for the [results from before the update](#tool-results-from-before-the-update) that were copied.

The notebook, the resume notice and the memories of jobs have no switch of their own. Deleting the agent
does not take back what was already sent to the provider.

### The provider's own copy

**The provider's program keeps its own copy of the agent's turns on your computer.** What OpenBot adds to a
turn is in that copy too: the resume notice, the notebook, the jobs, and the conversation sent after a
switch or a lost session. With Codex and Claude, so are the instructions of the agent or thread, with the
agent's name and prompt or the thread's own prompt, when OpenBot gives them again to a conversation that
already began: after you change them, after the provider shortens the conversation, or when OpenBot does
not know which ones it has. With Gemini and Grok they can be in it too: OpenBot can send them with the
first message, and again with the next one after you change them.

- Codex keeps it in `~/.codex`, Claude in `~/.claude` and GitHub Copilot in `~/.copilot`. Gemini and Grok
  may keep one in `~/.gemini` and `~/.grok`.
- In `~/.codex` the text is in more than one place: the session files in `sessions/`, and databases of
  Codex's own, with the files beside them. Which ones depends on the version: `state_5.sqlite`,
  `thread_history_1.sqlite` and `logs_2.sqlite` are three. If you delete only the sessions, text remains.
- With Claude, each step of a workflow and each research run leaves a session of its own in
  `~/.claude/projects`, in the folder there of the agent or thread that did the work.
- If you moved one of these folders with the program's own variable (`CODEX_HOME`, `CLAUDE_CONFIG_DIR`,
  `COPILOT_HOME` or `GROK_HOME`) and OpenBot runs with that variable too, the copy is there instead:
  OpenBot passes the variable on to the program.
- An agent that you switched to another provider can have a copy with each of them.
- **Deleting the agent or the thread does not remove these copies.** If you want nothing to remain, remove
  them yourself, in those folders or with each program's own controls. Look before you delete a whole
  folder: it can also hold your login and your own sessions with that program.

### Memory upkeep

While an agent is idle, OpenBot can do two kinds of work in the background. For each it sends excerpts of the
conversation to a model of the agent's own provider, usually a small one, in a request of its own, outside the
conversation. Each has its switch:

- **Name past jobs in the background** gives the jobs the agent did a title, a group, keywords and what you
  said of the result. **It is on by default, so excerpts of those jobs are sent unless you switch it off.**
- **Also add notes in the background** reads what you and the agent said since the last time and updates the
  agent's notebook. **It is off by default**, and works only while the first one is on. With it off, nothing
  is sent for notes. A profile from a version that had one switch for both starts with this one off too, also
  if you had turned that switch on yourself. The first one stays as that switch was: on, unless you had turned
  it off.

**When.** Either kind waits until nothing was recorded for the agent for five minutes, with no work under way
or waiting for it. If a message comes for the agent during a request, OpenBot cuts the request off and takes
no notes from it and names no jobs; the same excerpts can be sent again later.

With notes on, a request for notes is sent after you wrote something new. One that fails is tried again too,
and after three failures OpenBot leaves those excerpts out.

Jobs are sent when an hour passed since the last word on them, or when three wait. That needs nothing new from
you: a job that a routine or another agent asked for is sent too. A job can be sent more than once: up to
three times until a name for it can be used, and up to three more when you say something new after it, which
can happen twice. That makes nine at most, not counting what is sent again because a request was cut off,
because OpenBot could not write down what came of one, or because you restored an older backup.

**With Codex, upkeep needs Codex CLI 0.150.0 or newer**, because an older one cannot tell OpenBot that a tool
server is off. With an older one the agent works and remembers as before, but upkeep sends nothing for it, and
what is said until then is not sent later either: see **What was said while it was off**. Once OpenBot
has connected to Codex, the agent's **Context** tab says so, with the version OpenBot is using.

**With Codex, a request can also wait.** OpenBot sends it only after it has checked it: see **What the model can
reach**. When the check does not pass, nothing leaves, nothing counts as a failure or in the daily limit, and
the same excerpts are tried again later. OpenBot tries again after five minutes or more, and does not ask for
any other agent on Codex in between. The **Context** tab of an agent on Codex says which of these it was:

- Codex still has an MCP server on for the request, also one that failed to start.
- Codex did not confirm within 15 seconds that your MCP servers are off.
- OpenBot could not make the empty folder that the request runs in.

A tool server of yours that Codex left on can be started by such a check. OpenBot then tells Codex that it no
longer needs it. In our tests Codex closed the server within two minutes with 0.177.4 and 0.180.0, and after
half an hour with 0.150.0.

**What is sent.** For the notes, only if you turned them on: your messages, the agent's answers, what other
agents, routines and research sent it, and the agent's tool calls with their results. A message is cut at
8,000 characters and anything else at 2,000, with about 24,000 in one request; the rest waits for another one.
The notes in force and those that start later go with them, as many as fit in 6,000 characters. Tool calls and
results recorded under another provider are left out, but the text of a note made from one still goes.

For the jobs, in a request of its own: who asked and what, how the job ended, the name of each tool with the
start of what it was given, up to 100 characters, for the first 15 steps, and how many more there were, the
start of the agent's answer, what you said before it and, once it had ended, after it, whether another job had
begun by then, the group names in use, and the numbers that the job and your messages after it have in the
record. **A job done under an earlier provider goes to the current one too**; of each step done under another
provider, only that there was one is sent. Both kinds of request also carry your local date, time and time
zone. For a job, the names of attached files can be in what was asked and in what you said before it, but are
left out of what you said after it. One message can stand after one job and also before another or begin
another: it then goes with each of them, and with the other one the names of its files can go too. What the
tools returned is not sent in this request, only whether a step failed; the agent's answer can repeat some of
it. With notes on, part of it may have been sent already for them.

**OpenBot does not remove private text from the excerpts**: a password you typed in a message, or one that a
tool was given, can be in them.

The provider's program adds what it adds to every request, such as your own instruction file for it
(`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`) and, with GitHub Copilot and perhaps Gemini and Grok, an
`AGENTS.md` in `~/OpenBot/Shared`, where any agent can write. With Codex the request does not run in that
folder, but your own Codex settings can add the text of another file: see **What the model can reach**.

**To whom.** OpenBot sends the excerpts to the agent's current provider, and to nobody else, for the model
below. From the provider's program on your computer, they or words of them can go further: see **What the
model can reach** and **What your own hooks and telemetry get**.

| Provider | Model |
| --- | --- |
| Codex | Luna (`gpt-5.6-luna`) |
| Claude | Claude Haiku 4.5 |
| GitHub Copilot | The one with the lowest billing multiplier, or Auto when none is known |
| Gemini | The first listed with "flash" in its name |
| Grok | The first listed with "fast" or "mini" in its name |

When Gemini or Grok lists no such model, OpenBot uses the agent's own, which may cost more. With Codex and
Claude it always asks for the model above: if your account does not have it, upkeep makes no notes and names
no jobs. The excerpts are still sent, up to three times for the notes and, for a job, as many times again as
said above, before OpenBot leaves them out.

**What the model can reach.** OpenBot sends the excerpts to the provider only, but the request runs in the
provider's program on your computer, with your own settings for it.

**With Codex, OpenBot closes the request before it leaves:**

- It runs in a new, empty folder of its own, in `upkeep-requests` in OpenBot's own data folder, and OpenBot
  removes that folder when the request ends, or at the next launch if OpenBot closed before. It does not run
  in `~/OpenBot/Shared`, so a `.codex` folder that an agent writes there changes nothing in it.
- The model can start no sub-agent.
- Your apps, your plugins, Codex's own memory, web search and image generation are off, and the model has no
  command tool.
- OpenBot turns off every MCP server that Codex says you have, whatever its name. Then it asks Codex which
  servers the request has, and sends the excerpts only if Codex says of each one that it is off.

Codex still offers the model a few tools of its own. None of them can run a command, and in our tests with
0.177.4 and 0.180.0 the ones that open a picture or change a file were refused.

We saw this with the real Codex CLI 0.150.0, 0.177.4 and 0.180.0 and a pretend model. With a real account we
saw two such requests, with 0.177.4: each time Codex said of every server it listed that it was off, and the
request went out.

**With Codex, these stay open. The list is not complete:** your settings, and Codex itself, may do more.

- **Your own Codex settings, in `~/.codex`.** They apply to the request as to any other: the text of your
  `AGENTS.md` goes with it, and so does the text of a file you name there as instructions
  (`model_instructions_file`). If you set another address there for Codex's requests (`openai_base_url`), the
  excerpts go to that address. A program you set as `notify`, hooks you trusted and telemetry can get the
  excerpts: see **What your own hooks and telemetry get**. Any agent can write in `~/.codex` too: see
  [Agent access](#agent-access).
- **A Git repository that Codex trusts and that contains OpenBot's data folder**, for example if you keep your
  whole home folder in Git. Codex then also reads the settings file (`.codex/config.toml`) at the top of that
  repository and in the folders between, and such a file can add the text of another file on your computer to
  the request. **Codex can mark a repository as trusted by itself:** in our tests 0.144.1, 0.177.4 and 0.180.0
  did so. What Codex trusts is in `~/.codex/config.toml`, under `[projects."<folder>"]`.
- **An MCP server added to your Codex settings while a request runs.** If something also makes Codex read its
  settings again at that moment, the model can use that server. OpenBot never asks Codex to do that.

The one sure way to rule all of this out for upkeep is to turn upkeep off. The agent's own turns are not
changed by that, nor by anything above: they run with your settings and your servers, and can start
sub-agents. In our tests, the text of a file named by a `.codex/config.toml` at the top of a trusted repository
went out with them too.

With Claude, the model gets no tools. With GitHub Copilot, OpenBot asks for a session with no tools, no MCP
servers and no sub-agents, and refuses whatever the program asks leave for. With Gemini and Grok, OpenBot
does not turn your own tools off: it refuses each one the program asks leave for, but does not stop one that
the program runs without asking.

**What your own hooks and telemetry get.** With Codex and Claude, what you set up there yourself
works for these requests too, and can get the excerpts:

- **With Codex:** a program you set as `notify`, and a hook that you trusted and that receives your messages
  (`UserPromptSubmit`), get the excerpts. A `Stop` hook gets the model's answer. They get the agent's turns
  in the same way.
- **With Claude:** the hooks in your own Claude settings run. One that receives your messages
  (`UserPromptSubmit`) gets the excerpts; `Stop` and `MessageDisplay` hooks get the model's answer.
- **Telemetry that includes your prompts**, if you turned it on (`log_user_prompt` under `[otel]` in Codex,
  `OTEL_LOG_USER_PROMPTS` with Claude): the program sends the excerpts to the address you set there, which
  need not be the provider's.

**Copies the provider's program keeps.** OpenBot asks the program to keep no copy of these requests, or to
delete it where the program offers that. A copy can stay all the same: Gemini and Grok may keep them, and we
saw Codex CLI 0.144.1 write such requests to its log in `~/.codex`. Upkeep no longer runs with that version, but
what it wrote stays, and a newer one may do the same. Deleting the agent does not remove those copies.

**What it costs.** Your provider counts this use like any other use of your account. **Daily limit** is one
total for all agents and threads, counted in tokens sent and received: 100,000 a day unless you choose 50,000,
200,000 or 500,000. OpenBot starts a request only when what it expects to use fits in what is left of the day.
One request can use more than expected, so a day can end over the limit. Both kinds of work count in this one
limit. For the jobs OpenBot starts a request only when what it expects them to use together fits in 40 of
every 100 tokens of it, also when notes are off: 40,000 a day unless you choose another limit. What does not
fit waits for the next day or a higher limit. The **Context** tab says so for notes, and does not say when the
naming of jobs stops for the day. The count is an estimate, which can be too low, when the provider does not
report its use: always with Gemini and Grok, and with the others when a request is cut off. The screen then
says "about". The limit does not cover the notebook, the jobs and the resume notice in the agent's turns.

**How to turn it off.** Open an agent's **Context** tab and look under **Memory upkeep**. The switches are for
all your agents and threads.

- Switch off **Name past jobs in the background** to stop all of it, notes included. This also cuts off a
  request under way. Jobs are still remembered then, without a new name or group.
- Switch off **Also add notes in the background** to stop only the notes. This cuts off a request for notes
  under way, and jobs are still named.

Notes you ask an agent for work with both off.

**What was said while it was off** is not sent later, when you turn it on again. This holds for each switch:

- **Notes:** what was said before you turned notes on, or while either switch was off, is not sent for notes.
  Jobs done while only notes were off are still sent to be named.
- **Jobs:** one that was asked for or done while the first switch was off, even in part, is never sent to be
  named.

The same goes for an agent on Codex while Codex CLI is older than 0.150.0: what was said to it by then is not
sent after you update, nor after you switch that agent to another provider. There are exceptions:

- Notes made in the meantime are part of the notebook and go with the next request.
- What an agent writes after you turned it on again can be sent, also when it repeats something said while
  it was off or passes it on to another agent.
- Of a job that went on after you turned it on again, what was said and done from then on can be sent for
  the notes.
- OpenBot goes by your computer's clock: if it was set back in between, something said while it was off can
  be sent.
- With Codex too old, OpenBot marks how far the conversation has come each time the agent has been quiet for
  five minutes. What was said after the last mark, for example right before you closed OpenBot to update
  Codex, can be sent afterwards. So can what was said earlier, if you restore a backup from before the marks.
- OpenBot keeps both switches, and when each was last turned on, in `memory-work.json`. If you remove that
  file, the naming of jobs is on again, notes are off, and a job done while the first switch was off can be
  sent. If you put an older copy of the file in its place yourself, the switches are as in that copy, and what
  was said while they were off can be sent.

A backup includes `memory-work.json`, and so do the automatic copies made before an update. **After you
restore a backup, check both switches**: they are as they were in the backup. When the backup has no such
file, the naming of jobs is on and notes are off; notes are off too when it is from a version that had one
switch for both.

When you delete an agent or a thread, its id leaves that file; what it used that day stays in the count.

## Network connections

OpenBot opens local HTTP ports for the uses below. They listen only on this computer (`127.0.0.1`),
so other computers cannot connect to them:

- **Tools for agents.** Gemini and Grok agents reach OpenBot's tools through a local bridge. A Codex
  conversation that was started without the memory or notebook tools, such as one from before OpenBot
  had them, gets the missing ones through a bridge of the same kind. Each conversation has its own
  secret, which OpenBot gives to the agent's program, and the bridge refuses any request without it.
- **Routine webhooks.** While a routine has a webhook key, OpenBot listens for its events. It refuses
  an event whose signature does not match that routine's key.
- **Sign-in to a server connected directly.** OpenBot listens for your browser to come back from the
  sign-in page, for five minutes at most, and accepts only the answer to that sign-in.

Network traffic may also occur when:

- the local Codex App Server connects to OpenAI;
- the local Claude Agent SDK connects to Anthropic through Claude CLI;
- [memory upkeep](#memory-upkeep) sends excerpts of a conversation to that agent's own provider while the
  agent is idle: by default those of the jobs it did;
- you or an agent visits a page in the embedded browser;
- a locally installed Codex plugin connects to its service;
- an installed build checks GitHub Releases for updates; each check sends GitHub a random id of this
  installation, which OpenBot keeps and sends again with the next one;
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

The account menu can save a backup: a local ZIP containing agent profiles, conversation snapshots, agent
memory with its notebooks and its memories of jobs, the settings and daily use of memory upkeep, queues,
email history, managed message attachments, and the files of `~/OpenBot/Bots`, `~/OpenBot/Threads` and
`~/OpenBot/Shared`.
It is not encrypted. It intentionally excludes CLI credentials, browser cookies, the Gmail app password,
and the access of servers connected directly.

The diagnostics export contains application and CLI versions, capability states, aggregate queue
counts, and six numbers about agent memory: records, events, notes, bytes, records that could not be read,
and today's runs of memory upkeep. It contains no conversations, text of notes, visited URLs, account
email, file contents, or local file paths.

## Delete your data

Quit OpenBot, then remove the OpenBot folders listed above. Removing
`~/Library/Application Support/OpenBot` also removes the embedded browser's cookies and logins.
Removing `~/OpenBot` removes the workspaces of agents and threads, transfers, and downloads. OpenBot
does not delete `~/.codex`, `~/.claude`, `~/.copilot`, `~/.gemini` or `~/.grok`, where
[the provider's own copy](#the-providers-own-copy) of your agents' turns can be; use each CLI's own
controls if you also want to remove its local data.

Backups you saved, and the `before-restore` folders that a restore leaves beside these folders, are copies
too: delete them as well. See [Restore](docs/PROFILE.md#restore).

Review folders before deleting them and keep a backup of anything you need. Deleted OpenBot data is
not recoverable through an OpenBot cloud service because no such service exists.

## Questions

Use [GitHub Discussions](https://github.com/NorbertBodziony/openbot/discussions) for privacy questions.
Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md), without attaching
credentials, conversations, or unrelated private files.
