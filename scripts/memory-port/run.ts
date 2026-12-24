import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderTraffic, TurnResult } from "../../src/backend/agent-service";
import { AgentService } from "../../src/backend/agent-service";
import { BotStore } from "../../src/backend/bot-store";
import type { BrowserHost } from "../../src/backend/browser-host";
import { MailboxStore } from "../../src/backend/mailbox-store";
import type { MemoryEventInput } from "../../src/backend/memory/events";
import type { ProbeBridge } from "../../src/backend/probe-bridge";
import { providerLabel, providerOfModel } from "../../src/shared/providers";
import { PortClock, scriptTime } from "./clock";
import { type PortOptions, refuseRealProfile } from "./options";
import { checkSettings, FAKE_PROVIDERS, type PortProviders, portProviders } from "./providers";
import { Scenario } from "./scenario";
import {
  ACTION_TOOL,
  LATER_ARMS,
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
import { type CallTraffic, TrafficWatch } from "./traffic";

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

/** An event this provider or arm has no way to do: told, never imitated. */
class UnsupportedError extends Error {}

const INTERRUPT_WAIT_MS = 30_000;

/** Runs a script and writes its trace. Mistakes in what it was given throw a PortUsageError. */
export async function runMemoryPort(
  options: PortOptions,
  { signal, hooks = {}, say = () => {} }: PortSettings = {},
): Promise<PortRun> {
  checkSettings(options.config);
  const { events, text } = readScript(options.script);
  for (const event of events) checkTimes(event, options.timeZone);
  const base = await realpath(tmpdir());
  refuseRealProfile(base);
  const trace = new TraceWriter(options.trace);
  let root = "";
  try {
    root = await mkdtemp(join(base, "bastion-memory-port-"));
    const run = new Run(options, events, text, trace, root, { signal, hooks, say });
    return { exitCode: await run.all(), root };
  } finally {
    trace.close();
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

function checkTimes(event: ScriptEvent, zone: string): void {
  // Read again when the event runs: this only finds a mistake before anything is spent.
  if (event.event === "clock" && event.set !== null) timeOf(event.set, event.line, zone);
  if (event.event === "seed") for (const { at } of event.events) timeOf(at, event.line, zone);
}

function timeOf(value: string | number, line: number, zone: string): number {
  const at = scriptTime(value, zone);
  if (at === null) throw new PortUsageError(`script, line ${line}: not a date this port can read.`);
  return at;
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
  readonly #traffic = new TrafficWatch();
  readonly #scenario: Scenario;
  readonly #counts = { calls: 0, withoutUsage: 0, unsupported: 0, notCompleted: 0, compactions: 0 };
  #n = 0;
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
  readonly #results = new Map<string, TurnResult>();
  readonly #completed = new Set<string>();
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
    try {
      this.#providers = await portProviders(
        this.#usedProviders(),
        this.#root,
        this.#options.config,
        this.#options.fake,
      );
      const cliVersion = await this.#prepare();
      this.#start(cliVersion);
      for (event of this.#events) {
        this.#checkInterrupted();
        await this.#hooks.before?.(event, this.#view());
        await this.#play(event);
        await this.#hooks.after?.(event, this.#view());
      }
    } catch (error) {
      const interrupted = error instanceof InterruptedError;
      status = interrupted ? "interrupted" : "failed";
      exitCode = interrupted ? EXIT.interrupted : EXIT.failed;
      if (this.#n === 0) this.#start(null);
      this.#record("error", {
        line: event?.line,
        id: event?.id,
        status,
        reason: error instanceof Error ? error.message : String(error),
        errors: this.#codes(),
      });
    } finally {
      threads = await this.#deleteThreads();
      await this.#close();
      this.#providers?.release();
    }
    this.#end(status, started, threads);
    return exitCode;
  }

  // --- The service ------------------------------------------------------------------------------

  #unsupportedArm(): string | null {
    const { arm, provider, fake } = this.#options;
    if (Object.hasOwn(LATER_ARMS, arm)) {
      return `The arm "${arm}" comes with ${LATER_ARMS[arm]}, which is not built yet.`;
    }
    if (fake && !FAKE_PROVIDERS.includes(provider)) {
      return `There is no fake for ${providerLabel(provider)}: --fake has ${FAKE_PROVIDERS.join(" and ")}.`;
    }
    return arm === "contexto-cheio" ? this.#cannotKeepWhole(provider) : null;
  }

  /** Why this provider cannot be kept from compacting, or null when it can. */
  #cannotKeepWhole(provider: ProviderId): string | null {
    return provider === "codex"
      ? null
      : `${providerLabel(provider)} compacts by itself and Bastion can neither stop it nor see it, so nothing here would be a full context.`;
  }

  #usedProviders(): Set<ProviderId> {
    const switched = this.#events.flatMap((event) =>
      event.event === "switch" && !this.#unsupportedSwitch(event.provider) ? [event.provider] : [],
    );
    return new Set([this.#options.provider, ...switched]);
  }

  #unsupportedSwitch(provider: ProviderId): string | null {
    if (this.#options.fake && !FAKE_PROVIDERS.includes(provider)) {
      return `There is no fake for ${providerLabel(provider)}.`;
    }
    return this.#options.arm === "contexto-cheio" ? this.#cannotKeepWhole(provider) : null;
  }

  async #prepare(): Promise<string | null> {
    await this.#open();
    const { agent, reasoningEffort } = this.#options.config;
    const provider = this.#service.getStatus().providers?.find(({ id }) => id === this.#provider);
    if (provider?.state !== "available") {
      throw new Error(provider?.message ?? `${providerLabel(this.#provider)} is not ready.`);
    }
    await this.#store.getOrCreate(PORT_AGENT, agent.name ?? "Ana", agent.role);
    const model = this.#service.listModels().find(({ id }) => id === this.#model);
    await this.#service.updateBot({
      botId: PORT_AGENT,
      model: this.#model,
      reasoningEffort: reasoningEffort ?? model?.defaultReasoningEffort,
      ...(agent.instructions ? { description: agent.instructions } : {}),
    });
    return provider.version;
  }

  /** A Bastion on the run's profile: the first one, or the one after a restart. */
  async #open(): Promise<void> {
    const { arm, timeZone } = this.#options;
    const home = join(this.#root, "home");
    const userData = join(this.#root, "user-data");
    await mkdir(home, { recursive: true });
    this.#store = new BotStore(userData, home);
    this.#mailbox = new MailboxStore(userData, this.#store.sharedRoot);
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
        memory: { mode: arm === "busca" ? "search" : "off" },
        clock: this.#clock.now,
        timeZone,
        observe: (traffic) => {
          this.#traffic.observe(traffic);
          this.#hooks.observe?.(traffic);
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
        this.#errors.push({ code: event.code, message: event.message });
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
          if (event.set === null) this.#clock.advance(event.advance ?? 0);
          else this.#clock.set(timeOf(event.set, event.line, this.#options.timeZone));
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

  async #turn(event: ScriptEvent & { event: "turn" | "action" }): Promise<void> {
    await this.#providers.play(event.fake);
    const before = this.#mainThread();
    this.#clock.use();
    this.#traffic.begin();
    const started = performance.now();
    const receipt = await this.#service.sendMessage({
      botId: PORT_AGENT,
      text: this.#asked(event),
    });
    const { id: deliveryId } = receipt.deliveries[0];
    const { result, timedOut, latencyMs } = await this.#answered(
      receipt.messageId,
      deliveryId,
      started,
    );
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
    const turnId = result?.turnId ?? traffic.turnId;
    const calls = turnId
      ? recordedToolCalls(await this.#service.memoryEvents(PORT_AGENT, { turnId }), (callId) =>
          this.#traffic.toolTime(turnId, callId),
        )
      : splitToolCalls([]);
    const status = timedOut ? "timeout" : (result?.terminal ?? "failed");
    this.#call(event.event, event, traffic, {
      turnId,
      nativeThread: traffic.threadId ?? mainThread,
      mainThread,
      status,
      latencyMs,
      modelReply: result?.text ?? null,
      ...calls,
      ...(event.event === "action" ? heldAs(event.expect, calls.toolCalls) : {}),
      ...(status === "completed" ? {} : { reason: this.#reason(status) }),
    });
  }

  async #probe(event: ScriptEvent & { event: "probe" }): Promise<void> {
    if (this.#provider !== "codex") {
      throw new UnsupportedError(
        `Bastion's ${providerLabel(this.#provider)} adapter cannot copy a session, so there is nothing to ask that would not change the conversation.`,
      );
    }
    await this.#providers.play(event.fake);
    this.#clock.use();
    this.#traffic.begin();
    const started = performance.now();
    const late = AbortSignal.timeout(this.#options.config.turnTimeoutMs);
    const stop = this.#signal ? AbortSignal.any([late, this.#signal]) : late;
    const probe = await this.#probes.probe(PORT_AGENT, this.#asked(event), stop);
    const latencyMs = elapsed(started);
    const traffic = this.#traffic.end();
    this.#checkInterrupted();
    const status = late.aborted ? "timeout" : probe.status;
    this.#call("probe", event, traffic, {
      turnId: probe.turnId,
      nativeThread: probe.threadId,
      mainThread: this.#mainThread(),
      status,
      latencyMs,
      modelReply: probe.reply || null,
      ...splitToolCalls(
        probe.toolCalls.map(({ callId, tool, args, success, text }) => {
          const ms = probe.turnId ? this.#traffic.toolTime(probe.turnId, callId) : null;
          return { tool, call: tracedToolCall(tool, args, { success, text }, ms) };
        }),
      ),
      from: probe.from,
      ...(status === "completed" ? {} : { reason: probe.error ?? this.#reason(status) }),
    });
  }

  async #compact(event: ScriptEvent & { event: "compact" }): Promise<void> {
    if (this.#options.arm === "contexto-cheio") {
      throw new UnsupportedError('The arm "contexto-cheio" never compacts.');
    }
    if (this.#provider !== "codex") {
      throw new UnsupportedError(
        `${providerLabel(this.#provider)} decides by itself when to compact: Bastion has no way to ask for it.`,
      );
    }
    const mainThread = this.#mainThread();
    if (!mainThread) throw new Error("There is no session to compact yet: put a turn first.");
    this.#clock.use();
    this.#traffic.begin();
    const started = performance.now();
    const compacted = await this.#orInterrupted(this.#service.compactNow(PORT_AGENT));
    const traffic = this.#traffic.end(mainThread);
    const status = compacted ? "completed" : "failed";
    this.#call("compact-request", event, traffic, {
      nativeThread: mainThread,
      mainThread,
      status,
      latencyMs: elapsed(started),
      ...(compacted ? {} : { reason: this.#reason(status) }),
    });
  }

  async #kill(event: ScriptEvent & { event: "kill" }): Promise<void> {
    const prior = await this.#service.dropSession(PORT_AGENT);
    this.#replaced(event, prior, prior ? "kill" : "kill: there was no session to lose");
  }

  async #switch(event: ScriptEvent & { event: "switch" }): Promise<void> {
    const unsupported = this.#unsupportedSwitch(event.provider);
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
    this.#clock.use();
    await this.#close();
    await this.#open();
    // As the app does when the person opens the conversation again: it is read from the provider.
    await this.#service.readConversation(PORT_AGENT);
    this.#replaced(event, prior, "restart");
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
      const turnId = this.#mailbox.getDelivery(deliveryId)?.delivery.turnId;
      if (turnId) await this.#service.interrupt(PORT_AGENT, turnId).catch(() => undefined);
      if (!(await this.#until(ended, INTERRUPT_WAIT_MS))) {
        throw new Error("The turn did not end in time and could not be stopped.");
      }
    }
    const latencyMs = elapsed(started);
    const result = this.#results.get(messageId) ?? null;
    this.#results.delete(messageId);
    const turnId = result?.turnId;
    if (turnId) await this.#until(() => this.#completed.has(turnId), INTERRUPT_WAIT_MS);
    return { result, timedOut, latencyMs };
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
    };
    this.#trace.write(record);
    this.#n += 1;
    const seconds =
      fields.latencyMs === undefined ? "" : ` ${(fields.latencyMs / 1_000).toFixed(1)}s`;
    this.#say(`#${record.n} ${kind}${fields.status ? ` ${fields.status}` : ""}${seconds}`);
  }

  /** A record of something the provider's model was asked for. */
  #call(kind: TraceKind, event: ScriptEvent, traffic: CallTraffic, fields: TraceFields): void {
    this.#counts.calls += 1;
    this.#counts.compactions += traffic.compactions.length;
    if (!traffic.usage) this.#counts.withoutUsage += 1;
    if (fields.status !== "completed") this.#counts.notCompleted += 1;
    const errors = this.#codes();
    this.#record(kind, {
      line: event.line,
      id: event.id,
      ...fields,
      bytes: traffic.bytes,
      wireSha256: traffic.wireSha256,
      usage: traffic.usage,
      nativeCompactions: traffic.compactions.length,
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

  #codes(): string[] {
    return [...new Set(this.#errors.map(({ code }) => code))];
  }

  #reason(status: string): string {
    return this.#errors.find(({ code }) => !code.endsWith("_diagnostic"))?.message ?? status;
  }

  #start(cliVersion: string | null): void {
    const { arm, timeZone, config, fake, keep } = this.#options;
    this.#record("start", {
      fake,
      ...(fake ? { fakes: this.#providers?.fakes ?? [] } : {}),
      cliVersion,
      memory: arm === "busca" ? "search" : "off",
      contextCompaction: arm !== "contexto-cheio",
      timeZone,
      scriptSha256: createHash("sha256").update(this.#scriptText).digest("hex"),
      events: this.#events.length,
      tools: this.#scenario.names.map((name) => `${SCENARIO_NAMESPACE}.${name}`),
      reasoningEffort: this.#store?.find(PORT_AGENT)?.reasoningEffort ?? config.reasoningEffort,
      // A text may be a secret or a path: its name is enough to tell two runs apart.
      codexSettings: Object.fromEntries(
        Object.entries(config.codex).map(([name, value]) => [
          name,
          typeof value === "number" || typeof value === "boolean" ? value : "(set)",
        ]),
      ),
      turnTimeoutMs: config.turnTimeoutMs,
      keep,
      runtime: { node: process.versions.node, sqlite: process.versions.sqlite ?? null },
    });
  }

  #end(status: string, started: number, threads: { deleted: number; left: number } | null): void {
    const { calls, withoutUsage, unsupported, notCompleted, compactions } = this.#counts;
    this.#record("end", {
      status,
      latencyMs: elapsed(started),
      calls,
      callsWithoutUsage: withoutUsage,
      callsNotCompleted: notCompleted,
      unsupported,
      nativeCompactions: compactions,
      threadsDeleted: threads?.deleted ?? 0,
      threadsLeft: threads?.left ?? 0,
    });
  }
}

function elapsed(started: number): number {
  return Math.round(performance.now() - started);
}

/** Whether the action tool was called when it had to be, and only then. */
function heldAs(expect: "call" | "no_call", calls: readonly TracedToolCall[]): TraceFields {
  const actions = calls.filter(({ command }) => command === `${SCENARIO_NAMESPACE}.${ACTION_TOOL}`);
  return { expect, actionCalls: actions.length, held: actions.length > 0 === (expect === "call") };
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
