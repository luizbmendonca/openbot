// @vitest-environment node
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { ThreadItem, TurnRecord } from "../protocol";
import {
  MEMORY_IMAGE_PLACEHOLDER,
  MEMORY_PROMPT_TOOL,
  MEMORY_SECRET_PLACEHOLDER,
} from "./agent-memory";
import { type MemoryEventInput, messageKey, toolCallKey, toolResultKey } from "./events";
import type { RecordedEvent } from "./history-import";
import {
  acpNativeToolCall,
  acpNativeToolResult,
  claudeNativeToolCalls,
  claudeNativeToolResults,
  nativeToolCall,
  nativeToolResult,
} from "./native-tools";
import {
  codexStoredTurns,
  RECOVERED_IMAGE_PLACEHOLDER,
  RECOVERED_QUESTION_TOOL,
  RECOVERED_SECRET_PLACEHOLDER,
  recoveredEvents,
  type StoredTool,
  type StoredTurn,
} from "./recovered-tools";

/** 2026-12-20 12:00 UTC. */
const AT = Date.UTC(2026, 11, 20, 12);
const NOW = AT + 1_000_000;

type Context = Parameters<typeof recoveredEvents>[1];
const recover = (turns: StoredTurn[], more: Partial<Context> = {}) =>
  recoveredEvents(turns, { provider: "codex", recorded: [], now: NOW, firstLiveAt: null, ...more });

const turn = (turnId: string, tools: StoredTool[], more: Partial<StoredTurn> = {}): StoredTurn => ({
  turnId,
  at: AT,
  running: false,
  tools,
  ...more,
});
const called = (
  id: string,
  at: number | null = null,
  name = "shell",
  input: unknown = { a: 1 },
) => ({
  item: nativeToolCall(id, name, input),
  at,
});
const returned = (
  id: string,
  at: number | null = null,
  output = `out ${id}`,
  name: string | undefined = "shell",
) => ({
  item: nativeToolResult(id, name, output, false),
  at,
});
const pair = (id: string, at: number | null = null) => [called(id, at), returned(id, at)];

/** A call and result of one of Bastion's tools, only the call saying whose it is. */
const own = (id: string, name: string, input: unknown, output = "ok"): StoredTool[] => {
  const dot = name.indexOf(".");
  const tool = { namespace: dot < 0 ? null : name.slice(0, dot), tool: name.slice(dot + 1) };
  return [{ ...called(id, null, name, input), own: tool }, returned(id, null, output, undefined)];
};

/** What a record holds, as `Registro.recorded` tells it. */
const held = (
  key: string,
  turnId: string | null,
  kind: RecordedEvent["kind"],
  more: Partial<RecordedEvent> = {},
): RecordedEvent => ({ key, turnId, kind, at: AT, provider: "codex", origin: "live", ...more });

const keys = (events: MemoryEventInput[]) => events.map(({ key }) => key);
const both = (turnId: string, ...ids: string[]) =>
  ids.flatMap((id) => [toolCallKey(turnId, id), toolResultKey(turnId, id)]);

// --- Codex ---------------------------------------------------------------------------------------

/*
 * What the real app servers gave back from `thread/read` after a restart, on a pretend model. Only
 * the folder and the length of the long output were changed.
 */
const stored = (id: string, startedAt: number, ...items: ThreadItem[]): TurnRecord =>
  ({ id, itemsView: "full", status: "completed", error: null, startedAt, items }) as TurnRecord;
const read = (...turns: TurnRecord[]) => codexStoredTurns({ id: "th", turns });

