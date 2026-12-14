import { randomUUID } from "node:crypto";
import {
  type ResearchBoard,
  type ResearchContradiction,
  type ResearchFinding,
  type ResearchPage,
  type ResearchRoute,
  type ResearchRun,
  type ResearchTranscriptEntry,
  researchResultText,
} from "../shared/research";
import type { ResearchState, ResearchStore } from "./research-store";

/** What the research service needs from the outside. S2 wires these to AgentService. */
export interface ResearchPorts {
  /** Texts of person-sent messages addressed to this agent; URLs in them are authorized. */
  userTexts: (botId: string) => string[];
  /** Starts the child session with the run's authorized pages. */
  startChild: (run: ResearchRun) => Promise<{ threadId: string; turnId: string | null }>;
  /** Stops the child's turn. Called on cancel and when a child started after a cancel. */
  interruptChild: (run: ResearchRun) => Promise<void>;
  /** Fetches the exact URL in the app's isolated reader. */
  readPage: (input: { runId: string; url: string }) => Promise<{ text: string; title?: string }>;
  /** Saves a capture of the exact URL and returns its path. */
  capturePage: (input: { runId: string; url: string }) => Promise<{ path: string }>;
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
  urls: string[];
  route: ResearchRoute;
  /** The agent that runs the child; defaults to `botId` (ephemeral route). */
  executorBotId?: string;
  reason: string;
  provider: string;
  model: string;
}

export interface ResearchRequestReceipt {
  runId: string;
  status: ResearchRun["status"];
  authorized: string[];
  awaitingApproval: string[];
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
export const MAX_PAGES = 12;
export const MAX_PAGE_TEXT = 24_000;
export const MAX_TRANSCRIPT = 200;
const MAX_TRANSCRIPT_TEXT = 4_000;
const MAX_FIELD = 4_000;
const MAX_ITEMS = 40;

export const NOT_ACTIVE = "A pesquisa não está mais ativa.";
export const CHILD_ENDED_PENDING = "sessão filha terminou sem resultado";
export const NO_PAGES_PENDING = "Nenhuma página foi autorizada.";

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
    throw new ResearchError(`URL inválida: ${raw}`);
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
    throw new ResearchError(`URL não permitida: ${raw}`);
  }
  url.hash = "";
  return url.href;
}

