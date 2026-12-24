// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderTraffic } from "../../src/backend/agent-service";
import type { MemoryEvent } from "../../src/backend/memory/events";
import { type PortOptions, parseArguments, realProfilePaths } from "./options";
import { EXIT, PORT_AGENT, type PortHooks, type PortView, runMemoryPort } from "./run";
import { PortUsageError } from "./script";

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
      "session_started",
      // Listed last because it carries the real time, not the scenario's: see the guide.
      "provider_switch",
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
  });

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
  });

  it.each([
    ["busca-retomada", "phase 02"],
    ["completo", "phase 02"],
    ["completo-lembrancas", "phase 03"],
  ])("%s ends before anything is asked of a provider", async (arm, phase) => {
    const { exitCode, records, sent } = await play([READ, TOOL].reverse(), {
      args: [...CODEX, "--arm", arm],
    });

    expect(exitCode).toBe(EXIT.unsupportedArm);
    expect(records.map(({ kind }) => kind)).toEqual(["start", "unsupported", "end"]);
    expect(records[1].reason).toContain(phase);
    expect(records[2]).toMatchObject({ status: "unsupported", calls: 0 });
    expect(sent("initialize")).toEqual([]);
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
      { event: "idle", minutes: 40 },
      { event: "correct" },
      { event: "withdraw" },
      { event: "delete" },
      READ_ONLY_TURN,
    ]);

    expect(exitCode).toBe(EXIT.done);
    expect(of("unsupported").map(({ event }) => event)).toEqual([
      "idle",
      "correct",
      "withdraw",
      "delete",
    ]);
    expect(of("unsupported")[0].reason).toContain("phase 02");
    expect(of("unsupported")[3].reason).toContain("phase 04");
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
      { event: "compact", reason: expect.stringContaining("decides by itself when to compact") },
      { event: "probe", reason: expect.stringContaining("cannot copy a session") },
    ]);
    expect(of("turn")).toHaveLength(2);
    expect(of("turn")[1].nativeThread).not.toBe(of("turn")[0].nativeThread);
    expect(records.at(-1)).toMatchObject({ calls: 2, callsWithoutUsage: 2, unsupported: 2 });
    await rm(join(folder, "trace.jsonl"));

    const whole = await play(script, { args: [...CLAUDE, "--arm", "contexto-cheio"] });
    expect(whole.exitCode).toBe(EXIT.unsupportedArm);
    expect(whole.records[1].reason).toContain("compacts by itself");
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

  it("a script with a mistake, by its line", async () => {
    const settings = await options([READ_ONLY_TURN, { event: "turn", txt: "?" }]);
    await expect(runMemoryPort(settings)).rejects.toThrow(/line 2: unknown field "txt"/);
    expect(existsSync(settings.trace)).toBe(false);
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

it("the example script runs to its end", async () => {
  const { exitCode, records } = await play(join(import.meta.dirname, "example.jsonl"));

  expect(exitCode).toBe(EXIT.done);
  expect(records.at(-1)).toMatchObject({ callsNotCompleted: 0, unsupported: 0, threadsLeft: 0 });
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