const MCP_0_144_1 = {
  type: "mcpToolCall",
  id: "exec-959ffdef",
  server: "corp",
  tool: "automations_list",
  status: "completed",
  arguments: { when: "x" },
  appContext: null,
  pluginId: null,
  result: {
    content: [{ type: "text", text: "ACCOUNTDATA dentist on Friday" }],
    structuredContent: null,
    _meta: null,
  },
  error: null,
  durationMs: 24,
};
const FILE_0_144_1 = {
  type: "fileChange",
  id: "exec-05477d25",
  changes: [{ path: "/ws/note.txt", kind: { type: "add" }, diff: "hello\n" }],
  status: "completed",
};
const SAID_0_144_1 = {
  type: "agentMessage",
  id: "item-6",
  text: "answer 6",
  phase: null,
  memoryCitation: null,
};
const COMMAND_0_160_0 = {
  type: "commandExecution",
  id: "exec-1428c67e",
  pluginId: null,
  scriptPath: null,
  command: "/bin/bash -lc 'echo NUMBER-2026-001; exit 3'",
  cwd: "/ws",
  processId: "23113",
  source: "unifiedExecStartup",
  status: "failed",
  commandActions: [{ type: "unknown", command: "echo NUMBER-2026-001; exit 3" }],
  aggregatedOutput: "NUMBER-2026-001\n",
  exitCode: 3,
  durationMs: 0,
};
const OWN_0_160_0 = {
  type: "dynamicToolCall",
  id: "exec-0a19a276",
  namespace: "openbot",
  tool: "lookup",
  arguments: { q: "abc" },
  status: "completed",
  contentItems: [{ type: "inputText", text: 'DYNRESULT for {"q":"abc"}' }],
  success: true,
  durationMs: 2,
};
const LONG_0_180_0 = {
  ...COMMAND_0_160_0,
  id: "exec-b148dfd9",
  command: "/bin/bash -lc 'seq 1 60000; echo TAILMARK'",
  status: "completed",
  aggregatedOutput:
    "6769\n6770\n\n... command output truncated for persistence ...\n545\n54546\nTAILMARK\n",
  exitCode: 0,
  startedAtMs: 1798214703900,
  completedAtMs: 1798214704020,
};
const OWN_0_180_0 = {
  ...OWN_0_160_0,
  id: "exec-2d0ce7d0",
  startedAtMs: 1798214704253,
  completedAtMs: 1798214704257,
};

describe("a stored Codex session", () => {
  it("of 0.144.1 gives MCP calls and file changes, dated by their turn", () => {
    const turns = read(
      stored("t1", 1798214697, MCP_0_144_1, SAID_0_144_1),
      stored("t2", 1798214698, FILE_0_144_1),
    );
    const base = { origin: "recovered", provider: "codex", visibility: "search" };
    const mcp = {
      ...base,
      at: 1798214697000,
      turnId: "t1",
      callId: "exec-959ffdef",
      tool: "corp.automations_list",
      meta: { native: true, approximateTime: true },
    };
    const file = {
      ...mcp,
      at: 1798214698000,
      turnId: "t2",
      callId: "exec-05477d25",
      tool: "file_change",
    };
    const call = { kind: "tool_call", actor: "agent" };
    const result = { kind: "tool_result", actor: "tool" };
    expect(recover(turns, { now: 1.8e12 })).toEqual([
      { ...mcp, ...call, key: "tc:t1:exec-959ffdef", text: '{"when":"x"}' },
      { ...mcp, ...result, key: "tr:t1:exec-959ffdef", text: "ACCOUNTDATA dentist on Friday" },
      {
        ...file,
        ...call,
        key: "tc:t2:exec-05477d25",
        text: expect.stringContaining("/ws/note.txt"),
      },
      { ...file, ...result, key: "tr:t2:exec-05477d25", text: "completed" },
    ]);
  });

  it("of 0.160.0 gives commands and Bastion's tools too", () => {
    const [turn] = read(stored("t1", 1798214700, COMMAND_0_160_0, OWN_0_160_0));
    expect(turn.tools.map(({ at, own }) => [at, own])).toEqual([
      [null, undefined],
      [null, undefined],
      [null, { namespace: "openbot", tool: "lookup" }],
      [null, { namespace: "openbot", tool: "lookup" }],
    ]);
    const events = recover([turn], { now: 1.8e12 });
    expect(events.map(({ tool, text, meta }) => [tool, text, meta])).toEqual([
      [
        "shell",
        expect.stringContaining("echo NUMBER-2026-001"),
        { native: true, approximateTime: true },
      ],
      [
        "shell",
        "NUMBER-2026-001\n\n[exit code 3]",
        { native: true, isError: true, approximateTime: true },
      ],
      ["openbot.lookup", '{"q":"abc"}', { approximateTime: true }],
      ["openbot.lookup", 'DYNRESULT for {"q":"abc"}', { approximateTime: true }],
    ]);
  });

  it("of 0.180.0 gives each its own time, and a long output as it was cut", () => {
    const events = recover(read(stored("t1", 1798214703, LONG_0_180_0, OWN_0_180_0)), {
      now: 1.8e12,
    });
    expect(events.map(({ at, meta }) => [at, meta])).toEqual([
      [1798214703900, { native: true }],
      [1798214704020, { native: true }],
      [1798214704253, undefined],
      [1798214704257, undefined],
    ]);
    expect(events[1].text).toBe(LONG_0_180_0.aggregatedOutput);
  });

  it("orders calls made at once by their times, as they were recorded live", () => {
    const at = (id: string, startedAtMs: number, completedAtMs: number) => ({
      ...COMMAND_0_160_0,
      id,
      startedAtMs,
      completedAtMs,
    });
    const events = recover(
      read(stored("t1", AT / 1_000, at("a", AT, AT + 90), at("b", AT + 1, AT + 20))),
    );
    expect(events.map(({ key, at }) => [key, at])).toEqual([
      ["tc:t1:a", AT],
      ["tc:t1:b", AT + 1],
      ["tr:t1:b", AT + 20],
      ["tr:t1:a", AT + 90],
    ]);
    // A clock put back in the middle never puts a result before its call.
    const back = recover(read(stored("t1", AT / 1_000, at("a", AT, AT - 90))));
    expect(back.map(({ key }) => key)).toEqual(["tc:t1:a", "tr:t1:a"]);
  });

  it("has no result for what was cut off, and tells the turn that runs", () => {
    const cut = [
      { ...COMMAND_0_160_0, status: "inProgress", aggregatedOutput: null, exitCode: null },
      { ...OWN_0_160_0, status: "inProgress", contentItems: null, success: null },
    ];
    const interrupted = { ...stored("t1", 1, ...cut), status: "interrupted" };
    const running = { ...stored("t2", 2, COMMAND_0_160_0), status: "inProgress" };
    const turns = read(interrupted, running);
    expect(
      turns.map(({ running, tools }) => [running, tools.map(({ item }) => item.type)]),
    ).toEqual([
      [false, ["toolCall", "toolCall"]],
      [true, ["toolCall", "toolResult"]],
    ]);
    expect(keys(recover(turns))).toEqual(["tc:t1:exec-1428c67e", "tc:t1:exec-0a19a276"]);
  });

  it("keeps no image, and does not trip on what is not a session", () => {
    const image = {
      ...OWN_0_160_0,
      success: false,
      contentItems: [
        { type: "inputText", text: "seen" },
        { type: "inputImage", imageUrl: `data:image/png;base64,${"iVBORw0K".repeat(20)}` },
      ],
    };
    const [, result] = recover(read(stored("t1", 5, image)));
    expect(result).toMatchObject({ text: "seen\n[image]", meta: { isError: true } });
    for (const thread of [null, {}, { turns: {} }, { turns: [null, 3, {}, { id: "" }] }]) {
      expect(codexStoredTurns(thread as never)).toEqual([]);
    }
    const odd = { id: "t1", items: [null, "x", {}, { type: "dynamicToolCall", id: "c" }] };
    expect(read(odd as never)).toEqual([{ turnId: "t1", at: null, running: false, tools: [] }]);
  });
});

