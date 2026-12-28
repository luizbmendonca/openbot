import { EventEmitter } from "node:events";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AcpAgentClient, type AcpAgentProfile } from "../acp-client";
import type { AgentService, AgentServiceOptions } from "../agent-service";
import type { OneShotRequest } from "../agent-setup-drafter";
import { BotStore } from "../bot-store";
import type { BrowserHost } from "../browser-host";
import type { ClaudeAgentClient } from "../claude-client";
import { CopilotAgentClient } from "../copilot-client";
import { GEMINI_ACP_PROFILE } from "../gemini-agent";
import { GROK_ACP_PROFILE } from "../grok-agent";
import { MailboxStore } from "../mailbox-store";
import { FakeAcpAgent } from "./acp-agent-fake";
import { type copilotEvent, FakeCopilotSdk } from "./copilot-sdk-fake";

/**
 * What a test needs to run the real AgentService without a provider: the stores of a temporary
 * profile, a browser that does nothing, and one fake per provider. `root` is the test's
 * temporary folder; the profile lives in `<root>/user-data`.
 *
 * Codex: `createFakeCodex` (./codex-fake) behind OPENBOT_CODEX_PATH. Claude: `fakeClaudeRuntime`,
 * passed as `options.providers.claude`. Copilot: `fakeCopilot`, whose `options` go to the service.
 * Gemini over ACP: `fakeAcp`, whose `options` go to the service.
 */

export { createFakeCodex, protocolMessages } from "./codex-fake";

export function fakeClaudeRuntime(root: string) {
  const state = {
    clients: [] as Array<EventEmitter & AgentClientLike>,
    client: null as (EventEmitter & AgentClientLike) | null,
    threadId: "claude-thread",
    /** Each thread/start gives a thread of its own, instead of `threadId` for all of them. */
    ownThreads: false,
    turns: [] as string[],
    /** The turns thread/read returns; one that names a `threadId` belongs to that thread only. */
    readTurns: [] as unknown[],
    responses: [] as Array<{ id: unknown; result: unknown }>,
    /** The requests Bastion refused, which the tool that made them reports as a failure. */
    refusals: [] as Array<{ id: unknown; error: unknown }>,
    /** When set, plays each turn once turn/start was answered, as a scripted Claude would. */
    onTurn: null as ((turnId: string, params: unknown) => Promise<void>) | null,
    /** When set, called with the turn of each turn/interrupt, which the fake only accepts. */
    onInterrupt: null as ((turnId: string | undefined) => void) | null,
    /** When set, turn/start is recorded but answers only once this settles. */
    turnStartGate: null as Promise<void> | null,
    /** When set, thread/read answers only once this settles. */
    readGate: null as Promise<void> | null,
    /** The thread/read requests received. */
    reads: 0,
    /** What each compaction that Claude did by itself was answered, in order. */
    afterCompactions: [] as Array<string | null>,
    /** Every request received, with its params. */
    requests: [] as Array<{ method: string; params: unknown }>,
    /** When set, answers each one-shot generation; otherwise it answers with no operations. */
    onGenerate: null as ((request: FakeOneShot) => Promise<string>) | null,
    /** When set, thread/resume fails with it. */
    resumeError: null as Error | null,
    /** Sessions Claude no longer has: it takes their resume and fails their turns (see onTurn). */
    missing: new Set<string>(),
    runtime: null as unknown as NonNullable<AgentServiceOptions["providers"]>["claude"],
  };
  state.runtime = {
    resolveCli: async () => ({ executable: join(root, "claude"), version: "2.1.231" }),
    createClient: () => {
      const client = Object.assign(new EventEmitter(), {
        provider: "claude" as const,
        running: false,
        /** The service sets it; the adapter asks it after Claude compacted by itself in a turn. */
        afterCompaction: undefined as ClaudeAgentClient["afterCompaction"] | undefined,
        start() {
          client.running = true;
        },
        async stop() {
          client.running = false;
        },
        async request(method: string, params?: unknown) {
          state.requests.push({ method, params });
          switch (method) {
            case "account/read":
              return { account: { type: "claude", email: "scout@example.com" } };
            case "model/list":
              return { data: [] };
            case "thread/resume":
              if (state.resumeError) throw state.resumeError;
              return { thread: { id: state.ownThreads ? threadOf(params) : state.threadId } };
            case "thread/start": {
              if (!state.ownThreads) return { thread: { id: state.threadId } };
              const started = state.requests.filter((request) => request.method === method);
              return { thread: { id: `claude-thread-${started.length}` } };
            }
            case "thread/read": {
              const id = (state.ownThreads && threadOf(params)) || state.threadId;
              const thread = {
                id,
                // Claude reads a session it does not have as an empty one.
                turns: state.readTurns.filter(
                  (turn) => !state.missing.has(id) && [undefined, id].includes(threadOf(turn)),
                ),
              };
              state.reads += 1;
              if (state.readGate) await state.readGate;
              return { thread };
            }
            case "turn/start": {
              const id = `claude-turn-${state.turns.length + 1}`;
              state.turns.push(id);
              if (state.turnStartGate) await state.turnStartGate;
              if (state.onTurn) setTimeout(() => void state.onTurn?.(id, params), 5);
              return { turn: { id, status: "inProgress" } };
            }
            case "turn/interrupt": {
              const { turnId } = params as { turnId?: string };
              setTimeout(() => state.onInterrupt?.(turnId), 5);
              return {};
            }
            default:
              return {};
          }
        },
        async generateOnce(request: FakeOneShot) {
          return state.onGenerate ? state.onGenerate(request) : '{"operations":[]}';
        },
        notify() {},
        respond(id: unknown, result: unknown) {
          state.responses.push({ id, result });
        },
        respondError(id: unknown, error: unknown) {
          state.refusals.push({ id, error });
        },
      });
      state.clients.push(client);
      state.client = client;
      return client as never;
    },
  };
  return state;
}

