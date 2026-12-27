#!/usr/bin/env node
// A scripted stand-in for `codex app-server`, used only by scripts/research-e2e.ts,
// scripts/workflows-e2e.ts, scripts/threads-e2e.ts and scripts/groups-e2e.ts.
// It speaks the JSON-RPC lines Bastion uses and plays two parts:
// - the parent agent: a person's message with supplier URLs makes it call openbot.research;
// - the research child: it opens page A in the app's browser, finds page D through a link on A,
//   reads A, B and C with read_page, captures A and submits a result that also cites D (never read:
//   the app must fetch it when the result arrives); or (control file child "hold") reads page A
//   and waits until it is interrupted, then submits late. With control gate "closed" the child
//   waits before submitting until the gate is "open". With child "verified" it reads A, B and C
//   with read_page and submits only what is on them, so the research completes instead of partial.
// - control "research" ({ path, question, result }): a person's message with that page's URL makes
//   the parent research it with that question; its child reads the page and submits `result`,
//   whose findings need no url (it is that page's), under the same gate.
// - a workflow step session (a thread whose instructions say "Workflow step session"): it answers
//   its one turn with control "stepReply"; with control step "hold" it waits until the step is
//   "reply" again or the turn is interrupted; with step "stuck" it never ends, even when
//   interrupted; with step "fail" the turn ends failed. With control stepResearch true, a session
//   that has openbot.research calls it for pages A, B and C and ends its turn with a note. A step
//   whose prompt carries a research result ends its reply with the source URLs it was given.
// For the parent, control "parentReply" replaces the plain "Ok." answer and parent "hold" keeps
// the turn working until it is interrupted. Control "parentDelay" (ms, 100 by default) is how long
// the parent works before it answers; parent "wait" keeps it working until the control changes, and
// then it gives the answer it had.
// - a request that names the agent Lia ("peça à Lia ..."): the parent calls openbot.list_agents,
//   then openbot.research with route "agent" and Lia's id for the fourth supplier (page D); that
//   child reads D and submits one finding. A parent whose instructions carry a thread prompt
//   (<thread_prompt>) answers in bullet points.
// - a group voice (a thread whose instructions say "Group voice:"): one read-only turn answered
//   with the group JSON contract {say, quote, next, pass}. By default it says one line naming
//   itself, quotes the newest group message it was shown and, when the question asks about the
//   weather ("weather" or "tempo"), first reports a web search. It passes once it has already
//   spoken since the person's last message. Control "voice": "hold" keeps the turn working until
//   it is interrupted or the mode changes, "fail" ends it failed. With control "voiceLate" true, a
//   voice turn ignores turn/interrupt (no interrupted turn/completed) and, once "voice" is no
//   longer "hold", answers late to the question it was asked, logging "fake/lateVoiceAnswer" to
//   OPENBOT_E2E_CODEX_LOG. Control "voiceReplies"
//   ({ "<Name>": { say, quote, next, pass } }) replaces a voice's answer; the name is its whole
//   label ("Bia · Research: ...") or its first part. With control "voiceReads", a regular
//   expression with one group, a voice answers with what it finds in its own shared excerpt, or
//   says that it has none. When the question asks
//   for an email ("e-mail" or "email"), the first voice to answer it first calls
//   bastion_group.request_action with a send_email proposal and waits for the app's answer.
// - Codex's own MCP servers and apps: control "nativeServers" (["gmail_mcp"]) declares those
//   servers in config/read and, with them, reports them and `codex_apps` as exposing tools in
//   mcpServerStatus/list. Scoped to a thread (threadId), a declared server whose thread config has
//   mcp_servers.<name>.enabled = false, and codex_apps with features.apps = false, report no tools
//   and runtimeStatus "disabled", as Codex does, unless control "nativeLeak" names it: that one
//   keeps its tools whatever the thread's config says.
// OPENBOT_E2E_ORIGIN is the fixture origin, OPENBOT_E2E_CONTROL the control file path and
// OPENBOT_E2E_CODEX_LOG an optional JSONL log of every message received. With
// OPENBOT_E2E_CODEX_TURNS, a file path, the parent's turns outlive a relaunch, as Codex's do.
const fs = require("node:fs");

