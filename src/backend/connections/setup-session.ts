import { randomUUID } from "node:crypto";
import type {
  ConnectionPreview,
  ConnectionSetupMessage,
  ConnectionSetupSnapshot,
  McpConnection,
} from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import {
  type AppServerNotification,
  type DynamicToolCallParams,
  type DynamicToolResult,
  getRecord,
  getString,
  isRecord,
  type ThreadResponse,
  type TurnResponse,
} from "../protocol";
import type { CodexClientResolver, CodexOriginBridge, OriginServer } from "./codex-origin";
import type { ConnectionsService } from "./connections-service";
import { findCredentialArgument, redactError, redactSecrets, redactText } from "./redact";

export const BASTION_SETUP_NAMESPACE = "bastion_setup";

const VIA_CODEX = "Through origin: Codex App Server";

export const BASTION_SETUP_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_SETUP_NAMESPACE,
  description:
    "Find MCP servers configured in Codex and propose one for the user to link in Bastion.",
  tools: [
    {
      type: "function",
      name: "list_codex_mcp_servers",
      description:
        "List the MCP servers the installed Codex offers, with their tools and whether Codex reports they need sign-in. Secret values are masked.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      type: "function",
      name: "propose_connection",
      description:
        "Show the user a preview of linking one Codex MCP server. Nothing is saved until the user confirms the preview in the Bastion UI.",
      inputSchema: {
        type: "object",
        properties: {
          server: { type: "string", description: "Exact server name from list_codex_mcp_servers." },
          name: { type: "string", description: "Short display name for the connection." },
          testTool: {
            type: "string",
            description: "A read-only tool of that server used for the test read.",
          },
          testArguments: {
            type: "object",
            description: "Arguments for the test read. Never include credentials.",
          },
        },
        required: ["server", "testTool"],
        additionalProperties: false,
      },
    },
  ],
} as const;

export const SETUP_INSTRUCTIONS = [
  "You are Bastion's connection setup assistant. You help the user link an MCP server that is already configured and signed in inside another app (the origin) so every Bastion agent can use it.",
  "In this version the only origin is Codex: Bastion calls the server through the Codex App Server, and Codex keeps the sign-in and renews credentials. Bastion stores only a reference to the server, never credentials.",
  "The user does not need to know what MCP is. Explain briefly in plain words when it helps.",
  `Always call ${BASTION_SETUP_NAMESPACE}.list_codex_mcp_servers before answering a request for a server. Match the request against server names, titles and tool names.`,
  "If nothing matches, say that nothing was saved, what you searched for and where: the Codex App Server and the names of the servers it listed (or that it listed none).",
  `When you find the server, call ${BASTION_SETUP_NAMESPACE}.propose_connection with its exact name and a read-only tool (for example one that lists, gets, reads or searches) plus harmless test arguments. Then tell the user to review and confirm the preview card. Never claim that the connection is saved: only the user's confirmation in the UI saves it.`,
  "If Codex reports that the server needs sign-in, tell the user to sign in from Codex (for example `codex mcp login <server>`); Bastion never asks for credentials.",
  "Never read, print or edit the origin's configuration or credential files, never run commands, and never ask the user for tokens, passwords or API keys. If the user pastes one, do not repeat it.",
  "Reply in the language the user writes in.",
].join("\n");

// The setup thread only needs its own dynamic tools. Turning off command execution keeps the
// model from reading origin config files (which would bypass Bastion's secret masking), and
// turning off sub-agents keeps it from reaching a shell through them. Verified against Codex
// 0.144.1: these keys remove exec_command/write_stdin and multi_agent_v1 from the model's tools,
// and orchestrator.skills.enabled=false removes skills__list/skills__read (exposed once the
// thread has no environment, see SETUP_THREAD_ENVIRONMENTS).
export const SETUP_CONFIG_OVERRIDES: Readonly<Record<string, boolean>> = {
  "features.shell_tool": false,
  "features.unified_exec": false,
  "features.multi_agent": false,
  "orchestrator.skills.enabled": false,
};

