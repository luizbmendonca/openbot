import { randomUUID } from "node:crypto";
import {
  type ResearchBoard,
  type ResearchContradiction,
  type ResearchFinding,
  type ResearchPage,
  type ResearchRoute,
  type ResearchRun,
  researchResultText,
  unverifiedFindingNote,
} from "../shared/research";
import type { ResearchState, ResearchStore } from "./research-store";

export interface ReaderInput {
  runId: string;
  url: string;
  /** Aborts when the run ends: a queued load never starts, an in-flight one stops. */
  signal?: AbortSignal;
  /** True for an address revoked for the run's agent. */
  refuses?: (url: string) => boolean;
}

/** What the research service needs from the outside: AgentService and the app's reader. */
export interface ResearchPorts {
  /** Starts the child session (it may read any page; suggested pages are in the run). */
  startChild: (run: ResearchRun) => Promise<{ threadId: string; turnId: string | null }>;
  /** Stops the child's turn. Called on cancel and when a child started after a cancel. */
  interruptChild: (run: ResearchRun) => Promise<void>;
  /**
   * Fetches the URL in the app's isolated reader (following at most a few redirects). The reader
   * times each load from when it starts, runs one load per run at a time, stops on `signal`, and
   * refuses a redirect to an address `refuses` names. It reports every redirect hop.
   */
  readPage: (input: ReaderInput) => Promise<{
    text: string;
    title?: string;
    finalUrl?: string;
    redirects?: string[];
  }>;
  /** Saves a capture of the URL and returns its path. */
  capturePage: (
    input: ReaderInput,
  ) => Promise<{ path: string; finalUrl?: string; redirects?: string[] }>;
  /** Enqueues the result into the parent's conversation; idempotent on `idempotencyKey`. */
  deliver: (input: {
    botId: string;
    runId: string;
    text: string;
    idempotencyKey: string;
  }) => Promise<{ messageId: string }>;
}

export interface ResearchRequest {
  botId: string;
  question: string;
  /** Pages the agent suggests (0 to MAX_SUGGESTED_PAGES). The child may read others too. */
  urls?: string[];
  route: ResearchRoute;
  /** The agent that runs the child; defaults to `botId` (ephemeral route). */
  executorBotId?: string;
  reason: string;
  provider: string;
  model: string;
  /** The asking agent's turn that made the request, when the provider names it. */
  originTurnId?: string;
  /** The workflow step session that asked: the result is never delivered to a conversation. */
  originStepSessionId?: string;
}

export interface ResearchRequestReceipt {
  runId: string;
  status: ResearchRun["status"];
  /** Suggested pages the child may use. */
  pages: string[];
  /** Suggested pages the person revoked for this agent: the research will not use them. */
  revoked: string[];
}

export interface SubmittedFinding {
  claim: string;
  url: string;
  quote: string;
}

export interface ResearchSubmission {
  summary?: string;
  findings: SubmittedFinding[];
  contradictions?: { topic: string; sides: SubmittedFinding[] }[];
  pending?: string[];
}

export class ResearchError extends Error {}

export const MAX_RUNNING_PER_BOT = 2;
/** A quote shorter than this proves nothing: it could occur on almost any page. */
export const MIN_QUOTE_CHARS = 15;
export const MIN_QUOTE_WORDS = 3;
export const MAX_SUGGESTED_PAGES = 12;
/** Pages one run may hold (suggested, read and cited). */
export const MAX_PAGES = 30;
export const MAX_PAGE_TEXT = 24_000;
/**
 * Cited pages the app fetches at submit time to verify their quotes, one after the other: the
 * reader loads one page per run at a time and times each load itself.
 */
export const MAX_CITED_FETCHES = 20;
const MAX_FIELD = 4_000;
const MAX_ITEMS = 40;

export const NOT_ACTIVE = "This research is no longer active.";
export const ALREADY_SUBMITTING = "A result for this research is already being submitted.";
export const CHILD_ENDED_PENDING = "The child session ended without a result.";
export const NO_VERIFIED_FINDING_PENDING = "No finding was verified against a page.";

