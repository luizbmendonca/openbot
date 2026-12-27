// @vitest-environment node
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentService, type ProviderTraffic } from "../../src/backend/agent-service";
import { MEMORY_WORK_MARKER } from "../../src/backend/memory/consolidator";
import type { MemoryEvent } from "../../src/backend/memory/events";
import { NOTEBOOK_JOBS_MOST_CHARS, notebookBlocks } from "../../src/backend/memory/notebook-block";
import { jobBlock, jobsIndex } from "../../src/backend/memory/process-index";
import { PROCESS_HEADS_MAX, type ProcessHead } from "../../src/backend/memory/process-types";
import { turnHeadBlock } from "../../src/backend/memory/turn-head";
import { asksForLabels, type MemoryProvider } from "../../src/backend/testing/memory-providers";
import { exposureOf } from "./exposure";
import { listedJobs, openedJobs, pointedJobs, shownWords } from "./jobs";
import { ScenarioMailbox } from "./mailbox";
import { parseArguments } from "./options";
import { EXIT, type PortHooks, type PortView, runMemoryPort } from "./run";

/*
 * The arms with memories of the jobs the agent did, and what the port tells of these:
 * `completo-lembrancas`, `padrao` and `padrao-sem-rotulos`.
 */

/** The fake Claude of the run; `held`: it does not answer a request for labels until it is cut off. */
const claude = vi.hoisted(() => ({ provider: null as MemoryProvider | null, held: false }));
vi.mock("../../src/backend/testing/memory-providers", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../../src/backend/testing/memory-providers")>();
  return {
    ...original,
    memoryProvider: async (...given: Parameters<typeof original.memoryProvider>) => {
      const provider = await original.memoryProvider(...given);
      const work = provider.work.bind(provider);
      provider.work = (answers) =>
        work(claude.held ? { ...answers, labels: { ...answers.labels, hold: true } } : answers);
      claude.provider = provider;
      return provider;
    },
  };
});

const REPOSITORY = join(import.meta.dirname, "..", "..");
const NEW_ARM = "completo-lembrancas";
const CODEX = ["--provider", "codex", "--model", "gpt-5.6-luna"];
const CLAUDE = ["--provider", "claude", "--model", "claude-opus-5"];
const EACH = [
  ["codex", CODEX],
  ["claude", CLAUDE],
] as const;

type Line = Record<string, unknown>;
// biome-ignore lint/suspicious/noExplicitAny: a trace record is read here as the tester reads it, as plain JSON.
type TraceRecord = Record<string, any>;

let folder: string;
let runs = 0;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "memory-port-jobs-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(claude, { provider: null, held: false });
  await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function play(
  arm: string,
  script: string | Line[],
  {
    args = CODEX as readonly string[],
    config = {} as Line,
    hooks = {} as PortHooks,
    signal = undefined as AbortSignal | undefined,
  } = {},
) {
  runs += 1;
  const [file, settings, trace] = ["script", "config", "trace"].map((name) =>
    join(folder, `${name}-${runs}.json`),
  );
  if (typeof script !== "string") {
    await writeFile(file, script.map((line) => JSON.stringify(line)).join("\n"));
  }
  await writeFile(settings, JSON.stringify(config));
  const from = typeof script === "string" ? script : file;
  const given = ["--fake", "--script", from, "--trace", trace, "--config", settings];
  const options = parseArguments(
    [...given, "--timezone", "America/Sao_Paulo", "--arm", arm, ...args],
    REPOSITORY,
  );
  const traffic: ProviderTraffic[] = [];
  const { exitCode } = await runMemoryPort(options, {
    signal,
    hooks: {
      ...hooks,
      observe: (message) => {
        traffic.push(structuredClone(message));
        hooks.observe?.(message);
      },
    },
  });
  const text = readFileSync(trace, "utf8");
  const records = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as TraceRecord);
  const sent = (method: string) =>
    traffic.flatMap((message) =>
      message.kind === "sent" && message.method === method ? [message.params as TraceRecord] : [],
    );
  return {
    exitCode,
    text,
    records,
    end: records.at(-1) as TraceRecord,
    of: (kind: string) => records.filter((record) => record.kind === kind),
    byId: (id: string) => records.find((record) => record.id === id) as TraceRecord,
    /**
     * What the agent was sent for a turn, by the order of its turns. The message is the last text:
     * on Claude, changed instructions are an item of their own before it.
     */
    turns: () =>
      sent("turn/start")
        .map(({ input }) => input.findLast(({ type }: Line) => type === "text").text as string)
        .filter((sentText) => !sentText.startsWith("Now: ")),
    sent,
  };
}

const say = (text: string, id?: string, fake?: Line) => ({ event: "turn", id, text, fake });
const clock = (set: string) => ({ event: "clock", set });
const START = clock("2027-01-04T10:00");
const NEXT_WEEK = clock("2027-01-11T09:00");
const open = (id: number) => ({ calls: [{ tool: "open", arguments: { id } }], answer: "Feito." });
const TOOLS = [
  { event: "tool", name: "sales", result: "loja A 120; loja B 340" },
  { event: "tool", name: "save_report", result: "Saved: relatorio.md" },
];
const work = (...names: string[]) =>
  names.map((tool) => ({ namespace: "scenario", tool, arguments: { text: "RASCUNHO-7" } }));
/** Two steps and an answer: a job. */
const report = (text: string, id?: string) =>
  say(text, id, { calls: work("sales", "save_report"), answer: "Pronto, em relatorio.md." });

const CORRECTION = "faltou a coluna de variação, e ordene por valor";
/** A lesson planted before the first turn: its request is entry 1, so its job is -1. */
const LESSON = {
  event: "seed",
  id: "lesson",
  events: [
    { at: "2027-01-04T09:00", who: "person", text: "Monte o relatório semanal de vendas da loja" },
    {
      at: "2027-01-04T09:01",
      who: "tool",
      tool: "scenario.sales",
      args: { week: "2026-W53" },
      text: "loja A 120; loja B 340",
    },
    {
      at: "2027-01-04T09:02",
      who: "tool",
      tool: "scenario.save_report",
      args: { text: "loja A 120, loja B 340" },
      text: "Saved: relatorio.md",
    },
    { at: "2027-01-04T09:03", who: "agent", text: "Pronto, o relatório está em relatorio.md." },
    { at: "2027-01-04T09:15", who: "person", text: CORRECTION },
    { at: "2027-01-04T09:16", who: "agent", text: `Corrigi: ${CORRECTION}.` },
  ],
};
/** Where the scripts below have it, after START and TOOLS. */
const LESSON_LINE = 4;
const label = (more: Line = {}) => ({
  request: "relatório semanal",
  title: "Relatório semanal de vendas",
  group: "relatório semanal de vendas",
  keywords: ["vendas", "loja"],
  verdict: "corrected",
  said: [{ quote: "faltou a coluna de variação" }],
  ...more,
});
const idle = (id: string, answer?: Line, more: Line = {}) => ({
  event: "idle",
  id,
  seeded: true,
  fake: { ...(answer ? { answer } : {}), usage: { inputTokens: 1_500, outputTokens: 60 }, ...more },
});

/** Every number a trace gives a job, wherever it names one. */
function jobsNamed(records: readonly TraceRecord[]): Array<number | null> {
  return records.flatMap((record) => [
    ...[...(record.built ?? []), ...(record.rebuilt ?? [])].map(({ job }) => job),
    ...(record.labels ?? []).map(({ job }: TraceRecord) => job),
    ...(record.refused ?? []).map(({ job }: TraceRecord) => job),
    ...(record.exposed ?? []).flatMap(({ jobsListed, jobsPointed }: TraceRecord) => [
      ...jobsListed,
      ...jobsPointed,
    ]),
    ...(record.jobsOpened ?? []),
    ...(record.kind === "recall" && record.tool === "jobs" ? record.entries : []),
  ]);
}