// --- The rules -----------------------------------------------------------------------------------

describe("what is left out", () => {
  it("is a running turn, and memory and notebook tools however they are named", () => {
    const tools = [
      ...own("a", "bastion_memory.search", { query: "x" }),
      ...own("b", "bastion_notebook.note", { text: "x" }),
      called("c", null, "mcp__bastion_memory__open"),
      returned("c", null, "x", undefined),
      called("d", null, "bastion_notebook__list (bastion MCP Server)"),
      returned("d", null, "x"),
      ...own("e", "openbot.list_agents", {}),
    ];
    const turns = [turn("t1", pair("r"), { running: true }), turn("t2", tools)];
    expect(keys(recover(turns, { provider: "claude" }))).toEqual(both("t2", "e"));
  });

  it("is not a call whose subject is one of these tools", () => {
    const search = acpNativeToolCall({
      toolCallId: "a",
      title: "bastion_memory.search in src/",
      kind: "search",
    });
    expect(recover([turn("t1", [{ item: search, at: AT }])], { provider: "gemini" })).toHaveLength(
      1,
    );
  });

  it("is a result that nothing names: it could be an answer to a secret question", () => {
    expect(recover([turn("t1", [returned("a", AT, "x", "")])])).toEqual([]);
    // One that says its tool stays, also without its call.
    expect(keys(recover([turn("t1", [returned("a", AT)])]))).toEqual(["tr:t1:a"]);
  });

  it("is what the record holds already: recovering twice adds nothing", () => {
    const turns = [turn("t1", pair("a", AT)), turn("t2", [called("b"), returned("b")])];
    const first = recover(turns);
    expect(keys(first)).toEqual([...both("t1", "a"), ...both("t2", "b")]);
    expect(recover(turns)).toEqual(first);
    const recorded = first.map(({ key, kind, turnId }) =>
      held(key, turnId ?? null, kind, { origin: "recovered" }),
    );
    expect(recover(turns, { recorded })).toEqual([]);
    // A pass that was cut off goes on where it ended.
    expect(keys(recover(turns, { recorded: recorded.slice(0, 1) }))).toEqual(keys(first).slice(1));
    // The same turn told twice in one reading.
    expect(recover([...turns, turns[0]])).toEqual(first);
  });
});

