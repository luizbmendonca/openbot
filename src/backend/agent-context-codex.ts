import {
  LoopbackMcpBridge,
  type McpBridgeRegistration,
  type McpBridgeTool,
} from "./acp-mcp-bridge";
import type { AgentContextStore } from "./agent-context-store";
import { BASTION_CONTEXT_DYNAMIC_TOOLS, BASTION_CONTEXT_NAMESPACE } from "./agent-context-tool";

/** What a resume adds to reach the tool. */
export interface ContextResumeConfig {
  config?: {
    mcp_servers: Record<string, { url: string; http_headers: Record<string, string> }>;
  };
}

export interface AgentContextCodexPorts {
  sessions: Pick<AgentContextStore, "hasToolSession" | "addToolSession" | "forgetToolSession">;
  /** Answers a tool call of a session. */
  call: (threadId: string, tool: string, input: unknown) => Promise<string>;
}

/**
 * Codex keeps the tools a session started with and ignores new ones on a resume. The sessions that
 * started with the suggestion tool are recorded; any other one reaches it through a local MCP
 * server given with its resume: one route per session, open for as long as the session may call it.
 */
export class AgentContextCodex {
  readonly #ports: AgentContextCodexPorts;
  readonly #bridge = new LoopbackMcpBridge();
  readonly #routes = new Map<string, Promise<McpBridgeRegistration>>();

  constructor(ports: AgentContextCodexPorts) {
    this.#ports = ports;
  }

  /** Records a session that started with the tool. Unrecorded, it only gets the route as well. */
  async started(threadId: string): Promise<void> {
    await this.#ports.sessions
      .addToolSession(threadId)
      .catch((error) => console.error("Unable to record a session's context tool:", error));
  }

  /**
   * Resumes a session with a way to the tool. A Codex that refuses the resume because of it
   * (`refused`) resumes the session without it.
   */
  async resume(
    threadId: string,
    send: (extra: ContextResumeConfig) => Promise<unknown>,
    refused: (error: unknown) => boolean,
  ): Promise<void> {
    const extra = await this.#config(threadId);
    try {
      await send(extra);
    } catch (error) {
      if (!extra.config || !refused(error)) throw error;
      await send({});
    }
  }

  async #config(threadId: string): Promise<ContextResumeConfig> {
    if (this.#ports.sessions.hasToolSession(threadId)) return {};
    let route = this.#routes.get(threadId);
    if (!route) {
      route = this.#bridge.register(
        BASTION_CONTEXT_DYNAMIC_TOOLS.tools as unknown as McpBridgeTool[],
        async (tool, input) => ({
          content: [{ type: "text", text: await this.#ports.call(threadId, tool, input) }],
        }),
        BASTION_CONTEXT_NAMESPACE,
      );
      this.#routes.set(threadId, route);
    }
    try {
      const { url, headers } = (await route).server;
      const http_headers = Object.fromEntries(headers.map(({ name, value }) => [name, value]));
      return { config: { mcp_servers: { [BASTION_CONTEXT_NAMESPACE]: { url, http_headers } } } };
    } catch (error) {
      console.error("Unable to open a session's context tool:", error);
      if (this.#routes.get(threadId) === route) this.#routes.delete(threadId);
      return {};
    }
  }

  /** The session is no longer anyone's. */
  async forget(threadId: string): Promise<void> {
    const route = this.#routes.get(threadId);
    this.#routes.delete(threadId);
    await route?.then((registration) => registration.dispose()).catch(() => undefined);
    await this.#ports.sessions
      .forgetToolSession(threadId)
      .catch((error) => console.error("Unable to forget a session's context tool:", error));
  }

  async close(): Promise<void> {
    this.#routes.clear();
    await this.#bridge.close();
  }
}
