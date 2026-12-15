import { randomUUID } from "node:crypto";
import type {
  ConnectionAppScope,
  ConnectionPreview,
  ConnectionPreviewItem,
  ConnectionPreviewRejection,
  ConnectionSetupMessage,
  ConnectionSetupSnapshot,
  ConnectionTestRead,
  DirectAddStage,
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
  isCodexInternalServer,
  type OriginServer,
  type OriginTool,
  scopedTools,
  toConnectionTool,
} from "./codex-origin";
import type { ConnectionsService } from "./connections-service";
import { targetCarriesSecret } from "./direct-flow";
import { findCredentialArgument, redactError, redactSecrets, redactText } from "./redact";
import { hasWriteName, MAX_TEST_CANDIDATES, pickTestCandidates } from "./test-candidates";

export const BASTION_SETUP_NAMESPACE = "bastion_setup";

const VIA_CODEX = "Through origin: Codex App Server";
const NO_PREVIEW = "No preview was created:";
const MAX_BATCH_ITEMS = 100;
/** Test reads of a confirmed batch run this many at a time. */
export const TEST_CONCURRENCY = 3;

export const BASTION_SETUP_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_SETUP_NAMESPACE,
  description:
    "Find MCP servers configured in Codex and propose one, or all of them, for the user to link in Bastion; or open Bastion's add dialog for a server given by its address or command.",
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
            description:
              "Optional: a read-only tool of that server (and app) for the test read. Omit it and Bastion picks a safe read-only tool that needs no input. Give it (with testArguments) only when you know valid arguments; an invalid choice is replaced by Bastion's pick.",
          },
          testArguments: {
            type: "object",
            description:
              "Arguments for the test read, using the exact property names of the tool's inputSchema. Never include credentials.",
          },
        },
        required: ["server"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "propose_connections",
      description:
        "Show the user one preview with several connections at once, for example every MCP server Codex offers. One item per server, and one item per app for a server that bundles apps. A new call replaces the whole preview. Nothing is saved until the user confirms in the Bastion UI.",
      inputSchema: {
        type: "object",
        properties: {
          items: {
            type: "array",
            minItems: 1,
            maxItems: MAX_BATCH_ITEMS,
            items: {
              type: "object",
              properties: {
                server: {
                  type: "string",
                  description: "Exact server name from list_codex_mcp_servers.",
                },
                app: {
                  type: "string",
                  description:
                    "Required for a server that bundles apps: the id or name of one of its apps.",
                },
                name: { type: "string", description: "Short display name for the connection." },
                testTool: {
                  type: "string",
                  description:
                    "Optional: a read-only tool of that server (and app) for the test read. Omit it and Bastion picks a safe read-only tool that needs no input. Give it (with testArguments) only when you know valid arguments; an invalid choice is replaced by Bastion's pick.",
                },
                testArguments: {
                  type: "object",
                  description:
                    "Arguments for the test read, using the exact property names of the tool's inputSchema. Never include credentials.",
                },
              },
              required: ["server"],
              additionalProperties: false,
            },
          },
        },
        required: ["items"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "propose_direct_connection",
      description:
        "Open Bastion's add dialog, prefilled, for an MCP server configured directly in Bastion: its address (https://…) or the command that starts it (for example npx -y @scope/server@1.2.3). The user signs in or enters any key in the dialog's secure field. Nothing is saved until the user confirms in the dialog. Never put a key, token or password in target.",
      inputSchema: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description:
              "The server's address or start command, without any key, token or password (a variable the command needs is named only, e.g. GITHUB_TOKEN= npx …).",
          },
        },
        required: ["target"],
        additionalProperties: false,
      },
    },
  ],
} as const;

/** Refusal of a target that carries a credential; never quotes the target. */
export const DIRECT_TARGET_SECRET_REFUSED =
  "Nothing was opened: what you proposed carries a key, token or password. Never put credentials in chat or in a proposal. Propose the address or command without the secret (name a variable the command needs, e.g. GITHUB_TOKEN= npx …), and tell the user to enter the secret in the add dialog's secure field, or to paste the full address there themselves.";

