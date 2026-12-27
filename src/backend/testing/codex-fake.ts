import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * A stand-in for the Codex CLI in tests: a Node script that speaks the App Server protocol over
 * stdio. Point OPENBOT_CODEX_PATH at the path it returns and OPENBOT_FAKE_CODEX_LOG at a file
 * that receives every message Bastion sends; the OPENBOT_FAKE_* variables read by the script
 * choose what a thread and a turn do. Its thread, turn and item ids restart with each process.
 *
 * OPENBOT_FAKE_TURN_SCRIPT names a JSON file, read again at each turn, that scripts the turns of an
 * agent: a list of `{ when, calls, answer, hold, exits }`. The last entry whose `when` is in the turn's
 * text makes its `calls` one after the other, each once the one before was answered, then answers
 * and ends the turn, unless `hold` keeps it running or `exits` ends the process there; a
 * `{ told: { method, item } }` among the calls is only notified, also with `params` of its own
 * (`turn/plan/updated`). A `{ steered: n }` waits until Bastion steered the turn n times, and a call with
 * `unless` is not made once a text the turn was steered with holds that. With a script, thread/read also returns what each turn was sent, and the turns
 * outlive the process, as they do in a real Codex. It also numbers the messages of a thread by
 * their place in it (`item-1`, `item-2`), as a real one does: a reading never gives back the ids
 * that were notified live.
 *
 * A thread has the tools it was started with, for good: they outlive the process, and `dynamicTools`
 * at thread/resume is ignored. A call to a tool the thread lacks never reaches Bastion: the script
 * gets `unsupported call: <name>`, as the model does. An MCP server given at thread/resume in
 * `config.mcp_servers` is started for a thread this process had not loaded, over HTTP, and is not
 * remembered; the script calls it as the namespace `mcp__<server>`, and the call is shown as an
 * `mcpToolCall` item, live and in every later thread/read. What each scripted call was answered, `{ text, success }`, is added to the
 * file `<script>.answers`, one line each.
 * `<script>.tools` holds the names of each thread's own tools, and `<script>.tools.mcp` the thread,
 * the name and the tools of each MCP server that was ready, one line each, the last one last.
 *
 * A one-shot whose instructions start with BASTION_MEMORY_WORK is answered as the file
 * `<script>.work` says, `{ answer, usage, fails, hold }` (`<log>.work` without a script), and
 * with no operations when there is none; with `hold`, once the file no longer says it. One whose
 * first line is BASTION_MEMORY_WORK LABELS is answered as `labels` in that file says, in the same
 * shape: what is absent there is as for the others, but the answer, which is then of no labels.
 *
 * A scripted call with an `output` is one of the shell Codex itself has: it is notified as a
 * `commandExecution` with that output, never asked of Bastion, and stays in the thread.
 *
 * OPENBOT_FAKE_STORED_TOOLS="1", with a script, makes thread/read return also the tools of a turn, as a
 * real one does for a session that 0.151.0 or newer wrote: the calls to a thread's own tools as
 * `dynamicToolCall`, and what was told with `item/completed`, each dated. Without it a reading holds
 * messages and calls to MCP servers only. OPENBOT_FAKE_THREAD_READ_ERROR is a message that refuses the
 * thread/read of every thread whose id it names.
 *
 * OPENBOT_FAKE_CODEX_VERSION is the version it says it is, 0.144.1 when absent, and it behaves as a
 * real one of that version in two things: below 0.145.0 it refuses a thread with `agents.enabled`,
 * and only from 0.150.0 does it say what each server of a thread is doing (`runtimeStatus`).
 *
 * OPENBOT_FAKE_MCP_SERVERS is the list of MCP servers it knows; those without a `pluginId` are in the
 * person's configuration. For a thread it lists these, `disabled` and with no tools when the
 * thread was started with them off, else `connected`. OPENBOT_FAKE_THREAD_MCP_SERVERS is that list
 * instead, as it is, or "hang": then it never answers.
 *
 * OPENBOT_FAKE_CODEX_CONFIG is what config/read returns besides those servers, as JSON; when absent,
 * the computer-use plugin, enabled. It never answers plugin/list, and it neither logs nor handles
 * anything sent after one.
 *
 * It takes turn/steer as a real one does: only for the turn that is running, whose messages the text
 * joins, live and in a later thread/read. OPENBOT_FAKE_STEER="refused" makes it refuse every one,
 * and "waiting" makes it take each one and never show that the turn has it.
 *
 * OPENBOT_FAKE_OWN_MCP_SERVER names a server of the person's own Codex settings that is a program: as
 * a real one does, it refuses to resume a thread with an address for a server of that name.
 *
 * OPENBOT_FAKE_UNLISTED_CALL="1" makes OPENBOT_FAKE_AGENT_TOOL and OPENBOT_FAKE_DYNAMIC_CALL ask
 * Bastion for a tool the thread lacks, which a real one never does: only to see Bastion refuse it.
 *
 * It forks a thread as a real one does: only one that has a turn, with its history; a fork that is
 * ephemeral is never read back. OPENBOT_FAKE_TOKEN_USAGE="1" makes it report token usage after each
 * answer and compaction in the shape a real one uses, with counts made of the length of the texts
 * (four characters a token): numbers to test with, not a measure of anything.
 *
 * OPENBOT_FAKE_MODEL_LIST is what model/list returns instead of its four models, as JSON, or "error":
 * then it says it has no such method.
 *
 * It takes thread/inject_items for any thread and answers after OPENBOT_FAKE_INJECT_DELAY
 * milliseconds; what was injected is only in the log, never in a thread/read, as in a real one.
 * OPENBOT_FAKE_INJECT_ERROR is a message that refuses them all, or only the one whose place in this
 * process OPENBOT_FAKE_INJECT_ERROR_AT gives, from 1.
 *
 * OPENBOT_FAKE_LOST_ROLLOUTS="1" makes it refuse to resume a thread of which it holds no turn:
 * without a script, every one from before it was started. OPENBOT_FAKE_REFUSED_TURNS is how many of
 * the first ordinary turns it refuses to start, and OPENBOT_FAKE_TURN_OFFSET the number after which
 * the ids of turns go on, so that a second process does not repeat those of the first (with a
 * script they already go on from the turns that were kept). OPENBOT_FAKE_FIRST_RESUME_DELAY is how
 * many milliseconds late it answers the first thread/resume of a process that it does not refuse.
 *
 * A turn whose text ends with "Compact while you work" compacts its context as it runs.
 * OPENBOT_FAKE_COMPACTION_ERROR="1" makes it refuse thread/compact/start, and
 * OPENBOT_FAKE_COMPACTION_HANGS="1" start that compaction and never end it.
 * OPENBOT_FAKE_COMPACTION_GATE is the path of a file: that compaction ends once the file exists.
 *
 * OPENBOT_FAKE_SETUP_PROPOSE_TOOL is the tool a setup conversation proposes with, propose_connection
 * when absent.
 */