/** The normalized URLs written in a text. Trailing sentence punctuation is not part of a URL. */
export function urlsInText(text: string): Set<string> {
  const found = new Set<string>();
  for (const match of text.matchAll(/https?:\/\/[^\s<>"'“”‘’()[\]{}]+/gi)) {
    const candidate = match[0].replace(/[.,;:!?]+$/u, "");
    try {
      found.add(normalizeResearchUrl(candidate));
    } catch {
      // Not a usable URL; it authorizes nothing.
    }
  }
  return found;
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

/** True only when the quote occurs in text the app itself captured. */
export function quoteOccursIn(pageText: string, quote: string): boolean {
  const needle = normalizeQuoteText(quote);
  return needle.length > 0 && normalizeQuoteText(pageText).includes(needle);
}

/**
 * Delegated research: a child session reads only authorized pages and returns findings that the
 * app verifies against the text it captured itself. Every transition checks the current status
 * inside one serialized store update, so a late or repeated report changes nothing.
 */
export class ResearchService {
  readonly #store: ResearchStore;
  readonly #ports: ResearchPorts;
  readonly #clock: () => number;
  readonly #listeners = new Set<(board: ResearchBoard) => void>();
  readonly #inFlight = new Set<Promise<unknown>>();
  readonly #delivering = new Set<string>();

  constructor(store: ResearchStore, ports: ResearchPorts, options: { clock?: () => number } = {}) {
    this.#store = store;
    this.#ports = ports;
    this.#clock = options.clock ?? Date.now;
  }

  onChanged(listener: (board: ResearchBoard) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  board(botId?: string): ResearchBoard {
    const state = this.#store.state;
    const runs = state.runs
      .filter((run) => botId === undefined || run.botId === botId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const revocations =
      botId === undefined ? state.revocations : { [botId]: state.revocations[botId] ?? [] };
    return structuredClone({ runs, revocations });
  }

  get(runId: string): ResearchRun | null {
    const run = this.#store.state.runs.find((item) => item.id === runId);
    return run ? structuredClone(run) : null;
  }

  /** True when `childThreadId` belongs to a research run (its events never reach the parent). */
  runIdForThread(threadId: string): string | null {
    return this.#store.state.runs.find((run) => run.childThreadId === threadId)?.id ?? null;
  }

  revokedUrls(botId: string): string[] {
    return [...(this.#store.state.revocations[botId] ?? [])];
  }

  /** Re-delivers results that finished but never reached the mailbox (same key, no duplicate). */
  async start(): Promise<void> {
    const due = this.#store.state.runs
      .filter(
        (run) =>
          (run.status === "completed" || run.status === "partial") &&
          run.deliveredMessageId === null,
      )
      .map((run) => run.id);
    await Promise.all(due.map((id) => this.#track(this.#deliver(id))));
  }

  /** Waits for deliveries and child starts in flight. */
  async stop(): Promise<void> {
    await Promise.allSettled([...this.#inFlight]);
  }

  /** The parent's `openbot.research` call. */
  async request(input: ResearchRequest): Promise<ResearchRequestReceipt> {
    const question = requireText(input.question, "Pergunta");
    const reason = requireText(input.reason, "Motivo da rota");
    if (input.route !== "ephemeral" && input.route !== "agent") {
      throw new ResearchError("Rota inválida: use ephemeral ou agent.");
    }
    if (!Array.isArray(input.urls) || input.urls.length === 0) {
      throw new ResearchError("Indique ao menos uma página para a pesquisa.");
    }
    const urls = [...new Set(input.urls.map((url) => normalizeResearchUrl(String(url))))];
    if (urls.length > MAX_PAGES) {
      throw new ResearchError(`Indique no máximo ${MAX_PAGES} páginas.`);
    }
    const allowed = this.#messageUrls(input.botId);
    const stamp = new Date(this.#clock()).toISOString();
    const run = await this.#store.update((state) => {
      const revoked = new Set(state.revocations[input.botId] ?? []);
      const pages: ResearchPage[] = urls.map((url) =>
        allowed.has(url) && !revoked.has(url)
          ? { url, state: "authorized", via: "message" }
          : { url, state: "pending_approval", via: "approval" },
      );
      const startsNow = pages.some((page) => page.state === "authorized");
      if (startsNow) this.#requireRunningSlot(state, input.botId);
      const created: ResearchRun = {
        id: randomUUID(),
        botId: input.botId,
        question,
        route: input.route,
        executorBotId: input.executorBotId ?? input.botId,
        reason,
        provider: input.provider,
        model: input.model,
        childThreadId: null,
        childTurnId: null,
        status: startsNow ? "running" : "awaiting_approval",
        pages,
        findings: [],
        contradictions: [],
        pending: [],
        transcript: [],
        deliveredMessageId: null,
        createdAt: stamp,
      };
      state.runs.push(created);
      return structuredClone(created);
    });
    this.#changed();
    if (run.status === "running") await this.#track(this.#startChild(run.id));
    return {
      runId: run.id,
      status: run.status,
      authorized: run.pages.filter((page) => page.state === "authorized").map((page) => page.url),
      awaitingApproval: run.pages
        .filter((page) => page.state === "pending_approval")
        .map((page) => page.url),
    };
  }

  /** The person approves a page. It clears a revocation of that URL for this agent. */
  async approve(runId: string, rawUrl: string): Promise<ResearchRun> {
    const url = normalizeResearchUrl(rawUrl);
    const { run, startsNow } = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      if (current.status !== "awaiting_approval" && current.status !== "running") {
        throw new ResearchError(NOT_ACTIVE);
      }
      const page = requirePage(current, url);
      if (page.state !== "pending_approval") {
        throw new ResearchError("Esta página não aguarda aprovação.");
      }
      const startsNow = current.status === "awaiting_approval";
      if (startsNow) this.#requireRunningSlot(state, current.botId);
      page.state = "authorized";
      page.via = "approval";
      const revoked = state.revocations[current.botId];
      if (revoked) {
        state.revocations[current.botId] = revoked.filter((item) => item !== url);
        if (!state.revocations[current.botId]?.length) delete state.revocations[current.botId];
      }
      if (startsNow) current.status = "running";
      return { run: structuredClone(current), startsNow };
    });
    this.#changed();
    if (startsNow) await this.#track(this.#startChild(run.id));
    return this.get(run.id) ?? run;
  }

  /** The person denies a page. A run left with nothing to read finishes partial. */
  async deny(runId: string, rawUrl: string): Promise<ResearchRun> {
    const url = normalizeResearchUrl(rawUrl);
    const run = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      if (current.status !== "awaiting_approval" && current.status !== "running") {
        throw new ResearchError(NOT_ACTIVE);
      }
      const page = requirePage(current, url);
      if (page.state !== "pending_approval") {
        throw new ResearchError("Esta página não aguarda aprovação.");
      }
      page.state = "denied";
      if (
        current.status === "awaiting_approval" &&
        !current.pages.some((item) => item.state === "pending_approval")
      ) {
        current.pending.push(NO_PAGES_PENDING);
        this.#finish(current);
      }
      return structuredClone(current);
    });
    this.#changed();
    if (run.status === "partial") await this.#track(this.#deliver(run.id));
    return this.get(run.id) ?? run;
  }

  /** Revokes a URL for an agent: active runs lose it now, past findings stop being supported. */
  async revoke(botId: string, rawUrl: string): Promise<void> {
    const url = normalizeResearchUrl(rawUrl);
    await this.#store.update((state) => {
      const list = state.revocations[botId] ?? [];
      if (!list.includes(url)) state.revocations[botId] = [...list, url];
      for (const run of state.runs) {
        if (run.botId !== botId) continue;
        if (run.status !== "running" && run.status !== "awaiting_approval") continue;
        for (const page of run.pages) {
          if (page.url === url && page.state === "authorized") page.state = "revoked";
        }
      }
    });
    this.#changed();
  }

  /** Cancels a run. Nothing is delivered afterwards, whatever the child reports. */
  async cancel(runId: string): Promise<ResearchRun> {
    const run = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      if (current.status !== "awaiting_approval" && current.status !== "running") {
        throw new ResearchError(NOT_ACTIVE);
      }
      current.status = "cancelled";
      current.finishedAt = new Date(this.#clock()).toISOString();
      return structuredClone(current);
    });
    this.#changed();
    if (run.childThreadId) await this.#interruptChild(run);
    return run;
  }

  /** The child's provider went away (for example its client exited). No delivery. */
  async interrupt(runId: string): Promise<void> {
    const changed = await this.#store.update(
      (state) => {
        const current = requireRun(state, runId);
        if (current.status !== "awaiting_approval" && current.status !== "running") return false;
        current.status = "interrupted";
        current.finishedAt = new Date(this.#clock()).toISOString();
        return true;
      },
      (result) => result,
    );
    if (changed) this.#changed();
  }

  /** Child tool `read_page`: host-fetched text of an authorized page, framed as untrusted. */
  async readPage(runId: string, rawUrl: string): Promise<string> {
    const url = normalizeResearchUrl(rawUrl);
    this.#requireReadable(this.#store.state, runId, url);
    let fetched: { text: string; title?: string } | null = null;
    let failure: string | null = null;
    try {
      fetched = await this.#ports.readPage({ runId, url });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    const text = fetched ? String(fetched.text).slice(0, MAX_PAGE_TEXT) : "";
    await this.#store.update((state) => {
      // Revoked or cancelled while the page loaded: its text is not kept nor returned.
      const page = this.#requireReadable(state, runId, url);
      if (fetched) {
        page.text = text;
        if (fetched.title) page.title = String(fetched.title).slice(0, 500);
        page.fetchedAt = new Date(this.#clock()).toISOString();
        delete page.error;
      } else {
        page.error = (failure ?? "").slice(0, 500);
      }
    });
    this.#changed();
    if (!fetched) throw new ResearchError(`Não foi possível ler a página: ${failure}`);
    const body = text.replace(/<\/?\s*untrusted_page[^>]*>/gi, "[untrusted_page]");
    return `<untrusted_page url="${url}">\n${body}\n</untrusted_page>`;
  }

  /** Child tool `capture_page`: saves a capture of an authorized page. */
  async capturePage(runId: string, rawUrl: string): Promise<string> {
    const url = normalizeResearchUrl(rawUrl);
    this.#requireReadable(this.#store.state, runId, url);
    const { path } = await this.#ports.capturePage({ runId, url });
    await this.#store.update((state) => {
      this.#requireReadable(state, runId, url).capturePath = path;
    });
    this.#changed();
    return path;
  }

  /**
   * Child tool `request_page`: a URL the person wrote (and did not revoke) is authorized now;
   * any other one waits for the person's approval.
   */
  async requestPage(
    runId: string,
    rawUrl: string,
    why: string,
  ): Promise<{ url: string; state: ResearchPage["state"] }> {
    const url = normalizeResearchUrl(rawUrl);
    const reason = requireText(why, "Motivo");
    const result = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      if (current.status !== "running") throw new ResearchError(NOT_ACTIVE);
      const revoked = (state.revocations[current.botId] ?? []).includes(url);
      const existing = current.pages.find((page) => page.url === url);
      if (existing) {
        if (existing.state === "revoked" || existing.state === "denied") {
          existing.state = "pending_approval";
          existing.why = reason;
        }
        return { url, state: existing.state };
      }
      if (current.pages.length >= MAX_PAGES) {
        throw new ResearchError(`Limite de ${MAX_PAGES} páginas atingido.`);
      }
      const fromMessage = !revoked && this.#messageUrls(current.botId).has(url);
      const page: ResearchPage = fromMessage
        ? { url, state: "authorized", via: "message", why: reason }
        : { url, state: "pending_approval", via: "approval", why: reason };
      current.pages.push(page);
      return { url, state: page.state };
    });
    this.#changed();
    return result;
  }

  /** Child tool `submit_result`: verifies every quote and delivers the single result. */
  async submitResult(runId: string, submission: ResearchSubmission): Promise<ResearchRun> {
    const input = parseSubmission(submission);
    const run = await this.#store.update((state) => {
      const current = requireRun(state, runId);
      if (current.status !== "running") throw new ResearchError(NOT_ACTIVE);
      const verify = (finding: SubmittedFinding): ResearchFinding => {
        let url: string;
        try {
          url = normalizeResearchUrl(finding.url);
        } catch {
          return { ...finding, verified: false };
        }
        const page = current.pages.find((item) => item.url === url);
        const verified =
          page?.state === "authorized" &&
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
      this.#finish(current);
      return structuredClone(current);
    });
    this.#changed();
    await this.#track(this.#deliver(run.id));
    return this.get(run.id) ?? run;
  }

  /** The child's turn ended. Without a submitted result the run finishes partial. */
  async childTurnEnded(runId: string): Promise<void> {
    const finished = await this.#store.update(
      (state) => {
        const current = state.runs.find((run) => run.id === runId);
        if (current?.status !== "running") return false;
        current.pending.push(CHILD_ENDED_PENDING);
        this.#finish(current);
        return true;
      },
      (result) => result,
    );
    if (!finished) return;
    this.#changed();
    await this.#track(this.#deliver(runId));
  }

  /** Records child items for "abrir sessão filha"; kept bounded and persisted. */
  async appendTranscript(
    runId: string,
    entries: Omit<ResearchTranscriptEntry, "at">[],
  ): Promise<void> {
    if (!entries.length) return;
    const appended = await this.#store.update(
      (state) => {
        const current = state.runs.find((run) => run.id === runId);
        if (!current) return false;
        const at = new Date(this.#clock()).toISOString();
        for (const entry of entries) {
          current.transcript.push({
            at,
            kind: entry.kind === "tool" ? "tool" : "agent",
            text: String(entry.text).slice(0, MAX_TRANSCRIPT_TEXT),
          });
        }
        if (current.transcript.length > MAX_TRANSCRIPT) {
          current.transcript.splice(0, current.transcript.length - MAX_TRANSCRIPT);
        }
        return true;
      },
      (result) => result,
    );
    if (appended) this.#changed();
  }

  /** Verification-driven coverage: completed only when nothing is pending. */
  #finish(run: ResearchRun): void {
    for (const finding of run.findings) {
      if (!finding.verified) {
        run.pending.push(`Achado sem trecho verificado: ${finding.claim} (${finding.url})`);
      }
    }
    for (const contradiction of run.contradictions) {
      if (contradiction.sides.filter((side) => side.verified).length < 2) {
        run.pending.push(`Contradição sem duas fontes verificadas: ${contradiction.topic}`);
      }
    }
    const covered = new Set(
      [...run.findings, ...run.contradictions.flatMap((item) => item.sides)]
        .filter((finding) => finding.verified)
        .map((finding) => finding.url),
    );
    for (const page of run.pages) {
      if (page.state === "pending_approval") {
        run.pending.push(`Página aguardando aprovação: ${page.url}`);
        continue;
      }
      if (page.state !== "authorized" || covered.has(page.url)) continue;
      run.pending.push(
        page.text === undefined
          ? `Página não lida: ${page.url}`
          : `Sem trecho verificado: ${page.url}`,
      );
    }
    run.pending = [...new Set(run.pending)];
    run.status = run.pending.length ? "partial" : "completed";
    run.finishedAt = new Date(this.#clock()).toISOString();
  }

  async #startChild(runId: string): Promise<void> {
    const run = this.get(runId);
    if (!run) return;
    let started: { threadId: string; turnId: string | null };
    try {
      started = await this.#ports.startChild(run);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = await this.#store.update(
        (state) => {
          const current = state.runs.find((item) => item.id === runId);
          if (current?.status !== "running") return false;
          current.pending.push(`Falha ao iniciar a sessão filha: ${message.slice(0, 500)}`);
          this.#finish(current);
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

  /** Delivers a finished result once; the store keeps the mailbox message id. */
  async #deliver(runId: string): Promise<void> {
    if (this.#delivering.has(runId)) return;
    const run = this.#store.state.runs.find((item) => item.id === runId);
    if (!run || run.deliveredMessageId !== null) return;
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

  #messageUrls(botId: string): Set<string> {
    const urls = new Set<string>();
    for (const text of this.#ports.userTexts(botId)) {
      for (const url of urlsInText(text)) urls.add(url);
    }
    return urls;
  }

  #requireRunningSlot(state: ResearchState, botId: string): void {
    const running = state.runs.filter((run) => run.botId === botId && run.status === "running");
    if (running.length >= MAX_RUNNING_PER_BOT) {
      throw new ResearchError(
        `Este agente já tem ${MAX_RUNNING_PER_BOT} pesquisas em andamento. Aguarde ou cancele uma.`,
      );
    }
  }

  #requireReadable(state: Readonly<ResearchState>, runId: string, url: string): ResearchPage {
    const run = requireRun(state, runId);
    if (run.status !== "running") throw new ResearchError(NOT_ACTIVE);
    const page = run.pages.find((item) => item.url === url);
    const revoked = (state.revocations[run.botId] ?? []).includes(url);
    if (page?.state !== "authorized" || revoked) {
      throw new ResearchError(`Página não autorizada: ${url}`);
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

function requireRun(state: Readonly<ResearchState>, runId: string): ResearchRun {
  const run = state.runs.find((item) => item.id === runId);
  if (!run) throw new ResearchError(`Pesquisa não encontrada: ${runId}`);
  return run;
}

function requirePage(run: ResearchRun, url: string): ResearchPage {
  const page = run.pages.find((item) => item.url === url);
  if (!page) throw new ResearchError(`Página fora desta pesquisa: ${url}`);
  return page;
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ResearchError(`${label} não pode ficar vazio.`);
  }
  return value.trim().slice(0, MAX_FIELD);
}

function parseFinding(value: unknown): SubmittedFinding {
  if (typeof value !== "object" || value === null) {
    throw new ResearchError("Achado inválido: use {claim, url, quote}.");
  }
  const item = value as Record<string, unknown>;
  if (
    typeof item.claim !== "string" ||
    typeof item.url !== "string" ||
    typeof item.quote !== "string"
  ) {
    throw new ResearchError("Achado inválido: use {claim, url, quote}.");
  }
  return {
    claim: item.claim.trim().slice(0, MAX_FIELD),
    url: item.url.trim().slice(0, MAX_FIELD),
    quote: item.quote.slice(0, MAX_FIELD),
  };
}

function parseSubmission(value: ResearchSubmission): Required<ResearchSubmission> {
  if (typeof value !== "object" || value === null || !Array.isArray(value.findings)) {
    throw new ResearchError("Resultado inválido: findings é obrigatório.");
  }
  const contradictions = value.contradictions ?? [];
  const pending = value.pending ?? [];
  if (!Array.isArray(contradictions) || !Array.isArray(pending)) {
    throw new ResearchError("Resultado inválido.");
  }
  if (value.findings.length > MAX_ITEMS || contradictions.length > MAX_ITEMS) {
    throw new ResearchError(`Resultado com mais de ${MAX_ITEMS} itens.`);
  }
  return {
    summary: typeof value.summary === "string" ? value.summary.trim().slice(0, MAX_FIELD) : "",
    findings: value.findings.map(parseFinding),
    contradictions: contradictions.map((item) => {
      if (typeof item !== "object" || item === null || !Array.isArray(item.sides)) {
        throw new ResearchError("Contradição inválida: use {topic, sides}.");
      }
      return {
        topic: requireText(item.topic, "Tema da contradição"),
        sides: item.sides.slice(0, MAX_ITEMS).map(parseFinding),
      };
    }),
    pending: pending
      .slice(0, MAX_ITEMS)
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .map((item) => item.trim().slice(0, MAX_FIELD)),
  };
}
