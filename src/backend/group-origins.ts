import { createHash } from "node:crypto";
import {
  conversationLabel,
  EXCERPT_MAX_EXCHANGES,
  EXCERPT_TEXT_MAX,
  type ExcerptEntry,
  type ExcerptSelection,
  type OriginKind,
  type OriginState,
  excerptText as originText,
  type ParticipantIdentity,
  participantLabel,
  type ReviewedExcerpt,
  researchLabel,
  shortLine,
  stepLabel,
} from "../shared/groups";
import type {
  AgentModelId,
  BotSummary,
  ConversationMessage,
  ConversationSnapshot,
} from "../shared/ipc";
import { isAgentModel } from "../shared/ipc";
import { providerOfModel } from "../shared/providers";
import {
  type ResearchRun,
  resultSections,
  type SupportedFinding,
  UNSUPPORTED_LABEL,
  unverifiedFindingNote,
} from "../shared/research";
import {
  isPartialResult,
  type WorkflowResearchLink,
  type WorkflowRun,
  type WorkflowStepSession,
} from "../shared/workflows";
import { DEFAULT_AGENT_MODEL } from "./bot-store";

/**
 * What a group participant can come from. Reading only: nothing here starts a turn, calls a model
 * or writes to the origin. describe and fingerprint answer from local state; only read (an invite
 * or a change of the selection) may open the conversation.
 */

export type BuiltExcerpt = ReviewedExcerpt;

export interface OriginFacts {
  /** The label is a suggestion: the group makes it distinct among its participants. */
  identity: ParticipantIdentity;
  state: OriginState;
  /** The record that provides the voice. */
  voiceBotId: string;
  /** The model it speaks with; null uses the voice record's current one. */
  defaultModel: AgentModelId | null;
}

export interface OriginResolver {
  /** null: gone, or never this kind of origin. */
  describe(id: string): OriginFacts | null;
  /** What the origin last finished; a different value means something new. */
  fingerprint(id: string): string | null;
  /** null: this origin brings its identity only. */
  read: ((id: string, options: OriginReadOptions) => Promise<BuiltExcerpt>) | null;
}

export interface OriginReadOptions {
  selection: ExcerptSelection;
  /** Read only up to this turn; it throws when the origin's history no longer has it. */
  cutoffTurnId?: string;
}

/** What the group service reads outside its own store. */
export interface GroupPorts {
  /** False until the agents loaded: before it, a missing record says nothing about deletion. */
  ready(): boolean;
  /** Every record that can provide a voice: agents and standalone threads. */
  listBots(): BotSummary[];
  origins: Record<OriginKind, OriginResolver>;
  /** The pages the person revoked for an agent, now. */
  revokedUrls(botId: string): string[];
  /** The model, when a voice can still be started with it; null otherwise. */
  usableModel(model: string): AgentModelId | null;
}

/** What the conversation origin reads; the app's come from AgentService and the mailbox. */
export interface ConversationReader {
  listBots(): BotSummary[];
  /** The conversation, as its own screen shows it. */
  readConversation(botId: string): Promise<ConversationSnapshot>;
  /**
   * False while the turn's delivery has not completed (the rule AgentService.assistantReply
   * applies before a routine or workflow forwards a reply). Reads local state only.
   */
  isTurnSettled(turnId: string): boolean;
  /** The turn of the last finished delivery that has its reply in the local log. */
  lastSettledTurn(botId: string): string | null;
  isWorking(botId: string): boolean;
}

export const CUTOFF_GONE_ERROR =
  "What was shared is no longer in that conversation's history, so the excerpt stays as it is.";

/** An agent joins with its identity only: never its conversation, and never a standalone thread. */
export function agentOrigin(ports: Pick<GroupPorts, "listBots">): OriginResolver {
  return {
    describe(id) {
      const agent = ports.listBots().find((bot) => bot.id === id && bot.kind !== "thread");
      if (!agent) return null;
      return {
        identity: {
          ...profileOf(agent),
          name: agent.name,
          label: participantLabel(agent.name) || "Agent",
          byline: null,
          mark: "agent",
        },
        state: "idle",
        voiceBotId: agent.id,
        defaultModel: null,
      };
    },
    fingerprint: () => null,
    read: null,
  };
}

