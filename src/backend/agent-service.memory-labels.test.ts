// @vitest-environment node

import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentServiceOptions, ExtraTools, MemoryUpkeepObservation } from "./agent-service";
import { CodexOriginBridge } from "./connections/codex-origin";
import type { JobMemory } from "./memory/agent-memory";
import type { MemoryEventInput } from "./memory/events";
import { MEMORY_WORK_FILE } from "./memory/work-store";
import { UPKEEP_REQUESTS_FOLDER } from "./sealed-request";
import { protocolMessages, waitFor } from "./testing/agent-service-fakes";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import { asksForLabels, MEMORY_PROVIDERS, type MemoryProvider } from "./testing/memory-providers";

/**
 * Labels in a real AgentService over the four provider fakes: left alone, an agent's jobs get a
 * name, a group and a verdict from the small model, and whatever fails leaves its memory as it was.
 * When they are asked for, and every way a request ends, is in agent-memory.test.ts.
 */

const ZONE = "America/Sao_Paulo";
/** Behind the system's clock, which dates her messages: ahead of it, each would be from before. */
const NOW = Date.parse("2026-01-05T12:00:00Z");
const MINUTE = 60_000;
const LOOK = 30_000;
const REQUEST = "Monte o relatório semanal de vendas da loja";
const CORRECTION = "faltou a coluna de variação";
const FROM_TOOL = "SAIDA-DA-FERRAMENTA 120";
const SALES = { namespace: "scenario", tool: "sales", arguments: { week: "2026-W53" } };
const SAVE = { namespace: "scenario", tool: "save_report", arguments: { text: "loja A 120" } };
const WORK = { calls: [SALES, SAVE], answer: "Está em report.md." };
const USAGE = { inputTokens: 1_500, outputTokens: 60 };

let bench: MemoryBench;
let now: number;
let observed: MemoryUpkeepObservation[];
let logged: string[];

