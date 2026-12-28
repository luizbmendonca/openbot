import { randomUUID } from "node:crypto";
import { DIRECT_REDIRECT_URL } from "../../shared/connections";
import type {
  ConnectionPreviewItem,
  ConnectionSetupMessage,
  ConnectionSetupSnapshot,
  DirectAddStage,
  McpConnection,
  OriginEntry,
  OriginSearch,
  OriginSummary,
} from "../../shared/ipc";
import {
  type CatalogEntry,
  catalogQuestion,
  SERVICE_CATALOG,
  searchCatalog,
} from "../../shared/service-catalog";
import type { AgentClient } from "../agent-client";
import { CODEX_AGENTS_SETTING_VERSION, codexIsAtLeast } from "../cli";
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
  compactSchema,
  findApp,
  isAggregator,
  isCodexInternalServer,
  scopedTools,
  toConnectionTool,
} from "./codex-origin";
import {
  CODEX_ORIGIN_ID,
  ConnectionProposals,
  internalServerError,
  listNames,
} from "./connection-proposals";
import type { ConnectionsService } from "./connections-service";
import { targetCarriesSecret } from "./direct-flow";
import type { ProgramOrigins } from "./origins/program-origins";
import { redactError, redactSecrets, redactText } from "./redact";

export { itemRisk, RISK_KEYWORDS, TEST_CONCURRENCY } from "./connection-proposals";

export const BASTION_SETUP_NAMESPACE = "bastion_setup";

const NO_PREVIEW = "No preview was created:";
const MAX_BATCH_ITEMS = 100;

