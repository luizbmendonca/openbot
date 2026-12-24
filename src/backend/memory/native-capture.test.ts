// @vitest-environment node

import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CapturedNativeTool, NativeToolCapture, WAITING_LENGTH } from "./native-capture";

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
    acp.call("n", "notas.md", { title: "notas.md", kind: "read" });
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
    acp.call("n", "Working", { title: "Working" });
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
    acp.call("n", "use_tool", { title: "bastion_memory__search", kind: "other" });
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

describe("what waits", () => {
  it("is a result as long as the Bastion call it may be a copy of is not answered", () => {
    acp.call("n", "Working", { title: "Working" });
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

  it("is bounded in size: the largest is recorded as native, a copy still waits", () => {
    acp.call("copy", "Working", { title: "Working" });
    asked();
    acp.result("copy", ANSWER);
    const part = "x".repeat(WAITING_LENGTH / 2);
    acp.call("n-1", "Reading", { title: "Reading" });
    acp.result("n-1", part);
    acp.call("n-2", "Reading", { title: "Reading" });
    expect(seen()).toEqual([]);
    acp.result("n-2", `${part}y`);
    expect(seen()).toEqual(NATIVE);
    expect(written.map(({ item }) => item.id)).toEqual(["n-2", "n-2:result"]);
    // There is room again.
    acp.call("n-3", "Reading", { title: "Reading" });
    acp.result("n-3", "z".repeat(WAITING_LENGTH / 4));
    expect(written).toHaveLength(2);
    answered();
    expect(seen().slice(2, 4)).toEqual(COPY);
    end();
    expect(written).toHaveLength(8);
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
