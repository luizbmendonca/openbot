#!/usr/bin/env node
// A scripted stand-in for `codex app-server`, used only by scripts/research-e2e.ts.
// It speaks the JSON-RPC lines Bastion uses and plays two parts:
// - the parent agent: a person's message with supplier URLs makes it call openbot.research;
// - the research child: it reads the authorized pages, captures one and submits a result,
//   or (control file "hold") reads one page and waits until it is interrupted, then submits late,
//   or (control file "request") reads page A, asks the person for a fourth page (D) with
//   request_page, reads it once approved and submits a result that cites it.
// OPENBOT_E2E_ORIGIN is the fixture origin, OPENBOT_E2E_CONTROL the control file path and
// OPENBOT_E2E_CODEX_LOG an optional JSONL log of every message received.
const fs = require("node:fs");

if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.144.1\n");
  process.exit(0);
}

const origin = process.env.OPENBOT_E2E_ORIGIN || "http://127.0.0.1:1";
const controlPath = process.env.OPENBOT_E2E_CONTROL;
const logPath = process.env.OPENBOT_E2E_CODEX_LOG;
const PAGE = {
  a: `${origin}/fornecedor-a`,
  b: `${origin}/fornecedor-b`,
  c: `${origin}/fornecedor-c`,
  d: `${origin}/fornecedor-d`,
};
// Unique per process: a relaunched app must never get an id it already stored.
const prefix = `${process.pid}-${Date.now().toString(36)}`;
let counter = 0;
const nextId = (kind) => `${kind}-${prefix}-${++counter}`;

const ROUTE_REASON =
  "three independent supplier pages must be read and compared, and the comparison should not fill this conversation";

const RESULT = {
  summary:
    "Alfa is the most expensive per box; Beta and Gama give different prices for the same CX-40 box.",
  findings: [
    {
      claim: "Alfa charges R$ 4,80 per CX-40 box",
      url: PAGE.a,
      quote: "A caixa modelo CX-40 custa R$ 4,80 por unidade",
    },
    {
      claim: "Beta sells the CX-40 box for R$ 3,90",
      url: PAGE.b,
      quote: "A caixa modelo CX-40 sai por R$ 3,90 a unidade",
    },
    {
      claim: "Gama sells the CX-40 box for R$ 5,10",
      url: PAGE.c,
      quote: "A mesma caixa modelo CX-40 sai por R$ 5,10 a unidade",
    },
    {
      // Invented: this sentence is on no page, so the app must not verify it.
      claim: "Gama ships for free on any order",
      url: PAGE.c,
      quote: "Frete grátis para qualquer pedido acima de dez caixas",
    },
  ],
  contradictions: [
    {
      topic: "Price of the CX-40 box",
      sides: [
        {
          claim: "R$ 3,90 per unit at Beta",
          url: PAGE.b,
          quote: "A caixa modelo CX-40 sai por R$ 3,90 a unidade",
        },
        {
          claim: "R$ 5,10 per unit at Gama",
          url: PAGE.c,
          quote: "A mesma caixa modelo CX-40 sai por R$ 5,10 a unidade",
        },
      ],
    },
  ],
  pending: [],
};

const CHILD_SCRIPT = [
  { tool: "read_page", arguments: { url: PAGE.a } },
  { tool: "read_page", arguments: { url: PAGE.b } },
  { tool: "read_page", arguments: { url: PAGE.c } },
  { tool: "capture_page", arguments: { url: PAGE.a } },
  { tool: "submit_result", arguments: RESULT },
];
const REQUEST_WHY = "Delta is a fourth supplier of the same CX-40 box worth comparing";
const REQUEST_SCRIPT = [
  { tool: "read_page", arguments: { url: PAGE.a } },
  { tool: "request_page", arguments: { url: PAGE.d, why: REQUEST_WHY } },
  { tool: "read_page", arguments: { url: PAGE.d } },
  {
    tool: "submit_result",
    arguments: {
      summary: "Delta is cheaper than Alfa for the CX-40 box.",
      findings: [
        RESULT.findings[0],
        {
          claim: "Delta sells the CX-40 box for R$ 4,20",
          url: PAGE.d,
          quote: "A caixa modelo CX-40 custa R$ 4,20 por unidade na Delta",
        },
      ],
      contradictions: [],
      pending: [],
    },
  },
];
const HOLD_SCRIPT = [{ tool: "read_page", arguments: { url: PAGE.a } }];
const LATE_SUBMIT = {
  summary: "Late result after cancellation.",
  findings: [RESULT.findings[0]],
  contradictions: [],
  pending: [],
};

