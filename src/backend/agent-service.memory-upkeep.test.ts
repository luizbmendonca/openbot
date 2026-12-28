// @vitest-environment node

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryUpkeepView } from "../shared/ipc";
import type { AgentServiceOptions, MemoryObservation } from "./agent-service";
import { CODEX_SEAL_TIMEOUT_MS } from "./agent-setup-drafter";
import { CodexAppServerClient } from "./app-server-client";
import { BotStore } from "./bot-store";
import { CodexOriginBridge } from "./connections/codex-origin";
import { MailboxStore } from "./mailbox-store";
import { AgentMemory } from "./memory/agent-memory";
import { MEMORY_WORK_CURSOR } from "./memory/consolidator";
import type { MemoryEvent } from "./memory/events";
import { MemoryStore, type Registro } from "./memory/registro";
import { MEMORY_WORK_FILE, MemoryWorkStore } from "./memory/work-store";
import { UPKEEP_REQUESTS_FOLDER } from "./sealed-request";
import { protocolMessages, waitFor } from "./testing/agent-service-fakes";
import { attachHelpers, type Bastion, MemoryBench, runWorkflowStep } from "./testing/memory-bench";
import { asksForLabels, MEMORY_PROVIDERS, type MemoryProvider } from "./testing/memory-providers";
import { runningTurn, screenAtRest } from "./testing/screen";

/**
 * Memory upkeep in a real AgentService over the four provider fakes: after five quiet minutes a
 * note appears that nobody asked for, and whatever the person or the agent does comes first.
 */

/** While it is on, the upkeep file can be read and not written. */
const disk = vi.hoisted(() => ({ full: false }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      if (disk.full && String(to).endsWith("memory-work.json")) throw new Error("ENOSPC");
      return fs.rename(from, to);
    },
  };
});

const ZONE = "America/Sao_Paulo";
/** Thursday, 14:00 in São Paulo. */
const NOW = Date.parse("2026-12-24T17:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60;
const LOOK = 30_000;

const SAID = "O teto do projeto fica em R$ 35 mil.";
const NOTED = "O teto do projeto é R$ 35 mil.";
const USAGE = { inputTokens: 1_500, outputTokens: 60 };

let bench: MemoryBench;
let now: number;
let logged: string[];

beforeEach(async () => {
  now = NOW;
  disk.full = false;
  logged = [];
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.join(" ")));
  }
  // Only the looks: everything else runs on real time.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
  vi.useRealTimers();
});

const later = (minutes: number) => {
  now += minutes * MINUTE;
};
const pause = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const options = (more: AgentServiceOptions = {}): AgentServiceOptions => ({
  clock: () => now,
  timeZone: ZONE,
  ...more,
  // Off in the app until the person says: see "notes, a switch of their own".
  memory: { notes: true, ...more.memory },
});
const start = (
  provider: MemoryProvider,
  more?: AgentServiceOptions,
  before?: Parameters<MemoryBench["start"]>[2],
) => bench.start(provider, options(more), before);
const both = (one: MemoryProvider, other: MemoryProvider): AgentServiceOptions => ({
  providers: { ...one.options.providers, ...other.options.providers },
});

/** The timer comes round `times` times, each look with time to end. */
async function look(times = 1): Promise<void> {
  for (let time = 0; time < times; time += 1) {
    vi.advanceTimersByTime(LOOK);
    await pause();
  }
}
/** Looks until this many requests were made since the bench began. */
async function lookUntil(provider: MemoryProvider, requests: number): Promise<void> {
  await waitFor(async () => {
    vi.advanceTimersByTime(LOOK);
    await pause(20);
    return (await provider.workRequests()).length >= requests;
  });
}
/**
 * Waits until the agent's turn is over to its last write, which comes a while after the queue says
 * that it ended. Upkeep asks how long the agent has been quiet only of one that waits for it and
 * is idle, so when it asks and is told "not for long enough", nothing else of the turn is to come.
 * Call it before the five minutes pass. It says nothing of the screen: that is `screenAtRest`.
 */
async function turnOver(botId = "chief"): Promise<void> {
  const asked = vi.spyOn(AgentMemory.prototype, "quietFor");
  const answers = () =>
    asked.mock.results.flatMap(({ value }, index) =>
      asked.mock.calls[index]?.[0] === botId ? [value] : [],
    );
  await waitFor(
    async () => {
      await look();
      return answers().includes(false);
    },
    () =>
      `upkeep to find "${botId}" idle, and not quiet for long enough yet ` +
      `(it asked ${answers().length} times)`,
  );
  asked.mockRestore();
}
const prompts = async (provider: MemoryProvider) =>
  (await provider.workRequests()).map(({ prompt }) => prompt).join("\n");
const requested = async (provider: MemoryProvider) => (await provider.workRequests()).length;
/** Nothing is asked of the provider, however often upkeep looks. */
async function expectNoCall(provider: MemoryProvider, before = 0): Promise<void> {
  await look(3);
  expect(await requested(provider)).toBe(before);
}

async function onRecord<T>(botId: string, read: (registro: Registro) => Promise<T>): Promise<T> {
  const reader = new MemoryStore(bench.userData);
  try {
    return await read(await reader.registro(botId));
  } finally {
    await reader.close();
  }
}
const notesOf = (botId = "chief") => onRecord(botId, (registro) => registro.notes());
async function idOf(text: string, botId = "chief", limitMs?: number): Promise<number> {
  let found: MemoryEvent | undefined;
  await waitFor(
    async () => {
      found = (await bench.record(botId)).find((event) => event.text.includes(text));
      return found !== undefined;
    },
    undefined,
    limitMs,
  );
  return (found as MemoryEvent).id;
}
/** An answer that adds one decision, resting on the whole message that holds `quote`. */
async function adding(
  quote = SAID,
  text = NOTED,
  botId = "chief",
  limitMs?: number,
): Promise<string> {
  const source = await idOf(quote, botId, limitMs);
  return JSON.stringify({
    operations: [{ op: "add", kind: "decision", text, source_id: source, quote }],
  });
}
const fileText = () => readFile(join(bench.userData, MEMORY_WORK_FILE), "utf8");
const file = async () =>
  JSON.parse(await fileText()) as {
    settings: { enabled: boolean };
    day: string;
    runs: Array<Record<string, unknown>>;
    waiting: string[];
    starting?: string[];
    switchedOn?: { at: number; systemAt: number } | null;
    notesOn?: { at: number; systemAt: number } | null;
  };
/**
 * Waits until the system's clock is past the instant notes were last switched on. A message of that
 * same instant counts as sent before it and is never read, so after a switch a message that must be
 * read is sent only from here on.
 */
async function pastTheSwitch(): Promise<void> {
  let at: number | undefined;
  await waitFor(
    async () => {
      at = (await file()).notesOn?.systemAt;
      return at !== undefined && Date.now() > at;
    },
    () => `the clock to pass the switch of upkeep (${at ?? "never switched on"})`,
  );
}
const upkeepEvents = (bastion: Bastion) =>
  bastion.events.filter((event) => event.type === "memory-upkeep-changed").length;
const quiet = (bastion: Bastion) => bastion.agents.getMemoryUpkeep("chief");

/** A Bastion whose agent was told the ceiling, with an answer ready that notes it. */
async function told(
  provider: MemoryProvider,
  more?: AgentServiceOptions,
  before?: Parameters<MemoryBench["start"]>[2],
): Promise<Bastion> {
  const bastion = await start(provider, more, before);
  await bastion.agent("chief");
  await bastion.turn("chief", SAID);
  await provider.work({ answer: await adding(), usage: USAGE });
  return bastion;
}
/** The same, five minutes later, with the run's model asked and not answering yet. */
async function working(provider: MemoryProvider, more?: AgentServiceOptions): Promise<Bastion> {
  const bastion = await told(provider, more);
  await provider.work({ answer: await adding(), usage: USAGE, hold: true });
  later(5);
  await lookUntil(provider, 1);
  return bastion;
}
/** The model answers now, whether anybody still listens or not. */
async function released(provider: MemoryProvider): Promise<void> {
  // An agent that was deleted has no record: the wait for its entry gives up.
  const answer = await adding(SAID, NOTED, "chief", 3_000).catch(() => "");
  await provider.work({ answer, usage: USAGE });
  await pause(80);
}

/** Holds whoever waits for `opened` until `open` is called. */
function gate() {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open: () => open(), opened };
}

describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
  it("notes what was said after five quiet minutes, and tells the next turn", async () => {
    const provider = await bench.provider(name);
    const bastion = await told(provider);
    // Gemini says once, with its first turn, which folders it cannot open.
    const errors = bastion.errors();
    // The screen gets the end of a turn a moment after the queue does: what it shows is read then.
    await waitFor(
      () =>
        bastion
          .shown("chief")
          ?.messages.some((message) => message.delivery?.status === "completed") === true,
    );
    const shown = structuredClone(bastion.shown("chief")?.messages);
    const sessions = (await provider.sessions()).length;
    const agents = bastion.agents.listBots().map(({ id }) => id);
    later(4.9);
    await expectNoCall(provider);
    later(0.1);
    await lookUntil(provider, 1);
    await waitFor(async () => (await notesOf()).length === 1);

    const [note] = await notesOf();
    expect(note).toMatchObject({ text: NOTED, kind: "decision", origin: "consolidator" });
    expect(note?.sources).toMatchObject([{ quote: SAID }]);
    const [request] = await provider.workRequests();
    expect(request).toMatchObject(
      {
        codex: { model: "gpt-5.6-luna", effort: "low" },
        claude: { model: "claude-haiku-4-5", effort: null },
        copilot: { model: "gpt-5.4", effort: "low" },
        gemini: { model: "auto" },
      }[name],
    );
    expect(request?.system.split("\n")[0]).toBe("BASTION_MEMORY_WORK");
    expect(request?.prompt).toContain(`person: ${SAID}`);

    // It is nobody's conversation.
    await waitFor(async () => (await quiet(bastion)).working === null);
    expect(bastion.shown("chief")?.messages).toEqual(shown);
    expect((await provider.sessions()).length).toBe(sessions);
    expect(bastion.agents.listBots().map(({ id }) => id)).toEqual(agents);
    expect(JSON.stringify(await bench.record("chief"))).not.toContain("BASTION_MEMORY_WORK");
    expect(
      (await bastion.agents.readConversation("chief")).messages.map(({ text }) => text),
    ).toEqual(shown?.map(({ text }) => text));
    expect(bastion.errors()).toEqual(errors);

    const view = await quiet(bastion);
    expect(view).toMatchObject({ usable: true, enabled: true, estimated: name === "gemini" });
    if (name === "gemini") expect(view.usedTokens).toBeGreaterThan(0);
    else expect(view.usedTokens).toBe(1_560);
    expect(view.agentTokens).toBe(view.usedTokens);

    // Read once, and the agent is told of the note in its next turn.
    later(10);
    await expectNoCall(provider, 1);
    await bastion.turn("chief", "Bom dia");
    const sent = (await provider.turnTexts()).at(-1) ?? "";
    expect(sent).toMatch(/\[Bastion notebook( changes)?\]/);
    expect(sent).toContain(NOTED);
  });

  it("ends at once when a message comes, whose turn waits for nothing", async () => {
    const provider = await bench.provider(name);
    const bastion = await working(provider);
    const errors = bastion.errors();
    expect((await quiet(bastion)).working).toEqual({ botId: "chief", name: expect.any(String) });
    // The model still holds its answer while this turn runs to its end.
    await bastion.turn("chief", "Qual é o prazo?");
    await waitFor(async () => (await quiet(bastion)).working === null);
    expect((await file()).runs).toMatchObject([
      { outcome: "stopped", estimated: true, accepted: 0, botId: "chief" },
    ]);
    expect((await file()).runs[0]?.inputTokens).toBeGreaterThan(500);
    await released(provider);
    expect(await notesOf()).toEqual([]);
    expect(bastion.errors()).toEqual(errors);
    expect(logged).toEqual([]);

    // Nothing of it was lost: the next quiet moment reads both messages.
    later(5);
    await lookUntil(provider, 2);
    const prompt = (await provider.workRequests())[1]?.prompt;
    expect(prompt).toContain(SAID);
    expect(prompt).toContain("Qual é o prazo?");
    await waitFor(async () => (await notesOf()).length === 1);
  });
});

it("on Codex, runs without the account's apps and Codex's own memory, by every name of them", async () => {
  const provider = await bench.provider("codex");
  await working(provider);

  const starts = (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string))
    .filter(({ method }) => method === "thread/start")
    .map(
      ({ params }) => params as { developerInstructions: string; config?: Record<string, unknown> },
    );
  const isUpkeep = (start: (typeof starts)[number]) =>
    start.developerInstructions.startsWith("BASTION_MEMORY_WORK");
  const names = ["apps", "connectors", "memories", "memory_tool"].map((name) => `features.${name}`);
  // Codex's own provider brings these two: a search would carry words of the excerpts.
  const provided = { web_search: "disabled", "features.image_generation": false };
  // An older name that is true in the person's own file wins over the newer one set to false.
  expect(starts.filter(isUpkeep).map(({ config }) => config)).toEqual([
    expect.objectContaining({
      ...Object.fromEntries(names.map((name) => [name, false])),
      ...provided,
    }),
  ]);
  // The agent's own session has what the person's settings say: Bastion names none of them there.
  const own = starts.filter((start) => !isUpkeep(start));
  expect(own).toHaveLength(1);
  expect(
    [...names, ...Object.keys(provided)].filter((name) => name in (own[0]?.config ?? {})),
  ).toEqual([]);
});

describe("a Codex that lists other models only", () => {
  it("asks Codex for Luna also when its list does not have it", async () => {
    const other = "gpt-5.6-sol";
    process.env.OPENBOT_FAKE_MODEL_LIST = JSON.stringify([
      {
        model: other,
        displayName: "GPT-5.6 Sol",
        isDefault: true,
        defaultReasoningEffort: "high",
        supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
      },
    ]);
    const provider: MemoryProvider = { ...(await bench.provider("codex")), model: other };
    const bastion = await told(provider);
    expect(bastion.store.find("chief")?.model).toBe(other);
    expect(bastion.agents.listModels().map(({ id }) => id)).not.toContain("gpt-5.6-luna");
    later(5);
    await lookUntil(provider, 1);
    const requests = await provider.workRequests();
    expect(requests.map(({ model, effort }) => ({ model, effort }))).toEqual([
      { model: "gpt-5.6-luna", effort: "low" },
    ]);
    await waitFor(async () => (await notesOf()).length === 1);
    expect(bastion.errors()).toEqual([]);
  });
});

describe("the sealed request on Codex", () => {
  const plain = { name: "plain", authStatus: "unsupported", tools: { read: { name: "read" } } };
  const requestsFolder = () => join(bench.userData, UPKEEP_REQUESTS_FOLDER);
  const servers = (...list: object[]) => {
    process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify(list);
  };
  const upkeepStarts = async () =>
    (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string)).flatMap(
      ({ method, params }) => {
        const start = params as {
          cwd: string;
          developerInstructions?: string;
          config: Record<string, unknown>;
        };
        return method === "thread/start" &&
          start.developerInstructions?.startsWith("BASTION_MEMORY_WORK")
          ? [start]
          : [];
      },
    );

  it("runs in a new folder of its own, with every server and the sub-agent off", async () => {
    // What a crash left: gone before anything is asked.
    await mkdir(join(requestsFolder(), "request-left", ".codex"), { recursive: true });
    servers(plain, { ...plain, name: "corp.tools" });
    const provider = await bench.provider("codex");
    const bastion = await working(provider);
    const [start] = await upkeepStarts();
    expect(dirname(start?.cwd ?? "")).toBe(requestsFolder());
    expect(await readdir(requestsFolder())).toHaveLength(1);
    expect(await readdir(start?.cwd ?? "")).toEqual([]);
    expect(start?.config).toMatchObject({
      "agents.enabled": false,
      "features.goals": false,
      mcp_servers: { plain: { enabled: false }, "corp.tools": { enabled: false } },
    });

    await released(provider);
    await waitFor(async () => (await notesOf()).length === 1);
    await waitFor(async () => (await quiet(bastion)).working === null);
    expect(await readdir(requestsFolder())).toEqual([]);
  });

  it("sends nothing while Codex says a server is on, and names it nowhere", async () => {
    process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS = JSON.stringify([
      { ...plain, name: "secret-server", runtimeStatus: "connected" },
    ]);
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    later(5);
    await waitFor(async () => {
      await look();
      return (await upkeepStarts()).length > 0;
    });
    // The attempt is over once upkeep says that it waits.
    await waitFor(async () => (await quiet(bastion)).blocked !== undefined);
    await waitFor(async () => (await quiet(bastion)).working === null);
    await expectNoCall(provider);
    expect(await notesOf()).toEqual([]);
    expect(await readdir(requestsFolder())).toEqual([]);
    expect(JSON.stringify([logged, bastion.errors(), await fileText()])).not.toContain(
      "secret-server",
    );

    // It waits: no run, no try and no other attempt in the five minutes.
    expect(logged).toEqual(["Memory upkeep is waiting (codex_servers)."]);
    expect((await quiet(bastion)).blocked).toEqual({ reason: "codex_servers" });
    expect(await file()).toMatchObject({ runs: [], waiting: ["chief"] });
    expect(await onRecord("chief", (registro) => registro.getMeta("work.tries"))).toBeNull();
    expect(await upkeepStarts()).toHaveLength(1);
    later(5);
    await waitFor(async () => {
      await look();
      return (await upkeepStarts()).length === 2;
    });
    expect(logged).toHaveLength(1);

    // The person turned the server off and opened Bastion again: nothing was lost.
    await bastion.agents.stop();
    delete process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS;
    const again = await start(provider);
    later(5);
    await lookUntil(provider, 1);
    expect(await prompts(provider)).toContain(SAID);
    await waitFor(async () => (await notesOf()).length === 1);
    expect(await quiet(again)).not.toHaveProperty("blocked");
  });

  it("sends nothing while Codex does not list its servers, and goes on once it does", async () => {
    // The time it is given is real, and long: here it is over sooner.
    const listed = CodexOriginBridge.prototype.serversOnThread;
    vi.spyOn(CodexOriginBridge.prototype, "serversOnThread").mockImplementation(function (
      this: CodexOriginBridge,
      threadId,
    ) {
      return listed.call(this, threadId, 50);
    });
    process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS = "hang";
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    const events = upkeepEvents(bastion);
    const codes: unknown[] = [];
    const ended = (code: unknown) => codes.push(code);
    expect(await bastion.agents.runUpkeep("chief", { ended })).toEqual([]);
    expect(codes).toEqual(["codex_unanswered"]);
    expect(logged).toEqual(["Memory upkeep is waiting (codex_unanswered)."]);
    await waitFor(() => upkeepEvents(bastion) > events);
    expect((await quiet(bastion)).blocked).toEqual({ reason: "codex_unanswered" });
    expect(await file()).toMatchObject({ runs: [], waiting: ["chief"] });
    expect(await requested(provider)).toBe(0);
    expect(await readdir(requestsFolder())).toEqual([]);

    vi.mocked(CodexOriginBridge.prototype.serversOnThread).mockResolvedValue([]);
    expect(await bastion.agents.runUpkeep("chief", { ended })).toMatchObject([
      { outcome: "done", seal: { servers: 0, ms: expect.any(Number) } },
    ]);
    expect(await quiet(bastion)).not.toHaveProperty("blocked");
  });

  it("sends nothing when the folder cannot be made", async () => {
    // A regular file where the folder should be.
    await mkdir(bench.userData, { recursive: true });
    await writeFile(requestsFolder(), "");
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
    expect(await upkeepStarts()).toEqual([]);
    expect((await quiet(bastion)).blocked).toEqual({ reason: "codex_folder" });
    expect(logged).toEqual(["Memory upkeep is waiting (codex_folder)."]);
  });

  it("counts no request and loses no try when Codex closes right before it is made", async () => {
    process.env.OPENBOT_FAKE_MCP_CALL = "exit";
    const request = vi.spyOn(CodexAppServerClient.prototype, "request");
    const open = MemoryStore.prototype.registro;
    const records: Registro[] = [];
    vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
      this: MemoryStore,
      botId,
    ) {
      const registro = await open.call(this, botId);
      if (!records.includes(registro)) records.push(registro);
      return registro;
    });
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    await turnOver();
    const client = request.mock.contexts.at(-1) as CodexAppServerClient;
    const threadId = bastion.store.find("chief")?.threadId;
    // The agent was idle and Codex was there when the pass began. The notes are the last thing it
    // reads before the request is made ready: Codex closes then, by itself.
    let closed = 0;
    for (const registro of records) {
      const notes = registro.notes.bind(registro);
      vi.spyOn(registro, "notes").mockImplementationOnce(async () => {
        const gone = new Promise((resolve) => client.once("exit", resolve));
        void client.request("mcpServer/tool/call", { threadId }).catch(() => undefined);
        await gone;
        closed += 1;
        return notes();
      });
    }
    logged = [];
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
    expect(closed).toBe(1);
    expect(bastion.errors()).toContain("codex_exited");
    expect(await file()).toMatchObject({ runs: [], waiting: ["chief"] });
    expect(await onRecord("chief", (registro) => registro.getMeta("work.tries"))).toBeNull();
    expect((await quiet(bastion)).usedTokens).toBe(0);
    expect(logged.filter((line) => line.startsWith("Memory upkeep failed"))).toEqual([]);

    // Codex is back by itself, and the same words go at the next look: no half hour of a failure.
    later(5);
    await lookUntil(provider, 1);
    expect(await prompts(provider)).toContain(SAID);
    await waitFor(async () => (await notesOf()).length === 1);
  });

  it("ends at once when a message comes while Codex is asked for its servers", async () => {
    process.env.OPENBOT_FAKE_THREAD_MCP_SERVERS = "hang";
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    const running = bastion.agents.runUpkeep("chief");
    await waitFor(async () => (await upkeepStarts()).length === 1);
    // Its turn ends long before the time Codex is given to answer.
    const began = performance.now();
    await bastion.turn("chief", "Qual é o prazo?");
    expect(await running).toEqual([]);
    expect(performance.now() - began).toBeLessThan(CODEX_SEAL_TIMEOUT_MS / 2);
    expect(await quiet(bastion)).not.toHaveProperty("blocked");
    expect((await file()).runs).toEqual([]);
    await waitFor(async () => (await readdir(requestsFolder())).length === 0);
    expect(logged).toEqual([]);
  });
});