describe("before the update", () => {
  it("ends at the first turn that live capture saw, whatever comes after it", () => {
    const turns = ["t1", "t2", "t3", "t4"].map((id) => turn(id, pair(`c-${id}`, AT)));
    const recorded = [
      held("msg:1", "t1", "message", { origin: "import" }),
      held("msg:2", "t2", "answer", { origin: "sweep" }),
      held("msg:3", "t3", "message"),
    ];
    expect(keys(recover(turns, { recorded }))).toEqual([
      ...both("t1", "c-t1"),
      ...both("t2", "c-t2"),
    ]);
  });

  it("leaves out live calls that a compaction of Claude's put in a turn nobody saw", () => {
    // The summary opens a turn of its own, and the rest of the live turn is in it.
    const turns = [
      turn("summary", [...pair("toolu_1", AT + 5), ...pair("toolu_2", AT + 6)]),
      turn("next", pair("toolu_3", AT + 9)),
    ];
    const recorded = [
      held("msg:live", "live", "message", { provider: "claude" }),
      held(toolCallKey("live", "toolu_1"), "live", "tool_call", { provider: "claude" }),
      held(toolResultKey("live", "toolu_2"), "live", "tool_result", { provider: "claude" }),
      held("msg:next", "next", "message", { provider: "claude" }),
    ];
    expect(recover(turns, { provider: "claude", recorded })).toEqual([]);
    // The same id on another provider is another call.
    const elsewhere = recorded.map((event) => ({ ...event, provider: "copilot" }));
    expect(keys(recover(turns, { provider: "claude", recorded: elsewhere }))).toEqual(
      both("summary", "toolu_1", "toolu_2"),
    );
  });

  it("ends at the first live entry when memory uses the system's clock", () => {
    const turns = [turn("t1", [...pair("a", AT), ...pair("b", AT + 1)])];
    expect(keys(recover(turns, { firstLiveAt: AT }))).toEqual(both("t1", "a"));
    expect(recover(turns, { firstLiveAt: null })).toHaveLength(4);
    // The time of the turn counts for a tool that has none.
    const late = [turn("t1", pair("a"), { at: AT + 1 })];
    expect(recover(late, { firstLiveAt: AT })).toEqual([]);
  });

  it("brings only the missing result of a sent message on Codex, whose ids are the live ones", () => {
    const turns = [turn("t1", own("c1", "openbot.send_message", { text: "oi" }, "sent"))];
    const recorded = [held(toolCallKey("t1", "c1"), "t1", "tool_call", { origin: "import" })];
    expect(keys(recover(turns, { recorded }))).toEqual([toolResultKey("t1", "c1")]);
  });

  it("brings no sent message twice where the ids differ, and all else of its turn", () => {
    const tools = [
      ...own("toolu_1", "openbot.send_message", { text: "oi" }, "sent"),
      ...own("toolu_2", "openbot.list_agents", {}),
      ...pair("toolu_3"),
    ];
    const recorded = [
      held(toolCallKey("t1", "random"), "t1", "tool_call", {
        origin: "import",
        provider: "claude",
      }),
    ];
    const events = recover([turn("t1", tools), turn("t2", tools)], {
      provider: "claude",
      recorded,
    });
    expect(keys(events)).toEqual([
      ...both("t1", "toolu_2", "toolu_3"),
      ...both("t2", "toolu_1", "toolu_2", "toolu_3"),
    ]);
  });
});