/** An agent's conversation, or a standalone thread: the same kind, by the same id. */
export function conversationOrigin(reader: ConversationReader): OriginResolver {
  return {
    describe(id) {
      const bots = reader.listBots();
      const bot = bots.find((candidate) => candidate.id === id);
      if (!bot) return null;
      let state: OriginState = reader.lastSettledTurn(id) ? "completed" : "idle";
      if (reader.isWorking(id)) state = "working";
      return {
        identity: bot.kind === "thread" ? threadIdentity(bot, bots) : conversationIdentity(bot),
        state,
        voiceBotId: bot.id,
        defaultModel: null,
      };
    },
    fingerprint: (id) => reader.lastSettledTurn(id),
    async read(id, { selection, cutoffTurnId }) {
      // One read: settledness comes from that snapshot and local delivery state, never a reread.
      const snapshot = await reader.readConversation(id);
      let settled = conversationExchanges(snapshot).filter((exchange) =>
        reader.isTurnSettled(exchange.turnId),
      );
      if (cutoffTurnId !== undefined) {
        const cutoff = settled.findIndex((exchange) => exchange.turnId === cutoffTurnId);
        if (cutoff < 0) throw new Error(CUTOFF_GONE_ERROR);
        settled = settled.slice(0, cutoff + 1);
      }
      settled = settled.slice(-EXCERPT_MAX_EXCHANGES);
      const entries: ExcerptEntry[] = [];
      for (const exchange of settled.slice(-selection.exchanges)) {
        if (selection.includeQuestion && exchange.question) {
          entries.push(entryOf(exchange.question, exchange.turnId, "question"));
        }
        entries.push(entryOf(exchange.reply, exchange.turnId, "reply"));
      }
      const newest = settled.at(-1)?.turnId ?? null;
      // The local answer may be a turn that finished after this read: it was not seen here.
      const local = reader.lastSettledTurn(id);
      const seen =
        local !== null &&
        local !== snapshot.activeTurnId &&
        snapshot.messages.some((message) => message.turnId === local);
      const name = reader.listBots().find((bot) => bot.id === id)?.name ?? "Reply";
      return {
        source: {
          origin: { kind: "conversation", id },
          threadId: snapshot.threadId,
          cutoffTurnId: newest,
        },
        fingerprint: seen ? local : newest,
        originState: reader.isWorking(id) ? "working" : newest ? "completed" : "idle",
        selection,
        availableExchanges: settled.length,
        entries,
        text: excerptText(entries, name),
      };
    },
  };
}

/** What the research origin reads; the app's come from ResearchService. Local and synchronous. */
export interface ResearchReader
  extends Pick<GroupPorts, "listBots" | "revokedUrls" | "usableModel"> {
  /** The run, or null once it left the history. Never changed here. */
  run(runId: string): Readonly<ResearchRun> | null;
}

/** One delegated research: its sourced findings, contradictions and gaps, never its full request. */
export function researchOrigin(reader: ResearchReader): OriginResolver {
  return {
    describe(id) {
      const run = reader.run(id);
      if (!run) return null;
      const bots = reader.listBots();
      const named = (botId: string) =>
        bots.find((bot) => bot.id === botId)?.name ?? REMOVED_AGENT_NAME;
      const defaultModel = reader.usableModel(run.model);
      // A step's research goes back to that step, never to its agent's conversation.
      const asker = `${run.originStepSessionId ? "a workflow step of " : ""}${named(run.botId)}`;
      return {
        identity: workerIdentity(bots, run.executorBotId, {
          label: (name) => researchLabel(name, run.question),
          byline: `Asked by ${asker} · run by ${named(run.executorBotId)}`,
          model: isAgentModel(run.model) ? run.model : null,
        }),
        state: researchState(run),
        voiceBotId: run.executorBotId,
        defaultModel,
      };
    },
    fingerprint(id) {
      const run = reader.run(id);
      return run ? researchFingerprint(run) : null;
    },
    async read(id, { selection }) {
      const run = reader.run(id);
      if (!run) throw new Error("That research is no longer in the history.");
      const revoked = reader.revokedUrls(run.botId);
      return boundedExcerpt({
        source: {
          origin: { kind: "research", id },
          threadId: run.childThreadId,
          cutoffTurnId: null,
          askedBy: run.botId,
        },
        fingerprint: researchFingerprint(run),
        originState: researchState(run),
        selection,
        entries:
          run.status === "running" ? progressEntries(run, revoked) : resultEntries(run, revoked),
      });
    },
  };
}

