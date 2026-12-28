import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  McpSdkServerConfigWithInstance,
  Options,
  Query,
  SDKMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ClaudeAgentClient } from "../claude-client";
import type { NativeToolItem } from "../memory/native-tools";
import type { StoredToolsReading } from "../memory/recovered-tools";
import {
  type MemoryProvider,
  memoryProvider,
  type ScriptedTurn,
  type StoredSessions,
  type ToolAnswer,
} from "./memory-providers";

/**
 * Claude Code behind the real adapter (../claude-client): it plays the script of a turn, calls
 * Bastion's tools through the MCP servers it is given, and writes each session in the file, the
 * folder and the lines that Claude Code uses, where the real SDK reads it back. The Claude of
 * ./memory-providers stands in for the adapter itself, and so has no stored session to read.
 *
 * `folder` is where the sessions go: point CLAUDE_CONFIG_DIR at it before Bastion starts. It plays
 * tool calls, what is said between them (an `agentMessage` told of) and an answer, none when that is
 * "". A turn may hold, until Bastion closes the session, or exit, but not wait or fail. It keeps no
 * list of its sessions nor of the requests of upkeep.
 */
export async function claudeCode(
  root: string,
  folder: string,
): Promise<MemoryProvider & { stored: StoredSessions }> {
  const scripts: ScriptedTurn[] = [];
  const answers: ToolAnswer[] = [];
  const texts: string[] = [];
  const files = new Map<string, SessionFile>();
  let reads = 0;
  let gate: Promise<void> | null = null;

  /** The adapter, but for the account, which it asks a program for, and what holds a reading. */
  class Adapter extends ClaudeAgentClient {
    override async request<T>(method: string, params: unknown): Promise<T> {
      return method === "account/read"
        ? ({ account: { type: "claude", email: "scout@example.com" } } as T)
        : super.request<T>(method, params);
    }

    /** Held with what it read, as a long file is: the agent may go on meanwhile. */
    override async readStoredTools(threadId: string): Promise<StoredToolsReading> {
      reads += 1;
      const held = gate;
      const reading = await super.readStoredTools(threadId);
      await held;
      return reading;
    }
  }

  async function* play(
    sessionId: string,
    prompt: AsyncIterable<SDKUserMessage>,
    options: Options,
    closed: Promise<void>,
  ): AsyncGenerator<SDKMessage, void> {
    const file = files.get(sessionId) ?? new SessionFile(sessionId, folder);
    files.set(sessionId, file);
    const callTool = toolCaller(options);
    for await (const { uuid, message } of prompt) {
      // Changed instructions come as a text block of their own, before the message.
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
      texts.push(text);
      await file.add(options.cwd, { type: "user", uuid, message });
      const said = async (content: unknown[]) => {
        const stored = { type: "assistant", uuid: randomUUID() } as const;
        const answer = { role: "assistant", id: `message-${stored.uuid}`, content };
        await file.add(options.cwd, { ...stored, message: answer });
        return sdkMessage(sessionId, { ...stored, message: answer });
      };
      const returned = async (callId: string, content: unknown, isError: boolean) => {
        const stored = { type: "user", uuid: randomUUID() } as const;
        const block = { type: "tool_result", tool_use_id: callId, content, is_error: isError };
        const result = { role: "user", content: [block] };
        await file.add(options.cwd, { ...stored, message: result });
        return sdkMessage(sessionId, { ...stored, message: result });
      };
      const step = scripts.filter(({ when }) => text.includes(when)).at(-1);
      for (const call of step?.calls ?? []) {
        if ("steered" in call) throw new Error("This Claude is given nothing in a turn.");
        if ("told" in call) {
          const item = call.told as NativeToolItem | { type: "agentMessage"; text: string };
          if (item.type === "agentMessage") {
            yield await said([{ type: "text", text: item.text }]);
            continue;
          }
          yield item.type === "toolCall"
            ? await said([{ type: "tool_use", id: item.id, name: item.name, input: item.input }])
            : await returned(item.callId, item.output, item.isError);
          continue;
        }
        const id = `toolu_own_${answers.length + 1}`;
        const { namespace = "bastion_memory", tool, arguments: input } = call;
        yield await said([{ type: "tool_use", id, name: `mcp__${namespace}__${tool}`, input }]);
        const { content, isError } = await callTool(namespace, tool, input);
        answers.push({
          text: content.map((part) => part.text ?? "").join("\n"),
          success: !isError,
        });
        yield await returned(id, content, isError);
      }
      if (step?.hold) await closed;
      if (step?.hold || step?.exits) return;
      const answer = step?.answer ?? "Ok.";
      if (answer) yield await said([{ type: "text", text: answer }]);
      yield result(sessionId, "");
    }
  }

  const createQuery = ({ prompt, options = {} }: { prompt: unknown; options?: Options }): Query => {
    const sessionId = options.resume ?? options.sessionId ?? randomUUID();
    let close = () => {};
    const closed = new Promise<void>((resolve) => {
      close = resolve;
    });
    const messages =
      typeof prompt === "string"
        ? oneShot(sessionId)
        : play(sessionId, prompt as AsyncIterable<SDKUserMessage>, options, closed);
    // The adapter ends the prompt before it closes a query, and that ends the messages.
    return Object.assign(messages, {
      interrupt: async () => undefined,
      setModel: async () => undefined,
      setMaxThinkingTokens: async () => undefined,
      close,
    }) as unknown as Query;
  };

  return {
    ...(await memoryProvider("claude", root)),
    claude: undefined,
    options: {
      providers: {
        claude: {
          resolveCli: async () => ({ executable: join(root, "claude"), version: "2.1.231" }),
          createClient: () =>
            new Adapter({ executable: join(root, "claude"), version: "2.1.231" }, createQuery),
        },
      },
    },
    script: async (turn) => {
      scripts.push(turn);
    },
    turnTexts: async () => texts,
    answers: async () => answers,
    stored: {
      age: async (ms) => {
        for (const name of await readdir(join(folder, "projects"), { recursive: true })) {
          if (!name.endsWith(".jsonl")) continue;
          const path = join(folder, "projects", name);
          const lines = (await readFile(path, "utf8")).trimEnd().split("\n");
          const aged = lines.map((line) => {
            const stored = JSON.parse(line) as { timestamp: string };
            const timestamp = new Date(Date.parse(stored.timestamp) - ms).toISOString();
            return `${JSON.stringify({ ...stored, timestamp })}\n`;
          });
          await writeFile(path, aged.join(""));
        }
      },
      hold: (next) => {
        gate = next;
      },
      reads: () => reads,
    },
  };
}