export const BASTION_SETUP_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_SETUP_NAMESPACE,
  description:
    "Find MCP servers configured in Codex and propose one, or all of them, for the user to link in Bastion; look for MCP servers in other programs (Claude Desktop, Claude Code, Cursor, VS Code, a corporate tool's file); look up Bastion's catalog of known services and open one in the add dialog; or open Bastion's add dialog for a server given by its address or command.",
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
    {
      type: "function",
      name: "list_catalog",
      description:
        "List Bastion's catalog of known services (Google, Slack, Notion, GitHub…): what each asks of the user before connecting (sign-in, their own app, a key, admin approval…), its servers, what to ask the company admin, and why a service cannot connect here. Reads only.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Optional: the service or product the user names (for example Gmail, Slack); omit to list every entry.",
          },
        },
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "propose_catalog_service",
      description:
        "Open Bastion's add dialog on one catalog entry's details: its step-by-step guide (for a service that needs the user's own app, with Bastion's exact redirect URL), its servers and what it asks. The user continues there and enters any Client ID, secret or key in the dialog's secure fields. Nothing is saved until they confirm.",
      inputSchema: {
        type: "object",
        properties: {
          entryId: { type: "string", description: "The entry's id from list_catalog." },
        },
        required: ["entryId"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "list_origins",
      description:
        "List the origins Bastion knows (Codex and other programs found before) and the usual places of Claude Desktop, Claude Code, Cursor and VS Code, with what each place holds. Reads only; saves nothing.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      type: "function",
      name: "find_origin",
      description:
        "Look for the MCP servers of one program the user names. Bastion reads the program's configuration itself and returns masked entries (never secret values) and every place it searched. The program is saved as an origin only when MCP servers are found. For a program Bastion does not know (a corporate tool), pass path: the full path of its JSON configuration file inside the user's home folder, as the user gives it.",
      inputSchema: {
        type: "object",
        properties: {
          program: {
            type: "string",
            description:
              "The program's name as the user says it (Claude Desktop, Claude Code, Cursor, VS Code, or another).",
          },
          path: {
            type: "string",
            description:
              "Only when the user gives it: the full path (or ~/…) of the program's .json MCP configuration.",
          },
        },
        required: ["program"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "list_origin_servers",
      description:
        "List the MCP servers a known program origin declares (masked: names, command or address, secret names only) and what Bastion can do with each.",
      inputSchema: {
        type: "object",
        properties: {
          originId: { type: "string", description: "From list_origins or find_origin." },
        },
        required: ["originId"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "propose_direct_from_origin",
      description:
        "Open Bastion's add dialog for a server another program declares, with its command or address and the names of its secrets prefilled. The user enters every secret again in the dialog's secure field (Bastion never copies secrets from another program); nothing is saved until they confirm. The connection is then configured directly in Bastion.",
      inputSchema: {
        type: "object",
        properties: {
          originId: { type: "string" },
          server: { type: "string", description: "The server's name as listed." },
          scope: {
            type: "string",
            description: "Only when two entries share the name: the project (scope) listed.",
          },
        },
        required: ["originId", "server"],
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
  "The main origin app is Codex: Bastion calls the server through the Codex App Server, and Codex keeps the sign-in and renews credentials. Bastion stores only a reference to the server, never credentials.",
  `The user can also add a server directly in Bastion, by its address (an https URL) or by the command that starts it on this computer. When the user gives an address or a command, or the server they want is not in Codex but they know its address or command, call ${BASTION_SETUP_NAMESPACE}.propose_direct_connection with that target. Bastion opens its add dialog prefilled; there the user signs in through the browser or enters a key in a secure field, reviews the tools and confirms. Never ask for keys, tokens or passwords in chat and never put one in target: a variable a command needs is named only (GITHUB_TOKEN= npx …) and its value goes in the dialog's secure field. If propose_direct_connection refuses a target, do not repeat the target back.`,
  `Bastion has a catalog of known services (Google, Slack, Notion, GitHub, Linear, Atlassian, Stripe, Zapier, Home Assistant, local files, and services that cannot connect here such as Figma). When the user asks for a service by name, call ${BASTION_SETUP_NAMESPACE}.list_catalog with it too. If Codex already offers the server, linking it from Codex is fine. Otherwise, when the catalog has the service, call ${BASTION_SETUP_NAMESPACE}.propose_catalog_service with its id rather than guessing an address for propose_direct_connection: the catalog is a shortcut onto the same add dialog, with the service's guide and its read-only addresses.`,
  "For a catalog service that needs the user's own app, the dialog shows its step-by-step guide, the console link and Bastion's exact redirect URL; explain the steps in plain words when asked. The Client ID, the client secret, tokens and keys go only in the dialog's secure fields: never ask for them in chat.",
  "When a service depends on the company admin, tell the user exactly what to ask the admin (the entry's adminAsk). Never suggest a way around the admin or the service's rules.",
  "A closed entry (such as Figma) only accepts clients the service approved: explain why and give its origin path (connect it in an approved origin such as Codex, then link it from that origin here). An entry being checked (such as Microsoft 365) cannot connect from Bastion yet: say so and give its origin path. propose_catalog_service opens neither.",
  `Off the catalog: when propose_direct_connection reports that the server needs the user's own app, search the web for the service's official developer documentation (on the service's own domain) about creating an OAuth app or client, guide the user with it and cite the link. Give Bastion's exact redirect URL from the tool result (${DIRECT_REDIRECT_URL}). Never invent scopes: name only scopes the official documentation lists, or leave them empty. If you find no official documentation, say so instead of guessing.`,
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
  `Other programs can be origins too: Claude Desktop, Claude Code, Cursor, VS Code, or a corporate tool's JSON file. When the user names one, call ${BASTION_SETUP_NAMESPACE}.find_origin with the program (and path, only if the user gives one); Bastion reads the file itself and masks every secret. Use ${BASTION_SETUP_NAMESPACE}.list_origins to see what Bastion already knows and ${BASTION_SETUP_NAMESPACE}.list_origin_servers for a known origin's servers.`,
  `If find_origin finds nothing, tell the user that nothing was saved and exactly what Bastion searched and where (the places it returns), then offer to add the server directly by its address or command, or ask for the path of the program's configuration file.`,
  `A server from another program without secrets is linked by reference from the Connections screen: tell the user to use Link on that program's card, where Bastion shows the full command or address for review before it runs anything. When one has secrets (environment values, headers, keys), or the user prefers it, call ${BASTION_SETUP_NAMESPACE}.propose_direct_from_origin: the add dialog opens with the names prefilled and the user enters the values again in the secure field; it becomes a server configured directly in Bastion.`,
  `Claude Code plugins are read with Claude Code (find_origin "Claude Code"): each plugin's MCP servers appear labelled with the plugin, a plugin turned off in Claude Code is marked, and a plugin without MCP servers brings nothing. Bastion never installs or runs a plugin and never uses its skills, commands, hooks, agents or instructions: only its MCP servers. Codex plugins arrive with Codex's own servers (list_codex_mcp_servers, labelled with the plugin); one that needs sign-in can be set up directly when Codex declares its address, otherwise the user signs in at Codex first.`,
  "Connectors of claude.ai (the website, also shown in Claude Desktop) live in the user's Anthropic account, not in a local file: Bastion has no local way to link them. Say so plainly and offer to add the server directly by its address (the user signs in again in Bastion). Do not call find_origin for them.",
  "ChatGPT apps reach Bastion only through Codex, inside its codex_apps server: look for the app with list_codex_mcp_servers and link just that app. If it is not there, tell the user to connect the app in ChatGPT with the same account Codex uses, then ask again; Bastion cannot read ChatGPT itself.",
  "For a program Bastion does not know, call find_origin anyway: tell the user what Bastion searched and where (every place it returns), that nothing was saved, and offer to add the server directly or to give the path of the program's JSON configuration file.",
  "Never read, print or edit the origin's configuration or credential files, never run commands, and never ask the user for tokens, passwords or API keys. If the user pastes one, do not repeat it.",
  "Reply in the language the user writes in.",
].join("\n");

// The setup thread only needs its own dynamic tools. Turning off command execution keeps the
// model from reading origin config files (which would bypass Bastion's secret masking), and
// turning off sub-agents keeps it from reaching a shell through them. Verified against Codex
// 0.144.1: these keys remove exec_command/write_stdin from the model's tools, and
// orchestrator.skills.enabled=false removes skills__list/skills__read (exposed once the thread
// has no environment, see SETUP_THREAD_ENVIRONMENTS).
//
// features.multi_agent=false does not remove the sub-agent tools for every model: one whose data
// bundled with Codex says `multi_agent_version` "v1" or "v2", as gpt-5.6-luna and gpt-5.6-sol,
// keeps them (seen with Codex 0.144.1, 0.177.4 and 0.180.0). agents.enabled=false removes them, but
// Codex 0.144.6 and older refuse a thread that has it, so it is not here: `setupConfig` adds it from
// CODEX_AGENTS_SETTING_VERSION on.
//
// The rest keeps the assistant from calling the user's MCP tools directly (listing and test reads
// use the bridge thread instead). MCP servers that come from plugins (cua_repl, node_repl,
// computer-use…) and Codex Apps (`codex_apps`) are not entries in config.toml, so
// `mcp_servers.<name>.enabled` cannot reach them: Codex rejects such an override with "invalid
// transport in `mcp_servers.<name>`". features.plugins=false drops every plugin's MCP servers
// and features.apps=false drops codex_apps. Verified against Codex 0.144.1 and 0.171.0 with a
// local plugin MCP server; unknown feature keys only log a warning.
//
// Codex still reads older names of two features, and one that is true (in the person's own
// config.toml, or in a setting Codex was started with) wins over the newer name set to false:
// `connectors` for apps and `memory_tool` for memories. So both names are given. Codex's own
// memory is off because its summary of the person's other work would go into every request of the
// thread. The older names and the memory: seen with Codex 0.144.1, 0.177.4 and 0.180.0.
//
// With Codex's own provider the model is also given web search and image generation, which none of
// these threads needs. The words of a search are the model's own and go to the provider, so in
// memory upkeep they could carry parts of a conversation. Both keys: seen with Codex 0.144.1,
// 0.177.4 and 0.180.0, where they remove the two tools and the thread starts.
export const SETUP_CONFIG_OVERRIDES: Readonly<Record<string, boolean | string>> = {
  "features.shell_tool": false,
  "features.unified_exec": false,
  "features.multi_agent": false,
  "orchestrator.skills.enabled": false,
  "features.apps": false,
  "features.connectors": false,
  "features.memories": false,
  "features.memory_tool": false,
  "features.plugins": false,
  "features.computer_use": false,
  "features.browser_use": false,
  web_search: "disabled",
  "features.image_generation": false,
};

// Codex 0.144.1 has no config key for apply_patch or view_image: it offers them whenever the
// thread has an execution environment. An empty `environments` list on thread/start (experimental
// API) gives the setup thread none, which removes apply_patch, view_image and the shell tools,
// while dynamic tool calls keep working. Verified against Codex 0.144.1 with code-mode and
// non-code-mode models.
export const SETUP_THREAD_ENVIRONMENTS: readonly never[] = [];

// Any other name cannot be part of a dotted config key: Codex refuses it, also in quotes.
const CONFIG_SAFE_SERVER = /^[A-Za-z0-9_-]+$/;

/** The `config` of a thread/start: dotted keys, and at most one object, `mcp_servers`. */
export type CodexConfig = Record<string, boolean | string | Record<string, { enabled: false }>>;

/**
 * The config of a thread that only answers: the setup thread, a draft's and memory upkeep's.
 * Servers declared in the user's Codex config (from config/read) are turned off by name; only
 * those, because an override for an undeclared server makes Codex refuse the thread.
 *
 * Once one name cannot be part of a dotted key, one object holds every name. Never both forms in
 * one request: with the two together Codex 0.150.0, 0.177.4 and 0.180.0 kept one of them at random,
 * and left the other's servers on in about half of the runs.
 */
export function setupConfig(
  declared: readonly string[] | null,
  codexVersion: string | null,
): { config: CodexConfig } {
  const names = declared ?? [];
  const off = { enabled: false } as const;
  const servers: CodexConfig = names.every((name) => CONFIG_SAFE_SERVER.test(name))
    ? Object.fromEntries(names.map((name) => [`mcp_servers.${name}.enabled`, false]))
    : { mcp_servers: Object.fromEntries(names.map((name) => [name, off])) };
  return {
    config: {
      ...SETUP_CONFIG_OVERRIDES,
      ...(codexIsAtLeast(codexVersion, CODEX_AGENTS_SETTING_VERSION)
        ? { "agents.enabled": false }
        : {}),
      ...servers,
    },
  };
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
  /** The version of the Codex that runs. Unknown when absent: no setting that needs a newer one. */
  version?: () => string | null;
  model: () => string;
  onChanged: (snapshot: ConnectionSetupSnapshot) => void;
  /**
   * Opens the add dialog on a catalog entry's details (a catalog-open event). Without it the
   * assistant cannot open catalog entries.
   */
  onCatalogOpen?: (entryId: string) => void;
  /**
   * The preview shared with the Connections screen. Defaults to one of the session's own (tests).
   */
  proposals?: ConnectionProposals;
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
  readonly #proposals: ConnectionProposals;
  #error: string | null = null;
  #serversLeftEnabled: string[] = [];
  /** Bumped when the assistant saves a new origin (find_origin), so the screen reads them again. */
  #originsRevision = 0;

  constructor(options: SetupSessionOptions) {
    this.#options = options;
    this.#proposals =
      options.proposals ??
      new ConnectionProposals({
        bridge: options.bridge,
        connections: options.connections,
        cwd: options.cwd,
      });
    this.#proposals.onChanged(() => this.#emit());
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
      // Mirrors the shared preview, whether the screen or the assistant opened it.
      preview: this.#proposals.current(),
      error: this.#error,
      ...(this.#originsRevision ? { originsRevision: this.#originsRevision } : {}),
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
    const { config } = setupConfig(declared, this.#options.version?.() ?? null);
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
    this.#serversLeftEnabled = [];
    void this.#recordServersLeftEnabled(response.thread.id);
    this.#emit();
    return this.snapshot();
  }

  async #recordServersLeftEnabled(threadId: string): Promise<void> {
    try {
      const enabled = await this.#options.bridge.enabledServersOnThread(threadId);
      if (this.#threadId !== threadId) return;
      this.#serversLeftEnabled = [...new Set(enabled)];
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
   * Saves the selected preview items (all when itemIds is omitted); see ConnectionProposals.
   * Only the UI calls this, after the user confirms.
   */
  confirm(proposalId: string, itemIds?: readonly string[]): Promise<McpConnection[]> {
    return this.#proposals.confirm(proposalId, itemIds);
  }

  /** The test reads started by the last confirm, each settled with its own state. */
  testsSettled(): Promise<McpConnection[]> {
    return this.#proposals.testsSettled();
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
    this.#error = "Codex stopped. Close Configure and open it again.";
    this.#proposals.cancel(undefined, "assistant");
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
      if (params.tool === "list_catalog") return this.#listCatalog(params.arguments);
      if (params.tool === "propose_catalog_service") {
        return await this.#proposeCatalog(params.arguments);
      }
      if (params.tool === "list_origins") return this.#forModel(await this.#listOrigins());
      if (params.tool === "find_origin") {
        return this.#forModel(await this.#findOrigin(params.arguments));
      }
      if (params.tool === "list_origin_servers") {
        return this.#forModel(await this.#listOriginServers(params.arguments));
      }
      if (params.tool === "propose_direct_from_origin") {
        return this.#forModel(await this.#proposeDirectFromOrigin(params.arguments));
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
        flow.stage === "choose-method" && flow.config?.form === "login"
          ? ownAppHint(flow.redirectUrl ?? DIRECT_REDIRECT_URL)
          : null,
        "Tell the user to continue in the dialog. Nothing is saved until they confirm there; never ask them for keys in chat.",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  /** The catalog's entries for the model: what each asks, never more than the dialog shows. */
  #listCatalog(value: unknown): DynamicToolResult {
    const args = isRecord(value) ? value : {};
    const query = typeof args.query === "string" ? args.query.trim().slice(0, 200) : "";
    const entries = searchCatalog(query);
    return textResult(
      true,
      JSON.stringify({
        ...(query ? { query: mask(query) } : {}),
        ...(entries.length
          ? {}
          : {
              note: `No catalog entry matches. Entries: ${SERVICE_CATALOG.map((entry) => entry.name).join(", ")}. Offer to add the server by its address or command.`,
            }),
        entries: entries.map(catalogSummary),
      }),
    );
  }

  /**
   * Opens the add dialog on a catalog entry (a catalog-open event); the person continues there.
   * Closed and checking entries are explained instead, and nothing opens.
   */
  async #proposeCatalog(value: unknown): Promise<DynamicToolResult> {
    const args = isRecord(value) ? value : {};
    const entryId = typeof args.entryId === "string" ? args.entryId.trim() : "";
    const entry = SERVICE_CATALOG.find((candidate) => candidate.id === entryId);
    if (!entry) {
      return textResult(
        false,
        `The catalog has no entry "${mask(entryId.slice(0, 200))}". Entry ids: ${SERVICE_CATALOG.map((item) => item.id).join(", ")}. Call ${BASTION_SETUP_NAMESPACE}.list_catalog to find one, or offer to add the server by its address or command.`,
      );
    }
    if (entry.status !== "available" || !entry.servers.length) {
      return textResult(
        false,
        [
          entry.status === "checking"
            ? `Nothing was opened: ${entry.name} is being checked and cannot connect from Bastion yet.`
            : `Nothing was opened: ${entry.name} cannot connect from Bastion.`,
          entry.closedReason ?? null,
          entry.originPath ? `What the user can do: ${entry.originPath}` : null,
          "Explain this to the user; do not try another way to connect it.",
        ]
          .filter(Boolean)
          .join(" "),
      );
    }
    const open = this.#options.onCatalogOpen;
    let direct: ConnectionsService["direct"];
    let current: ReturnType<ConnectionsService["direct"]["snapshot"]>;
    try {
      direct = this.#options.connections.direct;
      current = direct.snapshot();
    } catch {
      return textResult(
        false,
        "Adding a server directly is not available in this build of Bastion.",
      );
    }
    if (!open) {
      return textResult(false, "Opening the catalog is not available in this build of Bastion.");
    }
    if (current && current.stage !== "failed" && current.stage !== "explained") {
      return textResult(
        false,
        "The user is already adding a server in the dialog. Ask them to finish or cancel it first.",
      );
    }
    // A flow that ended without saving (failed, or explained) gives way to the catalog entry.
    if (current) await direct.cancel(current.flowId).catch(() => undefined);
    open(entry.id);
    const question = entry.servers.map(catalogQuestion).find(Boolean);
    return textResult(
      true,
      [
        `Bastion opened the add dialog on ${entry.name}.`,
        entry.ownApp
          ? `${entry.name} needs the user's own app: the dialog shows the step-by-step guide, the console link and Bastion's exact redirect URL. The Client ID${entry.ownApp.secretRequired ? " and the client secret go" : " goes"} only in the dialog's secure fields.`
          : null,
        entry.adminAsk ? `Tell the user what to ask their admin: ${entry.adminAsk}` : null,
        entry.loginValidity ?? null,
        question ? `The dialog asks for ${question.label.toLowerCase()} (not a secret).` : null,
        entry.servers.length > 1
          ? `Servers checked by default: ${entry.servers
              .filter((server) => server.defaultSelected)
              .map((server) => server.name)
              .join(", ")}; the user can change them. Each becomes its own connection.`
          : null,
        "Tell the user to continue in the dialog. Nothing is saved until they confirm there; never ask for a Client ID secret, token or key in chat.",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  #programs(): ProgramOrigins | null {
    return this.#proposals.programs;
  }

  /** Paths in an origin tool's result as ~/…: the model never sees the user's home folder. */
  #forModel(result: DynamicToolResult): DynamicToolResult {
    // The home folder under every name it has (as configured and its real path), longest first.
    const folders = (this.#programs()?.homes ?? [])
      .map((home) => home.replace(/[\\/]+$/, ""))
      .filter((folder) => folder.length >= 2)
      .sort((a, b) => b.length - a.length);
    if (!folders.length) return result;
    // The home folder itself or a path inside it, never a longer name (/home/me vs /home/meg).
    const pattern = new RegExp(
      `(?:${folders.map((folder) => folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=[\\\\/]|$|[^A-Za-z0-9_.-])`,
      "g",
    );
    return {
      ...result,
      contentItems: result.contentItems.map((item) =>
        item.type === "inputText" ? { ...item, text: item.text.replace(pattern, "~") } : item,
      ),
    };
  }

  async #listOrigins(): Promise<DynamicToolResult> {
    const programs = this.#programs();
    if (!programs) return textResult(false, "This build of Bastion cannot read other programs.");
    const known = await programs.summaries();
    const searched = await programs.discover({ persist: false });
    return textResult(
      true,
      [
        `- originId: ${CODEX_ORIGIN_ID} · Codex · use ${BASTION_SETUP_NAMESPACE}.list_codex_mcp_servers`,
        ...known.map((origin) => `- ${originLine(origin)}`),
        "Usual places of other programs (read now, nothing saved):",
        ...searched.map((search) => `- ${searchLine(search)}`),
        known.length
          ? ""
          : `No other program is a known origin yet: call ${BASTION_SETUP_NAMESPACE}.find_origin with the program the user names.`,
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }

  async #findOrigin(value: unknown): Promise<DynamicToolResult> {
    const programs = this.#programs();
    if (!programs) return textResult(false, "This build of Bastion cannot read other programs.");
    const args = isRecord(value) ? value : {};
    const program = typeof args.program === "string" ? args.program.trim().slice(0, 200) : "";
    const path = typeof args.path === "string" ? args.path.trim().slice(0, 1_000) : "";
    if (!program) return textResult(false, "Pass program: the program's name.");
    const result = await programs.find(program, path || undefined);
    const searched = result.searched.length
      ? result.searched.map((search) => `- ${searchLine(search)}`).join("\n")
      : "- nowhere: Bastion has no usual place for this program.";
    if (!result.found) {
      return textResult(
        true,
        `${result.message}\nSearched:\n${searched}\nOffer to add the server directly by its address or command, or ask the user for the path of the program's .json configuration file.`,
      );
    }
    // The screen shows the new origin's card without "Look in other programs".
    this.#originsRevision += 1;
    this.#emit();
    const summary = {
      originId: result.origin.id,
      label: result.origin.label,
      source: programs.shown(result.origin.path),
      status: result.read.status,
      reason: result.read.reason,
      entries: result.read.entries.map((entry) => entry.entry),
    };
    return textResult(
      true,
      [
        `Found MCP servers in ${result.origin.label} (${programs.shown(result.origin.path)}); it is now a known origin (originId: ${result.origin.id}) and appears on the Connections screen.`,
        `Searched:\n${searched}`,
        ...summary.entries.map((entry) => `- ${entryLine(entry)}`),
      ].join("\n"),
    );
  }

  async #listOriginServers(value: unknown): Promise<DynamicToolResult> {
    const programs = this.#programs();
    const args = isRecord(value) ? value : {};
    const originId = typeof args.originId === "string" ? args.originId.trim() : "";
    if (originId === CODEX_ORIGIN_ID) {
      return textResult(
        false,
        `For Codex, call ${BASTION_SETUP_NAMESPACE}.list_codex_mcp_servers.`,
      );
    }
    if (!programs) return textResult(false, "This build of Bastion cannot read other programs.");
    const read = await programs.read(originId).catch(() => null);
    if (!read) {
      return textResult(
        false,
        `Bastion does not know the origin "${mask(originId)}". Call ${BASTION_SETUP_NAMESPACE}.list_origins.`,
      );
    }
    if (read.status !== "ok") {
      return textResult(false, `${read.origin.label}: ${read.status}. ${read.reason ?? ""}`.trim());
    }
    return textResult(
      true,
      [
        `${read.origin.label} (${programs.shown(read.origin.path)}) declares ${read.entries.length} MCP server(s):`,
        ...read.entries.map((entry) => `- ${entryLine(entry.entry)}`),
      ].join("\n"),
    );
  }

  async #proposeDirectFromOrigin(value: unknown): Promise<DynamicToolResult> {
    const programs = this.#programs();
    if (!programs) return textResult(false, "This build of Bastion cannot read other programs.");
    const args = isRecord(value) ? value : {};
    const originId = typeof args.originId === "string" ? args.originId.trim() : "";
    const server = typeof args.server === "string" ? args.server.trim() : "";
    const scope = typeof args.scope === "string" ? args.scope.trim() : "";
    const read = await programs.read(originId).catch(() => null);
    if (!read) {
      return textResult(false, `Bastion does not know the origin "${mask(originId)}".`);
    }
    if (read.status !== "ok") return textResult(false, read.reason ?? "The origin cannot be read.");
    const matches = read.entries.filter(
      (entry) => entry.entry.server === server && (!scope || (entry.entry.scope ?? "") === scope),
    );
    if (!matches.length) {
      return textResult(
        false,
        `${read.origin.label} declares no server "${mask(server)}". It declares: ${read.entries.map((entry) => entry.entry.server).join(", ") || "none"}.`,
      );
    }
    if (matches.length > 1) {
      return textResult(
        false,
        `Several entries are named "${mask(server)}"; pass scope with one of: ${matches.map((entry) => entry.entry.scope ?? "(user)").join(", ")}.`,
      );
    }
    const entry = matches[0] as (typeof matches)[number];
    if (!entry.direct) {
      return textResult(false, entry.entry.reason ?? "Bastion cannot set this server up directly.");
    }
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
    const flow = await this.#proposals.directFromOrigin(originId, entry.entry.key);
    const names = entry.entry.secretNames ?? [];
    return textResult(
      flow.stage !== "failed",
      [
        flow.stage === "failed"
          ? "Bastion opened the add dialog, but it cannot add this server."
          : `Bastion opened the add dialog for ${entry.entry.server} from ${read.origin.label}.`,
        `Step: ${DIRECT_STAGE_HINTS[flow.stage] ?? flow.stage}.`,
        names.length
          ? `The user enters ${names.join(", ")} again in the secure field; Bastion never copies them from ${read.origin.label}.`
          : null,
        flow.error ? `Bastion says: ${redactText(flow.error)}` : null,
        "Nothing is saved until they confirm there; never ask them for keys in chat.",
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
    const built = await this.#proposals.buildCodex([args], { single: true });
    const item = built.items[0];
    if (!item) return textResult(false, built.rejected[0]?.reason ?? "The proposal was rejected.");
    this.#proposals.show([item], [], "assistant");
    return textResult(
      true,
      [
        "Preview shown; waiting for the user's confirmation in the UI. Nothing is saved until the user confirms.",
        built.notes[0]?.note ?? "",
        testReadLine(item),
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
    const { items, rejected, notes } = await this.#proposals.buildCodex(
      requested.map((entry) => (isRecord(entry) ? entry : {})),
    );
    if (!items.length) {
      return textResult(
        false,
        `No item could be proposed:\n${rejected.map((item) => `- ${item.name}: ${item.reason}`).join("\n")}`,
      );
    }
    this.#proposals.show(items, rejected, "assistant");
    const noTest = items.filter((item) => !item.testRead && !item.needsSignIn);
    const signIn = items.filter((item) => item.needsSignIn);
    const unchecked = items.filter((item) => !item.defaultSelected);
    const bastionPicks = items.filter((item) => item.testReadSource === "bastion");
    const lines = [
      `Preview shown with ${items.length} connection${items.length === 1 ? "" : "s"}; waiting for the user's confirmation in the UI. Nothing is saved until the user confirms.`,
      signIn.length ? `Need sign-in at Codex: ${signIn.map((item) => item.name).join(", ")}.` : "",
      notes.length
        ? `Test reads Bastion replaced (the user's preview shows Bastion's pick):\n${notes.map((item) => `- ${item.name}: ${item.note}`).join("\n")}`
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
    this.#error = null;
    this.#serversLeftEnabled = [];
    // A preview the assistant opened goes with its chat; one the screen opened stays.
    this.#proposals.cancel(undefined, "assistant");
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

/**
 * What the assistant does when a server off the catalog needs the person's own app: the official
 * documentation, cited; Bastion's exact redirect URL; no invented scopes; secrets in the dialog.
 */
export function ownAppHint(redirectUrl: string): string {
  return [
    "This server needs the user's own app at the service: it does not let Bastion register itself.",
    "Search the service's official developer documentation (on the service's own domain) for how to create an OAuth app or client, guide the user with it and cite the link.",
    `The redirect URL to register is exactly ${redirectUrl}.`,
    "Name only scopes the official documentation lists, never invented ones (the user may leave scopes empty).",
    "The Client ID goes in the dialog, and any client secret only in its secure field, never in chat.",
  ].join(" ");
}

/** One catalog entry for the model: compact, with no addresses or links. */
function catalogSummary(entry: CatalogEntry) {
  return {
    id: entry.id,
    name: entry.name,
    groups: entry.groups,
    status: entry.status,
    requirements: entry.requirements,
    servers: entry.servers.map((server) => ({
      id: server.id,
      name: server.name,
      defaultSelected: server.defaultSelected,
    })),
    ...(entry.adminAsk ? { adminAsk: entry.adminAsk } : {}),
    ...(entry.closedReason ? { closedReason: entry.closedReason } : {}),
    ...(entry.originPath ? { originPath: entry.originPath } : {}),
    ...(entry.loginValidity ? { loginValidity: entry.loginValidity } : {}),
  };
}

function originLine(origin: OriginSummary): string {
  return [
    `originId: ${origin.originId}`,
    origin.label,
    origin.status,
    origin.source ?? "",
    origin.status === "ok" ? `${origin.entries.length} server(s)` : (origin.reason ?? ""),
  ]
    .filter(Boolean)
    .join(" · ");
}

function searchLine(search: OriginSearch): string {
  const result =
    search.result === "found"
      ? `${search.servers} MCP server(s)`
      : search.result === "empty"
        ? "no MCP servers"
        : search.result === "missing"
          ? "no file"
          : "unreadable";
  return `${search.label}: ${search.path} (${result})`;
}

/** One masked entry for the model: names, the masked command or address, never a value. */
function entryLine(entry: OriginEntry): string {
  const action =
    entry.action === "direct"
      ? `set up directly${entry.secretNames?.length ? ` (secrets asked again: ${entry.secretNames.join(", ")})` : ""}`
      : entry.action === "link"
        ? "link from the Connections screen (Link on its card), or set up directly"
        : "cannot be added";
  // The display is already names only (masked word by word): masking it again would take
  // "GH_TOKEN= npx" for a value.
  return [
    redactText(`server "${entry.server}"`),
    entry.plugin
      ? redactText(
          `plugin ${entry.plugin.name}${entry.pluginDisabled ? " (turned off at the origin)" : ""}`,
        )
      : "",
    entry.scope ? redactText(`scope: ${entry.scope}`) : "",
    entry.transport ?? "",
    entry.display ?? "",
    redactText(action),
    redactText(entry.reason ?? ""),
  ]
    .filter(Boolean)
    .join(" · ");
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
