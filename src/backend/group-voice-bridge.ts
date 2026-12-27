import { APP_NAME } from "../shared/branding";
import { GROUP_ACTION_KINDS, type GroupActionKind, proposedToolLabel } from "../shared/groups";
import type { AgentModelId, BotSummary, McpConnection } from "../shared/ipc";
import { AGENT_PROVIDERS, providerOfModel } from "../shared/providers";
import type { AgentClient, AgentProvider } from "./agent-client";
import { BROWSER_DYNAMIC_TOOLS, OPENBOT_BROWSER_NAMESPACE } from "./browser-host";
import { type NativeServerStatus, serversNotConfirmedOff } from "./connections/codex-origin";
import {
  BASTION_CONNECTIONS_DYNAMIC_TOOLS,
  BASTION_CONNECTIONS_NAMESPACE,
} from "./connections/connections-service";
import { redactError } from "./connections/redact";
import { SETUP_THREAD_ENVIRONMENTS } from "./connections/setup-session";
import { toolItemText, toolLabel } from "./conversation-snapshots";
import { GROUP_ACTION_TOOL, GROUP_TOOLS_NAMESPACE } from "./group-voice-prompt";
import {
  type AppServerNotification,
  type AppServerRequest,
  type DynamicToolCallParams,
  type DynamicToolResult,
  getRecord,
  getString,
  isRecord,
  type ThreadItem,
  type ThreadResponse,
  type TurnResponse,
} from "./protocol";
import { browserUrl, type ChildThreadBase, RESEARCH_CHILD_CODEX_CONFIG } from "./research-bridge";

/** The tool profile the Claude and Copilot adapters read for a group voice. */
export const GROUP_VOICE_TOOL_PROFILE = "group-voice";

/** Browser tools a voice may use: reading only (no clicking or typing into pages). */
export const GROUP_VOICE_BROWSER_TOOLS: readonly string[] = [
  "open",
  "list_tabs",
  "snapshot",
  "screenshot",
  "close_tab",
];

export const VOICE_PROVIDER_EXITED = "The provider stopped while this voice was answering.";
export const VOICE_TURN_FAILED = "The provider could not answer.";
export const VOICE_NO_REPLY = "The voice finished without a reply.";
export const VOICE_UNAVAILABLE = "This provider can't be limited to read-only tools yet.";
export const VOICE_NATIVE_TOOLS =
  "Codex has its own connected apps or MCP servers that a group voice can't use safely, and they could not be turned off for this voice.";
export const VOICE_NATIVE_TOOLS_UNKNOWN =
  "Codex could not confirm that its own connected apps and MCP servers are off for this voice, so it was not asked.";
export const VOICE_EFFECT_REFUSED = `This tool can have effects, so a group voice cannot run it. Propose it with ${GROUP_TOOLS_NAMESPACE}.${GROUP_ACTION_TOOL} (or say it in your message): only the person can confirm it.`;
const NOT_ACTIVE = "This group voice is no longer active.";

/**
 * Codex settings of a voice thread. Keys verified against Codex 0.144.1 and 0.171.0 for the
 * connections setup thread (SETUP_CONFIG_OVERRIDES in connections/setup-session.ts), where unknown
 * feature keys only log a warning:
 * - features.shell_tool / features.unified_exec: no shell (exec_command, write_stdin), so a voice
 *   cannot read the person's files through a command;
 * - features.multi_agent: no native sub-agents;
 * - features.apps: no `codex_apps` (ChatGPT apps such as Gmail or Drive), and features.plugins: no
 *   plugin MCP servers. Both run inside Codex, outside item/tool/call, so Bastion could not hold
 *   their effects for the person's confirmation;
 * - features.computer_use / features.browser_use: no native computer or browser control (a voice
 *   reads pages through Bastion's browser, read-only);
 * - orchestrator.skills.enabled: no skills__list / skills__read.
 * Servers declared in config.toml are turned off by name (mcp_servers.<name>.enabled = false), and
 * the thread is checked before its turn: any server still exposing tools fails the voice closed.
 * Web search stays: it only reads.
 */
export const GROUP_VOICE_CODEX_CONFIG: Readonly<Record<string, boolean>> = {
  ...RESEARCH_CHILD_CODEX_CONFIG,
  "features.shell_tool": false,
  "features.unified_exec": false,
  "features.multi_agent": false,
  "features.apps": false,
  "features.plugins": false,
  "features.computer_use": false,
  "features.browser_use": false,
  "orchestrator.skills.enabled": false,
};