describe("the time", () => {
  const times = (events: MemoryEventInput[]) =>
    events.map(({ callId, at, meta }) => [callId, at - AT, meta?.approximateTime === true]);

  it("is the tool's, the turn's, its message's, that of an earlier turn, then of a later one", () => {
    const none = { at: null };
    const turns = [
      turn("t0", [called("later")], none),
      turn("t1", [called("own", AT + 1_500), called("turn")], { at: AT + 1_000 }),
      turn("t2", [called("message")], none),
      turn("t3", [called("earlier")], none),
    ];
    const recorded = [
      held(messageKey("b"), "t2", "message", { origin: "import", at: AT + 2_500 }),
      held(messageKey("a"), "t2", "message", { origin: "import", at: AT + 2_000 }),
      held("ans", "t3", "answer", { origin: "import", at: AT + 9_000 }),
    ];
    expect(times(recover(turns, { recorded }))).toEqual([
      ["later", 1_000, true],
      ["own", 1_500, false],
      // Its turn began earlier, but it comes after the one before it.
      ["turn", 1_500, true],
      ["message", 2_000, true],
      ["earlier", 2_000, true],
    ]);
  });

  it("is that of a message that names no turn: its key holds the id of the turn it opened", () => {
    // As a delivered message is recorded, on a provider that dates nothing (Gemini, Grok).
    const undated = (id: string) => turn(id, pair(`c-${id}`), { at: null });
    const message = (id: string, at: number, more: Partial<RecordedEvent> = {}) =>
      held(messageKey(id), null, "message", { origin: "import", provider: "gemini", at, ...more });
    const said = [
      message("d1", AT + 1_000),
      message("d2", AT + 2_000),
      // The key of a message only: an answer's says nothing of when its turn began.
      held("ans:d3", null, "answer", { origin: "import", provider: "gemini", at: AT + 9_000 }),
    ];
    const context = { provider: "gemini", recorded: said };
    expect(times(recover([undated("d1"), undated("d2")], context))).toEqual([
      ["c-d1", 1_000, true],
      ["c-d1", 1_000, true],
      ["c-d2", 2_000, true],
      ["c-d2", 2_000, true],
    ]);
    // Where the record lacks the message of every turn, nothing dates a tool.
    expect(recover([undated("d3")], context)).toEqual([]);
    // A live one tells that live capture saw the turn.
    const seen = [said[0], message("d2", AT + 2_000, { origin: "live" })];
    expect(keys(recover([undated("d1"), undated("d2")], { ...context, recorded: seen }))).toEqual(
      both("d1", "c-d1"),
    );
    // On Codex a turn has another id than its message: a record with one gives what it gave.
    const codex = [message("d1", AT + 1_000, { provider: "codex", origin: "live" })];
    expect(recover([undated("t1")], { recorded: codex })).toEqual([]);
    const dated = [turn("t1", [...pair("a", AT + 5), ...pair("b")])];
    expect(recover(dated, { recorded: codex })).toEqual(recover(dated));
    expect(times(recover(dated, { recorded: codex }))).toEqual([
      ["a", 5, false],
      ["a", 5, false],
      ["b", 5, true],
      ["b", 5, true],
    ]);
  });

  it("is none when no turn has one: nothing is invented", () => {
    expect(recover([turn("t1", pair("a"), { at: null })])).toEqual([]);
    expect(recover([turn("t1", pair("a", Number.NaN), { at: 0 })])).toEqual([]);
  });

  it("of a later turn never leaves an entry out, and is not after the first live one", () => {
    // Without times, the first one known may be that of the first turn live capture saw.
    const turns = [turn("t1", pair("a"), { at: null }), turn("t2", pair("b"), { at: null })];
    const recorded = [held("msg:2", "t2", "message", { at: AT + 50 })];
    expect(times(recover(turns, { recorded, firstLiveAt: AT }))).toEqual([
      ["a", 0, true],
      ["a", 0, true],
    ]);
  });

  it("in the future is brought back to now, and does not go back inside a turn", () => {
    const tools = [called("a", NOW + 5), called("b", NOW - 5), called("c", NOW + 9)];
    const events = recover([turn("t1", tools), turn("t2", pair("d", AT))]);
    expect(events.map(({ at, meta }) => [at, meta?.approximateTime])).toEqual([
      [NOW, true],
      [NOW, true],
      [NOW, true],
      // Another turn begins again.
      [AT, undefined],
      [AT, undefined],
    ]);
  });
});