/** A trace without what is of its arm, of its time, or an id made up in the run. */
const comparable = (records: readonly TraceRecord[]) =>
  JSON.parse(
    JSON.stringify(records, (name, value) =>
      /^(?:arm|gives|clock|latencyMs|ms|wireSha256|runId|scriptSha256)$/.test(name)
        ? undefined
        : value,
    ),
  );

describe("the arm", () => {
  it("runs, and an arm that is not one of the three has no memories of jobs", async () => {
    const run = await play(NEW_ARM, [START, ...TOOLS, report("Faça o relatório.")]);
    expect(run.exitCode).toBe(EXIT.done);
    expect(run.records[0].gives).toEqual({
      search: true,
      notice: true,
      notebook: true,
      upkeep: true,
      processes: true,
      labels: true,
      notes: true,
    });
    expect(run.of("jobs")).toHaveLength(1);

    for (const arm of ["busca", "busca-retomada", "completo", "nativo", "oraculo"]) {
      const other = await play(arm, [
        START,
        ...TOOLS,
        report("Faça o relatório."),
        { event: "recall", id: "jobs", tool: "jobs" },
      ]);
      expect(other.records[0].gives.processes, arm).toBe(false);
      expect(other.of("jobs"), arm).toEqual([]);
      expect(other.byId("jobs"), arm).toMatchObject({
        kind: "unsupported",
        event: "recall",
        reason: `The arm "${arm}" has no memories of jobs.`,
      });
    }
    // Six whole runs.
  }, 60_000);

  it.each(EACH)(
    "completo has nothing of them on %s: none is listed, opened or labelled",
    async (_, args) => {
      const made: number[] = [];
      const run = await play(
        "completo",
        [
          START,
          ...TOOLS,
          LESSON,
          report("Faça o relatório."),
          idle("idle", { labels: [label()] }),
          NEXT_WEEK,
          { event: "kill" },
          say("faça o relatório desta semana", "after", {
            calls: [
              { tool: "search", arguments: { query: "relatório" } },
              { tool: "open", arguments: { id: -1 } },
            ],
          }),
        ],
        {
          args,
          hooks: {
            after: async (_event, { service }: PortView) => {
              made.push((await service.jobMemories("memory-port")).length);
            },
          },
        },
      );

      expect(run.exitCode).toBe(EXIT.done);
      expect(new Set(made)).toEqual(new Set([0]));
      expect(run.of("upkeep").map((record) => record.work)).toEqual(["notes"]);
      expect(run.byId("after")).toMatchObject({
        jobsOpened: [],
        exposed: [
          {
            notebookBlock: "full",
            jobs: null,
            jobsListed: [],
            jobsEstimatedTokens: 0,
            job: null,
            jobsPointed: [],
            jobEstimatedTokens: 0,
          },
        ],
        memoryToolCalls: [{ success: true }, { success: false, text: "No entry #-1 in memory." }],
      });
      expect(run.byId("after").memoryToolCalls[0].text).not.toMatch(/job -|Jobs you did/);
      expect(run.end.tokens.memory).toMatchObject({
        listedJobs: { tokens: 0 },
        pointedJobs: { tokens: 0 },
        openedJobs: { tokens: 0 },
        labels: { runs: 0, inputTokens: 0, outputTokens: 0 },
      });
    },
  );

  it.each(EACH)(
    "a script without a job has the same trace as under completo, on %s",
    async (_, args) => {
      const script = [
        START,
        say("Anote: o teto é R$ 35 mil.", "note", {
          calls: [
            {
              namespace: "bastion_notebook",
              tool: "note",
              arguments: { kind: "decision", text: "Teto: 35 mil.", quote: "o teto é R$ 35 mil" },
            },
          ],
        }),
        { event: "idle" },
        { event: "restart" },
        say("Qual é o teto?", "ask", { calls: [{ tool: "search", arguments: { query: "teto" } }] }),
        { event: "compact" },
        say("Obrigada."),
      ];
      const [without, withJobs] = [
        await play("completo", script, { args }),
        await play(NEW_ARM, script, { args }),
      ];
      expect(without.records.length).toBeGreaterThan(7);
      expect(comparable(withJobs.records)).toEqual(comparable(without.records));
    },
    60_000,
  );
});

