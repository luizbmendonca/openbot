import { describe, expect, it } from "vitest";
import { type MemoryEventPart, promptKey } from "./events";
import {
  isAction,
  isBareContinuation,
  RESUME_NOTICE_CHARS,
  type ResumeNoticeInput,
  type ResumeNoticeReader,
  readResumeFacts,
  resumeNotice,
} from "./resume-notice";

const AT = Date.parse("2026-12-24T17:05:00Z");
let nextId = 100;

function event(kind: MemoryEventPart["kind"], text: string, more: Partial<MemoryEventPart> = {}) {
  nextId += 1;
  return {
    id: nextId,
    key: `k:${nextId}`,
    at: AT,
    kind,
    actor: kind === "message" ? "person" : "agent",
    visibility: "timeline",
    origin: "live",
    turnId: "t1",
    callId: null,
    tool: null,
    provider: "codex",
    meta: {},
    length: text.length,
    head: text.slice(0, kind === "message" ? 1_000 : 400),
    tail: text.slice(-400),
    ...more,
  } as MemoryEventPart;
}
const marker = (type: string, meta: Record<string, unknown> = {}, provider = "codex", at = AT) =>
  event("marker", "", { meta: { marker: type, ...meta }, provider, at });
const said = (text: string, more: Partial<MemoryEventPart> = {}) => event("message", text, more);

/** A call and, unless `result` is null, its result: newest first, as the record is read. */
function did(tool: string, given: string, result: string | null, isError = false) {
  nextId += 1;
  const link = { tool, callId: `c${nextId}` };
  const call = event("tool_call", given, { ...link, meta: { native: true } });
  if (result === null) return [call];
  return [event("tool_result", result, { ...link, actor: "tool", meta: { isError } }), call];
}

function notice(more: Partial<ResumeNoticeInput> = {}): string {
  return resumeNotice({
    markers: [marker("compaction")],
    messages: [],
    tools: [],
    earlier: { count: 0, more: false },
    lastAnswer: null,
    plan: null,
    question: null,
    timeZone: "America/Sao_Paulo",
    lastTurn: null,
    waiting: 0,
    ...more,
  });
}
const COMPLETED = { turnId: "t1", ended: "completed" as const };
/** The lines between two headings of the notice. */
const part = (text: string, from: string, to: string) => {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.startsWith(from));
  return lines.slice(
    start + 1,
    lines.findIndex((line, index) => index > start && line.startsWith(to)),
  );
};
const happened = (text: string) => part(text, "What happened", "The person's latest");
const requests = (text: string) => part(text, "The person's latest", "Actions already");
const actions = (text: string) => part(text, "Actions already", "What was left");
const left = (text: string) => part(text, "What was left", "Go on from here");

describe("what happened", () => {
  it("has a line per kind, the newest of each, and how many there were", () => {
    const before = AT - 60 * 60_000;
    const text = notice({
      markers: [
        marker("compaction"),
        marker("provider_stopped", {}, "claude", before),
        marker("compaction", { inferred: true }, "gemini", before),
        marker("compaction", {}, "codex", before),
        marker("provider_switch", { fromProvider: "codex", toProvider: "copilot" }),
        marker("session_replaced", {}, "grok"),
        marker("app_restarted", { lastAt: before }),
      ],
    });
    expect(happened(text)).toEqual([
      "- Bastion was closed and opened again. The last thing recorded before that was at 2026-12-24 13:05.",
      "- Your earlier Grok session was lost at 2026-12-24 14:05. This is a new session.",
      "- The conversation moved from Codex to GitHub Copilot at 2026-12-24 14:05.",
      "- Gemini probably compacted your context around 2026-12-24 13:05: what came before may be summarized or gone.",
      "- Claude stopped at 2026-12-24 13:05 while you were working.",
      "- Codex compacted your context at 2026-12-24 14:05: what came before is summarized or gone. (2 times)",
    ]);
  });
});

describe("a bare continuation", () => {
  it.each([
    "continue",
    "Continue!",
    "Pode continuar.",
    "continue, por favor",
    "VAMOS",
    "Prossegue…",
    "sim",
    "ok 👍",
    "Go ahead",
  ])("is %s", (text) => expect(isBareContinuation(text)).toBe(true));

  it.each(["continue with the report", "sim, mas mude o teto", "não", "", "👍", "next week"])(
    "is not %o",
    (text) => expect(isBareContinuation(text)).toBe(false),
  );
});