function researchState(run: Pick<ResearchRun, "status">): OriginState {
  return run.status === "running" ? "working" : run.status;
}

/**
 * What the research found, apart from what supports it now: a page revoked later is marked when
 * the excerpt is read, and is not a new result.
 */
function researchFingerprint(run: Readonly<ResearchRun>): string {
  if (run.status === "running") return "running";
  const { findings, contradictions, pending } = resultSections(run, []);
  const hash = createHash("sha256")
    .update(JSON.stringify([findings, contradictions, pending]))
    .digest("hex")
    .slice(0, 16);
  return `${run.status}:${hash}`;
}

/** While it runs: what it was asked, in one line, and the pages it has. No page's text. */
function progressEntries(run: Readonly<ResearchRun>, revoked: string[]): ExcerptEntry[] {
  const question = shortLine(run.question, RESEARCH_QUESTION_MAX);
  return [
    ...(question
      ? [{ ...entryBase(run, "question"), author: "question" as const, text: question }]
      : []),
    ...run.pages
      .filter((page) => page.state === "available" && !revoked.includes(page.url))
      .map((page, index) => ({
        ...entryBase(run, `page-${index + 1}`),
        author: "page" as const,
        text: page.title ? `${oneLine(page.title)}\n${page.url}` : page.url,
        sourceUrls: [page.url],
      })),
  ];
}

function resultEntries(run: Readonly<ResearchRun>, revoked: string[]): ExcerptEntry[] {
  const sections = resultSections(run, revoked);
  // Its finding already comes marked as not supported.
  const told = new Set(run.findings.map(unverifiedFindingNote));
  return [
    ...sections.findings.map((finding, index) => ({
      ...entryBase(run, `finding-${index + 1}`),
      author: "finding" as const,
      text: findingText(finding),
      sourceUrls: [finding.url],
    })),
    ...sections.contradictions.map((item, index) => ({
      ...entryBase(run, `contradiction-${index + 1}`),
      author: "contradiction" as const,
      text: [oneLine(item.topic), ...item.sides.map((side) => `- ${findingText(side)}`)].join("\n"),
      sourceUrls: [...new Set(item.sides.map((side) => side.url))],
    })),
    ...sections.pending
      .filter((text) => !told.has(text))
      .map((text, index) => ({
        ...entryBase(run, `gap-${index + 1}`),
        author: "gap" as const,
        text: oneLine(text),
      })),
  ];
}

function entryBase(run: Readonly<ResearchRun>, suffix: string) {
  return { id: `${run.id}:${suffix}`, turnId: null, createdAt: run.finishedAt ?? run.createdAt };
}

function findingText(finding: SupportedFinding): string {
  const support = finding.supported ? "" : ` (${UNSUPPORTED_LABEL})`;
  return `${oneLine(finding.claim)}${support}\nSource: ${oneLine(finding.url)}\nQuote: “${oneLine(finding.quote)}”`;
}

/** Text a page or a model wrote, on one line: it can't look like another item or its source. */
function oneLine(text: string): string {
  return text.replace(/[\s\u0085]+/g, " ").trim();
}

/** What the step origin reads; the app's come from WorkflowService. Local and synchronous. */
export interface StepReader extends Pick<GroupPorts, "listBots"> {
  /** The attempt and its run, or null once they left the history. */
  step(sessionId: string): { session: WorkflowStepSession; run: WorkflowRun } | null;
}