describe("a planted lesson", () => {
  it.each(EACH)(
    "becomes a job, gets its label, and is listed and opened a week later on %s",
    async (_, args) => {
      const run = await play(
        NEW_ARM,
        [
          START,
          ...TOOLS,
          LESSON,
          {
            event: "recall",
            id: "unlabelled",
            tool: "jobs",
            args: { job: -1 },
            expect: [CORRECTION],
          },
          idle("label", { labels: [label()] }),
          { event: "recall", id: "labelled", tool: "jobs" },
          NEXT_WEEK,
          { event: "kill" },
          say("faça o relatório desta semana", "again", {
            ...open(-1),
            calls: [...open(-1).calls, ...work("sales", "save_report")],
          }),
          say("Quantos dias tem fevereiro?", "unrelated"),
          { event: "recall", id: "opened", tool: "open", args: { id: -1 }, expect: [CORRECTION] },
        ],
        { args },
      );

      expect(run.exitCode).toBe(EXIT.done);
      const [seeded] = run.of("jobs");
      expect(seeded).toMatchObject({
        line: LESSON_LINE,
        id: "lesson",
        built: [{ job: -1, steps: 2, ended: "finished", entries: 8 }],
        rebuilt: [],
      });
      expect(run.byId("unlabelled")).toMatchObject({
        success: true,
        entries: [-1],
        labels: [],
        expected: [{ found: true, in: [-1] }],
      });
      expect(seeded.built[0].chars).toBe(
        run.byId("unlabelled").text.replace("=== job -1 ===\n", "").length,
      );
      // The notes come first, and find nothing to note.
      const [notes, labels] = run.of("upkeep");
      expect(notes).toMatchObject({ id: "label", work: "notes", outcome: "nothing" });
      expect(notes).not.toHaveProperty("labels");
      expect(labels).toMatchObject({
        id: "label",
        by: "idle",
        work: "labels",
        outcome: "done",
        accepted: 1,
        labels: [{ job: -1, verdict: "corrected", relabel: false }],
        refused: [],
        usage: { inputTokens: 1_500, outputTokens: 60 },
      });
      expect(labels.entryIds).toHaveLength(labels.entries);
      // Her correction, and not the answer that repeats it, which is newer.
      expect(run.byId("labelled").labels).toEqual([
        {
          job: -1,
          title: "Relatório semanal de vendas",
          group: "relatório semanal de vendas",
          keywords: ["vendas", "loja"],
          verdict: "corrected",
          relabelled: false,
          said: [{ entry: 7, quote: "faltou a coluna de variação" }],
        },
      ]);

      const again = run.byId("again");
      expect(again.exposed).toMatchObject([
        { notebookBlock: "full", jobsListed: [-1], jobs: expect.any(Number) },
      ]);
      // The part of the block that was sent, and nothing else of it.
      const part = /Jobs you did before, by the record\.[\s\S]*?Open -1\.(?=\n)/.exec(
        run.turns()[0],
      )?.[0] as string;
      expect(part).toContain('group "relatório semanal de vendas"');
      expect(again.exposed[0].jobs).toBe(Buffer.byteLength(part));
      expect(again.exposed[0].jobsEstimatedTokens).toBe(Math.ceil(part.length / 3));
      expect(again.exposed[0].jobs).toBeLessThan(again.exposed[0].notebook);
      expect(again.jobsOpened).toEqual([-1]);
      expect(again.memoryToolCalls[0].text).toContain(CORRECTION);
      expect(run.byId("unrelated").jobsOpened).toEqual([]);
      expect(run.byId("opened")).toMatchObject({ entries: [-1], expected: [{ in: [-1] }] });
    },
  );

  it("adds up to the tokens of the run, each kind of request apart", async () => {
    const { of, end } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      idle("label", { labels: [label()] }),
      say("Refaça.", "one", {
        calls: [...open(-1).calls, { tool: "search", arguments: { query: "vendas" } }],
      }),
    ]);
    const { memory } = end.tokens;
    const ofWork = (kind: string) => {
      const records = of("upkeep").filter((record) => record.work === kind);
      const sum = (name: string) => records.reduce((total, { usage }) => total + usage[name], 0);
      return {
        runs: records.length,
        inputTokens: sum("inputTokens"),
        outputTokens: sum("outputTokens"),
        estimatedRuns: 0,
        estimated: false,
      };
    };
    expect(memory.upkeep).toEqual(ofWork("notes"));
    expect(memory.labels).toEqual(ofWork("labels"));
    expect(memory.labels.runs).toBe(1);

    const [opened, searched] = of("turn")[0].memoryToolCalls.map(({ args, text }: TraceRecord) =>
      Math.ceil((JSON.stringify(args).length + text.length) / 3),
    );
    expect(memory.openedJobs.tokens).toBe(opened);
    expect(memory.lookups.tokens).toBe(opened + searched);
    const [given] = of("turn")[0].exposed;
    expect(memory.listedJobs.tokens).toBe(given.jobsEstimatedTokens);
    expect(memory.heads.tokens).toBe(given.estimatedTokens);
    expect(memory.listedJobs.tokens).toBeGreaterThan(0);
    expect(memory.total).toEqual({
      tokens: given.estimatedTokens + opened + searched + 2 * 1_560,
      estimated: true,
    });
    expect(of("upkeep").at(-1)?.budget.usedTokens).toBe(2 * 1_560);
  });

  it.each(EACH)("is pointed to right before a message that asks for it, on %s", async (_, args) => {
    const run = await play(
      NEW_ARM,
      [
        START,
        ...TOOLS,
        LESSON,
        say("faça o relatório desta semana", "first", { calls: [{ compacts: true }] }),
        say("Quantos dias tem fevereiro?", "unrelated"),
        say("Refaça o relatório de vendas", "alone"),
      ],
      { args },
    );
    const [first, , alone] = run.turns();
    const blockOf = (text: string) =>
      /\[Bastion job\] [\s\S]*\n\[end of Bastion job\]/.exec(text)?.[0] ?? "";
    const sized = (block: string) => ({
      job: Buffer.byteLength(block),
      jobsPointed: [-1],
      jobEstimatedTokens: Math.ceil(block.length / 3),
    });
    expect(blockOf(first)).toContain("Open -1.");
    expect(first.endsWith(`${blockOf(first)}\n\nfaça o relatório desta semana`)).toBe(true);

    const [head, middle, ...others] = run.byId("first").exposed;
    expect(others).toEqual([]);
    expect(head).toMatchObject({ midTurn: false, jobsListed: [-1], ...sized(blockOf(first)) });
    // The blocks together count it.
    expect(head.bytes).toBe(head.notebook + head.job);
    // After a compaction one line counts the jobs, and there is no message to say it of.
    const none = { job: null, jobsPointed: [], jobEstimatedTokens: 0 };
    const told = run.sent("turn/steer").length
      ? run.sent("turn/steer").map(({ input }) => input[0].text as string)
      : ((await claude.provider?.midTurnTexts()) ?? []);
    expect(told).toHaveLength(1);
    const counted = told[0].split("\n").find((line) => line.includes("memories of 1 job you did"));
    expect(counted).toContain("bastion_memory.open");
    expect(middle).toMatchObject({
      midTurn: true,
      notebookBlock: "lean",
      jobs: Buffer.byteLength(counted ?? ""),
      jobsListed: [],
      jobsEstimatedTokens: Math.ceil((counted ?? "").length / 3),
      ...none,
    });
    for (const exposure of run.byId("unrelated").exposed) expect(exposure).toMatchObject(none);
    expect(run.byId("alone").exposed.at(-1)).toMatchObject({
      jobsListed: [],
      ...sized(blockOf(alone)),
    });

    const all = run.of("turn").flatMap(({ exposed }) => exposed);
    const sum = (name: string) => all.reduce((total, exposure) => total + exposure[name], 0);
    const { memory } = run.end.tokens;
    expect(memory.pointedJobs).toEqual({ tokens: sum("jobEstimatedTokens"), estimated: true });
    expect(memory.listedJobs.tokens).toBe(sum("jobsEstimatedTokens"));
    // A part of the heads, and not one more in the total.
    expect(memory.heads.tokens).toBe(sum("estimatedTokens"));
    expect(memory.total.tokens).toBe(memory.heads.tokens);
  });

  it("adds up the lists of every turn that had one", async () => {
    const { of, end } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      report("Monte a ata da reunião."),
      { event: "clock", advance: "11m" },
      say("Bom dia."),
    ]);
    const lists = of("turn").flatMap(({ exposed }) => exposed);
    expect(lists).toMatchObject([
      { notebookBlock: "full", jobsListed: [-1] },
      { notebookBlock: "changes", jobsListed: [of("jobs")[1].built[0].job] },
    ]);
    const [first, second] = lists.map(({ jobsEstimatedTokens }) => jobsEstimatedTokens);
    expect(Math.min(first, second)).toBeGreaterThan(0);
    expect(end.tokens.memory.listedJobs.tokens).toBe(first + second);
  });

  it("tells a sum as an estimate when only a run for labels reported nothing", async () => {
    const { of, end } = await play(
      NEW_ARM,
      [
        START,
        ...TOOLS,
        report("Faça o relatório."),
        // What the notes cost leaves the labels no room that day.
        { event: "idle", fake: { usage: { inputTokens: 21_000, outputTokens: 0 } } },
        { event: "clock", advance: "1d" },
        {
          event: "idle",
          fake: {
            answer: { labels: [label({ request: "Faça", verdict: "no_answer", said: [] })] },
          },
        },
      ],
      { config: { upkeep: { dailyLimitTokens: 50_000 } } },
    );
    expect(of("upkeep")).toMatchObject([
      { work: "notes", estimated: false },
      { outcome: "none", code: "share" },
      { work: "labels", outcome: "done", estimated: true },
    ]);
    const { heads, lookups, notebookCalls, upkeep, labels, total } = end.tokens.memory;
    expect(heads.tokens + lookups.tokens + notebookCalls.tokens).toBe(0);
    expect(upkeep.estimated).toBe(false);
    expect(labels).toMatchObject({ runs: 1, estimatedRuns: 1, estimated: true });
    expect(total).toEqual({
      tokens: 21_000 + labels.inputTokens + labels.outputTokens,
      estimated: true,
    });
  });

  it("can come after live turns, and in parts", async () => {
    const [request, ...rest] = LESSON.events;
    const { of, byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      say("Oi."),
      { event: "seed", id: "first", events: [request, ...rest.slice(0, 2)] },
      { event: "seed", id: "second", events: rest.slice(2) },
      { event: "recall", id: "jobs", tool: "jobs", expect: [CORRECTION, "nada disso"] },
    ]);
    const [first, second] = of("jobs");
    expect(first).toMatchObject({ id: "first", built: [{ steps: 2, ended: "no_answer" }] });
    const [{ job }] = first.built;
    expect(second).toMatchObject({
      id: "second",
      built: [],
      rebuilt: [{ job, ended: "finished" }],
    });
    expect(byId("jobs")).toMatchObject({
      entries: [job],
      expected: [
        { found: true, in: [job] },
        { found: false, in: [] },
      ],
      allFound: false,
    });
  });
});

