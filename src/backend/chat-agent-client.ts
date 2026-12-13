import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { chatModelId, PROVIDERS, providerWindow } from "../shared/providers";
import type { AgentClient } from "./agent-client";
import {
  MemoryAnswerError,
  type MemoryAnswerOptions,
  memoryAnswerFormat,
  renderMemoryAnswer,
} from "./memory-answer";
import {
  type AppServerNotification,
  type AppServerRequest,
  getArray,
  getString,
  isRecord,
  type RequestId,
  type RpcError,
  type TurnRecord,
} from "./protocol";
import {
  type ChatMemoryTool,
  type FileAccess,
  type LocalModelWindow,
  localModelWindow,
  MemoryTurnInterrupted,
  type ProviderConnection,
  ProviderWindowError,
  runProviderChat,
} from "./provider-chat";
import type { FileSkillOutput } from "./skill-file-output";
import type { MemorySource } from "./task-memory";

export class ChatAgentClient
  extends EventEmitter<{
    notification: [AppServerNotification];
    request: [AppServerRequest];
    diagnostic: [string];
    exit: [Error];
  }>
  implements AgentClient
{
  readonly provider;
  running = false;
  #memoryCalls = new Map<
    RequestId,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  #instructions = new Map<string, string>();
  #turns = new Map<string, TurnRecord[]>();
  #active = new Map<string, { id: string; controller: AbortController; promise: Promise<void> }>();
  constructor(
    readonly connection: ProviderConnection,
    private readonly file: (threadId: string) => FileAccess,
    private readonly fallback: (threadId: string) => ProviderConnection | null = () => null,
    private readonly researchUrls: (threadId: string, runId: string) => string[] = () => [],
  ) {
    super();
    this.provider = connection.provider;
  }
  start() {
    this.running = true;
  }
  async stop() {
    this.running = false;
    for (const turn of this.#active.values()) turn.controller.abort();
    await Promise.allSettled([...this.#active.values()].map((turn) => turn.promise));
    this.#turns.clear();
  }
  notify() {}
  respond(id: RequestId, value: unknown) {
    this.#memoryCalls.get(id)?.resolve(value);
  }
  respondError(id: RequestId, error: RpcError) {
    this.#memoryCalls.get(id)?.reject(Error(error.message));
  }
  #memoryTool(params: unknown, threadId: string, turnId: string): ChatMemoryTool | undefined {
    if (!isRecord(params) || !isRecord(params.memoryTool)) return;
    const description = getArray(params.memoryTool, "tools").find(
      (tool) => getString(tool, "name") === "operate",
    );
    if (
      !isRecord(description) ||
      !isRecord(description.inputSchema) ||
      typeof params.memoryCurrent !== "function"
    )
      throw Error("Memory tools require a live strategy and capability.");
    const current = params.memoryCurrent as () => boolean;
    return {
      schema: description.inputSchema,
      description: String(description.description),
      current,
      outputCurrent:
        typeof params.memoryOutputCurrent === "function"
          ? (params.memoryOutputCurrent as () => boolean)
          : current,
      operate: async (args, signal) => {
        signal.throwIfAborted();
        const id = randomUUID();
        const response = new Promise<unknown>((resolve, reject) =>
          this.#memoryCalls.set(id, { resolve, reject }),
        );
        const abort = () => this.#memoryCalls.get(id)?.reject(Error("Memory request interrupted."));
        signal.addEventListener("abort", abort, { once: true });
        try {
          this.emit("request", {
            id,
            method: "item/tool/call",
            params: {
              threadId,
              turnId,
              callId: id,
              namespace: "memory",
              tool: "operate",
              arguments: args,
            },
          });
          const result = await response;
          if (!isRecord(result)) throw Error("Invalid memory tool response.");
          const text = getArray(result, "contentItems")
            .map((item) => getString(item, "text") ?? "")
            .join("\n");
          if (result.success === true) return text;
          if (result.success === false) {
            const body = JSON.parse(text);
            if (
              isRecord(body) &&
              body.error === "invalid_memory_arguments" &&
              body.applied === false
            )
              return text;
          }
          throw Error("The memory operation was refused.");
        } finally {
          this.#memoryCalls.delete(id);
          signal.removeEventListener("abort", abort);
        }
      },
    };
  }
  async request<T>(method: string, params: unknown): Promise<T> {
    if (!this.running) throw new Error("Provider disconnected.");
    const threadId = getString(params, "threadId") ?? randomUUID();
    switch (method) {
      case "model/list":
        return {
          data: [{ model: chatModelId(this.connection), displayName: this.connection.model }],
        } as T;
      case "thread/start":
      case "thread/resume":
      case "thread/read": {
        const instructions = getString(params, "developerInstructions");
        if (instructions !== null) this.#instructions.set(threadId, instructions);
        const turns = this.#turns.get(threadId) ?? [];
        this.#turns.set(threadId, turns);
        return { thread: { id: threadId, turns } } as T;
      }
      case "turn/interrupt": {
        const active = this.#active.get(threadId);
        if (active?.id === getString(params, "turnId")) active.controller.abort();
        return {} as T;
      }
      case "turn/start": {
        if (this.#active.has(threadId)) throw new Error("This task has an active generation.");
        if (getString(params, "model") !== chatModelId(this.connection))
          throw new Error("The configured model changed. Select a model again.");
        const turn: TurnRecord = {
          id: randomUUID(),
          items: [],
          status: "inProgress",
          startedAt: Date.now() / 1000,
        };
        const turns = this.#turns.get(threadId) ?? [];
        turns.push(turn);
        this.#turns.set(threadId, turns);
        const input = getArray(params, "input")
          .filter((item) => getString(item, "type") === "text")
          .map((item) => getString(item, "text") ?? "")
          .join("\n");
        const prompt = [this.#instructions.get(threadId), input].filter(Boolean).join("\n\n");
        const sources =
          isRecord(params) && Array.isArray(params.memorySources)
            ? (params.memorySources as MemorySource[])
            : undefined;
        const selected = this.file(threadId);
        const template =
          isRecord(params) && isRecord(params.fileOutput) ? params.fileOutput : undefined;
        const fileOutput =
          template &&
          typeof template.literal === "boolean" &&
          typeof template.prefix === "string" &&
          typeof template.suffix === "string" &&
          typeof template.unavailable === "string"
            ? {
                literal: template.literal,
                prefix: template.prefix,
                suffix: template.suffix,
                unavailable: template.unavailable,
              }
            : undefined;
        const controller = new AbortController();
        const promise = new Promise<void>((resolve) => setImmediate(resolve)).then(() =>
          this.#generate(
            threadId,
            turn,
            prompt,
            controller,
            sources,
            {
              allowExplanation: isRecord(params) && params.memoryExplanation === true,
              canonicalGaps:
                isRecord(params) && Array.isArray(params.memoryCanonicalGaps)
                  ? params.memoryCanonicalGaps.filter(
                      (value): value is string => typeof value === "string",
                    )
                  : undefined,
              canonicalLookup: isRecord(params) && params.memoryCanonicalLookup === true,
              factualPurchase: isRecord(params)
                ? (params.memoryFactualPurchase as MemoryAnswerOptions["factualPurchase"])
                : undefined,
              supplierFindings: isRecord(params)
                ? (params.memorySupplierFindings as MemoryAnswerOptions["supplierFindings"])
                : undefined,
              verifiedUrls: getArray(params, "memoryVerifiedUrls").filter(
                (v): v is string => typeof v === "string",
              ),
            },
            getString(params, "memoryResearchRun"),
            selected,
            fileOutput,
            this.#memoryTool(params, threadId, turn.id),
            isRecord(params) &&
              isRecord(params.localWindow) &&
              typeof params.localWindow.tokens === "number" &&
              Number.isSafeInteger(params.localWindow.tokens) &&
              params.localWindow.tokens > 0 &&
              (params.localWindow.source === "loaded" || params.localWindow.source === "configured")
              ? { tokens: params.localWindow.tokens, source: params.localWindow.source }
              : undefined,
            isRecord(params) && typeof params.sourcePolicyCurrent === "function"
              ? (params.sourcePolicyCurrent as () => boolean)
              : undefined,
          ),
        );
        this.#active.set(threadId, { id: turn.id, controller, promise });
        return { turn: { id: turn.id } } as T;
      }
      default:
        throw new Error(`${PROVIDERS[this.provider]} does not implement ${method}.`);
    }
  }
  async #generate(
    threadId: string,
    turn: TurnRecord,
    prompt: string,
    controller: AbortController,
    sources: MemorySource[] | undefined,
    options: MemoryAnswerOptions,
    researchRun: string | null,
    selected: FileAccess,
    fileOutput?: FileSkillOutput,
    memory?: ChatMemoryTool,
    window?: LocalModelWindow,
    sourcePolicyCurrent?: () => boolean,
  ) {
    const notify = (method: string, params: Record<string, unknown>) =>
      this.emit("notification", { method, params: { threadId, turnId: turn.id, ...params } });
    notify("turn/started", { turn: { id: turn.id } });
    let openbotFailure: string | undefined;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(240_000)]);
      let used = this.connection;
      let fileRead = false;
      const format = sources ? memoryAnswerFormat(sources, options.allowExplanation) : undefined;
      const reply =
        sources?.length === 0 && !options.allowExplanation
          ? {
              text: '{"explanation":"","sources":[],"unresolved":[]}',
              inputTokens: 0,
              outputTokens: 0,
            }
          : await runProviderChat(
              used,
              prompt,
              signal,
              Math.min(2048, Math.floor((window?.tokens ?? providerWindow(used)) / 4)),
              sources
                ? undefined
                : {
                    available: () => selected.available(),
                    current: () => selected.current?.() ?? selected.available(),
                    read: async (signal) => {
                      fileRead = true;
                      return selected.read(signal);
                    },
                  },
              format,
              fileOutput,
              memory,
              window,
              sourcePolicyCurrent,
            ).catch(async (error) => {
              if (
                signal.aborted ||
                memory ||
                fileRead ||
                !(error instanceof Error) ||
                !/quota|rate limit/i.test(error.message)
              )
                throw error;
              const backup = this.fallback(threadId);
              // A selection reply needs a provider that can enforce the source schema.
              if (!backup || (sources && backup.provider === "copilot")) throw error;
              used = backup;
              const backupWindow = await localModelWindow(backup, signal);
              return runProviderChat(
                backup,
                prompt,
                signal,
                Math.min(2048, Math.floor((backupWindow?.tokens ?? providerWindow(backup)) / 4)),
                undefined,
                format,
                fileOutput,
                undefined,
                backupWindow,
                sourcePolicyCurrent,
              );
            });
      signal.throwIfAborted();
      if (researchRun && options.verifiedUrls.length) {
        const permitted = new Set(this.researchUrls(threadId, researchRun));
        options.verifiedUrls = options.verifiedUrls.filter((url) => permitted.has(url));
      } else options.verifiedUrls = [];
      let text = sources ? renderMemoryAnswer(reply.text, sources, options) : reply.text;
      // Recheck on the publishing side of the async boundary, before any event or history write.
      if (fileRead && !(selected.current?.() ?? selected.available())) {
        if (!fileOutput) throw new Error("File access was revoked or the selected file changed.");
        text = fileOutput.unavailable;
      } else if (fileOutput && !fileRead) text = fileOutput.unavailable;
      const item = {
        type: "agentMessage",
        id: randomUUID(),
        text,
        usage: {
          provider: used.provider,
          model: used.model,
          inputTokens: reply.inputTokens,
          outputTokens: reply.outputTokens,
        },
      };
      turn.items = [item];
      turn.status = "completed";
      notify("item/completed", { item });
      notify("provider/usage", { itemId: item.id, ...item.usage });
    } catch (error) {
      turn.status =
        controller.signal.aborted || error instanceof MemoryTurnInterrupted
          ? "interrupted"
          : "failed";
      if (error instanceof MemoryTurnInterrupted) openbotFailure = error.message;
      if (turn.status === "failed") {
        openbotFailure =
          error instanceof MemoryAnswerError || error instanceof ProviderWindowError
            ? error.message
            : error instanceof Error && error.name === "TimeoutError"
              ? "The provider timed out. Retry the turn when the model is available."
              : "The provider did not complete the requested turn.";
        notify("error", {
          message: error instanceof Error ? error.message : "Provider request failed.",
        });
      }
    } finally {
      this.#active.delete(threadId);
      notify("turn/completed", { turn: { id: turn.id, status: turn.status, openbotFailure } });
    }
  }
}
