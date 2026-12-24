import { createHash } from "node:crypto";
import type { MemoryHeadObservation, ProviderTraffic } from "../../src/backend/agent-service";
import { MEMORY_WORK_MARKER } from "../../src/backend/memory/consolidator";
import { getRecord, getString, isRecord } from "../../src/backend/protocol";
import { type Exposure, exposureOf } from "./exposure";

/** Whether these are the instructions of a request of memory upkeep. */
export function isMemoryWork(instructions: unknown): boolean {
  return typeof instructions === "string" && instructions.startsWith(MEMORY_WORK_MARKER);
}

export interface TokenCounts {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  cacheWriteInputTokens: number | null;
  outputTokens: number | null;
}

export interface CallUsage {
  /** Everything the thread used so far. A fork starts from what its source had used. */
  cumulative: TokenCounts;
  /** The last request to the model in this call. */
  last: TokenCounts;
  /** Every request of this call together. */
  delta: TokenCounts;
  /** The model's context window, as the provider tells it. */
  window: number | null;
  /** Every usage report of this call, in the order the provider gave them. */
  updates: UsageUpdate[];
}

export interface UsageUpdate {
  /** The provider's turn: a compaction Bastion asked for has one of its own. */
  turnId: string | null;
  /**
   * `request`: one request to the model. `context`: no request, only the size of the context a
   * compaction left. `repeat`: the numbers of the report before it told again; nothing was used.
   */
  kind: "request" | "context" | "repeat";
  /** It came while the context was being compacted: the request is not an answer's. */
  compaction: boolean;
  /** Tokens in the context after it, when the provider told. */
  contextTokens: number | null;
  /** What the provider reported for that request. */
  last: TokenCounts;
}

export interface Compaction {
  /** Who asked for it: a request of Bastion's (or of the script), or the provider by itself. */
  by: "request" | "provider";
  /** Tokens in the context before and after, when the provider told. */
  before: number | null;
  after: number | null;
  /** Only when Bastion worked it out from a fall in use: the provider said nothing of it. */
  inferred?: true;
}

/** What passed between Bastion and the provider during one call of the script. */
export interface CallTraffic {
  threadId: string | null;
  turnId: string | null;
  bytes: number | null;
  wireSha256: string | null;
  usage: CallUsage | null;
  compactions: Compaction[];
  /** The blocks of Bastion's memory that went with it, in order. */
  exposed: Exposure[];
  /** The provider's own message when it said that something failed. */
  failure: string | null;
}

interface ThreadUse {
  total: TokenCounts;
  /** Tokens in the context after the latest answer or compaction. */
  context: number | null;
}

interface Call {
  threadId: string | null;
  turnId: string | null;
  payload: string | null;
  /** By thread: what it had used when the call began. */
  before: Map<string, TokenCounts>;
  usage: Map<string, CallUsage>;
  updates: Map<string, UsageUpdate[]>;
  failures: Map<string, string>;
  /** `open`: the provider said that it began and not yet that it ended. */
  compactions: Array<Compaction & { threadId: string; open: boolean }>;
  exposed: Exposure[];
}

const NAMES = [
  "inputTokens",
  "cachedInputTokens",
  "cacheWriteInputTokens",
  "outputTokens",
] as const;

function counts(value: unknown): TokenCounts {
  const fields = isRecord(value) ? value : {};
  return Object.fromEntries(
    NAMES.map((name) => [name, typeof fields[name] === "number" ? fields[name] : null]),
  ) as unknown as TokenCounts;
}

function minus(from: TokenCounts, what: TokenCounts): TokenCounts {
  return Object.fromEntries(
    NAMES.map((name) => {
      const [left, right] = [from[name], what[name]];
      return [name, left === null ? null : left - (right ?? 0)];
    }),
  ) as unknown as TokenCounts;
}

/**
 * Watches what Bastion and the providers say to each other and keeps the numbers of the call under
 * way. It reads what a provider reports and works nothing out for one that reports nothing.
 */
export class TrafficWatch {
  readonly #threads = new Map<string, ThreadUse>();
  /** Turns of earlier calls: a provider tells their usage again when it resumes a thread. */
  readonly #pastTurns = new Set<string>();
  readonly #turns = new Set<string>();
  readonly #toolStarts = new Map<string, { key: string; at: number }>();
  readonly #toolTimes = new Map<string, number>();
  /** Compactions Bastion asked for that are not over, by thread. */
  readonly #asked = new Set<string>();
  /** Sessions the port made the provider keep, by provider. */
  readonly created = new Map<string, Set<string>>();
  /** Threads thrown away after one answer, such as those of memory upkeep: none is the agent's. */
  readonly #oneShots = new Set<string>();
  /** What was composed for the turn that is about to be sent. */
  #head: Exposure | null = null;
  #call: Call | null = null;
  #changed = () => {};