beforeEach(async () => {
  now = NOW;
  observed = [];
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

const tool = (name: string) => ({
  name,
  description: "A tool of the scenario.",
  inputSchema: { type: "object" },
});
const scenario: ExtraTools = {
  namespaces: [
    {
      type: "namespace",
      name: "scenario",
      description: "The scenario's tools.",
      tools: [tool("sales"), tool("save_report")],
    },
  ],
  handle: () => ({ contentItems: [{ type: "inputText", text: FROM_TOOL }], success: true }),
};

const start = (provider: MemoryProvider, more: AgentServiceOptions = {}) =>
  bench.start(provider, {
    clock: () => now,
    timeZone: ZONE,
    extraTools: scenario,
    observeMemory: (event) => {
      if (event.kind === "upkeep") observed.push(event);
    },
    ...more,
    // Off in the app until the person says, and then labels go without them.
    memory: { notes: true, ...more.memory },
  });
const later = (minutes: number) => {
  now += minutes * MINUTE;
};
/** Only before checking that something did not happen: for what did, `waitFor` it. */
const pause = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
/** Starts looks, but cannot tell when one is over: the service does not say. */
async function look(times = 1): Promise<void> {
  for (let time = 0; time < times; time += 1) {
    vi.advanceTimersByTime(LOOK);
    await pause();
  }
}

const labelRequests = async (provider: MemoryProvider) =>
  (await provider.workRequests()).filter(asksForLabels);
const everythingSent = async (provider: MemoryProvider) =>
  (await provider.workRequests()).map(({ system, prompt }) => `${system}\n${prompt}`).join("\n");

async function jobsWhen(
  bastion: Bastion,
  done: (jobs: JobMemory[]) => boolean,
): Promise<JobMemory[]> {
  let jobs: JobMemory[] = [];
  await waitFor(async () => {
    jobs = await bastion.agents.jobMemories("chief");
    return done(jobs);
  });
  return jobs;
}
/** An agent that did this job, whose memory is made. */
async function worked(
  provider: MemoryProvider,
  more?: AgentServiceOptions,
): Promise<{ bastion: Bastion; job: JobMemory }> {
  const bastion = await start(provider, more);
  await bastion.agent("chief");
  await bastion.turn("chief", REQUEST, WORK);
  const [job] = await jobsWhen(bastion, (jobs) => jobs.length > 0);
  return { bastion, job: job as JobMemory };
}
async function idOf(bastion: Bastion, text: string): Promise<number> {
  let id = 0;
  await waitFor(async () => {
    const events = await bastion.agents.memoryEvents("chief");
    id = events.find((event) => event.kind === "message" && event.text.includes(text))?.id ?? 0;
    return id > 0;
  });
  return id;
}
const label = (job: number, more: object = {}) => ({
  job,
  title: "Relatório semanal de vendas",
  group: "relatório de vendas",
  keywords: ["vendas", "faturamento"],
  verdict: "no_answer",
  said: [],
  ...more,
});
const labelling = (...labels: unknown[]) => JSON.stringify({ labels });
const file = async () =>
  JSON.parse(await readFile(join(bench.userData, MEMORY_WORK_FILE), "utf8")) as {
    version: number;
    runs: Array<Record<string, unknown>>;
    starting?: string[];
    switchedOn?: { systemAt: number };
  };
/** What is said from here on was said after the switch, also by the clock of the queue. */
async function pastTheSwitch(): Promise<void> {
  await waitFor(async () => {
    const { starting, switchedOn } = await file();
    return starting === undefined && Date.now() > (switchedOn?.systemAt ?? Number.NaN);
  });
}
/** The runs for labels of an `idle` now. */
const labelRuns = async (bastion: Bastion, includeSeeds = false) =>
  (await bastion.agents.runUpkeep("chief", { includeSeeds })).filter(
    (run) => run.work === "labels",
  );

describe.each(MEMORY_PROVIDERS)("on %s", (name) => {
  it("an hour later a job has a name, which `open` and the list of jobs show, and the same body", async () => {
    const provider = await bench.provider(name);
    const { bastion, job } = await worked(provider);
    later(10);
    await bastion.turn("chief", CORRECTION);
    const [made] = await jobsWhen(bastion, ([job]) => job?.body.includes(CORRECTION) === true);
    const said = await idOf(bastion, CORRECTION);
    await provider.work({
      usage: USAGE,
      labels: {
        answer: labelling(
          label(job.number, {
            verdict: "corrected",
            said: [{ source_id: said, quote: CORRECTION }],
          }),
        ),
      },
    });
    later(59);
    await waitFor(async () => {
      await look();
      return (await provider.workRequests()).length > 0;
    });
    // The notes are told of at the end of the pass: labels were left out of it.
    await waitFor(() => observed.length > 0);
    await look(2);
    expect(await labelRequests(provider)).toEqual([]);
    later(1);
    await waitFor(async () => {
      await look();
      return observed.some((run) => run.work === "labels");
    });

    // The same model as for the notes, in a request of its own.
    const requests = await provider.workRequests();
    expect(requests.map(asksForLabels)).toEqual([false, true]);
    expect([requests[1]?.model, requests[1]?.effort]).toEqual([
      requests[0]?.model,
      requests[0]?.effort,
    ]);
    expect(requests[1]?.prompt).toContain(`job ${job.number}, asked by the person, finished\n`);
    expect(requests[1]?.prompt).toContain(`person after #${said}: ${CORRECTION}\n`);
    expect(requests[1]?.prompt).not.toContain(FROM_TOOL);

    const [labelled] = await bastion.agents.jobMemories("chief");
    expect(labelled).toMatchObject({
      label: { title: "Relatório semanal de vendas", verdict: "corrected", relabelled: false },
      tries: null,
    });
    expect(Buffer.from(labelled?.body ?? "")).toEqual(Buffer.from(made?.body ?? "no"));
    expect(labelled?.sources).toEqual(made?.sources);

    // It is told of as numbers and codes, and counted with the notes.
    expect(observed.map((run) => run.work)).toEqual(["notes", "labels"]);
    expect(observed[1]).toMatchObject({
      kind: "upkeep",
      outcome: "done",
      accepted: 1,
      discarded: {},
      estimated: name === "gemini",
      labels: [{ job: job.id, verdict: "corrected", relabel: false }],
      refused: [],
    });
    const sent = observed[1]?.entryIds ?? [];
    expect(sent).toContain(job.id);
    expect(sent).toContain(said);
    const events = await bastion.agents.memoryEvents("chief");
    expect(events.filter(({ id }) => sent.includes(id)).map(({ kind }) => kind)).not.toContain(
      "tool_result",
    );
    expect(observed[0]?.entryIds.length).toBe(observed[0]?.entries);
    const { version, runs } = await file();
    expect([version, runs.map(({ work }) => work)]).toEqual([1, [undefined, "labels"]]);
    const view = await bastion.agents.getMemoryUpkeep("chief");
    if (name !== "gemini") expect(view.usedTokens).toBe(3_120);
    for (const text of [JSON.stringify(observed), JSON.stringify(runs), logged.join("\n")]) {
      expect(text).not.toMatch(/relat|vendas|faltou|SAIDA/i);
    }

    // The agent sees it: in its list, and when it opens the job.
    await bastion.turn("chief", "Faça de novo", {
      calls: [{ tool: "open", arguments: { id: job.number } }],
    });
    const list = (await provider.turnTexts()).at(-1) ?? "";
    expect(list).toMatch(/group "relatório de vendas": .*1 correction.*Open -\d+/);
    const opened = (await provider.answers()).at(-1)?.text ?? "";
    expect(opened).toContain("Relatório semanal de vendas");
    expect(opened).toContain(`=== job ${job.number}`);
  });

  it("a label that is refused, a failure and an answer that is none leave the memory as it was", async () => {
    const provider = await bench.provider(name);
    const { bastion, job } = await worked(provider);
    const attempts = [
      { answer: labelling(label(job.number, { verdict: "accepted" })) },
      { fails: true },
      { answer: "I cannot do that." },
    ];
    for (const [place, labels] of attempts.entries()) {
      await provider.work({ usage: USAGE, labels });
      // An hour after the job, half an hour after the first failure, four after the second.
      later([61, 31, 241][place] as number);
      await waitFor(async () => {
        await look();
        return observed.filter((run) => run.work === "labels").length > place;
      });
    }
    const runs = observed.flatMap((run) => (run.work === "labels" ? [run] : []));
    expect(runs.map(({ outcome, code, discarded }) => [outcome, code, discarded])).toEqual([
      ["nothing", null, { quote_missing: 1 }],
      ["failed", "generation_failed", {}],
      ["failed", "answer_invalid", {}],
    ]);
    expect(runs[0]?.refused).toEqual([{ job: job.id, code: "quote_missing" }]);
    // Given up: not asked again, still listed and found by its text.
    later(120);
    await look(3);
    expect(await labelRequests(provider)).toHaveLength(3);
    expect((await bastion.agents.jobMemories("chief"))[0]).toMatchObject({
      body: job.body,
      label: null,
      tries: { count: 3 },
    });
    await bastion.turn("chief", "E agora?", {
      calls: [{ tool: "search", arguments: { query: "relatório semanal" } }],
    });
    expect((await provider.turnTexts()).at(-1)).toContain(`not grouped yet: "${REQUEST}"`);
    expect((await provider.answers()).at(-1)?.text).toContain(`${job.number}`);
  });

  it("a message ends the request at once, and nothing of it is written", async () => {
    const provider = await bench.provider(name);
    const { bastion, job } = await worked(provider);
    await provider.work({ usage: USAGE, labels: { hold: true } });
    const running = bastion.agents.runUpkeep("chief");
    await waitFor(async () => (await labelRequests(provider)).length === 1);
    expect((await bastion.agents.getMemoryUpkeep("chief")).working?.botId).toBe("chief");
    // The model holds its answer while this turn runs to its end.
    await bastion.turn("chief", "Que horas são?");
    expect((await running).map(({ work, outcome }) => [work, outcome])).toEqual([
      ["notes", "nothing"],
      ["labels", "stopped"],
    ]);
    await provider.work({ usage: USAGE, labels: { answer: labelling(label(job.number)) } });
    await pause(80);
    expect((await bastion.agents.jobMemories("chief"))[0]).toMatchObject({
      label: null,
      tries: null,
    });
    // Nothing of it was lost.
    expect(await labelRuns(bastion)).toMatchObject([{ outcome: "done", accepted: 1 }]);
    expect(logged).toEqual([]);
  });
});

it("on Codex, the request for labels is sealed as the one for notes, in a folder of its own", async () => {
  process.env.OPENBOT_FAKE_MCP_SERVERS = JSON.stringify([{ name: "corp.tools", tools: {} }]);
  const provider = await bench.provider("codex");
  const { bastion, job } = await worked(provider);
  await provider.work({ usage: USAGE, labels: { answer: labelling(label(job.number)) } });
  expect(
    (await bastion.agents.runUpkeep("chief")).map(({ work, outcome }) => [work, outcome]),
  ).toEqual([
    ["notes", "nothing"],
    ["labels", "done"],
  ]);
  const starts = (await protocolMessages(process.env.OPENBOT_FAKE_CODEX_LOG as string)).flatMap(
    ({ method, params }) => {
      const start = params as { cwd: string; developerInstructions?: string; config: unknown };
      const system = start?.developerInstructions ?? "";
      return method === "thread/start" && system.startsWith("BASTION_MEMORY_WORK")
        ? [{ ...start, labels: asksForLabels({ system }) }]
        : [];
    },
  );
  expect(starts.map(({ labels }) => labels)).toEqual([false, true]);
  const home = join(bench.userData, UPKEEP_REQUESTS_FOLDER);
  for (const { cwd, config } of starts) {
    expect(dirname(cwd)).toBe(home);
    expect(config).toMatchObject({
      "agents.enabled": false,
      "features.goals": false,
      mcp_servers: { "corp.tools": { enabled: false } },
    });
  }
  expect(starts[0]?.cwd).not.toBe(starts[1]?.cwd);
  expect(await readdir(home)).toEqual([]);
});

it("on Codex, a job waits for its label while a tool server is on, and loses no try", async () => {
  const provider = await bench.provider("codex");
  const { bastion, job } = await worked(provider);
  await provider.work({ usage: USAGE, labels: { answer: labelling(label(job.number)) } });
  // The notes went; then a server is on.
  const serversOnThread = vi
    .spyOn(CodexOriginBridge.prototype, "serversOnThread")
    .mockResolvedValueOnce([])
    .mockResolvedValue([{ name: "secret-server", runtimeStatus: "connected" }]);
  const codes: unknown[] = [];
  const ended = (code: unknown) => codes.push(code);
  for (const sent of [["notes"], [], []]) {
    const runs = await bastion.agents.runUpkeep("chief", { ended });
    expect(runs.map(({ work }) => work)).toEqual(sent);
  }
  expect(codes).toEqual(["codex_servers", "codex_servers", "codex_servers"]);
  expect(await labelRequests(provider)).toEqual([]);
  expect((await file()).runs).toHaveLength(1);
  expect((await bastion.agents.getMemoryUpkeep("chief")).blocked).toEqual({
    reason: "codex_servers",
  });
  expect(logged).toEqual(["Memory upkeep is waiting (codex_servers)."]);

  serversOnThread.mockResolvedValue([{ name: "secret-server", runtimeStatus: "disabled" }]);
  expect(await labelRuns(bastion)).toMatchObject([
    { outcome: "done", labels: [{ job: -job.number }], seal: { servers: 1 } },
  ]);
  expect(await bastion.agents.getMemoryUpkeep("chief")).not.toHaveProperty("blocked");
});

describe.each([true, false])("a job done while upkeep was off, with notes %s", (notes) => {
  const memory = { notes };

  it("is never sent, also after a restart, and the next one is", async () => {
    const provider = await bench.provider("claude");
    let { bastion } = await worked(provider, { memory });
    await bastion.agents.updateMemoryUpkeep({ enabled: false });
    expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
    await bastion.agents.stop();
    bastion = await start(provider, { memory });
    await bastion.turn("chief", "Calcule a folha sigilosa", WORK);
    await bastion.agents.updateMemoryUpkeep({ enabled: true });
    await pastTheSwitch();
    await bastion.agents.stop();
    bastion = await start(provider, { memory });
    expect(await labelRuns(bastion)).toEqual([]);

    await provider.work({ labels: { answer: labelling() } });
    later(1);
    await bastion.turn("chief", "Traduza o contrato", WORK);
    const [run] = await labelRuns(bastion);
    const jobs = await bastion.agents.jobMemories("chief");
    expect(jobs).toHaveLength(3);
    expect(run?.refused).toEqual([{ job: jobs[2]?.id, code: "not_labelled" }]);
    expect(jobs.slice(0, 2).map(({ tries }) => tries?.code)).toEqual([
      "said_while_off",
      "said_while_off",
    ]);
    const sent = await everythingSent(provider);
    expect(sent).toContain("Traduza o contrato");
    expect(sent).not.toContain(REQUEST);
    expect(sent).not.toContain("folha sigilosa");
  });

  it.each(MEMORY_PROVIDERS)(
    "is never sent when the switch is turned on in the middle of it (%s)",
    async (name) => {
      const provider = await bench.provider(name);
      const bastion = await start(provider, { memory });
      await bastion.agent("chief");
      await bastion.agents.updateMemoryUpkeep({ enabled: false });
      const text = "Calcule a folha sigilosa";
      await provider.script({ when: text, calls: [SALES, SAVE], hold: true });
      await bastion.agents.sendMessage({ botId: "chief", text });
      await waitFor(async () => (await provider.answers()).length === 2);
      await waitFor(
        () => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "running",
      );
      later(1);
      await bastion.agents.updateMemoryUpkeep({ enabled: true });
      await pastTheSwitch();
      const running = bastion.agents.listQueue("chief").deliveries.at(-1);
      await bastion.agents.interrupt("chief", running?.turnId as string);
      await waitFor(
        () => bastion.agents.listQueue("chief").deliveries.at(-1)?.status === "interrupted",
      );
      await bastion.agents.setQueuePaused("chief", false);
      later(1);
      // Said with upkeep on, of a job that began while it was off: the job stays away whole.
      await bastion.turn("chief", "continue", WORK);
      const jobs = await jobsWhen(bastion, ([job]) => job?.steps === 4);
      expect(jobs).toHaveLength(1);
      expect(await labelRuns(bastion)).toEqual([]);
      expect(await labelRequests(provider)).toEqual([]);
      expect(await everythingSent(provider)).not.toContain("folha sigilosa");
      expect((await bastion.agents.jobMemories("chief"))[0]?.tries?.code).toBe("said_while_off");
    },
  );
});

it("what she sends while the agent still works on a job is never sent as said after its result", async () => {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const provider = await bench.provider("claude");
  // Here both clocks are the system's, as in the app.
  const bastion = await start(provider, {
    clock: Date.now,
    extraTools: {
      ...scenario,
      handle: async () => {
        calls += 1;
        if (calls === 2) await released;
        return { contentItems: [{ type: "inputText", text: FROM_TOOL }], success: true };
      },
    },
  });
  await bastion.agent("chief");
  await provider.script({ when: REQUEST, ...WORK });
  const asked = await bastion.agents.sendMessage({ botId: "chief", text: REQUEST });
  await waitFor(() => calls === 2);
  const early = "perfeito, obrigada!";
  await provider.script({ when: early, answer: "De nada." });
  const queued = await bastion.agents.sendMessage({ botId: "chief", text: early });
  const sentAt = Date.now();
  await waitFor(() => Date.now() > sentAt);
  release();
  await bastion.ended("chief", asked.deliveries[0]?.id);
  await bastion.ended("chief", queued.deliveries[0]?.id);
  await bastion.turn("chief", CORRECTION);
  const [job] = await jobsWhen(bastion, ([one]) => one?.body.includes(CORRECTION) === true);
  const [first, said] = [await idOf(bastion, early), await idOf(bastion, CORRECTION)];
  expect(first).toBeGreaterThan(job?.id ?? Number.NaN);

  await provider.work({
    labels: {
      answer: labelling(
        label(job?.number ?? 0, {
          verdict: "accepted",
          said: [{ source_id: first, quote: early }],
        }),
      ),
    },
  });
  const [run] = await labelRuns(bastion);
  expect(run).toMatchObject({ labels: [], refused: [{ job: job?.id, code: "source_not_after" }] });
  expect(run?.entryIds).toContain(said);
  expect(run?.entryIds).not.toContain(first);
  const [request] = await labelRequests(provider);
  expect(request?.prompt).toContain(`person after #${said}: ${CORRECTION}\n`);
  expect(request?.prompt).not.toContain("perfeito");
});

it("a request never carries what a tool was given under another provider", async () => {
  const [codex, claude] = [await bench.provider("codex"), await bench.provider("claude")];
  const both = { providers: { ...codex.options.providers, ...claude.options.providers } };
  const { bastion } = await worked(codex, both);
  await bastion.agents.updateBot({ botId: "chief", model: claude.model });
  await claude.work({ labels: { answer: labelling() } });
  expect(await labelRuns(bastion)).not.toEqual([]);
  expect(await codex.workRequests()).toEqual([]);
  const [request] = await labelRequests(claude);
  expect(request?.prompt).toContain(
    "\nsteps: a step done under another provider; a step done under another provider\n",
  );
  expect(request?.prompt).not.toMatch(/2026-W53|save_report|loja A 120/);
});

it("a planted job is labelled only when the seam asks", async () => {
  const provider = await bench.provider("claude");
  const bastion = await start(provider);
  await bastion.agent("chief");
  const at = NOW - 7 * 24 * 60 * MINUTE;
  const common = { at, visibility: "search" as const, turnId: "seed" };
  await bastion.agents.seedMemory("chief", [
    { ...common, key: "seed:m", kind: "message", actor: "person", text: REQUEST },
    ...["one", "two"].flatMap((callId): MemoryEventInput[] => {
      const step = { ...common, callId, tool: "scenario.sales", text: "{}" };
      return [
        { ...step, key: `${callId}:c`, kind: "tool_call", actor: "agent" },
        { ...step, key: `${callId}:r`, kind: "tool_result", actor: "tool" },
      ];
    }),
    { ...common, key: "seed:a", kind: "answer", actor: "agent", text: "Pronto." },
  ]);
  await bastion.agents.buildJobMemories("chief");
  const [job] = await bastion.agents.jobMemories("chief");
  await provider.work({ labels: { answer: labelling(label(job?.number ?? 0)) } });
  expect(await labelRuns(bastion)).toEqual([]);
  expect(await labelRuns(bastion, true)).toMatchObject([
    { accepted: 1, labels: [{ job: job?.id, verdict: "no_answer", relabel: false }] },
  ]);
});

it("labels stop at their share of the day while notes go on, and the limit is not said to be reached", async () => {
  const provider = await bench.provider("claude");
  const { bastion, job } = await worked(provider);
  await bastion.agents.updateMemoryUpkeep({ dailyLimitTokens: 50_000 });
  await provider.work({
    usage: USAGE,
    labels: {
      answer: labelling(label(job.number)),
      usage: { inputTokens: 15_000, outputTokens: 0 },
    },
  });
  expect(await labelRuns(bastion)).toHaveLength(1);
  await bastion.turn("chief", "Traduza o contrato", WORK);
  const codes: unknown[] = [];
  const runs = await bastion.agents.runUpkeep("chief", { ended: (code) => codes.push(code) });
  expect(runs.map((run) => run.work)).toEqual(["notes"]);
  expect(codes).toEqual(["share"]);
  expect(await bastion.agents.getMemoryUpkeep("chief")).toMatchObject({
    usable: true,
    limitReached: false,
    // Two requests for notes and one for labels.
    usedTokens: 18_120,
    agentTokens: 18_120,
  });
});

it("with notes off labels alone are asked for, up to their share of the day", async () => {
  const provider = await bench.provider("claude");
  const { bastion, job } = await worked(provider, { memory: { notes: false } });
  await bastion.agents.updateMemoryUpkeep({ dailyLimitTokens: 50_000 });
  await provider.work({
    labels: {
      answer: labelling(label(job.number)),
      usage: { inputTokens: 15_000, outputTokens: 0 },
    },
  });
  const codes: unknown[] = [];
  const ended = (code: unknown) => codes.push(code);
  const run = async () =>
    (await bastion.agents.runUpkeep("chief", { ended })).map(({ work }) => work);
  expect(await run()).toEqual(["labels"]);
  expect(await run()).toEqual([]);
  await bastion.turn("chief", "Traduza o contrato", WORK);
  expect(await run()).toEqual([]);
  expect(codes).toEqual([null, "notes_off", "share"]);
  expect(await provider.workRequests()).toHaveLength(1);
  expect(await bastion.agents.getMemoryUpkeep("chief")).toMatchObject({
    enabled: true,
    notes: false,
    limitReached: false,
    usedTokens: 15_000,
  });
});

it("jobs remembered before are not asked about once the memories of jobs are off", async () => {
  const provider = await bench.provider("claude");
  let { bastion, job } = await worked(provider);
  await bastion.agents.stop();
  bastion = await start(provider, { memory: { processes: false } });
  await provider.work({ labels: { answer: labelling(label(job.number)) } });
  later(120);
  await waitFor(async () => {
    await look();
    return observed.length > 0;
  });
  // Nothing more comes: the pause of these looks is before a check that nothing did.
  await look(3);
  expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
  expect(observed.map((run) => run.work)).toEqual(["notes"]);
  expect(await labelRequests(provider)).toEqual([]);
});

it("without the memories of jobs no label is ever asked for, and notes are made as before", async () => {
  const provider = await bench.provider("claude");
  const bastion = await start(provider, { memory: { processes: false } });
  await bastion.agent("chief");
  for (const text of [REQUEST, "Outro trabalho", "Mais um"]) {
    await bastion.turn("chief", text, WORK);
  }
  const source = await idOf(bastion, REQUEST);
  await provider.work({
    usage: USAGE,
    answer: JSON.stringify({
      operations: [
        { op: "add", kind: "fact", text: "Há um relatório.", source_id: source, quote: REQUEST },
      ],
    }),
  });
  later(120);
  await waitFor(async () => {
    await look();
    return observed.length > 0;
  });
  await look(3);
  expect(observed).toMatchObject([{ work: "notes", outcome: "done", accepted: 1 }]);
  expect(await bastion.agents.runUpkeep("chief")).toEqual([]);
  expect(await labelRequests(provider)).toEqual([]);
  expect(await provider.workRequests()).toHaveLength(1);
  expect(await bastion.agents.getMemoryUpkeep("chief")).toMatchObject({
    usable: true,
    enabled: true,
    usedTokens: 1_560,
    limitReached: false,
  });
});