describe("a question to the person", () => {
  const asked = (input: unknown, name = "AskUserQuestion") =>
    recover([turn("t1", [called("q", AT, name, input), returned("q", AT, "4711", undefined)])], {
      provider: "claude",
    });
  const question = { question: "Which?", header: "Pick", options: [{ label: "A" }] };

  it("is recorded as Bastion's, with its answer when it can be read and is not secret", () => {
    const [call, answer] = asked({ questions: [question], answers: { "Which?": "4711" } });
    expect(call).toMatchObject({ tool: "ask_user", kind: "tool_call", actor: "agent" });
    expect(call.meta).toBeUndefined();
    expect(JSON.parse(call.text)).toEqual({ questions: [question] });
    expect(answer).toMatchObject({ tool: "ask_user", text: "4711" });
    // The one question of Copilot and ACP.
    const [one, said] = asked({ question: "Which?", choices: ["A", "B"] }, "ask_user");
    expect(JSON.parse(one.text).questions).toEqual([
      {
        header: "Question",
        question: "Which?",
        options: [
          { label: "A", description: "" },
          { label: "B", description: "" },
        ],
      },
    ]);
    expect(said.text).toBe("4711");
  });

  it.each([
    ["one marked secret", { questions: [question, { ...question, isSecret: true }] }],
    ["one marked in another way", { question: "PIN?", secret: "yes" }],
    ["one that cannot be read", { questions: [question, { header: "PIN" }], answers: ["4711"] }],
    ["none", { questions: [] }],
    ["no list", { questions: "PIN?" }],
    ["a text that is no JSON", "PIN?"],
    ["nothing", null],
  ])("with %s keeps no answer", (_, input) => {
    const [call, answer] = asked(input);
    expect(answer.text).toBe("[secret]");
    expect(call.text).not.toContain("4711");
  });

  it("keeps no answer whose call was not seen, or whose call is only described", () => {
    const alone = {
      ...returned("q", AT, "4711", undefined),
      own: { namespace: null, tool: "ask_user" },
    };
    expect(recover([turn("t1", [alone])])).toMatchObject([{ tool: "ask_user", text: "[secret]" }]);
    const state = {
      toolCallId: "q",
      title: "ask_user: PIN?",
      status: "completed",
      rawOutput: "4711",
    };
    const items = [acpNativeToolCall(state), acpNativeToolResult(state)];
    const events = recover(
      [
        turn(
          "t1",
          items.flatMap((item) => (item ? [{ item, at: AT }] : [])),
        ),
      ],
      { provider: "grok" },
    );
    expect(events.map(({ tool }) => tool)).toEqual(["ask_user", "ask_user"]);
    expect(events[1].text).toBe("[secret]");
  });
});

describe("the module", () => {
  it("says the same as live capture where it repeats a constant", () => {
    expect(RECOVERED_IMAGE_PLACEHOLDER).toBe(MEMORY_IMAGE_PLACEHOLDER);
    expect(RECOVERED_SECRET_PLACEHOLDER).toBe(MEMORY_SECRET_PLACEHOLDER);
    expect(RECOVERED_QUESTION_TOOL).toBe(MEMORY_PROMPT_TOOL);
  });

  it("does not load node:sqlite, directly or through what it imports", async () => {
    const seen = new Set<string>();
    const visit = async (name: string): Promise<void> => {
      if (seen.has(name)) return;
      seen.add(name);
      const source = await readFile(join(import.meta.dirname, `${name}.ts`), "utf8");
      expect(source, name).not.toMatch(/^import (?!type).*"node:sqlite"/m);
      // An import of types only is not there when it runs.
      for (const [, from] of source.matchAll(/^import (?!type)[^;]*? from "\.\/([\w-]+)";/gm)) {
        await visit(from);
      }
    };
    await visit("recovered-tools");
    expect(seen.has("native-tools")).toBe(true);
    expect(seen.has("registro")).toBe(false);
  });

  it("takes what the Claude converters give", () => {
    const message = (type: string, content: unknown[]) => ({
      type,
      parent_tool_use_id: null,
      message: { content },
    });
    const input = { command: "cat x" };
    const [call] = claudeNativeToolCalls(
      message("assistant", [{ type: "tool_use", id: "toolu_1", name: "Bash", input }]),
    );
    const [result] = claudeNativeToolResults(
      message("user", [{ type: "tool_result", tool_use_id: "toolu_1", content: "OLDNUMBER-7" }]),
    );
    const events = recover(
      [
        turn("uuid", [
          { item: call, at: AT },
          { item: result, at: AT + 1 },
        ]),
      ],
      { provider: "claude" },
    );
    expect(events.map(({ tool, text, meta }) => [tool, text, meta])).toEqual([
      ["Bash", '{"command":"cat x"}', { native: true }],
      ["Bash", "OLDNUMBER-7", { native: true }],
    ]);
  });
});