describe("the requests", () => {
  it("shows three, newest first, and says when the last word was only to go on", () => {
    const messages = [
      said("Continue, por favor!"),
      said("/compact"),
      said("n".repeat(900)),
      said("ok"),
      said(`o\n${"o".repeat(400)}`),
      said("third"),
      said("fourth"),
    ];
    const lines = requests(notice({ messages }));
    expect(lines).toEqual([
      '- 2026-12-24 14:05: only "Continue, por favor!"',
      `- 2026-12-24 14:05 (#${messages[2]?.id}): "${"n".repeat(799)}…"`,
      `- 2026-12-24 14:05 (#${messages[4]?.id}): "o ${"o".repeat(297)}…"`,
      `- 2026-12-24 14:05 (#${messages[5]?.id}): "third"`,
    ]);
  });

  it("puts what another asked after the person's last word first, and says who", () => {
    const other = (actor: string, meta = {}) =>
      said("the report?", { actor: actor as MemoryEventPart["actor"], meta });
    for (const [message, who] of [
      [other("agent", { senderName: "Ana\nB", senderBotId: "ana" }), "agent Ana B"],
      [other("agent", { senderBotId: "ana" }), "agent ana"],
      [other("routine"), "a routine"],
      [other("research"), "a research result"],
    ] as const) {
      const lines = requests(notice({ messages: [message, said("Do it")] }));
      expect(lines[0]).toBe(
        `- Newer, from ${who}, 2026-12-24 14:05 (#${message.id}): "the report?"`,
      );
      expect(lines).toHaveLength(2);
      expect(requests(notice({ messages: [said("Do it"), message] }))).toHaveLength(1);
    }
  });

  const answered = (text: string, request = "1") =>
    said(text, { key: promptKey(`t1:${request}`, "a") });

  it("does not take an answer to the agent's question for one: the newest has its own line", () => {
    const messages = [
      answered(`Blue\n${"b".repeat(400)}`, "2"),
      answered("ok"),
      said("first"),
      answered("before it"),
      said("second"),
      said("third"),
    ];
    const line = (index: number, text: string) =>
      `- 2026-12-24 14:05 (#${messages[index]?.id}): "${text}"`;
    const asked = [line(2, "first"), line(4, "second"), line(5, "third")];
    expect(requests(notice({ messages }))).toEqual([
      ...asked,
      `- They answered your question at 2026-12-24 14:05 (#${messages[0]?.id}): "Blue ${"b".repeat(294)}…"`,
    ]);
    // One that came before the newest request is not told.
    expect(requests(notice({ messages: messages.slice(2) }))).toEqual(asked);
    // An answer that only agrees is one all the same, and is not a word to go on.
    expect(requests(notice({ messages: messages.slice(1, 3) }))).toEqual([
      line(2, "first"),
      `- They answered your question at 2026-12-24 14:05 (#${messages[1]?.id}): "ok"`,
    ]);
    expect(requests(notice({ messages: messages.slice(1, 2) }))[0]).toBe("- none on record");
  });

  it("does not count an answer in the window of eight either", async () => {
    const messages = Array.from({ length: 12 }, (_, index) => [
      answered("the blue one", String(index)),
      said(`request ${index}`),
    ]).flat();
    const reader = {
      recentEvents: async ({ kinds }: { kinds: string[] }) => ({
        events: kinds[0] === "message" ? messages : [],
        next: null,
      }),
      eventsByIds: async () => [],
      eventId: async () => null,
    } as unknown as ResumeNoticeReader;
    const facts = await readResumeFacts(reader, [marker("compaction")], null);
    expect(facts.messages).toEqual(messages.slice(0, 16));
  });

  it("says when there is none", () => {
    expect(requests(notice())).toEqual(["- none on record"]);
    expect(requests(notice({ messages: [said("/status")] }))).toEqual(["- none on record"]);
  });
});

describe("an action", () => {
  const call = (tool: string, provider = "codex", meta = {}, head = "{}") =>
    event("tool_call", head, { tool, provider, meta });
  const native = (tool: string, provider: string, meta = {}, head = "{}") =>
    call(tool, provider, { native: true, ...meta }, head);

  it.each([
    call("openbot.send_message"),
    call("scenario.act"),
    call("openbot_browser.click"),
    call("bastion_connections.call_connection_tool"),
    // The readers' names count only for the provider's own tools, and the other way round.
    call("Read", "claude"),
    native("openbot.list_agents", "codex"),
    native("shell", "codex"),
    native("fileChange", "codex"),
    native("read", "claude"),
    native("Bash", "claude"),
    native("Read", "codex"),
    native("something_new", "copilot"),
    native("Edit notes", "gemini", { kind: "edit" }),
    native("Shell", "gemini", { kind: "execute" }),
    native("Anything", "gemini"),
    // What a tool was given is not what the agent says the call does.
    native("Tool", "gemini", {}, '{"kind":"read","path":"x"}'),
  ])("is $provider $tool $meta", (event) => expect(isAction(event)).toBe(true));

  it.each([
    call("bastion_memory.search"),
    call("bastion_notebook.note"),
    call("ask_user"),
    call("update_plan"),
    call("openbot.list_agents"),
    call("openbot_browser.screenshot"),
    call("bastion_connections.list_connections"),
    native("web_search", "codex"),
    native("imageView", "codex"),
    native("Read", "claude"),
    native("TodoWrite", "claude"),
    native("BashOutput", "claude"),
    native("view", "copilot"),
    native("report_intent", "copilot"),
    native("Reading notes", "gemini", { kind: "read" }),
    native("Reading", "grok", {}, '{"title":"Reading a\nb","kind":"fetch","locations":[]}'),
    { ...native("shell", "codex"), visibility: "trace" as const },
  ])("is not $provider $tool $meta", (event) => expect(isAction(event)).toBe(false));
});

