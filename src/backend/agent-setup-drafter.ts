import { templatePrompt } from "../shared/agent-setup";
import { AGENT_INSTRUCTIONS_MAX_LENGTH, type AgentPromptQuestion } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import { CODEX_UPKEEP_VERSION, codexIsAtLeast } from "./cli";
import {
  type CodexConfig,
  SETUP_THREAD_ENVIRONMENTS,
  setupConfig,
} from "./connections/setup-session";
import {
  type AppServerNotification,
  getRecord,
  getString,
  isRecord,
  type ThreadResponse,
  type TurnResponse,
} from "./protocol";
import type { PreparedRequest, SealRefusal, UpkeepFolders } from "./sealed-request";

/** First line of a drafting thread's instructions; it marks the thread as Bastion's, not an agent's. */
export const AGENT_SETUP_DRAFT_MARKER = "BASTION_AGENT_SETUP_DRAFT";
/** A draft that takes longer than this falls back: no questions, or the template prompt. */
export const AGENT_SETUP_DRAFT_TIMEOUT_MS = 60_000;
export const MAX_SETUP_QUESTIONS = 3;
/** How long making a request of memory upkeep ready can take, all its steps together. */
export const CODEX_SEAL_TIMEOUT_MS = 15_000;

const MAX_HEADER_LENGTH = 40;
const MAX_QUESTION_LENGTH = 300;
const MAX_OPTIONS = 4;
const MAX_OPTION_LABEL_LENGTH = 80;
const MAX_OPTION_DESCRIPTION_LENGTH = 160;
const MAX_ID_LENGTH = 40;
/** How many finished drafting threads are remembered so their late notifications are dropped. */
const MAX_REMEMBERED_DRAFT_THREADS = 64;

/** One prompt answered once, with no tools, by the agent's own provider and model. */
export interface OneShotRequest {
  model: string;
  effort?: string;
  system: string;
  prompt: string;
  signal: AbortSignal;
  /**
   * Told what the generation used, at most once and before it settles, also when it fails after
   * the provider said it. Not called when the provider says nothing (ACP agents never do).
   */
  onUsage?: (usage: OneShotUsage) => void;
}

/** Tokens of one generation; what was read from or written to a cache counts as input. */
export interface OneShotUsage {
  inputTokens: number;
  outputTokens: number;
}

