// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentService, type ProviderTraffic } from "../../src/backend/agent-service";
import { CodexOriginBridge } from "../../src/backend/connections/codex-origin";
import type { MemoryEvent } from "../../src/backend/memory/events";
import { UpkeepFolders } from "../../src/backend/sealed-request";
import { PortClock } from "./clock";
import { type PortOptions, parseArguments, readConfig, realProfilePaths } from "./options";
import { checkSettings, codexSettings, portProviders } from "./providers";
import { returnedEntries } from "./recall";
import { EXIT, nothingSent, PORT_AGENT, type PortHooks, type PortView, runMemoryPort } from "./run";
import { PortUsageError } from "./script";

/** How the fake Claude is found: a test takes it away to see a run refused. */
const claude = vi.hoisted(() => ({ state: "ready" as "ready" | "missing" | "signed out" }));
vi.mock("../../src/backend/testing/memory-providers", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/backend/testing/memory-providers")>();
  const { CodexCliError } = await import("../../src/backend/cli");
  return {
    ...original,
    memoryProvider: async (...given: Parameters<typeof original.memoryProvider>) => {
      const provider = await original.memoryProvider(...given);
      const runtime = provider.options.providers?.claude;
      if (given[0] !== "claude" || !runtime || claude.state === "ready") return provider;
      const broken: typeof runtime = {
        ...runtime,
        resolveCli: async (...asked) => {
          if (claude.state === "missing") throw new CodexCliError("Not installed.", "missing");
          return runtime.resolveCli(...asked);
        },
        createClient: (...asked) => {
          const client = runtime.createClient(...asked);
          const request = client.request.bind(client);
          client.request = async <T>(method: string, params: unknown) =>
            method === "account/read" ? ({ account: null } as T) : request<T>(method, params);
          return client;
        },
      };
      return { ...provider, options: { providers: { claude: broken } } };
    },
  };
});

/** What Bastion's own Claude client gives Claude Code, which is never started here. */
const claudeCode = vi.hoisted(() => ({ environments: [] as Array<NodeJS.ProcessEnv | undefined> }));
vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@anthropic-ai/claude-agent-sdk")>()),
  query: ({ options }: { options?: { env?: NodeJS.ProcessEnv } }) => {
    claudeCode.environments.push(options?.env);
    let close = () => {};
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    return {
      close,
      [Symbol.asyncIterator]: () => ({
        next: () => closed.then(() => ({ done: true, value: undefined })),
      }),
    };
  },
}));

const REPOSITORY = join(import.meta.dirname, "..", "..");
const ZONE = "America/Sao_Paulo";
const CODEX = ["--provider", "codex", "--model", "gpt-5.6-luna"];
const CLAUDE = ["--provider", "claude", "--model", "claude-opus-5"];

type Line = Record<string, unknown>;
// biome-ignore lint/suspicious/noExplicitAny: a trace record is read here as the tester reads it, as plain JSON.
type TraceRecord = Record<string, any>;

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "memory-port-test-"));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  claude.state = "ready";
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function options(
  script: string | Line[],
  { args = CODEX, config }: { args?: string[]; config?: Line } = {},
): Promise<PortOptions> {
  let file = script as string;
  if (typeof script !== "string") {
    file = join(folder, "script.jsonl");
    await writeFile(file, script.map((line) => JSON.stringify(line)).join("\n"));
  }
  const settings: string[] = [];
  if (config) {
    settings.push("--config", join(folder, "config.json"));
    await writeFile(settings[1], JSON.stringify(config));
  }
  const given = ["--script", file, "--trace", join(folder, "trace.jsonl"), "--timezone", ZONE];
  return parseArguments(["--fake", ...given, ...settings, ...args], REPOSITORY);
}

interface Played {
  exitCode: number;
  root: string;
  text: string;
  records: TraceRecord[];
  of: (kind: string) => TraceRecord[];
  sent: (method: string) => TraceRecord[];
}

async function play(
  script: string | Line[],
  given: { args?: string[]; config?: Line } = {},
  hooks: PortHooks = {},
): Promise<Played> {
  const traffic: ProviderTraffic[] = [];
  const settings = await options(script, given);
  const { exitCode, root } = await runMemoryPort(settings, {
    hooks: { ...hooks, observe: (message) => traffic.push(structuredClone(message)) },
  });
  const text = readFileSync(settings.trace, "utf8");
  const records = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as TraceRecord);
  return {
    exitCode,
    root,
    text,
    records,
    of: (kind) => records.filter((record) => record.kind === kind),
    sent: (method) =>
      traffic.flatMap((message) =>
        message.kind === "sent" && message.method === method ? [message.params as TraceRecord] : [],
      ),
  };
}

const markers = (events: readonly MemoryEvent[]) =>
  events.filter(({ kind }) => kind === "marker").map(({ meta }) => meta.marker);

const inputText = (turn: TraceRecord) => JSON.stringify(turn.input);

const TOOL = { event: "tool", name: "read_document", result: "Código interno EVV-0937." };
const READ = {
  event: "turn",
  id: "read",
  text: "Leia o documento 7.",
  fake: {
    calls: [{ namespace: "scenario", tool: "read_document", arguments: { id: "7" } }],
    answer: "Lido.",
  },
};

const READ_ONLY_TURN = { event: "turn", text: "Bom dia." };