function threadOf(value: unknown): string | undefined {
  return (value as { threadId?: string } | undefined)?.threadId;
}

/** The text of each turn the fake Claude runtime was asked to start, in order. */
export function claudeTurnTexts(claude: ReturnType<typeof fakeClaudeRuntime>): string[] {
  return claude.requests
    .filter((request) => request.method === "turn/start")
    .map((request) => turnText(request.params));
}

/** The text input of a turn/start request. */
export function turnText(params: unknown): string {
  const input = (params as { input?: Array<{ type: string; text?: string }> } | undefined)?.input;
  return (input ?? [])
    .filter((item) => item.type === "text")
    .map((item) => item.text ?? "")
    .join("\n");
}

/** What the service gives a one-shot generation of an adapter. */
export type FakeOneShot = OneShotRequest & { cwd: string };

interface AgentClientLike {
  running: boolean;
  afterCompaction?: ClaudeAgentClient["afterCompaction"] | undefined;
}

export function fakeCopilot(
  root: string,
  options: { healthCheckIntervalMs?: number; configure?: (sdk: FakeCopilotSdk) => void } = {},
): {
  options: AgentServiceOptions;
  sdks: FakeCopilotSdk[];
  nextHistory: ReturnType<typeof copilotEvent>[];
} {
  const state = {
    sdks: [] as FakeCopilotSdk[],
    nextHistory: [] as ReturnType<typeof copilotEvent>[],
    options: {} as AgentServiceOptions,
  };
  state.options = {
    providers: {
      copilot: {
        resolveCli: async () => ({ executable: join(root, "copilot"), version: "1.0.112" }),
        createClient: (cli) =>
          new CopilotAgentClient(
            cli,
            () => {
              const sdk = new FakeCopilotSdk();
              sdk.history = state.nextHistory;
              options.configure?.(sdk);
              state.sdks.push(sdk);
              return sdk;
            },
            { healthCheckIntervalMs: options.healthCheckIntervalMs ?? 0 },
          ),
      },
    },
  };
  return state;
}

/**
 * A Gemini provider over the fake ACP agent, as agent-service.gemini.test.ts builds its own: script
 * the agent through `agent.onPrompt`. Its turn ledgers live in `<root>/acp`. As `grok`, the same with
 * Grok's profile, sign-in and capabilities, as agent-service.grok.test.ts has them.
 */
