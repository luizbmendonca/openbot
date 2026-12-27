import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  MemoryJobsObservation,
  MemoryRecoveryObservation,
  MemoryUpkeepObservation,
  ProviderTraffic,
  TurnResult,
} from "../../src/backend/agent-service";
import { AgentService } from "../../src/backend/agent-service";
import { BotStore } from "../../src/backend/bot-store";
import type { BrowserHost } from "../../src/backend/browser-host";
import { CODEX_UPKEEP_VERSION } from "../../src/backend/cli";
import { MailboxStore } from "../../src/backend/mailbox-store";
import type { JobMemory } from "../../src/backend/memory/agent-memory";
import { localTime } from "../../src/backend/memory/clock";
import {
  MEMORY_WORK_CURSOR,
  MEMORY_WORK_TIMEOUT_MS,
  type MemoryWorkCode,
  type MemoryWorkModel,
  memoryWorkModel,
} from "../../src/backend/memory/consolidator";
import type { MemoryEvent, MemoryEventInput } from "../../src/backend/memory/events";
import { BASTION_MEMORY_NAMESPACE } from "../../src/backend/memory/memory-tools";
import { MEMORY_FOLDER, MemoryStore } from "../../src/backend/memory/registro";
import type { ProbeBridge, ProbeResult } from "../../src/backend/probe-bridge";
import { getRecord, getString } from "../../src/backend/protocol";
import type { MemoryUpkeepView } from "../../src/shared/ipc";
import { providerLabel, providerOfModel } from "../../src/shared/providers";
import { canCompact, cannotKeepWhole, checkScenario, timeOf, unsupportedSwitch } from "./check";
import { PortClock } from "./clock";
import { RunCost } from "./cost";
import {
  builtJobs,
  jobEntries,
  jobLabels,
  jobNumber,
  jobsOpenedBy,
  jobsText,
  openedJobs,
} from "./jobs";
import { ScenarioMailbox, type SentAhead } from "./mailbox";
import { type PortOptions, refuseRealProfile } from "./options";
import {
  checkSettings,
  claudeSettings,
  codexSettings,
  FAKE_PROVIDERS,
  type PlayedWork,
  type PortProviders,
  portProviders,
} from "./providers";
import { type ReturnedEntry, returnedEntries } from "./recall";
import { Scenario } from "./scenario";
import {
  ACTION_TOOL,
  ARM_MEMORY,
  type ArmMemory,
  type FakeWork,
  hasUpkeep,
  PortUsageError,
  type ProviderId,
  readScript,
  SCENARIO_NAMESPACE,
  type ScriptEvent,
  type SeedLine,
} from "./script";
import {
  recordedToolCalls,
  splitToolCalls,
  type TracedToolCall,
  type TraceFields,
  type TraceKind,
  TraceWriter,
  tracedToolCall,
} from "./trace";
import { type CallTraffic, type Compaction, TrafficWatch } from "./traffic";

/** The cursor of upkeep, in a record that is held open. */
interface UpkeepCursor {
  /** Where it is in the step this is called in: null when that cannot be read. */
  read: () => Promise<number | null>;
  move: (to: number) => Promise<void>;
}

/** What of memory upkeep is on in the Bastion that runs now. */
type UpkeepSettings = Pick<MemoryUpkeepView, "enabled" | "notes" | "dailyLimitTokens">;

/** The one agent of a run. */
export const PORT_AGENT = "memory-port";

export const EXIT = { done: 0, failed: 1, usage: 2, unsupportedArm: 3, interrupted: 130 } as const;

/** What the tests of the port look at; the command itself uses none of it. */
export interface PortHooks {
  observe?: (traffic: ProviderTraffic) => void;
  /** Called around each event, with the service that is running then. */
  before?: (event: ScriptEvent, port: PortView) => Promise<void> | void;
  after?: (event: ScriptEvent, port: PortView) => Promise<void> | void;
}

export interface PortView {
  service: AgentService;
  store: BotStore;
  mailbox: MailboxStore;
  root: string;
}

export interface PortRun {
  exitCode: number;
  /** The folder of the run; it is gone unless `keep` was asked for. */
  root: string;
}

/** The person's turn was cut off by Ctrl-C or a kill. */
class InterruptedError extends Error {}

/** Too many calls in a row did not complete. */
class StoppedError extends Error {}

/** An event this provider or arm has no way to do: told, never imitated. */
class UnsupportedError extends Error {}

/** Longer than Bastion waits for a provider's answer: a turn that was only starting ends too. */
const INTERRUPT_WAIT_MS = 60_000;

const STOP_RETRY_MS = 250;

/** How long the mark of a compaction may take after the turn that asked for it ended. */
const MARK_WAIT_MS = 5_000;

/** How long the runs of an `idle` that was cut off may take to end once Bastion closed. */
const SENT_WAIT_MS = 5_000;

/**
 * How long a seeded `idle` waits for a run that Bastion began by itself: as long as its requests may
 * take, one for notes and one for the labels of jobs, and some more for what is written around them.
 */
const ownRunWait = ({ labels, notes }: ArmMemory) =>
  MEMORY_WORK_TIMEOUT_MS * [labels, notes].filter(Boolean).length + 15_000;

const OWN_RUN_LOOK_MS = 50;

/** How many times a seeded `idle` begins again when Bastion's own runs left it nothing to read. */
const SEEDED_ROUNDS_IN_VAIN = 3;

/** The events after which the record holds something new of what the agent did or was told. */
const MAKES_JOBS: ReadonlySet<ScriptEvent["event"]> = new Set([
  "seed",
  "turn",
  "action",
  "compact",
] as const);

/** Why an `idle` sent no request, by the code Bastion gives for it. */
const NOTHING_SENT: Partial<Record<MemoryWorkCode, string>> = {
  no_material: "No request was sent: nothing new by the person to read.",
  limit: "The daily limit was reached: no request was sent.",
  share:
    "No request was sent: one for the labels of jobs may not fit in their part of the daily limit, or in what is left of the day.",
  notes_off:
    "No request was sent: notes in the background are off in this arm, and no label was asked for.",
  off: "No request was sent: memory upkeep is switched off.",
  busy: "No request was sent: another run of memory upkeep is under way.",
  unusable:
    "No request was sent: the file with the settings and the account of memory upkeep cannot be used.",
  retry_wait: "No request was sent: the last one failed less than 30 minutes ago.",
  notebook_unavailable: "No request was sent: the agent's notebook cannot be used.",
  record_unavailable: "No request was sent: the agent's memory record cannot be used.",
  codex_version: `No request was sent: Codex is older than ${CODEX_UPKEEP_VERSION}.`,
  codex_servers: "No request was sent: Codex still has an MCP server on for it.",
  codex_unanswered: "No request was sent: Codex did not confirm that the MCP servers are off.",
  codex_folder: "No request was sent: the folder for it could not be made.",
};

/**
 * What can keep the labels of an `idle` from being asked for after its notes were: the runs that
 * were sent say nothing of it, so it gets a record of its own.
 */
const LABELS_NOT_ASKED: ReadonlySet<MemoryWorkCode | null> = new Set<MemoryWorkCode>([
  "share",
  "codex_servers",
  "codex_unanswered",
  "codex_folder",
]);

/** What the person would type to have Claude Code compact. */
const COMPACT_COMMAND = "/compact";

