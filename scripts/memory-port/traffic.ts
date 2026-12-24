import { createHash } from "node:crypto";
import type { ProviderTraffic } from "../../src/backend/agent-service";
import { getRecord, getString, isRecord } from "../../src/backend/protocol";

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
}

export interface Compaction {
  /** Who asked for it: a request of Bastion's (or of the script), or the provider by itself. */
  by: "request" | "provider";
  /** Tokens in the context before and after, when the provider told. */
  before: number | null;
  after: number | null;
}

/** What passed between Bastion and the provider during one call of the script. */
export interface CallTraffic {
  threadId: string | null;
  turnId: string | null;
  bytes: number | null;
  wireSha256: string | null;
  usage: CallUsage | null;
  compactions: Compaction[];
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
  /** `open`: the provider said that it began and not yet that it ended. */
  compactions: Array<Compaction & { threadId: string; open: boolean }>;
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
      compactions: [],
    };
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
      compactions: (call?.compactions ?? [])
        .filter((compaction) => compaction.threadId === thread)
        .map(({ by, before, after }) => ({ by, before, after })),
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
        if (traffic.method === "turn/start" && this.#call) {
          this.#call.payload = JSON.stringify(traffic.params);
          this.#call.threadId = getString(traffic.params, "threadId");
        }
        if (traffic.method === "thread/compact/start") {
          const threadId = getString(traffic.params, "threadId");
          if (threadId && traffic.provider === "codex") this.#asked.add(threadId);
        }
        return;
      case "refused":
        if (traffic.method === "thread/compact/start") this.compactionOver();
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

  #answered({ provider, method, params, result }: ProviderTraffic & { kind: "answered" }): void {
    if (method === "turn/start" && this.#call) {
      this.#call.turnId = getString(getRecord(result, "turn"), "id");
    }
    if (method === "thread/start" && !(isRecord(params) && params.ephemeral === true)) {
      const threadId = getString(getRecord(result, "thread"), "id");
      if (!threadId) return;
      const known = this.created.get(provider) ?? new Set<string>();
      this.created.set(provider, known.add(threadId));
    }
  }

  #notified(method: string, params: unknown): void {
    const threadId = getString(params, "threadId");
    if (!threadId) return;
    const turnId = getString(params, "turnId") ?? getString(getRecord(params, "turn"), "id");
    if (turnId && !this.#pastTurns.has(turnId)) this.#turns.add(turnId);
    const item = getRecord(params, "item");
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

  #used(threadId: string, turnId: string | null, usage: Record<string, unknown> | null): void {
    if (!usage) return;
    const total = counts(usage.total);
    const last = counts(usage.last);
    const told = getRecord(usage, "last")?.totalTokens;
    const context = typeof told === "number" ? told : null;
    const call = this.#call;
    const compaction = call?.compactions.findLast((entry) => entry.threadId === threadId);
    if (compaction && last.inputTokens === 0) compaction.after ??= context;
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
    const window = usage.modelContextWindow;
    call.usage.set(threadId, {
      cumulative: total,
      last: last.inputTokens ? last : (call.usage.get(threadId)?.last ?? last),
      delta: minus(total, before),
      window: typeof window === "number" ? window : null,
    });
  }
}