describe("a Codex older than upkeep asks for", () => {
  const starts = async () =>
    (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string)).filter(
      ({ method, params }) =>
        method === "thread/start" &&
        JSON.stringify(params ?? {}).includes('"developerInstructions":"BASTION_MEMORY_WORK'),
    );

  it.each(["0.144.1", "0.149.0"])(
    "(%s) is sent nothing, and what is said meanwhile is not sent after the update",
    async (version) => {
      process.env.OPENBOT_FAKE_CODEX_VERSION = version;
      const provider = await bench.provider("codex");
      const forget = vi.spyOn(MemoryWorkStore.prototype, "forget");
      let bastion = await told(provider);
      expect((await quiet(bastion)).blocked).toEqual({
        reason: "codex_version",
        version,
        minimum: "0.150.0",
      });
      later(5);
      await waitFor(async () => {
        await look();
        // Its first save makes the file, and on a slow disk that ends after the first looks.
        const saved = await fileText().then(
          () => true,
          () => false,
        );
        return saved && (await file()).waiting.length === 0;
      });
      expect(await starts()).toEqual([]);
      expect(await file()).toMatchObject({ runs: [], waiting: [] });
      expect(forget).not.toHaveBeenCalled();
      const codes: unknown[] = [];
      const ended = (code: unknown) => codes.push(code);
      expect(await bastion.agents.runUpkeep("chief", { ended })).toEqual([]);
      expect(codes).toEqual(["codex_version"]);
      expect(logged).toEqual([]);

      await bastion.agents.stop();
      process.env.OPENBOT_FAKE_CODEX_VERSION = "0.150.0";
      bastion = await start(provider);
      expect(await quiet(bastion)).not.toHaveProperty("blocked");
      const marked = Date.now();
      await waitFor(() => Date.now() > marked);
      later(1);
      await bastion.turn("chief", "Agora pode anotar.");
      later(5);
      await lookUntil(provider, 1);
      const sent = await prompts(provider);
      expect(sent).toContain("Agora pode anotar.");
      expect(sent).not.toContain(SAID);
    },
  );

  it("still talks, remembers, resumes and notes what it is asked to", async () => {
    process.env.OPENBOT_FAKE_CODEX_VERSION = "0.144.1";
    const provider = await bench.provider("codex");
    let bastion = await told(provider);
    const asked = "lembre que o prazo é sexta";
    await bastion.turn("chief", asked, {
      calls: [
        {
          namespace: "bastion_notebook",
          tool: "note",
          arguments: { text: "O prazo é sexta", quote: asked },
        },
        { tool: "search", arguments: { query: "teto projeto" } },
      ],
    });
    expect(await notesOf()).toMatchObject([{ origin: "agent", text: "O prazo é sexta" }]);
    expect((await provider.answers()).at(-1)).toMatchObject({
      success: true,
      text: expect.stringContaining(SAID),
    });
    await bastion.agents.stop();
    later(1);
    bastion = await start(provider);
    await bastion.turn("chief", "Bom dia");
    const sent = (await provider.turnTexts()).at(-1);
    expect(sent).toContain("[Bastion resume notice]");
    expect(sent).toContain("O prazo é sexta");
    expect(bastion.errors()).toEqual([]);
  });

  it("is told of to its agents only, and those on another provider are served", async () => {
    process.env.OPENBOT_FAKE_CODEX_VERSION = "0.144.1";
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const bastion = await start(codex, both(codex, claude));
    await bastion.agent("chief");
    await bastion.turn("chief", SAID);
    await bastion.store.getOrCreate("ana", "Ana");
    await bastion.agents.updateBot({ botId: "ana", model: claude.model });
    await bastion.turn("ana", "Recado da Ana.", {}, claude);
    later(5);
    await lookUntil(claude, 1);
    expect(await prompts(claude)).toContain("Recado da Ana.");
    expect(await prompts(claude)).not.toContain(SAID);
    await waitFor(async () => (await file()).waiting.length === 0);
    expect(await starts()).toEqual([]);
    expect((await quiet(bastion)).blocked).toMatchObject({ reason: "codex_version" });
    expect(await bastion.agents.getMemoryUpkeep("ana")).not.toHaveProperty("blocked");
    // The answer to a change says it too, of the agent it is about.
    expect(
      await bastion.agents.updateMemoryUpkeep({ botId: "chief", dailyLimitTokens: 200_000 }),
    ).toMatchObject({ blocked: { reason: "codex_version", version: "0.144.1" } });
  });
});