/** A token count a provider gave, or undefined for anything that cannot be one. */
export function tokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Passes a generation's use on. All zeros is a provider that failed before it counted anything
 * (Claude's crash results), not a free generation, so it is not told. Whoever listens cannot fail
 * the generation.
 */
export function reportOneShotUsage(
  onUsage: OneShotRequest["onUsage"],
  usage: OneShotUsage | null,
): void {
  if (!onUsage || !usage || usage.inputTokens + usage.outputTokens <= 0) return;
  try {
    onUsage(usage);
  } catch {
    // The text matters more than its accounting.
  }
}

export type OneShotGenerator = (request: OneShotRequest) => Promise<string>;

export interface SetupIdentity {
  name: string;
  purpose: string;
}

export interface SetupDraftModel {
  model: string;
  effort?: string;
}

export const AGENT_SETUP_DRAFT_SYSTEM = [
  AGENT_SETUP_DRAFT_MARKER,
  "You help a person write the standing instructions (the system prompt) of a new AI agent they are creating in Bastion, a desktop app where each agent works for that one person.",
  "You never use tools, run commands or take actions. You only answer with one JSON object, with no other text before or after it and no code fence.",
  "Write in the language the person used for the agent's name and purpose.",
].join("\n");

export function questionsRequest(identity: SetupIdentity): string {
  return [
    "Task: ask questions.",
    `Agent name: ${identity.name}`,
    `What it is for: ${identity.purpose}`,
    "",
    `Ask at most ${MAX_SETUP_QUESTIONS} short questions whose answers would most improve this agent's instructions: for example who it works for, the tone, what it must always check or point out, what to avoid, or the format of its answers.`,
    "Do not ask what the name and purpose already make clear. Ask fewer questions, or none, when nothing important is missing.",
    "Each question can offer up to 4 short example answers the person can pick from; they can also type their own.",
    'Set "multiSelect": true when several answers can apply at once (for example what to do with emails, what to always check, or what to avoid), so the person can pick more than one; leave it false when only one answer makes sense (for example the tone).',
    "Never ask for passwords, keys, tokens or other secrets.",
    'Answer with exactly this JSON shape: {"questions":[{"id":"q1","header":"Two or three words","question":"The question?","options":["Example answer","Another one"],"multiSelect":false}]}',
  ].join("\n");
}

export function promptRequest(
  input: SetupIdentity & {
    questions: AgentPromptQuestion[];
    answers: Record<string, string[]>;
  },
): string {
  const answered = input.questions.map((question) => {
    const answer = (input.answers[question.id] ?? [])
      .map((value) => value.trim())
      .filter(Boolean)
      .join(", ");
    return `- ${question.question.trim()} ${answer || "(skipped)"}`;
  });
  return [
    "Task: draft the prompt.",
    `Agent name: ${input.name}`,
    `What it is for: ${input.purpose}`,
    ...(answered.length ? ["", "The person's answers:", ...answered] : []),
    "",
    'Write this agent\'s initial instructions. The agent\'s model reads them before every message, so write them for the model to follow: address the agent directly in the second person ("You are …", "You …").',
    "Use these short sections, in this order, each under a light Markdown heading (## Heading) translated into the person's language: Role, How to work, Always, Avoid, Answer format.",
    "Role is one or two sentences on who the agent is, who it works for and its purpose. Write the other sections as short bullet points (- …).",
    "Use the answers; skip what was skipped. Leave out any section that nothing the person said supports; never fill one with generic advice.",
    "Keep it concise and practical, under 300 words. Do not invent facts, names, rules or policies the person did not give.",
    `Write everything, headings included, in the language the person used for the name and purpose. At most ${AGENT_INSTRUCTIONS_MAX_LENGTH} characters.`,
    'Answer with exactly this JSON shape, line breaks escaped as \\n: {"prompt":"## Role\\nYou are …"}',
  ].join("\n");
}

/** The first JSON object in a model answer, tolerating code fences and text around it. */
export function firstJsonObject(text: string): Record<string, unknown> | null {
  let start = text.indexOf("{");
  while (start >= 0) {
    let end = text.lastIndexOf("}");
    while (end > start) {
      try {
        const value: unknown = JSON.parse(text.slice(start, end + 1));
        if (isRecord(value)) return value;
      } catch {
        // Try a shorter candidate.
      }
      end = text.lastIndexOf("}", end - 1);
    }
    start = text.indexOf("{", start + 1);
  }
  return null;
}

/** Up to three clamped questions from a model answer; throws when the answer has no questions list. */
export function parseSetupQuestions(text: string): AgentPromptQuestion[] {
  const value = firstJsonObject(text);
  if (!value || !Array.isArray(value.questions)) {
    throw new Error("The model did not return questions.");
  }
  const ids = new Set<string>();
  const questions: AgentPromptQuestion[] = [];
  for (const raw of value.questions) {
    if (questions.length >= MAX_SETUP_QUESTIONS) break;
    if (!isRecord(raw)) continue;
    const question = line(raw.question, MAX_QUESTION_LENGTH);
    if (!question) continue;
    let id = typeof raw.id === "string" ? raw.id.trim().slice(0, MAX_ID_LENGTH) : "";
    if (!id || ids.has(id)) id = `q${questions.length + 1}`;
    while (ids.has(id)) id = `${id}-${questions.length + 1}`;
    ids.add(id);
    const options = (Array.isArray(raw.options) ? raw.options : [])
      .map((option) => {
        if (typeof option === "string") {
          const label = line(option, MAX_OPTION_LABEL_LENGTH);
          return label ? { label, description: "" } : null;
        }
        if (!isRecord(option)) return null;
        const label = line(option.label, MAX_OPTION_LABEL_LENGTH);
        return label
          ? { label, description: line(option.description, MAX_OPTION_DESCRIPTION_LENGTH) }
          : null;
      })
      .filter((option): option is { label: string; description: string } => option !== null)
      .slice(0, MAX_OPTIONS);
    questions.push({
      id,
      header: line(raw.header, MAX_HEADER_LENGTH) || `Question ${questions.length + 1}`,
      question,
      isSecret: false,
      options: options.length ? options : null,
      ...(raw.multiSelect === true && options.length > 1 ? { multiSelect: true } : {}),
    });
  }
  return questions;
}

/** The drafted prompt, clamped to the instructions limit; throws when there is none. */
export function parseSetupPrompt(text: string): string {
  const value = firstJsonObject(text);
  const prompt = typeof value?.prompt === "string" ? value.prompt.trim() : "";
  if (!prompt) throw new Error("The model did not return a prompt.");
  return prompt.slice(0, AGENT_INSTRUCTIONS_MAX_LENGTH).trim();
}

/**
 * Asks for up to three questions. Never fails: an error, an unreadable answer or the timeout
 * means no questions, and the creation goes straight to the proposal.
 */
export async function draftSetupQuestions(
  generate: OneShotGenerator,
  model: SetupDraftModel,
  identity: SetupIdentity,
  timeoutMs = AGENT_SETUP_DRAFT_TIMEOUT_MS,
): Promise<AgentPromptQuestion[]> {
  try {
    const text = await withTimeout(
      (signal) =>
        generate({
          ...model,
          system: AGENT_SETUP_DRAFT_SYSTEM,
          prompt: questionsRequest(identity),
          signal,
        }),
      timeoutMs,
    );
    return parseSetupQuestions(text);
  } catch {
    return [];
  }
}

/**
 * Asks for the initial prompt. Never fails: an error, an unreadable answer or the timeout gives
 * the deterministic template instead, marked as a fallback.
 */
export async function draftSetupPrompt(
  generate: OneShotGenerator,
  model: SetupDraftModel,
  input: SetupIdentity & {
    questions: AgentPromptQuestion[];
    answers: Record<string, string[]>;
  },
  timeoutMs = AGENT_SETUP_DRAFT_TIMEOUT_MS,
): Promise<{ prompt: string; fallback: boolean }> {
  try {
    const text = await withTimeout(
      (signal) =>
        generate({
          ...model,
          system: AGENT_SETUP_DRAFT_SYSTEM,
          prompt: promptRequest(input),
          signal,
        }),
      timeoutMs,
    );
    return { prompt: parseSetupPrompt(text), fallback: false };
  } catch {
    return { prompt: templatePrompt(input), fallback: true };
  }
}

async function withTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("The draft took too long."));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/** What `prepareSealed` needs, and no draft does. */
export interface SealOptions {
  folders: UpkeepFolders;
  /** Every page of the servers Codex lists for a thread; rejects without the whole answer. */
  serversOnThread: (
    threadId: string,
    timeoutMs: number,
  ) => Promise<{ name: string; runtimeStatus: string | null }[]>;
  /** `CODEX_SEAL_TIMEOUT_MS` when absent (tests give a shorter one). */
  timeoutMs?: number;
}