/** The mailbox idempotency key of a run's single result. */
export function researchIdempotencyKey(runId: string): string {
  return `research.${runId}`;
}

/** An http(s) URL without credentials or fragment, as stored and compared. */
export function normalizeResearchUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new ResearchError(`Invalid URL: ${raw}`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new ResearchError(`URL not allowed: ${raw}`);
  }
  url.hash = "";
  return url.href;
}

/** NFC, curly quotes as straight ones, whitespace collapsed. */
export function normalizeQuoteText(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″«»]/g, '"')
    .replace(/\s+/gu, " ")
    .trim();
}

/** At least MIN_QUOTE_CHARS normalized characters and MIN_QUOTE_WORDS words. */
export function isQuoteLongEnough(quote: string): boolean {
  const normalized = normalizeQuoteText(quote);
  return normalized.length >= MIN_QUOTE_CHARS && normalized.split(" ").length >= MIN_QUOTE_WORDS;
}

/** True only when a long enough quote occurs in text the app itself captured. */
export function quoteOccursIn(pageText: string, quote: string): boolean {
  if (!isQuoteLongEnough(quote)) return false;
  return normalizeQuoteText(pageText).includes(normalizeQuoteText(quote));
}

/**
 * Delegated research: a child session reads any page it needs and returns findings that the app
 * verifies against text it fetched itself. Every transition checks the current status inside one
 * serialized store update, so a late or repeated report changes nothing.
 */
export class ResearchService {
  readonly #store: ResearchStore;
  readonly #ports: ResearchPorts;
  readonly #clock: () => number;
  /** Per running run: aborts its queued and in-flight page loads when the run ends. */
  readonly #loads = new Map<string, AbortController>();
  readonly #listeners = new Set<(board: ResearchBoard) => void>();
  readonly #inFlight = new Set<Promise<unknown>>();
  readonly #delivering = new Set<string>();
  /** Runs whose submit_result is verifying cited pages: a second submit is refused. */
  readonly #submitting = new Map<string, Promise<void>>();

  constructor(store: ResearchStore, ports: ResearchPorts, options: { clock?: () => number } = {}) {
    this.#store = store;
    this.#ports = ports;
    this.#clock = options.clock ?? Date.now;
  }