if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.144.1\n");
  process.exit(0);
}

const origin = process.env.OPENBOT_E2E_ORIGIN || "http://127.0.0.1:1";
const controlPath = process.env.OPENBOT_E2E_CONTROL;
const logPath = process.env.OPENBOT_E2E_CODEX_LOG;
const turnsPath = process.env.OPENBOT_E2E_CODEX_TURNS;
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

const DELTA_QUOTE = "A caixa modelo CX-40 custa R$ 4,20 por unidade na Delta";

// A step is a call; `arguments` may depend on what earlier calls returned (ctx).
const CHILD_SCRIPT = [
  { namespace: "openbot_browser", tool: "open", arguments: { url: PAGE.a } },
  {
    namespace: "openbot_browser",
    tool: "snapshot",
    arguments: (ctx) => ({ tabId: ctx.tabId }),
  },
  { tool: "read_page", arguments: { url: PAGE.a } },
  { tool: "read_page", arguments: { url: PAGE.b } },
  { tool: "read_page", arguments: { url: PAGE.c } },
  { tool: "capture_page", arguments: { url: PAGE.a } },
  {
    tool: "submit_result",
    gate: true,
    arguments: (ctx) => ({
      ...RESULT,
      findings: ctx.linkedPage
        ? [
            ...RESULT.findings,
            // Found through the link on A and never read: the app reads it on submit.
            {
              claim: "Delta sells the CX-40 box for R$ 4,20",
              url: ctx.linkedPage,
              quote: DELTA_QUOTE,
            },
          ]
        : RESULT.findings,
    }),
  },
];
const FOURTH_QUESTION = "Research the CX-40 box offer of the fourth supplier";
const AGENT_ROUTE_REASON = "Lia was asked by name and accepts research";
const AGENT_CHILD_SCRIPT = [
  { tool: "read_page", arguments: { url: PAGE.d } },
  {
    tool: "submit_result",
    arguments: {
      summary: "Delta sells the CX-40 box for R$ 4,20.",
      findings: [
        {
          claim: "Delta sells the CX-40 box for R$ 4,20",
          url: PAGE.d,
          quote: DELTA_QUOTE,
        },
      ],
      contradictions: [],
      pending: [],
    },
  },
];
const VERIFIED_SCRIPT = [
  { tool: "read_page", arguments: { url: PAGE.a } },
  { tool: "read_page", arguments: { url: PAGE.b } },
  { tool: "read_page", arguments: { url: PAGE.c } },
  {
    tool: "submit_result",
    gate: true,
    arguments: { ...RESULT, findings: RESULT.findings.slice(0, 3) },
  },
];
const HOLD_SCRIPT = [{ tool: "read_page", arguments: { url: PAGE.a } }];
/** Control "research" for this text: it holds the page's URL (the person's) or the question. */
function customResearch(text) {
  const { research } = control();
  if (!research) return null;
  const url = `${origin}${research.path}`;
  return text.includes(url) || text.includes(research.question) ? { ...research, url } : null;
}

function customScript({ url, result }) {
  return [
    { tool: "read_page", arguments: { url } },
    {
      tool: "submit_result",
      gate: true,
      arguments: {
        contradictions: [],
        pending: [],
        ...result,
        findings: result.findings.map((finding) => ({ url, ...finding })),
      },
    },
  ];
}
const LATE_SUBMIT = {
  summary: "Late result after cancellation.",
  findings: [RESULT.findings[0]],
  contradictions: [],
  pending: [],
};