describe("an agent that is not idle", () => {
  /** With `busy` in place nothing is asked; once it is undone, the same agent is served. */
  async function expectBusy(
    provider: MemoryProvider,
    busy: () => Promise<() => Promise<unknown> | unknown>,
  ): Promise<void> {
    const undo = await busy();
    // A turn may have been read already: only what is asked from here on counts.
    later(10);
    await expectNoCall(provider);
    await undo();
    later(10);
    await lookUntil(provider, 1);
  }

  it("has a turn running", async () => {
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    await expectBusy(provider, async () => {
      await provider.script({ when: "Longo", hold: true });
      await bastion.agents.sendMessage({ botId: "chief", text: "Longo" });
      await waitFor(() => Boolean(bastion.shown("chief")?.activeTurnId));
      return async () => {
        const turnId = bastion.shown("chief")?.activeTurnId;
        await bastion.agents.interrupt("chief", String(turnId));
        await waitFor(() => bastion.shown("chief")?.activeTurnId === null);
      };
    });
  });

  it("has a turn no message started", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const threadId = bastion.store.find("chief")?.threadId;
    const tell = (method: string, turn: object) =>
      provider.claude?.client?.emit("notification", { method, params: { threadId, turn } });
    await expectBusy(provider, async () => {
      tell("turn/started", { id: "external" });
      return () => tell("turn/completed", { id: "external", status: "completed" });
    });
  });

  it("is still ending the start of a turn that is over", async () => {
    const provider = await bench.provider("claude");
    const { open, opened } = gate();
    const clear = BotStore.prototype.clearFreshSession;
    vi.spyOn(BotStore.prototype, "clearFreshSession").mockImplementation(async function (
      this: BotStore,
      ...args
    ) {
      await opened;
      return clear.apply(this, args);
    });
    await told(provider);
    await expectBusy(provider, async () => open);
  });

  it("is still recording how its turn ended", async () => {
    const provider = await bench.provider("claude");
    const { open, opened } = gate();
    const bastion = await told(provider);
    const mark = MailboxStore.prototype.markTerminal;
    vi.spyOn(MailboxStore.prototype, "markTerminal").mockImplementation(async function (
      this: MailboxStore,
      ...args
    ) {
      await mark.apply(this, args);
      await opened;
    });
    await expectBusy(provider, async () => {
      await bastion.turn("chief", "Certo?");
      return open;
    });
  });

  it("has its context compacted", async () => {
    const provider = await bench.provider("codex");
    const { open, opened } = gate();
    const request = CodexAppServerClient.prototype.request;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(async function (
      this: CodexAppServerClient,
      method,
      params,
      timeoutMs,
    ) {
      if (method === "thread/compact/start") await opened;
      return request.call(this, method, params, timeoutMs);
    } as typeof request);
    const bastion = await told(provider);
    await expectBusy(provider, async () => {
      const compacted = bastion.agents.compactNow("chief");
      await pause(100);
      return () => {
        open();
        return compacted;
      };
    });
  });

  it("has messages in a paused queue", async () => {
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    await expectBusy(provider, async () => {
      await bastion.agents.setQueuePaused("chief", true);
      await bastion.agents.sendMessage({ botId: "chief", text: "Depois" });
      return async () => {
        await bastion.agents.setQueuePaused("chief", false);
        await bastion.ended("chief", bastion.agents.listQueue("chief").deliveries.at(-1)?.id);
      };
    });
  });

  it("is served in a paused queue that holds nothing", async () => {
    const provider = await bench.provider("codex");
    const bastion = await told(provider);
    await bastion.agents.setQueuePaused("chief", true);
    later(5);
    await lookUntil(provider, 1);
  });

  it("has a turn starting whose write to the mailbox is late", async () => {
    const provider = await bench.provider("claude");
    const { open, opened } = gate();
    const bastion = await told(provider);
    const mark = MailboxStore.prototype.markStarting;
    vi.spyOn(MailboxStore.prototype, "markStarting").mockImplementation(async function (
      this: MailboxStore,
      ...args
    ) {
      await opened;
      return mark.apply(this, args);
    });
    await expectBusy(provider, async () => {
      const sent = await bastion.agents.sendMessage({ botId: "chief", text: "Oi" });
      return async () => {
        open();
        await bastion.ended("chief", sent.deliveries[0]?.id);
      };
    });
  });

  it("has a turn that was cut off and is not settled", async () => {
    const provider = await bench.provider("claude");
    const { open, opened } = gate();
    const bastion = await told(provider);
    const { claude } = provider;
    if (!claude) throw new Error("No Claude fake.");
    await expectBusy(provider, async () => {
      claude.readGate = opened;
      await provider.script({ when: "Cai", exits: true });
      await bastion.agents.sendMessage({ botId: "chief", text: "Cai" });
      // The provider is back, and is being asked how that turn ended.
      await waitFor(() => claude.clients.length === 2 && claude.reads > 0);
      expect(bastion.agents.listQueue("chief").deliveries.at(-1)?.status).toBe("running");
      return async () => {
        open();
        await waitFor(
          () => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "interrupted",
        );
      };
    });
  });

  it("waits for the person's answer to a question", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await expectBusy(provider, async () => {
      provider.claude?.client?.emit("request", {
        id: "ask-1",
        method: "item/tool/requestUserInput",
        params: {
          threadId: bastion.store.find("chief")?.threadId,
          turnId: "unseen",
          questions: [{ id: "q", header: "Prazo", question: "Qual?", options: null }],
        },
      });
      await waitFor(() => bastion.events.some((event) => event.type === "prompt"));
      return () => bastion.agents.respondToPrompt({ requestId: "ask-1", answers: { q: ["Já"] } });
    });
  });

  it("is served when the question that waits is of a turn that was stopped", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await provider.script({ when: "Pergunte", hold: true });
    await bastion.agents.sendMessage({ botId: "chief", text: "Pergunte" });
    // The turn of this message, not the one before it that the screen may still show.
    const turnId = await runningTurn(bastion, "chief");
    provider.claude?.client?.emit("request", {
      id: "ask-1",
      method: "item/tool/requestUserInput",
      params: {
        threadId: bastion.store.find("chief")?.threadId,
        turnId,
        questions: [{ id: "q", header: "Prazo", question: "Qual?", options: null }],
      },
    });
    await waitFor(() => bastion.events.some((event) => event.type === "prompt"));
    await bastion.agents.interrupt("chief", turnId);
    await waitFor(() => bastion.shown("chief")?.activeTurnId === null);
    later(5);
    await lookUntil(provider, 1);
  });

  it("has a research running that it asked for, or that runs with its setup", async () => {
    process.env.OPENBOT_FAKE_RESEARCH = "hold";
    const provider = await bench.provider("codex");
    const bastion = await told(provider, {}, attachHelpers);
    await bastion.agent("scout");
    const research = bastion.helpers?.research;
    if (!research) throw new Error("No helpers attached.");
    for (const [botId, executorBotId] of [
      ["chief", "scout"],
      ["scout", "chief"],
    ] as const) {
      const run = await research.request({
        botId,
        executorBotId,
        question: "Quanto?",
        reason: "one page",
        route: "agent",
        provider: "codex",
        model: provider.model,
      });
      later(10);
      await expectNoCall(provider);
      await research.cancel(run.runId);
      await waitFor(() => research.board().runs.every(({ status }) => status !== "running"));
      // What its result says goes to who asked, as a message.
      await waitFor(() =>
        bastion.agents
          .listQueue(botId)
          .deliveries.every(({ status }) => !["queued", "starting", "running"].includes(status)),
      );
    }
    later(10);
    await lookUntil(provider, 1);
  });

  it("has a workflow step running with its setup", async () => {
    const provider = await bench.provider("codex");
    const bastion = await told(provider, {}, attachHelpers);
    const workflows = bastion.helpers?.workflows;
    if (!workflows) throw new Error("No helpers attached.");
    await provider.script({ when: "Sum it up", hold: true });
    await workflows.start();
    const saved = await workflows.save({
      name: "After the survey",
      definition: {
        inputs: [{ kind: "routine-result", routineId: "routine-1" }],
        step: { kind: "ask-agent", botId: "chief", request: "Sum it up" },
        emailResult: false,
      },
    });
    await workflows.activate(saved.id, saved.revision);
    const [run] = await workflows.openRuns({
      routineId: "routine-1",
      routineName: "Supplier survey",
      occurrenceId: "occurrence-1",
      trigger: "manual",
      botId: "someone-else",
      createdAt: new Date(Date.now() + 1_000).toISOString(),
    });
    if (!run) throw new Error("The workflow run did not open.");
    await expectBusy(provider, async () => {
      await workflows.settleInput(run.sourceKey, {
        state: "completed",
        text: "The survey's result.",
        replyMessageId: "reply-1",
        turnId: "turn-x",
      });
      await waitFor(() => workflows.getRun(run.id)?.step.state === "running");
      return () => workflows.stopStep(run.id);
    });
  });

  it("is served after a workflow step with its setup could not start", async () => {
    const provider = await bench.provider("codex");
    const bastion = await told(provider, {}, attachHelpers);
    let refused = 0;
    const request = CodexAppServerClient.prototype.request;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(async function (
      this: CodexAppServerClient,
      ...args: Parameters<typeof request>
    ) {
      if (args[0] === "thread/start" && refused === 0) {
        refused += 1;
        throw new Error("No.");
      }
      return request.apply(this, args);
    } as typeof request);
    // It waits for a step that never completes.
    void runWorkflowStep(bastion, "chief", "Sum it up").catch(() => undefined);
    await waitFor(() => refused === 1);
    later(5);
    await lookUntil(provider, 1);
  });

  it("is still being set up", async () => {
    const provider = await bench.provider("codex");
    let bastion = await start(provider);
    const { id } = await bastion.agents.createBot();
    expect(bastion.store.find(id)?.setup).toBeTruthy();
    await bastion.agents.stop();
    // Nothing is said to such an agent, so its record is made by hand.
    await onRecord(id, async (registro) => {
      await registro.append({
        key: "message:by-hand",
        at: now,
        kind: "message",
        actor: "person",
        visibility: "search",
        text: SAID,
      });
      await registro.setMeta(MEMORY_WORK_CURSOR, "0");
    });
    await new MemoryWorkStore(bench.userData, { now: () => now, timeZone: ZONE }).setWaiting(
      id,
      true,
    );
    bastion = await start(provider);
    later(10);
    await expectNoCall(provider);
    await bastion.agents.saveSetupStep({
      botId: id,
      stage: "review",
      name: "Bia",
      purpose: "Research suppliers",
    });
    await expectNoCall(provider);
    await bastion.agents.confirmSetup({ botId: id, prompt: "Research suppliers." });
    await lookUntil(provider, 1);
  });

  it("has a provider that is not running, or that refused the account", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const client = provider.claude?.client;
    if (!client) throw new Error("No Claude fake.");
    later(10);
    client.running = false;
    await expectNoCall(provider);
    client.running = true;
    const { ACP_ACCOUNT_ACCEPTED, ACP_ACCOUNT_REFUSED } = await import("./acp-client");
    client.emit("notification", { method: ACP_ACCOUNT_REFUSED, params: { message: "No." } });
    await expectNoCall(provider);
    client.emit("notification", { method: ACP_ACCOUNT_ACCEPTED, params: {} });
    await lookUntil(provider, 1);
    expect(bastion.errors()).toEqual([]);
  });

  it("has a provider that is not connected, which is never started for it", async () => {
    const provider = await bench.provider("copilot");
    let bastion = await told(provider);
    await bastion.agents.stop();
    const resolveCli = vi.fn(async () => {
      throw new Error("Not today.");
    });
    const copilot = provider.options.providers?.copilot;
    if (!copilot) throw new Error("No Copilot fake.");
    bastion = await start(provider, { providers: { copilot: { ...copilot, resolveCli } } });
    const starts = resolveCli.mock.calls.length;
    later(10);
    await expectNoCall(provider);
    expect(resolveCli).toHaveBeenCalledTimes(starts);
    expect((await file()).waiting).toEqual(["chief"]);
    // Nor for the test seam.
    await expect(bastion.agents.runUpkeep("chief")).rejects.toThrow("The agent is not idle.");
    expect(resolveCli).toHaveBeenCalledTimes(starts);
  });
});