const researchThreads = new Set();
/** turnId -> { threadId, calls, done } */
const researchTurns = new Map();
/** request id -> continuation for the parent's own tool calls */
const parentCalls = new Map();
/** turnId -> stored turn, for thread/read */
const turns = new Map();

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function log(message) {
  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify(message)}\n`);
}

function childMode() {
  try {
    return JSON.parse(fs.readFileSync(controlPath, "utf8")).child || "script";
  } catch {
    return "script";
  }
}

function agentMessage(threadId, turnId, text) {
  const item = { type: "agentMessage", id: `message-${turnId}`, text, phase: "final_answer" };
  write({
    method: "item/agentMessage/delta",
    params: { threadId, turnId, itemId: item.id, delta: text },
  });
  write({ method: "item/completed", params: { threadId, turnId, item } });
  return item;
}

function completeParentTurn(threadId, turnId, text) {
  const item = agentMessage(threadId, turnId, text);
  const turn = turns.get(turnId);
  if (turn) {
    turn.status = "completed";
    turn.items = [item];
  }
  write({
    method: "turn/completed",
    params: { threadId, turn: { id: turnId, status: "completed" } },
  });
}

function nextChildCall(turnId, index) {
  const turn = researchTurns.get(turnId);
  if (!turn || turn.done) return;
  if (index >= turn.calls.length) {
    if (turn.mode === "hold") return;
    turn.done = true;
    write({
      method: "turn/completed",
      params: { threadId: turn.threadId, turn: { id: turnId, status: "completed" } },
    });
    return;
  }
  const call = turn.calls[index];
  setTimeout(() => {
    if (turn.done) return;
    write({
      id: `child-call-${turnId}-${index}`,
      method: "item/tool/call",
      params: {
        threadId: turn.threadId,
        turnId,
        callId: `child-${turnId}-${index}`,
        namespace: "openbot_research",
        tool: call.tool,
        arguments: call.arguments,
      },
    });
  }, 150);
}

function startResearchTurn(message) {
  const threadId = message.params.threadId;
  const turnId = nextId("research-turn");
  const mode = childMode();
  researchTurns.set(turnId, {
    threadId,
    mode,
    calls: mode === "hold" ? HOLD_SCRIPT : mode === "request" ? REQUEST_SCRIPT : CHILD_SCRIPT,
    done: false,
  });
  write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  agentMessage(threadId, turnId, "Reading the three authorized supplier pages one by one.");
  nextChildCall(turnId, 0);
}

function startParentTurn(message) {
  const threadId = message.params.threadId;
  const turnId = nextId("turn");
  turns.set(turnId, { id: turnId, status: "inProgress", items: [] });
  write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  const input = JSON.stringify(message.params.input || []);
  if (input.includes("research_result")) {
    setTimeout(
      () =>
        completeParentTurn(
          threadId,
          turnId,
          "The research result arrived. Each conclusion above links to its source page and quote.",
        ),
      100,
    );
    return;
  }
  const urls = [PAGE.a, PAGE.b, PAGE.c].filter((url) => input.includes(url));
  if (!urls.length) {
    setTimeout(() => completeParentTurn(threadId, turnId, "Ok."), 100);
    return;
  }
  const callId = nextId("parent-research");
  parentCalls.set(callId, (result) => {
    let receipt = {};
    try {
      receipt = JSON.parse(result?.contentItems?.[0]?.text || "{}");
    } catch {
      receipt = {};
    }
    const text = result?.success
      ? `Route I chose: temporary helper (ephemeral) — because ${ROUTE_REASON}. Research ${receipt.status || "started"}; the result will arrive in this conversation.`
      : `I could not start the research: ${result?.contentItems?.[0]?.text || "unknown error"}`;
    completeParentTurn(threadId, turnId, text);
  });
  setTimeout(
    () =>
      write({
        id: callId,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          callId,
          namespace: "openbot",
          tool: "research",
          arguments: {
            question: "Compare the CX-40 box offers of the three suppliers",
            urls,
            route: "ephemeral",
            reason: ROUTE_REASON,
          },
        },
      }),
    100,
  );
}

const MODELS = [
  {
    model: "gpt-5.6-luna",
    displayName: "GPT-5.6 Luna",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: [
      { reasoningEffort: "low" },
      { reasoningEffort: "medium" },
      { reasoningEffort: "high" },
    ],
  },
];

function handle(message) {
  log(message);
  const { method, id, params = {} } = message;
  if (!method) {
    // A response to one of our requests.
    const continuation = parentCalls.get(id);
    if (continuation) {
      parentCalls.delete(id);
      continuation(message.result);
      return;
    }
    const match = typeof id === "string" ? /^child-call-(.+)-(\d+)$/.exec(id) : null;
    if (match) nextChildCall(match[1], Number(match[2]) + 1);
    return;
  }
  switch (method) {
    case "initialize":
      return write({ id, result: {} });
    case "initialized":
      return;
    case "account/read":
      return write({ id, result: { account: { type: "chatgpt", email: "e2e@example.test" } } });
    case "account/rateLimits/read":
      return write({ id, result: { rateLimits: null, rateLimitsByLimitId: null } });
    case "model/list":
      return write({ id, result: { data: MODELS } });
    case "plugin/list":
      return write({ id, result: { marketplaces: [] } });
    case "config/read":
      return write({ id, result: { config: { mcp_servers: {} } } });
    case "mcpServerStatus/list":
      return write({ id, result: { data: [], nextCursor: null } });
    case "thread/start": {
      const threadId = nextId("thread");
      if ((params.dynamicTools || []).some((tool) => tool.name === "openbot_research")) {
        researchThreads.add(threadId);
      }
      return write({ id, result: { thread: { id: threadId, turns: [] } } });
    }
    case "thread/resume":
    case "thread/unarchive":
      return write({ id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/read":
      return write({ id, result: { thread: { id: params.threadId, turns: [...turns.values()] } } });
    case "turn/start":
      if (researchThreads.has(params.threadId)) return startResearchTurn(message);
      return startParentTurn(message);
    case "turn/interrupt": {
      write({ id, result: {} });
      const research = researchTurns.get(params.turnId);
      if (research && !research.done) {
        research.done = true;
        // A stalled child that answers after it was told to stop: the app must refuse it.
        setTimeout(
          () =>
            write({
              id: `late-submit-${params.turnId}`,
              method: "item/tool/call",
              params: {
                threadId: params.threadId,
                turnId: params.turnId,
                callId: "late",
                namespace: "openbot_research",
                tool: "submit_result",
                arguments: LATE_SUBMIT,
              },
            }),
          300,
        );
      }
      const turn = turns.get(params.turnId);
      if (turn) turn.status = "interrupted";
      write({
        method: "turn/completed",
        params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } },
      });
      return;
    }
    default:
      if (id !== undefined) {
        write({ id, error: { code: -32601, message: `Method not found: ${method}` } });
      }
  }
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
// The app was closed or killed: nothing keeps a fake child alive.
process.stdin.on("end", () => process.exit(0));
