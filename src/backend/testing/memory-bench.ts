import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ConversationMessage, ConversationSnapshot } from "../../shared/ipc";
import { MEMORY_LOOKUP_ITEM_TYPE } from "../../shared/ipc";
import { AgentService, type AgentServiceOptions } from "../agent-service";
import type { BotStore } from "../bot-store";
import { type MemoryEvent, MemoryStore, registroPath } from "../memory";
import { ResearchConversations } from "../research-conversations";
import { ResearchService } from "../research-service";
import { ResearchConversationStore, ResearchStore } from "../research-store";
import { WorkflowService } from "../workflow-service";
import { WorkflowStepConversations } from "../workflow-step-conversations";
import { WorkflowStore } from "../workflow-store";
import { createFakeCodex, fakeBrowser, stores, waitFor } from "./agent-service-fakes";
import {
  type MEMORY_PROVIDERS,
  type MemoryProvider,
  memoryProvider,
  type ScriptedTurn,
} from "./memory-providers";

/**
 * Where the tests of what an agent gets of its memory run: a temporary profile, the provider fakes
 * and the real AgentService with memory in its default mode.
 */

const PROVIDER_PATHS = ["CODEX", "CLAUDE", "COPILOT", "AGY", "GROK"].map(
  (name) => `OPENBOT_${name}_PATH`,
);

type ProviderName = (typeof MEMORY_PROVIDERS)[number];

export class MemoryBench {
  readonly userData: string;
  /** How long an ordinary request of the provider may take in each Bastion started from now on. */
  requestTimeoutMs = 30_000;
  readonly #stops: Array<() => Promise<unknown>> = [];
  readonly #paths = PROVIDER_PATHS.map((key) => [key, process.env[key]] as const);

  private constructor(readonly root: string) {
    this.userData = join(root, "user-data");
  }

  static async open(): Promise<MemoryBench> {
    const bench = new MemoryBench(await mkdtemp(join(tmpdir(), "openbot-memory-bench-")));
    for (const key of PROVIDER_PATHS) process.env[key] = join(bench.root, "missing");
    process.env.OPENBOT_FAKE_CODEX_LOG = join(bench.root, "protocol.jsonl");
    process.env.OPENBOT_CODEX_PATH = await createFakeCodex(bench.root);
    return bench;
  }