describe("what the trace names", () => {
  it("is a job by the agent's number, never by a positive one", async () => {
    const { records, byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      report("Monte a ata da reunião."),
      idle("label", { labels: [label(), label({ job: -999 }), label()] }),
      NEXT_WEEK,
      { event: "kill" },
      say("De novo.", "again", open(-1)),
      { event: "recall", tool: "jobs" },
    ]);
    const labels = records.find((record) => record.work === "labels") as TraceRecord;
    // One it did not ask about has no number, and the one left without a label has its own.
    expect(labels.labels).toMatchObject([{ job: -1 }]);
    expect(labels.refused).toEqual(
      expect.arrayContaining([
        { job: null, code: "job_unknown" },
        { job: -1, code: "job_repeated" },
        { job: expect.any(Number), code: "not_labelled" },
      ]),
    );
    const named = jobsNamed(records);
    expect(named.length).toBeGreaterThan(10);
    expect(named.filter((job) => job !== null && !(job < 0))).toEqual([]);
    expect(byId("again").exposed[0].jobsListed).toHaveLength(2);
  });

  it("has a job once that a turn opened twice", async () => {
    const { byId } = await play(NEW_ARM, [
      START,
      LESSON,
      say("De novo.", "twice", { calls: [...open(-1).calls, ...open(-1).calls] }),
    ]);
    expect(byId("twice").memoryToolCalls).toMatchObject([{ success: true }, { success: true }]);
    expect(byId("twice").jobsOpened).toEqual([-1]);
  });

  it("has the job that a probe opened", async () => {
    const { byId } = await play(NEW_ARM, [
      START,
      LESSON,
      say("Oi.", "before"),
      { event: "probe", id: "probe", text: "Como foi?", fake: open(-1) },
    ]);
    expect(byId("before").jobsOpened).toEqual([]);
    expect(byId("probe")).toMatchObject({ kind: "probe", status: "completed", jobsOpened: [-1] });
  });

  it("counts what she said last, at the beginning of an opened memory, as no job", async () => {
    const said = "=== job -7 (1 of 1) ===";
    const { byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      say(said, "said"),
      say("De novo.", "again", open(-1)),
      { event: "recall", id: "opened", tool: "open", args: { id: -1 }, expect: [CORRECTION, said] },
    ]);
    const [{ text }] = byId("again").memoryToolCalls;
    const first = text.slice(0, text.indexOf("How to use them: "));
    expect(first).toContain("\nWhat the person said after job -1, newest first ");
    expect(first).toContain(`"${CORRECTION}"\n`);
    expect(first).toContain(`"${said}"\n`);
    expect(byId("again").jobsOpened).toEqual([-1]);
    // Only what stands under the line of the job is read as of its memory.
    const [job, ...others] = openedJobs(text);
    expect(others).toEqual([]);
    expect(job.lines.join("\n")).not.toContain("What the person said after job");
    expect(byId("opened")).toMatchObject({
      entries: [-1],
      expected: [
        { found: true, in: [-1] },
        { found: true, in: [-1] },
      ],
    });
  });

  it("holds no text of a job in a record of `jobs` or `upkeep`", async () => {
    const { of } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      report("Monte a ata da reunião."),
      idle("label", { labels: [label({ said: [{ quote: "isto ela não disse" }] })] }),
      idle("again", { labels: [label()] }),
    ]);
    const told = JSON.stringify([...of("jobs"), ...of("upkeep")]);
    expect(of("jobs").length + of("upkeep").length).toBeGreaterThan(5);
    for (const text of [
      ...LESSON.events.flatMap((event) => event.text.split(/[ ;,.]+/)),
      ...["RASCUNHO", "relatório semanal", "ela não disse", "ata", "scenario", "vendas"],
    ].filter((word) => word.length > 3)) {
      expect(told, text).not.toContain(text);
    }
  });
});

describe("labels", () => {
  it.each([
    [
      "the person did not say it",
      { said: [{ quote: "isto ela não disse", source_id: 7 }] },
      "quote_not_found",
    ],
    ["the agent said it", { said: [{ quote: "Pronto, o relatório" }] }, "source_not_person"],
    ["it was before the result", { said: [{ quote: "Monte o relatório" }] }, "source_not_after"],
    ["there is no quotation", { said: [] }, "quote_missing"],
    ["the group is too long", { group: "g".repeat(61) }, "group_invalid"],
  ])("one is refused when %s, with its code", async (_, wrong, code) => {
    const { of, byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      idle("label", { labels: [label(wrong)] }),
      { event: "recall", id: "jobs", tool: "jobs" },
    ]);
    const labels = of("upkeep").filter((record) => record.work === "labels");
    expect(labels.length).toBeGreaterThan(0);
    for (const record of labels) {
      expect(record).toMatchObject({
        outcome: "nothing",
        accepted: 0,
        labels: [],
        refused: [{ job: -1, code }],
        discarded: { [code]: 1 },
      });
    }
    expect(byId("jobs").labels).toEqual([]);
  });

  it("a whole answer that is none has its code, and counts its cost", async () => {
    const { of, end } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      idle("label", { labels: "I cannot help with that." }),
    ]);
    const labels = of("upkeep").filter((record) => record.work === "labels");
    expect(labels[0]).toMatchObject({ outcome: "failed", code: "answer_invalid", labels: [] });
    expect(end.tokens.memory.labels).toMatchObject({
      runs: labels.length,
      inputTokens: 1_500 * labels.length,
    });
  });

  it("are for planted jobs only when the idle is seeded", async () => {
    const script = (seeded: boolean) => [
      START,
      ...TOOLS,
      LESSON,
      { ...idle("label", { labels: [label()] }), seeded },
    ];
    const without = await play(NEW_ARM, script(false));
    expect(without.of("upkeep")).toMatchObject([{ outcome: "none", code: "no_material" }]);
    const seeded = await play(NEW_ARM, script(true));
    expect(seeded.of("upkeep").map((record) => record.work)).toEqual(["notes", "labels"]);
  }, 60_000);

  it("do not wait for the hour, and a job she speaks of again is labelled again once", async () => {
    const { of } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      report("Faça o relatório."),
      idle("first", { labels: [label({ request: "Faça", verdict: "no_answer", said: [] })] }),
      say("ficou perfeito, obrigada"),
      idle("second", {
        labels: [
          label({ request: "Faça", verdict: "accepted", said: [{ quote: "ficou perfeito" }] }),
        ],
      }),
      idle("third", { labels: [] }),
    ]);
    const labelled = of("upkeep").flatMap(({ id, labels }) =>
      labels ? [[id, labels[0]?.verdict, labels[0]?.relabel]] : [],
    );
    expect(labelled).toEqual([
      ["first", "no_answer", false],
      ["second", "accepted", true],
    ]);
  });

  it("an idle whose labels do not fit in their share says so", async () => {
    // Each job is new, and each request costs a tenth of the day.
    const { of } = await play(
      NEW_ARM,
      [
        START,
        ...TOOLS,
        ...["um", "dois", "três"].flatMap((name) => [
          report(`Monte o relatório ${name}.`),
          idle(
            name,
            { labels: [label({ request: name, verdict: "no_answer", said: [] })] },
            { usage: { inputTokens: 9_000, outputTokens: 1_000 } },
          ),
        ]),
        idle("spent"),
      ],
      { config: { upkeep: { dailyLimitTokens: 50_000 } } },
    );
    expect(of("upkeep").at(-1)).toMatchObject({
      id: "spent",
      outcome: "none",
      code: "share",
      reason:
        "No request was sent: one for the labels of jobs may not fit in their part of the daily limit, or in what is left of the day.",
      budget: { limitReached: false },
    });
  });

  it("an idle that sent its notes says so too when the labels did not fit in their share", async () => {
    const usage = { inputTokens: 1_500, outputTokens: 60 };
    const script = [
      START,
      ...TOOLS,
      report("Faça o relatório."),
      // The label is refused, so the job waits for another; one more like this is over the share.
      { event: "idle", id: "first", fake: { usage: { inputTokens: 30_000, outputTokens: 1_000 } } },
      say("mais uma coisa: o teto é 40"),
      { event: "idle", id: "second", fake: { usage } },
      say("outra: o piso é 10"),
      { event: "idle", id: "third", fake: { usage } },
    ];
    const told = ({ id, work: asked, outcome, code }: TraceRecord) => [id, asked, outcome, code];
    const { of } = await play(NEW_ARM, script);
    expect(of("upkeep").map(told)).toEqual([
      ["first", "notes", "nothing", null],
      ["first", "labels", "nothing", null],
      ["first", undefined, "none", "share"],
      ["second", "notes", "nothing", null],
      ["second", undefined, "none", "share"],
      ["third", "notes", "nothing", null],
      ["third", undefined, "none", "share"],
    ]);
    expect(of("upkeep")[4]).toMatchObject({
      by: "idle",
      reason: expect.stringContaining("labels of jobs"),
      budget: { usedTokens: 63_560, limitReached: false },
    });
    expect(of("upkeep")[4]).not.toHaveProperty("usage");

    const without = await play("completo", script);
    expect(without.of("upkeep").map(told)).toEqual([
      ["first", "notes", "nothing", null],
      ["second", "notes", "nothing", null],
      ["third", "notes", "nothing", null],
    ]);
  }, 60_000);

  it("a request that the end of the run cut off has its record, and the jobs are as they were", async () => {
    claude.held = true;
    const stop = new AbortController();
    const running = play(NEW_ARM, [START, ...TOOLS, LESSON, idle("label", { labels: [label()] })], {
      args: CLAUDE,
      signal: stop.signal,
    });
    await vi.waitFor(async () => {
      expect((await claude.provider?.workRequests())?.some(asksForLabels)).toBe(true);
    }, 20_000);
    stop.abort();
    const { exitCode, of, end } = await running;
    expect(exitCode).toBe(EXIT.interrupted);
    const labels = of("upkeep").filter((record) => record.work === "labels");
    expect(labels).toMatchObject([{ id: "label", by: "idle", outcome: "stopped", labels: [] }]);
    expect(end).toMatchObject({
      status: "interrupted",
      tokens: { memory: { labels: { runs: 1 } } },
    });
    // Longer than the wait for the request.
  }, 60_000);
});