export async function createFakeCodex(directory: string): Promise<string> {
  const executable = join(directory, "codex");
  await writeFile(
    executable,
    `#!/usr/bin/env node
const fs = require("node:fs");
const version = process.env.OPENBOT_FAKE_CODEX_VERSION || "0.144.1";
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli " + version + "\\n");
  process.exit(0);
}
// Every limit it has is a minor version of 0.
const isFrom = (minor) => Number(version.split(".")[0]) > 0 || Number(version.split(".")[1]) >= minor;
// By thread, the servers its config turned off: by a dotted key each, or in one object.
const serversOff = new Map();
const turnedOff = (config) => Object.entries(config || {}).flatMap(([key, value]) => {
  if (key === "mcp_servers") return Object.entries(value).filter(([, server]) => server.enabled === false).map(([name]) => name);
  const name = /^mcp_servers\\.([A-Za-z0-9_-]+)\\.enabled$/.exec(key)?.[1];
  return name && value === false ? [name] : [];
});
const configuredServers = () => JSON.parse(process.env.OPENBOT_FAKE_MCP_SERVERS || "[]").filter((server) => !server.pluginId);
const threadServers = (threadId) => {
  if (process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS) return JSON.parse(process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS);
  return configuredServers().map(({ runtimeStatus, ...server }) => {
    const off = (serversOff.get(threadId) || []).includes(server.name);
    return { ...server, ...(off ? { tools: {} } : {}), ...(isFrom(150) ? { runtimeStatus: off ? "disabled" : "connected" } : {}) };
  });
};
const log = process.env.OPENBOT_FAKE_CODEX_LOG;
let buffer = "";
let threadCounter = 0;
let injectCounter = 0;
let refusedTurns = Number(process.env.OPENBOT_FAKE_REFUSED_TURNS || 0);
let turnCounter = Number(process.env.OPENBOT_FAKE_TURN_OFFSET || 0);
let heldByPluginList = false;
const turns = new Map();
let archivedThread = process.env.OPENBOT_FAKE_ARCHIVED_THREAD === "1";
const startedThreads = new Set();
const setupThreads = new Set();
const draftThreads = new Set();
const workThreads = new Map();
const setupTurns = new Map();
const researchThreads = new Set();
const researchTurns = new Map();
const researchCalls = () => JSON.parse(process.env.OPENBOT_FAKE_RESEARCH_CALLS || "[]");
const nextResearchCall = (turnId, index) => {
  const turn = researchTurns.get(turnId);
  if (!turn || turn.done) return;
  const calls = researchCalls();
  if (index >= calls.length) {
    if (process.env.OPENBOT_FAKE_RESEARCH === "hold") return;
    turn.done = true;
    write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turnId, status: "completed" } } });
    return;
  }
  const call = calls[index];
  setTimeout(() => {
    if (turn.done) return;
    write({ id: "research-call-" + turnId + "-" + index, method: "item/tool/call", params: { threadId: turn.threadId, turnId, callId: "research-" + index, namespace: call.namespace || "openbot_research", tool: call.tool, arguments: call.arguments } });
  }, call.delayMs || 5);
};
const answerWork = (threadId, turnId) => {
  const path = (scriptPath || log) + ".work";
  const { labels, ...notes } = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : {};
  const work = workThreads.get(threadId) ? { ...notes, answer: '{"labels":[]}', ...labels } : notes;
  if (!workThreads.has(threadId)) return;
  if (work.hold) return void setTimeout(() => answerWork(threadId, turnId), 5);
  if (work.usage) write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total: work.usage, last: work.usage, modelContextWindow: 100000 } } });
  if (!work.fails) write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "work-message-" + turnId, text: work.answer || '{"operations":[]}' } } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: work.fails ? "failed" : "completed" } } });
};
const finishSetupTurn = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: "setup-message-" + turnId, text };
  write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: text } });
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const scriptPath = process.env.OPENBOT_FAKE_TURN_SCRIPT;
const scriptedTurns = new Map();
if (scriptPath && fs.existsSync(scriptPath + ".turns")) {
  for (const turn of JSON.parse(fs.readFileSync(scriptPath + ".turns", "utf8"))) turns.set(turn.id, turn);
  // Ids go on from the highest one used: a compaction takes a turn's number and is not kept.
  const highest = (ids) => Math.max(0, ...ids.map((id) => Number(/(\\d+)$/.exec(id || "")?.[1] || 0)));
  turnCounter = highest([...turns.keys()]);
  threadCounter = highest([...turns.values()].map((turn) => turn.threadId));
}
const ephemeralThreads = new Set();
const saveTurns = () => fs.writeFileSync(scriptPath + ".turns", JSON.stringify([...turns.values()].filter((turn) => !ephemeralThreads.has(turn.threadId))));
// The usage of a thread outlives the process too, and a resumed one tells it again.
const usages = new Map(scriptPath && fs.existsSync(scriptPath + ".usage") ? JSON.parse(fs.readFileSync(scriptPath + ".usage", "utf8")) : []);
const tokensOf = (value) => Math.ceil(JSON.stringify(value).length / 4);
const usageOf = (threadId) => {
  if (!usages.has(threadId)) usages.set(threadId, { context: 0, total: { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 } });
  return usages.get(threadId);
};
const tellUsage = (threadId, turnId, last) => {
  if (process.env.OPENBOT_FAKE_TOKEN_USAGE !== "1") return;
  const { total } = usageOf(threadId);
  for (const [name, count] of Object.entries(last)) total[name] += name === "totalTokens" && !last.inputTokens ? 0 : count;
  Object.assign(usageOf(threadId), { turnId, last });
  if (scriptPath) fs.writeFileSync(scriptPath + ".usage", JSON.stringify([...usages]));
  write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage: { total, last, modelContextWindow: 100000 } } });
};
// What one answer took: everything in the context goes in again, what was there before from cache.
const answered = (threadId, turnId, input, output) => {
  const usage = usageOf(threadId);
  const cachedInputTokens = usage.context;
  const inputTokens = usage.context + tokensOf(input);
  const outputTokens = tokensOf(output);
  usage.context = inputTokens + outputTokens;
  tellUsage(threadId, turnId, { totalTokens: usage.context, inputTokens, cachedInputTokens, cacheWriteInputTokens: 0, outputTokens, reasoningOutputTokens: 0 });
};
// The tools each thread was started with, by the name Codex gives them: namespace and tool in one.
const toolsPath = (scriptPath || log) + ".tools";
const threadTools = new Map(log && fs.existsSync(toolsPath) ? JSON.parse(fs.readFileSync(toolsPath, "utf8")) : []);
const keepTools = (threadId, names) => {
  if (names) threadTools.set(threadId, names);
  else threadTools.delete(threadId);
  fs.writeFileSync(toolsPath, JSON.stringify([...threadTools]));
};
const toolName = (namespace, tool) => (namespace || "") + tool;
const toolNames = (dynamicTools) => (dynamicTools || []).flatMap((entry) => entry.type === "namespace" ? entry.tools.map((tool) => toolName(entry.name, tool.name)) : [entry.name]);
const hasTool = (threadId, call) => (threadTools.get(threadId) || []).includes(toolName(call.namespace, call.tool));
// MCP servers given when a thread was resumed, by thread and name: { url, headers, tools }.
const loadedThreads = new Set();
const mcpServers = new Map();
const mcpRequest = async (server, method, params, notification) => {
  const response = await fetch(server.url, {
    method: "POST",
    headers: { ...server.http_headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", ...(notification ? {} : { id: 1 }), method, params }),
  }).catch(() => { throw new Error("error sending request for url (" + server.url + ")"); });
  if (!response.ok) throw new Error("unexpected server response: HTTP " + response.status);
  if (notification) return null;
  const answer = await response.json();
  if (answer.error) throw new Error(answer.error.message);
  return answer.result;
};
const startMcpServers = (threadId, config) => {
  if (loadedThreads.has(threadId)) return;
  loadedThreads.add(threadId);
  for (const [name, given] of Object.entries((config && config.mcp_servers) || {})) {
    const server = { ...given, tools: [] };
    mcpServers.set(threadId + " " + name, server);
    const tell = (status, error) => write({ method: "mcpServer/startupStatus/updated", params: { threadId, name, status, error, failureReason: null } });
    tell("starting", null);
    server.ready = (async () => {
      await mcpRequest(server, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "codex-mcp-client", version } });
      await mcpRequest(server, "notifications/initialized", {}, true);
      server.tools = (await mcpRequest(server, "tools/list", {})).tools.map((tool) => tool.name);
      fs.appendFileSync(toolsPath + ".mcp", JSON.stringify([threadId, name, server.tools]) + "\\n");
      tell("ready", null);
    })().catch((error) => {
      // A real one prints it too, address included.
      process.stderr.write("ERROR rmcp::transport::worker: worker quit with fatal: " + error.message + "\\n");
      tell("failed", "MCP client for \`" + name + "\` failed to start: MCP startup failed: " + error.message);
    });
  }
};
const storesTools = Boolean(scriptPath) && process.env.OPENBOT_FAKE_STORED_TOOLS === "1";
const isMessage = (item) => item.type === "userMessage" || item.type === "agentMessage";
// A completed call to an MCP server stays in the thread, and a reading gives it back. The other tools
// do too when the environment says so.
const keepToolCall = (turnId, item, kept = storesTools) => {
  const turn = turns.get(turnId);
  if (!turn || isMessage(item) || (item.type !== "mcpToolCall" && !kept)) return;
  turn.items.push(kept ? { ...item, startedAtMs: Date.now(), completedAtMs: Date.now() } : item);
  saveTurns();
};
const callMcpServer = async (threadId, turnId, index, call) => {
  const name = String(call.namespace || "").replace(/^mcp__/, "");
  const server = String(call.namespace || "").startsWith("mcp__") && mcpServers.get(threadId + " " + name);
  if (server) await server.ready;
  if (!server || !server.tools.includes(call.tool)) return { text: "unsupported call: " + toolName(call.namespace, call.tool), success: false };
  const item = { type: "mcpToolCall", id: "mcp-" + turnId + "-" + index, server: name, tool: call.tool, status: "inProgress", arguments: call.arguments, result: null, error: null };
  write({ method: "item/started", params: { threadId, turnId, item } });
  let result = null;
  let error = null;
  try {
    result = await mcpRequest(server, "tools/call", { name: call.tool, arguments: call.arguments, _meta: { threadId } });
  } catch (failure) {
    error = { message: failure.message };
  }
  const failed = Boolean(error || result.isError);
  const completed = { ...item, status: failed ? "failed" : "completed", result: result && { content: result.content, structuredContent: null, _meta: null }, error, durationMs: 1 };
  keepToolCall(turnId, completed);
  write({ method: "item/completed", params: { threadId, turnId, item: completed } });
  return { text: error ? error.message : result.content.map((part) => part.text || "").join("\\n"), success: !failed };
};
// The model got the answer to a scripted call: it is kept for the test, and the turn goes on.
const scriptedCallAnswered = (turnId, index, answer, result) => {
  fs.appendFileSync(scriptPath + ".answers", JSON.stringify(answer) + "\\n");
  scriptedTurns.get(turnId)?.results.push(result);
  nextScriptedCall(turnId, index + 1);
};
const nextScriptedCall = (turnId, index) => {
  const { threadId, step, steers } = scriptedTurns.get(turnId) || {};
  if (!step) return;
  const call = (step.calls || [])[index];
  if (call && call.steered) {
    if (turns.get(turnId)?.status !== "inProgress") return;
    if (steers.length < call.steered) setTimeout(() => nextScriptedCall(turnId, index), 5);
    else nextScriptedCall(turnId, index + 1);
    return;
  }
  if (call && call.unless && steers.some((text) => text.includes(call.unless))) {
    nextScriptedCall(turnId, index + 1);
    return;
  }
  if (call && call.told) {
    if (call.told.method === "item/completed") keepToolCall(turnId, call.told.item);
    write({ method: call.told.method, params: { threadId, turnId, item: call.told.item, ...call.told.params } });
    nextScriptedCall(turnId, index + 1);
    return;
  }
  if (call && typeof call.output === "string") {
    const item = { type: "commandExecution", id: "exec-" + turnId + "-" + index, command: call.arguments?.command || "", status: "inProgress", aggregatedOutput: null, exitCode: null };
    write({ method: "item/started", params: { threadId, turnId, item } });
    const completed = { ...item, status: "completed", aggregatedOutput: call.output, exitCode: 0 };
    keepToolCall(turnId, completed, true);
    write({ method: "item/completed", params: { threadId, turnId, item: completed } });
    scriptedTurns.get(turnId).results.push(call.output);
    nextScriptedCall(turnId, index + 1);
    return;
  }
  if (call && !hasTool(threadId, call)) {
    void callMcpServer(threadId, turnId, index, call).then((answer) => scriptedCallAnswered(turnId, index, answer, answer.text));
    return;
  }
  if (call) {
    write({ id: "script-" + turnId + "-" + index, method: "item/tool/call", params: { threadId, turnId, callId: "call-" + index, namespace: call.namespace, tool: call.tool, arguments: call.arguments } });
    return;
  }
  if (step.exits) process.exit(3);
  if (step.hold) return;
  if (step.fails) {
    // What it had said by then was never completed: the start of a turn streams it.
    turns.get(turnId).status = "failed";
    saveTurns();
    write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "failed", error: { message: step.fails } } } });
    return;
  }
  const item = { type: "agentMessage", id: "message-" + turnId, text: step.answer, phase: "final_answer" };
  const turn = turns.get(turnId);
  turn.status = "completed";
  turn.items.push(item);
  saveTurns();
  write({ method: "item/completed", params: { threadId, turnId, item } });
  // What an MCP server answered is among the results already.
  answered(threadId, turnId, [turn.items.filter(isMessage), scriptedTurns.get(turnId).results], step.answer);
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const startScriptedTurn = (turnId, params) => {
  const text = params.input.map((item) => item.text || "").join("\\n");
  turns.get(turnId).items.push({ type: "userMessage", id: "user-" + turnId, clientId: params.clientUserMessageId, content: params.input });
  saveTurns();
  const steps = JSON.parse(fs.readFileSync(scriptPath, "utf8"));
  const step = steps.filter((candidate) => text.includes(candidate.when)).at(-1) || { answer: "Ok." };
  scriptedTurns.set(turnId, { threadId: params.threadId, step, results: [], steers: [] });
  setTimeout(() => nextScriptedCall(turnId, 0), 5);
};
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line && !heldByPluginList) {
      const message = JSON.parse(line);
      fs.appendFileSync(log, JSON.stringify(message) + "\\n");
      if (message.method === "initialize") write({ id: message.id, result: {} });
      if (message.method === "account/read") write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
      if (message.method === "account/rateLimits/read") write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: 1786563600 }, secondary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: 1787040000 } }, rateLimitsByLimitId: null } });
      if (message.method === "model/list" && process.env.OPENBOT_FAKE_MODEL_LIST === "error") write({ id: message.id, error: { code: -32601, message: "Method not found: model/list" } });
      else if (message.method === "model/list" && process.env.OPENBOT_FAKE_MODEL_LIST) write({ id: message.id, result: { data: JSON.parse(process.env.OPENBOT_FAKE_MODEL_LIST), nextCursor: null } });
      else if (message.method === "model/list") write({ id: message.id, result: { data: [
        { model: "gpt-5.6-luna", displayName: "GPT-5.6 Luna", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "gpt-5.6-terra", displayName: "GPT-5.6 Terra", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] },
        { model: "gpt-5.6-sol", displayName: "GPT-5.6 Sol", defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }] },
        { model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", hidden: false, isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "medium" }, { reasoningEffort: "high" }, { reasoningEffort: "xhigh" }, { reasoningEffort: "max" }, { reasoningEffort: "ultra" }, { reasoningEffort: "persistent" }] }
      ] } });
      // The worst case seen on a real account: later answers wait behind a slow plugin/list.
      if (message.method === "plugin/list") heldByPluginList = true;
      if (message.method === "thread/start" && !isFrom(145) && typeof message.params.config?.["agents.enabled"] === "boolean") {
        write({ id: message.id, error: { code: -32600, message: "failed to load configuration: invalid type: boolean \`" + message.params.config["agents.enabled"] + "\`, expected struct AgentRoleToml\\nin \`agents\`\\n" } });
      } else if (message.method === "thread/start") {
        const threadId = "thread-" + (++threadCounter);
        startedThreads.add(threadId);
        loadedThreads.add(threadId);
        serversOff.set(threadId, turnedOff(message.params.config));
        keepTools(threadId, toolNames(message.params.dynamicTools));
        if (message.params.ephemeral && scriptPath) ephemeralThreads.add(threadId);
        if ((message.params.dynamicTools || []).some((tool) => tool.name === "bastion_setup")) setupThreads.add(threadId);
        if (String(message.params.developerInstructions || "").startsWith("BASTION_AGENT_SETUP_DRAFT")) draftThreads.add(threadId);
        if (String(message.params.developerInstructions || "").startsWith("BASTION_MEMORY_WORK")) {
          workThreads.set(threadId, message.params.developerInstructions.split("\\n")[0] === "BASTION_MEMORY_WORK LABELS");
        }
        if ((message.params.dynamicTools || []).some((tool) => tool.name === "openbot_research")) {
          researchThreads.add(threadId);
          if (process.env.OPENBOT_FAKE_RESEARCH_EARLY_WARNING) write({ method: "warning", params: { threadId, message: process.env.OPENBOT_FAKE_RESEARCH_EARLY_WARNING } });
        }
        write({ id: message.id, result: { thread: { id: threadId, turns: [] } } });
      }
      if (message.method === "config/read") {
        const config = JSON.parse(process.env.OPENBOT_FAKE_CODEX_CONFIG || '{"plugins":{"computer-use@openai-bundled":{"enabled":true}}}');
        write({ id: message.id, result: { config: { mcp_servers: Object.fromEntries(configuredServers().map((server) => [server.name, { command: "synthetic" }])), ...config } } });
      }
      if (message.method === "mcpServerStatus/list" && message.params.threadId) {
        if (process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS !== "hang") write({ id: message.id, result: { data: threadServers(message.params.threadId), nextCursor: null } });
      } else if (message.method === "mcpServerStatus/list") {
        const servers = JSON.parse(process.env.OPENBOT_FAKE_MCP_SERVERS || "[]");
        const index = Number(message.params.cursor || 0);
        const page = servers.slice(index, index + 1);
        write({ id: message.id, result: { data: page, nextCursor: index + 1 < servers.length ? String(index + 1) : null } });
      }
      if (message.method === "mcpServer/tool/call") {
        const mode = process.env.OPENBOT_FAKE_MCP_CALL || "ok";
        if (!startedThreads.has(message.params.threadId)) write({ id: message.id, error: { code: -32600, message: "thread " + message.params.threadId + " not found" } });
        else if (mode === "unsupported") write({ id: message.id, error: { code: -32601, message: "Method not found: mcpServer/tool/call" } });
        else if (mode === "auth") write({ id: message.id, error: { code: -32603, message: "MCP server returned 401 Unauthorized (Bearer sk-TEST-0000000000000000000000 rejected)" } });
        else if (mode === "iserror") write({ id: message.id, result: { content: [{ type: "text", text: "Document missing; api_key=sk-TEST-1111111111111111111111" }], isError: true } });
        else if (mode === "exit") process.exit(3);
        else if (mode === "elicit") {
          write({ id: "elicit-1", method: "mcpServer/elicitation/request", params: { threadId: message.params.threadId, serverName: message.params.server, turnId: null, mode: "url", elicitationId: "e1", message: "Approve access", url: "https://mcp.example.test/approve" } });
          setTimeout(() => write({ id: message.id, result: { content: [{ type: "text", text: "Request declined by client" }], isError: true } }), 50);
        }
        else if (mode !== "hang") write({ id: message.id, result: { content: [{ type: "text", text: "DOC-SYNTH-42: synthetic onboarding document for " + message.params.arguments.id }] } });
      }
      if (message.method === "thread/resume") {
        const hasRollout = [...turns.values()].some((turn) => turn.threadId === message.params.threadId);
        if (process.env.OPENBOT_FAKE_LOST_ROLLOUTS && !hasRollout) write({ id: message.id, error: { code: -32600, message: "no rollout found for thread id " + message.params.threadId } });
        else if (archivedThread) write({ id: message.id, error: { code: -32600, message: "session " + message.params.threadId + " is archived. Run codex unarchive " + message.params.threadId + " to unarchive it first." } });
        else if (process.env.OPENBOT_FAKE_OWN_MCP_SERVER && message.params.config?.mcp_servers?.[process.env.OPENBOT_FAKE_OWN_MCP_SERVER]) {
          const name = process.env.OPENBOT_FAKE_OWN_MCP_SERVER;
          write({ id: message.id, error: { code: -32600, message: "failed to load configuration: url is not supported for stdio\\nin \`mcp_servers." + name + "\`" } });
        } else {
          startMcpServers(message.params.threadId, message.params.config);
          const resumed = () => write({ id: message.id, result: { thread: { id: message.params.threadId, turns: [] } } });
          const late = Number(process.env.OPENBOT_FAKE_FIRST_RESUME_DELAY || 0);
          delete process.env.OPENBOT_FAKE_FIRST_RESUME_DELAY;
          if (late) setTimeout(resumed, late); else resumed();
          const { turnId, total, last } = usages.get(message.params.threadId) || {};
          if (last) write({ method: "thread/tokenUsage/updated", params: { threadId: message.params.threadId, turnId, tokenUsage: { total, last, modelContextWindow: 100000 } } });
        }
      }
      if (message.method === "thread/inject_items") {
        injectCounter += 1;
        const refused = Number(process.env.OPENBOT_FAKE_INJECT_ERROR_AT || injectCounter) === injectCounter;
        const inject = () => process.env.OPENBOT_FAKE_INJECT_ERROR && refused
          ? write({ id: message.id, error: { code: -32603, message: process.env.OPENBOT_FAKE_INJECT_ERROR } })
          : write({ id: message.id, result: {} });
        setTimeout(inject, Number(process.env.OPENBOT_FAKE_INJECT_DELAY || 0));
      }
      if (message.method === "thread/fork") {
        const source = message.params.threadId;
        const history = [...turns.values()].filter((turn) => turn.threadId === source);
        if (!history.length) write({ id: message.id, error: { code: -32600, message: "no rollout found for thread id " + source } });
        else {
          const threadId = "thread-" + (++threadCounter);
          startedThreads.add(threadId);
          loadedThreads.add(threadId);
          keepTools(threadId, threadTools.get(source) || []);
          if (message.params.ephemeral) ephemeralThreads.add(threadId);
          usages.set(threadId, structuredClone(usageOf(source)));
          write({ id: message.id, result: { thread: { id: threadId, forkedFromId: source, ephemeral: message.params.ephemeral === true, turns: [] } } });
        }
      }
      if (message.method === "thread/delete") {
        for (const [turnId, turn] of [...turns]) if (turn.threadId === message.params.threadId) turns.delete(turnId);
        if (scriptPath) saveTurns();
        keepTools(message.params.threadId, null);
        write({ id: message.id, result: {} });
      }
      if (message.method === "thread/unsubscribe") write({ id: message.id, result: { status: "unsubscribed" } });
      if (message.method === "thread/unarchive") {
        archivedThread = false;
        write({ id: message.id, result: { thread: { id: message.params.threadId, turns: [] } } });
      }
      if (message.method === "thread/read") {
        const capturedTurns = JSON.parse(JSON.stringify([...turns.values()].filter((turn) => !turn.threadId || turn.threadId === message.params.threadId)));
        // As the real one: a message's id in a reading is its place in the thread, not its live id.
        let place = 0;
        for (const turn of scriptPath ? capturedTurns : []) for (const item of turn.items || []) {
          if (item.type === "userMessage" || item.type === "agentMessage") item.id = "item-" + (++place);
        }
        const respond = () => write({ id: message.id, result: { thread: { id: message.params.threadId, turns: capturedTurns } } });
        const refusal = process.env.OPENBOT_FAKE_THREAD_READ_ERROR || "";
        if (refusal.includes(message.params.threadId)) {
          write({ id: message.id, error: { code: -32600, message: refusal } });
          newline = buffer.indexOf("\\n");
          continue;
        }
        const delay = Number(process.env.OPENBOT_FAKE_THREAD_READ_DELAY || 0);
        if (delay > 0) setTimeout(respond, delay);
        else respond();
      }
      if (typeof message.id === "string" && message.id.startsWith("research-call-") && !message.method) {
        const match = /^research-call-(.+)-(\\d+)$/.exec(message.id);
        if (match) nextResearchCall(match[1], Number(match[2]) + 1);
      }
      if (typeof message.id === "string" && message.id.startsWith("script-") && !message.method) {
        const match = /^script-(.+)-(\\d+)$/.exec(message.id);
        if (match) {
          const { result, error } = message;
          const answer = error
            ? { text: error.message, success: false }
            : { text: (result.contentItems || []).map((item) => item.text || "").join("\\n"), success: result.success !== false };
          const call = scriptedTurns.get(match[1])?.step.calls[Number(match[2])];
          if (call && storesTools) {
            keepToolCall(match[1], { type: "dynamicToolCall", id: "call-" + match[2], namespace: call.namespace || null, tool: call.tool, arguments: call.arguments, status: answer.success ? "completed" : "failed", contentItems: result ? result.contentItems : null, success: answer.success });
          }
          scriptedCallAnswered(match[1], Number(match[2]), answer, result || error);
        }
      }
      if (typeof message.id === "string" && message.id.startsWith("setup-") && !message.method) {
        const match = /^setup-(list|propose)-(.+)$/.exec(message.id);
        const step = match && match[1];
        const turnId = match && match[2];
        const setup = setupTurns.get(turnId);
        const mode = process.env.OPENBOT_FAKE_SETUP_TOOL || "propose";
        if (setup && step === "list" && mode !== "list") {
          write({ id: "setup-propose-" + turnId, method: "item/tool/call", params: { threadId: setup.threadId, turnId, callId: "propose-" + turnId, namespace: "bastion_setup", tool: process.env.OPENBOT_FAKE_SETUP_PROPOSE_TOOL || "propose_connection", arguments: JSON.parse(process.env.OPENBOT_FAKE_SETUP_PROPOSAL || "{}") } });
        } else if (setup && mode !== "propose-hold") {
          finishSetupTurn(setup.threadId, turnId, "Review the preview card. You pasted Bearer sk-TEST-4444444444444444444444.");
        }
      }
      if (message.method === "turn/start" && workThreads.has(message.params.threadId)) {
        const threadId = message.params.threadId;
        const turnId = "work-turn-" + (++turnCounter);
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        answerWork(threadId, turnId);
      } else if (message.method === "turn/start" && draftThreads.has(message.params.threadId)) {
        const turnId = "draft-turn-" + (++turnCounter);
        const threadId = message.params.threadId;
        const asked = message.params.input.map((item) => item.text).join(" ");
        const text = asked.startsWith("Task: ask questions.")
          ? process.env.OPENBOT_FAKE_DRAFT_QUESTIONS || '{"questions":[]}'
          : process.env.OPENBOT_FAKE_DRAFT_PROMPT || "not json";
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        const item = { type: "agentMessage", id: "draft-message-" + turnId, text };
        write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: text } });
        write({ method: "item/completed", params: { threadId, turnId, item } });
        write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
      } else if (message.method === "turn/start" && researchThreads.has(message.params.threadId)) {
        const turnId = "research-turn-" + (++turnCounter);
        const threadId = message.params.threadId;
        researchTurns.set(turnId, { threadId, done: false });
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_RESEARCH === "exit") process.exit(3);
        const item = { type: "agentMessage", id: "research-message-" + turnId, text: "CHILD-ONLY: lendo as páginas autorizadas." };
        write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: item.text } });
        write({ method: "item/completed", params: { threadId, turnId, item } });
        nextResearchCall(turnId, 0);
      } else if (message.method === "turn/start" && setupThreads.has(message.params.threadId)) {
        const turnId = "setup-turn-" + (++turnCounter);
        const threadId = message.params.threadId;
        setupTurns.set(turnId, { threadId });
        write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_SETUP_TOOL !== "hold") {
          write({ id: "setup-list-" + turnId, method: "item/tool/call", params: { threadId, turnId, callId: "list-" + turnId, namespace: "bastion_setup", tool: "list_codex_mcp_servers", arguments: {} } });
        }
      } else if (message.method === "turn/start" && refusedTurns-- > 0) {
        write({ id: message.id, error: { code: -32603, message: "turn refused" } });
      } else if (message.method === "turn/start") {
        const turnId = "turn-" + (++turnCounter);
        turns.set(turnId, { id: turnId, status: "inProgress", items: [], threadId: message.params.threadId });
        const respondToStart = () => write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
        const startResponseDelay = Number(process.env.OPENBOT_FAKE_TURN_START_RESPONSE_DELAY || 0);
        if (startResponseDelay > 0) setTimeout(respondToStart, startResponseDelay);
        else respondToStart();
        write({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: turnId } } });
        if (process.env.OPENBOT_FAKE_WARNING) {
          write({ method: "warning", params: { threadId: message.params.threadId, message: process.env.OPENBOT_FAKE_WARNING } });
        }
        if (process.env.OPENBOT_FAKE_CONTEXT_USAGE) {
          const totalTokens = Number(process.env.OPENBOT_FAKE_CONTEXT_USAGE);
          write({ method: "thread/tokenUsage/updated", params: { threadId: message.params.threadId, turnId, tokenUsage: { total: { totalTokens }, last: { totalTokens }, modelContextWindow: 100000 } } });
        }
        write({ method: "item/agentMessage/delta", params: { threadId: message.params.threadId, turnId, itemId: "message-" + turnId, delta: "Streaming" } });
        // Only a tool the thread has is asked of Bastion, unless a test wants its refusal.
        const asks = (call) => process.env.OPENBOT_FAKE_UNLISTED_CALL === "1" || hasTool(message.params.threadId, call);
        if (process.env.OPENBOT_FAKE_AGENT_TOOL === "1" && turnCounter === 1 && asks({ namespace: "openbot", tool: "send_message" })) {
          setTimeout(() => write({ id: "agent-tool-1", method: "item/tool/call", params: { threadId: message.params.threadId, turnId, callId: "call-1", namespace: "openbot", tool: "send_message", arguments: { recipientBotIds: ["sales-outbound", "inbox-manager"], text: "Please prepare your reports.", paths: JSON.parse(process.env.OPENBOT_FAKE_AGENT_TOOL_PATHS || "[]") } } }), 30);
        }
        if (process.env.OPENBOT_FAKE_DYNAMIC_CALL && turnCounter === 1) {
          const call = JSON.parse(process.env.OPENBOT_FAKE_DYNAMIC_CALL);
          if (asks(call)) setTimeout(() => write({ id: "agent-dynamic-1", method: "item/tool/call", params: { threadId: message.params.threadId, turnId, callId: "call-dyn-1", namespace: call.namespace, tool: call.tool, arguments: call.arguments } }), 30);
        }
        // With memory on, a head comes before what the person wrote.
        if (message.params.input.some((item) => (item.text || "").endsWith("Compact while you work"))) {
          const item = { type: "contextCompaction", id: "compact-item-" + turnId };
          write({ method: "item/started", params: { threadId: message.params.threadId, turnId, item } });
          setTimeout(() => write({ method: "item/completed", params: { threadId: message.params.threadId, turnId, item } }), 10);
        }
        if (scriptPath) startScriptedTurn(turnId, message.params);
        if (process.env.OPENBOT_FAKE_AUTO_COMPLETE) {
          setTimeout(() => {
            const text = process.env.OPENBOT_FAKE_AUTO_COMPLETE;
            const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
            const status = process.env.OPENBOT_FAKE_TURN_STATUS || "completed";
            const turn = turns.get(turnId);
            if (turn) {
              turn.status = status;
              turn.items = [item];
            }
            write({ method: "item/completed", params: { threadId: message.params.threadId, turnId, item } });
            write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: turnId, status } } });
            const externalTurnMs = Number(process.env.OPENBOT_FAKE_EXTERNAL_TURN_MS || 0);
            if (externalTurnMs > 0 && turnId === "turn-1") {
              const threadId = message.params.threadId;
              setTimeout(() => {
                write({ method: "turn/started", params: { threadId, turn: { id: "external-turn" } } });
                setTimeout(() => write({ method: "turn/completed", params: { threadId, turn: { id: "external-turn", status: "completed" } } }), externalTurnMs);
              }, 50);
            }
          }, 20);
        }
      }
      if (message.method === "thread/compact/start") {
        if (process.env.OPENBOT_FAKE_COMPACTION_ERROR === "1") {
          write({ id: message.id, error: { code: -32601, message: "Compaction unavailable" } });
          newline = buffer.indexOf("\\n");
          continue;
        }
        const turnId = "compact-turn-" + (++turnCounter);
        const item = { type: "contextCompaction", id: "compact-item-" + turnId };
        write({ id: message.id, result: {} });
        write({ method: "turn/started", params: { threadId: message.params.threadId, turn: { id: turnId } } });
        write({ method: "item/started", params: { threadId: message.params.threadId, turnId, item } });
        if (process.env.OPENBOT_FAKE_TOKEN_USAGE === "1") {
          const usage = usageOf(message.params.threadId);
          answered(message.params.threadId, turnId, "Summarize.", "A summary.");
          // A real one then tells the size of the context it left, with no tokens in or out.
          usage.context = Math.ceil(usage.context / 4);
          tellUsage(message.params.threadId, turnId, { totalTokens: usage.context, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 });
        }
        if (process.env.OPENBOT_FAKE_COMPACTION_HANGS !== "1") {
          const { threadId } = message.params;
          const gate = process.env.OPENBOT_FAKE_COMPACTION_GATE;
          const end = () => {
            if (gate && !fs.existsSync(gate)) return void setTimeout(end, 5);
            write({ method: "item/completed", params: { threadId, turnId, item } });
            write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
          };
          end();
        }
      }
      if (message.method === "turn/steer") {
        const { threadId, expectedTurnId: turnId, input } = message.params;
        const turn = turns.get(turnId);
        if (process.env.OPENBOT_FAKE_STEER === "refused" || turn?.threadId !== threadId || turn.status !== "inProgress") {
          write({ id: message.id, error: { code: -32600, message: "no active turn to steer" } });
        } else {
          const item = { type: "userMessage", id: "steer-" + turnId + "-" + turn.items.length, clientId: null, content: input };
          turn.items.push(item);
          if (scriptPath) saveTurns();
          write({ id: message.id, result: { turnId } });
          // A request that was under way ends first: the text has no item until the next one takes it.
          if (process.env.OPENBOT_FAKE_STEER !== "waiting") {
            write({ method: "item/started", params: { threadId, turnId, item } });
            write({ method: "item/completed", params: { threadId, turnId, item } });
          }
          scriptedTurns.get(turnId)?.steers.push(input.map((part) => part.text || "").join("\\n"));
        }
      }
      if (message.method === "turn/interrupt") {
        write({ id: message.id, result: {} });
        workThreads.delete(message.params.threadId);
        const researchTurn = researchTurns.get(message.params.turnId);
        if (researchTurn) {
          researchTurn.done = true;
          if (process.env.OPENBOT_FAKE_RESEARCH_LATE_SUBMIT) {
            write({ id: "research-late-submit", method: "item/tool/call", params: { threadId: message.params.threadId, turnId: message.params.turnId, callId: "late", namespace: "openbot_research", tool: "submit_result", arguments: JSON.parse(process.env.OPENBOT_FAKE_RESEARCH_LATE_SUBMIT) } });
          }
        }
        const turn = turns.get(message.params.turnId);
        if (turn) turn.status = "interrupted";
        write({ method: "turn/completed", params: { threadId: message.params.threadId, turn: { id: message.params.turnId, status: "interrupted" } } });
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`,
    { mode: 0o700 },
  );
  await chmod(executable, 0o700);
  return executable;
}

/** Every message the fake Codex received, in order, read from its log file. */
export async function protocolMessages(logPath: string): Promise<Array<Record<string, unknown>>> {
  try {
    return (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