/**
 * One attempt of a workflow step, by its session: a retry is another origin. An attempt that
 * delegated a research has a second session for its answer: either one stands for the attempt. It
 * brings what that attempt answered, never what the step was asked nor the note it left when it
 * delegated, and talking never runs the step again.
 */
export function stepOrigin(reader: StepReader): OriginResolver {
  return {
    describe(id) {
      const found = reader.step(id);
      if (!found) return null;
      const { session } = found;
      return {
        identity: workerIdentity(reader.listBots(), session.botId, {
          label: (name) => stepLabel(name, session.title, session.attempt),
          byline: null,
          model: null,
        }),
        state: attemptOf(found).state,
        voiceBotId: session.botId,
        defaultModel: null,
      };
    },
    fingerprint(id) {
      const found = reader.step(id);
      return found ? attemptOf(found).fingerprint : null;
    },
    async read(id, { selection }) {
      const found = reader.step(id);
      if (!found) throw new Error("That step attempt is no longer in the history.");
      const { state, fingerprint, endedAt, result, reason } = attemptOf(found);
      const entry = { id, turnId: null, createdAt: endedAt ?? found.session.createdAt };
      const entries: ExcerptEntry[] = [];
      if (result !== null) entries.push({ ...entry, author: "reply", text: result.trim() });
      else if (reason) entries.push({ ...entry, author: "gap", text: oneLine(reason) });
      return boundedExcerpt({
        source: { origin: { kind: "step", id }, threadId: null, cutoffTurnId: null },
        fingerprint,
        originState: state,
        selection,
        entries,
      });
    },
  };
}

interface StepAttempt {
  state: OriginState;
  /** Null while it goes on with a partial research the group was already told about. */
  fingerprint: string | null;
  endedAt: string | null;
  result: string | null;
  /** Why it ended without a result, while the run still says so. */
  reason: string | null;
}

/** How the attempt of a step session stands, through all of its sessions. */
function attemptOf(found: { session: WorkflowStepSession; run: WorkflowRun }): StepAttempt {
  const { run } = found;
  const sessions = run.sessions.filter((item) => item.attempt === found.session.attempt);
  const asking = sessions.find((item) => item.kind !== "answer") ?? found.session;
  const answer = sessions.find((item) => item.kind === "answer");
  const last = answer ?? asking;
  const wentOnPartial = asking.research?.some((link) => link.status === "partial") ?? false;
  const working: StepAttempt = {
    state: "working",
    fingerprint: wentOnPartial ? null : "running",
    endedAt: null,
    result: null,
    reason: null,
  };
  if (last.status === "running") return working;
  if (!answer && asking.research?.length) {
    // The session ended, the attempt did not: from here the run's step says how it goes, until a
    // retry takes the step over. Its fingerprint stays the same after that.
    const { step } = run;
    const ours =
      step.attempt === asking.attempt &&
      (step.phase === "answer" || (step.queuedAt ?? "") <= (asking.finishedAt ?? ""));
    const state = ours ? waitingStepState(step.state) : replacedWaitState(asking.research);
    if (state === "working") return working;
    return {
      state,
      fingerprint: `${state}:${asking.finishedAt ?? ""}`,
      endedAt: (ours && step.endedAt) || (asking.finishedAt ?? null),
      result: null,
      reason: (ours && step.reason) || null,
    };
  }
  const result =
    last.status === "completed" && run.result?.sessionId === last.id ? run.result.text : null;
  const state = result !== null && isPartialResult(run) ? "partial" : last.status;
  // While a retry waits, the run may end for a reason of its own (its workflow was removed): only
  // one recorded with this attempt's end is this attempt's.
  const reasoned =
    last.status !== "completed" &&
    run.step.sessionId === last.id &&
    run.step.state === last.status &&
    run.step.endedAt === last.finishedAt;
  return {
    state,
    fingerprint: `${state}:${last.finishedAt ?? ""}`,
    endedAt: last.finishedAt ?? null,
    result,
    reason: (reasoned && run.step.reason) || null,
  };
}