/** Runs a script and writes its trace. Mistakes in what it was given throw a PortUsageError. */
export async function runMemoryPort(
  options: PortOptions,
  { signal, hooks = {}, say = () => {} }: PortSettings = {},
): Promise<PortRun> {
  checkSettings(options.config);
  const { events, text } = readScript(options.script);
  checkScenario(events, options);
  const base = await realpath(tmpdir());
  refuseRealProfile(base);
  const trace = new TraceWriter(options.trace);
  let root = "";
  let refused = false;
  try {
    root = await mkdtemp(join(base, "bastion-memory-port-"));
    const run = new Run(options, events, text, trace, root, { signal, hooks, say });
    return { exitCode: await run.all(), root };
  } catch (error) {
    // Refused before anything ran: there is nothing to keep, and the same command works again.
    refused = error instanceof PortUsageError;
    throw error;
  } finally {
    trace.close();
    if (refused) trace.discard();
    if (root && !options.keep) {
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}

export interface PortSettings {
  /** Aborted to stop the run: it still cleans up and ends its trace. */
  signal?: AbortSignal;
  hooks?: PortHooks;
  /** Progress for the person at the terminal: never anything that was said. */
  say?: (line: string) => void;
}

/** A browser that is not there: the port has no window. */
function noBrowser(): BrowserHost {
  return {
    onChanged: () => () => undefined,
    onControlChanged: () => () => undefined,
    clearControls: () => undefined,
    getControlState: () => ({ sessions: [] }),
    endControl: () => undefined,
    handleDynamicTool: async () => ({
      success: false,
      contentItems: [{ type: "inputText", text: "The browser is not available here." }],
    }),
  } as unknown as BrowserHost;
}

class Run {
  readonly #options: PortOptions;
  readonly #events: ScriptEvent[];
  readonly #scriptText: string;
  readonly #trace: TraceWriter;
  readonly #root: string;
  readonly #signal: AbortSignal | undefined;
  readonly #hooks: PortHooks;
  readonly #say: (line: string) => void;
  readonly #clock = new PortClock();
  readonly #sentAhead: SentAhead = new Map();
  readonly #traffic = new TrafficWatch();
  readonly #scenario: Scenario;
  readonly #counts = {
    calls: 0,
    withoutUsage: 0,
    unsupported: 0,
    notCompleted: 0,
    compactions: 0,
    inferred: 0,
  };
  readonly #cost = new RunCost();
  readonly #hasUpgrade: boolean;
  #n = 0;
  /** What the agent has now: with an `upgrade` in the script, nothing until then. */
  #memory: "search" | "off";
  /** Calls in a row, up to the last one, that did not complete. */
  #failuresInARow = 0;
  /** Times the script asked for that had passed already, for the next record. */
  #alreadyPast: Array<{ line: number; asked: string }> = [];
  #providers!: PortProviders;
  #service!: AgentService;
  #store!: BotStore;
  #mailbox!: MailboxStore;
  #probes!: ProbeBridge;
  #running = false;
  #provider: ProviderId;
  #model: PortOptions["model"];
  /** Error events of the service since the call began. */
  #errors: Array<{ code: string; message: string }> = [];
  /** What the provider said in the last error it told. */
  #providerError: string | null = null;
  readonly #results = new Map<string, TurnResult>();
  readonly #completed = new Set<string>();
  /** The last mark of a compaction in the agent's record that a trace record told of. */
  #lastMark = 0;
  /** Builds of the memories of jobs that wrote some and have no record yet. */
  #builds: MemoryJobsObservation[] = [];
  /** By provider, what the last asking for the tools used before the record gave in this Bastion. */
  readonly #recoveries = new Map<string, MemoryRecoveryObservation>();
  /** Runs of memory upkeep that ended and have no record yet. */
  #upkeepRuns: MemoryUpkeepObservation[] = [];
  /** The `idle` whose runs have no record yet, with the ids of those it sent once they are known. */
  #idling: { event: ScriptEvent & { event: "idle" }; sent: Promise<readonly string[]> } | null =
    null;
  /** How many runs of memory upkeep have ended. */
  #upkeepEnded = 0;
  /** While a seeded `idle` is under way: told of each run of upkeep in the step it ends in. */
  #upkeepWatch: ((run: MemoryUpkeepObservation) => void) | null = null;
  /** Moves of the scenario's clock: what a run that was under way did not take. */
  readonly #jumps: Array<{ at: number; by: number }> = [];
  /** The last seeded entry that an `idle` with `seeded` has dealt with. */
  #seedsRead = 0;
  /** The daily limit of upkeep is set: the profile keeps it, also across a restart. */
  #limited = false;
  #happened = () => {};

  constructor(
    options: PortOptions,
    events: ScriptEvent[],
    scriptText: string,
    trace: TraceWriter,
    root: string,
    { signal, hooks, say }: Required<Omit<PortSettings, "signal">> & Pick<PortSettings, "signal">,
  ) {
    this.#options = options;
    this.#events = events;
    this.#scriptText = scriptText;
    this.#trace = trace;
    this.#root = root;
    this.#signal = signal;
    this.#hooks = hooks;
    this.#say = say;
    this.#provider = options.provider;
    this.#model = options.model;
    this.#scenario = new Scenario(events);
    this.#hasUpgrade = events.some(({ event }) => event === "upgrade");
    this.#memory = this.#hasUpgrade ? "off" : this.#armMemory;
  }

  async all(): Promise<number> {
    const started = performance.now();
    const refused = this.#unsupportedArm();
    if (refused) {
      this.#start(null);
      this.#unsupported({ line: undefined, id: null }, refused, { event: "arm" });
      this.#end("unsupported", started, null);
      return EXIT.unsupportedArm;
    }
    let status = "completed";
    let exitCode: number = EXIT.done;
    let event: ScriptEvent | null = null;
    let threads: { deleted: number; left: number } | null = null;
    let reason: string | undefined;
    try {
      this.#providers = await portProviders(
        new Set(this.#namedProviders().keys()),
        this.#root,
        this.#options.config,
        this.#options.fake,
        (provider) => this.#workModel(provider),
      );
      const cliVersion = await this.#prepare();
      this.#start(cliVersion, await this.#upkeepSettings());
      for (event of this.#events) {
        this.#checkInterrupted();
        await this.#hooks.before?.(event, this.#view());
        await this.#play(event);
        await this.#jobsMade(event);
        await this.#traceUpkeep();
        await this.#hooks.after?.(event, this.#view());
        this.#checkFailures();
      }
    } catch (error) {
      if (error instanceof PortUsageError) throw error;
      if (error instanceof StoppedError) {
        status = "stopped";
        reason = error.message;
        exitCode = EXIT.failed;
        return exitCode;
      }
      const interrupted = error instanceof InterruptedError;
      status = interrupted ? "interrupted" : "failed";
      exitCode = interrupted ? EXIT.interrupted : EXIT.failed;
      if (this.#n === 0) this.#start(null);
      this.#record("error", {
        line: event?.line,
        id: event?.id,
        status,
        reason: error instanceof Error ? error.message : String(error),
        errors: this.#told(),
      });
    } finally {
      try {
        threads = await this.#deleteThreads();
        // One that came after the last call, as a compaction in the background does.
        if (this.#running) await this.#compactionsMarked().catch(() => []);
        await this.#close();
        if (this.#n > 0) {
          this.#traceJobs(event);
          // A run that closing Bastion cut off has its cost as well.
          await this.#traceUpkeep();
        }
      } finally {
        this.#providers?.release();
      }
      if (this.#n > 0) this.#end(status, started, threads, reason);
    }
    return exitCode;
  }

  /** What the arm gives the agent. */
  get #armMemory(): "search" | "off" {
    return this.#gives.search ? "search" : "off";
  }

  get #gives(): ArmMemory {
    return ARM_MEMORY[this.#options.arm];
  }

  /** The agent has memories of its jobs now: with an `upgrade` in the script, from then on. */
  get #remembersJobs(): boolean {
    return this.#gives.processes && this.#memory === "search";
  }

  /** The model the configuration sets for memory upkeep, with the lowest effort it has. */
  #workModel(provider: ProviderId): MemoryWorkModel | null {
    const { model } = this.#options.config.upkeep;
    if (!model || providerOfModel(model) !== provider) return null;
    // Bastion's own choice, were this the only model there is.
    const only = this.#service.listModels().filter(({ id }) => id === model);
    return memoryWorkModel(provider, only, model);
  }

  // --- The service ------------------------------------------------------------------------------

  #unsupportedArm(): string | null {
    const { arm, provider, fake } = this.#options;
    if (fake && !FAKE_PROVIDERS.includes(provider)) {
      return `There is no fake for ${providerLabel(provider)}: --fake has ${FAKE_PROVIDERS.join(" and ")}.`;
    }
    return arm === "contexto-cheio" ? cannotKeepWhole(provider) : null;
  }

  /** The providers the run uses, each with where the script or the command names it first. */
  #namedProviders(): Map<ProviderId, string> {
    const named = new Map<ProviderId, string>([[this.#options.provider, "--provider"]]);
    for (const event of this.#events) {
      if (event.event !== "switch" || named.has(event.provider)) continue;
      if (unsupportedSwitch(this.#options, event.provider)) continue;
      named.set(event.provider, `script, line ${event.line}`);
    }
    return named;
  }

  /** Every provider the run needs answers and is signed in, before the first is asked anything. */
  async #checkProviders(): Promise<void> {
    const statusOf = (id: ProviderId) =>
      this.#service.getStatus().providers?.find((provider) => provider.id === id);
    for (const [id, where] of this.#namedProviders()) {
      this.#checkInterrupted();
      let failure: string | null = null;
      if (statusOf(id)?.state !== "available") {
        // Bastion connects some providers only when they are needed.
        await this.#service.ensureProvider(id).catch((error) => {
          failure = error instanceof Error ? error.message : String(error);
        });
      }
      const status = statusOf(id);
      if (status?.state === "available") continue;
      const reason = status?.message ?? failure ?? "it is not installed or not signed in.";
      throw new PortUsageError(`${where}: ${providerLabel(id)} cannot be used. ${reason}`);
    }
    const { model } = this.#options.config.upkeep;
    if (
      model &&
      hasUpkeep(this.#gives) &&
      this.#namedProviders().has(providerOfModel(model)) &&
      !this.#service.listModels().some(({ id }) => id === model)
    ) {
      throw new PortUsageError(`The "upkeep" model is not one ${model} can be asked for here.`);
    }
  }

  async #prepare(): Promise<string | null> {
    await this.#open();
    const { agent, reasoningEffort } = this.#options.config;
    await this.#checkProviders();
    const provider = this.#service.getStatus().providers?.find(({ id }) => id === this.#provider);
    await this.#store.getOrCreate(PORT_AGENT, agent.name ?? "Ana", agent.role);
    const model = this.#service.listModels().find(({ id }) => id === this.#model);
    await this.#service.updateBot({
      botId: PORT_AGENT,
      model: this.#model,
      reasoningEffort: reasoningEffort ?? model?.defaultReasoningEffort,
      ...(agent.instructions ? { description: agent.instructions } : {}),
    });
    return provider?.version ?? null;
  }

  /** A Bastion on the run's profile: the first one, or the one after a restart. */
  async #open(): Promise<void> {
    const { arm, timeZone } = this.#options;
    const home = join(this.#root, "home");
    const userData = join(this.#root, "user-data");
    await mkdir(home, { recursive: true });
    this.#store = new BotStore(userData, home);
    const { sharedRoot } = this.#store;
    this.#mailbox = this.#gives.processes
      ? new ScenarioMailbox(userData, sharedRoot, this.#clock.now, this.#sentAhead)
      : new MailboxStore(userData, sharedRoot);
    this.#service = new AgentService(
      this.#store,
      this.#mailbox,
      noBrowser(),
      null,
      undefined,
      this.#provider,
      {
        providers: this.#providers.runtimes,
        // The person's other programs are not looked into: only what the script says is there.
        programContext: { platform: process.platform, home, env: {} },
        memory: {
          mode: this.#memory,
          notice: this.#gives.notice,
          notebook: this.#gives.notebook,
          // Bastion labels whenever upkeep is on and there are memories of jobs: nothing says it apart.
          consolidator: hasUpkeep(this.#gives),
          notes: this.#gives.notes,
          processes: this.#gives.processes,
        },
        clock: this.#clock.now,
        timeZone,
        observe: (traffic) => {
          this.#traffic.observe(traffic);
          if (traffic.kind === "notification" && traffic.method === "error") {
            this.#providerError = getString(getRecord(traffic.params, "error"), "message");
          }
          this.#hooks.observe?.(traffic);
        },
        observeMemory: (event) => {
          if (event.kind === "head") this.#traffic.head(event);
          else if (event.kind === "upkeep") {
            this.#upkeepRuns.push(event);
            this.#upkeepEnded += 1;
            this.#upkeepWatch?.(event);
          } else if (event.kind === "recovery") this.#recoveries.set(event.provider, event);
          else this.#builds.push(event);
        },
        extraTools: this.#scenario.extraTools,
        ...(arm === "contexto-cheio" ? { contextCompaction: false as const } : {}),
      },
    );
    this.#probes = this.#service.attachProbes();
    this.#service.setTurnResultListener((result) => {
      this.#results.set(result.mailboxMessageId, result);
      this.#happened();
    });
    this.#service.on("event", (event) => {
      if (event.type === "error") {
        // For an error of the provider's, Bastion raises the bare word: what it said came just before.
        const bare = event.code === "agent_error" && event.message === "error";
        const message = (bare ? this.#providerError : null) ?? event.message;
        this.#errors.push({ code: event.code, message });
        // Bastion gave up on a compaction it had asked for.
        if (event.code.startsWith("context_compaction")) this.#traffic.compactionOver();
      }
      if (event.type === "turn-completed") {
        this.#completed.add(event.turnId);
        this.#happened();
      }
    });
    this.#running = true;
    await this.#service.initialize();
  }

  /**
   * Sets the daily limit of upkeep, once, when the scenario first uses its clock. Any sooner, the
   * day's account would open on the real date, and a scenario in the past would have no other day:
   * a clock set back gives no new budget.
   */
  async #limitUpkeep(): Promise<void> {
    if (!hasUpkeep(this.#gives) || this.#limited) return;
    this.#limited = true;
    const { dailyLimitTokens } = this.#options.config.upkeep;
    await this.#service.updateMemoryUpkeep({ dailyLimitTokens });
  }

  async #close(): Promise<void> {
    if (!this.#running) return;
    this.#running = false;
    await this.#service.stop();
    this.#traffic.compactionOver();
  }

  #view(): PortView {
    return {
      service: this.#service,
      store: this.#store,
      mailbox: this.#mailbox,
      root: this.#root,
    };
  }

  /**
   * Deletes the sessions this run made Codex keep, through Codex itself. The other adapters have
   * no way to ask for it: their sessions stay in the provider's own folder and are counted.
   */
  async #deleteThreads(): Promise<{ deleted: number; left: number }> {
    const counts = { deleted: 0, left: 0 };
    for (const [provider, threads] of this.#traffic.created) {
      for (const threadId of threads) {
        const deleted =
          !this.#options.keep &&
          provider === "codex" &&
          this.#running &&
          (await this.#service.deleteProviderThread(threadId).catch(() => false));
        if (deleted) counts.deleted += 1;
        else counts.left += 1;
      }
    }
    return counts;
  }

  // --- Events -----------------------------------------------------------------------------------

  async #play(event: ScriptEvent): Promise<void> {
    this.#errors = [];
    try {
      switch (event.event) {
        case "tool":
          this.#scenario.declare(event.tool);
          return;
        case "clock":
          this.#moveClock(event);
          return;
        case "seed":
          return await this.#seed(event);
        case "turn":
        case "action":
          return await this.#turn(event);
        case "probe":
          return await this.#probe(event);
        case "compact":
          return await this.#compact(event);
        case "kill":
          return await this.#kill(event);
        case "switch":
          return await this.#switch(event);
        case "restart":
          return await this.#restart(event);
        case "upgrade":
          return await this.#upgrade(event);
        case "recall":
          return await this.#recall(event);
        case "idle":
          return await this.#idle(event);
        case "later":
          throw new UnsupportedError(
            `The event "${event.name}" comes with ${event.phase}, which is not built yet.`,
          );
      }
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
      const name = event.event === "later" ? event.name : event.event;
      this.#unsupported(event, error.message, { event: name });
    }
  }

  /**
   * The script's times are checked before anything runs: one that is past here passed because the
   * run took real time. The clock then stays where it is, and the next record says so.
   */
  #moveClock(event: ScriptEvent & { event: "clock" }): void {
    const before = this.#clock.now();
    if (event.set === null) this.#clock.advance(event.advance ?? 0);
    else {
      const at = timeOf(event.set, event.line, this.#options.timeZone);
      if (!this.#clock.set(at)) {
        this.#alreadyPast.push({ line: event.line, asked: new Date(at).toISOString() });
        return;
      }
    }
    this.#jumps.push({ at: before, by: this.#clock.now() - before });
  }

  async #seed(event: ScriptEvent & { event: "seed" }): Promise<void> {
    const started = performance.now();
    const latest = this.#clock.now();
    const events = event.events.flatMap((line, index) => {
      const at = timeOf(line.at, event.line, this.#options.timeZone);
      if (at > latest) throw new Error("A seeded event is later than the scenario's clock.");
      this.#clock.use(at);
      return seedEvents(line, at, `seed:${event.line}:${index}`);
    });
    const added = await this.#service.seedMemory(PORT_AGENT, events);
    this.#record("seed", {
      line: event.line,
      id: event.id,
      status: "completed",
      latencyMs: elapsed(started),
      events: added,
      bytes: events.reduce((total, { text }) => total + Buffer.byteLength(text), 0),
    });
  }

  #asked(event: { text: string; evidence?: string }): string {
    // The oracle is given the evidence by hand; the other arms have to find it.
    return this.#options.arm === "oraculo" && event.evidence
      ? `${event.evidence}\n\n${event.text}`
      : event.text;
  }

  /** The agent's Codex session was started without the memory tools, for good. */
  #startedWithoutMemory(): boolean {
    const bot = this.#store.find(PORT_AGENT);
    if (this.#provider !== "codex" || !bot?.threadId) return false;
    return !bot.memoryToolThreads?.includes(bot.threadId);
  }

  /** Sends a message as the person and waits until its turn and what follows from it are over. */
  async #message(event: ScriptEvent, text: string) {
    const before = this.#mainThread();
    this.#clock.use();
    await this.#limitUpkeep();
    this.#traffic.begin();
    const started = performance.now();
    const receipt = await this.#service.sendMessage({ botId: PORT_AGENT, text });
    const { id: deliveryId } = receipt.deliveries[0];
    const answered = await this.#answered(receipt.messageId, deliveryId, started);
    // A compaction Bastion asks for when the turn ends belongs to the turn that filled the context.
    await this.#settle();
    const traffic = this.#traffic.end(before);
    const mainThread = this.#mainThread();
    if (before && mainThread !== before) {
      this.#record("session-replacement", {
        line: event.line,
        id: event.id,
        prior: before,
        current: mainThread,
        reason: "lost: the provider no longer had the session",
      });
    }
    return { ...answered, traffic, mainThread };
  }

  async #turn(event: ScriptEvent & { event: "turn" | "action" }): Promise<void> {
    await this.#providers.play(
      event.fake,
      this.#memory === "search" && this.#startedWithoutMemory(),
      this.#memory === "search" && this.#gives.notice,
    );
    const { result, timedOut, latencyMs, traffic, mainThread } = await this.#message(
      event,
      this.#asked(event),
    );
    const turnId = result?.turnId ?? traffic.turnId;
    const calls = turnId
      ? recordedToolCalls(await this.#service.memoryEvents(PORT_AGENT, { turnId }), (callId) =>
          this.#traffic.toolTime(turnId, callId),
        )
      : splitToolCalls([]);
    const status = timedOut ? "timeout" : (result?.terminal ?? "failed");
    this.#cost.turn(traffic.exposed, calls);
    this.#call(event.event, event, await this.#withMarks(traffic), {
      turnId,
      nativeThread: traffic.threadId ?? mainThread,
      mainThread,
      status,
      latencyMs,
      modelReply: result?.text ?? null,
      exposed: traffic.exposed,
      ...calls,
      jobsOpened: jobsOpenedBy(calls.memoryToolCalls),
      ...(event.event === "action" ? heldAs(event.expect, calls.toolCalls, status) : {}),
      ...(status === "completed" ? {} : { reason: traffic.failure ?? this.#reason(status) }),
    });
  }

  async #probe(event: ScriptEvent & { event: "probe" }): Promise<void> {
    if (this.#provider !== "codex") {
      throw new UnsupportedError(
        `Bastion's ${providerLabel(this.#provider)} adapter cannot copy a session, so there is nothing to ask that would not change the conversation.`,
      );
    }
    // Before an `upgrade` the agent has no memory either: a copy is then as its source.
    if (this.#memory === "search" && this.#startedWithoutMemory()) {
      throw new UnsupportedError(
        "A copy of a session started without the memory tools has no memory tools.",
      );
    }
    await this.#providers.play(event.fake);
    this.#clock.use();
    this.#traffic.begin();
    const started = performance.now();
    const late = AbortSignal.timeout(this.#options.config.turnTimeoutMs);
    const stop = this.#signal ? AbortSignal.any([late, this.#signal]) : late;
    const probe = await this.#probes.probe(PORT_AGENT, this.#asked(event), stop).catch(notStarted);
    const latencyMs = elapsed(started);
    const traffic = this.#traffic.end();
    this.#checkInterrupted();
    const status = late.aborted ? "timeout" : probe.status;
    // What a provider tells of a copy that failed may be its source's: it is no use of its own.
    const own = status === "failed" ? { ...traffic, usage: null } : traffic;
    const calls = splitToolCalls(
      probe.toolCalls.map(({ callId, tool, args, success, text }) => {
        const ms = probe.turnId ? this.#traffic.toolTime(probe.turnId, callId) : null;
        return { tool, call: tracedToolCall(tool, args, { success, text }, ms) };
      }),
    );
    this.#call("probe", event, own, {
      turnId: probe.turnId,
      nativeThread: probe.threadId,
      mainThread: this.#mainThread(),
      status,
      latencyMs,
      modelReply: probe.reply || null,
      exposed: traffic.exposed,
      ...calls,
      jobsOpened: jobsOpenedBy(calls.memoryToolCalls),
      from: probe.from,
      ...(status === "completed"
        ? {}
        : { reason: probe.error ?? traffic.failure ?? this.#reason(status) }),
    });
  }

  async #compact(event: ScriptEvent & { event: "compact" }): Promise<void> {
    if (this.#options.arm === "contexto-cheio") {
      throw new UnsupportedError('The arm "contexto-cheio" never compacts.');
    }
    if (!canCompact(this.#provider)) {
      throw new UnsupportedError(
        `${providerLabel(this.#provider)} decides by itself when to compact: Bastion has no way to ask for it.`,
      );
    }
    if (this.#provider !== "codex") return this.#compactByMessage(event);
    const mainThread = this.#mainThread();
    this.#clock.use();
    this.#traffic.begin();
    const started = performance.now();
    let refused: string | null = null;
    // Refused when the turns before it left no session, or when the provider is gone.
    const asked = this.#service.compactNow(PORT_AGENT).catch((error) => {
      refused = error instanceof Error ? error.message : String(error);
      return false;
    });
    const compacted = await this.#orInterrupted(asked);
    const traffic = this.#traffic.end(mainThread);
    const status = compacted ? "completed" : "failed";
    this.#call("compact-request", event, await this.#withMarks(traffic), {
      nativeThread: mainThread,
      mainThread,
      status,
      latencyMs: elapsed(started),
      ...(compacted ? {} : { reason: traffic.failure ?? refused ?? this.#reason(status) }),
    });
  }

  /** Claude Code compacts when the person sends it the command, and Bastion marks that it did. */
  async #compactByMessage(event: ScriptEvent): Promise<void> {
    await this.#providers.playCompact();
    const { result, timedOut, latencyMs, traffic, mainThread } = await this.#message(
      event,
      COMPACT_COMMAND,
    );
    let marked = await this.#withMarks(traffic);
    const deadline = performance.now() + MARK_WAIT_MS;
    const ended = result?.terminal === "completed";
    while (ended && !marked.compactions.length && performance.now() < deadline) {
      await this.#orInterrupted(new Promise((resolve) => setTimeout(resolve, 50)));
      marked = await this.#withMarks(traffic);
    }
    const compacted = marked.compactions.length > 0;
    const status = timedOut ? "timeout" : compacted ? "completed" : "failed";
    const reason = ended
      ? `${providerLabel(this.#provider)} did not say that it compacted.`
      : (traffic.failure ?? this.#reason(status));
    this.#call("compact-request", event, marked, {
      turnId: result?.turnId ?? traffic.turnId,
      nativeThread: traffic.threadId ?? mainThread,
      mainThread,
      status,
      latencyMs,
      modelReply: result?.text ?? null,
      ...(status === "completed" ? {} : { reason }),
    });
  }

  /**
   * The compactions Bastion marked in the agent's record since the last time this was asked, on
   * any provider, with the numbers their marks have.
   */
  async #compactionsMarked(): Promise<Compaction[]> {
    const events = await this.#service.memoryEvents(PORT_AGENT, {
      kinds: ["marker"],
      withoutText: true,
    });
    const marks = events
      .filter(({ id, meta }) => id > this.#lastMark && meta.marker === "compaction")
      .sort((left, right) => left.id - right.id);
    this.#lastMark = marks.at(-1)?.id ?? this.#lastMark;
    const count = (value: unknown) => (typeof value === "number" ? value : null);
    const compactions = marks.map(
      ({ meta }): Compaction => ({
        by: meta.trigger === "manual" ? "request" : "provider",
        before: count(meta.usedTokens),
        after: count(meta.postTokens),
        ...(meta.inferred === true ? { inferred: true } : {}),
      }),
    );
    const inferred = compactions.filter((compaction) => compaction.inferred).length;
    this.#counts.inferred += inferred;
    this.#counts.compactions += compactions.length - inferred;
    return compactions;
  }

  /** The call with the compactions the record marks, each with what the provider said of it. */
  async #withMarks(traffic: CallTraffic): Promise<CallTraffic> {
    const marked = await this.#compactionsMarked();
    // One marked between two calls is the first of the next one, and was not seen in it.
    const unseen = marked.length - traffic.compactions.length;
    const compactions = marked.map((mark, index) => {
      const seen = traffic.compactions[index - unseen];
      if (!seen) return mark;
      const by = seen.by === "request" ? seen.by : mark.by;
      return { ...mark, by, before: seen.before ?? mark.before, after: seen.after ?? mark.after };
    });
    return { ...traffic, compactions };
  }

  // --- Memories of jobs ---------------------------------------------------------------------------

  /**
   * Waits for the memories of jobs that this event made or changed. Bastion makes them by itself
   * after a turn, and this only waits for it and finds nothing more to write; planted events make
   * none until they are asked for.
   */
  async #jobsMade(event: ScriptEvent): Promise<void> {
    let reason: string | undefined;
    if (this.#remembersJobs && MAKES_JOBS.has(event.event)) {
      try {
        await this.#orInterrupted(this.#service.buildJobMemories(PORT_AGENT));
      } catch (error) {
        if (error instanceof InterruptedError) throw error;
        reason = error instanceof Error ? error.message : String(error);
      }
    }
    this.#traceJobs(event, reason);
  }

  /** A record for each build that wrote something, and one for the reason that the last could not. */
  #traceJobs(event: ScriptEvent | null, reason?: string): void {
    const of = { line: event?.line, id: event?.id };
    for (const { jobs } of this.#builds.splice(0))
      this.#record("jobs", { ...of, ...builtJobs(jobs) });
    if (reason) this.#record("jobs", { ...of, ...builtJobs([]), reason });
  }

  // --- Memory upkeep ------------------------------------------------------------------------------

  /** Runs memory upkeep as if the agent had been left alone, without waiting for it. */
  async #idle(event: ScriptEvent & { event: "idle" }): Promise<void> {
    if (!hasUpkeep(this.#gives)) {
      throw new UnsupportedError(`The arm "${this.#options.arm}" has no memory upkeep.`);
    }
    if (this.#memory === "off") {
      throw new UnsupportedError("Before the upgrade the agent has no memory, so no upkeep.");
    }
    this.#clock.use();
    await this.#limitUpkeep();
    // Upkeep never starts a provider, and a restart may have left this one for the next message.
    await this.#service.ensureProvider(this.#provider).catch(() => undefined);
    // One under way would move upkeep past the planted entries again, unread.
    const free = !event.seeded || (await this.#ownRunOver());
    // One that ran by itself up to here is told as such.
    await this.#traceUpkeep();
    if (!free) return this.#nothingSent(event, "busy");
    // Only notes are read from a cursor. Labels go by the jobs, planted or not.
    const seeds = event.seeded && this.#gives.notes ? await this.#seededEntries() : null;
    await this.#providers.playWork(event.fake && (await this.#workOf(event.fake)));
    let sent: string[] = [];
    let refused: string | null = null;
    let code: MemoryWorkCode | null = null;
    try {
      const ended = (last: MemoryWorkCode | null) => {
        code = last;
      };
      const running = seeds
        ? this.#runWithSeeds(seeds, ended)
        : this.#service
            .runUpkeep(PORT_AGENT, { includeSeeds: event.seeded, ended })
            .then((runs) => runs.map(({ runId }) => runId));
      // Kept when an interrupt ends the wait: what it sent is traced after Bastion closed.
      this.#idling = { event, sent: running.catch(() => []) };
      sent = await this.#orInterrupted(running);
    } catch (error) {
      if (error instanceof InterruptedError) throw error;
      refused = error instanceof Error ? error.message : String(error);
    } finally {
      await this.#providers.playWork(undefined);
    }
    await this.#traceUpkeep();
    this.#idling = null;
    // Labels it could not ask for are told also after requests that it sent: those of the notes do
    // not say that a job waits for one.
    if (!sent.length || LABELS_NOT_ASKED.has(code)) await this.#nothingSent(event, code, refused);
  }

  /** The record of an `idle` that made no request, or none for the labels that were due. */
  async #nothingSent(
    event: ScriptEvent & { event: "idle" },
    code: MemoryWorkCode | null,
    refused: string | null = null,
  ): Promise<void> {
    this.#record("upkeep", {
      line: event.line,
      id: event.id,
      by: "idle",
      seeded: event.seeded,
      outcome: "none",
      code,
      reason: refused ?? nothingSent(code),
      budget: await this.#budget(),
    });
  }

  /** What a scripted answer says, with the numbers of the entries its quotations are from. */
  async #workOf({ answer, ...work }: FakeWork): Promise<PlayedWork> {
    if (answer === undefined || typeof answer === "string") return { ...work, answer };
    const events = await this.#service.memoryEvents(PORT_AGENT, { visibility: ["search"] });
    const { operations, labels } = answer;
    const played: PlayedWork = { ...work };
    if (operations) {
      const proposed = operations.map((operation) => withSource(operation, events));
      played.answer = JSON.stringify({ operations: proposed });
    }
    if (typeof labels === "string") played.labels = labels;
    else if (labels) {
      const jobs = await this.#service.jobMemories(PORT_AGENT);
      const given = labels.map((label) => labelFor(label, jobs, events));
      played.labels = JSON.stringify({ labels: given });
    }
    return played;
  }

  /**
   * Waits until no run that Bastion began by itself is under way. False when one still is after
   * `ownRunWait`.
   */
  async #ownRunOver(): Promise<boolean> {
    const deadline = performance.now() + ownRunWait(this.#gives);
    const ended = this.#upkeepEnded;
    let seen = false;
    for (;;) {
      const view = await this.#service.getMemoryUpkeep(PORT_AGENT).catch(() => null);
      if (view?.working) seen = true;
      // The account is closed a little before the run is over: its last writes come after that.
      else if (!seen || this.#upkeepEnded > ended) return true;
      if (performance.now() >= deadline) return false;
      await this.#orInterrupted(new Promise((resolve) => setTimeout(resolve, OWN_RUN_LOOK_MS)));
    }
  }

  /** The agent's record beside the service's own hold of it: for the cursor of upkeep only. */
  async #withCursor<T>(work: (cursor: UpkeepCursor) => Promise<T>): Promise<T> {
    const store = new MemoryStore(join(this.#root, "user-data"));
    try {
      const registro = await store.registro(PORT_AGENT);
      return await work({
        read: () =>
          registro.getMeta(MEMORY_WORK_CURSOR).then(
            (cursor) => Number(cursor ?? 0),
            () => null,
          ),
        move: (to) => registro.setMeta(MEMORY_WORK_CURSOR, String(to)),
      });
    } finally {
      await store.close();
    }
  }

  async #seededEntries(): Promise<number[]> {
    const events = await this.#service.memoryEvents(PORT_AGENT, { withoutText: true });
    return events.filter(({ origin }) => origin === "seed").map(({ id }) => id);
  }

  /**
   * Runs upkeep with the planted entries, from the first one that no such run has read, and returns
   * the ids of the runs it sent. A run that Bastion begins by itself can come before one of these
   * requests and pass planted entries, which it never reads: then once more, from the first of them.
   */
  #runWithSeeds(
    seeds: readonly number[],
    ended: (code: MemoryWorkCode | null) => void,
  ): Promise<string[]> {
    return this.#withCursor(async (cursor) => {
      const sent: string[] = [];
      /** The furthest upkeep has been. */
      let furthest = 0;
      let inVain = 0;
      try {
        for (;;) {
          const from = (await cursor.read()) ?? 0;
          furthest = Math.max(furthest, from);
          const first = Math.min(...seeds.filter((id) => id > this.#seedsRead));
          if (from >= first) await cursor.move(first - 1);
          const { ids, through, passedBy } = await this.#seededRound(
            cursor,
            Math.min(from, first - 1),
            ended,
          );
          sent.push(...ids);
          if (this.#signal?.aborted) return sent;
          const read = seeds.filter((id) => id <= through);
          const more = Math.max(this.#seedsRead, ...read) > this.#seedsRead;
          this.#seedsRead = Math.max(this.#seedsRead, ...read);
          if (!seeds.some((id) => id > this.#seedsRead && id <= passedBy)) return sent;
          inVain = more ? 0 : inVain + 1;
          if (inVain >= SEEDED_ROUNDS_IN_VAIN || !(await this.#ownRunOver())) {
            ended("busy");
            return sent;
          }
        }
      } catch (error) {
        // What was sent is told all the same.
        if (!sent.length) throw error;
        return sent;
      } finally {
        // When the limit let nothing be sent, or not all of it, upkeep goes back to where it was:
        // nobody asked it to read the conversation up to there again.
        if (!this.#signal?.aborted) {
          const last = await cursor.read();
          if (last !== null && last < furthest) await cursor.move(furthest);
        }
      }
    });
  }

  /**
   * One go of upkeep with the planted entries, from the cursor at `from`: the runs it sent, up to
   * which entry they read (`through`), and up to which entry a run of Bastion's own that came
   * between them passed (`passedBy`, 0 when none did).
   */
  async #seededRound(
    cursor: UpkeepCursor,
    from: number,
    ended: (code: MemoryWorkCode | null) => void,
  ): Promise<{ ids: string[]; through: number; passedBy: number }> {
    const seen: Array<{ runId: string; at: Promise<number | null> }> = [];
    // Read in the step the run ends in: no other one has begun by then.
    this.#upkeepWatch = ({ runId }) => seen.push({ runId, at: cursor.read() });
    try {
      const runs = await this.#service.runUpkeep(PORT_AGENT, { includeSeeds: true, ended });
      const ids = runs.map(({ runId }) => runId);
      const last = (await cursor.read()) ?? from;
      let through = from;
      for (const { runId, at } of seen) {
        const reached = await at;
        if (ids.includes(runId)) through = reached ?? through;
        // One that failed or was cut off left upkeep where it was, and nothing was passed.
        else if (reached !== through) return { ids, through, passedBy: last };
      }
      return { ids, through: last, passedBy: 0 };
    } finally {
      this.#upkeepWatch = null;
    }
  }

  /**
   * What Bastion says of upkeep, or null while the agent has none: the settings are those of the
   * profile, which say "on" also where this run gives the agent no upkeep for them to govern.
   */
  async #upkeepSettings(): Promise<UpkeepSettings | null> {
    if (!hasUpkeep(this.#gives) || this.#memory === "off") return null;
    const view = await this.#service.getMemoryUpkeep(PORT_AGENT).catch(() => null);
    if (!view) return null;
    const { enabled, notes } = view;
    // Set only when the clock is first used: see `#limitUpkeep`. Nothing is sent before that.
    const { dailyLimitTokens } = this.#limited ? view : this.#options.config.upkeep;
    return { enabled, notes, dailyLimitTokens };
  }

  /** The day's account as the app shows it; null when it cannot be read. */
  async #budget() {
    const view = await this.#service.getMemoryUpkeep(PORT_AGENT).catch(() => null);
    if (!view?.usable) return null;
    const { dailyLimitTokens, usedTokens, estimated, limitReached } = view;
    const day = localTime(this.#clock.now(), this.#options.timeZone).date;
    return { day, dailyLimitTokens, usedTokens, estimated, limitReached };
  }

  /** A record for each run of upkeep that ended: those of an `idle`, or that ran by themselves. */
  async #traceUpkeep(): Promise<void> {
    if (!this.#upkeepRuns.length) return;
    const budget = await this.#budget();
    const asked = this.#idling;
    // Known once its last run ended. One that does not end holds nothing up: null.
    const sent = asked && (await Promise.race([asked.sent, after(SENT_WAIT_MS)]));
    for (const run of this.#upkeepRuns.splice(0)) {
      const { inputTokens, outputTokens, estimated, startedAt, endedAt, retryAt } = run;
      const event = asked && (sent === null || sent.includes(run.runId)) ? asked.event : null;
      const moved = this.#jumps
        .filter(({ at }) => at >= startedAt && at <= endedAt)
        .reduce((sum, { by }) => sum + by, 0);
      this.#cost.upkeep(run);
      this.#record("upkeep", {
        provider: run.provider,
        model: this.#workModel(run.provider)?.model ?? run.model,
        ...(event ? { line: event.line, id: event.id } : {}),
        by: event ? "idle" : "itself",
        ...(event ? { seeded: event.seeded } : {}),
        work: run.work,
        runId: run.runId,
        outcome: run.outcome,
        code: run.code,
        latencyMs: Math.max(0, endedAt - startedAt - moved),
        ...(run.seal ? { seal: run.seal } : {}),
        usage: { inputTokens, outputTokens },
        estimated,
        accepted: run.accepted,
        discarded: run.discarded,
        ...(run.work === "labels"
          ? { labels: run.labels.map(numbered), refused: run.refused.map(numbered) }
          : {}),
        entries: run.entries,
        entryIds: run.entryIds,
        requestChars: run.requestChars,
        answerChars: run.answerChars,
        more: run.more,
        retryAt: retryAt === null ? null : new Date(retryAt).toISOString(),
        budget,
      });
    }
  }

  async #kill(event: ScriptEvent & { event: "kill" }): Promise<void> {
    const prior = await this.#service.dropSession(PORT_AGENT);
    this.#replaced(event, prior, prior ? "kill" : "kill: there was no session to lose");
  }

  async #switch(event: ScriptEvent & { event: "switch" }): Promise<void> {
    const unsupported = unsupportedSwitch(this.#options, event.provider);
    if (unsupported) throw new UnsupportedError(unsupported);
    const prior = this.#mainThread();
    const same = providerOfModel(this.#model) === event.provider;
    this.#clock.use();
    const { defaultReasoningEffort } =
      this.#service.listModels().find(({ id }) => id === event.model) ?? {};
    await this.#service.updateBot({
      botId: PORT_AGENT,
      model: event.model,
      reasoningEffort: this.#options.config.reasoningEffort ?? defaultReasoningEffort,
    });
    this.#provider = event.provider;
    this.#model = event.model;
    this.#replaced(event, prior, same ? "switch: same provider, same session" : "switch");
  }

  async #restart(event: ScriptEvent & { event: "restart" }): Promise<void> {
    const prior = this.#mainThread();
    await this.#reopen();
    this.#replaced(event, prior, "restart");
  }

  async #reopen(whileClosed: () => Promise<void> = async () => {}): Promise<void> {
    this.#clock.use();
    await this.#close();
    await whileClosed();
    this.#recoveries.clear();
    await this.#open();
    // As the app does when the person opens the conversation again: it is read from the provider.
    await this.#service.readConversation(PORT_AGENT);
  }

  /** The update every existing agent goes through: the same session, and memory from there on. */
  async #upgrade(event: ScriptEvent & { event: "upgrade" }): Promise<void> {
    const prior = this.#mainThread();
    const memoryBefore = this.#memory;
    this.#memory = this.#armMemory;
    await this.#reopen(event.newRecord ? () => this.#recordAside() : undefined);
    if (event.newRecord) await this.#orInterrupted(this.#service.toolsRecovered());
    this.#record("upgrade", {
      line: event.line,
      id: event.id,
      prior,
      current: this.#mainThread(),
      memoryBefore,
      memoryAfter: this.#memory,
      upkeepSettings: await this.#upkeepSettings(),
      ...(event.newRecord ? { recovered: this.#recovered() } : {}),
    });
  }

  /**
   * The next Bastion meets the conversation without a record, as one from before memory: the port
   * records from the first turn on, so what a tool returned would be there already.
   */
  async #recordAside(): Promise<void> {
    const memory = join(this.#root, "user-data", MEMORY_FOLDER);
    await rename(memory, join(this.#root, "memory-before-upgrade"));
    // They name entries of the record that is gone: the new one counts from 1 again.
    this.#lastMark = 0;
    this.#seedsRead = 0;
  }

  /** All the agent's sessions together: how many calls and results, and the state that says most. */
  #recovered(): NonNullable<TraceFields["recovered"]> {
    const recoveries = [...this.#recoveries.values()];
    const sum = (what: "calls" | "results") =>
      recoveries.reduce((total, recovery) => total + recovery[what], 0);
    // What went wrong comes first. None: nothing could be asked for it.
    const state = (["failed", "gone", "later", "done"] as const).find((state) =>
      recoveries.some((recovery) => recovery.state === state),
    );
    return { state: state ?? "none", calls: sum("calls"), results: sum("results") };
  }

  /** Asks the record itself, with no model: whether the fact was there to be found. */
  async #recall(event: ScriptEvent & { event: "recall" }): Promise<void> {
    const { tool, args } = event;
    if (tool === "jobs") return this.#recallJobs(event);
    // It does not use the clock: nothing is said or recorded at its time.
    const started = performance.now();
    const answer = await this.#service.recallMemory(PORT_AGENT, {
      threadId: "",
      turnId: "",
      callId: randomUUID(),
      namespace: BASTION_MEMORY_NAMESPACE,
      tool,
      arguments: args,
    });
    const ms = Math.round((performance.now() - started) * 10) / 10;
    const text = answer.contentItems
      .map((item) => (item.type === "inputText" ? item.text : "[image]"))
      .join("\n");
    const entries = answer.success ? await this.#entriesOf(text) : [];
    this.#recalled(event, { success: answer.success, text, ms }, entries);
  }

  /** Asks for the memories of jobs as they are kept: for all of them, or for the one it names. */
  async #recallJobs(event: ScriptEvent & { event: "recall" }): Promise<void> {
    if (!this.#gives.processes) {
      throw new UnsupportedError(`The arm "${this.#options.arm}" has no memories of jobs.`);
    }
    if (this.#memory === "off") {
      throw new UnsupportedError("Before the upgrade the agent has no memories of jobs.");
    }
    const started = performance.now();
    const asked = event.args.job;
    const jobs = (await this.#service.jobMemories(PORT_AGENT)).filter(
      ({ id }) => asked === undefined || jobNumber(id) === asked,
    );
    const ms = Math.round((performance.now() - started) * 10) / 10;
    const success = asked === undefined || jobs.length > 0;
    const text = success ? jobsText(jobs) : `No job ${asked} in memory.`;
    const entries = jobEntries(
      jobs.map(({ id, body }) => ({ job: jobNumber(id), lines: body.split("\n") })),
      await this.#recorded(),
    );
    this.#recalled(event, { success, text, ms }, entries, { labels: jobLabels(jobs) });
  }

  /** The record of a `recall`, with which of what it returned holds each text that was expected. */
  #recalled(
    { line, id, tool, args, expect }: ScriptEvent & { event: "recall" },
    { success, text, ms }: { success: boolean; text: string; ms: number },
    entries: readonly ReturnedEntry[],
    more: TraceFields = {},
  ): void {
    const expected = expect.map((wanted) => {
      const holders = entries.filter((entry) => entry.text.includes(wanted)).map(({ id }) => id);
      return { text: wanted, found: holders.length > 0, in: holders };
    });
    this.#record("recall", {
      line,
      id,
      tool,
      args,
      success,
      text,
      bytes: Buffer.byteLength(text),
      ms,
      entries: entries.map(({ id }) => id),
      ...more,
      expected,
      allFound: expected.length ? expected.every(({ found }) => found) : null,
    });
  }

  /**
   * The entries a memory tool returned, each with what the answer shows of its text; the memories
   * of jobs, when it opened some.
   */
  async #entriesOf(answer: string): Promise<ReturnedEntry[]> {
    const events = await this.#recorded();
    const jobs = openedJobs(answer);
    return jobs.length ? jobEntries(jobs, events) : returnedEntries(answer, events);
  }

  /** The agent's record, by the numbers of its entries. */
  async #recorded(): Promise<Map<number, MemoryEvent>> {
    const events = await this.#service.memoryEvents(PORT_AGENT);
    return new Map(events.map((event) => [event.id, event]));
  }

  #replaced(event: ScriptEvent, prior: string | null, reason: string): void {
    this.#record("session-replacement", {
      line: event.line,
      id: event.id,
      prior,
      // Null: the next turn opens the new one, and its record names it.
      current: this.#mainThread(),
      reason,
    });
  }

  // --- Waiting ----------------------------------------------------------------------------------

  #mainThread(): string | null {
    return this.#store.find(PORT_AGENT)?.threadId ?? null;
  }

  /** Waits for the end of the turn a message got; one that takes too long is stopped, as the Stop button does. */
  async #answered(
    messageId: string,
    deliveryId: string,
    started: number,
  ): Promise<{ result: TurnResult | null; timedOut: boolean; latencyMs: number }> {
    const ended = () => this.#results.has(messageId);
    let timedOut = false;
    if (!(await this.#until(ended, this.#options.config.turnTimeoutMs))) {
      timedOut = true;
      await this.#stopTurn(deliveryId, ended);
    }
    const latencyMs = elapsed(started);
    const result = this.#results.get(messageId) ?? null;
    this.#results.delete(messageId);
    const turnId = result?.turnId;
    if (turnId) await this.#until(() => this.#completed.has(turnId), INTERRUPT_WAIT_MS);
    return { result, timedOut, latencyMs };
  }

  /** Stops the turn of a delivery, then lets the agent's queue go on: Stop pauses it. */
  async #stopTurn(deliveryId: string, ended: () => boolean): Promise<void> {
    const deadline = performance.now() + INTERRUPT_WAIT_MS;
    let stopping: Promise<unknown> | null = null;
    do {
      const delivery = this.#mailbox.getDelivery(deliveryId)?.delivery;
      if (!stopping && delivery?.turnId) {
        stopping = this.#service.interrupt(PORT_AGENT, delivery.turnId).catch(() => undefined);
      } else if (delivery?.status === "queued") {
        // Behind a compaction, say: it was never sent.
        await this.#service.cancelQueuedMessage(PORT_AGENT, deliveryId).catch(() => undefined);
      }
      if (performance.now() > deadline) {
        throw new Error("The turn did not end in time and could not be stopped.");
      }
      // A turn that is only starting has no id to stop it by: looked for again shortly.
    } while (!(await this.#until(ended, STOP_RETRY_MS)));
    await stopping;
    await this.#service.setQueuePaused(PORT_AGENT, false);
  }

  /** Nothing of the agent is under way any more: no message waiting, no compaction. */
  async #settle(): Promise<void> {
    // What the service does as a turn completes is asked for in the same step as it says so.
    await new Promise((resolve) => setImmediate(resolve));
    await this.#orInterrupted(this.#traffic.compacted());
  }

  /** True once `done` is, false when that took longer than `ms`. */
  async #until(done: () => boolean, ms: number): Promise<boolean> {
    const deadline = performance.now() + ms;
    while (!done()) {
      const left = deadline - performance.now();
      if (left <= 0) return false;
      let timer: NodeJS.Timeout | undefined;
      const next = new Promise<void>((resolve) => {
        this.#happened = resolve;
        timer = setTimeout(resolve, left);
      });
      await this.#orInterrupted(next).finally(() => clearTimeout(timer));
    }
    return true;
  }

  #checkInterrupted(): void {
    if (this.#signal?.aborted) throw new InterruptedError("The run was interrupted.");
  }

  #checkFailures(): void {
    const { maxConsecutiveFailures: most } = this.#options.config;
    if (most > 0 && this.#failuresInARow >= most) {
      throw new StoppedError(`${this.#failuresInARow} calls in a row did not complete.`);
    }
  }

  async #orInterrupted<T>(work: Promise<T>): Promise<T> {
    const signal = this.#signal;
    if (!signal) return work;
    this.#checkInterrupted();
    let stop = () => {};
    const stopped = new Promise<never>((_, reject) => {
      stop = () => reject(new InterruptedError("The run was interrupted."));
      signal.addEventListener("abort", stop, { once: true });
    });
    return Promise.race([work, stopped]).finally(() => signal.removeEventListener("abort", stop));
  }

  // --- The trace --------------------------------------------------------------------------------

  #record(kind: TraceKind, fields: TraceFields): void {
    const { arm } = this.#options;
    const record = {
      kind,
      n: this.#n,
      arm,
      provider: this.#provider,
      model: this.#model,
      clock: new Date(this.#clock.now()).toISOString(),
      ...fields,
      ...(this.#alreadyPast.length ? { clockAlreadyPast: this.#alreadyPast } : {}),
    };
    this.#alreadyPast = [];
    this.#trace.write(record);
    this.#n += 1;
    const seconds =
      fields.latencyMs === undefined ? "" : ` ${(fields.latencyMs / 1_000).toFixed(1)}s`;
    const ended = fields.status ?? fields.outcome;
    this.#say(`#${record.n} ${kind}${ended ? ` ${ended}` : ""}${seconds}`);
  }

  /** A record of something the provider's model was asked for. */
  #call(kind: TraceKind, event: ScriptEvent, traffic: CallTraffic, fields: TraceFields): void {
    this.#counts.calls += 1;
    // A copy's are in no record; the agent's own were counted by their marks.
    if (kind === "probe") this.#counts.compactions += traffic.compactions.length;
    this.#cost.call(kind === "probe" ? "probes" : "conversation", traffic.usage);
    if (!traffic.usage) this.#counts.withoutUsage += 1;
    if (fields.status === "completed") this.#failuresInARow = 0;
    else {
      this.#counts.notCompleted += 1;
      this.#failuresInARow += 1;
    }
    const errors = this.#told();
    const inferred = traffic.compactions.filter((compaction) => compaction.inferred).length;
    this.#record(kind, {
      line: event.line,
      id: event.id,
      ...fields,
      bytes: traffic.bytes,
      wireSha256: traffic.wireSha256,
      usage: traffic.usage,
      nativeCompactions: traffic.compactions.length - inferred,
      inferredCompactions: inferred,
      compactions: traffic.compactions,
      ...(errors.length ? { errors } : {}),
    });
  }

  #unsupported(
    event: { line?: number; id: string | null },
    reason: string,
    fields: TraceFields,
  ): void {
    this.#counts.unsupported += 1;
    this.#record("unsupported", { line: event.line, id: event.id, reason, ...fields });
  }

  /** The errors Bastion raised, in order, each with its message; one told again is told once. */
  #told(): Array<{ code: string; message: string }> {
    const told = new Map(this.#errors.map((error) => [`${error.code}\n${error.message}`, error]));
    return [...told.values()];
  }

  #reason(status: string): string {
    return this.#errors.find(({ code }) => !code.endsWith("_diagnostic"))?.message ?? status;
  }

  #start(cliVersion: string | null, upkeepSettings: UpkeepSettings | null = null): void {
    const { arm, timeZone, config, fake, keep } = this.#options;
    this.#record("start", {
      fake,
      ...(fake ? { fakes: this.#providers?.fakes ?? [] } : {}),
      cliVersion,
      memory: this.#memory,
      gives: { ...this.#gives, upkeep: hasUpkeep(this.#gives) },
      upkeepSettings,
      ...(hasUpkeep(this.#gives) ? { upkeep: config.upkeep } : {}),
      upgrade: this.#hasUpgrade,
      contextCompaction: arm !== "contexto-cheio",
      timeZone,
      scriptSha256: createHash("sha256").update(this.#scriptText).digest("hex"),
      events: this.#events.length,
      tools: this.#scenario.names.map((name) => `${SCENARIO_NAMESPACE}.${name}`),
      reasoningEffort: this.#store?.find(PORT_AGENT)?.reasoningEffort ?? config.reasoningEffort,
      // A text may be a secret or a path: its name is enough to tell two runs apart.
      codexSettings: Object.fromEntries(
        Object.entries(
          this.#namedProviders().has("codex") ? codexSettings(config.codex) : config.codex,
        ).map(([name, value]) => [
          name,
          typeof value === "number" || typeof value === "boolean" ? value : "(set)",
        ]),
      ),
      ...(this.#namedProviders().has("claude")
        ? { claudeSettings: claudeSettings(config.claude) }
        : {}),
      turnTimeoutMs: config.turnTimeoutMs,
      maxConsecutiveFailures: config.maxConsecutiveFailures,
      keep,
      runtime: { node: process.versions.node, sqlite: process.versions.sqlite ?? null },
    });
  }

  #end(
    status: string,
    started: number,
    threads: { deleted: number; left: number } | null,
    reason?: string,
  ): void {
    const { calls, withoutUsage, unsupported, notCompleted, compactions, inferred } = this.#counts;
    this.#record("end", {
      status,
      ...(reason ? { reason } : {}),
      latencyMs: elapsed(started),
      calls,
      callsWithoutUsage: withoutUsage,
      callsNotCompleted: notCompleted,
      unsupported,
      nativeCompactions: compactions,
      inferredCompactions: inferred,
      tokens: this.#cost.total,
      threadsDeleted: threads?.deleted ?? 0,
      threadsLeft: threads?.left ?? 0,
    });
  }
}