describe("the actions", () => {
  it("are listed oldest first, done, failed or unknown", () => {
    const tools = [
      ...did("shell", '{"command":"b"}', null),
      ...did("shell", `{"command":"${"a".repeat(200)}"}`, "r\n".repeat(100), true),
      ...did("fileChange", "", ""),
    ];
    const [last, failed, , empty] = tools;
    expect(actions(notice({ tools }))).toEqual([
      `- 2026-12-24 14:05 fileChange -> done (#${empty?.id})`,
      `- 2026-12-24 14:05 shell {"command":"${"a".repeat(97)}… -> failed: "${"r ".repeat(54)}r…" (#${failed?.id})`,
      `- 2026-12-24 14:05 shell {"command":"b"} -> started, result unknown: check before repeating (#${last?.id})`,
    ]);
    expect(actions(notice())).toEqual(["- none on record"]);
  });

  it("are never unknown for want of a result in old history, which does not keep them", () => {
    const old = (origin: "import" | "sweep") =>
      event("tool_call", "{}", { tool: "openbot.send_message", callId: `c-${origin}`, origin });
    const tools = [old("sweep"), old("import")];
    const text = notice({
      tools,
      markers: [marker("app_restarted", { lastAt: AT })],
      lastTurn: COMPLETED,
    });
    expect(actions(text)).toEqual([
      `- 2026-12-24 14:05 openbot.send_message {} -> result not kept (#${tools[1]?.id})`,
      `- 2026-12-24 14:05 openbot.send_message {} -> result not kept (#${tools[0]?.id})`,
    ]);
    // They do not keep a quiet restart from being told in short.
    const many = Array.from({ length: 7 }, () => old("import"));
    expect(
      actions(
        notice({
          tools: many,
          markers: [marker("app_restarted", { lastAt: AT })],
          lastTurn: COMPLETED,
        }),
      ),
    ).toHaveLength(6);
    // One with its result is told with it.
    const kept = did("shell", "x", "fine").map((part) => ({ ...part, origin: "import" as const }));
    expect(actions(notice({ tools: kept }))[0]).toContain('-> done: "fine"');
  });

  it("tells the results of two turns apart though their calls have one id", () => {
    const tools = [
      event("tool_call", "new", { tool: "shell", callId: "c", turnId: "t2" }),
      event("tool_result", "old result", { tool: "shell", callId: "c", turnId: "t1" }),
      event("tool_call", "old", { tool: "shell", callId: "c", turnId: "t1" }),
    ];
    expect(actions(notice({ tools })).map((line) => / -> \w+/.exec(line)?.[0])).toEqual([
      " -> done",
      " -> started",
    ]);
  });

  it("leaves plain readings out first, keeps what is unknown, and counts what it left out", () => {
    const shell = (command: string) => did("shell", JSON.stringify({ command }), "x");
    const reading = ["ls -la", "/bin/zsh -lc 'git status'", "cat notes.md", "find . -name x"];
    const doing = [
      "cat a > b",
      "ls; rm x",
      "find . -delete",
      "find . -exec rm {} +",
      "git commit",
      "cat $(rm x)",
      "bash -lc 'ls && rm x'",
      "git diff --output=x",
      "cat a\nrm b",
      "lsof",
      "grep x y | sh",
      "head `rm x`",
      "touch 1",
      "touch 2",
    ];
    const tools = [...reading, ...doing].flatMap(shell);
    const oldest = did("shell", '{"command":"oldest"}', null);
    const lines = actions(
      notice({ tools: [...tools, ...oldest], earlier: { count: 7, more: false } }),
    );
    expect(lines).toHaveLength(16);
    expect(lines[0]).toContain("oldest");
    for (const command of reading) expect(lines.join("\n")).not.toContain(command);
    expect(lines.at(-1)).toBe(
      "- 11 more actions are not listed here: bastion_memory.timeline shows them.",
    );
    expect(actions(notice({ earlier: { count: 1_000, more: true } }))).toEqual([
      "- More than 1000 more actions are not listed here: bastion_memory.timeline shows them.",
    ]);
  });
});