/** The step of an attempt whose research is not answered yet: waiting, queued to answer, or over. */
function waitingStepState(state: WorkflowRun["step"]["state"]): OriginState {
  if (state === "needs-review") return "partial";
  return state === "failed" || state === "interrupted" ? state : "working";
}

/** How an attempt ended before its answer, from what it waited for, once a retry replaced it. */
function replacedWaitState(links: readonly WorkflowResearchLink[]): OriginState {
  const has = (status: WorkflowResearchLink["status"]) =>
    links.some((link) => link.status === status);
  // Stopped while a research still ran.
  if (has("running")) return "interrupted";
  // What a research left is kept only when the person could go on with it.
  return has("partial") && links.every((link) => link.result !== undefined) ? "partial" : "failed";
}

const REMOVED_AGENT_NAME = "Removed agent";
const RESEARCH_QUESTION_MAX = 300;
const SHORTENED_LABEL = "(shortened: it was too long to share whole)";
/** Room kept for "N more items left out.". */
const LEFT_OUT_ROOM = 40;

/** Whole items, in order, until the text a voice is given is full; the rest is counted. */
function boundedExcerpt(
  built: Omit<BuiltExcerpt, "text" | "availableExchanges" | "leftOut">,
): BuiltExcerpt {
  const base = { ...built, availableExchanges: 0, text: "" };
  const fits = (entries: ExcerptEntry[]) =>
    originText({ ...base, entries }).length <= EXCERPT_TEXT_MAX - LEFT_OUT_ROOM;
  const entries: ExcerptEntry[] = [];
  let leftOut = 0;
  for (const entry of built.entries) {
    if (fits([...entries, entry])) entries.push(entry);
    else if (entry.author === "reply") {
      // One long reply: its paragraphs are the items.
      const paragraphs = entry.text.split(/\n{2,}/);
      let kept = paragraphs.length - 1;
      const cut = () => ({ ...entry, text: paragraphs.slice(0, kept).join("\n\n") });
      while (kept > 0 && !fits([...entries, cut()])) kept -= 1;
      if (kept > 0) entries.push(cut());
      else {
        const text = `${entry.text.slice(0, EXCERPT_TEXT_MAX - 200).trimEnd()}…`;
        entries.push({ ...entry, text });
      }
      leftOut += paragraphs.length - kept;
    } else leftOut += 1;
  }
  const [first] = built.entries;
  if (first && entries.length === 0) {
    // Not even one item fits: the first comes shortened, and says so.
    for (let max = 4_000; entries.length === 0; max /= 2) {
      const cut = { ...first, text: shortenLines(first.text, Math.floor(max)) };
      if (fits([cut]) || max < 50) entries.push(cut);
    }
    leftOut -= 1;
  }
  const excerpt = { ...base, entries, ...(leftOut > 0 ? { leftOut } : {}) };
  return { ...excerpt, text: originText(excerpt) };
}

/** Each line cut to `max` characters, keeping what tells it is not supported. */
function shortenLines(text: string, max: number): string {
  const unsupported = ` (${UNSUPPORTED_LABEL})`;
  const lines = text.split("\n").map((line) => {
    if (line.length <= max) return line;
    const end = line.endsWith(unsupported) ? unsupported : "";
    return `${line.slice(0, max).trimEnd()}…${end}`;
  });
  return `${SHORTENED_LABEL}\n${lines.join("\n")}`;
}

/** The identity of a research or step: who ran it, even when that agent was deleted since. */
function workerIdentity(
  bots: BotSummary[],
  botId: string,
  own: { label: (name: string) => string; byline: string | null; model: AgentModelId | null },
): ParticipantIdentity {
  const bot = bots.find((candidate) => candidate.id === botId);
  const agent = bot?.agentId ? bots.find((candidate) => candidate.id === bot.agentId) : undefined;
  const name = bot?.name ?? REMOVED_AGENT_NAME;
  const model = own.model ?? bot?.model ?? DEFAULT_AGENT_MODEL;
  const profile = agent ?? bot;
  return {
    name,
    label: own.label(name),
    byline: own.byline,
    mark: bot?.kind === "thread" ? "thread" : "agent",
    role: profile?.role ?? "",
    description: profile?.description ?? "",
    avatarShape: profile?.avatarShape ?? "cercle",
    avatarColor: profile?.avatarColor ?? "auto",
    model,
    provider: providerOfModel(model),
  };
}

