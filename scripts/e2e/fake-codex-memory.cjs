// The memory part of the scripted stand-in for `codex app-server`, used only by
// scripts/memory-e2e.ts: scripts/e2e/fake-codex.cjs loads it when OPENBOT_E2E_CODEX_STATE names a
// file, and hands it every message first.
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
// The state file: { threads: { <id>: { tools: [names], turns: [...] } } }. What a tool returned is
// never in it. The log gets one line of its own for each call of a memory tool, `e2e/memoryAnswer`,
// and of a notebook tool, `e2e/notebookAnswer`, with the text Bastion returned as it came: over HTTP that text is not among the messages received.
const fs = require("node:fs");
const path = require("node:path");

const MEMORY = "bastion_memory";
const NOTEBOOK = "bastion_notebook";
const CLOCK = /^\[Bastion clock\] (\d{4}-\d{2}-\d{2}) \d{2}:\d{2} ([A-Za-z]+),/;
/** What Bastion may put between the clock line and the message, such as its resume notice. */
const BLOCK = /^\[Bastion ([^\]\n]+)\][^\n]*\n[\s\S]*?\n\[end of Bastion \1\]\n\n/;
/** A line of a memory tool: `#<id> [<date> <time> <weekday>] <who>: <excerpt>`. */
const ENTRY = /^#\d+ \[([^\]]+)\] ([^:]+): (.*)$/;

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
  function runCat({ threadId, turnId }, file) {
    const full = path.join(process.env.HOME ?? "", file.replace(/^~\//, ""));
    const item = {
      type: "commandExecution",
      id: nextId("command"),
      command: `cat ${file}`,
      cwd: process.env.HOME,
      status: "inProgress",
      aggregatedOutput: null,
      exitCode: null,
    };
    write({ method: "item/started", params: { threadId, turnId, item } });
    let output = "";
    let exitCode = 0;
    try {
      output = fs.readFileSync(full, "utf8");
    } catch (error) {
      output = String(error.message);
      exitCode = 1;
    }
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

  // --- The "model" -----------------------------------------------------------------------------

  const entriesOf = (text) =>
    text
      .split("\n")
      .map((line) => ENTRY.exec(line))
      .filter(Boolean)
      .map(([, when, who, excerpt]) => ({ when, who, excerpt }));

  /** The message itself: the rules below are over the person's words, not over what a block quotes. */
  function saidIn(sent) {
    let said = CLOCK.test(sent) ? sent.replace(/^[^\n]*\n\n/, "") : sent;
    while (CLOCK.test(sent) && BLOCK.test(said)) said = said.replace(BLOCK, "");
    return said;
  }

  async function answerTo(turn, sent) {
    const text = saidIn(sent);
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