// Codex 0.144.1 has no config key for apply_patch or view_image: it offers them whenever the
// thread has an execution environment. An empty `environments` list on thread/start (experimental
// API) gives the setup thread none, which removes apply_patch, view_image and the shell tools,
// while dynamic tool calls keep working. Verified against Codex 0.144.1 with code-mode and
// non-code-mode models.
export const SETUP_THREAD_ENVIRONMENTS: readonly never[] = [];

// Codex MCP server names are plain identifiers; anything else cannot be a dotted config key.
const CONFIG_SAFE_SERVER = /^[A-Za-z0-9_-]+$/;

/**
 * Also disables every Codex MCP server on the setup thread, so the assistant cannot call the
 * user's MCP tools (including writing ones) directly. Listing and test reads use the bridge
 * thread, which keeps them enabled. A server whose name cannot be written as a dotted config key
 * could not be disabled, so the setup thread is refused instead of leaving it enabled.
 */
export function setupConfig(servers: readonly OriginServer[]): Record<string, boolean> {
  const unsafe = servers.filter((server) => !CONFIG_SAFE_SERVER.test(server.name));
  if (unsafe.length) {
    const names = unsafe.map((server) => `"${redactText(server.name)}"`).join(", ");
    throw new Error(
      `Bastion can't open the setup assistant safely: Codex MCP server ${names} has a name Bastion can't turn off for the assistant. Use only letters, digits, "-" and "_" in Codex MCP server names.`,
    );
  }
  const config: Record<string, boolean> = { ...SETUP_CONFIG_OVERRIDES };
  for (const server of servers) config[`mcp_servers.${server.name}.enabled`] = false;
  return config;
}

interface Proposal {
  preview: ConnectionPreview;
}

interface SetupMessageState extends ConnectionSetupMessage {
  /** Unmasked model output; only its masked form ever leaves this class. */
  raw: string;
}

export interface SetupSessionOptions {
  resolveClient: CodexClientResolver;
  bridge: CodexOriginBridge;
  connections: ConnectionsService;
  cwd: string;
  model: () => string;
  onChanged: (snapshot: ConnectionSetupSnapshot) => void;
}

/**
 * One conversational setup session on its own ephemeral Codex thread. It is not an agent: it has
 * no mailbox or bot record, and closing it leaves nothing behind unless the user saved a preview.
 */
export class ConnectionSetupSession {
  readonly #options: SetupSessionOptions;
  #open = false;
  #client: AgentClient | null = null;
  #threadId: string | null = null;
  #activeTurnId: string | null = null;
  #busy = false;
  #messages: SetupMessageState[] = [];
  #proposal: Proposal | null = null;
  #error: string | null = null;

  constructor(options: SetupSessionOptions) {
    this.#options = options;
  }

  get threadId(): string | null {
    return this.#threadId;
  }