const researchThreads = new Set();
/** threadId -> the config overrides of its thread/start */
const threadConfigs = new Map();
const stepThreads = new Set();
/** Step threads that were given openbot.research. */
const researchingSteps = new Set();
/** Group voice threads: threadId -> the voice's { name, label }, from its instructions. */
const voiceThreads = new Map();
/** turnId -> { threadId, done } for group voice turns */
const voiceTurns = new Map();
/** Questions a voice already proposed an email for: only the first voice proposes. */
const proposedQuestions = new Set();
/** turnId -> { threadId, done } for workflow step turns */
const stepTurns = new Map();
/** Parent turns held by control parent "hold": turnId -> true until interrupted. */
const heldParentTurns = new Set();
/** turnId -> { threadId, calls, done } */
const researchTurns = new Map();
/** request id -> continuation for the parent's own tool calls */
const parentCalls = new Map();
/** turnId -> stored turn, for thread/read */
const turns = new Map(storedTurns());
/**
 * threadId -> the developer instructions the model follows. As in Codex, a resume does not change
 * the ones of a session this process knows; thread/inject_items does.
 */
const instructions = new Map();

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function storedTurns() {
  if (!turnsPath || !fs.existsSync(turnsPath)) return [];
  return JSON.parse(fs.readFileSync(turnsPath, "utf8"));
}

function log(message) {
  if (logPath) fs.appendFileSync(logPath, `${JSON.stringify(message)}\n`);
}

/** Codex's own servers as mcpServerStatus/list reports them (see "nativeServers" above). */
function nativeServerStatus(threadId) {
  const settings = control();
  const declared = settings.nativeServers || [];
  if (!declared.length) return [];
  const config = threadId ? threadConfigs.get(threadId) || {} : {};
  const entry = (name, off) => {
    const disabled = off && settings.nativeLeak !== name;
    return {
      name,
      tools: disabled ? {} : { send: { name: "send", inputSchema: { type: "object" } } },
      resources: [],
      resourceTemplates: [],
      authStatus: "oAuth",
      runtimeStatus: disabled ? "disabled" : "running",
    };
  };
  return [
    ...declared.map((name) => entry(name, config[`mcp_servers.${name}.enabled`] === false)),
    entry("codex_apps", config["features.apps"] === false),
  ];
}

function control() {
  try {
    return JSON.parse(fs.readFileSync(controlPath, "utf8")) || {};
  } catch {
    return {};
  }
}

function childMode() {
  return control().child || "script";
}

/** A workflow step: one turn, answered with control "stepReply" unless held or stuck. */
function startStepTurn(message) {
  const threadId = message.params.threadId;
  const turnId = nextId("step-turn");
  const turn = { threadId, done: false };
  stepTurns.set(turnId, turn);
  const prompt = (message.params.input || []).map((part) => part.text || "").join("\n");
  const finish = (text) => {
    if (turn.done) return;
    turn.done = true;
    agentMessage(threadId, turnId, text);
    write({
      method: "turn/completed",
      params: { threadId, turn: { id: turnId, status: "completed" } },
    });
  };
  write({
    id: message.id,
    result: { turn: { id: turnId, status: "inProgress", items: [] } },
  });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  const poll = () => {
    if (turn.done) return;
    const now = control();
    const mode = now.step || "reply";
    if (mode === "stuck") {
      turn.stuck = true;
      return;
    }
    if (mode === "hold") {
      setTimeout(poll, 100);
      return;
    }
    if (mode === "fail") {
      turn.done = true;
      write({
        method: "turn/completed",
        params: {
          threadId,
          turn: { id: turnId, status: "failed", error: { message: "Provider timed out" } },
        },
      });
      return;
    }
    if (now.stepResearch && researchingSteps.has(threadId)) {
      const callId = nextId("step-research");
      parentCalls.set(callId, (result) =>
        finish(
          result?.success
            ? "STEP-NOTE: I asked for a research of the three pages; the comparison is left."
            : `I could not start the research: ${result?.contentItems?.[0]?.text || "unknown error"}`,
        ),
      );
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
            urls: [PAGE.a, PAGE.b, PAGE.c],
            route: "ephemeral",
            reason: ROUTE_REASON,
          },
        },
      });
      return;
    }
    const sources = [...new Set([...prompt.matchAll(/Source: (\S+)/g)].map((match) => match[1]))];
    finish([now.stepReply || "Step result.", ...sources.map((url) => `Source: ${url}`)].join("\n"));
  };
  setTimeout(poll, 150);
}