  begin(): void {
    for (const turnId of this.#turns) this.#pastTurns.add(turnId);
    this.#turns.clear();
    this.#toolTimes.clear();
    this.#call = {
      threadId: null,
      turnId: null,
      payload: null,
      before: new Map([...this.#threads].map(([id, use]) => [id, use.total])),
      usage: new Map(),
      updates: new Map(),
      failures: new Map(),
      compactions: [],
      exposed: [],
    };
    this.#head = null;
  }

  /** What Bastion put before a message: it counts once the provider is sent it. */
  head(given: MemoryHeadObservation): void {
    const exposure = exposureOf(given);
    if (!given.midTurn) this.#head = exposure;
    else if (exposure) this.#call?.exposed.push(exposure);
  }

  /** The numbers of the call; `threadId` picks a thread when no turn was sent (a compaction). */
  end(threadId?: string | null): CallTraffic {
    const call = this.#call;
    this.#call = null;
    const thread = call?.threadId ?? threadId ?? null;
    return {
      threadId: thread,
      turnId: call?.turnId ?? null,
      bytes: call?.payload ? Buffer.byteLength(call.payload) : null,
      wireSha256: call?.payload ? createHash("sha256").update(call.payload).digest("hex") : null,
      usage: (thread && call?.usage.get(thread)) || null,
      failure: (thread && call?.failures.get(thread)) || null,
      compactions: (call?.compactions ?? [])
        .filter((compaction) => compaction.threadId === thread)
        .map(({ by, before, after }) => ({ by, before, after })),
      exposed: call?.exposed ?? [],
    };
  }

  /** How long Bastion took to answer a tool call, in milliseconds; null when it was not seen. */
  toolTime(turnId: string, callId: string): number | null {
    return this.#toolTimes.get(`${turnId}:${callId}`) ?? null;
  }

  get compacting(): boolean {
    return this.#asked.size > 0;
  }

  /** Settles once no compaction Bastion asked for is under way. */
  async compacted(): Promise<void> {
    while (this.compacting) {
      await new Promise<void>((resolve) => {
        this.#changed = resolve;
      });
    }
  }

  /** Bastion gave up on a compaction, or its provider is gone. */
  compactionOver(): void {
    this.#asked.clear();
    this.#changed();
  }

  readonly observe = (traffic: ProviderTraffic): void => {
    switch (traffic.kind) {
      case "sent":
        if (traffic.method === "turn/start" && this.#call && !this.#isOneShot(traffic.params)) {
          this.#call.payload = JSON.stringify(traffic.params);
          this.#call.threadId = getString(traffic.params, "threadId");
          if (this.#head) this.#call.exposed.push(this.#head);
        }
        if (traffic.method === "thread/compact/start") {
          const threadId = getString(traffic.params, "threadId");
          if (threadId && traffic.provider === "codex") this.#asked.add(threadId);
        }
        return;
      case "refused":
        if (traffic.method === "thread/compact/start") this.compactionOver();
        // It never got there, and may be sent again. One that only was not confirmed may have.
        if (
          traffic.method === "turn/start" &&
          this.#head &&
          !this.#isOneShot(traffic.params) &&
          !/timed out/.test(String(traffic.error))
        ) {
          this.#call?.exposed.pop();
        }
        return;
      case "answered":
        this.#answered(traffic);
        return;
      case "request":
        if (traffic.method === "item/tool/call") {
          const key = `${getString(traffic.params, "turnId")}:${getString(traffic.params, "callId")}`;
          this.#toolStarts.set(`${traffic.provider}:${traffic.id}`, {
            key,
            at: performance.now(),
          });
        }
        return;
      case "response": {
        const started = this.#toolStarts.get(`${traffic.provider}:${traffic.id}`);
        if (!started) return;
        this.#toolStarts.delete(`${traffic.provider}:${traffic.id}`);
        const ms = Math.round((performance.now() - started.at) * 10) / 10;
        this.#toolTimes.set(started.key, ms);
        return;
      }
      case "notification":
        this.#notified(traffic.method, traffic.params);
    }
  };

  #isOneShot(params: unknown): boolean {
    return this.#oneShots.has(getString(params, "threadId") ?? "");
  }

