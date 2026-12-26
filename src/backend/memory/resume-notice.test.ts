// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type MemoryEventInput,
  type MemoryEventPart,
  markerKey,
  promptKey,
  toolCallKey,
  toolResultKey,
} from "./events";
import type { QuotedEnding } from "./notebook-block";
import { MemoryStore, type Registro } from "./registro";
import {
  isAction,
  isBareContinuation,
  pendingMarkers,
  RESUME_NOTICE_CHARS,
  type ResumeNoticeInput,
  type ResumeNoticeReader,
  ResumeReadStopped,
  readResumeFacts,
  resumeNotice,
  saysToGoOn,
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
    olderUnread: false,
    earlier: { count: 0, unknown: 0, more: false },
    lastAnswer: null,
    leftUnread: false,
    plan: null,
    question: null,
    timeZone: "America/Sao_Paulo",
    lastTurn: null,
    waiting: 0,
    ...more,
  });
}
const NOT_ALL_LEFT =
  "- What was left may not all be listed here: bastion_memory.timeline shows the last turns.";
const NOTHING_LEFT = "- The record does not show anything left open.";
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

  it("ends with the turn that goes on, when it is given in the middle of it", () => {
    const markers = [marker("compaction"), marker("compaction")];
    expect(happened(notice({ markers, midTurn: true }))).toEqual([
      "- Codex compacted your context at 2026-12-24 14:05: what came before is summarized or gone. (2 times)",
      "- This happened in the middle of your current turn: go on with it.",
    ]);
    expect(notice({ markers })).not.toContain("current turn");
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

  it.each([
    "continue",
    "Continua!",
    "continuar",
    "continue, por favor",
    "Pode continuar.",
    "segue",
    "SIGA",
    "pode seguir",
    "prossiga",
    "Prossegue…",
    "retome",
    "go on",
    "keep going",
    "carry on",
    "proceed",
    "Resume.",
  ])("says to go on: %s", (text) => {
    expect(saysToGoOn(text)).toBe(true);
    expect(isBareContinuation(text)).toBe(true);
  });

  it.each([
    "ok",
    "okay",
    "Sim!",
    "yes",
    "pode",
    "pode ir",
    "go ahead",
    "vai",
    "VAMOS",
    "go",
    "next",
  ])("is a yes, which does not say to go on: %s", (text) => {
    expect(saysToGoOn(text)).toBe(false);
    expect(isBareContinuation(text)).toBe(true);
  });

  it.each(["", "👍", "continue com o relatório", `continue${" ".repeat(200)}`])(
    "is neither: %o",
    (text) => expect([saysToGoOn(text), isBareContinuation(text)]).toEqual([false, false]),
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
      recentEvents: async ({ actors }: { actors?: string[] }) => ({
        events: actors?.includes("person") ? messages : [],
        next: null,
      }),
      eventsByIds: async () => [],
      eventId: async () => null,
    } as unknown as ResumeNoticeReader;
    const facts = await readResumeFacts(reader, [marker("compaction")], null);
    expect(facts.messages).toEqual(messages.slice(0, 16));
  });

  const NO_PROOF =
    "- A quote without such a mark can be out of date too: your notebook says what is in force.";
  const ended = (...endings: string[]): QuotedEnding[] =>
    endings.map((ending, index) => ({ id: index + 1, ending }));

  it.each([
    [["replaced by n7"], "[note from this message: n1 replaced by n7]"],
    [["withdrawn"], "[note from this message: n1 withdrawn]"],
    [["expired"], "[note from this message: n1 expired]"],
    [["replaced by n7", "withdrawn"], "[notes from this message: n1 replaced by n7; n2 withdrawn]"],
    [
      ["replaced by n7", "withdrawn", "expired"],
      "[notes from this message: n1 replaced by n7; n2 withdrawn; n3 expired]",
    ],
    [
      ["replaced by n7", "withdrawn", "expired", "expired", "withdrawn"],
      "[notes from this message: n1 replaced by n7; n2 withdrawn; n3 expired; 2 more]",
    ],
  ])("marks a quote whose notes ended: %j", (endings, mark) => {
    const messages = [said("agora é 38 mil"), said("o teto é 35 mil")];
    const [newest, older] = messages.map(({ id }) => id) as [number, number];
    const line = (id: number, text: string) => `- 2026-12-24 14:05 (#${id}): "${text}"`;
    const marked = (id: number) =>
      requests(notice({ messages, endedNotes: new Map([[id, ended(...endings)]]) }));
    expect(marked(older)).toEqual([
      line(newest, "agora é 38 mil"),
      `${line(older, "o teto é 35 mil")} ${mark}`,
      NO_PROOF,
    ]);
    expect(marked(newest)).toEqual([
      `${line(newest, "agora é 38 mil")} ${mark}`,
      line(older, "o teto é 35 mil"),
      NO_PROOF,
    ]);
  });

  it("marks the answer to a question too, and a quote that was cut", () => {
    const messages = [answered("35 mil"), said("x".repeat(900))];
    const endedNotes = new Map(messages.map(({ id }) => [id, ended("withdrawn")]));
    expect(requests(notice({ messages, endedNotes }))).toEqual([
      `- 2026-12-24 14:05 (#${messages[1]?.id}): "${"x".repeat(799)}…" [note from this message: n1 withdrawn]`,
      `- They answered your question at 2026-12-24 14:05 (#${messages[0]?.id}): "35 mil" [note from this message: n1 withdrawn]`,
      NO_PROOF,
    ]);
  });

  it("marks a bare continuation too, which is the same line when no note of it ended", () => {
    const messages = [said("sim"), said("o teto é 35 mil")];
    const [bare, request] = messages.map(({ id }) => id) as [number, number];
    const quoted = `- 2026-12-24 14:05 (#${request}): "o teto é 35 mil"`;
    const lines = (endedNotes?: ResumeNoticeInput["endedNotes"]) =>
      requests(notice({ messages, endedNotes }));
    expect(lines(new Map([[bare, ended("expired")]]))).toEqual([
      '- 2026-12-24 14:05: only "sim" [note from this message: n1 expired]',
      quoted,
      NO_PROOF,
    ]);
    const plain = ['- 2026-12-24 14:05: only "sim"', quoted];
    expect(lines()).toEqual(plain);
    expect(lines(new Map([[bare, ended()]]))).toEqual(plain);
  });

  it("marks nothing that another said, and is the same text when no quote has a mark", () => {
    const messages = [said("the report?", { actor: "routine" }), said("Do it")];
    const facts = { markers: [marker("compaction")], messages };
    const plain = notice(facts);
    expect(plain).not.toContain("this message");
    expect(plain).not.toContain("such a mark");
    for (const endedNotes of [
      undefined,
      new Map<number, QuotedEnding[]>(),
      new Map([[1, ended("withdrawn")]]),
      new Map([[messages[0]?.id as number, ended("withdrawn")]]),
      new Map([[messages[1]?.id as number, ended()]]),
    ]) {
      expect(notice({ ...facts, endedNotes })).toBe(plain);
    }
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
    native("create_issue", "gemini", { kind: "other" }, '{"title":"Milk","kind":"search"}'),
    native("create_issue", "gemini", { input: "arguments" }, '{"title":"Milk","kind":"search"}'),
    native("Edit a", "gemini", { input: "description" }, '{"title":"Edit a","kind":"edit"}'),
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
    native("read_file", "gemini", { kind: "read" }, '{"path":"a","kind":"delete"}'),
    native("Look", "gemini", { input: "description" }, '{"title":"Look","kind":"search","more":1}'),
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
      notice({ tools: [...tools, ...oldest], earlier: { count: 7, unknown: 0, more: false } }),
    );
    expect(lines).toHaveLength(16);
    expect(lines[0]).toContain("oldest");
    for (const command of reading) expect(lines.join("\n")).not.toContain(command);
    expect(lines.at(-1)).toBe(
      "- 11 more actions are not listed here: bastion_memory.timeline shows them.",
    );
    expect(actions(notice({ earlier: { count: 1_000, unknown: 0, more: true } }))).toEqual([
      "- More than 1000 more actions are not listed here: bastion_memory.timeline shows them.",
    ]);
  });
});