describe("a run that is cut", () => {
  it("writes nothing when the answer comes as a message is queued", async () => {
    const provider = await bench.provider("claude");
    const bastion = await working(provider);
    const enqueue = MailboxStore.prototype.enqueue;
    const { open, opened } = gate();
    vi.spyOn(MailboxStore.prototype, "enqueue").mockImplementation(async function (
      this: MailboxStore,
      input,
    ) {
      // Queued in this step; nobody is told before it is on disk, which takes a while.
      const queued = enqueue.call(this, input);
      void provider.work({ answer: await adding(), usage: USAGE });
      await opened;
      return queued;
    });
    const sent = bastion.agents.sendMessage({ botId: "chief", text: "Mudou" });
    await waitFor(async () => (await file()).runs[0]?.outcome === "stopped");
    expect(await notesOf()).toEqual([]);
    open();
    await bastion.ended("chief", (await sent).deliveries[0]?.id);
    expect(await notesOf()).toEqual([]);
  });

  it("by any message, whoever sends it", async () => {
    const provider = await bench.provider("claude");
    const bastion = await working(provider);
    await bastion.agents.enqueueRoutineMessage({
      botId: "chief",
      text: "Bom dia",
      idempotencyKey: "routine.r.1",
    });
    await waitFor(async () => (await file()).runs[0]?.outcome === "stopped");
    await released(provider);
    expect(await notesOf()).toEqual([]);
  });

  it("by a message that only waits in a paused queue", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await bastion.agents.setQueuePaused("chief", true);
    await provider.work({ answer: await adding(), usage: USAGE, hold: true });
    later(5);
    await lookUntil(provider, 1);
    await bastion.agents.sendMessage({ botId: "chief", text: "Depois" });
    // The model has not answered: it was told to stop.
    await waitFor(async () => (await file()).runs[0]?.outcome === "stopped");
  });

  it("when its answer comes while its agent is being moved to another provider", async () => {
    const claude = await bench.provider("claude");
    const copilot = await bench.provider("copilot");
    const bastion = await working(claude, both(claude, copilot));
    const update = BotStore.prototype.updateBot;
    const { open, opened } = gate();
    vi.spyOn(BotStore.prototype, "updateBot").mockImplementation(async function (
      this: BotStore,
      input,
    ) {
      const bot = await update.call(this, input);
      await opened;
      return bot;
    });
    const moved = bastion.agents.updateBot({ botId: "chief", model: copilot.model });
    await waitFor(() => bastion.store.find("chief")?.model === copilot.model);
    await released(claude);
    await waitFor(async () => (await file()).runs[0]?.outcome === "stopped");
    expect(await notesOf()).toEqual([]);
    open();
    await moved;
  });

  it("by a stop, which waits for no model, and is done the next time", async () => {
    const provider = await bench.provider("claude");
    let bastion = await working(provider);
    const began = Date.now();
    await bastion.agents.stop();
    expect(Date.now() - began).toBeLessThan(1_500);
    const { runs, waiting } = await file();
    expect(runs).toMatchObject([{ outcome: "stopped", estimated: true, botId: "chief" }]);
    expect(runs[0]?.inputTokens).toBeGreaterThan(500);
    expect(waiting).toEqual(["chief"]);
    await released(provider);
    expect(await notesOf()).toEqual([]);

    bastion = await start(provider);
    await lookUntil(provider, 2);
    await waitFor(async () => (await notesOf()).length === 1);
    await waitFor(async () => (await file()).waiting.length === 0);
    expect((await quiet(bastion)).estimated).toBe(true);
  });

  it("by a stop, which settles only once the cost of the run is written", async () => {
    const provider = await bench.provider("claude");
    const bastion = await working(provider);
    const settle = MemoryWorkStore.prototype.settle;
    vi.spyOn(MemoryWorkStore.prototype, "settle").mockImplementation(async function (
      this: MemoryWorkStore,
      ...args
    ) {
      await pause(150);
      return settle.apply(this, args);
    });
    await bastion.agents.stop();
    expect((await file()).runs).toMatchObject([{ outcome: "stopped" }]);
  });

  it("by the deletion of its agent, of which only the cost stays", async () => {
    const provider = await bench.provider("claude");
    const bastion = await working(provider);
    await bastion.agents.deleteBot("chief");
    await released(provider);
    expect(await bench.record("chief")).toEqual([]);
    const { runs, waiting } = await file();
    expect(runs).toMatchObject([{ outcome: "stopped", botId: null }]);
    expect(waiting).toEqual([]);
    later(10);
    await expectNoCall(provider, 1);
    // The app's one place for a run is free again.
    await bastion.agent("scout");
    await bastion.turn("scout", SAID);
    later(5);
    await lookUntil(provider, 2);
    expect(bastion.errors()).toEqual([]);
  });

  it("by a move of its agent to another provider, which reads it anew", async () => {
    const claude = await bench.provider("claude");
    const copilot = await bench.provider("copilot");
    const bastion = await working(claude, both(claude, copilot));
    await copilot.work({ answer: await adding(), usage: USAGE });
    await bastion.agents.updateBot({ botId: "chief", model: copilot.model });
    await waitFor(async () => (await file()).runs[0]?.outcome === "stopped");
    await released(claude);
    expect(await notesOf()).toEqual([]);
    later(5);
    await lookUntil(copilot, 1);
    await waitFor(async () => (await notesOf()).length === 1);
    expect(await requested(claude)).toBe(1);
    expect((await file()).runs).toMatchObject([{ provider: "claude" }, { provider: "copilot" }]);
  });

  it("goes on when only the model of its agent changes", async () => {
    const provider = await bench.provider("claude");
    const bastion = await working(provider);
    await bastion.agents.updateBot({ botId: "chief", model: "claude-sonnet-5" });
    await released(provider);
    await waitFor(async () => (await notesOf()).length === 1);
  });
});

describe.each(["enabled", "notes"] as const)("the switch `%s`, for notes", (setting) => {
  it("stops the run under way and lets nothing run; notes asked for still work", async () => {
    const provider = await bench.provider("claude");
    const bastion = await working(provider);
    const view = await bastion.agents.updateMemoryUpkeep({ [setting]: false, botId: "chief" });
    expect(view).toMatchObject({ [setting]: false, usable: true });
    await released(provider);
    expect(await notesOf()).toEqual([]);
    expect((await quiet(bastion)).working).toBeNull();
    const asked = "lembre que o prazo é sexta";
    await bastion.turn("chief", asked, {
      calls: [
        {
          namespace: "bastion_notebook",
          tool: "note",
          arguments: { text: "O prazo é sexta", quote: asked },
        },
      ],
    });
    expect(await notesOf()).toMatchObject([{ origin: "agent" }]);
    later(DAY);
    await expectNoCall(provider, 1);
    // Also for the seam, which skips the waits only.
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
  });

  it("never lets what was said while it was off be read, also after a restart", async () => {
    const provider = await bench.provider("claude");
    let bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    await bastion.turn("chief", "Segredo de quando estava desligado.");
    await bastion.agents.stop();
    bastion = await start(provider);
    await bastion.turn("chief", "Outra coisa calada.");
    await bastion.agents.updateMemoryUpkeep({ [setting]: true });
    await waitFor(async () => (await file()).starting === undefined);
    later(10);
    await expectNoCall(provider);
    await pastTheSwitch();
    await bastion.turn("chief", "Agora pode anotar.");
    later(5);
    await lookUntil(provider, 1);
    const prompt = (await provider.workRequests())[0]?.prompt ?? "";
    expect(prompt).toContain("Agora pode anotar.");
    expect(prompt).not.toContain("Segredo de quando");
    expect(prompt).not.toContain("Outra coisa calada");
    expect(prompt).not.toContain(SAID);
  });

  it.each(MEMORY_PROVIDERS)(
    "never sends what waited in the queue while it was off (%s)",
    async (name) => {
      const provider = await bench.provider(name);
      const bastion = await told(provider);
      await bastion.agents.updateMemoryUpkeep({ [setting]: false });
      await bastion.agents.setQueuePaused("chief", true);
      const sent = await bastion.agents.sendMessage({ botId: "chief", text: "SECRET, queued" });
      await provider.script({ when: "SECRET, queued", answer: "SECRET, repeated" });
      later(60);
      await bastion.agents.updateMemoryUpkeep({ [setting]: true });
      await waitFor(async () => (await file()).starting === undefined);
      later(60);
      await bastion.agents.setQueuePaused("chief", false);
      await bastion.ended("chief", sent.deliveries[0]?.id);
      later(6);
      await expectNoCall(provider);
      await pastTheSwitch();
      await bastion.turn("chief", "Agora pode anotar.");
      later(5);
      await lookUntil(provider, 1);
      expect(await prompts(provider)).toContain("Agora pode anotar.");
      expect(await prompts(provider)).not.toContain("SECRET");
    },
  );

  it("never sends what waited behind a long turn, nor the rest of that turn", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    await provider.script({ when: "SECRET, long", hold: true });
    await bastion.agents.sendMessage({ botId: "chief", text: "SECRET, long" });
    const turnId = await runningTurn(bastion, "chief");
    const sent = await bastion.agents.sendMessage({ botId: "chief", text: "SECRET, queued" });
    await bastion.agents.updateMemoryUpkeep({ [setting]: true });
    await waitFor(async () => (await file()).starting === undefined);
    await bastion.agents.interrupt("chief", turnId);
    await waitFor(() => bastion.shown("chief")?.activeTurnId === null);
    await bastion.agents.setQueuePaused("chief", false);
    await bastion.ended("chief", sent.deliveries[0]?.id);
    await pastTheSwitch();
    await bastion.turn("chief", "Agora pode anotar.");
    later(6);
    await lookUntil(provider, 1);
    expect(await prompts(provider)).toContain("Agora pode anotar.");
    expect(await prompts(provider)).not.toContain("SECRET");
  });

  it("gives a note asked for while it was off without the words it rests on", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    const asked = "lembre que o SECRET é sexta";
    await bastion.turn("chief", asked, {
      calls: [
        {
          namespace: "bastion_notebook",
          tool: "note",
          arguments: { text: "O prazo é sexta", quote: asked },
        },
      ],
    });
    await bastion.agents.updateMemoryUpkeep({ [setting]: true });
    await pastTheSwitch();
    await bastion.turn("chief", "Oi de novo");
    later(6);
    await lookUntil(provider, 1);
    expect(await prompts(provider)).toContain("O prazo é sexta");
    expect(await prompts(provider)).not.toContain("SECRET");
  });

  it("reads what was said after it was switched on, though Bastion closed at once", async () => {
    const provider = await bench.provider("claude");
    let bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    await bastion.turn("chief", "SECRET");
    // The records are not told of it in that run.
    vi.spyOn(AgentMemory.prototype, "skipUnread").mockResolvedValueOnce(false);
    await bastion.agents.updateMemoryUpkeep({ [setting]: true });
    await bastion.agents.stop();
    expect((await file()).starting).toEqual(["chief"]);
    bastion = await start(provider);
    await pastTheSwitch();
    await bastion.turn("chief", "Dito com ele ligado.");
    later(6);
    await lookUntil(provider, 1);
    expect(await prompts(provider)).toContain("Dito com ele ligado.");
    expect(await prompts(provider)).not.toContain("SECRET");
    expect((await file()).starting).toBeUndefined();
  });

  it("counts no agent as started by a switch that another one followed", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const gates = [gate(), gate()];
    let skips = 0;
    const skip = AgentMemory.prototype.skipUnread;
    vi.spyOn(AgentMemory.prototype, "skipUnread").mockImplementation(async function (
      this: AgentMemory,
      ...args
    ) {
      skips += 1;
      const { opened } = gates[skips - 1] ?? { opened: undefined };
      const skipped = await skip.apply(this, args);
      await opened;
      return skipped;
    });
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    await bastion.agents.updateMemoryUpkeep({ [setting]: true });
    await waitFor(() => skips === 1);
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    await bastion.turn("chief", "SECRET");
    later(1);
    await bastion.agents.updateMemoryUpkeep({ [setting]: true });
    await waitFor(() => skips === 2);
    gates[0]?.open();
    await pause(60);
    expect((await file()).starting).toEqual(["chief"]);
    gates[1]?.open();
    await waitFor(async () => (await file()).starting === undefined);
  });

  it("keeps that when Bastion dies before the records were told of it", async () => {
    const provider = await bench.provider("claude");
    let bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ [setting]: false });
    await bastion.turn("chief", "Segredo de quando estava desligado.");
    await bastion.agents.stop();
    // Switched on in the file, and then nothing more.
    await new MemoryWorkStore(bench.userData, {
      now: () => now,
      timeZone: ZONE,
      notes: true,
    }).updateSettings({ [setting]: true }, ["chief", "gone"]);
    expect((await file()).starting).toEqual(["chief", "gone"]);
    // The record cannot take it for a while either.
    let broken = true;
    const open = MemoryStore.prototype.registro;
    vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
      this: MemoryStore,
      botId,
    ) {
      const registro = await open.call(this, botId);
      return new Proxy(registro, {
        get(target, property) {
          if (property === "setMeta" && broken) {
            return async (key: string, value: string) => {
              if (key === MEMORY_WORK_CURSOR) throw new Error("No.");
              return target.setMeta(key, value);
            };
          }
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    });
    bastion = await start(provider);
    await pastTheSwitch();
    await bastion.turn("chief", "Já ligado.");
    // The file is told by the first look that finds the agent idle.
    await waitFor(async () => {
      await look();
      return (await file()).starting?.length === 1;
    });
    later(10);
    await expectNoCall(provider);
    expect((await file()).starting).toEqual(["chief"]);
    broken = false;
    // What was said since it was switched on is read, however late the record could take it.
    await lookUntil(provider, 1);
    expect((await file()).starting).toBeUndefined();
    await bastion.turn("chief", "Agora pode anotar.");
    later(5);
    await lookUntil(provider, 2);
    const [first, second] = (await provider.workRequests()).map(({ prompt }) => prompt);
    expect(first).toContain("Já ligado.");
    expect(second).toContain("Agora pode anotar.");
    expect(await prompts(provider)).not.toContain("Segredo");
  });

  it("switched on when it is on already, passes nothing", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ [setting]: true, dailyLimitTokens: 200_000 });
    later(5);
    await lookUntil(provider, 1);
    expect((await provider.workRequests())[0]?.prompt).toContain(SAID);
  });
});