  #answered({ provider, method, params, result }: ProviderTraffic & { kind: "answered" }): void {
    if (method === "turn/start" && this.#call && !this.#isOneShot(params)) {
      this.#call.turnId = getString(getRecord(result, "turn"), "id");
    }
    if (method === "thread/fork") {
      // A copy starts from what its source had used: none of that is the copy's.
      const source = this.#threads.get(getString(params, "threadId") ?? "");
      const threadId = getString(getRecord(result, "thread"), "id");
      if (threadId) this.#newThread(threadId);
      if (source && threadId) {
        this.#threads.set(threadId, source);
        this.#call?.before.set(threadId, source.total);
      }
    }
    if (method === "thread/start") {
      const threadId = getString(getRecord(result, "thread"), "id");
      if (!threadId) return;
      this.#newThread(threadId);
      if (isRecord(params) && params.ephemeral === true) {
        if (isMemoryWork(params.developerInstructions)) this.#oneShots.add(threadId);
        return;
      }
      const known = this.created.get(provider) ?? new Set<string>();
      this.created.set(provider, known.add(threadId));
    }
  }

  /**
   * Nothing known of an older thread is this one's. The fake Codex gives the ids of the threads it
   * did not keep, such as those of upkeep, once more after a restart; a real one never does.
   */
  #newThread(threadId: string): void {
    this.#oneShots.delete(threadId);
    this.#threads.delete(threadId);
    this.#call?.before.delete(threadId);
  }

  #notified(method: string, params: unknown): void {
    const threadId = getString(params, "threadId");
    if (!threadId) return;
    const turnId = getString(params, "turnId") ?? getString(getRecord(params, "turn"), "id");
    // The fake Codex gives the id of a turn it did not keep once more, as with threads.
    if (turnId && method === "turn/started") this.#pastTurns.delete(turnId);
    if (turnId && !this.#pastTurns.has(turnId)) this.#turns.add(turnId);
    const item = getRecord(params, "item");
    this.#failed(threadId, turnId, method, params);
    if (method === "thread/tokenUsage/updated") {
      this.#used(threadId, turnId, getRecord(params, "tokenUsage"));
    } else if (item?.type === "contextCompaction") {
      const compactions = this.#call?.compactions ?? [];
      let compaction = compactions.find((entry) => entry.threadId === threadId && entry.open);
      if (!compaction) {
        compaction = {
          threadId,
          open: true,
          by: this.#asked.has(threadId) ? "request" : "provider",
          before: this.#threads.get(threadId)?.context ?? null,
          // Told by a usage report with no tokens in or out: see #used.
          after: null,
        };
        compactions.push(compaction);
      }
      if (method === "item/completed") compaction.open = false;
    } else if (method === "turn/completed" && this.#asked.has(threadId)) {
      // Bastion starts no turn while it waits for a compaction: this one was the compaction's.
      this.#asked.delete(threadId);
      this.#changed();
    }
  }

  /** Keeps what the provider said of a failure it does not try again. */
  #failed(threadId: string, turnId: string | null, method: string, params: unknown): void {
    if (!this.#call || (turnId && this.#pastTurns.has(turnId))) return;
    const told =
      method === "turn/completed"
        ? getRecord(getRecord(params, "turn"), "error")
        : method === "error" && !(isRecord(params) && params.willRetry === true)
          ? getRecord(params, "error")
          : null;
    const message = getString(told, "message");
    if (message) this.#call.failures.set(threadId, message);
  }

  #used(threadId: string, turnId: string | null, usage: Record<string, unknown> | null): void {
    if (!usage) return;
    const total = counts(usage.total);
    const last = counts(usage.last);
    const told = getRecord(usage, "last")?.totalTokens;
    const context = typeof told === "number" ? told : null;
    const call = this.#call;
    const compaction = call?.compactions.findLast((entry) => entry.threadId === threadId);
    // The last one stands: a provider may tell the size it had before it says what is left.
    if (compaction && last.inputTokens === 0) compaction.after = context;
    const known = this.#threads.get(threadId);
    this.#threads.set(threadId, { total, context });
    // Told again for a turn that is over, as when a thread is resumed: nothing was used.
    if (!call || (turnId && this.#pastTurns.has(turnId))) {
      call?.before.set(threadId, total);
      return;
    }
    let before = call.before.get(threadId);
    if (!before || (before.inputTokens ?? 0) > (total.inputTokens ?? 0)) {
      // A thread not seen before: what it had used is what is not of this first request.
      before = minus(total, last);
      call.before.set(threadId, before);
    }
    const same = known !== undefined && NAMES.every((name) => known.total[name] === total[name]);
    const kind =
      same && (last.inputTokens || known.context === context)
        ? "repeat"
        : last.inputTokens
          ? "request"
          : "context";
    const updates = call.updates.get(threadId) ?? [];
    call.updates.set(threadId, updates);
    updates.push({
      turnId,
      kind,
      compaction: kind === "context" || this.#asked.has(threadId) || compaction?.open === true,
      contextTokens: context,
      last,
    });
    // A provider tells the numbers before a request that then fails: this call used none of them.
    if (updates.every((update) => update.kind === "repeat")) return;
    const window = usage.modelContextWindow;
    call.usage.set(threadId, {
      updates,
      cumulative: total,
      last: last.inputTokens ? last : (call.usage.get(threadId)?.last ?? last),
      delta: minus(total, before),
      window: typeof window === "number" ? window : null,
    });
  }
}