describe("what was left", () => {
  it("says only facts, in order", () => {
    const plan = JSON.stringify({
      todos: [
        { content: "one", status: "completed" },
        { content: "two\nlines", status: "in_progress" },
        ...Array.from({ length: 9 }, (_, index) => ({ content: `s${index}`, status: "pending" })),
      ],
    });
    const text = notice({
      lastTurn: { turnId: "t1", ended: "failed" },
      waiting: 2,
      plan,
      question: JSON.stringify({ questions: [{ question: "Which\none?" }, { question: "When?" }] }),
      lastAnswer: event("answer", `start ${"z".repeat(500)}`),
    });
    expect(left(text)).toEqual([
      "- Your last turn ended with an error.",
      "- 2 more messages are waiting after this one.",
      `- Open steps of your last plan: [in progress] two lines; ${[0, 1, 2, 3, 4, 5, 6].map((step) => `[pending] s${step}`).join("; ")}`,
      '- You asked the person and have no answer on record: "Which one? When?"',
      `- Your last answer ended with: "…${"z".repeat(299)}"`,
    ]);
    expect(left(notice({ lastTurn: { turnId: null, ended: "interrupted" } }))).toEqual([
      "- Your last turn was cut off before it finished.",
    ]);
  });

  it("tells one waiting message in the singular", () => {
    expect(left(notice({ waiting: 1 }))).toEqual(["- 1 more message is waiting after this one."]);
  });

  it("says when the record shows nothing, and does not trip on what it cannot read", () => {
    const nothing = ["- The record does not show anything left open."];
    expect(left(notice())).toEqual(nothing);
    expect(left(notice({ plan: "{broken", question: '{"questions":[null]}' }))).toEqual(nothing);
    expect(left(notice({ plan: '{"plan":[{"step":"a","status":"completed"}]}' }))).toEqual(nothing);
  });

  it("has a place for what changed in the notebook, right before the closing sentence", () => {
    const lines = notice({ notebookChanges: "Changed in your notebook: n7 added." }).split("\n");
    expect(lines.at(-3)).toBe("Changed in your notebook: n7 added.");
    expect(lines.at(-2)).toMatch(/^Go on from here/);
  });
});

describe("the size", () => {
  it("is held whatever it quotes, and shrinks older requests, then the answer, then the actions", () => {
    const messages = Array.from({ length: 8 }, () => said("😀 á".repeat(22_500)));
    const tools = Array.from({ length: 60 }, () =>
      did("shell", "😀".repeat(2_500), "\u0000é😀".repeat(2_000)),
    ).flat();
    const markers = ["compaction", "app_restarted", "session_replaced", "provider_switch"].map(
      (type) => marker(type),
    );
    const full = {
      markers,
      messages,
      tools,
      lastAnswer: event("answer", "😀".repeat(5_000)),
      plan: JSON.stringify({ plan: [{ step: "p".repeat(5_000), status: "pending" }] }),
      question: JSON.stringify({ questions: [{ question: "q".repeat(5_000) }] }),
      lastTurn: COMPLETED,
      waiting: 3,
    };
    const text = notice(full);
    expect(text.length).toBeLessThanOrEqual(RESUME_NOTICE_CHARS);
    expect(text).not.toMatch(/\p{Cs}/u);
    const listed = actions(text);
    expect(listed.at(-1)).toContain(`- ${60 - (listed.length - 1)} more actions`);
    // The newest request is whole up to its own limit; the older ones paid first.
    const [newest, older] = requests(text).map((line) => line.length);
    expect(newest).toBeGreaterThan(780);
    expect(older).toBeLessThan(300);
    const short = notice({ ...full, plan: null, question: null, messages: messages.slice(0, 1) });
    expect(actions(short).join("\n").length).toBeLessThanOrEqual(2_400);
  });
});

describe("a quiet restart", () => {
  const quiet = {
    markers: [marker("app_restarted", { lastAt: AT })],
    messages: ["new", "job", "older", "oldest"].map((text) => said(text)),
    tools: Array.from({ length: 9 }, (_, index) => did("shell", `c${index}`, "x")).flat(),
    lastTurn: COMPLETED,
  };
  const size = (input: Partial<ResumeNoticeInput>) => {
    const text = notice(input);
    return [requests(text).length, actions(text).length];
  };

  it("lists the same three requests and five actions, and only then", () => {
    expect(size(quiet)).toEqual([3, 6]);
    expect(size({ ...quiet, lastTurn: { ...COMPLETED, ended: "interrupted" } })).toEqual([3, 9]);
    expect(size({ ...quiet, tools: [...did("shell", "u", null), ...quiet.tools] })).toEqual([
      3, 10,
    ]);
    expect(size({ ...quiet, markers: [...quiet.markers, marker("compaction")] })).toEqual([3, 9]);
  });
});
