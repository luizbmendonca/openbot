import type { ConnectionFailure, ConnectionState, ConnectionTool } from "../../shared/ipc";
import type { AgentClient } from "../agent-client";
import { AppServerError } from "../app-server-client";
import { getArray, getRecord, getString, isRecord, type ThreadResponse } from "../protocol";
import { redactError, redactText } from "./redact";

/** A server as the Codex App Server lists it, reduced to what Bastion needs. */
export interface OriginServer {
  name: string;
  title: string | null;
  tools: ConnectionTool[];
  /** Tools whose MCP annotations say they write (readOnlyHint false) or destroy (destructiveHint). */
  unsafeTools: string[];
  needsSignIn: boolean;
  toolsError: string | null;
}

export interface McpCallResult {
  content: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
}

export interface ConnectionOutcome {
  state: Exclude<ConnectionState, "testing">;
  failure: ConnectionFailure | null;
  reason: string | null;
}

/** Raised when the Codex origin itself cannot be reached for a connection request. */
export class OriginUnavailableError extends Error {
  constructor(
    message: string,
    readonly outcome: ConnectionOutcome,
  ) {
    super(message);
    this.name = "OriginUnavailableError";
  }
}

export type CodexClientResolver = () => Promise<AgentClient>;

/**
 * Reaches MCP servers that Codex already configures and authenticates. Calls go through
 * `mcpServer/tool/call` on a host-owned ephemeral bridge thread, never on an agent's thread, so
 * Codex keeps owning sign-in and token renewal and Bastion never touches credentials.
 */
export class CodexOriginBridge {
  readonly #resolveClient: CodexClientResolver;
  readonly #cwd: string;
  #bridge: { client: AgentClient; threadId: Promise<string>; resolvedId: string | null } | null =
    null;
  readonly #elicitations = new Set<string>();

  constructor(resolveClient: CodexClientResolver, cwd: string) {
    this.#resolveClient = resolveClient;
    this.#cwd = cwd;
  }

  /** Forgets the bridge thread, for example after the Codex process exits. */
  reset(): void {
    this.#bridge = null;
  }

  /** Whether a thread id is this bridge's host-owned thread. */
  isBridgeThread(threadId: string | null): boolean {
    return threadId !== null && this.#bridge?.resolvedId === threadId;
  }

  /**
   * Records that a server asked for interaction (an MCP elicitation) during a bridge call. Bastion
   * cannot answer it, so the call needs the user to act at the origin.
   */
  noteElicitation(server: string): void {
    this.#elicitations.add(server);
  }

  /** Returns and clears whether the server asked for interaction since the last check. */
  takeElicitation(server: string): boolean {
    return this.#elicitations.delete(server);
  }

  async listServers(): Promise<OriginServer[]> {
    const client = await this.#resolveClient();
    const servers: OriginServer[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page += 1) {
      const response: unknown = await client.request("mcpServerStatus/list", {
        detail: "toolsAndAuthOnly",
        ...(cursor ? { cursor } : {}),
      });
      for (const entry of getArray(response, "data")) {
        const server = readServer(entry);
        if (server) servers.push(server);
      }
      cursor = getString(response, "nextCursor");
      if (!cursor) break;
    }
    return servers;
  }

