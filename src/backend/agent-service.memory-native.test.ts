// @vitest-environment node

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MEMORY_UNAVAILABLE_CODE } from "./memory/agent-memory";
import type { MemoryEvent } from "./memory/events";
import { NATIVE_TOOL_GRACE_MS } from "./memory/native-capture";
import { nativeToolCall, nativeToolResult } from "./memory/native-tools";
import { toolCallChanged, toolCallStarted, toolCallText } from "./testing/acp-agent-fake";
import { waitFor } from "./testing/agent-service-fakes";
import { copilotToolComplete, copilotToolStart } from "./testing/copilot-sdk-fake";
import {
  attachHelpers,
  type Bastion,
  lookupLines,
  MemoryBench,
  runWorkflowStep,
} from "./testing/memory-bench";
import {
  MEMORY_PROVIDERS,
  type ScriptedCall,
  type ScriptedTelling,
} from "./testing/memory-providers";
import { runningTurn, screenAtRest } from "./testing/screen";

/**
 * What a provider's own tools were asked and returned, recorded by a real AgentService over the
 * four provider fakes: once, in full, searchable, and never as a copy of one of Bastion's tools.
 */

const PROTOCOL = "2026/001.234-5";

let bench: MemoryBench;

beforeEach(async () => {
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
});

const search = (query: string): ScriptedCall => ({ tool: "search", arguments: { query } });
const listAgents: ScriptedCall = { namespace: "openbot", tool: "list_agents", arguments: {} };

const tools = (events: MemoryEvent[]) =>
  events.filter((event) => event.kind === "tool_call" || event.kind === "tool_result");
const searchable = (events: MemoryEvent[]) =>
  tools(events).filter((event) => event.visibility === "search");
const brief = (events: MemoryEvent[]) => events.map((event) => [event.kind, event.tool]);

async function recordAfterStop(bastion: Bastion, botId = "chief"): Promise<MemoryEvent[]> {
  await bastion.agents.stop();
  return bench.record(botId);
}

/** The errors shown, without the notices of the fake ACP agent about its session. */
const memoryErrors = (bastion: Bastion) =>
  bastion.errors().filter((code) => code !== "agent_warning");

/** The conversation without what differs from one run to another. */
const said = (bastion: Bastion) =>
  bastion.shown("chief")?.messages.map(({ author, text, status, itemType }) => ({
    author,
    text,
    status,
    itemType,
  }));

