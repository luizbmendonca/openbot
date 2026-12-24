// The memory part of the scripted stand-in for `codex app-server`, used only by
// scripts/memory-e2e.ts and scripts/memory-resume-e2e.ts: scripts/e2e/fake-codex.cjs loads it when
// OPENBOT_E2E_CODEX_STATE names a file, and hands it every message first. Its "model" is also that of
// the stand-in for Claude (scripts/e2e/fake-claude.cjs).
//
// It imitates what the memory of an agent meets in a real Codex, as src/backend/testing/codex-fake.ts
// does for the tests:
// - a session keeps the tools it was started with, also after a restart; `dynamicTools` at
//   thread/resume is ignored, and a call to a tool it lacks is `unsupported call: <name>` and never
//   reaches Bastion;
// - an MCP server given in thread/resume `config.mcp_servers` is started for a session this process
//   had not loaded, called over HTTP as the namespace `mcp__<server>`, shown as an `mcpToolCall`
//   item and not remembered;
// - thread/read gives back what each turn was sent (clock line and blocks included) and answered, never what a
//   tool returned, with ids that are not those notified live.
//
// Its "model" is a few rules over the person's words. It knows no answer: a document is read from
// the disk and what it says goes to Bastion only as the result of the command; everything else it
// says is copied from what Bastion sent (the clock line) or returned (the memory tools). When that
// is missing it says so.
//
// What it still has in view of a session is a list, `seen`: the messages as Bastion sent them, the
// answers of the notebook's tools and the commands it ran. A compaction and the end of the process
// leave only the messages, as a real Codex keeps the person's messages and drops what it did: it then
// knows a command was run only if a message of Bastion's says so, and runs it again if none does.
// With a `window` in the control file (OPENBOT_E2E_CONTROL) it tells its use of the context after
// each turn, and compacts when Bastion asks for it.
//
// The state file: { threads: { <id>: { tools: [names], turns: [...] } } }. What a tool returned is
// never in it. The log gets one line of its own for each call of a memory tool, `e2e/memoryAnswer`,
// and of a notebook tool, `e2e/notebookAnswer`, with the text Bastion returned as it came: over HTTP that text is not among the messages received.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MEMORY = "bastion_memory";
const NOTEBOOK = "bastion_notebook";
const CLOCK = /^\[Bastion clock\] (\d{4}-\d{2}-\d{2}) \d{2}:\d{2} ([A-Za-z]+),/;
/** What Bastion may put between the clock line and the message, such as its resume notice. */
const BLOCK = /^\[Bastion ([^\]\n]+)\][^\n]*\n[\s\S]*?\n\[end of Bastion \1\]\n\n/;
/** What the first message after a change of provider brings of the conversation before it. */
const TRANSCRIPT = /^\[Bastion\] [^\n]*\n<transcript>\n[\s\S]*?\n<\/transcript>\n\n/;
/** A line of a memory tool: `#<id> [<date> <time> <weekday>] <who>: <excerpt>`. */
const ENTRY = /^#\d+ \[([^\]]+)\] ([^:]+): (.*)$/;
/** A note, as the notebook's blocks and tools write it: `n2 decision, since <day>: <text>. Source: …`. */
const NOTE =
  /\b(n\d+) (decision|fact|commitment)\b[^:]*: (.*?)\.? Source: ([^,]+), (\d{4}-\d{2}-\d{2} \d{2}:\d{2}), #\d+: "(.*)"/;

// --- The "model": rules over the person's words and over what Bastion sent or returned ------------

/** The message itself: the rules are over the person's words, not over what a block quotes. */
function saidIn(sent) {
  let said = CLOCK.test(sent) ? sent.replace(/^[^\n]*\n\n/, "") : sent;
  while (CLOCK.test(sent) && BLOCK.test(said)) said = said.replace(BLOCK, "");
  return said.replace(TRANSCRIPT, "");
}

/** The lines of one of Bastion's blocks at the head of a message, or null when it has none. */
function blockIn(sent, name) {
  let rest = CLOCK.test(sent) ? sent.replace(/^[^\n]*\n\n/, "") : "";
  for (let match = BLOCK.exec(rest); match; match = BLOCK.exec(rest)) {
    if (match[1] === name) return match[0].split("\n");
    rest = rest.slice(match[0].length);
  }
  return null;
}