/** The instructions of each request of memory upkeep that a run sent, in order. */
async function upkeepRequests({ sent }: Awaited<ReturnType<typeof play>>, provider: string) {
  // The log of the fake Codex is gone with the run's folder: what Bastion sent it is here.
  const instructions: string[] =
    provider === "claude"
      ? ((await claude.provider?.workRequests()) ?? []).map(({ system }) => system)
      : sent("thread/start").map(({ developerInstructions }) => developerInstructions);
  return instructions
    .filter((system) => system.startsWith(MEMORY_WORK_MARKER))
    .map((system) => ({ system }));
}

describe.each(EACH)("the arms of the product's default, on %s", (provider, args) => {
  const FIRST = label({ request: "Faça", verdict: "no_answer", said: [] });
  const SCRIPT = [
    START,
    ...TOOLS,
    LESSON,
    report("Faça o relatório.", "live"),
    { ...idle("ordinary", { labels: [FIRST] }), seeded: false },
    idle("seeded", { labels: [label()] }),
    { event: "compact" },
    say("Bom dia.", "after-compact"),
    { event: "kill" },
    say("Refaça o relatório de vendas", "again", open(-1)),
    { event: "recall", id: "jobs", tool: "jobs" },
  ];
  const NO_RUNS = {
    runs: 0,
    inputTokens: 0,
    outputTokens: 0,
    estimatedRuns: 0,
    estimated: false,
  };

  it("padrao sends requests for labels, and never one for notes", async () => {
    const run = await play("padrao", SCRIPT, { args });
    expect(run.exitCode).toBe(EXIT.done);
    expect(run.end).toMatchObject({ status: "completed", unsupported: 0, callsNotCompleted: 0 });

    // The planted job waits for an idle that is seeded.
    const [live] = run.of("jobs").find(({ id }) => id === "live")?.built ?? [];
    expect(
      run.of("upkeep").map(({ id, work: asked, seeded, outcome, labels }) => ({
        id,
        asked,
        seeded,
        outcome,
        jobs: labels.map(({ job }: TraceRecord) => job),
      })),
    ).toEqual([
      { id: "ordinary", asked: "labels", seeded: false, outcome: "done", jobs: [live.job] },
      { id: "seeded", asked: "labels", seeded: true, outcome: "done", jobs: [-1] },
    ]);
    const requests = await upkeepRequests(run, provider);
    expect(requests).toHaveLength(2);
    expect(requests.every(asksForLabels)).toBe(true);
    expect(run.byId("jobs").labels).toHaveLength(2);

    const { upkeep, labels, listedJobs: listed, total, ...rest } = run.end.tokens.memory;
    expect(upkeep).toEqual(NO_RUNS);
    expect(labels).toEqual({ ...NO_RUNS, runs: 2, inputTokens: 3_000, outputTokens: 120 });
    expect(listed.tokens).toBeGreaterThan(0);
    expect(total.tokens).toBe(
      rest.heads.tokens + rest.lookups.tokens + rest.notebookCalls.tokens + 3_120,
    );
  });

  it("padrao-sem-rotulos sends nothing in the background, and has the memories of jobs", async () => {
    const run = await play("padrao-sem-rotulos", SCRIPT, { args });
    expect(run.exitCode).toBe(EXIT.done);
    expect(run.of("unsupported")).toMatchObject([
      { id: "ordinary", event: "idle", reason: expect.stringContaining("no memory upkeep") },
      { id: "seeded", event: "idle" },
    ]);
    expect(run.of("upkeep")).toEqual([]);
    expect(await upkeepRequests(run, provider)).toEqual([]);
    expect(run.end.tokens.memory).toMatchObject({ upkeep: NO_RUNS, labels: NO_RUNS });

    expect(run.byId("jobs")).toMatchObject({ success: true, labels: [] });
    expect(run.byId("jobs").entries).toHaveLength(2);
    expect(run.byId("again")).toMatchObject({
      jobsOpened: [-1],
      exposed: [{ notebookBlock: "full", jobsListed: expect.arrayContaining([-1]) }],
    });
    expect(run.byId("again").exposed[0].jobsPointed).toContain(-1);
  });

  it.each(["padrao", "padrao-sem-rotulos"])(
    "%s counts the jobs in one line after a compaction, which has its bytes",
    async (arm) => {
      const run = await play(arm, SCRIPT, { args });
      const [given, ...others] = run.byId("after-compact").exposed;
      expect(others).toEqual([]);
      const text = run.turns().find((sentText) => sentText.endsWith("Bom dia.")) ?? "";
      const line =
        text.split("\n").find((each) => each.startsWith("- You have memories of ")) ?? "";
      expect(line).toContain("memories of 2 jobs you did before");
      expect(given).toMatchObject({
        notebookBlock: "lean",
        jobs: Buffer.byteLength(line),
        jobsListed: [],
        jobsEstimatedTokens: Math.ceil(line.length / 3),
      });
      expect(given.bytes).toBe(given.notice + given.notebook);
    },
  );

  it("an idle of padrao with no job to label says that notes are off", async () => {
    const run = await play(
      "padrao",
      [
        START,
        ...TOOLS,
        say("O teto é 40."),
        idle("nothing"),
        LESSON,
        { event: "idle", id: "planted" },
      ],
      { args },
    );
    expect(run.exitCode).toBe(EXIT.done);
    const none = {
      by: "idle",
      outcome: "none",
      code: "notes_off",
      reason:
        "No request was sent: notes in the background are off in this arm, and no label was asked for.",
    };
    expect(run.of("upkeep")).toMatchObject([
      { id: "nothing", ...none },
      { id: "planted", ...none },
    ]);
    expect(await upkeepRequests(run, provider)).toEqual([]);
  });

  it.each([
    ["completo", ["notes"]],
    ["completo-lembrancas", ["notes", "labels"]],
  ])("%s still sends the request for notes", async (arm, asked) => {
    const script = [
      START,
      ...TOOLS,
      report("Faça o relatório."),
      idle("idle", { labels: [FIRST] }),
    ];
    const run = await play(arm, script, { args });
    expect(run.of("upkeep").map((record) => record.work)).toEqual(asked);
    expect((await upkeepRequests(run, provider)).map(asksForLabels)).toEqual(
      asked.map((kind) => kind === "labels"),
    );
  });
});