/** The file of one session: a message a line, each naming the one it follows. */
class SessionFile {
  #last: string | null = null;

  constructor(
    readonly sessionId: string,
    readonly folder: string,
  ) {}

  async add(cwd: string | undefined, line: { uuid?: string; [key: string]: unknown }) {
    const real = await realpath(cwd ?? process.cwd());
    const project = join(this.folder, "projects", real.replace(/[^a-zA-Z0-9]/g, "-"));
    await mkdir(project, { recursive: true });
    const stored = {
      parentUuid: this.#last,
      isSidechain: false,
      sessionId: this.sessionId,
      timestamp: new Date().toISOString(),
      ...line,
    };
    this.#last = line.uuid ?? null;
    await writeFile(join(project, `${this.sessionId}.jsonl`), `${JSON.stringify(stored)}\n`, {
      flag: "a",
    });
  }
}

const sdkMessage = (sessionId: string, message: Record<string, unknown>): SDKMessage =>
  ({ parent_tool_use_id: null, session_id: sessionId, ...message }) as unknown as SDKMessage;

const result = (sessionId: string, text: string): SDKMessage =>
  sdkMessage(sessionId, {
    type: "result",
    subtype: "success",
    is_error: false,
    result: text,
    terminal_reason: "completed",
    errors: [],
    uuid: randomUUID(),
  });

async function* oneShot(sessionId: string): AsyncGenerator<SDKMessage, void> {
  yield result(sessionId, '{"operations":[]}');
}

/** Calls a tool of the MCP servers a query was given, each connected to once. */
function toolCaller({ mcpServers = {} }: Options) {
  const clients = new Map<string, Promise<Client>>();
  const connect = async (namespace: string): Promise<Client> => {
    const server = mcpServers[namespace] as McpSdkServerConfigWithInstance | undefined;
    if (!server) throw new Error(`The session has no ${namespace}.`);
    const [near, far] = InMemoryTransport.createLinkedPair();
    await server.instance.connect(far);
    const client = new Client({ name: "fake-claude-code", version: "0.0.0" });
    await client.connect(near);
    return client;
  };
  return async (namespace: string, name: string, input: unknown) => {
    const client = clients.get(namespace) ?? connect(namespace);
    clients.set(namespace, client);
    const answer = await (await client).callTool({
      name,
      arguments: input as Record<string, unknown>,
    });
    return {
      content: answer.content as Array<{ type: string; text?: string }>,
      isError: answer.isError === true,
    };
  };
}
