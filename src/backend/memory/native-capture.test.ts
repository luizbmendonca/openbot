// @vitest-environment node

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CapturedNativeTool, NativeToolCapture, WAITING_LENGTH } from "./native-capture";
import { type AcpToolCallState, acpNativeToolCall } from "./native-tools";

/** The rules of the comparison by themselves; what a service records is tested with the service. */

const GRACE_MS = 1_000;
const PASSAGE =
  "O prazo de entrega da proposta comercial termina na sexta-feira e o envelope deve ser lacrado e assinado pelo representante legal.";
/** As a memory search answers: a header, a line for each entry, the last one cut nowhere. */
const ANSWER = [
  'Memory search for "envelope" (all types): 2 matches, most relevant first.',
  "Times are local: America/Sao_Paulo (UTC-03:00). Now: 2026-12-19 14:23 Saturday.",
  '#4 [2026-12-19 14:20 Sat] person: O "envelope" da proposta 4 & o recibo <com fita> são do representante.',
  `#2 [2026-12-19 14:10 Sat] person: ${PASSAGE}`,
].join("\n");

let written: CapturedNativeTool[];
let capture: NativeToolCapture;

beforeEach(() => {
  vi.useFakeTimers();
  written = [];
  capture = new NativeToolCapture({
    write: (_botId, captured) => written.push(captured),
    failed: (_botId, error) => {
      throw error;
    },
    graceMs: GRACE_MS,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

const on = (provider: string) => ({
  call: (id: string, name: string, input: unknown) =>
    capture.items("chief", "t", [{ type: "toolCall", id, name, input }], { at: 1, provider }),
  result: (callId: string, output: string) =>
    capture.items(
      "chief",
      "t",
      [{ type: "toolResult", id: `${callId}:result`, callId, output, isError: false }],
      { at: 2, provider },
    ),
});
const acp = on("gemini");
/** A call of which the ACP agent says no arguments, as the adapter tells of it. */
const described = (toolCallId: string, state: Omit<AcpToolCallState, "toolCallId" | "rawInput">) =>
  capture.items("chief", "t", [acpNativeToolCall({ toolCallId, ...state })], {
    at: 1,
    provider: "gemini",
  });

const asked = (args: unknown = { query: "envelope" }) =>
  capture.ownCalled("chief", {
    turnId: "t",
    callId: "own",
    namespace: "bastion_memory",
    tool: "search",
    arguments: args,
    memory: true,
  });
const answered = (answer = ANSWER) => capture.ownAnswered("chief", "t", "own", answer);
const end = () => capture.turnEnded("chief", "t");
const seen = () => written.map(({ item, visibility }) => [item.type, visibility]);

const NATIVE = [
  ["toolCall", "search"],
  ["toolResult", "search"],
];
const COPY = [
  ["toolCall", "trace"],
  ["toolResult", "trace"],
];

describe("what is a copy of a memory answer", () => {
  it("is not a file that quotes it, though the agent does not say what it read", () => {
    asked();
    answered();
    described("n", { title: "notas.md", kind: "read" });
    acp.result("n", `${"novo ".repeat(400)}\n${PASSAGE}\nfim`);
    end();
    expect(seen()).toEqual(NATIVE);
  });

  it("needs at least half of the result to be the answer, also a whole one", () => {
    const letters = (text: string) => text.replace(/[^\p{L}\p{N}]+/gu, "").length;
    asked();
    answered();
    for (const [id, around] of [
      ["half", letters(ANSWER)],
      ["less", letters(ANSWER) + 1],
    ] as const) {
      acp.call(id, "Shell", { command: "cat saida.log" });
      acp.result(id, `${"x".repeat(around)}\n${ANSWER}`);
    }
    end();
    expect(
      written.filter(({ item }) => item.type === "toolResult").map((event) => event.visibility),
    ).toEqual(["trace", "search"]);
  });

  it.each([
    ["as HTML", (text: string) => text],
    ["as HTML twice", (text: string) => text.replaceAll("&", "&amp;")],
    ["as HTML inside JSON", (text: string) => JSON.stringify({ output: text })],
  ])("is the answer escaped %s", (_case, wrap) => {
    // Something to escape near its end as well as near its start.
    const answer = `${ANSWER}\n#1 [2026-12-19 14:00 Sat] person: O "lote" 7 & o <recibo> "azul".`;
    const escaped = answer
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
    acp.call("n", "Working", { q: "envelope", n: 1 });
    asked();
    answered(answer);
    acp.result("n", wrap(escaped));
    end();
    // The call says something else than Bastion's: only its result is known to be the answer.
    expect(seen()).toEqual([
      ["toolCall", "search"],
      ["toolResult", "trace"],
    ]);
  });

  it("is not looked for in a result far larger than the answer", () => {
    asked();
    answered();
    described("n", { title: "Working" });
    // Nothing but white space around it: compared, it would be the very same text.
    acp.result("n", `${" ".repeat(ANSWER.length * 8 + 1_000)}${ANSWER}`);
    end();
    expect(seen()).toEqual(NATIVE);
  });
});

describe("the name of the memory tools", () => {
  it.each([
    "bastion_memory__search",
    "Calling bastion_memory.open ...",
    "mcp_bastion_bastion_memory__timeline-1765",
    "bastion-memory: search",
    "bastion_memory",
  ])("hides a call that is called %s", (name) => {
    acp.call("n", name, null);
    acp.result("n", "anything");
    expect(seen()).toEqual(COPY);
  });

  it("is read in the title beside a name", () => {
    described("n", { name: "use_tool", title: "bastion_memory__search", kind: "other" });
    acp.result("n", "anything");
    expect(seen()).toEqual(COPY);
  });

  it.each([
    ["Read", { file_path: "/home/me/notes/bastion_memory.md" }],
    ["Grep", { pattern: "bastion_memory__search" }],
    ["bastion_memory.md", { title: "bastion_memory.md", kind: "read" }],
    ["Read docs/bastion_memory_search.md", null],
    ["Read ~/bastion_memory/notes.md", null],
  ])("does not hide the reading of what is called so: %s %j", (name, input) => {
    acp.call("n", name, input);
    acp.result("n", "the content of the person's own file");
    end();
    expect(seen()).toEqual(NATIVE);
  });

  it.each([
    "mcp__bastion_memory__timeline",
    "mcp_bastion-app_bastion_memory__open",
    "mcp_bastion_memory_open",
    "@bastion_memory/search",
    "search (bastion_memory MCP Server)",
    'Tool: bastion_memory.search({"query":"x"})',
    "bastion_memory - search (MCP)",
  ])("hides a call that is called %s, of no kind or another", (title) => {
    for (const kind of [undefined, "other"]) {
      const toolCallId = `n-${kind}`;
      capture.items("chief", "t", [acpNativeToolCall({ toolCallId, title, kind })], {
        at: 1,
        provider: "gemini",
      });
      acp.result(toolCallId, "anything");
    }
    expect(seen()).toEqual([...COPY, ...COPY]);
  });

  /** A call as the ACP adapter tells of it, and its result. */
  const shown = (state: Omit<AcpToolCallState, "toolCallId">, output = "a real output") => {
    const call = acpNativeToolCall({ toolCallId: "n", ...state });
    capture.items("chief", "t", [call], { at: 1, provider: "gemini" });
    acp.result("n", output);
    end();
  };

  it.each([
    "grep -rn bastion_memory src/",
    'rg "bastion_memory" docs',
    "sqlite3 bastion_memory 'select 1'",
    "psql -d bastion_memory",
    "grep -rn bastion_memory.search src/",
    "cat mcp__bastion_memory__search",
    "Read bastion_memory__notes.md",
    "bastion_memory.md",
  ])("is not in the title of a call of a kind: %s", (title) => {
    shown({ title, kind: "execute" });
    expect(seen()).toEqual(NATIVE);
    written = [];
    capture.forget("chief");
    shown({ title, kind: "execute", rawInput: { command: title } });
    expect(seen()).toEqual(NATIVE);
  });

  const LONG =
    "grep -rn --include='*.ts' --exclude-dir=node_modules bastion_memory.search src/backend src/main scripts";
  it.each([
    ["over 80 characters", LONG],
    ["on two lines", "cd src\ngrep -rn bastion_memory__search ."],
    ["with a double space", "grep -rn  bastion_memory.search src/"],
    ["ending in a line break", "grep -rn bastion_memory__open src\n"],
    [
      "over 80 characters, the bare word first",
      `bastion_memory ${"notes of the folder ".repeat(5)}`,
    ],
  ])("is not in the title of a call of a kind that gives no arguments, %s", (_case, title) => {
    shown({ title, kind: "execute" });
    expect(seen()).toEqual(NATIVE);
  });

  it.each(["bastion_memory.search", "mcp__bastion_memory__search", "bastion_memory__search"])(
    "is in the programmatic name of a call of a kind, whatever its title: %s",
    (name) => {
      for (const more of [
        {},
        { title: "Look" },
        { title: name },
        { title: name, rawInput: { query: "x" } },
      ]) {
        written = [];
        capture.forget("chief");
        shown({ name, kind: "search", ...more });
        expect([more, seen()]).toEqual([more, COPY]);
      }
    },
  );

  it("is not in such a title either when the agent searched its memory in the turn", () => {
    asked();
    shown({ title: "grep -rn bastion_memory__search src/", kind: "execute" });
    answered();
    expect(seen()).toEqual(NATIVE);
  });

  it("is not a bare mention in the title of a call of no kind", () => {
    shown({ title: "grep -rn bastion_memory src/" });
    expect(seen()).toEqual(NATIVE);
  });

  it("still leaves out of search what a call titled so, of a kind, shows of a memory answer", () => {
    asked();
    answered();
    shown({ title: "bastion_memory__search", kind: "search" }, ANSWER);
    expect(written.at(-1)?.visibility).toBe("trace");
  });

  it.each([
    "my_bastion_memory",
    "mcp__my_bastion_memory__search",
    "mcp__bastion_memory_tools__run",
    "my-bastion_memory.search",
    "bastion_memory_notes.search",
  ])("is not a longer one that holds it: %s", (name) => {
    for (const provider of ["codex", "claude", "copilot", "gemini"]) {
      written = [];
      capture.forget("chief");
      // Also beside a call to the memory given the same.
      asked({ query: "x" });
      answered();
      on(provider).call("n", name, { q: 1 });
      on(provider).result("n", "a real output");
      end();
      expect(seen()).toEqual(NATIVE);
    }
  });

  it.each(["codex", "claude", "copilot", "gemini"])(
    "is not in the arguments, also when they are fields the ACP adapter writes itself, on %s",
    (provider) => {
      const title = "bastion_memory.search finds nothing after midnight";
      for (const input of [
        { title },
        { title, kind: "other" },
        { title: "bastion_memory__search", locations: ["src"] },
        { kind: "bastion_memory" },
      ]) {
        written = [];
        capture.forget("chief");
        on(provider).call("n", "tracker.create_issue", input);
        on(provider).result("n", "Created ISSUE-4711");
        end();
        expect([input, seen()]).toEqual([input, NATIVE]);
      }
    },
  );

  it("is not in the arguments an ACP agent gives, whatever they are called", () => {
    const rawInput = { title: "bastion_memory.search finds nothing after midnight" };
    for (const state of [
      { name: "create_issue", kind: "edit" },
      { name: "create_issue", title: "create_issue" },
      { title: "Create an issue" },
      { title: "Create an issue", kind: "other" },
    ]) {
      written = [];
      capture.forget("chief");
      shown({ ...state, rawInput }, "Created ISSUE-4711");
      expect([state, seen()]).toEqual([state, NATIVE]);
    }
  });

  it("is not needed for a tool that calls the others: its arguments are Bastion's", () => {
    acp.call("n", "use_tool", {
      tool_name: "bastion_memory__search",
      tool_input: { query: "envelope" },
    });
    asked();
    end();
    expect(seen()).toEqual([["toolCall", "trace"]]);
  });
});

describe("the name of another of Bastion's tools", () => {
  // Too short to prove anything without the name.
  const SHORT = "Delivered.";
  const told = (state: Omit<AcpToolCallState, "toolCallId">) => {
    capture.ownCalled("chief", {
      turnId: "t",
      callId: "own",
      namespace: "openbot",
      tool: "send_message",
      arguments: { to: "ana" },
      memory: false,
    });
    answered(SHORT);
    capture.items("chief", "t", [acpNativeToolCall({ toolCallId: "n", ...state })], {
      at: 1,
      provider: "gemini",
    });
    acp.result("n", SHORT);
    end();
  };

  it.each([undefined, "other", "edit"])(
    "tells its call shown again under its programmatic name, of kind %s",
    (kind) => {
      for (const title of [undefined, "Send a message", "openbot__send_message"]) {
        written = [];
        capture.forget("chief");
        told({ name: "openbot__send_message", title, kind });
        expect([title, seen()]).toEqual([title, []]);
      }
    },
  );

  it("is not in the title of a call of a kind: that call did happen", () => {
    const title = "grep -h openbot__send_message notes.log";
    for (const rawInput of [undefined, { command: title }]) {
      written = [];
      capture.forget("chief");
      told({ title, kind: "execute", rawInput });
      expect(seen()).toEqual(NATIVE);
    }
    // Without a kind the title may be the tool's name.
    written = [];
    capture.forget("chief");
    told({ title });
    expect(seen()).toEqual([]);
  });
});

describe("what waits", () => {
  it("is a result as long as the Bastion call it may be a copy of is not answered", () => {
    described("n", { title: "Working" });
    asked();
    acp.result("n", ANSWER);
    vi.advanceTimersByTime(GRACE_MS * 5);
    expect(seen()).toEqual([]);
    answered();
    expect(seen()).toEqual(COPY);
  });

  it("is a call that says what it was given for a moment, not until its result", () => {
    acp.call("n", "Working", { query: "envelope" });
    vi.advanceTimersByTime(GRACE_MS - 1);
    expect(seen()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(seen()).toEqual([["toolCall", "search"]]);
    // Bastion got the call later than that: what it answered is still known.
    asked();
    answered();
    acp.result("n", ANSWER);
    expect(seen()).toEqual([
      ["toolCall", "search"],
      ["toolResult", "trace"],
    ]);
  });

  it("is until its result a call that does not say what it was given, by the adapter or empty", () => {
    described("described", { title: "Create an issue" });
    acp.call("none", "create_issue", null);
    acp.call("text", "create_issue", "");
    acp.call("empty", "create_issue", {});
    // Given a title, and nothing else: that is what it was given.
    acp.call("given", "create_issue", { title: "The gate does not open" });
    vi.advanceTimersByTime(GRACE_MS);
    expect(written.map(({ item }) => item.id)).toEqual(["given"]);
    end();
    expect(written).toHaveLength(5);
  });

  it("is bounded in size: the oldest is recorded as native, a copy still waits", () => {
    described("copy", { title: "Working" });
    asked();
    acp.result("copy", ANSWER);
    const part = "x".repeat(WAITING_LENGTH / 2);
    described("n-1", { title: "Reading" });
    acp.result("n-1", part);
    described("n-2", { title: "Reading" });
    expect(seen()).toEqual([]);
    acp.result("n-2", `${part}y`);
    expect(seen()).toEqual(NATIVE);
    expect(written.map(({ item }) => item.id)).toEqual(["n-1", "n-1:result"]);
    // There is room again.
    described("n-3", { title: "Reading" });
    acp.result("n-3", "z".repeat(WAITING_LENGTH / 4));
    expect(written).toHaveLength(2);
    answered();
    expect(seen().slice(2, 4)).toEqual(COPY);
    end();
    expect(written).toHaveLength(8);
  });

  it("goes in the order of the turn beyond that size, and nothing is lost", () => {
    asked();
    const ids = [0, 1, 2, 3, 4, 5].flatMap((index) => [`n-${index}`, `n-${index}:result`]);
    for (let index = 0; index < 6; index += 1) {
      described(`n-${index}`, { title: "Reading" });
      acp.result(`n-${index}`, String(index).repeat(900_000 + index * 1_000));
    }
    expect(written.map(({ item }) => item.id)).toEqual(ids.slice(0, 4));
    end();
    expect(written.map(({ item }) => item.id)).toEqual(ids);
    expect(new Set(written.map(({ visibility }) => visibility))).toEqual(new Set(["search"]));
  });

  it("goes in the order of the turn also when all of it is small enough to be a copy", () => {
    asked();
    const count = Math.ceil(WAITING_LENGTH / 150_000) + 2;
    const ids = Array.from({ length: count }, (_, index) => [`s-${index}`, `s-${index}:result`]);
    for (const [id = ""] of ids) {
      described(id, { title: "Reading" });
      acp.result(id, "s".repeat(150_000));
    }
    expect(written.map(({ item }) => item.id)).toEqual(ids.slice(0, 3).flat());
    end();
    expect(written.map(({ item }) => item.id)).toEqual(ids.flat());
  });

  it("is bounded in the size of the arguments too", () => {
    acp.call("n", "Write", { path: "a.txt", content: ["x".repeat(WAITING_LENGTH)] });
    expect(seen()).toEqual([["toolCall", "search"]]);
  });
});

describe("what is kept of a recorded call", () => {
  setFlagsFromString("--expose-gc");
  const collect = runInNewContext("gc") as () => void;

  /** Whether the arguments of a call are still in memory after `play`. */
  async function kept(provider: string, content: string, play: () => void): Promise<boolean> {
    vi.useRealTimers();
    const told = () => {
      const input = { path: "a.txt", content };
      on(provider).call("n", "Write", input);
      return new WeakRef(input);
    };
    const input = told();
    play();
    written.length = 0;
    // A WeakRef holds what it refers to until the running job is over.
    await new Promise((resolve) => setImmediate(resolve));
    collect();
    return input.deref() !== undefined;
  }

  it.each(["codex", "claude", "copilot", "gemini"])(
    "is not its long arguments, on %s",
    async (provider) => {
      expect(await kept(provider, "y".repeat(100_000), end)).toBe(false);
    },
  );

  it("is that it says what it was given, also once its long arguments are let go", () => {
    acp.call("n", "Reading", { path: "a.txt", content: "y".repeat(5_000) });
    vi.advanceTimersByTime(GRACE_MS);
    expect(seen()).toEqual([["toolCall", "search"]]);
    // Bastion's own call falls between the two, with the same short answer.
    asked();
    answered("Done.");
    acp.result("n", "Done.");
    end();
    expect(seen()).toEqual(NATIVE);
  });

  it("is its short arguments, until its result came", async () => {
    expect(await kept("gemini", "y", end)).toBe(true);
    expect(
      await kept("claude", "y", () => {
        on("claude").result("n", "ok");
        end();
      }),
    ).toBe(false);
  });
});

describe("the kind of an ACP call", () => {
  it("goes with it, said beside its input or in the description that stands for the input", () => {
    capture.items(
      "chief",
      "t",
      [{ type: "toolCall", id: "a", name: "Shell", input: { command: "x" }, kind: "execute" }],
      { at: 1, provider: "gemini" },
    );
    described("b", { title: "Reading notes", kind: "read" });
    // An argument that is called "kind" is no kind.
    acp.call("c", "Search", { kind: "fetch" });
    end();
    expect(written.map(({ name, kind }) => [name, kind])).toEqual([
      ["Shell", "execute"],
      ["Reading notes", "read"],
      ["Search", undefined],
    ]);
    // Only the second was recorded by what the adapter wrote of it.
    expect(written.map(({ described }) => described)).toEqual([undefined, true, undefined]);
  });

  it("goes with a tool that has a name of its own, whatever its arguments are called", () => {
    capture.items(
      "chief",
      "t",
      [
        acpNativeToolCall({
          toolCallId: "a",
          name: "create_ticket",
          title: "Create a ticket",
          kind: "edit",
          rawInput: { title: "Broken door", kind: "read" },
        }),
      ],
      { at: 1, provider: "gemini" },
    );
    described("b", { name: "read_file", title: "notes.md", kind: "read" });
    end();
    expect(written.map(({ name, kind, described: how }) => [name, kind, how])).toEqual([
      ["create_ticket", "edit", undefined],
      ["read_file", "read", true],
    ]);
  });
});

describe("the notebook's name in a call of an ACP agent", () => {
  it.each([
    { name: "bastion_notebook__note", kind: "other" },
    { name: "mcp_bastion_bastion_notebook__replace" },
    { title: "bastion_notebook__note", kind: "other" },
    { title: "note (bastion_notebook MCP Server)" },
  ])("leaves the call out, which is recorded where Bastion answers it: %o", (state) => {
    described("n", state);
    acp.result("n", "Noted: n1 decision, since 2026-12-24: The ceiling is R$ 35 mil.");
    end();
    expect(written).toEqual([]);
  });

  it.each([
    { title: "grep -rn bastion_notebook__note src/", kind: "execute" },
    { title: "bastion_notebook.md" },
    { name: "my_bastion_notebook__note" },
  ])("is not in a call that is about something called so: %o", (state) => {
    described("n", state);
    acp.result("n", "found");
    end();
    expect(seen()).toEqual(NATIVE);
  });
});