export const SETUP_INSTRUCTIONS = [
  "You are Bastion's connection setup assistant. You help the user link an MCP server that is already configured and signed in inside another app (the origin) so every Bastion agent can use it.",
  "The only origin app is Codex: Bastion calls the server through the Codex App Server, and Codex keeps the sign-in and renews credentials. Bastion stores only a reference to the server, never credentials.",
  `The user can also add a server directly in Bastion, by its address (an https URL) or by the command that starts it on this computer. When the user gives an address or a command, or the server they want is not in Codex but they know its address or command, call ${BASTION_SETUP_NAMESPACE}.propose_direct_connection with that target. Bastion opens its add dialog prefilled; there the user signs in through the browser or enters a key in a secure field, reviews the tools and confirms. Never ask for keys, tokens or passwords in chat and never put one in target: a variable a command needs is named only (GITHUB_TOKEN= npx …) and its value goes in the dialog's secure field. If propose_direct_connection refuses a target, do not repeat the target back.`,
  "The user does not need to know what MCP is. Explain briefly in plain words when it helps.",
  `Always call ${BASTION_SETUP_NAMESPACE}.list_codex_mcp_servers before answering a request for a server. Match the request against server names, titles, app names and tool names.`,
  "If nothing matches, say that nothing was saved, what you searched for and where: the Codex App Server and the names of the servers it listed (or that it listed none).",
  "Some servers bundle many apps (for example `codex_apps`, which holds every ChatGPT app the user connected). For those, always link only the app the user asked for: pass it as `app` to propose_connection. Never propose a whole bundle server.",
  `When you find the server, call ${BASTION_SETUP_NAMESPACE}.propose_connection with its exact name. You may omit testTool: Bastion picks a safe test read automatically (read-only tools that need no input, such as ones that list, show the profile or show recent items) and tries up to three in order. Pass testTool and testArguments only when the server has no such tool and you know valid arguments: build them from the tool's inputSchema with its exact property names and every required property (use ${BASTION_SETUP_NAMESPACE}.describe_tool when the schema is summarized). Never invent ids.`,
  `When the user asks for every MCP (all, everything) from Codex, call ${BASTION_SETUP_NAMESPACE}.list_codex_mcp_servers, then call ${BASTION_SETUP_NAMESPACE}.propose_connections ONCE with one item per server, and one item per app of a server that bundles apps (never an item for the whole bundle). Omit testTool: Bastion picks a safe test read for each item. If Bastion reports that an item has no test read, you may add a read-only testTool with valid testArguments for it.`,
  "Servers that are part of Codex itself and run code or control the computer (for example node_repl, cua_repl, computer-use, codex_app) are never offered: do not propose them, and tell the user they are left out if they ask.",
  "In a batch preview Bastion leaves risky items (payments or finance, device control, safety settings) unchecked; the user can still check them in the preview.",
  "If propose_connections reports rejected items, fix them and call it again with the full list (a new call replaces the preview), or tell the user which items were left out and why.",
  "Only after propose_connection or propose_connections returns success, tell the user to review and confirm the preview card. If it returns an error, fix the proposal and call it again, or explain the problem; never say a preview is ready when the call failed. Never claim that the connection is saved: only the user's confirmation in the UI saves it.",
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
  /** Set while a confirm saves this preview, so a second confirm cannot save it again. */
  claimed: boolean;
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
  #tests: Promise<McpConnection[]> = Promise.resolve([]);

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

  /**
   * Saves the selected preview items (all when itemIds is omitted). Only the UI calls this, after
   * the user confirms. It returns once every item is stored in the "testing" state; the test reads
   * then run TEST_CONCURRENCY at a time and each lands its own state (see testsSettled).
   */
  async confirm(proposalId: string, itemIds?: readonly string[]): Promise<McpConnection[]> {
    const proposal = this.#proposal;
    if (!this.#open || !proposal || proposal.preview.proposalId !== proposalId) {
      throw new Error("This preview is no longer current. Ask the assistant for a new one.");
    }
    if (proposal.claimed) throw new Error("This preview is already being saved.");
    const { items } = proposal.preview;
    const wanted = itemIds ? new Set(itemIds) : null;
    if (wanted && [...wanted].some((id) => !items.some((item) => item.itemId === id))) {
      throw new Error("This preview is no longer current. Ask the assistant for a new one.");
    }
    const selected = wanted ? items.filter((item) => wanted.has(item.itemId)) : items;
    if (!selected.length) throw new Error("Select at least one connection to save.");
    // Claimed before the first await, so a concurrent confirm is refused. The proposal stays until
    // every connection is stored, so a failed save releases it for a retry (saving is an upsert:
    // items saved before the failure keep their id).
    proposal.claimed = true;
    const saved: McpConnection[] = [];
    try {
      for (const item of selected) {
        saved.push(
          await this.#options.connections.add({
            name: item.name,
            server: item.server,
            app: item.app,
            tools: item.tools,
            testRead: item.testRead,
            testCandidates: item.testCandidates,
          }),
        );
      }
    } catch (error) {
      proposal.claimed = false;
      throw error;
    }
    if (this.#proposal === proposal) {
      this.#proposal = null;
      this.#emit();
    }
    this.#tests = runLimited(
      saved.map((connection, index) => ({
        key: selected[index]?.server ?? connection.id,
        run: () => this.#options.connections.test(connection.id),
      })),
      TEST_CONCURRENCY,
    );
    return saved;
  }

  /** The test reads started by the last confirm, each settled with its own state. */
  testsSettled(): Promise<McpConnection[]> {
    return this.#tests;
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
      if (params.tool === "propose_connection" || params.tool === "propose_connections") {
        const result =
          params.tool === "propose_connection"
            ? await this.#propose(params.arguments)
            : await this.#proposeBatch(params.arguments);
        // The user sees why no card appeared, even if the assistant says otherwise.
        if (!result.success) this.#error = `${NO_PREVIEW} ${resultText(result)}`;
        else if (this.#error?.startsWith(NO_PREVIEW)) this.#error = null;
        this.#emit();
        return result;
      }
      if (params.tool === "propose_direct_connection") {
        return await this.#proposeDirect(params.arguments);
      }
      return textResult(false, `Unsupported ${BASTION_SETUP_NAMESPACE} tool: ${params.tool}`);
    } catch (error) {
      return textResult(false, `Codex could not be reached: ${redactError(error)}`);
    }
  }

  /**
   * Opens the direct add flow, prefilled, so the panel shows its dialog. Its only effect is that
   * start: the person continues (and enters any secret) in the dialog. A target that carries a
   * credential is refused without being repeated.
   */
  async #proposeDirect(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const target = typeof args.target === "string" ? args.target.trim() : "";
    if (!target) {
      return textResult(false, "Pass target: the server's address or the command that starts it.");
    }
    if (target.length > 2_000) return textResult(false, "The target is too long.");
    if (targetCarriesSecret(target)) return textResult(false, DIRECT_TARGET_SECRET_REFUSED);
    let direct: ConnectionsService["direct"];
    try {
      direct = this.#options.connections.direct;
    } catch {
      return textResult(
        false,
        "Adding a server directly is not available in this build of Bastion.",
      );
    }
    const current = direct.snapshot();
    if (current && current.stage !== "failed") {
      return textResult(
        false,
        "The user is already adding a server in the dialog. Ask them to finish or cancel it first.",
      );
    }
    // A local address is not contacted on the assistant's word: the person continues first.
    const flow = await direct.start(target, null, { confirmLocal: true });
    return textResult(
      flow.stage !== "failed",
      [
        flow.stage === "failed"
          ? "Bastion opened the add dialog, but it cannot add this server."
          : "Bastion opened the add dialog for this server.",
        `Step: ${DIRECT_STAGE_HINTS[flow.stage] ?? flow.stage}.`,
        flow.error ? `Bastion says: ${redactText(flow.error)}` : null,
        "Tell the user to continue in the dialog. Nothing is saved until they confirm there; never ask them for keys in chat.",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  async #listServers(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const onlyServer = typeof args.server === "string" ? args.server.trim() : "";
    const onlyApp = typeof args.app === "string" ? args.app.trim() : "";
    const listed = await this.#options.bridge.listServers();
    const all = listed.filter((server) => !isCodexInternalServer(server));
    const internal = listed.filter(isCodexInternalServer);
    const servers = onlyServer ? all.filter((server) => server.name === onlyServer) : all;
    const internalAsked = onlyServer ? internal.find((server) => server.name === onlyServer) : null;
    const summary = {
      searched: `Codex App Server, ${all.length} MCP server${all.length === 1 ? "" : "s"}`,
      ...(internalAsked
        ? { error: internalServerError(internalAsked) }
        : onlyServer && !servers.length
          ? { error: redactText(`No server named "${onlyServer}". Servers: ${listNames(all)}.`) }
          : {}),
      ...(internal.length
        ? {
            notOffered: `Internal to Codex (they run code or control the computer), never offered: ${listNames(internal)}.`,
          }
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
    const listed = await this.#options.bridge.listServers();
    const servers = listed.filter((server) => !isCodexInternalServer(server));
    const internal = listed.find(
      (candidate) => candidate.name === serverName && isCodexInternalServer(candidate),
    );
    if (internal) return textResult(false, internalServerError(internal));
    const server = servers.find((candidate) => candidate.name === serverName);
    if (!server) {
      return textResult(
        false,
        `Codex has no MCP server named "${redactText(serverName)}". Codex App Server lists: ${listNames(servers)}.`,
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
    const servers = await this.#options.bridge.listServers();
    const built = buildItem(args, servers, true);
    if ("error" in built) return textResult(false, built.error);
    this.#setPreview([built.item], []);
    return textResult(
      true,
      [
        "Preview shown; waiting for the user's confirmation in the UI. Nothing is saved until the user confirms.",
        built.note ?? "",
        testReadLine(built.item),
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  /**
   * Rule: each item is checked like a single proposal. Valid items go to the preview; invalid ones
   * are left out and named in the result so the model can fix them and propose the full list
   * again. The call fails only when no item is valid.
   */
  async #proposeBatch(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const requested = Array.isArray(args.items) ? args.items : [];
    if (!requested.length) {
      return textResult(false, "Pass items: one entry per server, or per app of a bundle server.");
    }
    if (requested.length > MAX_BATCH_ITEMS) {
      return textResult(false, `Propose at most ${MAX_BATCH_ITEMS} items at once.`);
    }
    const servers = await this.#options.bridge.listServers();
    const items: ConnectionPreviewItem[] = [];
    const rejected: ConnectionPreviewRejection[] = [];
    const seen = new Set<string>();
    const notes: string[] = [];
    for (const entry of requested) {
      const record = isRecord(entry) ? entry : {};
      const label = itemLabel(record);
      const built = buildItem(record, servers, false);
      if ("error" in built) {
        rejected.push({ name: label, reason: built.error });
        continue;
      }
      const key = `${built.item.server}\u0000${built.item.app?.id ?? ""}`;
      if (seen.has(key)) {
        rejected.push({ name: label, reason: "Duplicate of an earlier item in this list." });
        continue;
      }
      seen.add(key);
      items.push(built.item);
      if (built.note) notes.push(`- ${built.item.name}: ${built.note}`);
    }
    if (!items.length) {
      return textResult(
        false,
        `No item could be proposed:\n${rejected.map((item) => `- ${item.name}: ${item.reason}`).join("\n")}`,
      );
    }
    this.#setPreview(items, rejected);
    const noTest = items.filter((item) => !item.testRead && !item.needsSignIn);
    const signIn = items.filter((item) => item.needsSignIn);
    const unchecked = items.filter((item) => !item.defaultSelected);
    const bastionPicks = items.filter((item) => item.testReadSource === "bastion");
    const lines = [
      `Preview shown with ${items.length} connection${items.length === 1 ? "" : "s"}; waiting for the user's confirmation in the UI. Nothing is saved until the user confirms.`,
      signIn.length ? `Need sign-in at Codex: ${signIn.map((item) => item.name).join(", ")}.` : "",
      notes.length
        ? `Test reads Bastion replaced (the user's preview shows Bastion's pick):\n${notes.join("\n")}`
        : "",
      bastionPicks.length
        ? `Test reads picked by Bastion (tried in order until one succeeds): ${bastionPicks.map((item) => `${item.name} → ${item.testCandidates.map((candidate) => mask(candidate.tool)).join(", ")}`).join("; ")}.`
        : "",
      noTest.length
        ? `No test read, so they will be saved as unavailable: ${noTest.map((item) => item.name).join(", ")}.`
        : "",
      unchecked.length
        ? `Unchecked by default because they are risky (the user can still check them): ${unchecked.map((item) => `${item.name} (${item.risk})`).join(", ")}.`
        : "",
      rejected.length
        ? `Left out of the preview (fix them and call propose_connections again with the full list):\n${rejected.map((item) => `- ${item.name}: ${item.reason}`).join("\n")}`
        : "",
    ].filter(Boolean);
    return textResult(true, lines.join("\n"));
  }

  #setPreview(items: ConnectionPreviewItem[], rejected: ConnectionPreviewRejection[]): void {
    this.#proposal = {
      preview: {
        proposalId: `proposal_${randomUUID()}`,
        origin: "codex",
        via: VIA_CODEX,
        items,
        // Labels and reasons are already masked where untrusted text enters them (itemLabel,
        // buildItem): masking Bastion's own wording would hide words such as "credentials".
        rejected: rejected.map((item) => ({
          name: item.name.slice(0, 120),
          reason: item.reason.slice(0, 500),
        })),
      },
      claimed: false,
    };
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

/** What each step of the add dialog asks of the user, for the assistant's reply. */
const DIRECT_STAGE_HINTS: Partial<Record<DirectAddStage, string>> = {
  probing: "Bastion is checking what the server needs",
  "confirm-address":
    "the address is on the user's computer or local network; Bastion contacts it only after the user continues in the dialog",
  "confirm-open": "the server needs no sign-in; the user confirms to list its tools",
  "choose-method":
    "the user chooses in the dialog how the server connects (no sign-in, headers in secure fields, or a browser sign-in with their own app's Client ID); never ask for those values in the chat",
  "needs-key": "the server needs an access key, which the user enters in the secure field",
  "needs-login": "the server signs in through the browser (or takes an access key)",
  explained: "the dialog explains why Bastion cannot connect this way and what the user can do",
  "confirm-command":
    "the user reviews the command (and enters any values it needs in secure fields) before Bastion runs it",
  failed: "the dialog shows why; the user can edit the address or command",
};

function listNames(servers: OriginServer[]): string {
  return servers.length
    ? servers.map((server) => redactText(server.name)).join(", ")
    : "no servers";
}

function appNames(server: OriginServer): string {
  return (
    server.apps
      .map((app) => redactText(app.id === app.name ? app.id : `${app.name} (${app.id})`))
      .join(", ") || "none"
  );
}

function resultText(result: DynamicToolResult): string {
  const item = result.contentItems[0];
  // Proposal errors mask the untrusted values they quote (buildItem), not Bastion's own wording.
  return item?.type === "inputText" ? item.text : "The proposal was rejected.";
}

function textResult(success: boolean, text: string): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}

function mask(value: string): string {
  return redactText(value);
}

/** Tells the assistant which test reads Bastion will try for a single proposal. */
function testReadLine(item: ConnectionPreviewItem): string {
  if (!item.testCandidates.length) return "";
  const tools = item.testCandidates.map((candidate) => mask(candidate.tool)).join(", ");
  return item.testReadSource === "bastion"
    ? `Test read picked by Bastion (tried in order until one succeeds): ${tools}.`
    : `Test reads, tried in order until one succeeds: ${tools}.`;
}

type BuiltItem = { item: ConnectionPreviewItem; note?: string } | { error: string };

/**
 * Checks one proposed connection against what Codex lists: the server (and app) exists, a bundle
 * server is scoped to one app, the test tool is in scope and read-only, and its arguments match
 * its schema without credential-looking values. A batch item may leave out the test tool.
 */
function buildItem(
  args: Record<string, unknown>,
  servers: OriginServer[],
  requireTestTool: boolean,
): BuiltItem {
  const serverName = typeof args.server === "string" ? args.server.trim() : "";
  const testTool = typeof args.testTool === "string" ? args.testTool.trim() : "";
  const appQuery = typeof args.app === "string" ? args.app.trim() : "";
  // Error texts are Bastion's own wording; only the values they quote (from the model or the
  // server) are masked, so words such as "credentials" in the wording stay readable.
  const internal = servers.find(
    (candidate) => candidate.name === serverName && isCodexInternalServer(candidate),
  );
  if (internal) return { error: `${internalServerError(internal)} Nothing was saved.` };
  const offered = servers.filter((candidate) => !isCodexInternalServer(candidate));
  const server = offered.find((candidate) => candidate.name === serverName);
  if (!server) {
    return {
      error: `Codex has no MCP server named "${mask(serverName)}". Codex App Server lists: ${listNames(offered)}. Nothing was saved.`,
    };
  }
  const serverLabel = mask(server.name);
  const app = appQuery ? findApp(server, appQuery) : null;
  if (appQuery && !app) {
    return {
      error: `${serverLabel} has no app "${mask(appQuery)}". Its apps: ${appNames(server)}.`,
    };
  }
  if (!app && isAggregator(server)) {
    return {
      error: `${serverLabel} bundles apps. Pass app with the one the user asked for, so the connection covers only that app's tools. Its apps: ${appNames(server)}.`,
    };
  }
  const tools = scopedTools(server.tools, app);
  const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
  const scope = app ? `${serverLabel} (${mask(app.name)})` : serverLabel;
  const picked = pickTestCandidates(tools);
  let chosen: ConnectionTestRead | null = null;
  let note: string | undefined;
  if (testTool) {
    const testArguments = isRecord(args.testArguments) ? args.testArguments : {};
    // A credential in the arguments is always refused: it must never reach the preview or disk.
    const credential = findCredentialArgument(testArguments);
    if (credential) {
      return {
        error: `The test argument "${mask(credential)}" looks like a credential. Bastion never stores credentials: Codex keeps the sign-in. Propose the test read again without credential arguments.`,
      };
    }
    const problem = testReadProblem(tools, testTool, testArguments, scope, serverLabel);
    if (!problem) {
      // Test arguments are functional values (ids, queries, limits): kept verbatim, never masked.
      chosen = { tool: testTool, arguments: structuredClone(testArguments) };
    } else if (picked[0]) {
      note = `Bastion will pick ${mask(picked[0].tool)} instead because ${problem.reason}.`;
    } else {
      return { error: problem.error };
    }
  } else if (requireTestTool && !picked.length) {
    return {
      error: `${scope} has no read-only tool that needs no input, so Bastion cannot pick a test read. Pass testTool with testArguments built from its inputSchema. Its tools: ${tools.map((candidate) => mask(candidate.name)).join(", ") || "none"}.`,
    };
  }
  const testCandidates = [
    ...(chosen ? [chosen] : []),
    ...picked.filter((candidate) => candidate.tool !== chosen?.tool),
  ].slice(0, MAX_TEST_CANDIDATES);
  const testRead = testCandidates[0] ?? null;
  const risk = itemRisk(server, app);
  // The app scope is an identifier Bastion matches on, so it is not pattern-masked.
  return {
    item: {
      itemId: `item_${randomUUID()}`,
      ...redactSecrets({
        name: (name ?? app?.name ?? server.title ?? server.name).slice(0, 120),
        server: server.name,
        tools: tools.map(toConnectionTool),
      }),
      app: app ? { id: app.id, name: redactText(app.name) } : null,
      testRead,
      testCandidates,
      testReadSource: chosen ? "assistant" : testRead ? "bastion" : null,
      needsSignIn: server.needsSignIn,
      defaultSelected: risk === null,
      ...(risk ? { risk } : {}),
    },
    ...(note ? { note } : {}),
  };
}

/**
 * Why the assistant's test read cannot be used, or null when it can: the tool must be in scope,
 * never write (by annotation or by name) and get arguments that satisfy its schema, including
 * anyOf/oneOf groups. `error` is the full message when Bastion has nothing to pick instead;
 * `reason` completes "Bastion will pick … instead because …".
 */
function testReadProblem(
  tools: readonly OriginTool[],
  testTool: string,
  testArguments: Record<string, unknown>,
  scope: string,
  serverLabel: string,
): { error: string; reason: string } | null {
  const tool = tools.find((candidate) => candidate.name === testTool);
  if (!tool) {
    return {
      error: `${scope} has no tool named "${mask(testTool)}". Its tools: ${tools.map((candidate) => mask(candidate.name)).join(", ") || "none"}.`,
      reason: `${scope} has no tool named "${mask(testTool)}"`,
    };
  }
  if (tool.writes) {
    return {
      error: `${mask(testTool)} is marked by ${serverLabel} as a tool that changes or deletes data. Choose a read-only tool (one that lists, gets, reads or searches) for the test read.`,
      reason: `${mask(testTool)} is marked as a tool that changes or deletes data`,
    };
  }
  if (hasWriteName(testTool)) {
    return {
      error: `${mask(testTool)} looks by its name like a tool that changes data. Choose a read-only tool (one that lists, gets, reads or searches) for the test read.`,
      reason: `${mask(testTool)} looks by its name like a tool that changes data`,
    };
  }
  const check = checkArguments(tool.inputSchema, testArguments);
  if (check.missing.length || check.unknown.length || check.alternatives.length) {
    const problems = [
      check.missing.length ? `missing required ${mask(check.missing.join(", "))}` : "",
      check.unknown.length ? `unknown ${mask(check.unknown.join(", "))}` : "",
      ...check.alternatives.map((keys) => `needs one of ${mask(keys.join(", "))}`),
    ].filter(Boolean);
    const mismatch = `the test arguments don't match ${mask(testTool)}'s inputSchema: ${problems.join("; ")}`;
    return {
      error: `The test arguments don't match ${mask(testTool)}'s inputSchema: ${problems.join("; ")}. Its properties: ${mask(check.expected.join(", ")) || "none"}. Propose again with corrected testArguments.`,
      reason: mismatch,
    };
  }
  return null;
}

function internalServerError(server: OriginServer): string {
  return `${redactText(server.name)} is part of Codex itself: it runs code or controls this computer, so Bastion does not offer it as a connection.`;
}

/**
 * Keywords that make a preview item risky, so the batch preview leaves it unchecked (the user can
 * still check it). Each keyword matches whole words of the server name, title, app id and app
 * name (case-insensitive; snake_case, kebab-case and camelCase split into words), alone or with a
 * plural "s"; a keyword with a space matches consecutive words. The first group that matches
 * gives the reason shown next to the item.
 */
export const RISK_KEYWORDS: ReadonlyArray<{ reason: string; keywords: readonly string[] }> = [
  {
    reason: "Payments or finance",
    keywords: [
      "pay",
      "payment",
      "picpay",
      "paypal",
      "stripe",
      "pix",
      "bank",
      "banking",
      "invest",
      "investment",
      "wallet",
      "card",
      "finance",
      "booking",
      "crypto",
      "broker",
    ],
  },
  {
    reason: "Runs code or controls the device",
    keywords: ["repl", "shell", "terminal", "computer use", "browser use", "remote control"],
  },
  {
    reason: "Changes safety settings",
    keywords: ["safety settings", "parental", "parental controls"],
  },
];

function words(value: string): string[] {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function hasKeyword(tokens: readonly string[], keyword: string): boolean {
  const parts = keyword.split(" ");
  const last = parts.length - 1;
  for (let start = 0; start + last < tokens.length; start += 1) {
    const match = parts.every((part, index) => {
      const token = tokens[start + index];
      return token === part || (index === last && token === `${part}s`);
    });
    if (match) return true;
  }
  return false;
}

/** Why a preview item is risky (see RISK_KEYWORDS), or null. */
export function itemRisk(
  server: Pick<OriginServer, "name" | "title">,
  app: ConnectionAppScope | null,
): string | null {
  // Each source is split on its own, so a phrase never spans two of them.
  const sources = (app ? [app.id, app.name] : [server.name, server.title ?? ""]).map(words);
  for (const group of RISK_KEYWORDS) {
    if (group.keywords.some((keyword) => sources.some((tokens) => hasKeyword(tokens, keyword)))) {
      return group.reason;
    }
  }
  return null;
}

function itemLabel(args: Record<string, unknown>): string {
  const server = typeof args.server === "string" && args.server.trim() ? args.server.trim() : "?";
  const app = typeof args.app === "string" && args.app.trim() ? ` · ${args.app.trim()}` : "";
  const name = typeof args.name === "string" && args.name.trim() ? `${args.name.trim()} ` : "";
  return redactText(name ? `${name}(${server}${app})` : `${server}${app}`);
}

/**
 * Runs tasks at most `limit` at a time; a failed task never stops the others. Tasks that share a
 * key (a server) run one after another in one slot, so a slot never idles waiting on a server
 * that another slot is testing (ConnectionsService runs one test read per server at a time).
 */
async function runLimited<T>(
  tasks: Array<{ key: string; run: () => Promise<T> }>,
  limit: number,
): Promise<T[]> {
  const results: T[] = [];
  const groups = new Map<string, number[]>();
  tasks.forEach((task, index) => {
    const group = groups.get(task.key);
    if (group) group.push(index);
    else groups.set(task.key, [index]);
  });
  const queue = [...groups.values()];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < queue.length) {
      for (const index of queue[next++] ?? []) {
        try {
          results[index] = await tasks[index].run();
        } catch (error) {
          console.warn(`Bastion connection test failed: ${redactError(error)}`);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, worker));
  return results.filter((result) => result !== undefined);
}