export interface CodexSetupDrafterOptions {
  /** The servers in the Codex configuration that applies in a folder; null: Codex did not say. */
  declaredServers: (cwd: string) => Promise<string[] | null>;
  /** The folder of the drafts. A sealed request has one of its own. */
  cwd: string;
  /** The version of the Codex that runs. Unknown when absent: no setting that needs a newer one. */
  version?: () => string | null;
  seal?: SealOptions;
}

interface CodexRun {
  turnId: string | null;
  text: string;
  final: string | null;
  /** The thread's total so far: Codex tells it again after each model call. */
  usage: OneShotUsage | null;
  resolve: (text: string) => void;
  reject: (error: Error) => void;
}

/**
 * One-shot generations on ephemeral Codex threads: read-only, no dynamic tools, no execution
 * environment, plugins, apps and the user's MCP servers off. The thread is never persisted and
 * never becomes an agent. Its notifications are diverted here by `handleNotification`.
 */
export class CodexSetupDrafter {
  readonly #options: CodexSetupDrafterOptions;
  readonly #runs = new Map<string, CodexRun>();
  /** Every drafting thread seen recently, finished or not; insertion ordered, bounded. */
  readonly #draftThreads = new Set<string>();

  constructor(options: CodexSetupDrafterOptions) {
    this.#options = options;
  }

  /** A draft. It goes also when a server is on, or when Codex cannot say which servers it has. */
  async generate(client: AgentClient, request: OneShotRequest): Promise<string> {
    const { cwd, declaredServers, version } = this.#options;
    const declared = await declaredServers(cwd).catch(() => null);
    const { config } = setupConfig(declared, version?.() ?? null);
    if (request.signal.aborted) throw stopped();
    const threadId = await this.#startThread(client, request, cwd, config);
    // Stopped (timeout or abort) while the thread was starting: no turn is sent.
    if (request.signal.aborted) throw stopped();
    return this.#runTurn(client, threadId, request);
  }