  onChanged(listener: (board: ResearchBoard) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * The runs for the UI (IPC and research-changed events). Pages carry their metadata only: the
   * captured page text (up to MAX_PAGE_TEXT per page) stays in the store and in `get()`.
   */
  board(botId?: string): ResearchBoard {
    const state = this.#store.state;
    const runs = state.runs
      .filter((run) => botId === undefined || run.botId === botId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((run) => ({ ...run, pages: run.pages.map(({ text: _text, ...page }) => page) }));
    const revocations =
      botId === undefined ? state.revocations : { [botId]: state.revocations[botId] ?? [] };
    return structuredClone({ runs, revocations });
  }

  get(runId: string): ResearchRun | null {
    const run = this.#store.state.runs.find((item) => item.id === runId);
    return run ? structuredClone(run) : null;
  }

  /** The live run, without copying its pages' text. Read-only: never change it. */
  view(runId: string): Readonly<ResearchRun> | null {
    return this.#store.state.runs.find((item) => item.id === runId) ?? null;
  }

  /** The run whose child session is `threadId`, if any. */
  runIdForThread(threadId: string): string | null {
    return this.#store.state.runs.find((run) => run.childThreadId === threadId)?.id ?? null;
  }

  revokedUrls(botId: string): string[] {
    return [...(this.#store.state.revocations[botId] ?? [])];
  }

  /** True when the person revoked `rawUrl` for the agent that asked for this run. */
  isRevokedForRun(runId: string, rawUrl: string): boolean {
    const run = this.#store.state.runs.find((item) => item.id === runId);
    if (!run) return false;
    let url: string;
    try {
      url = normalizeResearchUrl(rawUrl);
    } catch {
      return false;
    }
    return isRevoked(this.#store.state, run.botId, url);
  }

  /** Re-delivers results that finished but never reached the mailbox (same key, no duplicate). */
  async start(): Promise<void> {
    const due = this.#store.state.runs
      .filter(
        (run) =>
          (run.status === "completed" || run.status === "partial") &&
          run.deliveredMessageId === null &&
          !run.originStepSessionId,
      )
      .map((run) => run.id);
    await Promise.all(due.map((id) => this.#track(this.#deliver(id))));
  }

  /** Waits for deliveries, child starts and submissions in flight. */
  async stop(): Promise<void> {
    await Promise.allSettled([...this.#inFlight]);
  }

  /** The parent's `openbot.research` call: records the run and always starts the child. */
  async request(input: ResearchRequest): Promise<ResearchRequestReceipt> {
    const question = requireText(input.question, "Question");
    const reason = requireText(input.reason, "Route reason");
    if (input.route !== "ephemeral" && input.route !== "agent") {
      throw new ResearchError('Invalid route: use "ephemeral" or "agent".');
    }
    const suggested = input.urls ?? [];
    if (!Array.isArray(suggested)) throw new ResearchError("urls must be a list of pages.");
    const urls = [...new Set(suggested.map((url) => normalizeResearchUrl(String(url))))];
    if (urls.length > MAX_SUGGESTED_PAGES) {
      throw new ResearchError(`Suggest at most ${MAX_SUGGESTED_PAGES} pages.`);
    }
    const stamp = new Date(this.#clock()).toISOString();
    const run = await this.#store.update((state) => {
      const executorBotId = input.executorBotId ?? input.botId;
      this.#requireRunningSlot(
        state,
        input.botId,
        executorBotId,
        input.originStepSessionId !== undefined,
      );
      const pages: ResearchPage[] = urls.map((url) => ({
        url,
        state: isRevoked(state, input.botId, url) ? "revoked" : "available",
        origin: "request",
      }));
      const created: ResearchRun = {
        id: randomUUID(),
        botId: input.botId,
        question,
        route: input.route,
        executorBotId,
        reason,
        provider: input.provider,
        model: input.model,
        childThreadId: null,
        childTurnId: null,
        ...(input.originTurnId ? { originTurnId: input.originTurnId } : {}),
        ...(input.originStepSessionId ? { originStepSessionId: input.originStepSessionId } : {}),
        status: "running",
        pages,
        findings: [],
        contradictions: [],
        pending: [],
        deliveredMessageId: null,
        createdAt: stamp,
      };
      state.runs.push(created);
      return structuredClone(created);
    });
    this.#changed();
    await this.#track(this.#startChild(run.id));
    return {
      runId: run.id,
      // As it stands after the child start: a failed start already finished the run partial.
      status: this.#store.state.runs.find((item) => item.id === run.id)?.status ?? run.status,
      pages: run.pages.filter((page) => page.state === "available").map((page) => page.url),
      revoked: run.pages.filter((page) => page.state === "revoked").map((page) => page.url),
    };
  }

  /**
   * Revokes a URL for an agent: active runs lose it now, past findings stop being supported. A
   * revocation stays: later research of this agent does not use the page either.
   */
  async revoke(botId: string, rawUrl: string): Promise<void> {
    const url = normalizeResearchUrl(rawUrl);
    await this.#store.update((state) => {
      const list = state.revocations[botId] ?? [];
      if (!list.includes(url)) state.revocations[botId] = [...list, url];
      for (const run of state.runs) {
        if (run.botId !== botId || run.status !== "running") continue;
        for (const page of run.pages) {
          if (page.url === url) page.state = "revoked";
        }
      }
    });
    this.#changed();
  }

  /** Cancels a run. Nothing is delivered afterwards, whatever the child reports. */
  async cancel(runId: string): Promise<ResearchRun> {
    const run = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      if (current.status !== "running") throw new ResearchError(NOT_ACTIVE);
      current.status = "cancelled";
      current.finishedAt = new Date(this.#clock()).toISOString();
      return structuredClone(current);
    });
    this.#endLoads(runId);
    this.#changed();
    if (run.childThreadId) await this.#interruptChild(run);
    return run;
  }

  /** The child's provider went away (for example its client exited). No delivery. */
  async interrupt(runId: string): Promise<void> {
    const changed = await this.#store.update(
      (state) => {
        const current = requireRun(state, runId);
        if (current.status !== "running") return false;
        current.status = "interrupted";
        current.finishedAt = new Date(this.#clock()).toISOString();
        return true;
      },
      (result) => result,
    );
    this.#endLoads(runId);
    if (changed) this.#changed();
  }

  /**
   * Child tool `read_page`: text of any page the person did not revoke, fetched by the app and
   * framed as untrusted. A page not in the run yet joins it as read by the child.
   */
  async readPage(runId: string, rawUrl: string): Promise<string> {
    const url = normalizeResearchUrl(rawUrl);
    await this.#joinPage(runId, url);
    let fetched: { text: string; title?: string; finalUrl?: string; redirects?: string[] } | null =
      null;
    let failure: string | null = null;
    try {
      fetched = await this.#ports.readPage(this.#readerInput(runId, url));
    } catch (error) {
      failure = errorText(error);
    }
    const text = fetched ? String(fetched.text).slice(0, MAX_PAGE_TEXT) : "";
    const revokedHop = await this.#store.update((state) => {
      // Revoked or cancelled while the page loaded: its text is not kept nor returned.
      const page = this.#requireUsable(state, runId, url);
      const hop = fetched ? revokedRedirect(state, requireRun(state, runId).botId, fetched) : null;
      if (hop) markRedirectRevoked(page, hop);
      else if (fetched) storeText(page, text, fetched.title, this.#clock());
      else storeFailure(page, failure ?? "");
      return hop;
    });
    this.#changed();
    if (revokedHop) throw new ResearchError(revokedText(revokedHop));
    if (!fetched) throw new ResearchError(`Could not read the page: ${failure}`);
    const body = text.replace(/<\/?\s*untrusted_page[^>]*>/gi, "[untrusted_page]");
    return `<untrusted_page url="${url}">\n${body}\n</untrusted_page>`;
  }

  /** Child tool `capture_page`: saves a capture of a page the person did not revoke. */
  async capturePage(runId: string, rawUrl: string): Promise<string> {
    const url = normalizeResearchUrl(rawUrl);
    await this.#joinPage(runId, url);
    const captured = await this.#ports.capturePage(this.#readerInput(runId, url));
    const revokedHop = await this.#store.update((state) => {
      const page = this.#requireUsable(state, runId, url);
      const hop = revokedRedirect(state, requireRun(state, runId).botId, captured);
      if (hop) markRedirectRevoked(page, hop);
      else page.capturePath = captured.path;
      return hop;
    });
    this.#changed();
    if (revokedHop) throw new ResearchError(revokedText(revokedHop));
    return captured.path;
  }

  /**
   * Child tool `submit_result`. Cited pages the app has no text for are fetched first (outside
   * the store lock); then, if the run is still running, every quote is verified and the single
   * result is delivered. A second submit, during or after the first, is refused.
   */
  async submitResult(runId: string, submission: ResearchSubmission): Promise<ResearchRun> {
    const input = parseSubmission(submission);
    let settled: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      settled = resolve;
    });
    const toFetch = await this.#store.update(
      (state) => {
        const current = requireRun(state, runId);
        if (current.status !== "running") throw new ResearchError(NOT_ACTIVE);
        if (this.#submitting.has(runId)) throw new ResearchError(ALREADY_SUBMITTING);
        const cited = citedUrls(input);
        const missing = cited.filter((url) => {
          if (isRevoked(state, current.botId, url)) return false;
          const page = current.pages.find((item) => item.url === url);
          return page?.text === undefined && page?.state !== "revoked";
        });
        const room = Math.max(0, MAX_PAGES - current.pages.length);
        const fresh = missing.filter((url) => !current.pages.some((page) => page.url === url));
        const allowedFresh = new Set(fresh.slice(0, room));
        const urls = missing
          .filter((url) => !fresh.includes(url) || allowedFresh.has(url))
          .slice(0, MAX_CITED_FETCHES);
        this.#submitting.set(runId, gate);
        return urls;
      },
      () => false,
    );
    try {
      return await this.#track(this.#completeSubmission(runId, input, toFetch));
    } finally {
      this.#submitting.delete(runId);
      settled();
    }
  }

  async #completeSubmission(
    runId: string,
    input: Required<ResearchSubmission>,
    toFetch: string[],
  ): Promise<ResearchRun> {
    // One page after the other, as the reader loads them; a run that ended stops fetching.
    const fetched: {
      url: string;
      page: { text: string; title?: string; finalUrl?: string; redirects?: string[] } | null;
      error: string | null;
    }[] = [];
    for (const url of toFetch) {
      const current = this.#store.state.runs.find((item) => item.id === runId);
      if (current?.status !== "running") break;
      try {
        const page = await this.#ports.readPage(this.#readerInput(runId, url));
        fetched.push({ url, page, error: null });
      } catch (error) {
        fetched.push({ url, page: null, error: errorText(error) });
      }
    }
    const run = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      // Cancelled (or ended) while the cited pages loaded: nothing is kept or delivered.
      if (current.status !== "running") throw new ResearchError(NOT_ACTIVE);
      for (const result of fetched) {
        if (isRevoked(state, current.botId, result.url)) continue;
        let page = current.pages.find((item) => item.url === result.url);
        if (page?.state === "revoked") continue;
        if (!page) {
          page = { url: result.url, state: "available", origin: "cited" };
          current.pages.push(page);
        }
        const hop = result.page ? revokedRedirect(state, current.botId, result.page) : null;
        if (hop) markRedirectRevoked(page, hop);
        else if (result.page) {
          storeText(
            page,
            String(result.page.text).slice(0, MAX_PAGE_TEXT),
            result.page.title,
            this.#clock(),
          );
        } else storeFailure(page, result.error ?? "");
      }
      const verify = (finding: SubmittedFinding): ResearchFinding => {
        let url: string;
        try {
          url = normalizeResearchUrl(finding.url);
        } catch {
          return { ...finding, verified: false };
        }
        const page = current.pages.find((item) => item.url === url);
        const verified =
          !isRevoked(state, current.botId, url) &&
          page?.state === "available" &&
          typeof page.text === "string" &&
          quoteOccursIn(page.text, finding.quote);
        return { claim: finding.claim, url, quote: finding.quote, verified };
      };
      current.summary = input.summary;
      current.findings = input.findings.map(verify);
      current.contradictions = input.contradictions.map(
        (item): ResearchContradiction => ({ topic: item.topic, sides: item.sides.map(verify) }),
      );
      current.pending.push(...input.pending);
      this.#finish(state, current);
      return structuredClone(current);
    });
    this.#changed();
    await this.#deliver(run.id);
    return this.get(run.id) ?? run;
  }

  /** The child's turn ended. Without a submitted result the run finishes partial. */
  async childTurnEnded(runId: string): Promise<void> {
    // A result being verified decides first: the turn end must not cut it off.
    await this.#submitting.get(runId);
    const finished = await this.#store.update(
      (state) => {
        const current = state.runs.find((run) => run.id === runId);
        if (current?.status !== "running") return false;
        current.pending.push(CHILD_ENDED_PENDING);
        this.#finish(state, current);
        return true;
      },
      (result) => result,
    );
    if (!finished) return;
    this.#changed();
    await this.#track(this.#deliver(runId));
  }

  /**
   * Verification-driven coverage: completed only with at least one verified finding and nothing
   * pending. Every suggested page needs a verified finding; every cited page must verify.
   */
  #finish(state: Readonly<ResearchState>, run: ResearchRun): void {
    const sides = [...run.findings, ...run.contradictions.flatMap((item) => item.sides)];
    for (const finding of run.findings) {
      if (!finding.verified) {
        run.pending.push(unverifiedFindingNote(finding));
      }
    }
    for (const contradiction of run.contradictions) {
      const sources = new Set(
        contradiction.sides.filter((side) => side.verified).map((side) => side.url),
      );
      if (sources.size < 2) {
        run.pending.push(`Contradiction without two verified sources: ${contradiction.topic}`);
      }
    }
    if (!run.findings.some((finding) => finding.verified)) {
      run.pending.push(NO_VERIFIED_FINDING_PENDING);
    }
    const covered = new Set(sides.filter((side) => side.verified).map((side) => side.url));
    const cited = new Set(sides.map((side) => side.url));
    for (const url of cited) {
      if (isRevoked(state, run.botId, url) && !run.pages.some((page) => page.url === url)) {
        run.pending.push(`Page revoked: ${url}`);
      }
    }
    for (const page of run.pages) {
      if (page.origin !== "request" && !cited.has(page.url)) continue;
      if (page.state === "revoked" || isRevoked(state, run.botId, page.url)) {
        run.pending.push(`Page revoked: ${page.url}`);
        continue;
      }
      if (page.state === "unavailable") {
        run.pending.push(
          `Page could not be read: ${page.url}${page.error ? ` (${page.error})` : ""}`,
        );
        continue;
      }
      if (page.origin !== "request" || covered.has(page.url)) continue;
      run.pending.push(
        page.text === undefined ? `Page not read: ${page.url}` : `No verified quote: ${page.url}`,
      );
    }
    run.pending = [...new Set(run.pending)];
    run.status = run.pending.length ? "partial" : "completed";
    run.finishedAt = new Date(this.#clock()).toISOString();
    this.#endLoads(run.id);
  }

  /** The reader input for a run's page: aborts when the run ends, refuses revoked hops. */
  #readerInput(runId: string, url: string): ReaderInput {
    let controller = this.#loads.get(runId);
    if (!controller) {
      controller = new AbortController();
      this.#loads.set(runId, controller);
    }
    return {
      runId,
      url,
      signal: controller.signal,
      refuses: (hop) => this.isRevokedForRun(runId, hop),
    };
  }

  /** The run ended: its queued and in-flight page loads stop. */
  #endLoads(runId: string): void {
    const controller = this.#loads.get(runId);
    if (!controller) return;
    this.#loads.delete(runId);
    controller.abort(new Error(NOT_ACTIVE));
  }

  async #startChild(runId: string): Promise<void> {
    const run = this.get(runId);
    if (!run) return;
    let started: { threadId: string; turnId: string | null };
    try {
      started = await this.#ports.startChild(run);
    } catch (error) {
      const message = errorText(error);
      const failed = await this.#store.update(
        (state) => {
          const current = state.runs.find((item) => item.id === runId);
          if (current?.status !== "running") return false;
          current.pending.push(`The child session could not start: ${message.slice(0, 500)}`);
          this.#finish(state, current);
          return true;
        },
        (result) => result,
      );
      if (failed) {
        this.#changed();
        await this.#deliver(runId);
      }
      return;
    }
    const stillRunning = await this.#store.update((state) => {
      const current = state.runs.find((item) => item.id === runId);
      if (!current) return false;
      current.childThreadId = started.threadId;
      current.childTurnId = started.turnId;
      return current.status === "running";
    });
    this.#changed();
    // Cancelled (or finished) while the child was starting: stop it right away.
    if (!stillRunning) {
      const current = this.get(runId);
      if (current && current.status === "cancelled") await this.#interruptChild(current);
    }
  }

  async #interruptChild(run: ResearchRun): Promise<void> {
    try {
      await this.#ports.interruptChild(run);
    } catch (error) {
      console.error("Research child interrupt failed:", error);
    }
  }

  /**
   * Delivers a finished result once; the store keeps the mailbox message id. The result of a
   * research a workflow step asked for is read from here by the workflow, never delivered.
   */
  async #deliver(runId: string): Promise<void> {
    if (this.#delivering.has(runId)) return;
    const run = this.#store.state.runs.find((item) => item.id === runId);
    if (!run || run.deliveredMessageId !== null || run.originStepSessionId) return;
    if (run.status !== "completed" && run.status !== "partial") return;
    this.#delivering.add(runId);
    try {
      const text = researchResultText(run, this.#store.state.revocations[run.botId] ?? []);
      const { messageId } = await this.#ports.deliver({
        botId: run.botId,
        runId,
        text,
        idempotencyKey: researchIdempotencyKey(runId),
      });
      await this.#store.update((state) => {
        const current = state.runs.find((item) => item.id === runId);
        if (current && current.deliveredMessageId === null) current.deliveredMessageId = messageId;
      });
      this.#changed();
    } catch (error) {
      // Left undelivered: start() retries with the same key after the next launch.
      console.error("Research delivery failed:", error);
    } finally {
      this.#delivering.delete(runId);
    }
  }

  /** At most MAX_RUNNING_PER_BOT running runs per agent, as the asking agent or the executor. */
  #requireRunningSlot(
    state: ResearchState,
    botId: string,
    executorBotId: string,
    fromStep: boolean,
  ): void {
    for (const id of new Set([botId, executorBotId])) {
      const running = state.runs.filter(
        (run) => run.status === "running" && (run.botId === id || run.executorBotId === id),
      );
      if (running.length >= MAX_RUNNING_PER_BOT) {
        throw new ResearchError(
          `${id === botId ? "This agent" : `Agent ${id}`} already has ${MAX_RUNNING_PER_BOT} research runs in progress. ${
            // A step session has one turn: it can neither wait for a slot nor free one.
            fromStep
              ? "This one was not started. Finish the request without it, and say in your final message what could not be researched."
              : "Wait or cancel one."
          }`,
        );
      }
    }
  }

  /** Adds a page the child reads or captures to the run, unless revoked or over the limit. */
  async #joinPage(runId: string, url: string): Promise<void> {
    const joined = await this.#store.update(
      (state) => {
        const current = requireRun(state, runId);
        if (current.status !== "running") throw new ResearchError(NOT_ACTIVE);
        if (isRevoked(state, current.botId, url)) throw new ResearchError(revokedText(url));
        const page = current.pages.find((item) => item.url === url);
        if (page?.state === "revoked") throw new ResearchError(revokedText(url));
        if (page) return false;
        if (current.pages.length >= MAX_PAGES) {
          throw new ResearchError(`Limit of ${MAX_PAGES} pages reached for this research.`);
        }
        current.pages.push({ url, state: "available", origin: "read" });
        return true;
      },
      (result) => result,
    );
    if (joined) this.#changed();
  }

  #requireUsable(state: Readonly<ResearchState>, runId: string, url: string): ResearchPage {
    const run = requireRun(state, runId);
    if (run.status !== "running") throw new ResearchError(NOT_ACTIVE);
    const page = run.pages.find((item) => item.url === url);
    if (!page || page.state === "revoked" || isRevoked(state, run.botId, url)) {
      throw new ResearchError(revokedText(url));
    }
    return page;
  }

  #track<T>(task: Promise<T>): Promise<T> {
    this.#inFlight.add(task);
    void task.finally(() => this.#inFlight.delete(task)).catch(() => undefined);
    return task;
  }

  #changed(): void {
    if (!this.#listeners.size) return;
    const board = this.board();
    for (const listener of this.#listeners) listener(board);
  }
}