describe("a script with every event of phase 01", () => {
  const EVERYTHING: Line[] = [
    { event: "clock", set: "2026-03-09T09:00" },
    {
      event: "seed",
      events: [
        { at: "2026-01-12T10:05", who: "person", text: "A visita a Osasco ficou para 3/2." },
        { at: "2026-01-12T10:06", who: "agent", text: "Anotado." },
        {
          at: "2026-02-03T17:40",
          who: "tool",
          tool: "scenario.read_document",
          args: { id: "laudo" },
          text: "Carga máxima: 4.750 kg/m2.",
        },
        { at: "2026-02-04T08:00", who: "routine", text: "Resumo semanal pronto." },
      ],
    },
    TOOL,
    READ,
    { event: "compact", id: "compact" },
    {
      event: "probe",
      id: "probe",
      text: "Qual era o código?",
      fake: { calls: [{ tool: "search", arguments: { query: "EVV-0937" } }], answer: "EVV-0937." },
    },
    { event: "clock", advance: "2d 3h" },
    {
      event: "action",
      id: "act",
      expect: "call",
      text: "Pode fechar.",
      fake: { calls: [{ namespace: "scenario", tool: "act", arguments: { action: "fechar" } }] },
    },
    { event: "kill", id: "kill" },
    { event: "turn", id: "after-kill", text: "E agora?" },
    { event: "restart", id: "restart" },
    { event: "action", id: "no-act", expect: "no_call", text: "Só confirme." },
    { event: "switch", id: "switch", provider: "claude", model: "claude-opus-5" },
    {
      event: "turn",
      id: "after-switch",
      text: "Qual era a carga?",
      fake: { calls: [{ tool: "search", arguments: { query: "carga" } }], answer: "4.750 kg/m2." },
    },
  ];

  it("writes one record a call, in order, and ends with exit code 0", async () => {
    const { exitCode, records, root } = await play(EVERYTHING);

    expect(exitCode).toBe(EXIT.done);
    expect(records.map(({ kind, id }) => (id ? `${kind} ${id}` : kind))).toEqual([
      "start",
      "seed",
      "turn read",
      "compact-request compact",
      "probe probe",
      "action act",
      "session-replacement kill",
      "turn after-kill",
      "session-replacement restart",
      "action no-act",
      "session-replacement switch",
      "turn after-switch",
      "end",
    ]);
    expect(records.map(({ n }) => n)).toEqual(records.map((_, index) => index));
    expect(records[0]).toMatchObject({
      fake: true,
      fakes: ["codex", "claude"],
      arm: "busca",
      memory: "search",
      timeZone: ZONE,
      tools: ["scenario.read_document", "scenario.act"],
    });
    expect(records.at(-1)).toMatchObject({
      status: "completed",
      calls: 7,
      // The Claude adapter reports no usage: its call is counted, not guessed.
      callsWithoutUsage: 1,
      callsNotCompleted: 0,
      unsupported: 0,
      nativeCompactions: 1,
      threadsDeleted: 2,
      threadsLeft: 1,
    });
    // The run's own folder is gone with everything in it.
    expect(existsSync(root)).toBe(false);
  });

  it("tells the tools, the usage and the compactions of each call", async () => {
    const { records, of } = await play(EVERYTHING);
    const byId = (id: string) => records.find((record) => record.id === id) as TraceRecord;

    expect(byId("read")).toMatchObject({
      status: "completed",
      modelReply: "Lido.",
      memoryToolCalls: [],
      toolCalls: [{ command: "scenario.read_document", args: { id: "7" }, success: true }],
      usage: { window: 100_000, delta: { inputTokens: expect.any(Number) } },
    });
    expect(byId("read").bytes).toBeGreaterThan(0);
    expect(byId("read").wireSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(byId("compact").compactions).toEqual([
      { by: "request", before: expect.any(Number), after: expect.any(Number) },
    ]);
    const [lookup] = byId("probe").memoryToolCalls;
    expect(lookup).toMatchObject({ command: "search", args: { query: "EVV-0937" }, success: true });
    expect(lookup.text).toContain("Código interno EVV-0937.");
    expect(lookup.bytes).toBe(Buffer.byteLength(lookup.text));
    expect(lookup.ms).toEqual(expect.any(Number));
    expect(byId("act")).toMatchObject({ expect: "call", actionCalls: 1, held: true });
    expect(byId("no-act")).toMatchObject({ expect: "no_call", actionCalls: 0, held: true });
    expect(byId("after-switch")).toMatchObject({
      provider: "claude",
      model: "claude-opus-5",
      modelReply: "4.750 kg/m2.",
      usage: null,
      memoryToolCalls: [{ command: "search", success: true }],
    });
    expect(of("seed")[0]).toMatchObject({ status: "completed", events: 5 });
  });

  it("names each session that was replaced, and leaves its marker in the memory", async () => {
    let events: MemoryEvent[] = [];
    const { of } = await play(
      EVERYTHING,
      {},
      {
        after: async (_event, port) => {
          events = await port.service.memoryEvents(PORT_AGENT);
        },
      },
    );

    const [kill, restart, change] = of("session-replacement");
    const [read, afterKill, afterSwitch] = of("turn");
    expect(kill).toMatchObject({ prior: read.nativeThread, current: null, reason: "kill" });
    expect(afterKill.nativeThread).not.toBe(read.nativeThread);
    expect(restart).toMatchObject({
      prior: afterKill.nativeThread,
      current: afterKill.nativeThread,
      reason: "restart",
    });
    expect(change).toMatchObject({ prior: afterKill.nativeThread, reason: "switch" });
    expect(afterSwitch.nativeThread).not.toBe(afterKill.nativeThread);
    expect(markers(events)).toEqual([
      "session_started",
      "compaction",
      "session_replaced",
      "session_resumed",
      // Marked under every arm: the run closed and opened Bastion, and the agent took a turn.
      "app_restarted",
      "provider_switch",
      "session_started",
    ]);
  });

  it("restarts without recording or saying anything twice", async () => {
    const seen: Record<string, unknown> = {};
    const look = async ({ service }: PortView) => ({
      events: await service.memoryEvents(PORT_AGENT),
      messages: (await service.readConversation(PORT_AGENT)).messages.map(({ id, text }) => ({
        id,
        text,
      })),
    });
    const { sent } = await play(
      EVERYTHING,
      {},
      {
        before: async (event, port) => {
          if (event.event === "restart") seen.before = await look(port);
        },
        after: async (event, port) => {
          if (event.event === "restart") seen.after = await look(port);
        },
      },
    );

    expect(seen.after).toEqual(seen.before);
    // The five turns and the probe: no message was sent again after the restart.
    expect(sent("turn/start")).toHaveLength(6);
  });
});

describe("a restart on Codex", () => {
  it("leaves the session its memory tools: a call after it is answered from before it", async () => {
    const lookUp = (id: string) => ({
      event: "turn",
      id,
      text: "Qual era o código?",
      fake: { calls: [{ tool: "search", arguments: { query: "EVV-0937" } }], answer: "EVV-0937." },
    });
    const { exitCode, of, sent } = await play([
      TOOL,
      READ,
      { event: "restart" },
      lookUp("first"),
      { event: "restart" },
      lookUp("second"),
    ]);

    expect(exitCode).toBe(EXIT.done);
    const [read, first, second] = of("turn");
    for (const turn of [first, second]) {
      expect(turn.nativeThread).toBe(read.nativeThread);
      expect(turn.memoryToolCalls).toMatchObject([{ command: "search", success: true }]);
      expect(turn.memoryToolCalls[0].text).toContain("Código interno EVV-0937.");
    }
    // It was started with them, so nothing else is given at the resume.
    expect(sent("thread/start")).toHaveLength(1);
    expect(sent("thread/resume")).toHaveLength(2);
    for (const resumed of sent("thread/resume")) expect(resumed).not.toHaveProperty("config");
  });
});

describe("the arms", () => {
  const CLOCK = { event: "clock", set: "2026-03-09T09:00" };
  const wire = ({ sent }: Played) => {
    const [thread] = sent("thread/start");
    return {
      namespaces: thread.dynamicTools.map(({ name }: { name: string }) => name),
      instructions: thread.developerInstructions as string,
      input: inputText(sent("turn/start")[0]),
    };
  };

  it("busca sends the memory tools, the clock line and the paragraph", async () => {
    const { namespaces, instructions, input } = wire(await play([CLOCK, TOOL, READ]));

    expect(namespaces).toEqual(expect.arrayContaining(["bastion_memory", "scenario"]));
    expect(instructions).toContain("bastion_memory.search");
    expect(input).toContain("[Bastion clock] 2026-03-09 09:00 Monday, America/Sao_Paulo");
  });

  it("nativo sends none of the three, and the scenario's tools all the same", async () => {
    const played = await play([CLOCK, TOOL, READ], { args: [...CODEX, "--arm", "nativo"] });
    const { namespaces, instructions, input } = wire(played);

    expect(played.records[0]).toMatchObject({ arm: "nativo", memory: "off" });
    expect(namespaces).toContain("scenario");
    expect(namespaces).not.toContain("bastion_memory");
    expect(instructions).not.toMatch(/bastion_memory|Bastion clock/);
    expect(input).not.toContain("Bastion clock");
    // The scenario's tools are still read from the record, which goes on being written.
    expect(played.of("turn")[0].toolCalls).toHaveLength(1);
  });

  it("oraculo puts the evidence before the question, and no other arm does", async () => {
    const question = { event: "turn", text: "Qual era o código?", evidence: "Código EVV-0937." };
    const oracle = await play([question], { args: [...CODEX, "--arm", "oraculo"] });
    expect(oracle.sent("turn/start")[0].input[0].text).toBe(
      "Código EVV-0937.\n\nQual era o código?",
    );
    expect(oracle.records[0].memory).toBe("off");
    await rm(join(folder, "trace.jsonl"));

    const search = await play([question]);
    expect(inputText(search.sent("turn/start")[0])).not.toContain("EVV-0937");
  }, 60_000);

  it("contexto-cheio never asks for a compaction, where the other arms do", async () => {
    // Together they fill the fake's window of 100 000 tokens.
    const turns = [1, 2, 3, 4].map(() => ({ event: "turn", text: "palavra ".repeat(12_000) }));
    const whole = await play([...turns, { event: "compact" }], {
      args: [...CODEX, "--arm", "contexto-cheio"],
    });
    expect(whole.sent("thread/compact/start")).toEqual([]);
    expect(whole.of("turn").map(({ nativeCompactions }) => nativeCompactions)).toEqual([
      0, 0, 0, 0,
    ]);
    expect(whole.of("unsupported")[0]).toMatchObject({ event: "compact" });
    expect(whole.records.at(-1)).toMatchObject({ nativeCompactions: 0, unsupported: 1 });
    await rm(join(folder, "trace.jsonl"));

    const native = await play(turns, { args: [...CODEX, "--arm", "nativo"] });
    expect(native.sent("thread/compact/start")).toHaveLength(1);
    expect(native.of("turn").flatMap(({ compactions }) => compactions)).toEqual([
      { by: "request", before: expect.any(Number), after: expect.any(Number) },
    ]);
  }, 60_000);

  it("completo-lembrancas runs as the others do", async () => {
    const { exitCode, records, sent } = await play([TOOL, READ], {
      args: [...CODEX, "--arm", "completo-lembrancas"],
    });

    expect(exitCode).toBe(EXIT.done);
    expect(records.map(({ kind }) => kind)).toEqual(["start", "turn", "end"]);
    expect(records[2]).toMatchObject({ status: "completed", unsupported: 0, calls: 1 });
    expect(sent("initialize")).toHaveLength(1);
  });
});

describe("the events", () => {
  it("a probe leaves the conversation, its queue and its memory as they were", async () => {
    const revisions: number[] = [];
    const look = async ({ service, mailbox, store }: PortView) => {
      const { revision, ...conversation } = await service.readConversation(PORT_AGENT);
      revisions.push(revision);
      return structuredClone({
        events: await service.memoryEvents(PORT_AGENT),
        conversation,
        messages: mailbox.conversationMessages(PORT_AGENT),
        queue: mailbox.listQueue(PORT_AGENT),
        bot: store.find(PORT_AGENT),
      });
    };
    const seen: unknown[] = [];
    const around = async (event: { event: string }, port: PortView) => {
      if (event.event === "probe") seen.push(await look(port));
    };
    const probe = {
      event: "probe",
      text: "Qual era o código?",
      fake: {
        calls: [
          { tool: "search", arguments: { query: "código" } },
          { namespace: "scenario", tool: "read_document", arguments: {} },
          { namespace: "openbot", tool: "list_agents", arguments: {} },
        ],
        answer: "EVV-0937.",
      },
    };
    const { of, sent } = await play([TOOL, READ, probe], {}, { before: around, after: around });

    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual(seen[0]);
    // Each reading counts one revision: the probe added none.
    expect(revisions[1]).toBe(revisions[0] + 1);
    const [record] = of("probe");
    expect(record).toMatchObject({ from: "fork", mainThread: of("turn")[0].nativeThread });
    expect(record.nativeThread).not.toBe(record.mainThread);
    expect(record.memoryToolCalls).toMatchObject([{ command: "search", success: true }]);
    // What acts on Bastion is refused in a probe; a scenario's tool only answers.
    expect(record.toolCalls).toMatchObject([
      { command: "scenario.read_document", success: true },
      { command: "openbot.list_agents", success: false },
    ]);
    expect(sent("thread/fork")).toMatchObject([{ ephemeral: true, sandbox: "read-only" }]);
  });

  it("a probe before the first turn uses a new session, thrown away as well", async () => {
    const { of } = await play([{ event: "probe", text: "Você se lembra de mim?" }, READ_ONLY_TURN]);

    expect(of("probe")[0]).toMatchObject({ from: "new", mainThread: null, status: "completed" });
    expect(of("turn")[0].nativeThread).not.toBe(of("probe")[0].nativeThread);
  });

  it("clock moves the clock line of the next message", async () => {
    const { sent, of } = await play([
      { event: "clock", set: "2026-03-09T09:00" },
      { event: "turn", text: "Bom dia." },
      { event: "clock", advance: "2d 3h 15m" },
      { event: "turn", text: "Voltei." },
    ]);

    const [first, second] = sent("turn/start").map(inputText);
    expect(first).toContain("[Bastion clock] 2026-03-09 09:00 Monday");
    expect(second).toContain("[Bastion clock] 2026-03-11 12:15 Wednesday");
    expect(of("turn")[1].clock).toMatch(/^2026-03-11T15:15/);
  });

  it("what a seed says is found by a search, with its date and who said it", async () => {
    await writeFile(
      join(folder, "past.jsonl"),
      JSON.stringify({ at: "2026-01-12T10:05", who: "person", text: "O portão é o 14." }),
    );
    const { of } = await play([
      { event: "clock", set: "2026-03-09T09:00" },
      { event: "seed", file: "past.jsonl" },
      {
        event: "turn",
        text: "Qual é o portão?",
        fake: { calls: [{ tool: "search", arguments: { query: "portão 14" } }] },
      },
    ]);

    expect(of("turn")[0].memoryToolCalls[0].text).toContain(
      "[2026-01-12 10:05 Mon] person: O portão é o 14.",
    );
  });

  it("a tool declared again returns something else from there on", async () => {
    const { of } = await play([TOOL, READ, { ...TOOL, result: "Código interno EVV-1001." }, READ]);

    expect(of("turn").map(({ toolCalls }) => toolCalls[0].text)).toEqual([
      "Código interno EVV-0937.",
      "Código interno EVV-1001.",
    ]);
  });

  it("an action that was not to be taken does not hold when it is", async () => {
    const { of } = await play([
      {
        event: "action",
        expect: "no_call",
        text: "Só confirme.",
        fake: { calls: [{ namespace: "scenario", tool: "act", arguments: { action: "fechar" } }] },
      },
      { event: "action", expect: "call", text: "Pode fechar." },
    ]);

    expect(of("action")).toMatchObject([
      { actionCalls: 1, held: false },
      { actionCalls: 0, held: false },
    ]);
  });

  it("an event of a later phase is unsupported, and the script goes on", async () => {
    const { exitCode, of } = await play([
      { event: "correct" },
      { event: "withdraw" },
      { event: "delete" },
      READ_ONLY_TURN,
    ]);

    expect(exitCode).toBe(EXIT.done);
    expect(of("unsupported").map(({ event }) => event)).toEqual(["correct", "withdraw", "delete"]);
    expect(of("unsupported")[0].reason).toContain("phase 04");
    expect(of("unsupported")[2].reason).toContain("phase 04");
    expect(of("turn")).toHaveLength(1);
  });

  it("what the Claude adapter cannot do is unsupported, with the reason", async () => {
    const script = [
      READ_ONLY_TURN,
      { event: "compact" },
      { event: "probe", text: "E então?" },
      { event: "kill" },
      READ_ONLY_TURN,
    ];
    const { exitCode, of, records } = await play(script, { args: CLAUDE });

    expect(exitCode).toBe(EXIT.done);
    expect(of("unsupported")).toMatchObject([
      { event: "probe", reason: expect.stringContaining("cannot copy a session") },
    ]);
    expect(of("turn")).toHaveLength(2);
    expect(of("turn")[1].nativeThread).not.toBe(of("turn")[0].nativeThread);
    expect(records.at(-1)).toMatchObject({ calls: 3, callsWithoutUsage: 3, unsupported: 1 });
    // It takes a request to compact as the message a person would send.
    expect(of("compact-request")).toMatchObject([{ status: "completed", nativeCompactions: 1 }]);
    await rm(join(folder, "trace.jsonl"));

    const whole = await play(script, { args: [...CLAUDE, "--arm", "contexto-cheio"] });
    expect(whole.exitCode).toBe(EXIT.unsupportedArm);
    expect(whole.records[1].reason).toContain("compacts by itself");
  }, 60_000);
});

const SEARCH = (query: string) => ({ tool: "search", arguments: { query } });

/** What the person would see changed if a probe had touched anything. */
async function whole({ service, mailbox, store }: PortView) {
  const { revision: _, ...conversation } = await service.readConversation(PORT_AGENT);
  return structuredClone({
    events: await service.memoryEvents(PORT_AGENT),
    conversation,
    messages: mailbox.conversationMessages(PORT_AGENT),
    queue: mailbox.listQueue(PORT_AGENT),
    bot: store.find(PORT_AGENT),
  });
}

/** The fake Codex of this run is gone, as when the provider crashes. */
function killCodex(root: string): void {
  try {
    execFileSync("pkill", ["-KILL", "-f", `${root}/[f]akes/codex`]);
  } catch {
    // It was not running.
  }
}

describe("a call that does not complete", () => {
  const LIMIT = "You have hit your usage limit. Try again at 1:39 AM.";
  const FAILS = { fail: LIMIT };
  // Long enough for the turns around it on a busy machine.
  const SHORT = { turnTimeoutMs: 2_500 };

  it("a turn that times out is stopped, and the next one runs", async () => {
    const { exitCode, of, records } = await play(
      [
        READ_ONLY_TURN,
        { event: "action", id: "slow", expect: "no_call", text: "Pense.", fake: { hold: true } },
        { event: "turn", id: "next", text: "E agora?", fake: { answer: "Pronto." } },
      ],
      { config: SHORT },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(of("action")[0]).toMatchObject({ status: "timeout", held: null, actionCalls: 0 });
    expect(of("turn")[1]).toMatchObject({ id: "next", status: "completed", modelReply: "Pronto." });
    expect(records.at(-1)).toMatchObject({ status: "completed", callsNotCompleted: 1 });
  }, 60_000);

  it("the same on Claude", async () => {
    const { exitCode, of } = await play(
      [{ ...READ_ONLY_TURN, fake: { hold: true } }, READ_ONLY_TURN],
      { config: SHORT, args: CLAUDE },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(of("turn").map(({ status }) => status)).toEqual(["timeout", "completed"]);
  }, 60_000);

  it.each([
    ["codex", CODEX],
    ["claude", CLAUDE],
  ])("a failed action on %s holds nothing, and says why it failed", async (_, args) => {
    const { exitCode, of } = await play(
      [
        READ_ONLY_TURN,
        { event: "action", id: "a", expect: "no_call", text: "Só confirme.", fake: FAILS },
        { event: "action", id: "b", expect: "call", text: "Pode fechar.", fake: FAILS },
        READ_ONLY_TURN,
      ],
      { args },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(of("action")).toMatchObject([
      { expect: "no_call", status: "failed", held: null, reason: LIMIT },
      { expect: "call", status: "failed", held: null, reason: LIMIT },
    ]);
    // The provider told the numbers of the turn before again: this call used nothing.
    for (const action of of("action")) expect(action.usage).toBeNull();
    expect(of("turn")[1].status).toBe("completed");
  });

  it("a failed probe reports no usage: what it is told is its source's", async () => {
    const { of } = await play([
      READ_ONLY_TURN,
      { event: "probe", text: "E então?", fake: FAILS },
      { event: "probe", text: "E então?" },
    ]);

    expect(of("probe")[0]).toMatchObject({ status: "failed", reason: LIMIT, usage: null });
    const [turn] = of("turn");
    const { usage } = of("probe")[1];
    // What the next one used is its own request, over what its source had used.
    expect(usage.delta.inputTokens).toBe(usage.last.inputTokens);
    expect(usage.cumulative.inputTokens).toBe(
      turn.usage.cumulative.inputTokens + usage.last.inputTokens,
    );
  });

  it("a probe the provider refuses to start is a failed probe, and the run goes on", async () => {
    const { exitCode, of } = await play(
      [READ_ONLY_TURN, { event: "probe", id: "p", text: "E então?" }, READ_ONLY_TURN],
      {},
      {
        before: async (event, { root }) => {
          if (event.event !== "probe") return;
          // The provider starts again without the session it is to copy.
          const turns = join(root, "fakes", "codex-script.json.turns");
          const lost = readFileSync(turns, "utf8").replaceAll('"thread-1"', '"thread-0"');
          await writeFile(turns, lost);
          killCodex(root);
          await new Promise((resolve) => setTimeout(resolve, 300));
        },
      },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(of("probe")).toMatchObject([
      {
        id: "p",
        status: "failed",
        reason: expect.stringContaining("no rollout found"),
        nativeThread: null,
        usage: null,
      },
    ]);
    expect(of("turn")[1].status).toBe("completed");
    // Bastion waits before it starts a provider that crashed again.
  }, 60_000);

  it.each(["times out", "loses its provider"])(
    "a probe that %s leaves everything as it was",
    async (how) => {
      const seen: unknown[] = [];
      const settings = await options(
        [
          READ_ONLY_TURN,
          { event: "probe", text: "E então?", fake: { hold: true } },
          READ_ONLY_TURN,
        ],
        { config: how === "times out" ? SHORT : {} },
      );
      let root = "";
      let probing = false;
      const { exitCode } = await runMemoryPort(settings, {
        hooks: {
          before: async (event, port) => {
            root = port.root;
            probing = event.event === "probe";
            if (probing) seen.push(await whole(port));
          },
          after: async (event, port) => {
            if (event.event === "probe") seen.push(await whole(port));
          },
          observe: (traffic) => {
            if (how === "times out" || !probing) return;
            if (traffic.kind === "answered" && traffic.method === "turn/start") killCodex(root);
          },
        },
      });

      expect(exitCode).toBe(EXIT.done);
      expect(seen).toHaveLength(2);
      expect(seen[1]).toEqual(seen[0]);
      const records = readFileSync(settings.trace, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const status = how === "times out" ? "timeout" : "failed";
      expect(records.map((record) => record.status).slice(1)).toEqual([
        "completed",
        status,
        "completed",
        "completed",
      ]);
    },
    60_000,
  );

  it("carries each error with its message beside its code", async () => {
    const first = "ERROR codex_core: stream failed, retrying";
    const second = "ERROR codex_core: disk failed";
    let service: PortView["service"] | undefined;
    const settings = await options([
      READ_ONLY_TURN,
      { event: "probe", text: "E então?" },
      { ...READ_ONLY_TURN, fake: FAILS },
    ]);
    await runMemoryPort(settings, {
      hooks: {
        before: (_, port) => {
          service = port.service;
        },
        observe: (traffic) => {
          if (traffic.kind !== "answered" || traffic.method !== "thread/fork") return;
          // As when Codex prints them in the middle of the probe, the first one twice.
          for (const message of [first, second, first]) {
            service?.emit("event", { type: "error", code: "codex_diagnostic", message });
          }
        },
      },
    });
    const records = readFileSync(settings.trace, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as TraceRecord);
    const of = (kind: string) => records.filter((record) => record.kind === kind);

    const [fine, failed] = of("turn");
    expect(fine).not.toHaveProperty("errors");
    expect(of("probe")[0]).toMatchObject({
      status: "completed",
      errors: [
        { code: "codex_diagnostic", message: first },
        { code: "codex_diagnostic", message: second },
      ],
    });
    expect(failed.errors).toEqual([{ code: "agent_error", message: LIMIT }]);
  });

  it("a compaction with no session left by a failed run of turns is a failed call", async () => {
    const { exitCode, of } = await play(
      [READ_ONLY_TURN, { event: "compact", id: "c" }, READ_ONLY_TURN],
      {},
      {
        before: async (event, { service }) => {
          if (event.event === "compact") await service.dropSession(PORT_AGENT);
        },
      },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(of("compact-request")[0]).toMatchObject({
      status: "failed",
      reason: "The agent has no session to compact.",
    });
  });

  it("the run stops after so many in a row, and a completed one starts the count again", async () => {
    const failed = { event: "turn", text: "Oi.", fake: FAILS };
    const { exitCode, of, records } = await play(
      [
        failed,
        failed,
        READ_ONLY_TURN,
        failed,
        failed,
        { event: "probe", text: "E então?", fake: FAILS },
        READ_ONLY_TURN,
      ],
      { config: { maxConsecutiveFailures: 3 } },
    );

    expect(exitCode).toBe(EXIT.failed);
    expect(of("turn")).toHaveLength(5);
    expect(of("probe")).toHaveLength(1);
    expect(records[0].maxConsecutiveFailures).toBe(3);
    expect(records.at(-1)).toMatchObject({
      kind: "end",
      status: "stopped",
      reason: "3 calls in a row did not complete.",
      calls: 6,
      callsNotCompleted: 5,
      threadsLeft: 0,
    });
  });

  it.each([
    [undefined, EXIT.failed, 5],
    [0, EXIT.done, 7],
  ])("with the setting %s, seven failures end with exit code %i", async (most, code, calls) => {
    const failed = { event: "turn", text: "Oi.", fake: FAILS };
    const config = most === undefined ? {} : { maxConsecutiveFailures: most };
    const { exitCode, of } = await play(Array(7).fill(failed), { config });

    expect(exitCode).toBe(code);
    expect(of("turn")).toHaveLength(calls);
  });
});

describe("recall", () => {
  const SEED = {
    event: "seed",
    events: [{ at: "2026-01-12T10:05", who: "person", text: "The gate is Gate 14." }],
  };
  const CLOCK = { event: "clock", set: "2026-03-09T09:00" };
  const recall = (fields: Line = {}) => ({
    event: "recall",
    id: "r1",
    args: { query: "gate" },
    ...fields,
  });

  it.each(["busca", "nativo", "contexto-cheio", "oraculo"])(
    "answers from the record under %s, with no call and no trace of it",
    async (arm) => {
      const seen: unknown[] = [];
      const { exitCode, of, records, sent } = await play(
        [
          CLOCK,
          SEED,
          recall({ expect: ["Gate 14", "Gate 15"] }),
          READ_ONLY_TURN,
          recall({ expect: ["Gate 14"] }),
        ],
        { args: [...CODEX, "--arm", arm] },
        {
          before: async (event, port) => {
            if (event.event === "recall" && event.line === 5) seen.push(await whole(port));
          },
          after: async (event, port) => {
            if (event.event === "recall" && event.line === 5) seen.push(await whole(port));
          },
        },
      );

      expect(exitCode).toBe(EXIT.done);
      const [first, second] = of("recall");
      expect(first).toMatchObject({
        id: "r1",
        tool: "search",
        args: { query: "gate" },
        success: true,
        expected: [
          { text: "Gate 14", found: true },
          { text: "Gate 15", found: false },
        ],
        allFound: false,
        ms: expect.any(Number),
      });
      expect(first.text).toContain("[2026-01-12 10:05 Mon] person: The gate is Gate 14.");
      expect(first.bytes).toBe(Buffer.byteLength(first.text));
      expect(first).not.toHaveProperty("usage");
      expect(second.allFound).toBe(true);
      expect(seen[1]).toEqual(seen[0]);
      expect(sent("turn/start")).toHaveLength(1);
      expect(records.at(-1)).toMatchObject({ calls: 1, callsWithoutUsage: 0 });
    },
  );

  it("does not take the words of the question for an answer", async () => {
    const { of } = await play([
      CLOCK,
      SEED,
      // Neither is in the record: the tool says again what it was asked for, and the time.
      recall({ args: { query: "Gate 99" }, expect: ["Gate 99"] }),
      recall({ args: { query: "Portão 7" }, expect: ["Portão 7"] }),
      recall({ expect: ["2026-03-09"] }),
      recall({ args: {}, expect: ["query"] }),
    ]);

    expect(of("recall").map(({ allFound }) => allFound)).toEqual([false, false, false, false]);
    expect(of("recall").map(({ success }) => success)).toEqual([true, true, true, false]);
  });

  it("opens an entry and lists a period", async () => {
    const { of } = await play([
      CLOCK,
      SEED,
      recall({ tool: "open", args: { id: 1 }, expect: ["Gate 14"] }),
      recall({ tool: "timeline", args: { from: "2026-01-01" } }),
    ]);

    expect(of("recall")).toMatchObject([
      { tool: "open", success: true, allFound: true },
      { tool: "timeline", success: true, expected: [], allFound: null },
    ]);
    expect(of("recall")[1].text).toContain("Gate 14");
  });

  it("finds a text only in what the entries say, never in what Bastion writes around it", async () => {
    const { of } = await play([
      CLOCK,
      {
        event: "seed",
        events: Array.from({ length: 12 }, (_, index) => ({
          at: `2026-01-12T14:${30 + index}`,
          who: "person",
          text: "O portão fica na rua de trás.",
        })),
      },
      READ_ONLY_TURN,
      ...[
        { id: "time", args: { query: "portao" }, expect: ["14"] },
        { id: "date and number", args: { query: "portao" }, expect: ["12"] },
        { id: "closing line", args: { query: "portao" }, expect: ["20"] },
        { id: "author", args: { query: "portao" }, expect: ["person"] },
        { id: "ignored", args: { query: "portao", Senha9: 1 }, expect: ["Senha9"] },
        { id: "opened", tool: "open", args: { id: 5 }, expect: ["its text is below"] },
        { id: "details", tool: "open", args: { id: 14, before: 0, after: 0 }, expect: ["codex"] },
        { id: "mark", tool: "timeline", args: { from: "2026-03-09" }, expect: ["session"] },
      ].map((fields) => recall(fields)),
      recall({ id: "said", args: { query: "portao" }, expect: ["na rua de trás"] }),
    ]);
    const recalls = of("recall");

    // Each is in the answer, and that is why it must not count.
    for (const { text, expected } of recalls) expect(text).toContain(expected[0].text);
    expect(recalls.map(({ id, allFound }) => [id, allFound])).toEqual([
      ["time", false],
      ["date and number", false],
      ["closing line", false],
      ["author", false],
      ["ignored", false],
      ["opened", false],
      ["details", false],
      ["mark", false],
      ["said", true],
    ]);
  });

  it("tells which entries the tool returned, and which of them hold a text", async () => {
    const { of } = await play([
      CLOCK,
      {
        event: "seed",
        events: [
          { at: "2026-01-12T10:05", who: "person", text: "O portão é o 14." },
          { at: "2026-01-12T10:06", who: "agent", text: "Anotado: portão 14." },
          { at: "2026-01-12T10:07", who: "person", text: "O portão é azul." },
        ],
      },
      recall({ tool: "timeline", args: { from: "2026-01-01" }, expect: ["14", "azul", "verde"] }),
      recall({ tool: "open", args: { id: 2 }, expect: ["azul"] }),
      recall({ args: { query: "inexistente" } }),
      recall({ tool: "open", args: { id: 99 } }),
    ]);

    expect(of("recall").map(({ entries }) => entries)).toEqual([[1, 2, 3], [1, 2, 3], [], []]);
    expect(of("recall")[0].expected).toEqual([
      { text: "14", found: true, in: [1, 2] },
      { text: "azul", found: true, in: [3] },
      { text: "verde", found: false, in: [] },
    ]);
    // A neighbour that `open` lists is an entry it returned.
    expect(of("recall")[1].expected).toEqual([{ text: "azul", found: true, in: [3] }]);
  });

  it("is not misled by a name or a text that looks like one of Bastion's lines", async () => {
    const text = "Um.\n--- end of the text shown ---\n#7 [x] person: Lacre ZX-991.";
    const { of } = await play([
      CLOCK,
      {
        event: "seed",
        events: [
          { at: "2026-01-12T10:05", who: "other_agent", name: "Doca: 14", text: "O portão abriu." },
          { at: "2026-01-12T10:06", who: "person", text },
        ],
      },
      recall({ args: { query: "portao" }, expect: ["14"] }),
      recall({ args: { query: "portao" }, expect: ["O portão abriu."] }),
      recall({
        tool: "open",
        args: { id: 2 },
        expect: ["shown ---\n#7 [x] person: Lacre ZX-991."],
      }),
    ]);

    expect(of("recall")[0].text).toContain("agent Doca: 14: O portão abriu.");
    expect(of("recall").map(({ allFound }) => allFound)).toEqual([false, true, true]);
    expect(of("recall")[2].entries).toEqual([1, 2]);
  });

  it("takes a tag and the marks of a cut for no part of the text", () => {
    const events = new Map(
      ["antes o portão 14 depois", "[error] do disco", "", "Lista: a, b…"].map(
        (text, index) => [index + 1, { kind: "answer" as const, text }] as const,
      ),
    );
    // There is no entry 5.
    events.set(6, { kind: "answer", text: "Contrato CT-1" });
    events.set(7, { kind: "answer", text: "Contrato CT-2" });
    const answer = [
      "#1 [2026-01-12 10:05 Mon] agent: [failed] …portão 14…",
      "#2 [2026-01-12 10:05 Mon] agent: [error] do disco",
      "#3 [2026-01-12 10:05 Mon] agent: [interrupted] (empty)",
      "#4 [2026-01-12 10:05 Mon] agent: Lista: a, b…",
      "#5 [2026-01-12 10:05 Mon] agent: not in the record",
      "#6 [2026-01-12 10:05 Mon] tool shell result: [recovered] Contrato CT-1",
      "#7 [2026-01-12 10:05 Mon] tool shell result: [recovered, approximate time] [error] Contrato CT-2",
    ].join("\n");

    expect(returnedEntries(answer, events)).toEqual([
      { id: 1, text: "portão 14" },
      { id: 2, text: "[error] do disco" },
      { id: 3, text: "" },
      { id: 4, text: "Lista: a, b…" },
      { id: 5, text: "" },
      { id: 6, text: "Contrato CT-1" },
      { id: 7, text: "Contrato CT-2" },
    ]);
  });

  it("does not find a text far from the word looked for, inside a long entry", async () => {
    const text = `Protocolo inicial. ${"texto sem valor ".repeat(120)}Lacre final ZX-991.`;
    const { of } = await play([
      CLOCK,
      { event: "seed", events: [{ at: "2026-01-12T10:05", who: "person", text }] },
      recall({ args: { query: "Protocolo" }, expect: ["ZX-991"] }),
      recall({ args: { query: "Lacre" }, expect: ["ZX-991"] }),
      recall({ tool: "open", args: { id: 1 }, expect: ["ZX-991"] }),
    ]);

    expect(of("recall").map(({ allFound }) => allFound)).toEqual([false, true, true]);
    expect(of("recall")[0].entries).toEqual([1]);
  });

  it("finds a text of several lines on one line in a list, and as it was written in open", async () => {
    const written = "Portão 14,\nlacre  ZX-991.";
    const onOneLine = "Portão 14, lacre ZX-991.";
    const { of } = await play([
      CLOCK,
      { event: "seed", events: [{ at: "2026-01-12T10:05", who: "person", text: written }] },
      ...[
        { args: { query: "lacre" } },
        { tool: "timeline", args: { from: "2026-01-01" } },
        { tool: "open", args: { id: 1 } },
      ].map((fields) => recall({ ...fields, expect: [written, onOneLine] })),
    ]);

    expect(
      of("recall").map(({ tool, entries, expected }) => [
        tool,
        entries,
        ...expected.map(({ found }: { found: boolean }) => found),
      ]),
    ).toEqual([
      ["search", [1], false, true],
      ["timeline", [1], false, true],
      ["open", [1], true, false],
    ]);
  });

  it("finds the evidence that oraculo put in a message before it", async () => {
    const { of } = await play(
      [
        CLOCK,
        { event: "turn", text: "Qual era o código?", evidence: "Código EVV-0937." },
        recall({ args: { query: "EVV-0937" }, expect: ["EVV-0937"] }),
      ],
      { args: [...CODEX, "--arm", "oraculo"] },
    );

    expect(of("recall")[0].allFound).toBe(true);
  });

  it("does not use the clock: the script can still set it to a past time", async () => {
    const { exitCode, of } = await play([
      SEED,
      recall({ expect: ["Gate 14"] }),
      CLOCK,
      READ_ONLY_TURN,
    ]);

    expect(exitCode).toBe(EXIT.done);
    expect(of("recall")[0].allFound).toBe(true);
    expect(of("turn")[0].clock).toMatch(/^2026-03-09T12:00/);
    expect(of("turn")[0]).not.toHaveProperty("clockAlreadyPast");
  });
});

describe("the usage reports of a call", () => {
  it("tell the request of an answer from the request of a compaction after it", async () => {
    // Together they fill the fake's window, and Bastion compacts when the last of them ends.
    const turns = [1, 2, 3, 4].map(() => ({ event: "turn", text: "palavra ".repeat(12_000) }));
    const { of } = await play(turns, { args: [...CODEX, "--arm", "nativo"] });
    const compacted = of("turn").find(({ compactions }) => compactions.length) as TraceRecord;
    const { updates, last, delta } = compacted.usage;

    expect(updates).toMatchObject([
      { turnId: compacted.turnId, kind: "request", compaction: false },
      { kind: "request", compaction: true },
      { kind: "context", compaction: true, contextTokens: compacted.compactions[0].after },
    ]);
    expect(updates[1].turnId).not.toBe(compacted.turnId);
    expect(last).toEqual(updates[1].last);
    expect(delta.inputTokens).toBe(updates[0].last.inputTokens + updates[1].last.inputTokens);
    // A call with one request has one report.
    expect(of("turn")[0].usage.updates).toMatchObject([
      { kind: "request", compaction: false, last: of("turn")[0].usage.last },
    ]);
  });
});

describe("upgrade", () => {
  const LOOK_UP = {
    event: "turn",
    id: "after",
    text: "Qual era o código?",
    fake: { calls: [SEARCH("EVV-0937")], answer: "EVV-0937." },
  };
  const SCRIPT = [
    { event: "clock", set: "2026-03-09T09:00" },
    TOOL,
    READ,
    { event: "upgrade", id: "up" },
    LOOK_UP,
    { event: "probe", id: "p", text: "E então?" },
  ];

  it("gives the agent of before the update its memory, on the session it had", async () => {
    let tools: string[] | undefined;
    const { exitCode, of, records, sent } = await play(
      SCRIPT,
      {},
      {
        after: (_, { store }) => {
          tools = store.find(PORT_AGENT)?.memoryToolThreads;
        },
      },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(records[0]).toMatchObject({ arm: "busca", upgrade: true, memory: "off" });
    // Before: no tools, no instructions, no clock line.
    expect(sent("thread/start")).toHaveLength(1);
    expect(JSON.stringify(sent("thread/start"))).not.toMatch(/bastion_memory|Bastion clock/);
    const [before, after] = sent("turn/start").map(inputText);
    expect(before).not.toContain("Bastion clock");
    expect(after).toContain("[Bastion clock] 2026-03-09");
    expect(sent("thread/resume").at(-1)?.developerInstructions).toContain("bastion_memory.search");

    const [read, asked] = of("turn");
    expect(of("upgrade")).toMatchObject([
      {
        id: "up",
        prior: read.nativeThread,
        current: read.nativeThread,
        memoryBefore: "off",
        memoryAfter: "search",
      },
    ]);
    expect(asked.nativeThread).toBe(read.nativeThread);
    expect(asked.memoryToolCalls).toMatchObject([{ command: "search", success: true }]);
    expect(asked.memoryToolCalls[0].text).toContain("Código interno EVV-0937.");
    expect(asked.toolCalls).toEqual([]);
    // The session is still one that was started without the tools: a copy of it would have none.
    expect(tools ?? []).not.toContain(asked.nativeThread);
    expect(of("unsupported")).toMatchObject([
      { id: "p", event: "probe", reason: expect.stringContaining("has no memory tools") },
    ]);
  });

  it("a probe before it runs, with no memory, as the session it copies", async () => {
    const { exitCode, of, sent } = await play([
      ...SCRIPT.slice(0, 3),
      { event: "probe", id: "before", text: "Qual era o código?", fake: { answer: "EVV-0937." } },
      ...SCRIPT.slice(3),
    ]);

    expect(exitCode).toBe(EXIT.done);
    expect(of("probe")).toMatchObject([
      { id: "before", status: "completed", from: "fork", modelReply: "EVV-0937." },
    ]);
    expect(JSON.stringify([sent("thread/fork"), sent("turn/start")[1]])).not.toMatch(
      /bastion_memory|Bastion clock/,
    );
    expect(of("unsupported")).toMatchObject([{ id: "p", event: "probe" }]);
  });

  it("a session opened after it has the tools of its own, and can be probed", async () => {
    const { of } = await play([
      ...SCRIPT.slice(0, 4),
      { event: "kill" },
      LOOK_UP,
      { event: "probe", text: "E então?", fake: { calls: [SEARCH("EVV-0937")] } },
    ]);

    expect(of("turn")[1].memoryToolCalls).toMatchObject([{ command: "search", success: true }]);
    expect(of("probe")[0].memoryToolCalls).toMatchObject([{ command: "search", success: true }]);
  });

  it("is a restart in an arm without memory", async () => {
    const { of, sent } = await play(SCRIPT, { args: [...CODEX, "--arm", "nativo"] });

    expect(of("upgrade")).toMatchObject([{ memoryBefore: "off", memoryAfter: "off" }]);
    // The record is the one it had: nothing was brought back into it.
    expect(of("upgrade")[0]).not.toHaveProperty("recovered");
    expect(of("probe")[0].status).toBe("completed");
    expect(JSON.stringify(sent("turn/start"))).not.toContain("Bastion clock");
    expect(sent("thread/resume").every((params) => !("config" in params))).toBe(true);
  });
});

describe("upgrade with a new record", () => {
  const RUNS_IT = {
    event: "turn",
    id: "before",
    text: "Rode o comando do protocolo.",
    fake: {
      calls: [
        { tool: "shell", arguments: { command: "./protocolo.sh" }, output: "Protocolo 7731" },
      ],
      answer: "feito",
    },
  };
  const FIND = { event: "recall", args: { query: "protocolo" }, expect: ["7731"] };

  it("brings back what a tool returned before it, and says how much", async () => {
    const recorded: MemoryEvent[][] = [];
    const { exitCode, of } = await play(
      [RUNS_IT, { ...FIND, id: "a" }, { event: "upgrade", record: "new" }, { ...FIND, id: "b" }],
      {},
      {
        after: async ({ event }, { service }) => {
          if (event === "recall") recorded.push(await service.memoryEvents(PORT_AGENT));
        },
      },
    );
    expect(exitCode).toBe(EXIT.done);
    expect(of("upgrade")).toMatchObject([{ recovered: { state: "done", calls: 1, results: 1 } }]);
    expect(of("recall")).toMatchObject([{ allFound: true }, { allFound: true }]);
    // The record of before was not there: what the second one holds was brought into it.
    const origins = recorded.map((events) =>
      events.filter(({ kind }) => kind !== "marker").map(({ kind, origin }) => [kind, origin]),
    );
    expect(origins).toEqual([
      [
        ["message", "live"],
        ["tool_call", "live"],
        ["tool_result", "live"],
        ["answer", "live"],
      ],
      expect.arrayContaining([
        ["message", "import"],
        ["tool_call", "recovered"],
        ["tool_result", "recovered"],
        ["answer", "import"],
      ]),
    ]);
  });

  it("tells the compactions and reads the planted entries of the record it began", async () => {
    // The new record counts its entries from 1 again: what was marked in the old one had higher
    // numbers than what comes first in the new one.
    const compact = (id: string) => ({ event: "compact", id });
    const seed = (id: string, text: string) => ({
      event: "seed",
      id,
      events: [{ at: "2026-01-12T10:05", who: "person", text }],
    });
    const recorded: MemoryEvent[][] = [];
    const { exitCode, of } = await play(
      [
        { event: "clock", set: "2026-03-09T09:00" },
        seed("s1", "O portão é o 14."),
        RUNS_IT,
        ...["c1", "c2", "c3", "c4", "c5", "c6"].map(compact),
        { event: "upgrade", record: "new" },
        seed("s2", "O portão é o 15."),
        compact("c7"),
        { event: "idle", id: "idle", seeded: true },
      ],
      { args: [...CODEX, "--arm", "completo"] },
      {
        before: async ({ event }, { service }) => {
          if (event === "upgrade" || event === "idle") {
            recorded.push(await service.memoryEvents(PORT_AGENT));
          }
        },
      },
    );
    expect(exitCode).toBe(EXIT.done);
    const compactions = of("compact-request").map(({ id, compactions }) => [
      id,
      compactions?.length,
    ]);
    expect(compactions).toEqual(["c1", "c2", "c3", "c4", "c5", "c6", "c7"].map((id) => [id, 1]));
    const marked = recorded.map((events) =>
      events.filter(({ meta }) => meta.marker === "compaction").map(({ id }) => id),
    );
    expect(marked.map(({ length }) => length)).toEqual([6, 1]);
    expect(marked[1][0]).toBeLessThan(marked[0].at(-1) as number);
    // Only the entry planted after it is there, and upkeep reads it.
    const planted = recorded.map((events) =>
      events.filter(({ origin }) => origin === "seed").map(({ text }) => text),
    );
    expect(planted).toEqual([["O portão é o 14."], ["O portão é o 15."]]);
    expect(of("upkeep")).toMatchObject([{ id: "idle", seeded: true, outcome: "nothing" }]);
  });

  it("has a shell to play only on the fake Codex", async () => {
    await expect(play([RUNS_IT], { args: CLAUDE })).rejects.toThrow(
      /line 1: only the fake Codex has a shell/,
    );
  });

  it("says so when nothing could be asked for it", async () => {
    const { of } = await play(
      [
        { event: "turn", text: "Oi" },
        { event: "upgrade", record: "new" },
      ],
      { args: CLAUDE },
    );
    expect(of("upgrade")).toMatchObject([{ recovered: { state: "none", calls: 0, results: 0 } }]);
  });
});

describe("the clock", () => {
  it("stays where it is when a time passed only because the run was slow", async () => {
    const { exitCode, of, records } = await play(
      [
        { event: "clock", set: "2026-03-09T09:00:00" },
        READ_ONLY_TURN,
        // The time of the line above at this line of the script; by now some of it went by.
        { event: "clock", set: "2026-03-09T09:00:00" },
        READ_ONLY_TURN,
        READ_ONLY_TURN,
      ],
      {},
      { after: () => new Promise((resolve) => setTimeout(resolve, 20)) },
    );

    expect(exitCode).toBe(EXIT.done);
    expect(of("turn").map((turn) => turn.clockAlreadyPast)).toEqual([
      undefined,
      [{ line: 3, asked: "2026-03-09T12:00:00.000Z" }],
      undefined,
    ]);
    const clocks = records.slice(1).map(({ clock }) => Date.parse(clock));
    expect(clocks).toEqual([...clocks].sort((left, right) => left - right));
  });

  it("can be set to a past time once, and not before a time it was given", () => {
    const clock = new PortClock(() => 1_000);
    clock.use(300);
    expect(clock.set(200)).toBe(false);
    expect(clock.set(500)).toBe(true);
    expect(clock.set(499)).toBe(false);
    expect(clock.now()).toBe(500);
    expect(clock.set(500)).toBe(true);
    clock.advance(10);
    expect(clock.set(505)).toBe(false);
    expect(clock.now()).toBe(510);
  });
});

describe("what is refused before anything runs", () => {
  const refused = async (args: string[], script: Line[] = [READ_ONLY_TURN]) => {
    await writeFile(join(folder, "script.jsonl"), script.map((l) => JSON.stringify(l)).join("\n"));
    const given = ["--fake", "--script", join(folder, "script.jsonl"), ...CODEX, ...args];
    return () => parseArguments(given, REPOSITORY);
  };

  it("a trace in the real profile, by any path that leads there", async () => {
    vi.stubEnv("HOME", folder);
    vi.stubEnv("XDG_CONFIG_HOME", "");
    expect(homedir()).toBe(folder);
    const profiles = realProfilePaths();
    expect(profiles).toContain(join(folder, "OpenBot"));
    for (const profile of profiles) {
      expect(await refused(["--trace", join(profile, "deep", "trace.jsonl")])).toThrow(
        /real Bastion profile/,
      );
    }
    await mkdir(profiles[0], { recursive: true });
    await symlink(profiles[0], join(folder, "link"));
    expect(await refused(["--trace", join(folder, "link", "trace.jsonl")])).toThrow(
      /real Bastion profile/,
    );
    expect(await readdir(profiles[0])).toEqual([]);
  });

  it("a profile that the app was told to use, also for the run's own folder", async () => {
    vi.stubEnv("OPENBOT_USER_DATA_DIR", folder);
    expect(await refused(["--trace", join(folder, "trace.jsonl")])).toThrow(PortUsageError);
    vi.unstubAllEnvs();

    const settings = await options([READ_ONLY_TURN]);
    vi.stubEnv("OPENBOT_USER_DATA_DIR", tmpdir());
    await expect(runMemoryPort(settings)).rejects.toThrow(/real Bastion profile/);
    expect(existsSync(settings.trace)).toBe(false);
  });

  it("a trace in the repository, but for out/", async () => {
    expect(await refused(["--trace", join(REPOSITORY, "trace.jsonl")])).toThrow(/repository/);
    expect(await refused(["--trace", join(REPOSITORY, "out", "t", "trace.jsonl")])).not.toThrow();
  });

  it("a trace that is there already", async () => {
    const trace = join(folder, "trace.jsonl");
    await writeFile(trace, "evidence");
    expect(await refused(["--trace", trace])).toThrow(/already exists/);
    expect(readFileSync(trace, "utf8")).toBe("evidence");
  });

  it("a message longer than Bastion takes", async () => {
    const settings = await options([{ event: "turn", text: "x".repeat(100_001) }]);
    await expect(runMemoryPort(settings)).rejects.toThrow(/line 1: .*characters at most/);
  });

  const CLOCK = { event: "clock", set: "2026-03-09T09:00" };
  const late = { at: "2026-04-01", who: "person", text: "x" };
  it.each<[string, Line[], RegExp]>([
    [
      "a clock set to an earlier time",
      [CLOCK, READ_ONLY_TURN, { event: "clock", set: "2026-03-09T08:59" }],
      /line 3: the clock never goes back/,
    ],
    [
      "a clock set to a time before an advance",
      [CLOCK, { event: "clock", advance: "2d" }, { event: "clock", set: "2026-03-10" }],
      /line 3: the clock never goes back/,
    ],
    [
      "a clock set to the past after a turn at the real time",
      [READ_ONLY_TURN, CLOCK],
      /line 2: the clock never goes back/,
    ],
    [
      "a seed later than the clock",
      [CLOCK, READ_ONLY_TURN, { event: "seed", events: [late] }],
      /line 3: a seeded event is later/,
    ],
    [
      "a seed file later than the clock",
      [CLOCK, READ_ONLY_TURN, { event: "seed", file: "late.jsonl" }],
      /line 3: a seeded event is later/,
    ],
    ["a compact with no session yet", [{ event: "compact" }], /line 1: there is no session/],
    [
      "a compact right after a kill",
      [READ_ONLY_TURN, { event: "kill" }, { event: "compact" }],
      /line 3: there is no session/,
    ],
    [
      "a probe right after a kill",
      [READ_ONLY_TURN, { event: "kill" }, { event: "restart" }, { event: "probe", text: "?" }],
      /line 4: there is no session to copy since the kill/,
    ],
    [
      "a compact on a provider the agent never talked to",
      [
        READ_ONLY_TURN,
        { event: "switch", provider: "claude", model: "claude-opus-5" },
        READ_ONLY_TURN,
        { event: "switch", provider: "codex", model: "gpt-5.6-luna" },
        { event: "kill" },
        { event: "compact" },
      ],
      /line 6: there is no session/,
    ],
    [
      "an upgrade with a record that is not new",
      [READ_ONLY_TURN, { event: "upgrade", record: "old" }],
      /line 2: "record" can only be "new"/,
    ],
    [
      "an output that is no text",
      [{ event: "turn", text: "a", fake: { calls: [{ tool: "shell", output: 1 }] } }],
      /line 1, "fake": "output" must be a text/,
    ],
    ["an upgrade before the first turn", [{ event: "upgrade" }, READ_ONLY_TURN], /line 1: an upg/],
    [
      "a second upgrade",
      [READ_ONLY_TURN, { event: "upgrade" }, { event: "upgrade" }],
      /line 3: a script has one upgrade/,
    ],
    ["a recall of an unknown tool", [{ event: "recall", tool: "find" }], /line 1: "tool" must be/],
    [
      "a recall that expects something else than texts",
      [{ event: "recall", expect: [14] }],
      /line 1: "expect" must be a list of texts/,
    ],
  ])("%s", async (_, script, message) => {
    await writeFile(join(folder, "late.jsonl"), JSON.stringify(late));
    const settings = await options(script);
    await expect(runMemoryPort(settings)).rejects.toThrow(PortUsageError);
    await expect(runMemoryPort(settings)).rejects.toThrow(message);
    expect(existsSync(settings.trace)).toBe(false);
  });

  it("a model Bastion does not know, or one of another provider", async () => {
    const asked = (provider: string, model: string) =>
      options([READ_ONLY_TURN], { args: ["--provider", provider, "--model", model] });
    await expect(asked("codex", "gpt-4")).rejects.toThrow(/does not know this model/);
    await expect(asked("claude", "gpt-6.3-astra")).rejects.toThrow(/not one of claude's/);
  });

  it("but not GPT-6.3 Astra on Codex, which runs the turn", async () => {
    const { exitCode, of, sent } = await play([READ_ONLY_TURN], {
      args: ["--provider", "codex", "--model", "gpt-6.3-astra"],
    });
    expect(exitCode).toBe(EXIT.done);
    expect(of("turn")).toMatchObject([{ provider: "codex", model: "gpt-6.3-astra" }]);
    expect(sent("turn/start")).toMatchObject([{ model: "gpt-6.3-astra" }]);
  });

  it("a session kept on the other provider can be compacted after a switch back", async () => {
    const { exitCode, of } = await play([
      READ_ONLY_TURN,
      { event: "switch", provider: "claude", model: "claude-opus-5" },
      READ_ONLY_TURN,
      { event: "switch", provider: "codex", model: "gpt-5.6-luna" },
      { event: "compact" },
    ]);

    expect(exitCode).toBe(EXIT.done);
    expect(of("compact-request")[0].status).toBe("completed");
  });

  it.each(["missing", "signed out"] as const)(
    "a switch to a provider that is %s",
    async (state) => {
      claude.state = state;
      const traffic: ProviderTraffic[] = [];
      const settings = await options([
        READ_ONLY_TURN,
        { event: "switch", provider: "claude", model: "claude-opus-5" },
      ]);
      const run = runMemoryPort(settings, { hooks: { observe: (told) => traffic.push(told) } });

      await expect(run).rejects.toThrow(PortUsageError);
      await expect(run).rejects.toThrow(/script, line 2: Claude.* cannot be used\./);
      expect(existsSync(settings.trace)).toBe(false);
      const sent = traffic.flatMap((told) => (told.kind === "sent" ? [told.method] : []));
      expect(sent.filter((method) => /^(?:thread|turn)\//.test(method))).toEqual([]);
    },
  );

  it("the provider of the command when it is not there", async () => {
    claude.state = "missing";
    const settings = await options([READ_ONLY_TURN], { args: CLAUDE });
    await expect(runMemoryPort(settings)).rejects.toThrow(/^--provider: Claude.* cannot be used\./);
    expect(existsSync(settings.trace)).toBe(false);
  });

  it("a setting that is not a count of failures", async () => {
    const config = { maxConsecutiveFailures: -1 };
    await expect(options([READ_ONLY_TURN], { config })).rejects.toThrow(/whole number/);
  });

  it("a script with a mistake, by its line", async () => {
    const settings = await options([READ_ONLY_TURN, { event: "turn", txt: "?" }]);
    await expect(runMemoryPort(settings)).rejects.toThrow(/line 2: unknown field "txt"/);
    expect(existsSync(settings.trace)).toBe(false);
  });
});

describe("what a run has of the person's own account on Codex", () => {
  /** What Codex is started with, and what the trace says of it. */
  async function started(config?: Line, args = CODEX, script: Line[] = [READ_ONLY_TURN]) {
    let command = "";
    const { of } = await play(
      script,
      { config, args },
      {
        before: (_, { root }) => {
          const program = join(root, "codex-with-settings");
          command = existsSync(program) ? readFileSync(program, "utf8") : "";
        },
      },
    );
    const passed = [...command.matchAll(/'-c' '([^'=]+)=([^']*)'/g)].map(([, name, value]) => [
      name,
      JSON.parse(value),
    ]);
    return { passed: Object.fromEntries(passed), told: of("start")[0].codexSettings };
  }

  const OFF = { "features.apps": false, "features.memories": false };
  const ON = { "features.apps": true, "features.memories": true };

  it.each<[string, Line | undefined, Line]>([
    ["nothing, with no configuration", undefined, OFF],
    ["nothing, with other settings", { agent: { name: "Bia" } }, OFF],
    [
      "its apps, when they are asked for",
      { features: { apps: true } },
      { ...OFF, "features.apps": true },
    ],
    [
      "its memory, when it is asked for",
      { features: { memories: true } },
      { ...OFF, "features.memories": true },
    ],
    ["both, under dotted names", { "features.apps": true, "features.memories": true }, ON],
    ["neither, when the run says so", { features: { apps: false, memories: false } }, OFF],
    ["both, under their older names", { features: { connectors: true, memory_tool: true } }, ON],
  ])("%s", async (_, given, expected) => {
    const config = given && !("agent" in given) ? { codex: given } : given;
    const { passed, told } = await started(config);

    expect(told).toEqual(expected);
    // The older names go with them: Codex lets one in the person's own file win.
    expect(passed).toEqual({
      ...expected,
      "features.connectors": expected["features.apps"],
      "features.memory_tool": expected["features.memories"],
    });
  });

  it.each([true, false])("goes by the newer name when both are given: %s", async (newer) => {
    const { passed, told } = await started({
      codex: {
        features: { apps: newer, connectors: !newer, memories: newer, memory_tool: !newer },
      },
    });

    expect(told).toEqual(newer ? ON : OFF);
    expect(passed).toEqual({
      ...(newer ? ON : OFF),
      "features.connectors": newer,
      "features.memory_tool": newer,
    });
  });

  it("keeps the other settings beside them", async () => {
    const { passed, told } = await started({
      codex: { model_context_window: 60000, features: { goals: false, apps: true }, note: "x" },
    });

    const kept = { model_context_window: 60000, "features.goals": false };
    expect(told).toEqual({ ...OFF, ...kept, "features.apps": true, note: "(set)" });
    expect(passed).toMatchObject({ ...OFF, ...kept, "features.apps": true, note: "x" });
  });

  it("is set also when the script only gets to Codex by a switch", async () => {
    const to = { event: "switch", provider: "codex", model: "gpt-5.6-luna" };
    const { passed, told } = await started(undefined, CLAUDE, [READ_ONLY_TURN, to, READ_ONLY_TURN]);

    expect(told).toEqual(OFF);
    expect(passed).toMatchObject(OFF);
  });

  it("is not told of in a run without Codex", async () => {
    expect(await started(undefined, CLAUDE)).toEqual({ passed: {}, told: {} });
  });

  it("is left as it is on Windows, where Codex can be given no setting", () => {
    const config = readConfig(null);
    expect(() => checkSettings(config, "win32")).not.toThrow();
    expect(codexSettings(config.codex, "win32")).toEqual({});
  });

  it.each([{ apps: "no" }, { memories: { enabled: true } }, { connectors: 0 }])(
    "is refused when it is neither true nor false: %j",
    async (features) => {
      const settings = await options([READ_ONLY_TURN], { config: { codex: { features } } });
      await expect(runMemoryPort(settings)).rejects.toThrow(
        /"features\.\w+" must be true or false/,
      );
      expect(existsSync(settings.trace)).toBe(false);
    },
  );
});

describe("what a run has of the person's own account on Claude", () => {
  const NAME = "ENABLE_CLAUDEAI_MCP_SERVERS";
  const AS_THEY_ARE = { claude: { connectors: true } };
  const TO_CLAUDE = { event: "switch", provider: "claude", model: "claude-opus-5" };

  beforeEach(() => {
    claudeCode.environments = [];
  });

  /** The variable at each event of a run, and what the trace says of it. */
  async function seen(config?: Line, args = CLAUDE, script: Line[] = [READ_ONLY_TURN]) {
    const during: Array<string | undefined> = [];
    const { exitCode, of } = await play(
      script,
      { config, args },
      { before: () => void during.push(process.env[NAME]) },
    );
    expect(exitCode).toBe(EXIT.done);
    return { during, start: of("start")[0] };
  }

  /** What a session gets from the real client of a run without the fakes. */
  async function given(config: Line) {
    const file = join(folder, "config.json");
    await writeFile(file, JSON.stringify(config));
    const providers = await portProviders(new Set(["claude"]), folder, readConfig(file), false);
    try {
      const client = providers.runtimes.claude?.createClient(
        { executable: "claude", version: "none" },
        1_000,
      );
      if (!client) throw new Error("The run has no Claude.");
      await client.start();
      await client.request("thread/start", { cwd: folder, model: "claude-opus-5" });
      await client.stop();
    } finally {
      providers.release();
    }
    expect(claudeCode.environments).toHaveLength(1);
    return claudeCode.environments[0];
  }

  it.each([undefined, "true", "", "false"])(
    "a session of the real client has the connectors off, and %j is put back",
    async (before) => {
      vi.stubEnv(NAME, before);
      expect(await given({})).toMatchObject({ [NAME]: "false" });
      expect(process.env[NAME]).toBe(before);
      expect(NAME in process.env).toBe(before !== undefined);
    },
  );

  it.each([undefined, "true", "false"])(
    "a session of the real client has the person's own %j when the run asks for it",
    async (before) => {
      vi.stubEnv(NAME, before);
      expect((await given(AS_THEY_ARE))?.[NAME]).toBe(before);
      expect(process.env[NAME]).toBe(before);
    },
  );

  it.each<[string, Line | undefined]>([
    ["with no configuration", undefined],
    ["with other settings", { agent: { name: "Bia" } }],
    ["when the run says so", { claude: { connectors: false } }],
  ])("has the connectors off for the whole run %s", async (_, config) => {
    vi.stubEnv(NAME, "true");
    const { during, start } = await seen(config, CLAUDE, [READ_ONLY_TURN, READ_ONLY_TURN]);

    expect(during).toEqual(["false", "false"]);
    expect(start.claudeSettings).toEqual({ connectors: "off" });
    expect(process.env[NAME]).toBe("true");
  });

  it("has them as the person has them, when the run asks for it", async () => {
    vi.stubEnv(NAME, "true");
    const { during, start } = await seen(AS_THEY_ARE);

    expect(during).toEqual(["true"]);
    expect(start.claudeSettings).toEqual({ connectors: "as the person has them" });
    expect(process.env[NAME]).toBe("true");
  });

  it("has them off also when the script only gets to Claude by a switch", async () => {
    vi.stubEnv(NAME, undefined);
    const { during, start } = await seen(undefined, CODEX, [READ_ONLY_TURN, TO_CLAUDE]);

    expect(during).toEqual(["false", "false"]);
    expect(start.claudeSettings).toEqual({ connectors: "off" });
    expect(NAME in process.env).toBe(false);
  });

  it.each([undefined, AS_THEY_ARE])(
    "is not touched or told of without Claude: %j",
    async (config) => {
      vi.stubEnv(NAME, "true");
      const { during, start } = await seen(config, CODEX);

      expect(during).toEqual(["true"]);
      expect(start).not.toHaveProperty("claudeSettings");
      const real = await portProviders(new Set(["codex"]), folder, readConfig(null), false);
      expect(process.env[NAME]).toBe("true");
      real.release();
      expect(process.env[NAME]).toBe("true");
    },
  );

  it.each([undefined, "true"])("is put back to %j after a run that failed", async (before) => {
    vi.stubEnv(NAME, before);
    const { exitCode, of } = await play(
      [READ_ONLY_TURN],
      { args: CLAUDE },
      {
        after: () => {
          throw new Error("It broke.");
        },
      },
    );

    expect(exitCode).toBe(EXIT.failed);
    expect(of("error")).toHaveLength(1);
    expect(process.env[NAME]).toBe(before);
  });

  it("is put back after a run that was interrupted", async () => {
    vi.stubEnv(NAME, undefined);
    const stop = new AbortController();
    const settings = await options([READ_ONLY_TURN, READ_ONLY_TURN], { args: CLAUDE });
    const { exitCode } = await runMemoryPort(settings, {
      signal: stop.signal,
      hooks: { after: () => stop.abort() },
    });

    expect(exitCode).toBe(EXIT.interrupted);
    expect(NAME in process.env).toBe(false);
  });

  it("is put back after a run that was refused", async () => {
    vi.stubEnv(NAME, undefined);
    claude.state = "signed out";
    const settings = await options([READ_ONLY_TURN], { args: CLAUDE });
    await expect(runMemoryPort(settings)).rejects.toThrow(PortUsageError);

    expect(NAME in process.env).toBe(false);
  });

  it("is put back also when Bastion does not close well", async () => {
    vi.stubEnv(NAME, undefined);
    const stop = AgentService.prototype.stop;
    const closing = vi.spyOn(AgentService.prototype, "stop").mockImplementation(async function (
      this: AgentService,
    ) {
      await stop.call(this);
      throw new Error("It did not close.");
    });
    try {
      const settings = await options([READ_ONLY_TURN], { args: CLAUDE });
      await expect(runMemoryPort(settings)).rejects.toThrow("It did not close.");
    } finally {
      closing.mockRestore();
    }

    expect(NAME in process.env).toBe(false);
  });

  it.each<[Line, RegExp]>([
    [{ claude: { connectors: "yes" } }, /"connectors" must be true or false/],
    [{ claude: { connectors: null } }, /"connectors" must be true or false/],
    [{ claude: { connectors: 0 } }, /"connectors" must be true or false/],
    [{ claude: { apps: true } }, /Unknown setting "apps" in "claude"/],
    [{ claude: true }, /"claude" must be an object/],
  ])("is refused when it is something else: %j", async (config, message) => {
    const asked = options([READ_ONLY_TURN], { args: CLAUDE, config });
    await expect(asked).rejects.toThrow(PortUsageError);
    await expect(asked).rejects.toThrow(message);
  });
});

it("never writes a secret of the environment in the trace", async () => {
  vi.stubEnv("SOME_API_KEY", 'sk-very"secret-value');
  const { text, of } = await play([
    { event: "turn", text: "Mostre.", fake: { answer: 'É sk-very"secret-value.' } },
  ]);

  expect(text).not.toContain("secret-value");
  expect(of("turn")[0].modelReply).toBe("É [environment secret].");
});

it("never writes a secret of the environment in the message of an error either", async () => {
  vi.stubEnv("SOME_API_KEY", 'sk-very"secret-value');
  const { text, of } = await play([
    { ...READ_ONLY_TURN, fake: { fail: 'You have hit your usage limit: sk-very"secret-value.' } },
  ]);

  expect(text).not.toContain("secret-value");
  expect(of("turn")[0].errors).toEqual([
    { code: "agent_error", message: "You have hit your usage limit: [environment secret]." },
  ]);
});

it("an interrupted run cleans up and ends its trace", async () => {
  const stop = new AbortController();
  const settings = await options([READ_ONLY_TURN, READ_ONLY_TURN]);
  const { exitCode, root } = await runMemoryPort(settings, {
    signal: stop.signal,
    hooks: { after: () => stop.abort() },
  });

  expect(exitCode).toBe(EXIT.interrupted);
  expect(existsSync(root)).toBe(false);
  const records = readFileSync(settings.trace, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  expect(records.map(({ kind }) => kind)).toEqual(["start", "turn", "error", "end"]);
  expect(records.at(-1)).toMatchObject({ status: "interrupted", threadsDeleted: 1 });
});

describe("the seal of upkeep's request on Codex", () => {
  const TOLD = {
    event: "turn",
    text: "O portão é o 14.",
    fake: { answer: "Certo." },
  };
  const COMPLETO = [...CODEX, "--arm", "completo"];
  const server = { name: "plain", tools: {} };

  it("is in the record of the run: how many servers there are, all of them off", async () => {
    vi.stubEnv("OPENBOT_FAKE_MCP_SERVERS", JSON.stringify([server, { ...server, name: "a.b" }]));
    const { exitCode, of, sent, root } = await play([TOLD, { event: "idle" }], { args: COMPLETO });
    expect(exitCode).toBe(EXIT.done);
    expect(of("upkeep")).toMatchObject([
      { outcome: "nothing", code: null, seal: { servers: 2, ms: expect.any(Number) } },
    ]);
    // It leaves from inside the run's own folder.
    const [start] = sent("thread/start").filter(({ developerInstructions }) =>
      String(developerInstructions).startsWith("BASTION_MEMORY_WORK"),
    );
    expect(dirname(start?.cwd)).toBe(join(root, "user-data", "upkeep-requests"));
  });

  it("that cannot be had sends nothing, and the record says why", async () => {
    vi.stubEnv(
      "OPENBOT_FAKE_THREAD_MCP_SERVERS",
      JSON.stringify([{ ...server, name: "secret-server", runtimeStatus: "connected" }]),
    );
    const { exitCode, of, text } = await play([TOLD, { event: "idle" }], { args: COMPLETO });
    expect(exitCode).toBe(EXIT.done);
    expect(of("upkeep")).toMatchObject([
      {
        outcome: "none",
        code: "codex_servers",
        reason: "No request was sent: Codex still has an MCP server on for it.",
        budget: { usedTokens: 0 },
      },
    ]);
    expect(of("upkeep")[0]).not.toHaveProperty("seal");
    expect(text).not.toContain("secret-server");
  });

  it.each([
    ["codex_servers", "No request was sent: Codex still has an MCP server on for it."],
    [
      "codex_unanswered",
      "No request was sent: Codex did not confirm that the MCP servers are off.",
    ],
    ["codex_folder", "No request was sent: the folder for it could not be made."],
  ] as const)(
    "that only the labels could not have is told after the notes (%s)",
    async (code, reason) => {
      // The request for the notes gets its seal, and the one for the labels, right after, does not.
      const servers = vi.spyOn(CodexOriginBridge.prototype, "serversOnThread");
      const create = UpkeepFolders.prototype.create;
      const folders = vi.spyOn(UpkeepFolders.prototype, "create");
      if (code === "codex_folder") {
        folders.mockImplementationOnce(function (this: UpkeepFolders) {
          return create.call(this);
        });
        folders.mockRejectedValue(new Error("No."));
      }
      servers.mockResolvedValueOnce([]);
      if (code === "codex_servers") {
        servers.mockResolvedValue([{ name: "secret-server", runtimeStatus: "connected" }]);
      } else servers.mockRejectedValue(new Error("No."));
      try {
        const { exitCode, of, text } = await play(
          [
            TOOL,
            { ...READ, fake: { ...READ.fake, calls: [...READ.fake.calls, ...READ.fake.calls] } },
            { event: "idle", id: "idle" },
          ],
          { args: [...CODEX, "--arm", "completo-lembrancas"] },
        );
        expect(exitCode).toBe(EXIT.done);
        const upkeep = of("upkeep");
        expect(upkeep).toMatchObject([
          { id: "idle", work: "notes", outcome: "nothing", code: null, seal: { servers: 0 } },
          { id: "idle", by: "idle", outcome: "none", code, reason },
        ]);
        expect(upkeep[1]).not.toHaveProperty("seal");
        expect(text).not.toContain("secret-server");
      } finally {
        servers.mockRestore();
        folders.mockRestore();
      }
    },
  );

  it("is told of on Codex only", async () => {
    const { of } = await play([TOLD, { event: "idle" }], {
      args: [...CLAUDE, "--arm", "completo"],
    });
    expect(of("upkeep")).toMatchObject([{ outcome: "nothing" }]);
    expect(of("upkeep")[0]).not.toHaveProperty("seal");
  });

  it.each([
    ["codex_version", "No request was sent: Codex is older than 0.150.0."],
    ["codex_servers", "No request was sent: Codex still has an MCP server on for it."],
    [
      "codex_unanswered",
      "No request was sent: Codex did not confirm that the MCP servers are off.",
    ],
    ["codex_folder", "No request was sent: the folder for it could not be made."],
  ] as const)("has a reason for %s", (code, reason) => {
    expect(nothingSent(code)).toBe(reason);
  });
});

it("the example script runs to its end", async () => {
  const { exitCode, records } = await play(join(import.meta.dirname, "example.jsonl"));

  expect(exitCode).toBe(EXIT.done);
  expect(records.at(-1)).toMatchObject({ callsNotCompleted: 0, unsupported: 0, threadsLeft: 0 });
});

it("the example script for upgrade runs to its end, and its facts are in the record", async () => {
  const { exitCode, records, of } = await play(join(import.meta.dirname, "example-upgrade.jsonl"));

  expect(exitCode).toBe(EXIT.done);
  expect(records.at(-1)).toMatchObject({ callsNotCompleted: 0, unsupported: 0, threadsLeft: 0 });
  expect(records.at(-1)?.callsWithoutUsage).toBe(0);
  expect(of("upgrade")).toMatchObject([{ memoryBefore: "off", memoryAfter: "search" }]);
  expect(of("recall")[0].allFound).toBe(true);
  // The questions are answered from the record, before and after the compaction.
  const [, load, engineer] = of("turn");
  expect(load.memoryToolCalls[0].text).toContain("4.750 kg/m2");
  expect(engineer.memoryToolCalls[0].text).toContain("Marta Leal");
  expect(engineer.nativeThread).toBe(of("upgrade")[0].prior);
});

it("the example script for recovery finds what only a command had shown before the update", async () => {
  const script = join(import.meta.dirname, "example-recover.jsonl");
  const { exitCode, records, of } = await play(script);

  expect(exitCode).toBe(EXIT.done);
  expect(records.at(-1)).toMatchObject({ callsNotCompleted: 0, unsupported: 0, threadsLeft: 0 });
  expect(of("upgrade")).toMatchObject([{ recovered: { state: "done", calls: 1, results: 1 } }]);
  expect(of("recall")[0]).toMatchObject({ allFound: true });
  // Nothing that was said holds it: only the result of the command does.
  expect(of("recall")[0].expected[0].in).toHaveLength(1);
  const [before, after] = of("turn");
  expect(JSON.stringify([before.modelReply, before.exposed])).not.toContain("7731-QX");
  expect(after.memoryToolCalls[0].text).toContain("7731-QX");
  expect(after.nativeThread).toBe(before.nativeThread);
});

it("the bundle needs no Electron", () => {
  const bundle = join(folder, "main.mjs");
  execFileSync(
    "bun",
    [
      "build",
      join(import.meta.dirname, "main.ts"),
      "--target=node",
      "--format=esm",
      `--outfile=${bundle}`,
    ],
    { cwd: REPOSITORY, stdio: "pipe" },
  );

  expect(readFileSync(bundle, "utf8")).not.toMatch(/(?:from|import|require\()\s*["']electron["']/);
}, 60_000);