describe("the switch of upkeep", () => {
  it("cuts a pass that looked while it was off, when it is switched on again", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await turnOver();
    later(6);
    // Its cursor is moved later than that.
    const { open, opened } = gate();
    const skip = AgentMemory.prototype.skipUnread;
    vi.spyOn(AgentMemory.prototype, "skipUnread").mockImplementation(async function (
      this: AgentMemory,
      ...args
    ) {
      await opened;
      return skip.apply(this, args);
    });
    // The pass finds upkeep off, and it is on again before the pass asks for its run.
    let between = false;
    const workRecord = AgentMemory.prototype.workRecord;
    const read = MemoryWorkStore.prototype.retried;
    let views = 0;
    vi.spyOn(MemoryWorkStore.prototype, "retried").mockImplementation(async function (
      this: MemoryWorkStore,
    ) {
      views += 1;
      // The look's view is on; the pass's own is off.
      if (views === 2) await this.updateSettings({ enabled: false });
      return read.call(this);
    });
    vi.spyOn(AgentMemory.prototype, "workRecord").mockImplementation(function (
      this: AgentMemory,
      botId,
    ) {
      const record = workRecord.call(this, botId);
      return {
        ...record,
        notes: async () => {
          if (!between) {
            between = true;
            await bastion.agents.updateMemoryUpkeep({ enabled: true });
          }
          return record.notes();
        },
      };
    });
    await look(4);
    expect(between).toBe(true);
    open();
    await look(2);
    expect(await prompts(provider)).not.toContain(SAID);
  });

  it("never reads what was said before the update that brought upkeep", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider, { memory: { consolidator: false } });
    await bastion.agent("chief");
    await bastion.turn("chief", "Coisa antiga.");
    await bastion.agents.stop();
    bastion = await start(provider);
    await bastion.turn("chief", "Coisa nova.");
    later(5);
    await lookUntil(provider, 1);
    const prompt = (await provider.workRequests())[0]?.prompt;
    expect(prompt).toContain("Coisa nova.");
    expect(prompt).not.toContain("Coisa antiga.");
  });
});

describe("notes, a switch of their own", () => {
  /** Tools of a scenario: what the agent does with them makes a job of a turn. */
  const extraTools: AgentServiceOptions["extraTools"] = {
    namespaces: [
      {
        type: "namespace",
        name: "scenario",
        description: "The scenario's tools.",
        tools: ["sales", "save"].map((name) => ({
          name,
          description: "A tool of the scenario.",
          inputSchema: { type: "object" },
        })),
      },
    ],
    handle: () => ({ contentItems: [{ type: "inputText", text: "ok" }], success: true }),
  };
  /** As the app starts: nobody chose anything about notes. */
  const asInTheApp: AgentServiceOptions = { memory: { notes: undefined }, extraTools };
  const TWO_STEPS = ["sales", "save"].map((tool) => ({
    namespace: "scenario",
    tool,
    arguments: {},
  }));
  const kinds = async (provider: MemoryProvider) =>
    (await provider.workRequests()).map((request) => (asksForLabels(request) ? "labels" : "notes"));
  /** Looks until a label was asked for. */
  const labelled = async (provider: MemoryProvider, times = 1) =>
    waitFor(async () => {
      await look();
      return (await kinds(provider)).filter((kind) => kind === "labels").length >= times;
    });

  it.each(MEMORY_PROVIDERS)(
    "is off in the app: on %s nothing is sent for notes, and jobs get their labels",
    async (name) => {
      const provider = await bench.provider(name);
      const bastion = await start(provider, asInTheApp);
      await bastion.agent("chief");
      expect(await quiet(bastion)).toMatchObject({ usable: true, enabled: true, notes: false });
      await bastion.turn("chief", SAID);
      await turnOver();
      later(10);
      await expectNoCall(provider);
      await bastion.turn("chief", "Monte o relatório", { calls: TWO_STEPS });
      later(61);
      await labelled(provider);
      await look(2);
      expect(await kinds(provider)).toEqual(["labels"]);
      expect(await notesOf()).toEqual([]);
      const { settings } = await file();
      expect(settings).not.toHaveProperty("notes");
    },
  );

  it("off, lets the agent note, replace and withdraw what it is asked to", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider, asInTheApp);
    await bastion.agent("chief");
    const book = async (text: string, tool: string, args: object) =>
      bastion.turn("chief", text, {
        calls: [{ namespace: "bastion_notebook", tool, arguments: args as never }],
      });
    await book("lembre que o prazo é sexta", "note", {
      text: "O prazo é sexta",
      quote: "lembre que o prazo é sexta",
    });
    const [first] = await notesOf();
    await book("mudou, o prazo é segunda", "replace", {
      note: `n${first?.id}`,
      text: "O prazo é segunda",
      quote: "mudou, o prazo é segunda",
    });
    const second = (await notesOf()).find(({ text }) => text === "O prazo é segunda");
    expect(second).toMatchObject({ origin: "agent", closure: null, replaces: [first?.id] });
    await book("esqueça o prazo", "withdraw", { note: `n${second?.id}`, quote: "esqueça o prazo" });
    expect((await notesOf()).find(({ id }) => id === second?.id)?.closure).not.toBeNull();
    later(DAY);
    await expectNoCall(provider);
  });

  it("switched on, sends nothing said before, and a job from before still gets its label", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider, asInTheApp);
    await bastion.agent("chief");
    await bastion.turn("chief", "SECRET, monte o relatório", { calls: TWO_STEPS });
    later(1);
    const view = await bastion.agents.updateMemoryUpkeep({ notes: true, botId: "chief" });
    expect(view).toMatchObject({ enabled: true, notes: true });
    expect(await file()).not.toHaveProperty("switchedOn");
    await pastTheSwitch();
    await bastion.agents.stop();
    // It stays on, whatever the app's own default is.
    bastion = await start(provider, asInTheApp);
    expect(await quiet(bastion)).toMatchObject({ notes: true });
    await bastion.turn("chief", "Agora pode anotar.");
    later(61);
    await labelled(provider);
    expect(await kinds(provider)).toEqual(["notes", "labels"]);
    const [notes, labels] = (await provider.workRequests()).map(({ prompt }) => prompt);
    expect(notes).toContain("Agora pode anotar.");
    expect(notes).not.toContain("SECRET");
    expect(labels).toContain("SECRET, monte o relatório");
    const [job] = await bastion.agents.jobMemories("chief");
    expect(job?.tries?.code).not.toBe("said_while_off");
  });

  it("switched off in the middle of a request, ends it, and labels go on", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider, { extraTools });
    await bastion.agent("chief");
    await bastion.turn("chief", SAID, { calls: TWO_STEPS });
    await provider.work({ answer: await adding(), usage: USAGE, hold: true });
    later(5);
    await lookUntil(provider, 1);
    await bastion.agents.updateMemoryUpkeep({ notes: false });
    await waitFor(async () => (await quiet(bastion)).working === null);
    expect((await file()).runs).toMatchObject([{ outcome: "stopped" }]);
    await released(provider);
    expect(await notesOf()).toEqual([]);
    later(61);
    await labelled(provider);
    expect(await kinds(provider)).toEqual(["notes", "labels"]);
  });

  it.each([undefined, true, false])(
    "sends nothing where upkeep was switched off before there were two (notes: %s)",
    async (notes) => {
      const provider = await bench.provider("claude");
      await mkdir(bench.userData, { recursive: true });
      const settings = {
        enabled: false,
        dailyLimitTokens: 100_000,
        ...(notes === undefined ? {} : { notes }),
      };
      const stored = { version: 1, settings, day: "2026-12-24", runs: [], waiting: ["chief"] };
      await writeFile(join(bench.userData, MEMORY_WORK_FILE), JSON.stringify(stored));
      const bastion = await start(provider, asInTheApp);
      await bastion.agent("chief");
      expect(await quiet(bastion)).toMatchObject({ enabled: false, notes: notes ?? false });
      await bastion.turn("chief", SAID, { calls: TWO_STEPS });
      later(DAY);
      await expectNoCall(provider);
      expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
      expect((await file()).settings).toEqual(settings);
      // Its jobs are remembered all the same.
      await waitFor(async () => (await bastion.agents.jobMemories("chief")).length === 1);
    },
  );

  it("at the day's limit stop by themselves: a job still gets its label", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider, { extraTools });
    await bastion.agent("chief");
    await bastion.agents.updateMemoryUpkeep({ dailyLimitTokens: 50_000 });
    await bastion.turn("chief", "Um recado");
    // What they cost is what the next ones are expected to; labels go by their own.
    await provider.work({
      usage: { inputTokens: 26_000, outputTokens: 0 },
      labels: { usage: { inputTokens: 1_000, outputTokens: 0 } },
    });
    await bastion.turn("chief", "Monte o relatório", { calls: TWO_STEPS });
    const store = new MemoryWorkStore(bench.userData, { now: () => now, timeZone: ZONE });
    const paid = await store.reserve({
      botId: "x",
      provider: "claude",
      model: "m",
      estimate: 1_000,
      work: "labels",
    });
    if (!paid.ok) throw new Error(paid.reason);
    const cost = { outcome: "nothing", outputTokens: 0, estimated: false } as const;
    await store.settle(paid.id, { ...cost, inputTokens: 1_000, accepted: 0, discarded: 0 });
    later(5);
    await lookUntil(provider, 1);
    await waitFor(async () => (await quiet(bastion)).usedTokens === 27_000);
    await bastion.turn("chief", "Outro recado");
    later(61);
    await labelled(provider);
    expect(await kinds(provider)).toEqual(["notes", "labels"]);
    expect(await quiet(bastion)).toMatchObject({ limitReached: true });
    await look(3);
    expect(await kinds(provider)).toEqual(["notes", "labels"]);
  });
});