/** The group voice's answer to its prompt, following the group JSON contract. */
function voiceAnswer({ name, label }, prompt) {
  const { voiceReplies, voiceReads } = control();
  const override = voiceReplies?.[label] || voiceReplies?.[name];
  if (override) return { say: "", quote: null, next: null, pass: false, ...override };
  const history = prompt.split("Recent group messages")[1] || "";
  const ids = [...history.matchAll(/<group_material from="([^"]*)" id="([^"]+)">/g)];
  const last = ids.at(-1);
  const afterPerson = ids.slice(ids.map((match) => match[1]).lastIndexOf("Person") + 1);
  if (afterPerson.some((match) => match[1].startsWith(name))) {
    return { say: "", quote: null, next: null, pass: true };
  }
  if (voiceReads) {
    const own = prompt.split(`<group_material from="${label} (shared excerpt v`)[1] || "";
    const [excerpt] = own.split("</group_material>");
    const found = new RegExp(voiceReads).exec(excerpt)?.[1];
    return {
      say: found
        ? `By what was shared with me: ${found}.`
        : excerpt.includes("Unfinished:")
          ? "My research has not finished: I have no number yet."
          : "What was shared with me has no number.",
      quote: null,
      next: null,
      pass: false,
    };
  }
  const question = (prompt.split("Open question:")[1] || "").trim();
  const topic =
    question
      .replace(/<[^>]+>/g, "")
      .trim()
      .split("\n")[0] || "the shared material";
  return {
    say: `${name} here, on: ${topic.slice(0, 120)}`,
    quote: last && last[1] !== "Person" ? last[2] : null,
    next: null,
    pass: false,
  };
}

/** A group voice: one turn answered with the JSON contract, unless held or failed. */
function startVoiceTurn(message) {
  const threadId = message.params.threadId;
  const turnId = nextId("voice-turn");
  const turn = { threadId, done: false };
  voiceTurns.set(turnId, turn);
  const voice = voiceThreads.get(threadId);
  const { name } = voice;
  const prompt = (message.params.input || []).map((part) => part.text || "").join("\n");
  write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  const poll = () => {
    if (turn.done) return;
    const mode = control().voice || "reply";
    if (mode === "hold") {
      setTimeout(poll, 100);
      return;
    }
    turn.done = true;
    write({
      method: "thread/tokenUsage/updated",
      params: {
        threadId,
        turnId,
        tokenUsage: { total: { inputTokens: 1200, outputTokens: 80, totalTokens: 1280 } },
      },
    });
    if (mode === "fail") {
      write({
        method: "turn/completed",
        params: {
          threadId,
          turn: { id: turnId, status: "failed", error: { message: "rate limited" } },
        },
      });
      return;
    }
    const question = prompt.split("Open question:")[1] || "";
    if (/weather|tempo/i.test(question)) {
      write({
        method: "item/completed",
        params: {
          threadId,
          turnId,
          item: { type: "webSearch", id: `search-${turnId}`, query: "weather friday" },
        },
      });
    }
    const answer = voiceAnswer(voice, prompt);
    const finish = (extra = {}) => {
      if (turn.interrupted || turn.ended) return;
      turn.ended = true;
      const text = JSON.stringify({ ...answer, ...extra });
      if (turn.late) log({ method: "fake/lateVoiceAnswer", params: { threadId, turnId, text } });
      agentMessage(threadId, turnId, text);
      write({
        method: "turn/completed",
        params: { threadId, turn: { id: turnId, status: "completed" } },
      });
    };
    if (/e-?mail/i.test(question) && !answer.pass && !proposedQuestions.has(question)) {
      // A proposal only: the voice waits for "Proposed" and says the person decides.
      proposedQuestions.add(question);
      const callId = `voice-action-${turnId}`;
      parentCalls.set(callId, () =>
        finish({ say: `${name}: propus enviar o plano ao time por e-mail; você decide.` }),
      );
      write({
        id: callId,
        method: "item/tool/call",
        params: {
          threadId,
          turnId,
          callId,
          namespace: "bastion_group",
          tool: "request_action",
          arguments: {
            kind: "send_email",
            to: ["time@example.com"],
            subject: "Plano do piloto",
            body: "Segue o plano do piloto discutido no grupo: 4 semanas, 5 clientes.",
          },
        },
      });
      return;
    }
    finish();
  };
  setTimeout(poll, 50);
}

