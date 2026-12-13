import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PROVIDERS, providerWindow } from "../shared/providers";
import { MemoryCommandInputError } from "./memory-strategies";
import { isRecord } from "./protocol";
import { type ProviderConnection, validateConnection } from "./provider-settings";
import type { FileSkillOutput } from "./skill-file-output";

export type { ProviderConnection } from "./provider-settings";

export class ProviderWindowError extends Error {}
export class MemoryTurnInterrupted extends Error {}

export interface ChatResult {
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}
export interface FileAccess {
  available(): boolean;
  current?(): boolean;
  read(signal: AbortSignal): Promise<string>;
}
export interface ChatMemoryTool {
  description: string;
  schema: Record<string, unknown>;
  current(): boolean;
  outputCurrent?(): boolean;
  operate(args: unknown, signal: AbortSignal): Promise<string>;
}

interface Message {
  role: "system" | "assistant" | "user" | "tool";
  content: string | null;
  tool_call_id?: string;
  tool_calls?: unknown[];
}
interface ChatResponse {
  choices?: Array<{
    finish_reason?: string;
    message?: {
      role?: string;
      content?: string | null;
      refusal?: string | null;
      tool_calls?: Array<{ id: string; function: { name: string; arguments?: unknown } }>;
    };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}
const READ_TOOL = {
  type: "function",
  function: {
    name: "read_selected_file",
    description: "Read the one text file currently shared by the operator with this task.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
};

async function request(
  connection: ProviderConnection,
  url: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<unknown> {
  signal.throwIfAborted();
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      signal,
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    signal.throwIfAborted();
    throw new Error(
      `${PROVIDERS[connection.provider]} server unavailable at ${connection.endpoint}.`,
    );
  }
  if (!response.ok) {
    const errors: Record<number, string> = {
      401: "Credential rejected",
      402: "Account credit or entitlement required",
      403: "Account lacks access",
      404: "Model or endpoint unavailable",
      429: "Quota or rate limit reached. Select an authorized alternative or retry later",
    };
    let reason = errors[response.status] ?? "Request failed";
    // Both hosted APIs may return 400 for a bad key. Classify the response without echoing its body.
    if (response.status === 400) {
      const payload: unknown = await response.json().catch(() => null);
      if (isRecord(payload)) {
        const message =
          typeof payload.error === "string"
            ? payload.error
            : isRecord(payload.error)
              ? payload.error.message
              : null;
        if (
          typeof message === "string" &&
          /(?:incorrect|invalid|valid) api key|api key (?:is )?not valid/i.test(message)
        )
          reason = "Credential rejected";
      }
    }
    throw new Error(`${PROVIDERS[connection.provider]}: ${reason} (HTTP ${response.status}).`);
  }
  try {
    return await response.json();
  } catch {
    signal.throwIfAborted();
    throw new Error("The provider returned an invalid response.");
  }
}

async function withCopilot<T>(
  connection: ProviderConnection,
  operation: (client: import("@github/copilot-sdk").CopilotClient, directory: string) => Promise<T>,
) {
  const { CopilotClient, RuntimeConnection } = await import("@github/copilot-sdk");
  const directory = await mkdtemp(join(tmpdir(), "openbot-copilot-"));
  const platform = `${process.platform}-${process.arch}`;
  const runtime =
    process.resourcesPath &&
    join(
      process.resourcesPath,
      "app.asar.unpacked",
      "node_modules",
      "@github",
      `copilot-sdk-${platform}`,
      "prebuilds",
      platform,
      process.platform === "win32" ? "copilot-runtime.exe" : "copilot-runtime",
    );
  const client = new CopilotClient({
    ...(runtime && existsSync(runtime)
      ? { connection: RuntimeConnection.forStdio({ path: runtime }) }
      : {}),
    mode: "empty",
    baseDirectory: directory,
    workingDirectory: directory,
    gitHubToken: connection.apiKey,
    useLoggedInUser: false,
    logLevel: "none",
  });
  try {
    await client.start();
    return await operation(client, directory);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/401|invalid.*token|unauthenticated/i.test(message))
      throw new Error("GitHub Copilot credential rejected.");
    if (/403|entitl|subscription|forbidden/i.test(message))
      throw new Error("GitHub account lacks Copilot entitlement.");
    if (/429|quota|rate.limit/i.test(message))
      throw new Error("GitHub Copilot quota reached. Select an authorized alternative.");
    if (/model|not available/i.test(message))
      throw new Error("Selected Copilot model is unavailable to this account.");
    throw new Error(
      "GitHub Copilot SDK could not complete the request. Check the runtime and account.",
    );
  } finally {
    try {
      await client.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export async function probeProvider(connection: ProviderConnection): Promise<boolean> {
  const { provider, endpoint, model } = validateConnection(connection);
  const signal = AbortSignal.timeout(8000);
  if (provider === "copilot")
    return withCopilot(connection, async (client) => {
      const auth = await client.getAuthStatus();
      if (!auth.isAuthenticated) throw new Error("Unauthenticated");
      const models = await client.listModels();
      if (!models.some((item) => item.id === model)) throw new Error("Model not available");
      return false;
    });
  const list = await request(connection, `${endpoint}/models`, signal);
  if (
    !isRecord(list) ||
    !Array.isArray(list.data) ||
    !list.data.some(
      (item) =>
        isRecord(item) &&
        (item.id === model || (provider === "gemini" && item.id === `models/${model}`)),
    )
  )
    throw new Error(`Model ${model} is unavailable on ${PROVIDERS[provider]}.`);
  if (provider === "ollama") {
    const data = await request(connection, `${new URL(endpoint).origin}/api/show`, signal, {
      model,
    });
    if (!isRecord(data) || data.remote_model || data.remote_host)
      throw new Error("Choose a locally installed Ollama model.");
    return Array.isArray(data.capabilities) && data.capabilities.includes("tools");
  }
  if (provider === "lmstudio") {
    try {
      const data = await request(connection, `${new URL(endpoint).origin}/api/v1/models`, signal);
      return (
        isRecord(data) &&
        Array.isArray(data.models) &&
        data.models.some(
          (item) =>
            isRecord(item) &&
            (item.key === model ||
              (Array.isArray(item.loaded_instances) &&
                item.loaded_instances.some(
                  (instance) => isRecord(instance) && instance.id === model,
                ))) &&
            isRecord(item.capabilities) &&
            item.capabilities.trained_for_tool_use === true,
        )
      );
    } catch {
      return false;
    }
  }
  return false;
}

/** Cap the operator's window by the actual loaded instance when the server exposes it. */
export type LocalModelWindow = { tokens: number; source: "loaded" | "configured" };

export async function localModelWindow(
  connection: ProviderConnection,
  signal: AbortSignal,
): Promise<LocalModelWindow | undefined> {
  const { provider, endpoint, model } = validateConnection(connection);
  if (provider !== "ollama" && provider !== "lmstudio") return;
  const configured = providerWindow(connection);
  const fallback = { tokens: configured, source: "configured" as const };
  const positive = (n: unknown): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  try {
    const api = provider === "ollama" ? "/api/ps" : "/api/v1/models";
    const data = await request(
      connection,
      new URL(api, endpoint).href,
      AbortSignal.any([signal, AbortSignal.timeout(2000)]),
    );
    if (!isRecord(data) || !Array.isArray(data.models)) return fallback;
    let limits: number[] = [];
    if (provider === "ollama") {
      // Ollama expands an unqualified model to :latest. A port in the registry is not a tag.
      const canonical = (id: string) => (id.split("/").at(-1)!.includes(":") ? id : id + ":latest");
      for (const item of data.models) {
        if (!isRecord(item)) continue;
        if (
          [item.name, item.model].some(
            (id) => typeof id === "string" && canonical(id) === canonical(model),
          ) &&
          positive(item.context_length)
        )
          limits.push(item.context_length);
      }
    } else {
      const matching: number[] = [],
        byModelKey: number[] = [];
      for (const item of data.models) {
        if (!isRecord(item) || !Array.isArray(item.loaded_instances)) continue;
        for (const instance of item.loaded_instances) {
          if (
            !isRecord(instance) ||
            !isRecord(instance.config) ||
            !positive(instance.config.context_length)
          )
            continue;
          if (instance.id === model) matching.push(instance.config.context_length);
          if (item.key === model) byModelKey.push(instance.config.context_length);
        }
      }
      limits = matching.length ? matching : byModelKey;
    }
    return limits.length ? { tokens: Math.min(configured, ...limits), source: "loaded" } : fallback;
  } catch {
    signal.throwIfAborted();
    // Older compatible servers need only /v1/models and /v1/chat/completions.
    return fallback;
  }
}

export interface StructuredChatOutput {
  name: string;
  schema: Record<string, unknown>;
}

function chatRequest(
  connection: ProviderConnection,
  messages: Message[],
  maxOutputTokens: number,
  useTool: boolean,
  outputFormat?: StructuredChatOutput,
  forceRead = false,
  memory?: Pick<ChatMemoryTool, "description" | "schema">,
) {
  return {
    model: connection.model,
    messages,
    max_tokens: maxOutputTokens,
    stream: false,
    // This schema only orders source records and chooses the report layout.
    ...(connection.provider === "ollama" && outputFormat?.name === "purchase_report"
      ? { reasoning_effort: "none" }
      : {}),
    ...(useTool || memory
      ? {
          tools: [
            ...(useTool ? [READ_TOOL] : []),
            ...(memory
              ? [
                  {
                    type: "function",
                    function: {
                      name: "memory_operate",
                      description: memory.description,
                      parameters: memory.schema,
                    },
                  },
                ]
              : []),
          ],
        }
      : {}),
    ...(useTool && forceRead
      ? { tool_choice: { type: "function", function: { name: READ_TOOL.function.name } } }
      : {}),
    ...(outputFormat
      ? {
          response_format: {
            type: "json_schema",
            json_schema: { ...outputFormat, strict: true },
          },
        }
      : {}),
  };
}

function estimatedInput(body: ReturnType<typeof chatRequest>): number {
  // Include model-visible schemas, tool results, roles and a margin for hidden chat templates.
  return Buffer.byteLength(JSON.stringify(body)) + 128;
}

export function estimatedChatWindow(
  connection: ProviderConnection,
  prompt: string,
  maxOutputTokens: number,
  useTool: boolean,
  outputFormat?: StructuredChatOutput,
  forceRead = false,
  memory?: Pick<ChatMemoryTool, "description" | "schema">,
): number {
  return (
    estimatedInput(
      chatRequest(
        connection,
        [{ role: "user", content: prompt }],
        maxOutputTokens,
        useTool,
        outputFormat,
        forceRead,
        memory,
      ),
    ) + maxOutputTokens
  );
}

export function runIsolatedChat(
  connection: ProviderConnection,
  prompt: string,
  signal: AbortSignal,
  maxOutputTokens: number,
  output?: StructuredChatOutput,
): Promise<ChatResult> {
  if (connection.provider === "copilot")
    throw new Error("The SDK cannot enforce this output budget for a delegated call.");
  return localModelWindow(connection, signal).then((window) =>
    runProviderChat(
      connection,
      prompt,
      signal,
      maxOutputTokens,
      undefined,
      output,
      undefined,
      undefined,
      window,
    ),
  );
}

export async function runProviderChat(
  connection: ProviderConnection,
  prompt: string,
  signal: AbortSignal,
  maxOutputTokens: number,
  file?: FileAccess,
  outputFormat?: StructuredChatOutput,
  fileOutput?: FileSkillOutput,
  memory?: ChatMemoryTool,
  window?: LocalModelWindow,
  sourcePolicyCurrent?: () => boolean,
): Promise<ChatResult> {
  function assertSourceCurrent() {
    if (sourcePolicyCurrent && !sourcePolicyCurrent())
      throw new MemoryTurnInterrupted("The evidence used by this turn was withdrawn.");
  }
  assertSourceCurrent();
  const { provider, endpoint, model } = validateConnection(connection);
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1)
    throw new Error("A positive output token budget is required.");
  signal.throwIfAborted();
  if (memory && provider !== "ollama" && provider !== "lmstudio")
    throw Error("This destination does not support the selected memory tool.");
  if (provider === "copilot")
    return withCopilot(connection, async (client, directory) => {
      signal.throwIfAborted();
      const session = await client.createSession({
        model,
        workingDirectory: directory,
        configDirectory: directory,
        availableTools: [],
        excludedTools: ["*"],
        enableSkills: false,
        enableConfigDiscovery: false,
        allowedModels: [model],
        infiniteSessions: { enabled: false },
        onPermissionRequest: () => ({ kind: "reject" }),
      });
      const totals = { inputTokens: 0 as number | null, outputTokens: 0 as number | null };
      let metered = false;
      const unsubscribe = session.on("assistant.usage", ({ data }) => {
        metered = true;
        for (const field of ["inputTokens", "outputTokens"] as const) {
          const value = data[field];
          totals[field] =
            totals[field] !== null &&
            typeof value === "number" &&
            Number.isFinite(value) &&
            value >= 0
              ? totals[field] + value
              : null;
        }
      });
      const abort = () => {
        void session.abort().catch(() => undefined);
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        assertSourceCurrent();
        const answer = await session.sendAndWait(prompt, 180_000);
        assertSourceCurrent();
        signal.throwIfAborted();
        if (!answer?.data.content) throw new Error("Empty response");
        return {
          text: answer.data.content,
          ...(metered ? totals : { inputTokens: null, outputTokens: null }),
        };
      } finally {
        unsubscribe();
        signal.removeEventListener("abort", abort);
        await session.disconnect();
      }
    });
  const messages: Message[] = [{ role: "user", content: prompt }];
  let memoryCalls = 0;
  let memoryInput: number | null = 0;
  let memoryOutput: number | null = 0;
  function assertFileStillShared() {
    if (fileContent !== undefined && (!canRead() || file?.current?.() === false))
      throw Error("File access was revoked or the selected file changed.");
  }
  let submitted = false;
  async function complete(useTool: boolean): Promise<ChatResponse> {
    if (submitted && window) {
      const next = await localModelWindow(connection, signal);
      if (next?.source === "loaded") window = next;
    }
    assertSourceCurrent();
    assertFileStillShared();
    signal.throwIfAborted();
    if (memory && !memory.current())
      throw new MemoryTurnInterrupted(
        "Memory strategy or permissions changed before the next provider call.",
      );
    const body = chatRequest(
      connection,
      messages,
      maxOutputTokens,
      useTool,
      outputFormat,
      Boolean(fileOutput),
      memory,
    );
    const estimated = estimatedInput(body);
    const limit = window?.tokens ?? providerWindow(connection);
    if (estimated + maxOutputTokens > limit)
      throw new ProviderWindowError(
        `Context window exceeded (${limit} tokens, ${window?.source === "loaded" ? "bounded by the loaded model" : "configured estimate"}, ${maxOutputTokens} reserved for the reply). Select a smaller excerpt or increase the configured window and retry.`,
      );
    submitted = true;
    const response = (await request(
      connection,
      `${endpoint}/chat/completions`,
      signal,
      body,
    )) as ChatResponse;
    assertSourceCurrent();
    const answer = response.choices?.[0]?.message;
    const calls = answer?.tool_calls;
    if (
      memory &&
      !(calls?.length ? memory.current() : (memory.outputCurrent?.() ?? memory.current()))
    )
      throw new MemoryTurnInterrupted(
        calls?.length
          ? "Memory strategy or permissions changed before the requested tool could run."
          : "The evidence used by this turn was withdrawn before the response arrived.",
      );
    if (!calls?.some((call) => call.function?.name === "memory_operate")) return response;
    assertFileStillShared();
    if (!memory || calls.length !== 1 || !calls[0]?.id || ++memoryCalls > 8)
      throw Error("This memory operation is unavailable or exceeded its turn budget.");
    const call = calls[0];
    let args: unknown = call.function.arguments;
    if (typeof args === "string") {
      try {
        args = JSON.parse(args);
      } catch {
        args = null;
      }
    }
    const result =
      isRecord(args) && typeof args.command === "string" && isRecord(args.args)
        ? await memory.operate(args, signal)
        : new MemoryCommandInputError("Supply a JSON object with command and args.").result();
    signal.throwIfAborted();
    if (!memory.current())
      throw new MemoryTurnInterrupted(
        "Memory strategy or permissions changed before the tool result was sent.",
      );
    messages.push(
      { role: "assistant", content: answer?.content ?? null, tool_calls: [call] },
      { role: "tool", content: result, tool_call_id: call.id },
    );
    memoryInput =
      memoryInput !== null && typeof response.usage?.prompt_tokens === "number"
        ? memoryInput + response.usage.prompt_tokens
        : null;
    memoryOutput =
      memoryOutput !== null && typeof response.usage?.completion_tokens === "number"
        ? memoryOutput + response.usage.completion_tokens
        : null;
    return complete(useTool);
  }
  const canRead = () =>
    Boolean(
      (provider === "ollama" || provider === "lmstudio") &&
        connection.allowFileTool &&
        file?.available(),
    );
  const offered = canRead();
  let fileContent: string | undefined;
  let result = await complete(offered);
  const message = result?.choices?.[0]?.message;
  let inputTokens = result?.usage?.prompt_tokens ?? null,
    outputTokens = result?.usage?.completion_tokens ?? null;
  const unavailable = () => ({
    text: fileOutput?.unavailable ?? "Leitura atual indisponível.",
    inputTokens,
    outputTokens,
  });
  if (fileOutput && (!offered || !canRead())) return unavailable();
  if (message?.tool_calls?.length) {
    const call = message.tool_calls[0];
    if (
      !file ||
      !canRead() ||
      message.tool_calls.length !== 1 ||
      call?.function?.name !== READ_TOOL.function.name ||
      !call.id
    )
      throw new Error("This task has no authorized file read.");
    signal.throwIfAborted();
    try {
      fileContent = await file.read(signal);
    } catch (error) {
      signal.throwIfAborted();
      if (fileOutput) return unavailable();
      throw error;
    }
    signal.throwIfAborted();
    if (!canRead() || file.current?.() === false) {
      if (fileOutput) return unavailable();
      throw new Error("File access was revoked or the selected file changed.");
    }
    messages.push(
      { role: "assistant", content: message.content ?? null, tool_calls: [call] },
      { role: "tool", content: fileContent, tool_call_id: call.id },
    );
    result = await complete(false);
    inputTokens =
      inputTokens !== null && result.usage?.prompt_tokens !== undefined
        ? inputTokens + result.usage.prompt_tokens
        : null;
    outputTokens =
      outputTokens !== null && result.usage?.completion_tokens !== undefined
        ? outputTokens + result.usage.completion_tokens
        : null;
  }
  if (memoryCalls) {
    inputTokens = inputTokens === null || memoryInput === null ? null : inputTokens + memoryInput;
    outputTokens =
      outputTokens === null || memoryOutput === null ? null : outputTokens + memoryOutput;
  }
  if (fileOutput?.literal && fileContent === undefined && file && canRead()) {
    // A literal read was explicitly requested. A model that skipped the tool cannot
    // supply its own transcription; obtain the result directly under the same grant.
    try {
      fileContent = await file.read(signal);
    } catch {
      signal.throwIfAborted();
      return unavailable();
    }
  }
  signal.throwIfAborted();
  if (fileContent !== undefined && (!canRead() || file?.current?.() === false)) {
    if (fileOutput) return unavailable();
    throw new Error("File access was revoked or the selected file changed.");
  }
  if (fileOutput && fileContent === undefined) return unavailable();
  if (fileOutput?.literal) {
    return fileContent === undefined
      ? unavailable()
      : { text: fileOutput.prefix + fileContent + fileOutput.suffix, inputTokens, outputTokens };
  }
  const choice = result?.choices?.[0];
  const output = choice?.message?.content;
  if (
    provider === "ollama" &&
    outputFormat?.name === "purchase_report" &&
    choice?.finish_reason === "length" &&
    choice.message?.role === "assistant" &&
    !choice.message.refusal &&
    !choice.message.tool_calls?.length &&
    (output === null || (typeof output === "string" && !output.trim()))
  ) {
    // The verified records can still be rendered in their original order.
    return { text: "", inputTokens, outputTokens };
  }
  if (typeof output !== "string" || !output.trim()) throw new Error("The model returned no text.");
  return { text: output, inputTokens, outputTokens };
}