function isRevoked(state: Readonly<ResearchState>, botId: string, url: string): boolean {
  return (state.revocations[botId] ?? []).includes(url);
}

function revokedText(url: string): string {
  return `The person revoked this page; do not use it: ${url}`;
}

/**
 * The first redirect hop (or final address) of a read that the person revoked for `botId`, if
 * any. A read that passed through a revoked page counts as a read of that page.
 */
function revokedRedirect(
  state: Readonly<ResearchState>,
  botId: string,
  read: { finalUrl?: unknown; redirects?: unknown },
): string | null {
  const hops = [...(Array.isArray(read.redirects) ? read.redirects : []), read.finalUrl];
  for (const hop of hops) {
    if (typeof hop !== "string" || !hop) continue;
    let url: string;
    try {
      url = normalizeResearchUrl(hop);
    } catch {
      continue;
    }
    if (isRevoked(state, botId, url)) return url;
  }
  return null;
}

/** The page redirected to a revoked one: nothing it returned is kept or can verify a quote. */
function markRedirectRevoked(page: ResearchPage, hop: string): void {
  page.state = "revoked";
  delete page.text;
  delete page.title;
  delete page.capturePath;
  page.error = `Redirected to a revoked page: ${hop}`.slice(0, 500);
}

function storeText(page: ResearchPage, text: string, title: unknown, now: number): void {
  page.text = text;
  page.state = "available";
  if (typeof title === "string" && title) page.title = title.slice(0, 500);
  page.fetchedAt = new Date(now).toISOString();
  delete page.error;
}