  async callTool(server: string, tool: string, args: unknown): Promise<McpCallResult> {
    const client = await this.#resolveClient();
    const call = async (threadId: string) =>
      readCallResult(
        await client.request("mcpServer/tool/call", {
          threadId,
          server,
          tool,
          arguments: isRecord(args) ? args : {},
        }),
      );
    try {
      return await call(await this.#bridgeThread(client));
    } catch (error) {
      if (!isMissingThreadError(error)) throw error;
      this.reset();
      return call(await this.#bridgeThread(client));
    }
  }

  #bridgeThread(client: AgentClient): Promise<string> {
    if (this.#bridge?.client === client) return this.#bridge.threadId;
    const threadId = client
      .request<ThreadResponse>("thread/start", {
        cwd: this.#cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        ephemeral: true,
        serviceName: "openbot",
        dynamicTools: [],
      })
      .then((response) => {
        bridge.resolvedId = response.thread.id;
        return response.thread.id;
      });
    const bridge: { client: AgentClient; threadId: Promise<string>; resolvedId: string | null } = {
      client,
      threadId,
      resolvedId: null,
    };
    this.#bridge = bridge;
    threadId.catch(() => {
      if (this.#bridge === bridge) this.#bridge = null;
    });
    return threadId;
  }
}

function readServer(value: unknown): OriginServer | null {
  const name = getString(value, "name");
  if (!name) return null;
  const tools = Object.entries(getRecord(value, "tools") ?? {}).map(([key, tool]) => {
    const annotations = getRecord(tool, "annotations");
    const writes = annotations?.readOnlyHint === false || annotations?.destructiveHint === true;
    return {
      name: getString(tool, "name") ?? key,
      description: redactText(getString(tool, "description") ?? getString(tool, "title") ?? ""),
      ...(writes ? { writes: true } : {}),
    };
  });
  const unsafeTools = tools.filter((tool) => tool.writes).map((tool) => tool.name);
  const authStatus = normalizeEnum(getString(value, "authStatus"));
  const runtimeStatus = normalizeEnum(getString(value, "runtimeStatus"));
  const toolsError = getString(value, "toolsError");
  return {
    name,
    title:
      getString(getRecord(value, "serverInfo"), "title") ??
      getString(getRecord(value, "serverInfo"), "name"),
    tools,
    unsafeTools,
    needsSignIn: authStatus === "notloggedin" || runtimeStatus === "authenticationrequired",
    toolsError: toolsError ? redactText(toolsError) : null,
  };
}

function readCallResult(value: unknown): McpCallResult {
  if (!isRecord(value)) throw new Error("Codex returned an invalid MCP tool result.");
  return {
    content: Array.isArray(value.content) ? value.content : [],
    ...(value.structuredContent !== undefined && value.structuredContent !== null
      ? { structuredContent: value.structuredContent }
      : {}),
    ...(value.isError === true ? { isError: true } : {}),
  };
}

function normalizeEnum(value: string | null): string | null {
  return value ? value.replace(/[_-]/g, "").toLowerCase() : null;
}

function isMissingThreadError(error: unknown): boolean {
  return (
    error instanceof AppServerError &&
    /\bthread\b.*\b(not found|unknown|is archived|not loaded)\b|\bno (such )?thread\b/i.test(
      error.message,
    )
  );
}

const AUTH_PATTERN =
  /\bunauthori[sz]ed\b|\b40[13]\b|\bforbidden\b|\bnot logged in\b|\blog ?in\b|\bre-?auth|\boauth\b|\bauthenticat/i;

/** Maps a failed origin request to a connection state with a masked reason. */
export function classifyCallError(error: unknown, server: string): ConnectionOutcome {
  if (error instanceof OriginUnavailableError) return error.outcome;
  const message = redactError(error);
  if (
    (error instanceof AppServerError && error.code === -32601) ||
    /unknown variant|method not found|unsupported method|not implemented/i.test(message)
  ) {
    return {
      state: "unavailable",
      failure: "incompatible",
      reason:
        "This Codex version does not support calling MCP tools for other apps (mcpServer/tool/call). Update Codex.",
    };
  }
  if (AUTH_PATTERN.test(message)) return needsSignIn(server);
  if (/unknown (mcp )?server|server .*not found|no such server/i.test(message)) {
    return notFound(server);
  }
  return {
    state: "unavailable",
    failure: "transport",
    reason: `Codex could not reach ${server}: ${message}`,
  };
}

/** Maps a completed MCP tool call to a connection state. */
export function classifyCallResult(result: McpCallResult, server: string): ConnectionOutcome {
  if (result.isError) {
    const text = firstText(result) || "The tool reported an error.";
    if (AUTH_PATTERN.test(text)) return needsSignIn(server);
    return { state: "unavailable", failure: "tool-error", reason: redactText(text).slice(0, 300) };
  }
  if (result.content.length > 0 || result.structuredContent !== undefined) {
    return { state: "available", failure: null, reason: null };
  }
  return {
    state: "unavailable",
    failure: "tool-error",
    reason: "The test read returned no content.",
  };
}

export function needsSignIn(server: string): ConnectionOutcome {
  return {
    state: "needs-origin-auth",
    failure: "authorization",
    reason: `Codex reports that ${server} needs sign-in. Run \`codex mcp login ${server}\` and retest.`,
  };
}

export function needsOriginInteraction(server: string): ConnectionOutcome {
  return {
    state: "needs-origin-auth",
    failure: "authorization",
    reason: `${server} asked for interaction that Bastion cannot answer. Finish it in Codex (for example \`codex mcp login ${server}\`) and retest.`,
  };
}

export function notFound(server: string): ConnectionOutcome {
  return {
    state: "unavailable",
    failure: "not-found",
    reason: `Codex no longer lists an MCP server named ${server}.`,
  };
}

export function firstText(result: McpCallResult): string {
  for (const item of result.content) {
    if (isRecord(item) && item.type === "text" && typeof item.text === "string") return item.text;
  }
  return "";
}