// Codex MCP server names are plain identifiers; anything else cannot be a dotted config key.
const CONFIG_SAFE_SERVER = /^[A-Za-z0-9_-]+$/;

/** Codex config of a voice thread: GROUP_VOICE_CODEX_CONFIG and each declared server off. */
export function voiceCodexConfig(declaredServers: readonly string[]): Record<string, boolean> {
  const config: Record<string, boolean> = { ...GROUP_VOICE_CODEX_CONFIG };
  // A name that cannot be a config key stays on; the check before the turn then refuses the voice.
  for (const name of declaredServers) {
    if (CONFIG_SAFE_SERVER.test(name)) config[`mcp_servers.${name}.enabled`] = false;
  }
  return config;
}

/** Thread ids of finished voices kept so their late events are still swallowed. */
const MAX_ENDED_VOICES = 64;

export interface GroupVoiceUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

export interface GroupVoiceRequest {
  /** The group's call id: one voice thread and one turn. */
  callId: string;
  /** The group: its voices run in the group's own empty folder, never the agent's workspace. */
  groupId: string;
  /** The agent the participation represents. */
  agent: BotSummary;
  /** The participation's model override, else the agent's current model. */
  model: AgentModelId;
  /** Group-voice rules, appended to the agent's own instructions. */
  rules: string;
  /** The turn's input. */
  prompt: string;
  /** Whether the person revoked the page for whoever asked for a research in this group, now. */
  isRevoked?: (url: string) => boolean;
}

export type GroupVoiceOutcome =
  | { status: "completed"; text: string; toolsUsed: string[]; usage: GroupVoiceUsage }
  | { status: "failed"; reason: string; toolsUsed: string[]; usage: GroupVoiceUsage }
  | { status: "interrupted"; toolsUsed: string[]; usage: GroupVoiceUsage };

/** What the group service needs from the bridge. */
export interface GroupVoicePort {
  speak(request: GroupVoiceRequest): Promise<GroupVoiceOutcome>;
  /** Stops only that call's own turn; never the agent's conversation. */
  interrupt(callId: string): void;
}

export interface GroupVoiceBridgeOptions {
  /** A ready client for the provider, started if needed. */
  clientFor: (provider: AgentProvider) => Promise<AgentClient>;
  /** The agent's own thread parameters; the bridge narrows them to read-only. */
  childThreadParams: (agent: BotSummary) => ChildThreadBase;
  /**
   * The group's voice folder: an empty folder of its own (created if needed), used as the voice's
   * working directory instead of the agent's workspace. Voices never get the agent's folders.
   */
  voiceCwd: (groupId: string) => Promise<string>;
  browser: {
    handleDynamicTool: (
      params: DynamicToolCallParams,
      options?: { ownerOnly?: boolean },
    ) => Promise<DynamicToolResult>;
    endControl: (threadId: string, turnId: string) => void;
  };
  /** The person's linked connections; a voice runs only the tools marked read-only. */
  connections: {
    handleTool: (params: DynamicToolCallParams) => Promise<DynamicToolResult>;
    get: (connectionId: string) => McpConnection | null;
  };
  /** The group's own tools (the bastion_group namespace, request_action in S5); absent: none. */
  groupTools?: {
    /** The dynamic tool namespace offered to every voice. */
    descriptor: unknown;
    handle: (callId: string, params: DynamicToolCallParams) => Promise<DynamicToolResult>;
  };
}

interface VoiceThread {
  callId: string;
  isRevoked: ((url: string) => boolean) | undefined;
  client: AgentClient;
  turnId: string | null;
  error: string | null;
  /** Final text of each completed assistant message, in order. */
  messages: Array<{ id: string; text: string; commentary: boolean }>;
  deltas: Map<string, string>;
  tools: Set<string>;
  usage: GroupVoiceUsage;
  /** Stopped before its turn's id was known: the turn is interrupted as soon as it is. */
  stopped: boolean;
  resolve: (outcome: GroupVoiceOutcome) => void;
}

type TextResult = { success: boolean; contentItems: Array<{ type: "inputText"; text: string }> };