function agentMessage(threadId, turnId, text, suffix = "") {
  const item = {
    type: "agentMessage",
    id: `message-${turnId}${suffix}`,
    text,
    phase: "final_answer",
  };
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
    turn.items.push({ ...item, startedAtMs: Date.now(), completedAtMs: Date.now() });
    if (turnsPath) fs.writeFileSync(turnsPath, JSON.stringify([...turns]));
  }
  write({
    method: "turn/completed",
    params: { threadId, turn: { id: turnId, status: "completed" } },
  });
}

function gateClosed() {
  try {
    return JSON.parse(fs.readFileSync(controlPath, "utf8")).gate === "closed";
  } catch {
    return false;
  }
}

function nextChildCall(turnId, index) {
  const turn = researchTurns.get(turnId);
  if (!turn || turn.done) return;
  if (index >= turn.calls.length) {
    if (turn.mode === "hold") return;
    turn.done = true;
    agentMessage(turn.threadId, turnId, "Result submitted to the agent that asked.", "final");
    write({
      method: "turn/completed",
      params: {
        threadId: turn.threadId,
        turn: { id: turnId, status: "completed" },
      },
    });
    return;
  }
  const call = turn.calls[index];
  if (call.gate && gateClosed()) {
    setTimeout(() => nextChildCall(turnId, index), 100);
    return;
  }
  setTimeout(() => {
    if (turn.done) return;
    write({
      id: `child-call-${turnId}-${index}`,
      method: "item/tool/call",
      params: {
        threadId: turn.threadId,
        turnId,
        callId: `child-${turnId}-${index}`,
        namespace: call.namespace || "openbot_research",
        tool: call.tool,
        arguments: typeof call.arguments === "function" ? call.arguments(turn.ctx) : call.arguments,
      },
    });
  }, 150);
}

/** Keeps what the child needs from a tool answer: the tab it opened and the link it found. */
function childToolAnswered(turnId, index, result) {
  const turn = researchTurns.get(turnId);
  const call = turn?.calls[index];
  if (call?.namespace !== "openbot_browser") return;
  const text = result?.contentItems?.[0]?.text || "";
  if (call.tool === "open") {
    try {
      turn.ctx.tabId = JSON.parse(text).tab.id;
    } catch {
      turn.ctx.tabId = "";
    }
  }
  if (call.tool === "snapshot" && text.includes("fornecedor-d")) {
    turn.ctx.linkedPage = PAGE.d;
  }
}

function startResearchTurn(message) {
  const threadId = message.params.threadId;
  const turnId = nextId("research-turn");
  const mode = childMode();
  const input = JSON.stringify(message.params.input || []);
  const forAgent = input.includes(FOURTH_QUESTION);
  const custom = customResearch(input);
  researchTurns.set(turnId, {
    threadId,
    mode,
    calls: custom
      ? customScript(custom)
      : mode === "hold"
        ? HOLD_SCRIPT
        : mode === "verified"
          ? VERIFIED_SCRIPT
          : forAgent
            ? AGENT_CHILD_SCRIPT
            : CHILD_SCRIPT,
    ctx: {},
    done: false,
  });
  write({
    id: message.id,
    result: { turn: { id: turnId, status: "inProgress", items: [] } },
  });
  write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
  agentMessage(threadId, turnId, "Opening the supplier pages and following their links.");
  nextChildCall(turnId, 0);
}