  /**
   * Makes a request of memory upkeep ready: a thread in a new empty folder, which has no sub-agent
   * and for which Codex said that every tool server is off. Codex gets the instructions here and
   * nothing goes to the model. The thread that was checked is the one `generate` uses. Returns why
   * instead when any of it could not be had within the time limit; rejects when the signal aborts.
   * Both leave no folder behind.
   */
  async prepareSealed(
    client: AgentClient,
    request: { model: string; system: string; signal: AbortSignal },
  ): Promise<PreparedRequest | SealRefusal> {
    const { declaredServers, version, seal } = this.#options;
    if (!seal) throw new Error("This drafter has no folders for sealed requests.");
    const { signal } = request;
    if (signal.aborted) throw stopped();
    const codexVersion = version?.() ?? null;
    // An older Codex cannot say that a server is off, so nothing could be known of the request.
    if (!codexIsAtLeast(codexVersion, CODEX_UPKEEP_VERSION)) return "codex_unanswered";

    const began = performance.now();
    const spent = () => performance.now() - began;
    const timeoutMs = seal.timeoutMs ?? CODEX_SEAL_TIMEOUT_MS;
    let giveUp!: (error: Error) => void;
    const over = new Promise<never>((_, reject) => {
      giveUp = reject;
    });
    over.catch(() => undefined);
    /** No step is waited for once the time is over or the signal aborted. */
    const step = <T>(work: Promise<T>): Promise<T> => Promise.race([work, over]);
    const abort = () => giveUp(stopped());
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => giveUp(new Error("Codex took too long.")), timeoutMs);

    const making = seal.folders.create();
    let folder: string | null = null;
    let starting: Promise<string> | null = null;
    let removal: Promise<void> | null = null;
    const release = () => {
      if (!removal) {
        removal = folder === null ? Promise.resolve() : seal.folders.remove(folder);
        // Also a thread that starts only after all was given up.
        void starting
          ?.then((threadId) => this.#leaveThread(client, threadId))
          .catch(() => undefined);
      }
      return removal;
    };
    let refusal: SealRefusal = "codex_folder";
    try {
      const path = await step(making);
      folder = path;
      refusal = "codex_unanswered";
      const declared = await step(declaredServers(path));
      if (declared === null) throw new Error("Codex did not say which servers it has.");
      const config: CodexConfig = {
        ...setupConfig(declared, codexVersion).config,
        // Three more tools that upkeep never needs.
        "features.goals": false,
      };
      starting = this.#startThread(client, request, path, config);
      const threadId = await step(starting);
      const servers = await step(
        seal.serversOnThread(threadId, Math.max(1, Math.ceil(timeoutMs - spent()))),
      );
      if (signal.aborted) throw stopped();
      const on = servers.filter(({ runtimeStatus }) => runtimeStatus !== "disabled");
      if (on.length) {
        if (on.some(({ runtimeStatus }) => runtimeStatus !== null)) refusal = "codex_servers";
        throw new Error("Codex did not say that every server is off.");
      }
      let sent = false;
      return {
        seal: { servers: servers.length, ms: Math.round(spent()) },
        release,
        generate: async (given) => {
          if (sent || removal) throw new Error("This request was already used.");
          sent = true;
          try {
            if (given.signal.aborted) throw stopped();
            return await this.#runTurn(client, threadId, given);
          } finally {
            await release();
          }
        },
      };
    } catch {
      // The reason is a code: Codex's own words can name a server.
      await release();
      // One that is made only after all was given up goes too, without being waited for.
      if (folder === null) making.then((late) => seal.folders.remove(late)).catch(() => undefined);
      if (signal.aborted) throw stopped();
      return refusal;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  }

  async #startThread(
    client: AgentClient,
    { model, system }: Pick<OneShotRequest, "model" | "system">,
    cwd: string,
    config: CodexConfig,
  ): Promise<string> {
    const started = await client.request<ThreadResponse>("thread/start", {
      model,
      cwd,
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      serviceName: "openbot",
      developerInstructions: system,
      config,
      environments: SETUP_THREAD_ENVIRONMENTS,
    });
    // Also when nobody waits for it any more: what Codex says of it is not an agent's.
    this.#rememberThread(started.thread.id);
    return started.thread.id;
  }