  snapshot(): ConnectionSetupSnapshot {
    return {
      open: this.#open,
      busy: this.#busy,
      messages: this.#messages.map(({ raw: _raw, ...message }) => ({
        ...message,
        text: redactText(message.text),
      })),
      preview: this.#proposal ? structuredClone(this.#proposal.preview) : null,
      error: this.#error,
    };
  }

  async start(): Promise<ConnectionSetupSnapshot> {
    if (this.#open && this.#threadId && this.#client?.running) return this.snapshot();
    this.#reset();
    const client = await this.#options.resolveClient();
    // Without the server list the setup thread could not turn the user's MCP servers off, so it
    // is not started at all.
    let config: Record<string, boolean>;
    try {
      const servers = await this.#options.bridge.listServers().catch((error: unknown) => {
        throw new Error(`Couldn't read Codex's MCP servers: ${redactError(error)}`);
      });
      config = setupConfig(servers);
    } catch (error) {
      this.#error = redactError(error);
      this.#emit();
      throw new Error(this.#error);
    }
    const response = await client.request<ThreadResponse>("thread/start", {
      model: this.#options.model(),
      cwd: this.#options.cwd,
      approvalPolicy: "never",
      sandbox: "read-only",
      ephemeral: true,
      serviceName: "openbot",
      developerInstructions: SETUP_INSTRUCTIONS,
      config,
      environments: SETUP_THREAD_ENVIRONMENTS,
      dynamicTools: [BASTION_SETUP_DYNAMIC_TOOLS],
    });
    this.#client = client;
    this.#threadId = response.thread.id;
    this.#open = true;
    this.#emit();
    return this.snapshot();
  }

  async send(text: string): Promise<ConnectionSetupSnapshot> {
    const client = this.#client;
    const threadId = this.#threadId;
    if (!this.#open || !client || !threadId) throw new Error("Open Configure first.");
    if (this.#busy) throw new Error("The assistant is still answering.");
    const masked = redactText(text.trim());
    if (!masked) throw new Error("Write a message first.");
    this.#error = null;
    this.#busy = true;
    const id = `setup-user-${randomUUID()}`;
    this.#messages.push({ id, role: "user", text: masked, raw: masked, status: "completed" });
    this.#emit();
    try {
      const response = await client.request<TurnResponse>("turn/start", {
        threadId,
        input: [{ type: "text", text: masked }],
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly" },
      });
      if (this.#threadId === threadId && this.#busy) this.#activeTurnId = response.turn.id;
    } catch (error) {
      if (this.#threadId === threadId) {
        this.#busy = false;
        this.#error = redactError(error);
        this.#emit();
      }
      throw new Error(redactError(error));
    }
    return this.snapshot();
  }

  /** Saves the previewed connection. Only the UI calls this, after the user confirms. */
  async confirm(proposalId: string): Promise<McpConnection> {
    const proposal = this.#proposal;
    if (!this.#open || !proposal || proposal.preview.proposalId !== proposalId) {
      throw new Error("This preview is no longer current. Ask the assistant for a new one.");
    }
    const { preview } = proposal;
    // The proposal stays until the connection is stored, so a failed save can be retried.
    const saved = await this.#options.connections.add({
      name: preview.name,
      server: preview.server,
      tools: preview.tools,
      testRead: preview.testRead,
    });
    if (this.#proposal === proposal) {
      this.#proposal = null;
      this.#emit();
    }
    return this.#options.connections.test(saved.id);
  }

  async close(): Promise<void> {
    const client = this.#client;
    const threadId = this.#threadId;
    const turnId = this.#activeTurnId;
    this.#reset();
    this.#emit();
    if (client?.running && threadId && turnId) {
      await client.request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
    }
  }

  /** The Codex process behind the session stopped; the thread is gone with it. */
  handleClientExit(client: AgentClient): void {
    if (!this.#open || this.#client !== client) return;
    this.#client = null;
    this.#threadId = null;
    this.#activeTurnId = null;
    this.#busy = false;
    this.#proposal = null;
    this.#error = "Codex stopped. Close Configure and open it again.";
    this.#emit();
  }

  handleNotification(notification: AppServerNotification): void {
    const params = notification.params;
    switch (notification.method) {
      case "turn/started": {
        const turnId = getString(getRecord(params, "turn"), "id");
        if (turnId) this.#activeTurnId = turnId;
        return;
      }
      case "item/agentMessage/delta": {
        const itemId = getString(params, "itemId");
        const delta = getString(params, "delta");
        if (!itemId || delta === null) return;
        const message = this.#assistantMessage(itemId);
        message.raw += delta;
        message.text = redactText(message.raw);
        message.status = "streaming";
        this.#emit();
        return;
      }
      case "item/completed": {
        const item = getRecord(params, "item");
        const itemId = getString(item, "id");
        if (!itemId || item?.type !== "agentMessage") return;
        const message = this.#assistantMessage(itemId);
        const text = getString(item, "text");
        if (text !== null) message.raw = text;
        message.text = redactText(message.raw);
        message.status = "completed";
        this.#emit();
        return;
      }
      case "turn/completed": {
        const status = getString(getRecord(params, "turn"), "status") ?? "completed";
        this.#activeTurnId = null;
        this.#busy = false;
        for (const message of this.#messages) {
          if (message.status === "streaming") {
            message.status = status === "failed" ? "failed" : "completed";
          }
        }
        if (status === "failed" && !this.#error) this.#error = "The assistant could not finish.";
        this.#emit();
        return;
      }
      case "error": {
        if (isRecord(params) && params.willRetry === true) return;
        // Codex 0.144.1 sends { error: { message } }; older versions sent { message }.
        this.#error = redactText(
          getString(getRecord(params, "error"), "message") ??
            getString(params, "message") ??
            "The assistant reported an error.",
        );
        this.#emit();
        return;
      }
    }
  }

  async handleTool(params: DynamicToolCallParams): Promise<DynamicToolResult> {
    if (!this.#threadId || params.threadId !== this.#threadId) {
      return textResult(false, "bastion_setup tools are only available to the setup assistant.");
    }
    try {
      if (params.tool === "list_codex_mcp_servers") return await this.#listServers();
      if (params.tool === "propose_connection") return await this.#propose(params.arguments);
      return textResult(false, `Unsupported ${BASTION_SETUP_NAMESPACE} tool: ${params.tool}`);
    } catch (error) {
      return textResult(false, `Codex could not be reached: ${redactError(error)}`);
    }
  }

  async #listServers(): Promise<DynamicToolResult> {
    const servers = await this.#options.bridge.listServers();
    const summary = {
      searched: `Codex App Server, ${servers.length} MCP server${servers.length === 1 ? "" : "s"}`,
      servers: servers.map((server) => ({
        name: server.name,
        title: server.title,
        needsSignIn: server.needsSignIn,
        toolsError: server.toolsError,
        tools: server.tools,
      })),
    };
    return textResult(true, JSON.stringify(redactSecrets(summary)));
  }

  async #propose(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const serverName = typeof args.server === "string" ? args.server.trim() : "";
    const testTool = typeof args.testTool === "string" ? args.testTool.trim() : "";
    const servers = await this.#options.bridge.listServers();
    const server = servers.find((candidate) => candidate.name === serverName);
    if (!server) {
      return textResult(
        false,
        `Codex has no MCP server named "${serverName}". Codex App Server lists: ${listNames(servers)}. Nothing was saved.`,
      );
    }
    if (!server.tools.some((tool) => tool.name === testTool)) {
      return textResult(
        false,
        `${server.name} has no tool named "${testTool}". Its tools: ${server.tools.map((tool) => tool.name).join(", ") || "none"}.`,
      );
    }
    if (server.unsafeTools.includes(testTool)) {
      return textResult(
        false,
        `${testTool} is marked by ${server.name} as a tool that changes or deletes data. Choose a read-only tool (one that lists, gets, reads or searches) for the test read.`,
      );
    }
    const testArguments = isRecord(args.testArguments) ? args.testArguments : {};
    const credential = findCredentialArgument(testArguments);
    if (credential) {
      return textResult(
        false,
        `The test argument "${credential}" looks like a credential. Bastion never stores credentials: Codex keeps the sign-in. Propose the test read again without credential arguments.`,
      );
    }
    const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
    // Test arguments are functional values (ids, queries, limits): kept verbatim, never masked.
    const preview: ConnectionPreview = {
      ...redactSecrets({
        proposalId: `proposal_${randomUUID()}`,
        name: (name ?? server.title ?? server.name).slice(0, 120),
        origin: "codex" as const,
        server: server.name,
        via: VIA_CODEX,
        tools: server.tools,
      }),
      testRead: { tool: testTool, arguments: structuredClone(testArguments) },
    };
    this.#proposal = { preview };
    this.#emit();
    return textResult(
      true,
      "Preview shown; waiting for the user's confirmation in the UI. Nothing is saved until the user confirms.",
    );
  }

  #assistantMessage(itemId: string): SetupMessageState {
    let message = this.#messages.find((candidate) => candidate.id === itemId);
    if (!message) {
      message = { id: itemId, role: "assistant", text: "", raw: "", status: "streaming" };
      this.#messages.push(message);
    }
    return message;
  }

  #reset(): void {
    this.#open = false;
    this.#client = null;
    this.#threadId = null;
    this.#activeTurnId = null;
    this.#busy = false;
    this.#messages = [];
    this.#proposal = null;
    this.#error = null;
  }

  #emit(): void {
    this.#options.onChanged(this.snapshot());
  }
}

function listNames(servers: OriginServer[]): string {
  return servers.length ? servers.map((server) => server.name).join(", ") : "no servers";
}

function textResult(success: boolean, text: string): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}