function startParentTurn(message) {
  const threadId = message.params.threadId;
  const turnId = nextId("turn");
  // As Codex 0.177.4 stores a turn: its start in seconds, and the person's message with the id
  // the app sent and its time in milliseconds.
  const startedAtMs = Date.now();
  turns.set(turnId, {
    threadId,
    id: turnId,
    status: "inProgress",
    startedAt: Math.floor(startedAtMs / 1000),
    items: [
      {
        type: "userMessage",
        id: `user-${turnId}`,
        clientId: message.params.clientUserMessageId ?? null,
        content: message.params.input || [],
        startedAtMs,
        completedAtMs: startedAtMs,
      },
    ],
  });
  write({
    id: message.id,
    result: { turn: { id: turnId, status: "inProgress", items: [] } },
  });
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
  const custom = customResearch(input);
  const urls = custom
    ? [custom.url]
    : [PAGE.a, PAGE.b, PAGE.c].filter((url) => input.includes(url));
  if (!urls.length && /\bLia\b/.test(input)) {
    askLia(threadId, turnId);
    return;
  }
  if (!urls.length) {
    const now = control();
    if (!now.parentReply && String(instructions.get(threadId) || "").includes("<thread_prompt>")) {
      setTimeout(
        () =>
          completeParentTurn(
            threadId,
            turnId,
            "- Following the thread prompt.\n- Answering in bullet points.",
          ),
        100,
      );
      return;
    }
    if (now.parent === "hold") {
      // Works until it is interrupted.
      heldParentTurns.add(turnId);
      return;
    }
    if (now.parent === "wait") {
      const poll = () => {
        if (turns.get(turnId)?.status !== "inProgress") return;
        if (control().parent === "wait") setTimeout(poll, 100);
        else completeParentTurn(threadId, turnId, now.parentReply || "Ok.");
      };
      poll();
      return;
    }
    setTimeout(
      () => completeParentTurn(threadId, turnId, now.parentReply || "Ok."),
      Number(now.parentDelay) || 100,
    );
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
            question: custom?.question || "Compare the CX-40 box offers of the three suppliers",
            urls,
            route: "ephemeral",
            reason: ROUTE_REASON,
          },
        },
      }),
    100,
  );
}