export function fakeAcp(
  root: string,
  profile: Partial<AcpAgentProfile> = {},
  provider: "gemini" | "grok" = "gemini",
): {
  agent: FakeAcpAgent;
  clients: AcpAgentClient[];
  options: AgentServiceOptions;
} {
  const agent = new FakeAcpAgent();
  const isGrok = provider === "grok";
  if (isGrok) {
    agent.initialize = {
      authMethods: [{ id: "cached_token", name: "Cached token" }],
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: { list: {}, resume: {}, close: {} },
      },
    };
    agent.models = {
      availableModels: [{ modelId: "grok-4.6", name: "Grok 4.6" }],
      currentModelId: "grok-4.6",
    };
  }
  const clients: AcpAgentClient[] = [];
  return {
    agent,
    clients,
    options: {
      providers: {
        [provider]: {
          resolveCli: async () =>
            isGrok
              ? {
                  executable: join(root, "grok"),
                  version: "1.0.112",
                  args: ["agent", "--no-leader", "stdio"],
                }
              : { executable: join(root, "agy"), version: "1.5.28", args: ["acp"] },
          createClient: (cli: unknown) => {
            const client = new AcpAgentClient(
              cli as { executable: string; version: string; args: string[] },
              {
                ...(isGrok
                  ? GROK_ACP_PROFILE
                  : {
                      ...GEMINI_ACP_PROFILE,
                      readAccount: async () => ({
                        email: "person@example.com",
                        label: "Google account",
                      }),
                    }),
                configuredMcpServerNames: async () => [],
                ...profile,
              },
              { transportFactory: () => agent.transport(), stateDirectory: join(root, "acp") },
            );
            clients.push(client);
            return client;
          },
        },
      },
    },
  };
}

export function stores(root: string): { store: BotStore; mailbox: MailboxStore } {
  const store = new BotStore(join(root, "user-data"), join(root, "home"));
  return { store, mailbox: new MailboxStore(join(root, "user-data"), store.sharedRoot) };
}

export function fakeBrowser(): BrowserHost {
  return {
    onChanged: () => () => undefined,
    onControlChanged: () => () => undefined,
    clearControls: () => undefined,
    getControlState: () => ({ sessions: [] }),
    endControl: () => undefined,
    handleDynamicTool: async () => ({ success: true, contentItems: [] }),
  } as unknown as BrowserHost;
}

/** Starts a Copilot agent "chief" on a routine request and waits until its turn is running. */
export async function startCopilotRoutine(
  agents: AgentService,
  store: BotStore,
  sdks: FakeCopilotSdk[],
  text: string,
): Promise<string> {
  await agents.initialize();
  await store.getOrCreate("chief");
  await agents.updateBot({ botId: "chief", model: "copilot:auto" });
  await agents.enqueueRoutineMessage({
    botId: "chief",
    text,
    idempotencyKey: `routine.r.${text}`,
  });
  await waitFor(() => agents.listQueue("chief").deliveries[0]?.status === "running");
  await waitFor(() => (sdks[0]?.sessions.at(-1)?.sent.length ?? 0) > 0);
  const deliveryId = agents.listQueue("chief").deliveries[0]?.id;
  if (!deliveryId) throw new Error("No delivery is running.");
  return deliveryId;
}

/**
 * Waits until `check` holds. `what` says, when it never does, what was waited for. `limitMs` is for
 * a test in which it may never hold: elsewhere a longer wait only delays a failure.
 */
export async function waitFor(
  check: () => boolean | undefined | Promise<boolean | undefined>,
  what: () => string = () => "the fake App Server",
  limitMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out waiting for ${what()}.`);
}

export async function createFakeClaude(directory: string): Promise<string> {
  const executable = join(directory, "claude");
  await writeFile(
    executable,
    `#!/bin/sh
if [ "$1" = "--version" ]; then
  printf '%s\\n' '2.1.231 (Claude Code)'
elif [ "$1" = "auth" ]; then
  printf '%s' '{"loggedIn":true,"email":"claude@example.com","subscriptionType":"max"}'
fi
`,
  );
  await chmod(executable, 0o755);
  return executable;
}
