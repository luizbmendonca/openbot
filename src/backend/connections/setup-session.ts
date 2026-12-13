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
import {
  type CodexClientResolver,
  type CodexOriginBridge,
  checkArguments,
  compactSchema,
  findApp,
  isAggregator,
  type OriginServer,
  scopedTools,
  toConnectionTool,
} from "./codex-origin";
import type { ConnectionsService } from "./connections-service";
import { findCredentialArgument, redactError, redactSecrets, redactText } from "./redact";

export const BASTION_SETUP_NAMESPACE = "bastion_setup";

const VIA_CODEX = "Through origin: Codex App Server";
const NO_PREVIEW = "No preview was created:";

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
        "List the MCP servers the installed Codex offers, with their tools (including input schemas) and whether Codex reports they need sign-in. A server that bundles several apps lists its apps instead of its tools until you pass server and app. Secret values are masked.",
      inputSchema: {
        type: "object",
        properties: {
          server: { type: "string", description: "Only list this server." },
          app: {
            type: "string",
            description:
              "Only list the tools of this app (id or name) of a server that bundles several apps.",
          },
        },
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "describe_tool",
      description: "Show one tool's full input schema (masked), to build valid test arguments.",
      inputSchema: {
        type: "object",
        properties: {
          server: { type: "string", description: "Exact server name." },
          tool: { type: "string", description: "Exact tool name." },
        },
        required: ["server", "tool"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "propose_connection",
      description:
        "Show the user a preview of linking one Codex MCP server, or one app of a server that bundles several. Nothing is saved until the user confirms the preview in the Bastion UI.",
      inputSchema: {
        type: "object",
        properties: {
          server: { type: "string", description: "Exact server name from list_codex_mcp_servers." },
          app: {
            type: "string",
            description:
              "Required when the server bundles apps (for example codex_apps), even a single one: the id or name of the one app the user asked for. The connection then covers only that app's tools.",
          },
          name: { type: "string", description: "Short display name for the connection." },
          testTool: {
            type: "string",
            description: "A read-only tool of that server (and app) used for the test read.",
          },
          testArguments: {
            type: "object",
            description:
              "Arguments for the test read, using the exact property names of the tool's inputSchema. Never include credentials.",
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
  `Always call ${BASTION_SETUP_NAMESPACE}.list_codex_mcp_servers before answering a request for a server. Match the request against server names, titles, app names and tool names.`,
  "If nothing matches, say that nothing was saved, what you searched for and where: the Codex App Server and the names of the servers it listed (or that it listed none).",
  "Some servers bundle many apps (for example `codex_apps`, which holds every ChatGPT app the user connected). For those, always link only the app the user asked for: pass it as `app` to propose_connection. Never propose a whole bundle server.",
  `When you find the server, call ${BASTION_SETUP_NAMESPACE}.propose_connection with its exact name, a read-only tool (for example one that lists, gets, reads or searches) and harmless test arguments. Build the test arguments from the tool's inputSchema with its exact property names and every required property; use ${BASTION_SETUP_NAMESPACE}.describe_tool when the schema is summarized.`,
  "Only after propose_connection returns success, tell the user to review and confirm the preview card. If it returns an error, fix the proposal and call it again, or explain the problem; never say a preview is ready when the call failed. Never claim that the connection is saved: only the user's confirmation in the UI saves it.",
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
//
// The rest keeps the assistant from calling the user's MCP tools directly (listing and test reads
// use the bridge thread instead). MCP servers that come from plugins (cua_repl, node_repl,
// computer-use…) and Codex Apps (`codex_apps`) are not entries in config.toml, so
// `mcp_servers.<name>.enabled` cannot reach them: Codex rejects such an override with "invalid
// transport in `mcp_servers.<name>`". features.plugins=false drops every plugin's MCP servers
// and features.apps=false drops codex_apps. Verified against Codex 0.144.1 and 0.171.0 with a
// local plugin MCP server; unknown feature keys only log a warning.
export const SETUP_CONFIG_OVERRIDES: Readonly<Record<string, boolean>> = {
  "features.shell_tool": false,
  "features.unified_exec": false,
  "features.multi_agent": false,
  "orchestrator.skills.enabled": false,
  "features.apps": false,
  "features.plugins": false,
  "features.computer_use": false,
  "features.browser_use": false,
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
 * The setup thread's config. Servers declared in the user's Codex config (from config/read) are
 * turned off by name; only those, because an override for an undeclared server makes Codex refuse
 * the thread. A declared name that cannot be a dotted config key is skipped and reported, never a
 * reason to refuse: the setup thread is read-only and has no command execution.
 */
export function setupConfig(declaredServers: readonly string[] | null): {
  config: Record<string, boolean>;
  skipped: string[];
} {
  const config: Record<string, boolean> = { ...SETUP_CONFIG_OVERRIDES };
  const skipped: string[] = [];
  for (const name of declaredServers ?? []) {
    if (CONFIG_SAFE_SERVER.test(name)) config[`mcp_servers.${name}.enabled`] = false;
    else skipped.push(name);
  }
  return { config, skipped };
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
  #serversLeftEnabled: string[] = [];

  constructor(options: SetupSessionOptions) {
    this.#options = options;
  }

  get threadId(): string | null {
    return this.#threadId;
  }

  /**
   * MCP servers Codex still reports with tools on the setup thread after Bastion turned off what
   * it could (best effort, filled in shortly after start).
   */
  get serversLeftEnabled(): string[] {
    return [...this.#serversLeftEnabled];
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
    // Turning the user's MCP servers off is best effort: if Codex cannot report its config, the
    // thread still starts with plugins and apps off (it is read-only and has no command tools).
    const declared = await this.#options.bridge
      .declaredServers(this.#options.cwd)
      .catch(() => null);
    const { config, skipped } = setupConfig(declared);
    let response: ThreadResponse;
    try {
      response = await client.request<ThreadResponse>("thread/start", {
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
    } catch (error) {
      this.#error = `Bastion couldn't open the setup assistant: ${redactError(error)}`;
      this.#emit();
      throw new Error(this.#error);
    }
    this.#client = client;
    this.#threadId = response.thread.id;
    this.#open = true;
    this.#serversLeftEnabled = skipped;
    void this.#recordServersLeftEnabled(response.thread.id, skipped);
    this.#emit();
    return this.snapshot();
  }

  async #recordServersLeftEnabled(threadId: string, skipped: string[]): Promise<void> {
    try {
      const enabled = await this.#options.bridge.enabledServersOnThread(threadId);
      if (this.#threadId !== threadId) return;
      this.#serversLeftEnabled = [...new Set([...skipped, ...enabled])];
    } catch {
      // Older Codex versions may not scope the list to a thread; keep what is known.
    }
    if (this.#serversLeftEnabled.length) {
      console.warn(
        `Bastion setup assistant: Codex still offers these MCP servers on the setup thread: ${this.#serversLeftEnabled.map(redactText).join(", ")}`,
      );
    }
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
      app: preview.app,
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
      if (params.tool === "list_codex_mcp_servers") {
        return await this.#listServers(params.arguments);
      }
      if (params.tool === "describe_tool") return await this.#describeTool(params.arguments);
      if (params.tool === "propose_connection") {
        const result = await this.#propose(params.arguments);
        // The user sees why no card appeared, even if the assistant says otherwise.
        if (!result.success) this.#error = `${NO_PREVIEW} ${resultText(result)}`;
        else if (this.#error?.startsWith(NO_PREVIEW)) this.#error = null;
        this.#emit();
        return result;
      }
      return textResult(false, `Unsupported ${BASTION_SETUP_NAMESPACE} tool: ${params.tool}`);
    } catch (error) {
      return textResult(false, `Codex could not be reached: ${redactError(error)}`);
    }
  }

  async #listServers(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const onlyServer = typeof args.server === "string" ? args.server.trim() : "";
    const onlyApp = typeof args.app === "string" ? args.app.trim() : "";
    const all = await this.#options.bridge.listServers();
    const servers = onlyServer ? all.filter((server) => server.name === onlyServer) : all;
    const summary = {
      searched: `Codex App Server, ${all.length} MCP server${all.length === 1 ? "" : "s"}`,
      ...(onlyServer && !servers.length
        ? { error: redactText(`No server named "${onlyServer}". Servers: ${listNames(all)}.`) }
        : {}),
      servers: servers.map((server) => {
        const base = redactSecrets({
          name: server.name,
          title: server.title,
          ...(server.pluginId ? { plugin: server.pluginId } : {}),
          needsSignIn: server.needsSignIn,
          toolsError: server.toolsError,
        });
        const app = onlyApp ? findApp(server, onlyApp) : null;
        if (isAggregator(server) && !app) {
          return {
            ...base,
            bundlesApps: true,
            note: `This server bundles ${server.apps.length} app${server.apps.length === 1 ? "" : "s"} (${server.tools.length} tools). Link only the app the user asked for: call list_codex_mcp_servers with server and app to see that app's tools, and pass app to propose_connection.`,
            ...(onlyApp ? { appError: `No app "${onlyApp}" in ${server.name}.` } : {}),
            // App ids are identifiers Bastion matches on, not secrets: kept unmasked.
            apps: server.apps.map((item) => ({ ...item, name: redactText(item.name) })),
          };
        }
        return {
          ...base,
          ...(app ? { app: { id: app.id, name: redactText(app.name) } } : {}),
          tools: redactSecrets(scopedTools(server.tools, app).map(toConnectionTool)),
        };
      }),
    };
    return textResult(true, JSON.stringify(summary));
  }

  async #describeTool(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const serverName = typeof args.server === "string" ? args.server.trim() : "";
    const toolName = typeof args.tool === "string" ? args.tool.trim() : "";
    const servers = await this.#options.bridge.listServers();
    const server = servers.find((candidate) => candidate.name === serverName);
    if (!server) {
      return textResult(
        false,
        `Codex has no MCP server named "${serverName}". Codex App Server lists: ${listNames(servers)}.`,
      );
    }
    const tool = server.tools.find((candidate) => candidate.name === toolName);
    if (!tool) return textResult(false, `${server.name} has no tool named "${toolName}".`);
    return textResult(
      true,
      JSON.stringify({
        ...redactSecrets({
          server: server.name,
          tool: tool.name,
          description: tool.description,
          ...(tool.writes ? { writes: true } : {}),
        }),
        ...(tool.app ? { app: { id: tool.app.id, name: redactText(tool.app.name) } } : {}),
        inputSchema: compactSchema(tool.inputSchema, 16_000),
      }),
    );
  }

  async #propose(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const serverName = typeof args.server === "string" ? args.server.trim() : "";
    const testTool = typeof args.testTool === "string" ? args.testTool.trim() : "";
    const appQuery = typeof args.app === "string" ? args.app.trim() : "";
    const servers = await this.#options.bridge.listServers();
    const server = servers.find((candidate) => candidate.name === serverName);
    if (!server) {
      return textResult(
        false,
        `Codex has no MCP server named "${serverName}". Codex App Server lists: ${listNames(servers)}. Nothing was saved.`,
      );
    }
    const app = appQuery ? findApp(server, appQuery) : null;
    if (appQuery && !app) {
      return textResult(
        false,
        `${server.name} has no app "${appQuery}". Its apps: ${appNames(server)}.`,
      );
    }
    if (!app && isAggregator(server)) {
      return textResult(
        false,
        `${server.name} bundles apps. Pass app with the one the user asked for, so the connection covers only that app's tools. Its apps: ${appNames(server)}.`,
      );
    }
    const tools = scopedTools(server.tools, app);
    const tool = tools.find((candidate) => candidate.name === testTool);
    if (!tool) {
      const scope = app ? `${server.name} (${app.name})` : server.name;
      return textResult(
        false,
        `${scope} has no tool named "${testTool}". Its tools: ${tools.map((candidate) => candidate.name).join(", ") || "none"}.`,
      );
    }
    if (tool.writes) {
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
    const check = checkArguments(tool.inputSchema, testArguments);
    if (check.missing.length || check.unknown.length) {
      const problems = [
        check.missing.length ? `missing required ${check.missing.join(", ")}` : "",
        check.unknown.length ? `unknown ${check.unknown.join(", ")}` : "",
      ].filter(Boolean);
      return textResult(
        false,
        redactText(
          `The test arguments don't match ${testTool}'s inputSchema: ${problems.join("; ")}. Its properties: ${check.expected.join(", ") || "none"}. Propose again with corrected testArguments.`,
        ),
      );
    }
    const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
    // Test arguments are functional values (ids, queries, limits): kept verbatim, never masked.
    // The app scope is an identifier Bastion matches on, so it is not pattern-masked either.
    const preview: ConnectionPreview = {
      ...redactSecrets({
        proposalId: `proposal_${randomUUID()}`,
        name: (name ?? app?.name ?? server.title ?? server.name).slice(0, 120),
        origin: "codex" as const,
        server: server.name,
        via: VIA_CODEX,
        tools: tools.map(toConnectionTool),
      }),
      app: app ? { id: app.id, name: redactText(app.name) } : null,
      testRead: { tool: testTool, arguments: structuredClone(testArguments) },
    };
    this.#proposal = { preview };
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
    this.#serversLeftEnabled = [];
  }

  #emit(): void {
    this.#options.onChanged(this.snapshot());
  }
}

function listNames(servers: OriginServer[]): string {
  return servers.length ? servers.map((server) => server.name).join(", ") : "no servers";
}

function appNames(server: OriginServer): string {
  return (
    server.apps
      .map((app) => (app.id === app.name ? app.id : `${app.name} (${app.id})`))
      .join(", ") || "none"
  );
}

function resultText(result: DynamicToolResult): string {
  const item = result.contentItems[0];
  return item?.type === "inputText" ? redactText(item.text) : "The proposal was rejected.";
}

function textResult(success: boolean, text: string): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}