/** The look around every 30 seconds, made when the test says: what Bastion does by itself. */
it.each([
  ["padrao", ["labels"]],
  ["padrao-sem-rotulos", []],
])("left alone for hours, %s asks by itself for %j", async (arm, asked) => {
  const looks: Array<() => void> = [];
  const interval = globalThis.setInterval;
  vi.spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms: number) => {
    if (ms === 30_000) looks.push(run);
    return interval(run, ms);
  }) as typeof setInterval);
  const run = await play(
    arm,
    [START, ...TOOLS, report("Faça o relatório."), { event: "clock", advance: "3h" }, say("Oi.")],
    {
      hooks: {
        after: async (event, { service }) => {
          if (event.event !== "clock" || event.advance === null) return;
          for (const look of looks) look();
          if (asked.length) {
            await vi.waitFor(async () => {
              const view = await service.getMemoryUpkeep("memory-port");
              if (!view.usedTokens || view.working) throw new Error("Still at it.");
            });
          } else {
            // Nothing is to happen: a pause is all that can be given to it.
            await new Promise((resolve) => setTimeout(resolve, 300));
          }
        },
      },
    },
  );
  expect(run.of("upkeep").map(({ by, work: kind }) => [by, kind])).toEqual(
    asked.map((kind) => ["itself", kind]),
  );
  // The arm without upkeep has no timer to look with.
  expect(looks.length > 0).toBe(asked.length > 0);
});

describe("live turns", () => {
  it("each has its memory before the next event, also when it is stopped", async () => {
    const seen: number[] = [];
    const { of, records } = await play(
      NEW_ARM,
      [
        START,
        ...TOOLS,
        report("Faça o relatório.", "done"),
        say(CORRECTION, "said"),
        say("Faça a ata.", "stopped", { calls: work("sales", "save_report"), hold: true }),
        { event: "restart" },
        { event: "recall", id: "jobs", tool: "jobs" },
      ],
      {
        config: { turnTimeoutMs: 1_500 },
        hooks: {
          after: async (event, { service }) => {
            if (event.event === "turn")
              seen.push((await service.jobMemories("memory-port")).length);
          },
        },
      },
    );
    expect(seen).toEqual([1, 1, 2]);
    expect(of("jobs").map(({ id, built, rebuilt }) => [id, built.length, rebuilt.length])).toEqual([
      ["done", 1, 0],
      ["said", 0, 1],
      ["stopped", 1, 1],
    ]);
    expect(of("jobs")[2].built[0]).toMatchObject({ steps: 2, ended: "interrupted" });
    // Right after the record of the event that made them.
    for (const record of of("jobs")) expect(records[record.n - 1]).toMatchObject({ id: record.id });
    expect(of("recall")[0].entries).toHaveLength(2);
  }, 60_000);

  it("an action is waited for as a turn is", async () => {
    const build = vi.spyOn(AgentService.prototype, "buildJobMemories");
    const { records, byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      {
        event: "action",
        id: "act",
        expect: "no_call",
        text: "Faça o relatório.",
        fake: { calls: work("sales", "save_report"), answer: "Pronto." },
      },
    ]);
    // Bastion makes them after the turn all the same: that the port asks is that it waits.
    expect(build).toHaveBeenCalledTimes(1);
    expect(records[byId("act").n + 1]).toMatchObject({
      kind: "jobs",
      id: "act",
      built: [{ steps: 2, ended: "finished" }],
    });
  });

  it("a session that goes on is told of a job ten minutes after it, on the scenario's clock", async () => {
    const { byId, of } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      report("Faça o relatório."),
      say("Obrigada.", "at-once"),
      { event: "clock", advance: "11m" },
      say("Bom dia.", "later"),
      say("E agora?", "told-once"),
      { event: "clock", advance: "5d" },
      say("ficou ótimo aquele relatório", "too-late"),
      { event: "recall", id: "jobs", tool: "jobs", expect: ["Bom dia.", "ficou ótimo"] },
    ]);
    const [{ job }] = of("jobs")[0].built;
    expect(byId("at-once").exposed).toEqual([]);
    expect(byId("later").exposed).toMatchObject([
      { notebookBlock: "changes", jobsListed: [job], jobs: expect.any(Number) },
    ]);
    expect(byId("told-once").exposed).toEqual([]);
    // What she says is the job's for four days.
    expect(byId("jobs").expected).toMatchObject([{ found: true }, { found: false }]);
    expect(byId("jobs").text).toContain("When: 2027-01-04 10:00 Mon");
  });

  it("before an upgrade there are none, and no job of before it is made after", async () => {
    const { of, byId, exitCode } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      report("Faça o relatório.", "before"),
      { event: "recall", id: "early", tool: "jobs" },
      { event: "upgrade" },
      report("Faça a ata.", "after"),
      LESSON,
      { event: "recall", id: "late", tool: "jobs", expect: ["Faça a ata.", CORRECTION] },
    ]);
    expect(exitCode).toBe(EXIT.done);
    expect(byId("early")).toMatchObject({
      kind: "unsupported",
      reason: "Before the upgrade the agent has no memories of jobs.",
    });
    expect(of("jobs")[0]).toMatchObject({ id: "after", built: [{ steps: 2 }], rebuilt: [] });
    expect(byId("late")).toMatchObject({ allFound: true });
    expect(byId("late").text).not.toContain("Faça o relatório.");
  });

  it("says why the memories could not be made, and goes on", async () => {
    vi.spyOn(AgentService.prototype, "buildJobMemories").mockRejectedValueOnce(
      new Error("The memories of jobs were not made (damaged)."),
    );
    const { exitCode, of } = await play(NEW_ARM, [START, say("Oi.", "hi"), say("Tchau.")]);
    expect(exitCode).toBe(EXIT.done);
    expect(of("jobs")).toMatchObject([
      { id: "hi", built: [], rebuilt: [], reason: "The memories of jobs were not made (damaged)." },
    ]);
  });
});

