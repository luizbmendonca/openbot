#!/usr/bin/env node
// A scripted stand-in for the Claude Code CLI, used only by scripts/memory-resume-e2e.ts and
// scripts/memory-process-e2e.ts.
//
// It speaks what the Claude Agent SDK of this repository asks of the CLI, and no more than the
// exercise needs:
// - `--version` and `auth status --json`;
// - stream-json over stdin and stdout: the control requests `initialize`, `set_model`,
//   `set_max_thinking_tokens` and `interrupt`; a user message, answered with an assistant message
//   and a result;
// - Bastion's own MCP servers, which run in the app: each JSON-RPC message goes to them inside a
//   control request `mcp_message`, after the protocol's `initialize`;
// - a command, shown as a use of the tool Bash and really run in the person's (temporary) home;
// - a one-shot without tools or session (`--no-session-persistence`), which is how Bastion asks for
//   the notebook's upkeep: its answer and its use of tokens, counted from the texts' lengths.
// Not played: partial messages, Claude's other tools, compaction, permission requests, a turn that is
// stopped in the middle.
//
// Its "model" is the one of scripts/e2e/fake-codex-memory.cjs and knows no answer: what it says comes
// from what Bastion sent and from what the notebook's tools returned. A session keeps all of that in
// OPENBOT_E2E_CLAUDE_STATE ({ <session id>: [...] }), as Claude keeps its transcript, so a process
// that resumes the session goes on with it.
//
// OPENBOT_E2E_CLAUDE_LOG gets a JSON line for each thing the script checks: `e2e/sent` (the text of a
// turn), `e2e/notebookAnswer` and `e2e/memoryAnswer` (what a tool returned) and `e2e/upkeep` (a one-shot: what was asked,
// the answer, the model and the use it reported).
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const {
  jobAnswer,
  reminders,
  resumeAnswer,
  runInShell,
  tokensOf,
  upkeepAnswer,
} = require("./fake-codex-memory.cjs");

const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.357 (Claude Code)\n");
  process.exit(0);
}
if (args[0] === "auth") {
  process.stdout.write(
    JSON.stringify({ loggedIn: true, email: "e2e@example.test", subscriptionType: "max" }),
  );
  process.exit(0);
}