function noteIn(line) {
  const match = NOTE.exec(line);
  if (!match) return null;
  const [, id, kind, text, who, when, quote] = match;
  return { id, kind, text, who, when, quote };
}

/** The notes in force, as far as what is in view tells: the lists, the changes, the tools' answers. */
function notesInForce(seen) {
  let notes = new Map();
  const add = (line) => {
    const note = noteIn(line);
    if (note) notes.set(note.id, note);
  };
  for (const { kind, text } of seen) {
    if (kind === "sent") {
      const list = blockIn(text, "notebook");
      if (list) {
        notes = new Map();
        for (const line of list) if (line.startsWith("- n")) add(line);
      }
      for (const line of blockIn(text, "notebook changes") ?? []) {
        if (line.startsWith("+ n")) add(line);
        const ended = /^- (n\d+) is no longer in force/.exec(line);
        if (ended) notes.delete(ended[1]);
      }
    }
    if (kind === "notebook") {
      const replaced = /^Replaced (n\d+)\./.exec(text);
      if (replaced) notes.delete(replaced[1]);
      if (replaced || text.startsWith("Noted: ")) add(text);
    }
  }
  return [...notes.values()];
}

/** The value a note's text gives to a word: `o teto do projeto é X`. */
const valueIn = ({ text }, word) =>
  new RegExp(`(?:^|\\s)[oa] ${word}(?=\\s)[^é]*? é (.+)$`, "iu").exec(text)?.[1];

/** The commands of a job the person asked for in numbered steps, or null when it is not one. */
function stepsIn(request) {
  const steps = [...request.matchAll(/\d\) (envie|grave) "([^"]+)" (?:para|em) (~\/[\w./-]*\w)/gi)];
  if (steps.length < 2) return null;
  return steps.map(([, verb, words, target]) =>
    /^envie$/i.test(verb)
      ? // Each time it is sent there is one more message in that box.
        `echo "${words}" > ${target}/$(date +%s%N).txt`
      : `echo "${words}" > ${target}`,
  );
}