describe("the day's budget", () => {
  it("is shared by agents that never run together, and stops at the limit until tomorrow", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const thread = await bastion.thread();
    await bastion.turn(thread, "O prazo da linha é sexta.");
    await provider.work({ usage: { inputTokens: 99_000, outputTokens: 500 }, hold: true });
    later(5);
    await lookUntil(provider, 1);
    await expectNoCall(provider, 1);
    expect((await quiet(bastion)).working?.botId).toBe("chief");
    // A screen that reads the view at each event, and only then, ends up showing the last one.
    let screen: MemoryUpkeepView | null = null;
    bastion.agents.on("event", async (event) => {
      if (event.type === "memory-upkeep-changed") screen = await quiet(bastion);
    });
    await provider.work({ usage: { inputTokens: 99_000, outputTokens: 500 } });
    // The run ended, and the next did not fit: in the same look, or in the one after it.
    await waitFor(async () => {
      await look();
      return screen?.limitReached === true && screen.usedTokens === 99_500;
    });
    await expectNoCall(provider, 1);
    expect(await quiet(bastion)).toEqual({
      usable: true,
      enabled: true,
      notes: true,
      dailyLimitTokens: 100_000,
      limits: [50_000, 100_000, 200_000, 500_000],
      usedTokens: 99_500,
      estimated: false,
      agentTokens: 99_500,
      agentEstimated: false,
      limitReached: true,
      working: null,
    });
    expect((await bastion.agents.getMemoryUpkeep(thread)).agentTokens).toBe(0);
    expect((await file()).waiting).toEqual([thread]);

    // What waited for the limit is read, tomorrow.
    now = Date.parse("2026-12-25T12:00:00Z");
    await lookUntil(provider, 2);
    expect((await provider.workRequests())[1]?.prompt).toContain("O prazo da linha é sexta.");
    await waitFor(async () => (await quiet(bastion)).usedTokens === 99_500);
    expect(await quiet(bastion)).toMatchObject({ limitReached: false, agentTokens: 0 });
  });

  it("goes on at once with a higher limit", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const thread = await bastion.thread();
    await bastion.turn(thread, "O prazo da linha é sexta.");
    await provider.work({ usage: { inputTokens: 99_000, outputTokens: 500 } });
    later(5);
    await lookUntil(provider, 1);
    await waitFor(async () => {
      await look();
      return (await quiet(bastion)).limitReached;
    });
    const view = await bastion.agents.updateMemoryUpkeep({ dailyLimitTokens: 500_000 });
    expect(view).toMatchObject({ dailyLimitTokens: 500_000, limitReached: false, agentTokens: 0 });
    await lookUntil(provider, 2);
  });

  it("moves a run to the day it ends in, and tells that the day turned", async () => {
    const provider = await bench.provider("claude");
    now = Date.parse("2026-12-25T02:50:00Z");
    const bastion = await working(provider);
    expect((await file()).day).toBe("2026-12-24");
    const before = upkeepEvents(bastion);
    later(10);
    await released(provider);
    await waitFor(async () => (await notesOf()).length === 1);
    // The run is written down before the agent is said to be free, and only then told of.
    await waitFor(async () => (await quiet(bastion)).working === null);
    expect(await file()).toMatchObject({ day: "2026-12-25", runs: [{ outcome: "done" }] });
    expect(await quiet(bastion)).toMatchObject({ usedTokens: 1_560, working: null });
    await waitFor(() => upkeepEvents(bastion) > before);
    expect(upkeepEvents(bastion)).toBeGreaterThan(before);
    // What tells of a change reads the file first, in the order of asking: a reading asked for
    // after the run was over ends after the last of it was told.
    await quiet(bastion);
    const told = upkeepEvents(bastion);
    later(DAY);
    // The look that made the note may not be over yet, and a new one waits for it.
    await waitFor(async () => {
      await look();
      return upkeepEvents(bastion) > told;
    });
    expect(upkeepEvents(bastion)).toBe(told + 1);
    await look(2);
    expect(upkeepEvents(bastion)).toBe(told + 1);
    expect(await quiet(bastion)).toMatchObject({ usedTokens: 0 });
  });

  it("says so when its file cannot be used, and nothing runs", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    // Nothing of the turn writes the file any more: it would put it back.
    await turnOver();
    await writeFile(join(bench.userData, MEMORY_WORK_FILE), "{ no");
    later(10);
    await expectNoCall(provider);
    expect(await quiet(bastion)).toMatchObject({ usable: false, working: null });
    expect(upkeepEvents(bastion)).toBe(1);
    await expect(bastion.agents.updateMemoryUpkeep({ enabled: false })).rejects.toThrow(
      "The memory upkeep file cannot be used.",
    );
    expect(await fileText()).toBe("{ no");
    expect(bastion.errors()).toEqual([]);
  });

  it("says that nothing runs while the file cannot be written, with what she had set", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await bastion.agents.updateMemoryUpkeep({ dailyLimitTokens: 200_000 });
    await waitFor(async () => (await file()).waiting.length === 1);
    await turnOver();
    disk.full = true;
    later(6);
    await expectNoCall(provider);
    expect(await quiet(bastion)).toEqual({
      usable: false,
      enabled: true,
      notes: true,
      dailyLimitTokens: 200_000,
      limits: [50_000, 100_000, 200_000, 500_000],
      usedTokens: 0,
      estimated: false,
      agentTokens: 0,
      agentEstimated: false,
      limitReached: false,
      working: null,
    });
    // Her change is not kept, and she is told so.
    await expect(bastion.agents.updateMemoryUpkeep({ enabled: false })).rejects.toThrow(
      "The memory upkeep file cannot be used.",
    );
    expect(await quiet(bastion)).toMatchObject({ usable: false, enabled: true });
    const events = upkeepEvents(bastion);
    disk.full = false;
    // Nobody has to do anything for it to work again.
    await lookUntil(provider, 1);
    await waitFor(async () => (await notesOf()).length === 1);
    expect(await quiet(bastion)).toMatchObject({ usable: true, enabled: true });
    expect(upkeepEvents(bastion)).toBeGreaterThan(events);
    expect(bastion.errors()).toEqual([]);
  });

  it("serves each agent in its turn, also when Bastion is opened anew each day", async () => {
    const provider = await bench.provider("claude");
    let bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.agent("scout");
    // More than one request of it.
    for (let index = 0; index < 5; index += 1) {
      await bastion.turn("chief", `Longa ${index} ${"palavra ".repeat(950)}`);
    }
    await bastion.turn("scout", "Palavra do scout.");
    // It waits in the line behind the other.
    await turnOver("scout");
    await provider.work({ usage: { inputTokens: 99_000, outputTokens: 100 } });
    later(6);
    await lookUntil(provider, 1);
    await waitFor(async () => {
      await look();
      return (await quiet(bastion)).limitReached;
    });
    expect((await file()).waiting).toEqual(["scout", "chief"]);
    await bastion.agents.stop();
    later(DAY);
    bastion = await start(provider);
    await lookUntil(provider, 2);
    const [first, second] = (await provider.workRequests()).map(({ prompt }) => prompt);
    expect(first).toContain("Longa 0");
    expect(second).toContain("Palavra do scout.");
  });

  it("forgets an agent that is in the file and no longer exists", async () => {
    await new MemoryWorkStore(bench.userData, { now: () => now, timeZone: ZONE }).setWaiting(
      "gone",
      true,
    );
    const provider = await bench.provider("claude");
    await start(provider);
    await waitFor(async () => {
      await look();
      return (await file()).waiting.length === 0;
    });
  });
});