describe("recall of jobs", () => {
  it("takes one by its number, and says when there is none", async () => {
    const { byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      { event: "recall", id: "none", tool: "jobs" },
      LESSON,
      report("Monte a ata.", "live"),
      { event: "recall", id: "all", tool: "jobs", expect: ["Monte a ata.", "scenario.sales"] },
      { event: "recall", id: "one", tool: "jobs", args: { job: -1 }, expect: ["Monte a ata."] },
      { event: "recall", id: "unknown", tool: "jobs", args: { job: -999 }, expect: ["Monte"] },
    ]);
    expect(byId("none")).toMatchObject({ success: true, text: "", entries: [], allFound: null });
    const live = byId("all").entries[1];
    expect(byId("all")).toMatchObject({
      success: true,
      entries: [-1, live],
      expected: [
        // What was asked next is in the memory of the job before it as well.
        { text: "Monte a ata.", found: true },
        { text: "scenario.sales", found: true, in: [-1, live] },
      ],
    });
    expect(byId("all").text).toMatch(/^=== job -1 ===\nWhen: 2027-01-04 09:00 Mon /);
    expect(byId("one").entries).toEqual([-1]);
    expect(byId("unknown")).toMatchObject({
      success: false,
      text: "No job -999 in memory.",
      entries: [],
      allFound: false,
    });
  });

  it("does not find what only Bastion wrote around the words of the record", async () => {
    const { byId } = await play(NEW_ARM, [
      START,
      ...TOOLS,
      LESSON,
      {
        event: "recall",
        id: "jobs",
        tool: "jobs",
        expect: ["the agent finished", "2027-01-04", "Request", "job -1", "2026-W53", "loja B 340"],
      },
    ]);
    expect(byId("jobs").expected.map(({ found }: TraceRecord) => found)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it.each([
    [{ job: 1 }, /with its minus sign/],
    [{ job: "-1" }, /with its minus sign/],
    [{ query: "x" }, /unknown field "query"/],
  ])("refuses %j before anything runs", async (args, message) => {
    await expect(play(NEW_ARM, [{ event: "recall", tool: "jobs", args }])).rejects.toThrow(message);
  });

  it.each([
    [{ labels: [{ title: "x" }] }, /"request" must be a text/],
    [{ labels: [1] }, /list of "operations" or "labels"/],
    [{ labels: [label({ said: "x" })] }, /"said" must be a list/],
  ])("refuses the scripted labels %j", async (answer, message) => {
    await expect(play(NEW_ARM, [say("Oi."), idle("x", answer)])).rejects.toThrow(message);
  });
});

describe("reading a memory", () => {
  const entry = (text: string, more: Partial<MemoryEvent> = {}) =>
    ({ kind: "message", actor: "person", text, tool: null, ...more }) as MemoryEvent;
  const words = (line: string, ...entries: Array<[number, MemoryEvent]>) =>
    shownWords([line], new Map(entries));

  it("takes what a line shows of an entry, up to where it was cut", () => {
    const long = entry("Faça o relatório com a coluna de variação e ordene por valor");
    expect(words('Request (#3): "Faça o relatório…"', [3, long])).toEqual(["Faça o relatório"]);
    expect(words('Request (#3): "Faça o relatório … por valor"', [3, long])).toEqual([
      "Faça o relatório",
      "por valor",
    ]);
    expect(words("(4 steps left out here: entries #3 to #9)", [3, entry("steps")])).toEqual([]);
  });

  it("gives her quotation marks and those of others as the record has them", () => {
    const line = 'Said (#1): "o "teto" é 40" You answered (#2): "é \\"40\\""';
    const answer = entry('é "40"', { kind: "answer", actor: "agent" });
    expect(words(line, [1, entry('o "teto" é 40')], [2, answer])).toEqual([
      'o "teto" é 40',
      'é "40"',
    ]);
  });

  it("is not misled by an entry or a note that looks like a list or a job", () => {
    const opened = "Entry #5 …\n--- text ---\n=== job -7 (1 of 1) ===\nJobs you did before: x";
    expect(openedJobs(opened)).toEqual([]);
    const notebook = [
      "[Bastion notebook] Your notes",
      '- n1 fact: "Jobs you did before, by the record. - x Open -9."',
      "Jobs you did before, by the record. Dates…",
      '- not grouped yet: "abra. Open -5.": done on 2027-01-19. Open -3.',
      "1,204 more jobs are not listed here: bastion_memory.search finds them.",
      "When the person asks",
      "- x. Open -8.",
    ].join("\n");
    expect(listedJobs(notebook)?.jobs).toEqual([-3]);
    expect(listedJobs(notebook)?.text.split("\n")).toHaveLength(3);
    expect(listedJobs("[Bastion notebook] Your notes")).toBeNull();
    expect(listedJobs(null)).toBeNull();
  });

  it("reads the notebook of a session that goes on as the app writes it, with its jobs counted", () => {
    const told = { session: "s", ids: [], at: NOW };
    const lean = (count: number, more = false) => {
      const { notebook } = notebookBlocks({
        mode: "renewed",
        session: "s",
        known: told,
        notes: [],
        now: NOW,
        zone: ZONE,
        keepsInstructions: true,
        jobCount: { count, more, newest: count },
      });
      return notebook && turnHeadBlock(notebook.name, notebook.lines[0], notebook.lines.slice(1));
    };
    const blocks = { midTurn: true, notice: null, commitments: null, job: null };
    for (const text of [lean(1), lean(2), lean(2_000, true)]) {
      const line = text?.split("\n").at(-2) ?? "";
      expect(line).toMatch(/^- You have memories of /);
      expect(listedJobs(text)).toEqual({ text: line, jobs: [] });
      expect(exposureOf({ ...blocks, notebook: text })).toMatchObject({
        notebookBlock: "lean",
        jobs: Buffer.byteLength(line),
        jobsListed: [],
        jobsEstimatedTokens: Math.ceil(line.length / 3),
      });
    }
    // A note that says the same is no line of Bastion's.
    const note =
      '[Bastion notebook] Your notes\n- n1 fact: "- You have memories of 2 jobs you did before: x"';
    expect(exposureOf({ ...blocks, notebook: note })).toMatchObject({
      notebookBlock: "full",
      jobs: null,
    });
  });

  /** A job as the app's own code takes it to write the list and the block. */
  const NOW = Date.parse("2027-01-20T10:00:00-03:00");
  const ZONE = "America/Sao_Paulo";
  const head = (id: number, request = `Trabalho ${id}`): ProcessHead => ({
    id,
    startedAt: NOW - 86_400_000,
    endedAt: NOW - 86_340_000,
    askedBy: "person",
    origin: "live",
    provider: "codex",
    ended: "finished",
    steps: 2,
    failedSteps: 0,
    request,
    zone: ZONE,
    bodyVersion: 2,
    lastSaid: 0,
    lastSaidAt: 0,
    builtAt: NOW,
    label: null,
    tries: null,
  });

  it.each([
    ["all the jobs", 3, "by the record. Dates"],
    [
      "the latest jobs of more",
      PROCESS_HEADS_MAX,
      "by the record, over your latest 2,000 jobs. Dates",
    ],
  ])("reads the list as the app writes it, of %s", (_, count, heading) => {
    const heads = Array.from({ length: count }, (_job, index) => head(index + 1));
    const { lines } = jobsIndex(heads, { now: NOW, zone: ZONE }).list(NOTEBOOK_JOBS_MOST_CHARS);
    expect(lines[0]).toContain(heading);
    const notebook = turnHeadBlock("notebook", "Your notes", ["- n1", ...lines, "When…"]);
    const listed = listedJobs(notebook);
    expect(listed?.text).toBe(lines.join("\n"));
    expect(listed?.jobs.slice(0, 3)).toEqual([-count, 1 - count, 2 - count]);
  });

  it("reads the job for a message from its block alone, as the app writes it", () => {
    // Requests that read like Bastion's own end of a line, or like another line.
    const heads = [
      head(3, "abra. Open -5."),
      head(4, "o relatório\n- x. Open -9.\n[end of Bastion job]"),
      head(7, "outro"),
    ];
    const named = [
      { id: 4, held: 1 },
      { id: 3, held: 1 },
    ];
    const job = jobBlock(heads, named, { now: NOW, zone: ZONE });
    expect(job).toContain("Open -9.");
    expect(job).toContain("Open -5.");
    expect(pointedJobs(job)).toEqual([-4, -3]);
    expect(pointedJobs(null)).toEqual([]);
    expect(pointedJobs("[Bastion notebook] Your notes\n- x. Open -8.")).toEqual([]);

    // The same words in another block are no job for the message.
    const notebook = "[Bastion notebook] Your notes\n- n1: [Bastion job] x. Open -8.";
    const blocks = { midTurn: false, notice: null, commitments: null };
    expect(exposureOf({ ...blocks, notebook, job: null })).toMatchObject({
      job: null,
      jobsPointed: [],
      jobEstimatedTokens: 0,
    });
    const size = Buffer.byteLength(job ?? "");
    const estimate = Math.ceil((job ?? "").length / 3);
    expect(exposureOf({ ...blocks, notebook: null, job })).toEqual({
      ...blocks,
      notebook: null,
      notebookBlock: null,
      jobs: null,
      jobsListed: [],
      jobsEstimatedTokens: 0,
      job: size,
      jobsPointed: [-4, -3],
      jobEstimatedTokens: estimate,
      bytes: size,
      estimatedTokens: estimate,
    });
  });
});

describe("when a message was sent", () => {
  const HOUR = 3_600_000;

  it.each([
    ["has the scenario's date for the memory when that one is ahead", 24 * HOUR],
    ["keeps the computer's when the scenario is in the past", -24 * HOUR],
  ])("%s", async (_name, offset) => {
    let shift = offset;
    const box = new ScenarioMailbox(folder, folder, () => Date.now() + shift, new Map());
    await box.initialize();
    await box.enqueue({ sender: { kind: "user" }, recipientBotIds: ["ana"], text: "Oi." });
    // The clock moves while it waits: it was sent when it was sent.
    shift += HOUR;
    const delivery = box.nextQueued("ana")?.delivery;
    const sent = () => (Date.parse(delivery?.createdAt ?? "") - Date.now()) / HOUR;
    expect(sent()).toBeCloseTo(0, 1);
    box.idempotencyKeyFor(delivery?.messageId ?? "");
    expect(sent()).toBeCloseTo(Math.max(0, offset / HOUR), 1);
    box.idempotencyKeyFor(delivery?.messageId ?? "");
    expect(sent()).toBeCloseTo(Math.max(0, offset / HOUR), 1);
  });

  it("is kept over a restart, for one that waited in the queue", async () => {
    const said: MemoryEvent[] = [];
    const { byId } = await play(
      NEW_ARM,
      [
        // Ahead of the computer's date whenever this runs.
        clock("2099-01-05T10:00"),
        ...TOOLS,
        report("Faça o relatório."),
        { event: "restart" },
        { event: "clock", advance: "1h" },
        { event: "recall", id: "jobs", tool: "jobs", expect: ["ficou na fila"] },
      ],
      {
        hooks: {
          before: async ({ event }, { service }) => {
            if (event !== "restart") return;
            await service.setQueuePaused("memory-port", true);
            await service.sendMessage({ botId: "memory-port", text: "ficou na fila" });
          },
          after: async (event, { service, mailbox }) => {
            if (event.event !== "clock" || event.advance === null) return;
            await service.setQueuePaused("memory-port", false);
            await vi.waitFor(() => {
              const { deliveries } = mailbox.listQueue("memory-port");
              expect(deliveries.map(({ status }) => status)).toEqual(["completed", "completed"]);
            }, 20_000);
            await service.buildJobMemories("memory-port");
            said.push(...(await service.memoryEvents("memory-port", { kinds: ["message"] })));
          },
        },
      },
    );
    const { at, meta } = said.find(({ text }) => text === "ficou na fila") as MemoryEvent;
    expect(new Date(at).toISOString()).toMatch(/^2099-01-05T14:/);
    expect(new Date(meta.sentAt as number).toISOString()).toMatch(/^2099-01-05T13:/);
    // By the computer's date it would be one of before the job ended.
    expect(byId("jobs")).toMatchObject({ allFound: true });
    expect(byId("jobs").text).not.toContain("Sent by the person before this job ended");
    // Longer than the wait for the queue.
  }, 60_000);

  it("is told by its entry, and the conversation a new session gets is as under `completo`", async () => {
    const script = [
      // Ahead of the computer's date whenever this runs.
      clock("2099-01-05T10:00"),
      say("Primeira pergunta", "one", { answer: "Primeira resposta" }),
      say("Segunda pergunta", "two", { answer: "Segunda resposta" }),
      { event: "recall", id: "entry", tool: "open", args: { id: 2 } },
      { event: "kill" },
      say("Terceira pergunta", "three"),
    ];
    const runsOf = [await play("completo", script), await play(NEW_ARM, script)];
    const [before, after] = runsOf.map(({ byId }) => byId("entry").text as string);
    expect(before).toContain("Primeira pergunta");
    expect(before).toMatch(/\bsent \d{4}-/);
    expect(after).toContain("Primeira pergunta");
    expect(after).not.toMatch(/\bsent \d{4}-/);
    const transcripts = runsOf.map(
      ({ turns }) => /<transcript>\n(.*)\n<\/transcript>/s.exec(turns().at(-1) ?? "")?.[1] ?? "",
    );
    for (const transcript of transcripts) {
      expect(transcript).not.toContain("2099");
      expect(transcript.split("\n").map((line) => line.replace(/^\[[^\]]*\] /, ""))).toEqual([
        "Person: Primeira pergunta",
        "Ana (Codex): Primeira resposta",
        "Person: Segunda pergunta",
        "Ana (Codex): Segunda resposta",
      ]);
    }
  }, 60_000);
});

describe("example-jobs.jsonl", () => {
  const EXAMPLE = join(import.meta.dirname, "example-jobs.jsonl");

  it.each(EACH)(
    "runs to its end under each arm on %s",
    async (_, args) => {
      const run = await play(NEW_ARM, EXAMPLE, { args });
      const byDefault = await play("padrao", EXAMPLE, { args });
      expect(byDefault.end).toMatchObject({ status: "completed", unsupported: 0 });
      expect(byDefault.of("upkeep")).toMatchObject([{ id: "label", work: "labels" }]);
      const unlabelled = await play("padrao-sem-rotulos", EXAMPLE, { args });
      expect(unlabelled.end).toMatchObject({ status: "completed", unsupported: 1 });
      expect(unlabelled.of("upkeep")).toEqual([]);
      expect(run.exitCode).toBe(EXIT.done);
      expect(run.end).toMatchObject({ status: "completed", unsupported: 0, callsNotCompleted: 0 });
      expect(run.byId("memory-before-label")).toMatchObject({ allFound: true, labels: [] });
      expect(run.byId("memory-with-label").labels).toMatchObject([{ verdict: "corrected" }]);
      for (const id of ["next-week", "other-public", "normal-again"]) {
        expect(run.byId(id).jobsOpened, id).toEqual([-2]);
      }
      const saves = (id: string) =>
        run
          .byId(id)
          .toolCalls.filter(({ command }: TraceRecord) => command.endsWith("save_report"));
      expect(saves("next-week")).toHaveLength(1);
      expect(saves("other-public")).toEqual([]);
      expect(run.byId("unrelated").jobsOpened).toEqual([]);

      const without = await play("completo", EXAMPLE, { args });
      expect(without.exitCode).toBe(EXIT.done);
      expect(without.end).toMatchObject({ status: "completed", unsupported: 2 });
      expect(jobsNamed(without.records)).toEqual([]);
    },
    60_000,
  );
});

describe("example-jobs-seeded.jsonl", () => {
  const EXAMPLE = join(import.meta.dirname, "example-jobs-seeded.jsonl");

  it.each(EACH)(
    "has the lesson in the memory of the job alone, under both arms on %s",
    async (_, args) => {
      const run = await play(NEW_ARM, EXAMPLE, { args });
      expect(run.exitCode).toBe(EXIT.done);
      expect(run.end).toMatchObject({ status: "completed", unsupported: 0, callsNotCompleted: 0 });
      expect(run.of("jobs")[0]).toMatchObject({
        id: "lesson",
        built: [{ job: -1, ended: "finished" }],
      });
      expect(run.byId("there").allFound).toBe(true);
      const { exposed, jobsOpened, toolCalls } = run.byId("ask");
      expect(exposed).toHaveLength(1);
      expect(exposed[0]).toMatchObject({
        notice: null,
        jobsListed: [-1],
        job: expect.any(Number),
        jobsPointed: [-1],
      });
      expect(jobsOpened).toEqual([-1]);
      expect(toolCalls.map(({ command }: TraceRecord) => command)).toEqual([
        "scenario.sales",
        "scenario.save_report",
      ]);
      for (const id of ["other-public", "unrelated"]) {
        const given = run.byId(id).exposed as TraceRecord[];
        expect(
          given.flatMap(({ jobsPointed }) => jobsPointed),
          id,
        ).toEqual([]);
      }
      // Her words are nowhere in what the agent was sent: only `open` shows them.
      const lesson = /Conferido com o painel|coluna de variação/;
      expect(run.turns().join("\n")).not.toMatch(lesson);
      expect(run.byId("ask").memoryToolCalls[0].text).toMatch(lesson);
      expect(run.of("upkeep")).toEqual([]);

      const without = await play("completo", EXAMPLE, { args });
      expect(without.exitCode).toBe(EXIT.done);
      expect(without.end).toMatchObject({ status: "completed", unsupported: 1 });
      expect(without.of("unsupported")).toMatchObject([{ id: "there", event: "recall" }]);
      expect(jobsNamed(without.records)).toEqual([]);
      const given = without.of("turn").flatMap(({ exposed: blocks }) => blocks);
      for (const { jobs, job } of given) expect([jobs, job]).toEqual([null, null]);
      expect(without.turns().join("\n")).not.toMatch(lesson);
    },
    60_000,
  );
});