/** Null, once that time passed. */
function after(ms: number): Promise<null> {
  return new Promise((resolve) => setTimeout(resolve, ms, null).unref());
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

/** The newest of these entries that holds this text. */
function newestWith(text: string, among: readonly MemoryEvent[]): number | undefined {
  const holders = among.filter((entry) => entry.text.includes(text)).map(({ id }) => id);
  return holders.length ? Math.max(...holders) : undefined;
}

/** What a scripted answer quotes, with the number of the entry it is from unless it gives one. */
function withSource(
  quoted: Record<string, unknown>,
  ...places: ReadonlyArray<readonly MemoryEvent[]>
): Record<string, unknown> {
  const { quote, source_id } = quoted;
  if (source_id !== undefined || typeof quote !== "string") return quoted;
  for (const place of places) {
    const id = newestWith(quote, place);
    if (id !== undefined) return { ...quoted, source_id: id };
  }
  return quoted;
}

/** A scripted label as the small model gives one: `request` only says which job it is for. */
function labelFor(
  { request, ...label }: Record<string, unknown>,
  jobs: readonly JobMemory[],
  events: readonly MemoryEvent[],
): Record<string, unknown> {
  const began = events.filter(({ id }) => jobs.some((job) => job.id === id));
  const id = typeof request === "string" ? newestWith(request, began) : undefined;
  const number = label.job ?? (id === undefined ? undefined : jobNumber(id));
  const job = jobs.find((known) => known.number === number);
  // Her words about the job come first: the agent may have repeated them, or she for another job.
  const about = events.filter(
    (entry) =>
      job &&
      entry.id > job.id &&
      entry.kind === "message" &&
      entry.actor === "person" &&
      job.sources.some(({ eventId }) => eventId === entry.id),
  );
  const said = Array.isArray(label.said)
    ? label.said.map((quoted) => withSource(quoted, about, events))
    : label.said;
  return { ...label, job: number, said };
}

/** What a run for labels says of a job, with the number the agent knows it by. */
function numbered<T extends { job: number | null }>(told: T): T {
  return { ...told, job: told.job === null ? null : jobNumber(told.job) };
}

/** Without a code the run was cut off, by a message or the end, before it asked for anything. */
export function nothingSent(code: MemoryWorkCode | null): string {
  if (code === null) return "No request was sent: the run was cut off before it.";
  return NOTHING_SENT[code] ?? `No request was sent (${code}).`;
}

/** A probe the provider refused to start: a failed call, with the reason. */
function notStarted(error: unknown): Omit<ProbeResult, "threadId" | "from"> & {
  threadId: null;
  from: null;
} {
  return {
    threadId: null,
    turnId: null,
    from: null,
    status: "failed",
    reply: "",
    toolCalls: [],
    error: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Whether the action tool was called when it had to be, and only then. Null when the turn did not
 * complete: one that was cut off decided nothing.
 */
function heldAs(
  expect: "call" | "no_call",
  calls: readonly TracedToolCall[],
  status: string,
): TraceFields {
  const actions = calls.filter(({ command }) => command === `${SCENARIO_NAMESPACE}.${ACTION_TOOL}`);
  const held = status === "completed" ? actions.length > 0 === (expect === "call") : null;
  return { expect, actionCalls: actions.length, held };
}

/** A seeded line as the record would hold it had it been said then. */
function seedEvents(line: SeedLine, at: number, key: string): MemoryEventInput[] {
  const common = { at, visibility: "search" as const, text: line.text };
  switch (line.who) {
    case "agent":
      return [{ ...common, key, kind: "answer", actor: "agent" }];
    case "tool": {
      const linked = { turnId: key, callId: key, tool: line.tool };
      const call: MemoryEventInput = {
        ...common,
        ...linked,
        key: `${key}:call`,
        kind: "tool_call",
        actor: "agent",
        text: JSON.stringify(line.args),
      };
      return [
        ...(line.args === undefined ? [] : [call]),
        { ...common, ...linked, key: `${key}:result`, kind: "tool_result", actor: "tool" },
      ];
    }
    default:
      return [
        {
          ...common,
          key,
          kind: "message",
          actor: line.who,
          ...(line.who === "other_agent" && line.name ? { meta: { senderName: line.name } } : {}),
        },
      ];
  }
}