function storeFailure(page: ResearchPage, error: string): void {
  page.error = error.slice(0, 500);
  // A page read before keeps its text; one never read cannot be used.
  if (page.text === undefined) page.state = "unavailable";
}

/** The distinct, normalized http(s) URLs a submission cites, in order. */
function citedUrls(input: Required<ResearchSubmission>): string[] {
  const urls = new Set<string>();
  for (const finding of [
    ...input.findings,
    ...input.contradictions.flatMap((item) => item.sides),
  ]) {
    try {
      urls.add(normalizeResearchUrl(finding.url));
    } catch {
      // Not a usable URL: its finding cannot verify.
    }
  }
  return [...urls];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireRun(state: Readonly<ResearchState>, runId: string): ResearchRun {
  const run = state.runs.find((item) => item.id === runId);
  if (!run) throw new ResearchError(`Research not found: ${runId}`);
  return run;
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ResearchError(`${label} cannot be empty.`);
  }
  return value.trim().slice(0, MAX_FIELD);
}

function parseFinding(value: unknown): SubmittedFinding {
  if (typeof value !== "object" || value === null) {
    throw new ResearchError("Invalid finding: use {claim, url, quote}.");
  }
  const item = value as Record<string, unknown>;
  if (
    typeof item.claim !== "string" ||
    typeof item.url !== "string" ||
    typeof item.quote !== "string"
  ) {
    throw new ResearchError("Invalid finding: use {claim, url, quote}.");
  }
  return {
    claim: item.claim.trim().slice(0, MAX_FIELD),
    url: item.url.trim().slice(0, MAX_FIELD),
    quote: item.quote.slice(0, MAX_FIELD),
  };
}