describe.sequential("AgentService native tools in memory", () => {
  describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
    it("records a native call and its full result as two linked events, found by a later search", async () => {
      const provider = await bench.provider(name);
      const { native } = provider;
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      const output = `${"linha do edital\n".repeat(20_000).slice(0, 299_987)}\nFIM DA SAÍDA`;
      const command = `cat edital.txt # ${"x".repeat(5_000)}`;
      await bastion.turn("chief", "Read it", {
        calls: [
          native.called("n-1", command),
          native.returned("n-1", command, output),
          native.called("n-2", "grep protocolo edital.txt"),
          native.returned("n-2", "grep protocolo edital.txt", `Licitação ${PROTOCOL}`),
        ],
        answer: "Read.",
      });
      await bastion.turn("chief", "Which protocol?", { calls: [search("licitacao")] });
      const found = (await provider.answers()).at(-1)?.text;
      expect(found).toContain(`tool ${native.shell} result`);
      expect(found).toContain(PROTOCOL);

      const record = await recordAfterStop(bastion);
      const [call, result, ...rest] = searchable(record);
      expect(brief(rest)).toEqual([
        ["tool_call", native.shell],
        ["tool_result", native.shell],
      ]);
      expect(call).toMatchObject({
        kind: "tool_call",
        actor: "agent",
        tool: native.shell,
        provider: provider.provider,
        callId: "n-1",
        key: `tc:${call?.turnId}:n-1`,
      });
      expect(JSON.parse(call?.text ?? "")).toEqual({ command });
      expect(result).toMatchObject({
        kind: "tool_result",
        actor: "tool",
        tool: native.shell,
        provider: provider.provider,
        callId: "n-1",
        turnId: call?.turnId,
        key: `tr:${call?.turnId}:n-1`,
        meta: { native: true },
      });
      expect(output).toHaveLength(300_000);
      expect(result?.text).toBe(output);
      // The tools stand before the answer they led to.
      const answer = record.findIndex((event) => event.text === "Read.");
      expect(answer).toBeGreaterThan(record.findIndex((event) => event.callId === "n-2"));
      expect(memoryErrors(bastion)).toEqual([]);
    });

    it("keeps a file searchable that quotes what a search of the same turn found", async () => {
      const provider = await bench.provider(name);
      const { native } = provider;
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      const passage =
        "O prazo de entrega da proposta termina na sexta-feira e o envelope deve ser lacrado e assinado pelo representante legal.";
      await bastion.turn("chief", passage);
      // Small enough to be compared with the answer, and most of it is not in there.
      const file = `# Notas\n${"Linha comum do arquivo.\n".repeat(40)}Código ZEBRAQUARTZO\n${passage}\nfim`;
      await bastion.turn("chief", "Check the deadline", {
        calls: [
          search("envelope lacrado"),
          native.called("n-1", "cat notas.md"),
          native.returned("n-1", "cat notas.md", file),
        ],
      });
      await bastion.turn("chief", "What was the code?", { calls: [search("zebraquartzo")] });
      const [first, second] = await provider.answers();
      expect(first?.text).toContain(passage);
      expect(second?.text).toContain("ZEBRAQUARTZO");
      expect(second?.text).toContain(`tool ${native.shell} result`);
      const record = searchable(await recordAfterStop(bastion));
      expect(brief(record)).toEqual([
        ["tool_call", native.shell],
        ["tool_result", native.shell],
      ]);
      expect(record[1]?.text).toBe(file);
    });

    it("keeps a call searchable that was given a file called like the memory tools", async () => {
      const provider = await bench.provider(name);
      const { native } = provider;
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      const file = "notes/bastion_memory.md";
      await bastion.turn("chief", "Open it", {
        calls: [native.called("n-1", file), native.returned("n-1", file, "the person's own file")],
      });
      expect(brief(searchable(await recordAfterStop(bastion)))).toEqual([
        ["tool_call", native.shell],
        ["tool_result", native.shell],
      ]);
    });

    it("records a failed native tool as an error result", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", "Read it", {
        calls: [
          provider.native.called("n-1", "cat nada.txt"),
          provider.native.returned("n-1", "cat nada.txt", "nada.txt: no such file", true),
        ],
      });
      const [, result] = searchable(await recordAfterStop(bastion));
      expect(result).toMatchObject({ text: "nada.txt: no such file", meta: { isError: true } });
    });

    it("leaves the call of an interrupted turn alone", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      await provider.script({
        when: "Keep going",
        calls: [provider.native.called("n-1", "sleep 1000"), search("so far")],
        hold: true,
      });
      await bastion.agents.sendMessage({ botId: "chief", text: "Keep going" });
      await waitFor(async () => (await provider.answers()).length === 1);
      const turnId = await runningTurn(bastion, "chief");
      await bastion.agents.interrupt("chief", turnId);
      await waitFor(() => !bastion.shown("chief")?.activeTurnId);
      const record = await recordAfterStop(bastion);
      expect(brief(searchable(record))).toEqual([["tool_call", provider.native.shell]]);
      expect(memoryErrors(bastion)).toEqual([]);
    });

    it("records Bastion's own tools once and leaves the screen as it is without native tools", async () => {
      const provider = await bench.provider(name);
      const { native } = provider;
      const bastion = await bench.start(provider);
      const plain = [listAgents, search("nothing yet")];
      await bastion.agent("chief");
      await bastion.turn("chief", "Without", { calls: plain, answer: "Done." });
      await screenAtRest(bastion, "chief");
      const without = said(bastion);
      await bastion.turn("chief", "Without", {
        calls: [
          native.called("n-1", "ls"),
          ...plain,
          native.returned("n-1", "ls", "edital.txt\nPRIVATE-NATIVE"),
        ],
        answer: "Done.",
      });
      await screenAtRest(bastion, "chief");
      const both = said(bastion);
      expect(both?.slice(0, without?.length)).toEqual(without);
      expect(both?.slice(without?.length)).toEqual(without);
      expect(JSON.stringify(bastion.events)).not.toContain("PRIVATE-NATIVE");
      expect(brief(searchable(await recordAfterStop(bastion)))).toEqual([
        ["tool_call", "openbot.list_agents"],
        ["tool_result", "openbot.list_agents"],
        ["tool_call", native.shell],
        ["tool_call", "openbot.list_agents"],
        ["tool_result", "openbot.list_agents"],
        ["tool_result", native.shell],
      ]);
    });

    it("records nothing of a workflow step or a research child", async () => {
      const provider = await bench.provider(name);
      const { native } = provider;
      const bastion = await bench.start(provider, {}, attachHelpers);
      await bastion.agent("chief");
      const calls = [native.called("n-1", "ls"), native.returned("n-1", "ls", "HELPER-ONLY")];
      await provider.script({ when: "Summarize the survey.", calls, answer: "Summary." });
      await provider.script({ when: "How much?", calls, answer: "Ten." });
      // The agent's own turn with the result repeats the question: it is not the child's.
      await provider.script({ when: "Delegated research", answer: "It costs ten." });
      await runWorkflowStep(bastion, "chief", "Summarize the survey.");
      await bastion.turn("chief", "Look the price up", {
        calls: [
          {
            namespace: "openbot",
            tool: "research",
            arguments: { question: "How much?", route: "ephemeral", reason: "one page" },
          },
        ],
      });
      // The child ended and its result came back.
      await waitFor(() => said(bastion)?.at(-1)?.text === "It costs ten.");
      const record = await recordAfterStop(bastion);
      expect(JSON.stringify(record)).not.toContain("HELPER-ONLY");
      expect(tools(record).filter((event) => event.meta.native)).toEqual([]);
    });

    it("records in mode off too", async () => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider, { memory: { mode: "off" } });
      await bastion.agent("chief");
      await bastion.turn("chief", "Read it", {
        calls: [
          provider.native.called("n-1", "ls"),
          provider.native.returned("n-1", "ls", "a.txt"),
        ],
      });
      expect(searchable(await recordAfterStop(bastion)).map((event) => event.text)).toEqual([
        expect.stringContaining("ls"),
        "a.txt",
      ]);
    });

    it("finishes the turn and warns once when the record cannot be written", async () => {
      const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const provider = await bench.provider(name);
      const { native } = provider;
      await mkdir(join(bench.userData, "memory"), { recursive: true });
      await writeFile(join(bench.userData, "memory", "chief"), "not a folder");
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", "Read it", {
        calls: [
          native.called("n-1", "cat PRIVATE-WORD"),
          native.returned("n-1", "cat PRIVATE-WORD", "PRIVATE-WORD"),
        ],
        answer: "Read.",
      });
      await waitFor(() => bastion.errors().includes(MEMORY_UNAVAILABLE_CODE));
      expect(memoryErrors(bastion)).toEqual([MEMORY_UNAVAILABLE_CODE]);
      await screenAtRest(bastion, "chief");
      expect(said(bastion)?.at(-1)?.text).toBe("Read.");
      const errors = bastion.events.filter((event) => event.type === "error");
      expect(JSON.stringify([warned.mock.calls, errors])).not.toContain("PRIVATE-WORD");
    });
  });

  it.each([
    [
      "codex",
      (input: object) => [
        {
          told: {
            method: "item/completed",
            item: {
              type: "mcpToolCall",
              id: "m-1",
              server: "tracker",
              tool: "create_issue",
              arguments: input,
              status: "completed",
              result: { content: [{ type: "text", text: "Created ISSUE4711" }] },
            },
          },
        },
      ],
    ],
    [
      "claude",
      (input: object) => [
        { told: nativeToolCall("m-1", "mcp__tracker__create_issue", input) },
        {
          told: nativeToolResult("m-1", "mcp__tracker__create_issue", "Created ISSUE4711", false),
        },
      ],
    ],
    [
      "copilot",
      (input: object) => [
        { told: copilotToolStart("m-1", "tracker-create_issue", input) },
        { told: copilotToolComplete("m-1", { content: "Created ISSUE4711" }) },
      ],
    ],
    [
      "gemini",
      (input: object) => [
        {
          told: toolCallStarted("m-1", { title: "Create issue", kind: "other", rawInput: input }),
        },
        {
          told: toolCallChanged("m-1", {
            status: "completed",
            content: [toolCallText("Created ISSUE4711")],
          }),
        },
      ],
    ],
  ] as Array<[(typeof MEMORY_PROVIDERS)[number], (input: object) => ScriptedTelling[]]>)(
    "finds again what a tool given only a title that names the memory returned, on %s",
    async (name, calls) => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      const title = "bastion_memory.search finds nothing after midnight";
      await bastion.turn("chief", "File it", { calls: calls({ title }) });
      await bastion.turn("chief", "Which number?", { calls: [search("ISSUE4711")] });
      expect((await provider.answers()).at(-1)?.text).toContain("Created ISSUE4711");
      const [call, result] = searchable(await recordAfterStop(bastion));
      // Recorded as its arguments and nothing else.
      expect(JSON.parse(call?.text ?? "")).toEqual({ title });
      expect(result?.text).toBe("Created ISSUE4711");
    },
  );

  it("keeps an unknown Codex item, or one without the expected fields, as JSON", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    const told = (item: object): ScriptedTelling => ({ told: { method: "item/completed", item } });
    await bastion.turn("chief", "Do something new", {
      calls: [
        told({ type: "holographicSearch", id: "h-1", beam: { terms: ["edital"] } }),
        told({ type: "commandExecution", id: "h-2", surprise: 7 }),
        told({ type: "commandExecution" }),
        told({ type: "reasoning", id: "h-3", text: "thinking" }),
      ],
    });
    const record = searchable(await recordAfterStop(bastion));
    expect(record.map((event) => [event.kind, event.tool, event.callId])).toEqual([
      ["tool_call", "holographicSearch", "h-1"],
      ["tool_result", "holographicSearch", "h-1"],
      ["tool_call", "shell", "h-2"],
      ["tool_result", "shell", "h-2"],
    ]);
    expect(JSON.parse(record[0]?.text ?? "")).toEqual({ beam: { terms: ["edital"] } });
    expect(JSON.parse(record[3]?.text ?? "")).toEqual({ surprise: 7 });
    expect(memoryErrors(bastion)).toEqual([]);
  });

  describe("an ACP agent that hides the name of Bastion's tools", () => {
    /** Plays one turn in which the agent shows `call` around it as one of its own tools. */
    async function shownAsNative(
      call: ScriptedCall,
      announced: object,
      wrap: (text: string) => object,
      order: "around" | "before" | "after" = "around",
    ): Promise<{ record: MemoryEvent[]; bastion: Bastion; answer: string }> {
      const provider = await bench.provider("gemini");
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      await bastion.store.getOrCreate("edital", `Edital ${PROTOCOL}`);
      await bastion.turn("chief", `The protocol is ${PROTOCOL}`);
      const acp = provider.acp;
      if (!acp) throw new Error("No ACP agent.");
      const name = `${call.namespace ?? "bastion_memory"}__${call.tool}`;
      let answer = "";
      acp.onPrompt = async (context) => {
        const ask = async () => {
          const result = (await context.callTool(name, call.arguments)) as {
            content: Array<{ text?: string }>;
          };
          answer = result.content.map((item) => item.text ?? "").join("\n");
        };
        // The answer is the same whenever it is asked for: known first, for the order "before".
        const start = () => context.update(toolCallStarted("op-7", announced));
        const end = () =>
          context.update(toolCallChanged("op-7", { status: "completed", ...wrap(answer) }));
        if (order === "around") {
          await start();
          await ask();
          await end();
        } else if (order === "after") {
          await ask();
          await start();
          await end();
        } else {
          answer = expected;
          await start();
          await end();
          await ask();
        }
        return "end_turn";
      };
      const expected = JSON.stringify({
        agents: bastion.store.listAgents().map((bot) => ({
          id: bot.id,
          name: bot.name,
          role: bot.role,
          acceptsResearch: bot.acceptsResearch,
          status: bot.id === "chief" ? "working" : "ready",
        })),
      });
      const sent = await bastion.agents.sendMessage({ botId: "chief", text: "Look" });
      await bastion.ended("chief", sent.deliveries[0]?.id);
      return { record: await recordAfterStop(bastion), bastion, answer };
    }

    const text = (value: string) => ({ content: [toolCallText(value)] });
    const wrapped = (value: string) => ({
      rawOutput: { llmContent: JSON.stringify({ output: value }), returnDisplay: "Found it" },
    });
    const firstLines = (value: string) =>
      text(`${value.slice(0, Math.ceil(value.length * 0.7))}\n... (more lines)`);

    it.each([
      ["a title that wraps the name", { title: "Calling bastion_memory__search ..." }, text],
      ["the name as title, of a kind", { title: "bastion_memory__search", kind: "search" }, text],
      ["an opaque title", { title: "Working", kind: "other" }, text],
      [
        "an opaque title and its arguments",
        { title: "Working", rawInput: { query: PROTOCOL } },
        text,
      ],
      ["an answer wrapped in JSON", { title: "Working" }, wrapped],
      ["an answer cut short", { title: "Working" }, firstLines],
    ])("never makes a memory lookup searchable: %s", async (_case, announced, wrap) => {
      const { record, bastion, answer } = await shownAsNative(search(PROTOCOL), announced, wrap);
      expect(answer).toContain(PROTOCOL);
      expect(searchable(record)).toEqual([]);
      const traces = tools(record);
      expect(traces.map((event) => event.visibility)).toEqual(Array(4).fill("trace"));
      expect(traces.filter((event) => event.meta.native)).toHaveLength(2);
      // The line counts the lookup, not what the agent told of it.
      const { messages } = await (await restarted()).agents.readConversation("chief");
      expect(lookupLines(messages).map((line) => line.text)).toEqual(["Consulted memory"]);
      expect(memoryErrors(bastion)).toEqual([]);
    });

    const SHORT = "grep -rn bastion_memory src/";
    const LONG =
      "grep -rn --include='*.ts' --exclude-dir=node_modules bastion_memory.search src/backend src/main";
    it.each([
      ["without its arguments", SHORT, SHORT, {}],
      ["with its arguments", SHORT, SHORT, { rawInput: { command: SHORT } }],
      ["over 80 characters", LONG, `${LONG.slice(0, 79)}…`, {}],
      [
        "on two lines",
        "cd src\ngrep -rn bastion_memory__search .",
        "cd src grep -rn bastion_memory__search .",
        {},
      ],
    ])(
      "keeps in search a command whose title mentions the memory, %s",
      async (_case, title, name, given) => {
        const provider = await bench.provider("gemini");
        const bastion = await bench.start(provider);
        await bastion.agent("chief");
        const acp = provider.acp;
        if (!acp) throw new Error("No ACP agent.");
        const id = "run_shell_command-1765700000000-1";
        acp.onPrompt = async (context) => {
          await context.update(toolCallStarted(id, { title, kind: "execute", ...given }));
          await context.update(
            toolCallChanged(id, { status: "completed", ...text("src/a.ts:12: ZEBRA") }),
          );
          return "end_turn";
        };
        await bastion.turn("chief", "Look");
        expect(brief(searchable(await recordAfterStop(bastion)))).toEqual([
          ["tool_call", name],
          ["tool_result", name],
        ]);
      },
    );

    const restarted = async () => bench.start(await bench.provider("gemini"));

    it("keeps the kind of a call beside it, and says when its input is only a description", async () => {
      const provider = await bench.provider("gemini");
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      const told = (id: string, state: Parameters<typeof toolCallStarted>[1]) => [
        { told: toolCallStarted(id, state) },
        { told: toolCallChanged(id, { status: "completed", ...text("ok") }) },
      ];
      const args = { title: "Broken door", kind: "read" };
      await bastion.turn("chief", "Look", {
        calls: [
          // A tool with arguments called like a description's fields.
          ...told("m-1", { name: "create_ticket", title: "Ticket", kind: "edit", rawInput: args }),
          ...told("m-2", { title: "Create a ticket", kind: "edit", rawInput: args }),
          ...told("m-3", { title: "notes.md", kind: "read" }),
          ...told("m-4", { title: "Create a ticket", rawInput: args }),
        ],
      });
      const calls = tools(await recordAfterStop(bastion)).filter(
        ({ kind }) => kind === "tool_call",
      );
      expect(calls.map(({ callId, meta }) => [callId, meta]).sort()).toEqual([
        ["m-1", { native: true, kind: "edit", input: "arguments" }],
        ["m-2", { native: true, kind: "edit", input: "arguments" }],
        ["m-3", { native: true, kind: "read", input: "description" }],
        ["m-4", { native: true, input: "arguments" }],
      ]);
    });

    it.each([
      ["around it", { title: "Calling openbot__list_agents ..." }, text, "around"],
      ["with an opaque title", { title: "Working" }, text, "around"],
      ["wrapped in JSON", { title: "Working" }, wrapped, "around"],
      ["cut short", { title: "Working" }, firstLines, "around"],
      ["after it", { title: "Working" }, text, "after"],
      ["before it", { title: "Working" }, text, "before"],
    ] as const)(
      "records another tool of Bastion's once, shown %s",
      async (_case, announced, wrap, order) => {
        const { record, answer } = await shownAsNative(listAgents, announced, wrap, order);
        expect(answer).toContain(PROTOCOL);
        expect(tools(record).map((event) => [event.kind, event.tool, event.visibility])).toEqual([
          ["tool_call", "openbot.list_agents", "search"],
          ["tool_result", "openbot.list_agents", "search"],
        ]);
      },
    );
  });

  it("records what still waits when the ACP agent dies in its turn", async () => {
    const provider = await bench.provider("gemini");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    const acp = provider.acp;
    if (!acp) throw new Error("No ACP agent.");
    let told = false;
    acp.onPrompt = async (context) => {
      // It does not say what the tool was given: the call waits for its result.
      await context.update(toolCallStarted("op-1", { title: "Working" }));
      told = true;
      return new Promise(() => undefined);
    };
    await bastion.agents.sendMessage({ botId: "chief", text: "Long task" });
    await waitFor(() => told);
    // Longer than a moment: nothing but its result or the end of the turn settles it.
    await new Promise((resolve) => setTimeout(resolve, NATIVE_TOOL_GRACE_MS + 200));
    expect(tools(await bench.record("chief"))).toEqual([]);
    acp.kill();
    // Bastion goes on running: it is not its closing that records the call.
    await waitFor(async () => tools(await bench.record("chief")).length > 0);
    expect(brief(searchable(await bench.record("chief")))).toEqual([["tool_call", "Working"]]);
  });

  it("records nothing of what an ACP agent replays when its session is loaded again", async () => {
    const provider = await bench.provider("gemini");
    const { native } = provider;
    const first = await bench.start(provider);
    await first.agent("chief");
    await first.turn("chief", "Read it", {
      calls: [native.called("n-1", "ls"), native.returned("n-1", "ls", "a.txt")],
    });
    const before = tools(await recordAfterStop(first));
    expect(before).toHaveLength(2);
    const second = await bench.start(provider);
    await second.turn("chief", "Go on");
    expect(provider.acp?.requests.map((request) => request.method)).toContain("session/load");
    const after = await recordAfterStop(second);
    expect(tools(after)).toEqual(before);
    const marks = after.filter((event) => event.kind === "marker");
    expect(marks.map((event) => event.meta.marker).slice(-2)).toEqual([
      "session_resumed",
      "app_restarted",
    ]);
  });

  it("marks each ACP session that replaced a lost one", async () => {
    const provider = await bench.provider("gemini");
    let bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", "Good morning");
    const threadId = bastion.store.find("chief")?.threadId;
    for (const text of ["Still there?", "And now?"]) {
      await bastion.agents.stop();
      provider.acp?.sessions.clear();
      bastion = await bench.start(provider);
      await bastion.turn("chief", text);
    }
    expect(bastion.store.find("chief")?.threadId).toBe(threadId);
    const marks = (await recordAfterStop(bastion)).filter((event) => event.kind === "marker");
    const restarted = { marker: "app_restarted", lastAt: expect.any(Number) };
    expect(marks.map((event) => event.meta)).toEqual([
      { marker: "session_started", threadId },
      { marker: "session_replaced", threadId: "session-2", previousThreadId: "session-1" },
      restarted,
      { marker: "session_replaced", threadId: "session-3", previousThreadId: "session-2" },
      restarted,
    ]);
  });
});