  async close(): Promise<void> {
    for (const stop of this.#stops.reverse()) await stop();
    for (const [key, value] of this.#paths) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    for (const key of Object.keys(process.env)) {
      if (key.startsWith("OPENBOT_FAKE_")) delete process.env[key];
    }
    await rm(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }

  provider(name: ProviderName | "grok"): Promise<MemoryProvider> {
    return memoryProvider(name, this.root);
  }

  /** Bastion on this bench's profile, started; again, after the last one stopped, for a restart. */
  async start(
    provider: MemoryProvider,
    options: AgentServiceOptions = {},
    before: (bastion: Bastion) => Promise<void> | void = () => undefined,
  ): Promise<Bastion> {
    const profile = stores(this.root);
    const agents = new AgentService(
      profile.store,
      profile.mailbox,
      fakeBrowser(),
      null,
      this.requestTimeoutMs,
      provider.provider,
      { ...provider.options, ...options },
    );
    this.#stops.push(() => agents.stop());
    const bastion = new Bastion(this, provider, agents, profile.store);
    await before(bastion);
    await agents.initialize();
    return bastion;
  }

  /** Everything in an agent's record, in reading order; nothing when it has none. */
  async record(botId: string): Promise<MemoryEvent[]> {
    const there = await access(registroPath(this.userData, botId)).then(
      () => true,
      () => false,
    );
    if (!there) return [];
    const reader = new MemoryStore(this.userData);
    try {
      return await (await reader.registro(botId)).events();
    } finally {
      await reader.close();
    }
  }

  onClose(stop: () => Promise<unknown>): void {
    this.#stops.push(stop);
  }
}

/** One run of Bastion on a bench. */
export class Bastion {
  readonly events: AgentEvent[] = [];

  constructor(
    readonly bench: MemoryBench,
    readonly provider: MemoryProvider,
    readonly agents: AgentService,
    readonly store: BotStore,
  ) {
    agents.on("event", (event) => this.events.push(event));
  }

  /** An agent on this bench's provider. */
  async agent(botId: string, name?: string): Promise<string> {
    await this.store.getOrCreate(botId, name);
    await this.agents.updateBot({ botId, model: this.provider.model });
    return botId;
  }

  /** A standalone thread on this bench's provider. */
  async thread(): Promise<string> {
    const { id } = await this.agents.createThread();
    await this.agents.updateBot({ botId: id, model: this.provider.model });
    return id;
  }

  /** The person writes, and the turn is played by `script` to its end. */
  async turn(
    botId: string,
    text: string,
    script: Omit<ScriptedTurn, "when"> = {},
    provider = this.provider,
  ): Promise<void> {
    await provider.script({ when: text, ...script });
    const sent = await this.agents.sendMessage({ botId, text });
    await this.ended(botId, sent.deliveries[0]?.id);
  }

  async ended(botId: string, deliveryId: string | undefined): Promise<void> {
    await waitFor(
      () =>
        this.agents.listQueue(botId).deliveries.find((delivery) => delivery.id === deliveryId)
          ?.status === "completed",
    );
  }

  /** The conversation as the screen last got it, without reading it again. */
  shown(botId: string): ConversationSnapshot | undefined {
    const last = this.events
      .filter((event) => event.type === "conversation" && event.snapshot.botId === botId)
      .at(-1);
    return last?.type === "conversation" ? last.snapshot : undefined;
  }

  errors(): string[] {
    return this.events.flatMap((event) => (event.type === "error" ? [event.code] : []));
  }

  /**
   * A research child and a workflow step that ran with an agent's setup, each to its end or to its
   * interruption. Attach before Bastion starts, with `attachHelpers`.
   */
  helpers: { research: ResearchService; workflows: WorkflowService } | null = null;
}

/** What every page says to a research child: long enough to be quoted. */
export const PAGE_TEXT = "The box costs ten.";

/** Research and workflows for a Bastion about to start: pass it as `before`. */
export async function attachHelpers(bastion: Bastion): Promise<void> {
  const { bench, agents, store } = bastion;
  const researchStore = new ResearchStore(bench.userData);
  await researchStore.load();
  const research = new ResearchService(researchStore, {
    ...agents.researchPorts(),
    readPage: async ({ url }) => ({ text: PAGE_TEXT, title: url }),
    capturePage: async ({ runId }) => ({ path: join(bench.root, `${runId}.png`) }),
  });
  bench.onClose(() => research.stop());
  agents.attachResearch(research, new ResearchConversations(null, research, { throttleMs: 1 }));

  const workflowStore = new WorkflowStore(bench.userData);
  await workflowStore.load();
  let service: WorkflowService | null = null;
  const chats = new WorkflowStepConversations(
    new ResearchConversationStore(bench.userData, {
      root: join(bench.userData, "workflows", "sessions"),
    }),
    { session: (sessionId) => service?.session(sessionId) ?? null },
    { throttleMs: 1 },
  );
  const workflows = new WorkflowService(workflowStore, {
    routineExists: () => true,
    botExists: (botId) => store.list().some((bot) => bot.id === botId),
    steps: agents.attachWorkflowSteps(chats),
    // As the app wires it: a step waits for the research it delegated.
    research: { board: () => research.board(), cancel: (runId) => research.cancel(runId) },
  });
  service = workflows;
  research.onChanged(() => void workflows.researchChanged());
  bastion.helpers = { research, workflows };
}

/** Runs a workflow step with this agent's setup, to its end. */
export async function runWorkflowStep(
  bastion: Bastion,
  botId: string,
  request: string,
): Promise<void> {
  const workflows = bastion.helpers?.workflows;
  if (!workflows) throw new Error("No helpers attached.");
  await workflows.start();
  const saved = await workflows.save({
    name: "After the survey",
    definition: {
      inputs: [{ kind: "routine-result", routineId: "routine-1" }],
      step: { kind: "ask-agent", botId, request },
      emailResult: false,
    },
  });
  await workflows.activate(saved.id, saved.revision);
  const [run] = await workflows.openRuns({
    routineId: "routine-1",
    routineName: "Supplier survey",
    occurrenceId: "occurrence-1",
    trigger: "manual",
    botId: "someone-else",
    createdAt: new Date(Date.now() + 1_000).toISOString(),
  });
  if (!run) throw new Error("The workflow run did not open.");
  await workflows.settleInput(run.sourceKey, {
    state: "completed",
    text: "The survey's result.",
    replyMessageId: "reply-1",
    turnId: "turn-x",
  });
  await waitFor(() => workflows.getRun(run.id)?.step.state === "completed");
}

/** The "Consulted memory" lines among these messages. */
export function lookupLines(messages: ConversationMessage[] = []): ConversationMessage[] {
  return messages.filter((message) => message.itemType === MEMORY_LOOKUP_ITEM_TYPE);
}