describe("the actions that are not listed", () => {
  const unknown = (index: number) => did("shell", `u${index}`, null);
  const done = (index: number) => did("shell", `d${index}`, "x");
  const many = (count: number, one: (index: number) => MemoryEventPart[]) =>
    Array.from({ length: count }, (_, index) => one(index)).flat();

  it.each([
    [15, 0, null],
    [16, 0, "- 1 more action is not listed here: bastion_memory.timeline shows it."],
    [17, 0, "- 2 more actions are not listed here: bastion_memory.timeline shows them."],
    [
      0,
      16,
      "- 1 more action is not listed here, with an unknown result: bastion_memory.timeline shows it.",
    ],
    [
      5,
      17,
      "- 7 more actions are not listed here, 2 with an unknown result: bastion_memory.timeline shows them.",
    ],
  ])("are told truly: %i done and %i unknown", (finished, open, line) => {
    const lines = actions(notice({ tools: [...many(finished, done), ...many(open, unknown)] }));
    if (line) expect(lines.at(-1)).toBe(line);
    expect(lines).toHaveLength(line ? 16 : 15);
  });

  it("are told with those before the window", () => {
    const line = (count: number, unknown: number, more: boolean) =>
      actions(notice({ earlier: { count, unknown, more } }));
    expect(line(1, 1, false)).toEqual([
      "- 1 more action is not listed here, with an unknown result: bastion_memory.timeline shows it.",
    ]);
    expect(line(40, 1, true)).toEqual([
      "- More than 40 more actions are not listed here, 1 with an unknown result: bastion_memory.timeline shows them.",
    ]);
  });

  it("are never the ones with an unknown result while a finished one is listed", () => {
    // The unknown ones are the oldest: by age alone they would be the first to leave.
    const lines = actions(notice({ tools: [...many(20, done), ...many(3, unknown)] }));
    expect(lines.filter((line) => line.includes("result unknown"))).toHaveLength(3);
    expect(lines.filter((line) => line.includes("-> done"))).toHaveLength(12);
    expect(lines.at(-1)).toBe(
      "- 8 more actions are not listed here: bastion_memory.timeline shows them.",
    );
  });
});