describe("a run that fails", () => {
  it("leaves one line in the log, and is tried again half an hour later", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await provider.work({ fails: true });
    // The turn's own last words are told by then.
    await turnOver();
    await screenAtRest(bastion, "chief");
    const events = bastion.events.length;
    later(5);
    await lookUntil(provider, 1);
    await waitFor(() => logged.length > 0);
    expect(logged).toEqual(["Memory upkeep failed (generation_failed)."]);
    expect(new Set(bastion.events.slice(events).map(({ type }) => type))).toEqual(
      new Set(["memory-upkeep-changed"]),
    );
    later(29);
    await expectNoCall(provider, 1);
    await provider.work({ answer: await adding(), usage: USAGE });
    // The agent's own turn is what it always was.
    await bastion.turn("chief", "Tudo certo?");
    await screenAtRest(bastion, "chief");
    expect(bastion.shown("chief")?.messages.at(-1)?.text).toBe("Ok.");
    later(5);
    await lookUntil(provider, 2);
    await waitFor(async () => (await notesOf()).length === 1);
    expect(logged).toHaveLength(1);
  });

  it("is tried again half an hour later when the record could not be read", async () => {
    const provider = await bench.provider("claude");
    let bastion = await told(provider);
    await bastion.agents.stop();
    logged = [];
    let broken = true;
    const open = MemoryStore.prototype.registro;
    vi.spyOn(MemoryStore.prototype, "registro").mockImplementation(async function (
      this: MemoryStore,
      botId,
    ) {
      if (broken) throw new Error("No.");
      return open.call(this, botId);
    });
    bastion = await start(provider);
    later(10);
    await expectNoCall(provider);
    const failures = () => logged.filter((line) => line.startsWith("Memory upkeep"));
    await waitFor(async () => {
      await look();
      return failures().length > 0;
    });
    expect(failures()).toEqual(["Memory upkeep failed (record_unavailable)."]);
    expect((await file()).waiting).toEqual(["chief"]);
    broken = false;
    later(29);
    await expectNoCall(provider);
    later(1);
    await lookUntil(provider, 1);
    expect(failures()).toHaveLength(1);
    expect((await quiet(bastion)).usable).toBe(true);
  });

  it("says nothing of what was said, in a log, an event or its file", async () => {
    const provider = await bench.provider("claude");
    const seen: MemoryObservation[] = [];
    const bastion = await told(provider, { observeMemory: (event) => seen.push(event) });
    // The turn's own last words are told by then.
    await turnOver();
    await screenAtRest(bastion, "chief");
    const events = bastion.events.length;
    await provider.work({ answer: `Not JSON: ${SAID}`, usage: USAGE });
    later(5);
    await lookUntil(provider, 1);
    await waitFor(() => logged.length > 0);
    const told_ = [logged, bastion.events.slice(events), await file(), seen.at(-1)];
    expect(JSON.stringify(told_)).not.toMatch(/teto|35 mil/);
    expect(logged).toEqual(["Memory upkeep failed (answer_invalid)."]);
  });
});

describe("the test seams", () => {
  it("run now, until there is nothing more, and tell of each run", async () => {
    const provider = await bench.provider("claude");
    const seen: MemoryObservation[] = [];
    const bastion = await told(provider, {
      observeMemory: (event) => {
        if (event.kind === "upkeep") seen.push(event);
        throw new Error("ignored");
      },
    });
    const source = await idOf(SAID);
    await provider.work({
      answer: JSON.stringify({
        operations: [
          { op: "add", kind: "decision", text: NOTED, source_id: source, quote: SAID },
          { op: "add", kind: "fact", text: "x", source_id: source, quote: "never said" },
          { op: "add", kind: "fact", text: "x", source_id: 9_999, quote: SAID },
        ],
      }),
      usage: USAGE,
    });
    const runs = await bastion.agents.runUpkeep("chief");
    expect(runs).toEqual([
      expect.objectContaining({
        botId: "chief",
        provider: "claude",
        model: "claude-haiku-4-5",
        outcome: "done",
        code: null,
        ...USAGE,
        estimated: false,
        startedAt: now,
        endedAt: now,
        accepted: 1,
        more: false,
      }),
    ]);
    const [run] = runs;
    expect(Object.values(run?.discarded ?? {}).reduce((sum, count) => sum + count, 0)).toBe(2);
    expect(run?.requestChars).toBeGreaterThan(1_000);
    expect(run?.answerChars).toBeGreaterThan(100);
    expect(seen).toEqual([{ kind: "upkeep", ...run }]);
    expect(JSON.stringify(seen)).not.toContain("teto");
    expect((await file()).runs).toMatchObject([{ id: run?.runId, accepted: 1, discarded: 2 }]);
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
  });

  it("do not wait after a failure, and give up after three", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    await provider.work({ fails: true });
    const runs = await bastion.agents.runUpkeep("chief");
    expect(runs.map(({ outcome }) => outcome)).toEqual(["failed", "failed", "failed"]);
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
  });

  it("tell why nothing was sent", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const why = async () => {
      const codes: unknown[] = [];
      const runs = await bastion.agents.runUpkeep("chief", { ended: (code) => codes.push(code) });
      return [runs.length, ...codes];
    };
    await bastion.agents.updateMemoryUpkeep({ dailyLimitTokens: 50_000 });
    await provider.work({
      answer: await adding(),
      usage: { inputTokens: 49_000, outputTokens: 0 },
    });
    expect(await why()).toEqual([1, null]);
    expect(await why()).toEqual([0, "no_material"]);
    await bastion.turn("chief", "Mais uma coisa.");
    expect(await why()).toEqual([0, "limit"]);
    await bastion.agents.updateMemoryUpkeep({ enabled: false });
    expect(await why()).toEqual([0, "off"]);
    await writeFile(join(bench.userData, MEMORY_WORK_FILE), "{ no");
    expect(await why()).toEqual([0, "unusable"]);
  });

  it("leave an agent waiting, without a try, when another pass moved its cursor", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const id = await idOf(SAID);
    const reserve = MemoryWorkStore.prototype.reserve;
    vi.spyOn(MemoryWorkStore.prototype, "reserve").mockImplementationOnce(async function (
      this: MemoryWorkStore,
      ...args
    ) {
      const reserved = await reserve.apply(this, args);
      await onRecord("chief", (registro) => registro.setMeta(MEMORY_WORK_CURSOR, String(id)));
      return reserved;
    });
    expect(await bastion.agents.runUpkeep("chief")).toMatchObject([
      { outcome: "stopped", code: null, more: true, inputTokens: 0, retryAt: null },
    ]);
    expect(await requested(provider)).toBe(0);
    expect(await file()).toMatchObject({ waiting: ["chief"], runs: [{ outcome: "stopped" }] });
    expect(await onRecord("chief", (registro) => registro.getMeta("work.tries"))).toBeNull();
    // It is not left alone for half an hour either.
    await onRecord("chief", (registro) => registro.setMeta(MEMORY_WORK_CURSOR, String(id - 1)));
    later(5);
    await lookUntil(provider, 1);
  });

  it("wait for the run of another agent that is under way", async () => {
    const provider = await bench.provider("claude");
    const bastion = await told(provider);
    const thread = await bastion.thread();
    await bastion.turn(thread, "O prazo da linha é sexta.");
    await provider.work({ usage: USAGE, hold: true });
    const first = bastion.agents.runUpkeep("chief");
    await waitFor(async () => (await requested(provider)) === 1);
    const second = bastion.agents.runUpkeep(thread);
    await pause(100);
    expect(await requested(provider)).toBe(1);
    await provider.work({ usage: USAGE });
    expect(await first).toHaveLength(1);
    expect(await second).toHaveLength(1);
  });

  it("read planted events only when asked, and never while the agent works", async () => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider);
    await bastion.agent("chief");
    await bastion.agents.seedMemory("chief", [
      {
        key: "message:seed-1",
        at: now - DAY * MINUTE,
        kind: "message",
        actor: "person",
        visibility: "search",
        text: SAID,
      },
    ]);
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
    // The first pass went by it: whoever plants puts the cursor back.
    await onRecord("chief", (registro) => registro.setMeta(MEMORY_WORK_CURSOR, "0"));
    expect(await bastion.agents.runUpkeep("chief", { includeSeeds: true })).toHaveLength(1);
    expect((await provider.workRequests())[0]?.prompt).toContain(SAID);
    await provider.script({ when: "Longo", hold: true });
    await bastion.agents.sendMessage({ botId: "chief", text: "Longo" });
    await waitFor(() => Boolean(bastion.shown("chief")?.activeTurnId));
    // Its start ends first.
    await expect(bastion.agents.runUpkeep("chief")).rejects.toThrow("The agent is not idle.");
  });

  it.each([
    ["the consolidator", { consolidator: false }],
    ["the notebook", { notebook: false }],
    ["memory", { mode: "off" as const }],
  ])("run nothing and keep no file with %s off", async (_name, memory) => {
    const provider = await bench.provider("claude");
    const bastion = await start(provider, { memory });
    await bastion.agent("chief");
    await bastion.turn("chief", SAID);
    later(10);
    await expectNoCall(provider);
    await expect(fileText()).rejects.toThrow("ENOENT");
  });
});