function profileOf(
  bot: BotSummary,
): Omit<ParticipantIdentity, "name" | "label" | "byline" | "mark"> {
  return {
    role: bot.role,
    description: bot.description,
    avatarShape: bot.avatarShape,
    avatarColor: bot.avatarColor,
    model: bot.model,
    provider: providerOfModel(bot.model),
  };
}

function conversationIdentity(agent: BotSummary): ParticipantIdentity {
  return {
    ...profileOf(agent),
    name: agent.name,
    label: conversationLabel(agent.name),
    byline: null,
    mark: "agent",
  };
}

/** A thread joins by its title. The agent it follows shows as its byline, avatar and profile. */
function threadIdentity(thread: BotSummary, bots: BotSummary[]): ParticipantIdentity {
  const agent = thread.agentId
    ? bots.find((bot) => bot.id === thread.agentId && bot.kind !== "thread")
    : undefined;
  return {
    ...profileOf(agent ?? thread),
    role: "",
    // Its own model: the agent gives a thread its profile only.
    model: thread.model,
    provider: providerOfModel(thread.model),
    name: thread.name,
    label: participantLabel(thread.name) || "Thread",
    byline: agent ? participantLabel(agent.name) || null : null,
    mark: "thread",
  };
}

/** A finished question-and-reply pair of a conversation. */
export interface ConversationExchange {
  turnId: string;
  question: ConversationMessage | null;
  reply: ConversationMessage;
}

/** A reply that can be shared: a finished final answer, never commentary, a tool step or a note. */
function isFinalReply(message: ConversationMessage): boolean {
  return (
    message.author === "assistant" &&
    message.status === "completed" &&
    (message.itemType === undefined ||
      message.itemType === "agentMessage" ||
      message.itemType === "final_answer") &&
    Boolean(message.turnId) &&
    Boolean(message.text.trim())
  );
}

/**
 * The finished exchanges of a conversation, oldest first: per turn, the question that opened it
 * and the last final reply. The turn still running is left out, and so are partial text,
 * commentary, tool steps and notices.
 */
export function conversationExchanges(snapshot: ConversationSnapshot): ConversationExchange[] {
  const order: string[] = [];
  const questions = new Map<string, ConversationMessage>();
  const replies = new Map<string, ConversationMessage>();
  const unfinished = new Set<string>();
  for (const message of snapshot.messages) {
    const turnId = message.turnId;
    if (!turnId) continue;
    if (!order.includes(turnId)) order.push(turnId);
    if (message.status === "streaming") unfinished.add(turnId);
    if (
      (message.author === "user" || message.author === "agent") &&
      message.text.trim() &&
      !questions.has(turnId)
    ) {
      questions.set(turnId, message);
    }
    if (isFinalReply(message)) replies.set(turnId, message);
  }
  const exchanges: ConversationExchange[] = [];
  for (const turnId of order) {
    if (turnId === snapshot.activeTurnId || unfinished.has(turnId)) continue;
    const reply = replies.get(turnId);
    if (!reply) continue;
    exchanges.push({ turnId, question: questions.get(turnId) ?? null, reply });
  }
  return exchanges;
}

function entryOf(
  message: ConversationMessage,
  turnId: string,
  author: ExcerptEntry["author"],
): ExcerptEntry {
  return {
    id: message.id,
    turnId,
    author,
    text: message.text.trim(),
    createdAt: message.createdAt,
  };
}

function excerptText(entries: ExcerptEntry[], name: string): string {
  return entries
    .map((entry) => `${entry.author === "question" ? "Question" : name}: ${entry.text}`)
    .join("\n\n");
}