const NOTEBOOK = "bastion_notebook";
const MEMORY = "bastion_memory";
const statePath = process.env.OPENBOT_E2E_CLAUDE_STATE;
const logPath = process.env.OPENBOT_E2E_CLAUDE_LOG;
/** The value of `--name=value` or `--name value`. */
const option = (name) => {
  const joined = args.find((arg) => arg.startsWith(`${name}=`));
  if (joined) return joined.slice(name.length + 1);
  const index = args.indexOf(name);
  return index < 0 ? undefined : args[index + 1];
};
const oneShot = args.includes("--no-session-persistence");
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const log = (method, params) => {
  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify({ method, params })}\n`);
};
const readState = () => {
  try {
    return JSON.parse(fs.readFileSync(statePath, "utf8"));
  } catch {
    return {};
  }
};
/** What the session has in view: see `seen` in fake-codex-memory.cjs. */
const seen = (!oneShot && readState()[sessionId]) || [];
const saveSession = () =>
  fs.writeFileSync(statePath, JSON.stringify({ ...readState(), [sessionId]: seen }));

let systemPrompt = "";

// --- Bastion's MCP servers, through the SDK --------------------------------------------------------

/** Request id -> what takes the SDK's answer to one of our control requests. */
const asked = new Map();
const opened = new Map();
let rpcId = 0;

function sendMcp(server, message) {
  const requestId = randomUUID();
  const answer = new Promise((resolve, reject) => asked.set(requestId, { resolve, reject }));
  write({
    type: "control_request",
    request_id: requestId,
    request: {
      subtype: "mcp_message",
      server_name: server,
      message: { jsonrpc: "2.0", ...message },
    },
  });
  return answer.then((response) => response?.mcp_response);
}

async function rpc(server, method, params) {
  rpcId += 1;
  const answer = await sendMcp(server, { id: rpcId, method, params });
  if (answer?.error) throw new Error(answer.error.message);
  return answer?.result;
}

function openServer(server) {
  if (!opened.has(server)) {
    opened.set(
      server,
      (async () => {
        await rpc(server, "initialize", {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "claude-code", version: "2.1.357" },
        });
        await sendMcp(server, { method: "notifications/initialized" });
      })(),
    );
  }
  return opened.get(server);
}

/** Shows a use of a tool as the CLI does: a tool_use block and its result, which it gives. */
async function useTool(name, input, use) {
  const id = `toolu_${randomUUID().replaceAll("-", "")}`;
  assistant([{ type: "tool_use", id, name, input }]);
  const result = await use();
  write({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          content: result.content,
          is_error: result.isError === true,
        },
      ],
    },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: randomUUID(),
  });
  return result;
}

/** Calls a tool of one of Bastion's servers and gives its text. */
async function callBastion(server, tool, input) {
  const result = await useTool(`mcp__${server}__${tool}`, input, async () => {
    try {
      await openServer(server);
      return await rpc(server, "tools/call", { name: tool, arguments: input });
    } catch (error) {
      return { content: [{ type: "text", text: error.message }], isError: true };
    }
  });
  return (result.content ?? []).map((part) => part.text ?? "").join("\n");
}

async function callNotebook(tool, input) {
  const text = await callBastion(NOTEBOOK, tool, input);
  log("e2e/notebookAnswer", { threadId: sessionId, tool, text });
  seen.push({ kind: "notebook", text });
  return text;
}

async function openJob(id) {
  const text = await callBastion(MEMORY, "open", { id });
  log("e2e/memoryAnswer", { threadId: sessionId, tool: "open", text });
  return text;
}

/** Runs a command, as Claude's Bash does, and tells whether it ended well. */
async function runCommand(command) {
  const ran = runInShell(command);
  await useTool("Bash", { command }, async () => ({
    content: [{ type: "text", text: ran.output }],
    isError: ran.exitCode !== 0,
  }));
  if (ran.exitCode === 0) seen.push({ kind: "did", text: command, output: ran.output });
  return ran.exitCode === 0;
}

// --- Turns -----------------------------------------------------------------------------------------

function assistant(content) {
  write({
    type: "assistant",
    message: { id: `msg_${randomUUID()}`, type: "message", role: "assistant", content },
    parent_tool_use_id: null,
    session_id: sessionId,
    uuid: randomUUID(),
  });
}

function finish(prompt, text) {
  const usage = { input_tokens: tokensOf(systemPrompt + prompt), output_tokens: tokensOf(text) };
  assistant([{ type: "text", text }]);
  write({
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    terminal_reason: "completed",
    num_turns: 1,
    duration_ms: 1,
    duration_api_ms: 1,
    total_cost_usd: 0,
    permission_denials: [],
    usage: { ...usage, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    session_id: sessionId,
    uuid: randomUUID(),
  });
  return usage;
}

async function answerUser(sent) {
  if (oneShot) {
    const answer = upkeepAnswer(systemPrompt, sent);
    const usage = finish(sent, answer);
    log("e2e/upkeep", {
      model: option("--model"),
      system: systemPrompt,
      prompt: sent,
      answer,
      usage,
    });
    return;
  }
  log("e2e/sent", { threadId: sessionId, text: sent });
  seen.push({ kind: "sent", text: sent });
  const due = reminders(sent, seen).join("");
  const work = { notebook: callNotebook, open: openJob, run: runCommand };
  const answer = await jobAnswer(sent, seen, work)
    .then((worked) => worked ?? resumeAnswer(sent, seen, work))
    .catch((error) => `The stand-in failed: ${error.message}`);
  saveSession();
  finish(sent, `${due}${answer ?? "Certo."}`);
}

function answerControl({ request_id, request }) {
  const known = ["initialize", "set_model", "set_max_thinking_tokens", "interrupt"];
  if (!known.includes(request.subtype)) {
    write({
      type: "control_response",
      response: {
        subtype: "error",
        request_id,
        error: `The stand-in does not play ${request.subtype}.`,
      },
    });
    return;
  }
  if (request.subtype === "initialize") {
    const given = request.systemPrompt ?? request.appendSystemPrompt ?? "";
    systemPrompt = Array.isArray(given) ? given.join("\n") : String(given);
  }
  const response =
    request.subtype === "initialize"
      ? { commands: [], models: [], account: {}, output_style: "default" }
      : {};
  write({ type: "control_response", response: { subtype: "success", request_id, response } });
}

/** One user message at a time, as they came. */
let working = Promise.resolve();

function handle(message) {
  if (message.type === "control_request") return answerControl(message);
  if (message.type === "control_response") {
    const { request_id, subtype, response, error } = message.response;
    const waiting = asked.get(request_id);
    asked.delete(request_id);
    if (subtype === "success") waiting?.resolve(response);
    else waiting?.reject(new Error(error));
    return;
  }
  if (message.type !== "user") return;
  const { content } = message.message;
  const text =
    typeof content === "string" ? content : content.map((part) => part.text ?? "").join("\n");
  working = working.then(() => answerUser(text));
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line.trim()) handle(JSON.parse(line));
    newline = buffer.indexOf("\n");
  }
});
// The session was closed, or the app is gone. What was already asked for is still answered.
process.stdin.on("end", () => void working.then(() => process.exit(0)));