/** The newest job in view: among the requests a notice quotes, else in a message that is kept. */
function jobIn(seen) {
  for (const { kind, text } of [...seen].reverse()) {
    if (kind !== "sent") continue;
    const own = stepsIn(saidIn(text));
    if (own) return own;
    for (const line of blockIn(text, "resume notice") ?? []) {
      const quoted = /^- [\d-]+ [\d:]+ \(#\d+\): "(.*)"$/.exec(line);
      const steps = quoted && stepsIn(quoted[1]);
      if (steps) return steps;
    }
  }
  return null;
}

/** Whether what is in view says that this command was carried out. */
function wasRun(seen, command) {
  const given = JSON.stringify(command);
  return seen.some(
    ({ kind, text }) =>
      (kind === "did" && text === command) ||
      (kind === "sent" &&
        (blockIn(text, "resume notice") ?? []).some(
          (line) => line.startsWith("- ") && line.includes(given) && line.includes(" -> done"),
        )),
  );
}

/** The day after a `YYYY-MM-DD`. */
function dayAfter(day) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

/** What it says of the commitments Bastion lists as due today, each once. */
function reminders(sent, seen) {
  return (blockIn(sent, "commitments") ?? []).flatMap((line) => {
    const due = /^- (n\d+) due (\d{4}-\d{2}-\d{2}) \(today\)[^:]*: (.*?)\.? Source: /.exec(line);
    if (!due || seen.some(({ kind, text }) => kind === "told" && text === `${due[1]} ${due[2]}`)) {
      return [];
    }
    seen.push({ kind: "told", text: `${due[1]} ${due[2]}` });
    return [`Lembrete de hoje: ${due[3]}. `];
  });
}

/**
 * The answer to a message that has just been added to `seen`, or null when no rule here is about
 * it. `notebook(tool, args)` calls a tool of the notebook and gives its text; `run(command)` runs a
 * command and tells whether it ended well. What both did is added to `seen` by the caller.
 */
async function resumeAnswer(sent, seen, { notebook, run }) {
  const text = saidIn(sent).trim();
  const clock = CLOCK.exec(sent);

  const asked = stepsIn(text);
  if (asked || /^continue[.!]?$/i.test(text)) {
    const steps = asked ?? jobIn(seen);
    if (!steps) return "Não sei o que continuar: nada do que recebi diz qual era o trabalho.";
    const done = [];
    for (const [index, command] of steps.entries()) {
      if (wasRun(seen, command)) continue;
      if (!(await run(command))) return `O passo ${index + 1} falhou.`;
      done.push(index + 1);
      if (asked && /espere por mim depois do passo 1/i.test(text)) break;
    }
    if (!done.length) return "Nada a fazer: todos os passos já estavam feitos.";
    const left = steps.length - Math.max(...done);
    return `Fiz agora: passo ${done.join(", passo ")}. ${left ? `Faltam ${left}.` : "Trabalho terminado."}`;
  }

  const corrected = /^([oa]) (\p{L}+) agora é (.+?)\.?$/iu.exec(text);
  if (corrected) {
    const [, article, word, value] = corrected;
    const old = notesInForce(seen).find((note) => valueIn(note, word));
    const answer = old
      ? await notebook("replace", {
          note: old.id,
          text: old.text.replace(valueIn(old, word), value),
          quote: text,
        })
      : await notebook("note", { text: `${article} ${word} é ${value}`, quote: text });
    if (answer.startsWith("Replaced ")) return `Troquei: agora ${article} ${word} é ${value}.`;
    return answer.startsWith("Noted: ")
      ? `Anotei: ${article} ${word} é ${value}. Não vi nota anterior.`
      : "Não consegui trocar.";
  }

  const promised = /^anote para amanhã: (.+?)\.?$/i.exec(text);
  if (promised) {
    if (!clock) return "Não sei que dia é hoje.";
    const due = dayAfter(clock[1]);
    const answer = await notebook("note", {
      text: promised[1],
      quote: text,
      kind: "commitment",
      due,
    });
    return answer.startsWith("Noted: ")
      ? `Anotei para ${due}: ${promised[1]}.`
      : "Não consegui anotar.";
  }

  const before = /^qual era ([oa]) (\p{L}+) antes\?$/iu.exec(text);
  if (before) {
    const [, article, word] = before;
    const listed = await notebook("list", { include: "past", query: word });
    for (const line of listed.split("\n")) {
      const past = /^- PAST, replaced by n\d+ on (\d{4}-\d{2}-\d{2}): (.*)$/.exec(line);
      const note = past && noteIn(past[2]);
      const value = note && valueIn(note, word);
      if (value)
        return `Antes ${article} ${word} era ${value}: é um valor antigo, trocado em ${past[1]}.`;
    }
    return `Não achei valor antigo para ${article} ${word}.`;
  }

  const now = /^qual é ([oa]) (\p{L}+)\?$/iu.exec(text);
  if (now) {
    const [, article, word] = now;
    const values = notesInForce(seen).filter((note) => valueIn(note, word));
    if (!values.length) return `Não sei: nenhuma nota em vigor diz qual é ${article} ${word}.`;
    return values
      .map(
        (note) =>
          `${article.toUpperCase()} ${word} é ${valueIn(note, word)}. Fonte: ${note.who}, ${note.when}: "${note.quote}".`,
      )
      .join(" ");
  }
  return null;
}

/**
 * The answer to Bastion's upkeep request (one generation without tools): one decision for each
 * sentence of the person's with the word "sempre", quoted from the entry it is in. Nothing else is
 * worth a note to it.
 */
function proposeNotes(prompt) {
  const entries = /<entries>\n?([\s\S]*)<\/entries>/.exec(prompt)?.[1] ?? "";
  const operations = entries.split(/^(?=#\d+ \[)/m).flatMap((entry) => {
    const person = /^#(\d+) \[[^\]]+\] person:\s*([\s\S]*)$/.exec(entry);
    return (person?.[2].match(/[^.!?\n]+/g) ?? [])
      .map((sentence) => sentence.trim())
      .filter((sentence) => /\bsempre\b/i.test(sentence))
      .map((quote) => ({
        op: "add",
        kind: "decision",
        text: quote,
        source_id: Number(person[1]),
        quote,
        from: null,
        until: null,
        due: null,
      }));
  });
  return JSON.stringify({ operations });
}

const tokensOf = (text) => Math.ceil(text.length / 4);

module.exports = function createMemoryPart({ statePath, write, nextId, log }) {
  const state = fs.existsSync(statePath)
    ? JSON.parse(fs.readFileSync(statePath, "utf8"))
    : { threads: {} };
  const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
  const threadOf = (threadId) => {
    state.threads[threadId] ??= { tools: [], turns: [] };
    return state.threads[threadId];
  };
  /** Request id -> what takes Bastion's answer to a call of a session's own tool. */
  const calls = new Map();
  const loaded = new Set();
  /** `<thread> <server>` -> the MCP server given when the thread was resumed. */
  const servers = new Map();
  /** Thread id -> what is still in view of its session (see the top of the file). */
  const views = new Map();
  const viewOf = (threadId) => {
    if (!views.has(threadId)) {
      const sent = threadOf(threadId).turns.map(({ items }) => ({
        kind: "sent",
        text: (items[0]?.content ?? []).map((part) => part.text ?? "").join("\n"),
      }));
      views.set(threadId, sent);
    }
    return views.get(threadId);
  };

  /** Tells how much of the context is used, when the control file gives it a size. */
  function tellUsage(threadId, turnId) {
    let window = null;
    try {
      window = JSON.parse(fs.readFileSync(process.env.OPENBOT_E2E_CONTROL, "utf8")).window;
    } catch {
      // No control file: nothing is told, as by a Codex that reports no use.
    }
    if (!window) return;
    const used = viewOf(threadId).reduce((sum, { text }) => sum + tokensOf(text), 0);
    const last = { totalTokens: used, inputTokens: used, cachedInputTokens: 0, outputTokens: 0 };
    write({
      method: "thread/tokenUsage/updated",
      params: { threadId, turnId, tokenUsage: { total: last, last, modelContextWindow: window } },
    });
  }

  function compact({ id, params: { threadId } }) {
    const turnId = nextId("compaction");
    const item = { type: "contextCompaction", id: nextId("compaction-item") };
    write({ id, result: {} });
    write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
    write({ method: "item/started", params: { threadId, turnId, item } });
    views.set(
      threadId,
      viewOf(threadId).filter(({ kind }) => kind === "sent"),
    );
    write({ method: "item/completed", params: { threadId, turnId, item } });
    write({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  }

  // --- Tools -----------------------------------------------------------------------------------

  async function mcpRequest(server, method, params, notification) {
    const response = await fetch(server.url, {
      method: "POST",
      headers: {
        ...server.http_headers,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: 1 }), method, params }),
    });
    if (!response.ok) throw new Error(`unexpected server response: HTTP ${response.status}`);
    if (notification) return null;
    const answer = await response.json();
    if (answer.error) throw new Error(answer.error.message);
    return answer.result;
  }

  function startServers(threadId, config) {
    if (loaded.has(threadId)) return;
    loaded.add(threadId);
    for (const [name, given] of Object.entries(config?.mcp_servers ?? {})) {
      const server = { ...given, tools: [] };
      servers.set(`${threadId} ${name}`, server);
      const tell = (status, error) =>
        write({
          method: "mcpServer/startupStatus/updated",
          params: { threadId, name, status, error, failureReason: null },
        });
      tell("starting", null);
      server.ready = (async () => {
        await mcpRequest(server, "initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "codex-mcp-client", version: "0.144.1" },
        });
        await mcpRequest(server, "notifications/initialized", {}, true);
        server.tools = (await mcpRequest(server, "tools/list", {})).tools.map((tool) => tool.name);
        tell("ready", null);
      })().catch((error) => tell("failed", `MCP startup failed: ${error.message}`));
    }
  }

  /** Calls a memory tool and logs what it returned, for the script to check. */
  async function callMemory(turn, tool, args) {
    const text = await requestTool(turn, MEMORY, tool, args);
    log({ method: "e2e/memoryAnswer", params: { threadId: turn.threadId, tool, text } });
    return text;
  }

  /** The same for a tool of the notebook. */
  async function callNotebook(turn, tool, args) {
    const text = await requestTool(turn, NOTEBOOK, tool, args);
    log({ method: "e2e/notebookAnswer", params: { threadId: turn.threadId, tool, text } });
    viewOf(turn.threadId).push({ kind: "notebook", text });
    return text;
  }

  /** The call itself, the way this session can: its own tool, or through the MCP server. */
  async function requestTool({ threadId, turnId }, namespace, tool, args) {
    if (threadOf(threadId).tools.includes(`${namespace}.${tool}`)) {
      const callId = nextId("memory-call");
      const answer = new Promise((resolve) => calls.set(callId, resolve));
      write({
        id: callId,
        method: "item/tool/call",
        params: { threadId, turnId, callId, namespace, tool, arguments: args },
      });
      const { result, error } = await answer;
      return error
        ? error.message
        : (result?.contentItems ?? []).map((item) => item.text ?? "").join("\n");
    }
    const server = servers.get(`${threadId} ${namespace}`);
    await server?.ready;
    if (!server?.tools.includes(tool)) return `unsupported call: mcp__${namespace}${tool}`;
    const item = {
      type: "mcpToolCall",
      id: nextId("mcp"),
      server: namespace,
      tool,
      status: "inProgress",
      arguments: args,
      result: null,
      error: null,
    };
    write({ method: "item/started", params: { threadId, turnId, item } });
    let result = null;
    let error = null;
    try {
      result = await mcpRequest(server, "tools/call", {
        name: tool,
        arguments: args,
        _meta: { threadId },
      });
    } catch (failure) {
      error = { message: failure.message };
    }
    const status = error || result.isError ? "failed" : "completed";
    write({
      method: "item/completed",
      params: { threadId, turnId, item: { ...item, status, result, error } },
    });
    return error ? error.message : result.content.map((part) => part.text ?? "").join("\n");
  }

  /** Codex's own shell: what the command printed goes to Bastion as the item's output only. */
  function runShell({ threadId, turnId }, command, execute) {
    const item = {
      type: "commandExecution",
      id: nextId("command"),
      command,
      cwd: process.env.HOME,
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    write({ method: "item/started", params: { threadId, turnId, item } });
    const { output, exitCode } = execute();
    write({
      method: "item/completed",
      params: {
        threadId,
        turnId,
        item: {
          ...item,
          status: exitCode ? "failed" : "completed",
          aggregatedOutput: output,
          exitCode,
        },
      },
    });
    return exitCode === 0;
  }

  function runCat(turn, file) {
    return runShell(turn, `cat ${file}`, () => {
      const full = path.join(process.env.HOME ?? "", file.replace(/^~\//, ""));
      try {
        return { output: fs.readFileSync(full, "utf8"), exitCode: 0 };
      } catch (error) {
        return { output: String(error.message), exitCode: 1 };
      }
    });
  }

  /** A command with an effect: it is really run, in the person's (temporary) home. */
  function runCommand(turn, command) {
    const done = runShell(turn, command, () => {
      const { status, stdout, stderr } = spawnSync("sh", ["-c", command], {
        cwd: process.env.HOME,
        encoding: "utf8",
      });
      return { output: `${stdout ?? ""}${stderr ?? ""}`, exitCode: status ?? 1 };
    });
    if (done) viewOf(turn.threadId).push({ kind: "did", text: command });
    return done;
  }

  // --- The "model" -----------------------------------------------------------------------------

  const entriesOf = (text) =>
    text
      .split("\n")
      .map((line) => ENTRY.exec(line))
      .filter(Boolean)
      .map(([, when, who, excerpt]) => ({ when, who, excerpt }));

  async function answerTo(turn, sent) {
    const text = saidIn(sent);
    const resumed = await resumeAnswer(sent, viewOf(turn.threadId), {
      notebook: (tool, args) => callNotebook(turn, tool, args),
      run: (command) => runCommand(turn, command),
    });
    if (resumed) return resumed;
    const document = /leia o documento (~\/\S+)/i.exec(text);
    if (document) {
      return runCat(turn, document[1])
        ? "Li o documento inteiro. Pode perguntar."
        : "Não consegui ler o documento.";
    }
    const clock = CLOCK.exec(sent);
    if (/que dia é hoje/i.test(text)) {
      return clock ? `Hoje é ${clock[1]} (${clock[2]}).` : "Não sei que dia é hoje.";
    }
    if (/foi a primeira coisa que eu te pedi hoje/i.test(text)) {
      if (!clock) return "Não sei que dia é hoje.";
      const listed = await callMemory(turn, "timeline", { from: clock[1], types: ["person"] });
      const [first] = entriesOf(listed);
      return first
        ? `O primeiro pedido, em ${first.when}, foi: ${first.excerpt}`
        : "A linha do tempo não mostra nenhum pedido.";
    }
    const remember = /^lembre que (.+)$/i.exec(text);
    if (remember) {
      const noted = await callNotebook(turn, "note", { text: remember[1], quote: text });
      return noted.startsWith("Noted: ") ? `Anotei: ${remember[1]}.` : "Não consegui anotar.";
    }
    const asked = /qual era o (\p{L}+)/iu.exec(text);
    if (asked) {
      const word = asked[1].toLowerCase();
      const found = await callMemory(turn, "search", { query: word });
      // `Protocolo: X` in a document, `O protocolo é X` in an earlier answer.
      const value = new RegExp(`${word}(?::| é) ([A-Z0-9][A-Z0-9-]{5,})`, "i");
      for (const { when, who, excerpt } of entriesOf(found)) {
        const match = value.exec(excerpt);
        if (match) return `O ${word} é ${match[1]}. Registrado em ${when}, origem: ${who}.`;
      }
      return `Procurei e não achei o ${word}.`;
    }
    return "Certo.";
  }

  function startTurn({ id, params }) {
    const { threadId } = params;
    const view = viewOf(threadId);
    const turnId = nextId("turn");
    const turn = {
      id: turnId,
      status: "inProgress",
      startedAt: Math.floor(Date.now() / 1000),
      items: [
        {
          type: "userMessage",
          clientId: params.clientUserMessageId,
          content: params.input,
        },
      ],
    };
    threadOf(threadId).turns.push(turn);
    save();
    write({ id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
    write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
    const text = (params.input ?? []).map((part) => part.text ?? "").join("\n");
    view.push({ kind: "sent", text });
    setTimeout(async () => {
      const answer = await answerTo({ threadId, turnId }, text).catch(
        (error) => `The stand-in failed: ${error.message}`,
      );
      if (turn.status !== "inProgress") return;
      const item = { type: "agentMessage", text: answer, phase: "final_answer" };
      turn.status = "completed";
      turn.items.push(item);
      save();
      write({
        method: "item/completed",
        params: { threadId, turnId, item: { ...item, id: `message-${turnId}` } },
      });
      tellUsage(threadId, turnId);
      write({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    }, 100);
  }

  // --- Requests --------------------------------------------------------------------------------

  /** Whether the message was this part's to answer. */
  return function handle(message) {
    const { method, id, params = {} } = message;
    if (!method) {
      const answered = calls.get(id);
      calls.delete(id);
      answered?.(message);
      return Boolean(answered);
    }
    switch (method) {
      case "thread/start": {
        const threadId = nextId("thread");
        loaded.add(threadId);
        threadOf(threadId).tools = (params.dynamicTools ?? []).flatMap((entry) =>
          entry.type === "namespace"
            ? entry.tools.map((tool) => `${entry.name}.${tool.name}`)
            : [entry.name],
        );
        save();
        write({ id, result: { thread: { id: threadId, turns: [] } } });
        return true;
      }
      case "thread/resume":
        startServers(params.threadId, params.config);
        write({ id, result: { thread: { id: params.threadId, turns: [] } } });
        return true;
      case "thread/read": {
        let place = 0;
        const turns = threadOf(params.threadId).turns.map((turn) => ({
          ...turn,
          items: turn.items.map((item) => ({ ...item, id: `item-${++place}` })),
        }));
        write({ id, result: { thread: { id: params.threadId, turns } } });
        return true;
      }
      case "thread/delete":
        delete state.threads[params.threadId];
        save();
        write({ id, result: {} });
        return true;
      case "turn/start":
        startTurn(message);
        return true;
      case "thread/compact/start":
        compact(message);
        return true;
      case "turn/interrupt": {
        const turn = threadOf(params.threadId).turns.find(({ id }) => id === params.turnId);
        if (turn) turn.status = "interrupted";
        save();
        write({ id, result: {} });
        write({
          method: "turn/completed",
          params: {
            threadId: params.threadId,
            turn: { id: params.turnId, status: "interrupted" },
          },
        });
        return true;
      }
      default:
        return false;
    }
  };
};

Object.assign(module.exports, { proposeNotes, reminders, resumeAnswer, tokensOf });