describe("earlier actions that were not counted to the end", () => {
  const none = { count: 0, unknown: 0, more: true };
  const line = "- Earlier actions may not be listed here: bastion_memory.timeline shows them.";

  it("are not given a number when none was found", () => {
    expect(actions(notice({ earlier: none }))).toEqual([line]);
    const [listed, ...rest] = actions(notice({ earlier: none, tools: did("act", "a", "ok") }));
    expect(listed).toContain(" act a -> done");
    expect(rest).toEqual([line]);
    expect(actions(notice({ earlier: { count: 3, unknown: 0, more: true } }))).toEqual([
      "- More than 3 more actions are not listed here: bastion_memory.timeline shows them.",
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

  it("never says that nothing is open when the search stopped early", () => {
    expect(left(notice({ leftUnread: true }))).toEqual([NOT_ALL_LEFT]);
    const lastAnswer = event("answer", "All sent.");
    const lines = left(notice({ leftUnread: true, lastTurn: COMPLETED, lastAnswer }));
    expect(lines).toEqual([
      "- Your last turn ended normally.",
      '- Your last answer ended with: "All sent."',
      NOT_ALL_LEFT,
    ]);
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
    // The line that says it may not be all counts too.
    const unsure = notice({ ...full, leftUnread: true, notebookChanges: "n".repeat(300) });
    expect(unsure.length).toBeLessThanOrEqual(RESUME_NOTICE_CHARS);
    expect(unsure.length).toBeGreaterThan(RESUME_NOTICE_CHARS - 300);
    expect(unsure).toContain(`\n${NOT_ALL_LEFT}\n`);
    const short = notice({ ...full, plan: null, question: null, messages: messages.slice(0, 1) });
    expect(actions(short).join("\n").length).toBeLessThanOrEqual(2_400);
  });

  it("counts the marks, which stay whole while the older quotes pay for them", () => {
    const messages = [
      said("a".repeat(2_000), { key: promptKey("t1:1", "a") }),
      ...Array.from({ length: 3 }, () => said("😀 á".repeat(2_000))),
    ];
    const full = {
      markers: ["compaction", "app_restarted", "session_replaced", "provider_switch"].map((type) =>
        marker(type),
      ),
      messages,
      tools: Array.from({ length: 60 }, () =>
        did("shell", "g".repeat(500), "r".repeat(500)),
      ).flat(),
      lastAnswer: event("answer", "l".repeat(5_000)),
      plan: JSON.stringify({ plan: [{ step: "p".repeat(5_000), status: "pending" }] }),
      question: JSON.stringify({ questions: [{ question: "q".repeat(5_000) }] }),
      lastTurn: COMPLETED,
      waiting: 3,
      notebookChanges: "n".repeat(600),
    };
    const five = [101, 102, 103, 104, 105].map((id) => ({
      id: id * 1_000,
      ending: `replaced by n${id * 1_001}`,
    }));
    const endedNotes = new Map(messages.map(({ id }) => [id, five]));
    const text = notice({ ...full, endedNotes });
    expect(text.length).toBeLessThanOrEqual(RESUME_NOTICE_CHARS);
    expect(text).not.toMatch(/\p{Cs}/u);
    const lines = requests(text);
    expect(lines).toHaveLength(5);
    for (const line of lines.slice(0, 4)) expect(line).toMatch(/" \[notes from .*; 2 more\]$/);
    const listed = (from: string) => actions(from).length;
    expect(listed(text)).toBeLessThan(listed(notice(full)));
  });

  it("never says that nothing is open when the last answer was dropped for it", () => {
    const long = (length: number) => ({
      markers: [marker("compaction")],
      messages: Array.from({ length: 3 }, () => said("m".repeat(5_000))),
      tools: Array.from({ length: 15 }, () =>
        did("shell", "a".repeat(500), "r".repeat(500)),
      ).flat(),
      lastAnswer: event("answer", "z".repeat(500)),
      notebookChanges: "n".repeat(length),
    });
    const dropped = long(1_500);
    for (const [more, before] of [
      [{}, []],
      [{ lastTurn: COMPLETED }, ["- Your last turn ended normally."]],
      // Once, also when the search stopped early as well.
      [{ leftUnread: true }, []],
    ] as const) {
      const text = notice({ ...dropped, ...more });
      expect(part(text, "What was left", "nnn")).toEqual([...before, NOT_ALL_LEFT]);
      expect(text).not.toContain(NOTHING_LEFT);
      expect(text.length).toBeLessThanOrEqual(RESUME_NOTICE_CHARS);
    }
    // Nothing to drop, or only cut shorter: the notice says what it said.
    for (const lastAnswer of [null, event("answer", " \n ")]) {
      const text = notice({ ...dropped, lastAnswer });
      expect(part(text, "What was left", "nnn")).toEqual([NOTHING_LEFT]);
    }
    const shown = Array.from({ length: 150 }, (_, step) =>
      part(notice(long(step * 10 + 3)), "What was left", "nnn").join("\n"),
    );
    const cut = (length: number) => `- Your last answer ended with: "…${"z".repeat(length - 1)}"`;
    expect(new Set(shown)).toEqual(new Set([cut(300), cut(200), cut(100), NOT_ALL_LEFT]));
  });

  it("does not drop a last answer for a line that is longer", () => {
    const messages = Array.from({ length: 3 }, () => said("m".repeat(5_000)));
    const tools = Array.from({ length: 15 }, () =>
      did("shell", "a".repeat(500), "r".repeat(500)),
    ).flat();
    const full = (answer: string, more: Partial<ResumeNoticeInput> = {}) => {
      const lastAnswer = event("answer", answer);
      const notebookChanges = "n".repeat(1_500);
      const text = notice({ messages, tools, lastAnswer, notebookChanges, ...more });
      expect(text.length).toBeLessThanOrEqual(RESUME_NOTICE_CHARS);
      return { left: part(text, "What was left", "nnn"), listed: actions(text) };
    };
    const line = (answer: string) => `- Your last answer ended with: "${answer}"`;
    const longest = "z".repeat(NOT_ALL_LEFT.length - line("").length);
    const dropped = full(`${longest}z`);
    expect(dropped.left).toEqual([NOT_ALL_LEFT]);
    for (const answer of ["Pronto, o relatório foi enviado.", longest]) {
      const { left: kept, listed } = full(answer);
      expect(kept).toEqual([line(answer)]);
      expect(listed.length).toBeGreaterThanOrEqual(dropped.listed.length);
      expect(listed.at(-1)).toContain(`- ${15 - (listed.length - 1)} more actions`);
      // That line is there anyway when the search stopped early: dropping the answer saves its size.
      expect(full(answer, { leftUnread: true }).left).toEqual([NOT_ALL_LEFT]);
    }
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

describe("reading the record", () => {
  let root: string;
  let store: MemoryStore;
  let registro: Registro;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-resume-notice-"));
    store = new MemoryStore(root);
    registro = await store.registro("chief");
  });
  afterEach(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  const DAY = 86_400_000;
  let written = 0;
  const entry = (kind: MemoryEventInput["kind"], text: string, more: Partial<MemoryEventInput>) => {
    written += 1;
    return {
      key: `w:${written}`,
      at: AT,
      kind,
      actor: kind === "message" ? "person" : kind === "tool_result" ? "tool" : "agent",
      visibility: "search",
      origin: "live",
      provider: "codex",
      text,
      ...more,
    } as MemoryEventInput;
  };
  const asked = (text: string, at = AT) => entry("message", text, { at });
  const acted = (what: string, at = AT, result: string | null = "ok") => {
    const link = { at, tool: "scenario.act", turnId: "t1", callId: what };
    return [
      entry("tool_call", what, link),
      ...(result === null ? [] : [entry("tool_result", result, link)]),
    ];
  };
  const interrupted = (at: number, id: string) =>
    entry("marker", "", {
      key: markerKey("compaction", id),
      actor: "bastion",
      visibility: "timeline",
      at,
      meta: { marker: "compaction" },
    });
  const told = async () => {
    const markers = await pendingMarkers(registro, 0);
    const facts = await readResumeFacts(registro, markers, null);
    return { facts, text: notice(facts) };
  };

  it.each([1, 9])(
    "goes by what was recorded last after a clock that ran ahead for days, %i requests long",
    async (count) => {
      const wrong = Array.from({ length: count }, (_, index) => {
        const at = AT + (3 + index) * DAY;
        return [asked(`old ${index}`, at), ...acted(`old act ${index}`, at)];
      }).flat();
      const link = { tool: "update_plan", turnId: "t1" };
      const plan = (step: string, at: number) =>
        entry("tool_call", JSON.stringify({ plan: [{ step, status: "pending" }] }), {
          ...link,
          at,
        });
      await registro.appendMany([
        ...wrong,
        plan("old step", AT + 12 * DAY),
        entry("answer", "old answer", { at: AT + 12 * DAY }),
        interrupted(AT + 12 * DAY, "old"),
        // The clock is right again.
        asked("Pay the invoice"),
        ...acted("pay", AT + 60_000, "paid"),
        plan("new step", AT + 60_000),
        entry("answer", "new answer", { at: AT + 60_000 }),
        entry("message", "newer routine", { actor: "routine", at: AT + 60_000 }),
        interrupted(AT + 60_000, "new"),
      ]);
      const { text } = await told();
      const [first, second] = requests(text);
      expect(first).toMatch(/^- Newer, from a routine, 2026-12-24 14:06 .*"newer routine"$/);
      // The times are shown as they were recorded.
      expect(second).toMatch(/^- 2026-12-24 14:05 \(#\d+\): "Pay the invoice"$/);
      const listed = actions(text).filter((line) => line.includes("scenario.act"));
      expect(listed.at(-1)).toMatch(/^- 2026-12-24 14:06 scenario\.act pay -> done: "paid"/);
      expect(listed.at(-2)).toContain(`old act ${count - 1}`);
      expect(left(text)).toEqual([
        "- Open steps of your last plan: [pending] new step",
        '- Your last answer ended with: "new answer"',
      ]);
      expect(happened(text)).toEqual([
        "- Codex compacted your context at 2026-12-24 14:06: what came before is summarized or gone. (2 times)",
      ]);
    },
  );

  it("finds the person's request behind any number of routine messages and tool events", async () => {
    await registro.appendMany([
      asked("The job"),
      ...Array.from({ length: 27_500 }, (_, index) => acted(`a${index}`)).flat(),
      ...Array.from({ length: 1_100 }, (_, index) =>
        entry("message", `run ${index}`, { actor: "routine" }),
      ),
      interrupted(AT, "x"),
    ]);
    const { facts, text } = await told();
    expect(facts.olderUnread).toBe(false);
    expect(requests(text)).toEqual([
      expect.stringMatching(/^- Newer, from a routine, .*"run 1099"$/),
      expect.stringMatching(/ \(#1\): "The job"$/),
    ]);
  }, 60_000);

  it("counts the unknown results before the window, but not those of old history", async () => {
    await registro.appendMany([
      ...acted("open one", AT, null),
      ...acted("open two", AT, null),
      ...acted("finished"),
      ...acted("imported", AT, null).map((call) => ({ ...call, origin: "import" as const })),
      ...Array.from({ length: 8 }, (_, index) => asked(`request ${index}`)),
      interrupted(AT, "x"),
    ]);
    const { facts, text } = await told();
    expect(facts.earlier).toEqual({ count: 4, unknown: 2, more: false });
    // Whole and true before the count: what it says of the earlier actions needs no number.
    let ready: typeof facts | null = null;
    await readResumeFacts(registro, facts.markers, null, Date.now, undefined, (early) => {
      ready = early;
    });
    expect(ready).toEqual({ ...facts, earlier: { count: 0, unknown: 0, more: true } });
    expect(actions(text)).toEqual([
      "- 4 more actions are not listed here, 2 with an unknown result: bastion_memory.timeline shows them.",
    ]);
  });

  /** What was recovered of the time before the record: written last, however old. */
  const recovered = (what: string, at = AT - DAY, result: string | null = "old result") =>
    acted(what, at, result).map((event) => ({ ...event, origin: "recovered" as const }));

  it("lists nothing that was recovered, though it was recorded last", async () => {
    await registro.appendMany([
      asked("Write the report"),
      ...acted("write report", AT + 60_000, "written"),
      interrupted(AT + 120_000, "x"),
      ...recovered("rm old-shed.txt"),
      ...recovered("cut off then", AT - DAY, null),
    ]);
    const { facts, text } = await told();
    expect(actions(text)).toEqual([
      expect.stringMatching(/^- 2026-12-24 14:06 scenario\.act write report -> done: "written" /),
    ]);
    expect(facts.earlier).toEqual({ count: 0, unknown: 0, more: false });
    expect(text).not.toMatch(/old-shed|cut off then/);
  });

  it("counts none of them before the window either", async () => {
    await registro.appendMany([
      ...acted("finished"),
      ...recovered("old one"),
      ...recovered("old two", AT - DAY, null),
      ...Array.from({ length: 8 }, (_, index) => asked(`request ${index}`)),
      interrupted(AT, "x"),
    ]);
    expect((await told()).facts.earlier).toEqual({ count: 1, unknown: 0, more: false });
  });

  it("points from an old call to its recovered result, and says when there is none", async () => {
    const sent = (id: string) =>
      acted(id, AT, null).map((call) => ({
        ...call,
        key: toolCallKey("t1", id),
        origin: "import" as const,
      }));
    await registro.appendMany([
      asked("Tell the others"),
      ...sent("first"),
      ...sent("second"),
      ...acted("third", AT, null),
      interrupted(AT, "x"),
      ...recovered("first")
        .slice(1)
        .map((event) => ({ ...event, key: toolResultKey("t1", "first") })),
    ]);
    const { text } = await told();
    const lines = actions(text);
    const call = await registro.eventId(toolCallKey("t1", "first"));
    const result = await registro.eventId(toolResultKey("t1", "first"));
    expect(lines[0]).toBe(
      `- 2026-12-24 14:05 scenario.act first -> result recovered: see #${result} (#${call})`,
    );
    expect(lines[1]).toMatch(/second -> result not kept \(#\d+\)$/);
    expect(lines[2]).toMatch(/third -> started, result unknown: check before repeating/);
  });

  it("asks for the recovered results of the 15 newest old calls only, and stops when it is late", async () => {
    await registro.appendMany([
      asked("Tell the others"),
      ...Array.from({ length: 20 }, (_, index) =>
        acted(`old ${index}`, AT, null).map((call) => ({ ...call, origin: "import" as const })),
      ).flat(),
      interrupted(AT, "x"),
    ]);
    const keys: string[] = [];
    let time = 0;
    let late = 0;
    const reader: ResumeNoticeReader = {
      recentEvents: (query) => registro.recentEvents(query),
      eventsByIds: (ids) => registro.eventsByIds(ids),
      eventId: (key) => {
        keys.push(key);
        time += late;
        return registro.eventId(key);
      },
    };
    const markers = await pendingMarkers(registro, 0);
    await readResumeFacts(reader, markers, null, () => time);
    expect(keys).toEqual(
      Array.from({ length: 15 }, (_, index) => toolResultKey("t1", `old ${19 - index}`)),
    );
    keys.length = 0;
    late = 400;
    await readResumeFacts(reader, markers, null, () => time);
    expect(keys).toHaveLength(2);
  });

  it("finds what was done live behind 5,000 recovered entries", async () => {
    await registro.appendMany([
      asked("Write the report"),
      ...acted("write report", AT + 60_000, "written"),
      interrupted(AT + 120_000, "x"),
      ...Array.from({ length: 2_500 }, (_, index) => recovered(`old ${index}`)).flat(),
    ]);
    const { facts, text } = await told();
    expect(actions(text)).toEqual([expect.stringContaining("write report -> done")]);
    expect(facts.leftUnread).toBe(false);
  }, 30_000);

  it("gives the last event of each bounded walk once, and what came after one, not later", async () => {
    // One message at every place around where a read of 5,000 events ends, the clock far ahead for
    // the first half of them.
    const places = [1, 2, 4_999, 5_000, 5_001, 5_002, 9_999, 10_000, 10_001, 10_002];
    const at = (id: number) => AT + (id < 6_000 ? 10 * DAY : 0) + id;
    await registro.appendMany(
      Array.from({ length: 10_002 }, (_, index) => index + 1).map((id) =>
        places.includes(id)
          ? asked(`m${id}`, at(id))
          : entry("tool_call", "x", { tool: "shell", at: at(id) }),
      ),
    );
    for (const before of [null, 5_002, 10_001]) {
      for (const after of [null, 1, 5_000, 5_001, 9_999]) {
        const got: number[] = [];
        let next = before === null ? null : { id: before, at: 0 };
        do {
          const page = await registro.recentEvents({
            kinds: ["message"],
            limit: 100,
            headChars: 0,
            before: next,
            after: after === null ? null : { id: after, at: at(after) },
            order: "recorded",
          });
          got.push(...page.events.map(({ id }) => id));
          next = page.next;
        } while (next);
        const wanted = places.filter(
          (id) => (before === null || id < before) && (after === null || id > after),
        );
        expect(got, `${before} ${after}`).toEqual(wanted.reverse());
      }
    }
  }, 30_000);
});

describe("a read that is not awaited any more", () => {
  /** A record that answers at once and has always more to read, of nothing the notice wants. */
  function endless() {
    const reader = {
      reads: 0,
      recentEvents: async () => {
        reader.reads += 1;
        return { events: [], next: { at: AT, id: 1_000_000 - reader.reads } };
      },
      eventsByIds: async () => [],
      eventId: async () => null,
    };
    return reader as typeof reader & ResumeNoticeReader;
  }

  it("lets timers fire between its pages, and goes on to its bounds when nobody stops it", async () => {
    const reader = endless();
    let firedAt = 0;
    const timer = setInterval(() => {
      firedAt ||= reader.reads;
    }, 1);
    // Each page takes a while, as a real one does.
    const read = reader.recentEvents;
    reader.recentEvents = () => {
      for (const until = performance.now() + 1; performance.now() < until; );
      return read();
    };
    await pendingMarkers(reader, 0);
    const markers = reader.reads;
    expect(firedAt).toBeGreaterThan(0);
    expect(firedAt).toBeLessThan(markers);
    firedAt = 0;
    const facts = await readResumeFacts(reader, [], null);
    clearInterval(timer);
    expect(firedAt).toBeLessThan(reader.reads);
    expect(facts.olderUnread).toBe(true);
    expect(requests(notice(facts))).toEqual([
      "- none found in the recent record: bastion_memory.search looks further back.",
    ]);
  });

  it("spends a part of its second on each search, and says what it did not look through", async () => {
    // Each page takes 100 ms, as one of a large record on a cold disk.
    const reader = endless();
    const now = () => reader.reads * 100;
    const asked: number[] = [];
    const read = reader.recentEvents as ResumeNoticeReader["recentEvents"];
    reader.recentEvents = (async (query: Parameters<typeof read>[0]) => {
      if (query?.actors?.join() === "person") asked.push(now());
      return read(query);
    }) as typeof reader.recentEvents;
    let readyAt = 0;
    const facts = await readResumeFacts(reader, [], null, now, undefined, () => {
      readyAt = now();
    });
    expect(asked).toEqual([0, 100, 200, 300, 400]);
    expect(readyAt).toBeLessThanOrEqual(800);
    expect(facts).toMatchObject({ olderUnread: true, earlier: { count: 0, more: true } });
  });

  it.each<[string, { requests?: number; tools?: number; answers?: number }, string[]]>([
    ["everything was looked through", {}, [NOTHING_LEFT]],
    ["the tools were not", { tools: 100 }, [NOT_ALL_LEFT]],
    ["the last answer was not", { answers: 100 }, [NOT_ALL_LEFT]],
    ["the tools end where the requests do", { requests: 100 }, [NOT_ALL_LEFT]],
  ])("says what may be left out when %s", async (_, pages, lines) => {
    // Pages with nothing in them, as many as each search has; each one takes 100 ms.
    const reader = endless();
    const read = reader.recentEvents;
    const seen = { requests: 0, tools: 0, answers: 0 };
    reader.recentEvents = (async (query: { kinds?: string[]; actors?: string[] }) => {
      const { next } = await read();
      const search = query.kinds?.includes("answer")
        ? "answers"
        : query.kinds?.includes("tool_call")
          ? "tools"
          : query.actors?.join() === "person"
            ? "requests"
            : null;
      if (!search) return { events: [], next: null };
      seen[search] += 1;
      return { events: [], next: seen[search] < (pages[search] ?? 1) ? next : null };
    }) as unknown as typeof reader.recentEvents;
    const ready: string[] = [];
    const facts = await readResumeFacts(
      reader,
      [],
      null,
      () => reader.reads * 100,
      undefined,
      (early) => ready.push(notice(early)),
    );
    for (const text of [...ready, notice(facts)]) expect(left(text)).toEqual(lines);
  });

  it("does not doubt an answer it found because older ones are there", async () => {
    const reader = endless();
    const read = reader.recentEvents;
    reader.recentEvents = (async (query: { kinds?: string[] }) => {
      const { next } = await read();
      return query.kinds?.includes("answer")
        ? { events: [event("answer", "All sent.")], next }
        : { events: [], next: null };
    }) as unknown as typeof reader.recentEvents;
    const facts = await readResumeFacts(reader, [], null);
    expect(left(notice(facts))).toEqual(['- Your last answer ended with: "All sent."']);
  });

  it("lists the requests that were found in time", async () => {
    const reader = endless();
    const read = reader.recentEvents;
    reader.recentEvents = async () => ({
      ...(await read()),
      events: reader.reads === 2 ? ([said("The job")] as never) : [],
    });
    const facts = await readResumeFacts(reader, [], null, () => reader.reads * 100);
    expect(requests(notice(facts))).toEqual([expect.stringMatching(/ \(#\d+\): "The job"$/)]);
  });

  it("ends with its own error before the next page, wherever it is, and reads nothing more", async () => {
    const whole = endless();
    await readResumeFacts(whole, [], null);
    for (let pages = 0; pages < whole.reads; pages += 7) {
      const reader = endless();
      const stop = () => reader.reads >= pages;
      await expect(readResumeFacts(reader, [], null, Date.now, stop)).rejects.toBeInstanceOf(
        ResumeReadStopped,
      );
      expect(reader.reads).toBe(pages);
    }
    const reader = endless();
    await expect(pendingMarkers(reader, 0, () => reader.reads >= 2)).rejects.toBeInstanceOf(
      ResumeReadStopped,
    );
    expect(reader.reads).toBe(2);
  });
});