/** The parent asked to use Lia: list the agents, then research on the "agent" route. */
function askLia(threadId, turnId) {
  const callTool = (tool, args, continuation) => {
    const callId = nextId(`parent-${tool}`);
    parentCalls.set(callId, continuation);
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
            tool,
            arguments: args,
          },
        }),
      100,
    );
  };
  callTool("list_agents", {}, (listed) => {
    let agents = [];
    try {
      agents = JSON.parse(listed?.contentItems?.[0]?.text || "{}").agents || [];
    } catch {
      agents = [];
    }
    const lia = agents.find((agent) => agent.name === "Lia" && agent.acceptsResearch);
    if (!lia) {
      completeParentTurn(threadId, turnId, "I found no agent named Lia that accepts research.");
      return;
    }
    callTool(
      "research",
      {
        question: FOURTH_QUESTION,
        urls: [PAGE.d],
        route: "agent",
        agentId: lia.id,
        reason: AGENT_ROUTE_REASON,
      },
      (result) => {
        const text = result?.success
          ? `Route I chose: agent Lia — because ${AGENT_ROUTE_REASON}. The result will arrive in this conversation.`
          : `I could not start the research: ${result?.contentItems?.[0]?.text || "unknown error"}`;
        completeParentTurn(threadId, turnId, text);
      },
    );
  });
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
    if (match) {
      childToolAnswered(match[1], Number(match[2]), message.result);
      nextChildCall(match[1], Number(match[2]) + 1);
    }
    return;
  }
  switch (method) {
    case "initialize":
      return write({ id, result: {} });
    case "initialized":
      return;
    case "account/read":
      return write({
        id,
        result: { account: { type: "chatgpt", email: "e2e@example.test" } },
      });
    case "account/rateLimits/read":
      return write({
        id,
        result: { rateLimits: null, rateLimitsByLimitId: null },
      });
    case "model/list":
      return write({ id, result: { data: MODELS } });
    case "plugin/list":
      return write({ id, result: { marketplaces: [] } });
    case "config/read": {
      const declared = control().nativeServers || [];
      const servers = Object.fromEntries(
        declared.map((name) => [name, { command: "native-mcp", enabled: true }]),
      );
      return write({ id, result: { config: { mcp_servers: servers } } });
    }
    case "mcpServerStatus/list":
      return write({ id, result: { data: nativeServerStatus(params.threadId), nextCursor: null } });
    case "thread/start": {
      const threadId = nextId("thread");
      threadConfigs.set(threadId, params.config || {});
      instructions.set(threadId, String(params.developerInstructions || ""));
      if ((params.dynamicTools || []).some((tool) => tool.name === "openbot_research")) {
        researchThreads.add(threadId);
      } else if (String(params.developerInstructions || "").includes("Workflow step session")) {
        stepThreads.add(threadId);
        if ((params.dynamicTools || []).some((tool) => tool.name === "openbot")) {
          researchingSteps.add(threadId);
        }
      } else if (String(params.developerInstructions || "").includes("Group voice:")) {
        const text = String(params.developerInstructions);
        const label = /you are (.+?), one voice in the /.exec(text)?.[1].trim() || "Voice";
        // An agent is known by its first name; a research or a step only by its whole label.
        const whole = / · Research: | · attempt \d+/.test(label);
        voiceThreads.set(threadId, { name: whole ? label : label.split(/ ·|,/)[0], label });
      }
      return write({ id, result: { thread: { id: threadId, turns: [] } } });
    }
    case "thread/resume":
    case "thread/unarchive":
      if (typeof params.developerInstructions === "string" && !instructions.has(params.threadId)) {
        instructions.set(params.threadId, params.developerInstructions);
      }
      return write({
        id,
        result: { thread: { id: params.threadId, turns: [] } },
      });
    case "thread/inject_items": {
      const text = (params.items || [])
        .filter((item) => item.role === "developer")
        .flatMap((item) => (item.content || []).map((part) => part.text || ""))
        .join("\n");
      if (text) instructions.set(params.threadId, text);
      return write({ id, result: {} });
    }
    case "thread/read":
      return write({
        id,
        result: {
          thread: {
            id: params.threadId,
            turns: [...turns.values()]
              .filter((turn) => turn.threadId === params.threadId)
              .map(({ threadId: _threadId, ...turn }) => turn),
          },
        },
      });
    case "turn/start":
      if (researchThreads.has(params.threadId)) return startResearchTurn(message);
      if (stepThreads.has(params.threadId)) return startStepTurn(message);
      if (voiceThreads.has(params.threadId)) return startVoiceTurn(message);
      return startParentTurn(message);
    case "turn/interrupt": {
      write({ id, result: {} });
      const voice = voiceTurns.get(params.turnId);
      if (voice && control().voiceLate && !voice.done) {
        // Ignores the interrupt: keeps working and answers the old question later.
        voice.late = true;
        return;
      }
      if (voice) {
        voice.done = true;
        voice.interrupted = true;
      }
      const step = stepTurns.get(params.turnId);
      if (step) {
        // A stuck step never ends, whatever it is told.
        if (step.done || step.stuck) return;
        step.done = true;
      }
      heldParentTurns.delete(params.turnId);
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
        params: {
          threadId: params.threadId,
          turn: { id: params.turnId, status: "interrupted" },
        },
      });
      return;
    }
    default:
      if (id !== undefined) {
        write({
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        });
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