/**
 * Runs group voices on provider threads that are not agents. Each utterance is one ephemeral
 * thread and one turn with the agent's instructions and read-only tools: Codex in a read-only
 * sandbox that never asks for approval, Claude and Copilot under the "group-voice" profile, no
 * `openbot` namespace, the browser for reading, and connection tools only when they are marked
 * read-only. Every approval or question the voice raises is declined. Its events are routed here
 * before any agent lookup and never reach an agent's conversation; interrupting a voice stops only
 * its own turn.
 */
export class GroupVoiceBridge implements GroupVoicePort {
  readonly #options: GroupVoiceBridgeOptions;
  readonly #voices = new Map<string, VoiceThread>();
  readonly #ended = new Map<string, VoiceThread>();
  #pendingStarts = 0;
  readonly #startingOn: AgentClient[] = [];
  /** Calls interrupted before their thread existed: their start is given up. */
  readonly #stoppedEarly = new Set<string>();
  /** Calls whose speak() is in flight, so interrupt() can end them before their thread exists. */
  readonly #inFlight = new Map<string, (outcome: GroupVoiceOutcome) => void>();
  readonly #tasks = new Set<Promise<unknown>>();

  constructor(options: GroupVoiceBridgeOptions) {
    this.#options = options;
  }

  /** True for a live or recently ended voice thread: none of its events reach an agent. */
  isVoiceThread(threadId: string | null | undefined): boolean {
    return (
      typeof threadId === "string" && (this.#voices.has(threadId) || this.#ended.has(threadId))
    );
  }

  /** True while a voice thread/start is unanswered. */
  get startingVoice(): boolean {
    return this.#pendingStarts > 0;
  }

  servesVoiceOn(client: AgentClient): boolean {
    if (this.#startingOn.includes(client)) return true;
    for (const voice of this.#voices.values()) if (voice.client === client) return true;
    return false;
  }

  get liveVoiceCount(): number {
    return this.#voices.size;
  }

  async settle(): Promise<void> {
    await Promise.allSettled([...this.#tasks]);
  }

  /** One ephemeral thread and one turn; resolves when the turn ends, fails or is interrupted. */
  speak(request: GroupVoiceRequest): Promise<GroupVoiceOutcome> {
    return new Promise<GroupVoiceOutcome>((resolve) => {
      let settled = false;
      const finish = (outcome: GroupVoiceOutcome) => {
        if (settled) return;
        settled = true;
        this.#inFlight.delete(request.callId);
        resolve(outcome);
      };
      this.#inFlight.set(request.callId, finish);
      this.#start(request, finish)
        .catch((error) =>
          finish({
            status: "failed",
            reason: errorText(error),
            toolsUsed: [],
            usage: emptyUsage(),
          }),
        )
        // Whatever happened, an interrupt asked before the thread existed has been answered.
        .finally(() => this.#stoppedEarly.delete(request.callId));
    });
  }

  async #start(
    request: GroupVoiceRequest,
    finish: (outcome: GroupVoiceOutcome) => void,
  ): Promise<void> {
    const provider = providerOfModel(request.model);
    if (AGENT_PROVIDERS[provider].transport === "acp") throw new Error(VOICE_UNAVAILABLE);
    const client = await this.#options.clientFor(provider);
    if (this.#stoppedEarly.has(request.callId)) return finishInterrupted(finish);
    const agentBase = this.#options.childThreadParams({ ...request.agent, model: request.model });
    // The voice's own empty folder: the agent's workspace and shared roots are never given.
    const { runtimeWorkspaceRoots: _roots, ...rest } = agentBase;
    const base: ChildThreadBase = { ...rest, cwd: await this.#options.voiceCwd(request.groupId) };
    let response: ThreadResponse;
    this.#pendingStarts += 1;
    this.#startingOn.push(client);
    try {
      const declared = provider === "codex" ? await declaredCodexServers(client, base.cwd) : [];
      response = await client.request<ThreadResponse>("thread/start", {
        ...voiceThreadParams(base, provider, declared),
        developerInstructions: `${base.developerInstructions}\n${request.rules}`,
        ephemeral: true,
        serviceName: "openbot",
        dynamicTools: voiceDynamicTools(this.#options.groupTools?.descriptor),
      });
    } finally {
      this.#pendingStarts -= 1;
      this.#startingOn.splice(this.#startingOn.indexOf(client), 1);
    }
    const threadId = response.thread.id;
    if (provider === "codex") {
      // Fail closed: Codex's own apps and MCP servers run inside Codex, where Bastion cannot hold
      // their effects for the person. Any of them still exposing tools on this thread: no turn.
      let exposed: NativeServerStatus[];
      try {
        exposed = await nativeServersOnThread(client, threadId);
      } catch (error) {
        this.#forget(client, threadId);
        console.warn(`Group voice refused: ${VOICE_NATIVE_TOOLS_UNKNOWN} (${redactError(error)})`);
        throw new Error(VOICE_NATIVE_TOOLS_UNKNOWN);
      }
      if (exposed.length > 0) {
        this.#forget(client, threadId);
        console.warn(
          `Group voice refused: Codex servers not confirmed off: ${describeNativeServers(exposed)}`,
        );
        throw new Error(VOICE_NATIVE_TOOLS);
      }
    }
    const voice: VoiceThread = {
      callId: request.callId,
      isRevoked: request.isRevoked,
      client,
      turnId: null,
      error: null,
      messages: [],
      deltas: new Map(),
      tools: new Set(),
      usage: emptyUsage(),
      stopped: false,
      resolve: finish,
    };
    // Registered before the turn starts, so no voice event can reach an agent's conversation.
    this.#voices.set(threadId, voice);
    if (this.#stoppedEarly.has(request.callId)) {
      this.#retire(threadId);
      return finishInterrupted(finish);
    }
    try {
      const turn = await client.request<TurnResponse>("turn/start", {
        threadId,
        model: base.model,
        ...(base.effort ? { effort: base.effort } : {}),
        input: [{ type: "text", text: request.prompt }],
        cwd: base.cwd,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      });
      if (this.#voices.get(threadId) === voice) voice.turnId ??= turn.turn.id;
      else if (voice.stopped) {
        voice.stopped = false;
        this.#interruptTurn(voice, threadId, turn.turn.id);
      }
    } catch (error) {
      this.#retire(threadId);
      throw error;
    }
  }

  /**
   * Stops the call: its own turn is asked to stop (turn/interrupt on the voice thread, never the
   * agent's conversation) and speak() resolves at once as interrupted, whatever the provider
   * answers. Late events are swallowed.
   */
  interrupt(callId: string): void {
    const live = [...this.#voices].find(([, voice]) => voice.callId === callId);
    if (!live) {
      const finish = this.#inFlight.get(callId);
      if (!finish) return;
      // Not open yet: the start is given up as soon as it can be, and the call ends now.
      this.#stoppedEarly.add(callId);
      finishInterrupted(finish);
      return;
    }
    const [threadId, voice] = live;
    if (voice.turnId) {
      this.#options.browser.endControl(threadId, voice.turnId);
      this.#interruptTurn(voice, threadId, voice.turnId);
      voice.turnId = null;
    } else voice.stopped = true;
    this.#end(threadId, voice, {
      status: "interrupted",
      toolsUsed: [...voice.tools],
      usage: voice.usage,
    });
  }

  /** A voice thread that never got a turn (it is ephemeral): its late events are swallowed. */
  #forget(client: AgentClient, threadId: string): void {
    this.#ended.set(threadId, {
      callId: "",
      isRevoked: undefined,
      client,
      turnId: null,
      error: null,
      messages: [],
      deltas: new Map(),
      tools: new Set(),
      usage: emptyUsage(),
      stopped: true,
      resolve: () => undefined,
    });
    while (this.#ended.size > MAX_ENDED_VOICES) {
      const oldest = this.#ended.keys().next().value;
      if (oldest === undefined) break;
      this.#ended.delete(oldest);
    }
  }

  #interruptTurn(voice: VoiceThread, threadId: string, turnId: string): void {
    if (!voice.client.running) return;
    this.#track(voice.client.request("turn/interrupt", { threadId, turnId }));
  }

  handleClientExit(client: AgentClient): void {
    for (const [threadId, voice] of [...this.#ended, ...this.#voices]) {
      if (voice.client !== client || !voice.turnId) continue;
      this.#options.browser.endControl(threadId, voice.turnId);
      voice.turnId = null;
    }
    for (const [threadId, voice] of [...this.#voices]) {
      if (voice.client !== client) continue;
      this.#end(threadId, voice, {
        status: "failed",
        reason: VOICE_PROVIDER_EXITED,
        toolsUsed: [...voice.tools],
        usage: voice.usage,
      });
    }
  }

  /** A voice's notification: it feeds the voice's reply and never reaches an agent. */
  handleNotification(notification: AppServerNotification): void {
    const params = notification.params;
    const threadId = getString(params, "threadId");
    const voice = threadId ? this.#voices.get(threadId) : undefined;
    if (!voice || !threadId) return;
    switch (notification.method) {
      case "turn/started": {
        const turnId = getString(getRecord(params, "turn"), "id");
        if (turnId) voice.turnId = turnId;
        return;
      }
      case "item/completed": {
        const item = getRecord(params, "item") as ThreadItem | null;
        if (!item || typeof item.type !== "string") return;
        if (item.type === "agentMessage") {
          const id = typeof item.id === "string" ? item.id : `message-${voice.messages.length}`;
          const text =
            typeof item.text === "string" && item.text ? item.text : (voice.deltas.get(id) ?? "");
          voice.messages.push({ id, text, commentary: item.phase === "commentary" });
          return;
        }
        const label = toolItemText(item);
        // A proposal is listed by the tool call itself ("Proposed: Send email").
        if (label && !label.startsWith(`${GROUP_TOOLS_NAMESPACE}.`)) voice.tools.add(label);
        return;
      }
      case "item/agentMessage/delta": {
        const itemId = getString(params, "itemId");
        const delta = getString(params, "delta");
        if (itemId && delta !== null) {
          voice.deltas.set(itemId, `${voice.deltas.get(itemId) ?? ""}${delta}`);
        }
        return;
      }
      case "thread/tokenUsage/updated": {
        const usage = getRecord(params, "tokenUsage");
        const total = getRecord(usage, "total") ?? getRecord(usage, "last");
        const input = finiteOrNull(total?.inputTokens);
        const output = finiteOrNull(total?.outputTokens);
        if (input !== null) voice.usage.inputTokens = input;
        if (output !== null) voice.usage.outputTokens = output;
        return;
      }
      case "turn/completed": {
        const turn = getRecord(params, "turn");
        const turnId = getString(turn, "id") ?? voice.turnId;
        const status = getString(turn, "status") ?? "completed";
        const turnError = getString(getRecord(turn, "error"), "message") ?? voice.error;
        if (turnId) this.#options.browser.endControl(threadId, turnId);
        voice.turnId = null;
        this.#end(threadId, voice, this.#outcome(voice, status, turnError));
        return;
      }
      case "error": {
        const message = getString(params, "message");
        if (message) voice.error = message;
        return;
      }
      default:
        return;
    }
  }

  #outcome(voice: VoiceThread, status: string, turnError: string | null): GroupVoiceOutcome {
    const toolsUsed = [...voice.tools];
    if (status === "interrupted") return { status: "interrupted", toolsUsed, usage: voice.usage };
    if (status !== "completed") {
      return {
        status: "failed",
        reason: turnError ? `${VOICE_TURN_FAILED} ${turnError}` : VOICE_TURN_FAILED,
        toolsUsed,
        usage: voice.usage,
      };
    }
    const final = [...voice.messages].reverse().find((message) => !message.commentary);
    const text = final?.text.trim() || [...voice.deltas.values()].at(-1)?.trim() || "";
    if (!text) return { status: "failed", reason: VOICE_NO_REPLY, toolsUsed, usage: voice.usage };
    return { status: "completed", text, toolsUsed, usage: voice.usage };
  }

  #end(threadId: string, voice: VoiceThread, outcome: GroupVoiceOutcome): void {
    if (this.#voices.get(threadId) !== voice) return;
    this.#retire(threadId);
    voice.resolve(outcome);
  }

  #retire(threadId: string): void {
    const voice = this.#voices.get(threadId);
    if (!voice) return;
    this.#voices.delete(threadId);
    this.#ended.delete(threadId);
    this.#ended.set(threadId, voice);
    while (this.#ended.size > MAX_ENDED_VOICES) {
      const oldest = this.#ended.keys().next().value;
      if (oldest === undefined) break;
      this.#ended.delete(oldest);
    }
  }

  /**
   * Every server request of a voice thread. Approvals and questions are declined: a voice never
   * gets more than read-only, and never talks to the person except through the group.
   */
  async handleServerRequest(client: AgentClient, request: AppServerRequest): Promise<void> {
    try {
      switch (request.method) {
        case "item/tool/call":
          client.respond(request.id, await this.#handleTool(client, request.params));
          return;
        case "item/commandExecution/requestApproval":
        case "item/fileChange/requestApproval":
          client.respond(request.id, { decision: "decline" });
          return;
        case "applyPatchApproval":
        case "execCommandApproval":
          client.respond(request.id, { decision: "denied" });
          return;
        case "item/permissions/requestApproval":
          client.respond(request.id, { permissions: {}, scope: "turn" });
          return;
        case "item/tool/requestUserInput":
          client.respond(request.id, { answers: {} });
          return;
        case "mcpServer/elicitation/request":
          client.respond(request.id, { action: "decline", content: null, _meta: null });
          return;
        case "currentTime/read":
          client.respond(request.id, { currentTimeAt: Math.floor(Date.now() / 1_000) });
          return;
        default:
          client.respondError(request.id, {
            code: -32601,
            message: `${APP_NAME} group voices do not implement ${request.method}.`,
          });
      }
    } catch (error) {
      if (!client.running) return;
      try {
        client.respondError(request.id, { code: -32603, message: String(error) });
      } catch {
        // The process can exit between the running check and the write.
      }
    }
  }

  async #handleTool(client: AgentClient, raw: unknown): Promise<DynamicToolResult> {
    const params = dynamicToolCall(raw);
    const voice = params ? this.#voices.get(params.threadId) : undefined;
    if (!params || !voice) return result(false, NOT_ACTIVE);
    const args = isRecord(params.arguments) ? params.arguments : {};
    let outcome: DynamicToolResult;
    try {
      outcome = await this.#dispatchTool(voice, params);
    } catch (error) {
      outcome = result(false, errorText(error));
    }
    if (params.namespace === GROUP_TOOLS_NAMESPACE && params.tool === GROUP_ACTION_TOOL) {
      const kind = args.kind;
      const label = (GROUP_ACTION_KINDS as readonly unknown[]).includes(kind)
        ? proposedToolLabel(kind as GroupActionKind)
        : "Proposed an action";
      voice.tools.add(outcome.success ? label : `${label} (refused)`);
    } else if (client.provider !== "claude") {
      // The Claude adapter reports each tool use as an item; the others are recorded here.
      const label = toolLabel(`${params.namespace ?? ""}.${params.tool}`, args);
      voice.tools.add(outcome.success ? label : `${label} (refused)`);
    }
    return outcome;
  }

  async #dispatchTool(
    voice: VoiceThread,
    params: DynamicToolCallParams,
  ): Promise<DynamicToolResult> {
    switch (params.namespace) {
      case OPENBOT_BROWSER_NAMESPACE:
        if (!GROUP_VOICE_BROWSER_TOOLS.includes(params.tool)) {
          return result(false, VOICE_EFFECT_REFUSED);
        }
        if (params.tool === "open" && isRecord(params.arguments)) {
          const { url: typed } = params.arguments;
          const url = typeof typed === "string" ? browserUrl(typed) : null;
          if (url && voice.isRevoked?.(url)) {
            return result(false, `The person revoked this page; do not use it: ${url}`);
          }
        }
        return this.#options.browser.handleDynamicTool(params, { ownerOnly: true });
      case BASTION_CONNECTIONS_NAMESPACE: {
        if (params.tool !== "call_connection_tool")
          return this.#options.connections.handleTool(params);
        const args = isRecord(params.arguments) ? params.arguments : {};
        const connection =
          typeof args.connectionId === "string"
            ? this.#options.connections.get(args.connectionId)
            : null;
        const tool = connection?.tools.find((candidate) => candidate.name === args.tool);
        if (!connection || !tool) return this.#options.connections.handleTool(params);
        if (tool.readOnly !== true || tool.writes === true) {
          return result(false, VOICE_EFFECT_REFUSED);
        }
        return this.#options.connections.handleTool(params);
      }
      case GROUP_TOOLS_NAMESPACE:
        if (this.#options.groupTools) return this.#options.groupTools.handle(voice.callId, params);
        return result(false, `${GROUP_TOOLS_NAMESPACE}.${params.tool} is not available yet.`);
      default:
        return result(
          false,
          `${params.namespace ?? ""}.${params.tool} is not available to a group voice: it cannot message agents, start research, delegate or run workflows.`,
        );
    }
  }

  #track(task: Promise<unknown>): void {
    const tracked = task.catch((error) => console.error("Group voice bookkeeping failed:", error));
    this.#tasks.add(tracked);
    void tracked.finally(() => this.#tasks.delete(tracked));
  }
}

/**
 * Thread parameters of a voice: the agent's model, the voice's own empty folder, read-only.
 * Codex: a read-only sandbox that never asks, without a shell, native sub-agents, apps, plugins or
 * the declared MCP servers. Claude and Copilot: the group-voice profile.
 */
export function voiceThreadParams(
  base: ChildThreadBase,
  provider: AgentProvider,
  declaredServers: readonly string[] = [],
): Record<string, unknown> {
  return {
    model: base.model,
    ...(base.effort ? { effort: base.effort } : {}),
    cwd: base.cwd,
    approvalPolicy: "never",
    sandbox: "read-only",
    ...(provider === "codex"
      ? // No execution environment: no apply_patch, view_image or shell (see setup-session).
        { config: voiceCodexConfig(declaredServers), environments: SETUP_THREAD_ENVIRONMENTS }
      : { toolProfile: GROUP_VOICE_TOOL_PROFILE }),
  };
}

/**
 * Names of the MCP servers declared in the person's Codex config (config/read). Only the names
 * leave here. Unreadable: none are turned off by name, and the check before the turn decides.
 */
async function declaredCodexServers(client: AgentClient, cwd: string): Promise<string[]> {
  try {
    const response: unknown = await client.request("config/read", { cwd }, 10_000);
    return Object.keys(getRecord(getRecord(response, "config"), "mcp_servers") ?? {});
  } catch {
    return [];
  }
}

/**
 * Codex's own MCP servers and apps not confirmed off on the thread (thread-scoped list): exposing
 * tools, or in a status (starting, failed, unknown) that may expose them later.
 */
async function nativeServersOnThread(
  client: AgentClient,
  threadId: string,
): Promise<NativeServerStatus[]> {
  const exposed: NativeServerStatus[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page += 1) {
    const response: unknown = await client.request(
      "mcpServerStatus/list",
      { detail: "toolsAndAuthOnly", threadId, ...(cursor ? { cursor } : {}) },
      10_000,
    );
    exposed.push(...serversNotConfirmedOff(response));
    cursor = getString(response, "nextCursor");
    if (!cursor) return exposed;
  }
  // Pages without an end: nothing can be confirmed.
  throw new Error("Codex listed too many MCP server pages.");
}

/** For the app log: each server's name, reported runtime status and tool count (no config). */
export function describeNativeServers(servers: readonly NativeServerStatus[]): string {
  return servers
    .map(
      ({ name, status, tools }) => `${name} (status ${status ?? "not reported"}, ${tools} tools)`,
    )
    .join(", ");
}

/** The browser for reading, the connections (read-only calls enforced here), the group's tools. */
export function voiceDynamicTools(groupTools?: unknown): unknown[] {
  const browser = BROWSER_DYNAMIC_TOOLS.map((namespace) =>
    isRecord(namespace) && Array.isArray(namespace.tools)
      ? {
          ...namespace,
          tools: namespace.tools.filter(
            (tool) =>
              isRecord(tool) &&
              typeof tool.name === "string" &&
              GROUP_VOICE_BROWSER_TOOLS.includes(tool.name),
          ),
        }
      : namespace,
  );
  return [...browser, BASTION_CONNECTIONS_DYNAMIC_TOOLS, ...(groupTools ? [groupTools] : [])];
}

function finishInterrupted(finish: (outcome: GroupVoiceOutcome) => void): void {
  finish({ status: "interrupted", toolsUsed: [], usage: emptyUsage() });
}

function emptyUsage(): GroupVoiceUsage {
  return { inputTokens: null, outputTokens: null, costUsd: null };
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function dynamicToolCall(value: unknown): DynamicToolCallParams | null {
  if (!isRecord(value)) return null;
  const threadId = getString(value, "threadId");
  const tool = getString(value, "tool");
  if (!threadId || !tool) return null;
  return {
    threadId,
    turnId: getString(value, "turnId") ?? "",
    callId: getString(value, "callId") ?? "",
    namespace: getString(value, "namespace"),
    tool,
    arguments: value.arguments,
  };
}

function result(success: boolean, text: string): TextResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