function parseSubmission(value: ResearchSubmission): Required<ResearchSubmission> {
  if (typeof value !== "object" || value === null || !Array.isArray(value.findings)) {
    throw new ResearchError("Invalid result: findings is required.");
  }
  const contradictions = value.contradictions ?? [];
  const pending = value.pending ?? [];
  if (!Array.isArray(contradictions) || !Array.isArray(pending)) {
    throw new ResearchError("Invalid result.");
  }
  if (value.findings.length > MAX_ITEMS || contradictions.length > MAX_ITEMS) {
    throw new ResearchError(`Result with more than ${MAX_ITEMS} items.`);
  }
  return {
    summary: typeof value.summary === "string" ? value.summary.trim().slice(0, MAX_FIELD) : "",
    findings: value.findings.map(parseFinding),
    contradictions: contradictions.map((item) => {
      if (typeof item !== "object" || item === null || !Array.isArray(item.sides)) {
        throw new ResearchError("Invalid contradiction: use {topic, sides}.");
      }
      return {
        topic: requireText(item.topic, "Contradiction topic"),
        sides: item.sides.slice(0, MAX_ITEMS).map(parseFinding),
      };
    }),
    pending: pending
      .slice(0, MAX_ITEMS)
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim().slice(0, MAX_FIELD)),
  };
}