  /**
   * Says that nobody follows this thread any more. Until then Codex keeps it, with every tool server
   * it started for it; afterwards it closes both by itself: 0.177.4 and 0.180.0 within two minutes,
   * 0.150.0 after half an hour. It is not waited for, and `thread/delete` is no way: Codex refuses
   * it for a thread that is not kept on disk.
   */
  async #leaveThread(client: AgentClient, threadId: string): Promise<void> {
    if (client.running) await client.request("thread/unsubscribe", { threadId });
  }

  async #runTurn(client: AgentClient, threadId: string, request: OneShotRequest): Promise<string> {
    let run!: CodexRun;
    const finished = new Promise<string>((resolve, reject) => {
      run = { turnId: null, text: "", final: null, usage: null, resolve, reject };
    });
    // Settled early by an abort or a notification; awaited below, never left unhandled.
    finished.catch(() => undefined);
    this.#runs.set(threadId, run);
    const abort = () => {
      run.reject(stopped());
      if (run.turnId && client.running) {
        void client
          .request("turn/interrupt", { threadId, turnId: run.turnId })
          .catch(() => undefined);
      }
    };
    request.signal.addEventListener("abort", abort, { once: true });
    try {
      const turn = await client.request<TurnResponse>("turn/start", {
        threadId,
        input: [{ type: "text", text: request.prompt }],
        model: request.model,
        ...(request.effort ? { effort: request.effort } : {}),
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      });
      run.turnId ??= turn.turn.id;
      if (request.signal.aborted) abort();
      return await finished;
    } finally {
      request.signal.removeEventListener("abort", abort);
      this.#runs.delete(threadId);
      reportOneShotUsage(request.onUsage, run.usage);
    }
  }

  /**
   * True when the notification belongs to a drafting thread: it is then handled here, or dropped
   * when that draft already finished (a late notification is never an agent's error).
   */
  handleNotification(notification: AppServerNotification): boolean {
    const params = notification.params;
    const threadId = getString(params, "threadId");
    if (!threadId || !this.#draftThreads.has(threadId)) return false;
    const run = this.#runs.get(threadId);
    if (!run) return true;
    switch (notification.method) {
      case "turn/started":
        run.turnId = getString(getRecord(params, "turn"), "id") ?? run.turnId;
        break;
      case "item/agentMessage/delta":
        run.text += getString(params, "delta") ?? "";
        break;
      case "item/completed": {
        const item = getRecord(params, "item");
        const text = getString(item, "text");
        if (item?.type === "agentMessage" && text !== null) run.final = text;
        break;
      }
      case "thread/tokenUsage/updated": {
        // Codex counts cached input inside inputTokens.
        const total = getRecord(getRecord(params, "tokenUsage"), "total");
        const inputTokens = tokenCount(total?.inputTokens);
        const outputTokens = tokenCount(total?.outputTokens);
        if (inputTokens !== undefined && outputTokens !== undefined) {
          run.usage = { inputTokens, outputTokens };
        }
        break;
      }
      case "turn/completed": {
        const status = getString(getRecord(params, "turn"), "status") ?? "completed";
        if (status === "completed") run.resolve(run.final ?? run.text);
        else run.reject(new Error(`The draft turn ended: ${status}.`));
        break;
      }
      case "error":
        if (!(isRecord(params) && params.willRetry === true)) {
          run.reject(new Error("The draft turn reported an error."));
        }
        break;
    }
    return true;
  }

  #rememberThread(threadId: string): void {
    this.#draftThreads.delete(threadId);
    this.#draftThreads.add(threadId);
    while (this.#draftThreads.size > MAX_REMEMBERED_DRAFT_THREADS) {
      const oldest = this.#draftThreads.values().next().value;
      if (oldest === undefined) break;
      this.#draftThreads.delete(oldest);
    }
  }

  /** The Codex process stopped: every draft in flight falls back. */
  handleClientExit(): void {
    for (const run of this.#runs.values()) run.reject(new Error("Codex stopped."));
  }
}

const stopped = () => new Error("The draft was stopped.");

function line(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;
}
