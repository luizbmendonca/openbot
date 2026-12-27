// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AGENTS_LOADING_NOTICE,
  conversationLabel,
  distinctLabel,
  GROUP_VOICE_UNAVAILABLE_REASON,
  GROUPS_QUARANTINE_NOTICE,
  type Group,
  participantLabel,
} from "../shared/groups";
import type {
  AgentModelId,
  BotSummary,
  ConversationMessage,
  ConversationSnapshot,
} from "../shared/ipc";
import type { ResearchRun } from "../shared/research";
import type { WorkflowRun, WorkflowStepSession } from "../shared/workflows";
import type { AgentClient } from "./agent-client";
import { BotStore } from "./bot-store";
import {
  agentOrigin,
  type ConversationReader,
  CUTOFF_GONE_ERROR,
  conversationExchanges,
  conversationOrigin,
  type GroupPorts,
  researchOrigin,
  stepOrigin,
} from "./group-origins";
import {
  EXCERPT_CHANGED_ERROR,
  GroupService,
  ROUND_TOKEN_LIMIT,
  ROUND_USAGE_LIMIT_NOTICE,
  VOICE_TIMED_OUT,
} from "./group-service";
import { GroupStore } from "./group-store";
import {
  GroupVoiceBridge,
  type GroupVoiceOutcome,
  type GroupVoicePort,
  type GroupVoiceRequest,
} from "./group-voice-bridge";

let root: string;
const stores: GroupStore[] = [];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-group-service-"));
});

afterEach(async () => {
  // Some changes are saved in the background, such as a participant's label: the store writes one
  // at a time, so once this one ends none is left writing into the folder.
  await Promise.allSettled(stores.splice(0).map((store) => store.update(() => undefined)));
  await rm(root, { recursive: true, force: true });
});

function agent(id: string, name: string, model: BotSummary["model"] = "gpt-5.6-luna"): BotSummary {
  return {
    id,
    name,
    role: `${name} role`,
    description: `${name} instructions`,
    notifications: true,
    model,
    reasoningEffort: "medium",
    threadId: `thread-${id}`,
    workspacePath: `/tmp/${id}`,
    preview: "",
    updatedAt: null,
    avatarShape: "cercle",
    avatarColor: "orange",
    acceptsResearch: false,
  };
}

let clock = 0;
function message(
  turnId: string,
  author: ConversationMessage["author"],
  text: string,
  extra: Partial<ConversationMessage> = {},
): ConversationMessage {
  clock += 1;
  return {
    id: `${turnId}-${author}-${clock}`,
    turnId,
    author,
    text,
    createdAt: new Date(Date.UTC(2026, 11, 19, 10, 0, clock)).toISOString(),
    status: "completed",
    ...(author === "assistant" ? { itemType: "agentMessage" } : {}),
    ...extra,
  };
}

/** Bia's conversation: two finished exchanges, then a turn still running with partial text. */
function biaConversation(): ConversationSnapshot {
  return {
    botId: "bia",
    threadId: "thread-bia",
    activeTurnId: "t3",
    revision: 4,
    messages: [
      message("t1", "user", "Who are our first customers?"),
      message("t1", "assistant", "Ten retailers.", { itemType: "commentary" }),
      message("t1", "assistant", "Ten retailers in Lisbon."),
      message("t2", "user", "Plan a pilot for 40 customers."),
      message("t2", "assistant", "Checking the calendar", { itemType: "commentary" }),
      message("t2", "assistant", "tool: calendar.read", { itemType: "tool" }),
      message("t2", "assistant", "Pilot plan: 4 weeks, 40 customers."),
      message("t3", "user", "And the budget?"),
      message("t3", "assistant", "The budget is", { status: "streaming" }),
    ],
  };
}

/** The group's ports over a fake reader: the same resolvers the app uses. */
function portsOf(reader: ConversationReader, work: Work = noWork()): GroupPorts {
  const shared: Omit<GroupPorts, "origins"> = {
    ready: () => true,
    listBots: () => reader.listBots(),
    revokedUrls: (botId) => work.revoked[botId] ?? [],
    usableModel: (model) => model as AgentModelId,
  };
  return {
    ...shared,
    origins: {
      agent: agentOrigin(reader),
      conversation: conversationOrigin(reader),
      research: researchOrigin({ ...shared, run: (id) => work.runs.get(id) ?? null }),
      step: stepOrigin({ ...shared, step: (id) => work.steps.get(id) ?? null }),
    },
  };
}

/** The researches and step attempts in the history, and the pages revoked for each agent. */
interface Work {
  runs: Map<string, ResearchRun>;
  steps: Map<string, { session: WorkflowStepSession; run: WorkflowRun }>;
  revoked: Record<string, string[]>;
}
const noWork = (): Work => ({ runs: new Map(), steps: new Map(), revoked: {} });

/** A fake agent backend: reading only. Any model call would be a spy that counts. */
function fakeAgents(
  agents: BotSummary[],
  conversations: Record<string, ConversationSnapshot>,
  unsettled = new Set<string>(),
) {
  const modelCalls = { sendMessage: vi.fn(), startTurn: vi.fn(), request: vi.fn() };
  const reader = {
    ...modelCalls,
    listBots: vi.fn(() => agents),
    readConversation: vi.fn(async (botId: string) =>
      structuredClone(conversations[botId] as ConversationSnapshot),
    ),
    isTurnSettled: vi.fn((turnId: string) => !unsettled.has(turnId)),
    lastSettledTurn: vi.fn(
      (botId: string) =>
        (conversations[botId] ? conversationExchanges(conversations[botId]) : [])
          .filter((exchange) => !unsettled.has(exchange.turnId))
          .at(-1)?.turnId ?? null,
    ),
    isWorking: vi.fn((botId: string) => Boolean(conversations[botId]?.activeTurnId)),
  };
  return { reader, ports: portsOf(reader), modelCalls };
}

async function setup(agents = [agent("bia", "Bia"), agent("caio", "Caio")]) {
  const store = trackedStore(root);
  await store.load();
  const fake = fakeAgents(agents, {
    bia: biaConversation(),
    caio: { botId: "caio", threadId: null, activeTurnId: null, revision: 0, messages: [] },
  });
  const service = new GroupService(store, fake.ports);
  return { store, service, ...fake };
}

describe("conversationExchanges", () => {
  it("keeps finished final replies only: no running turn, partial text, commentary or tools", () => {
    const exchanges = conversationExchanges(biaConversation());
    expect(exchanges.map((item) => [item.question?.text, item.reply.text])).toEqual([
      ["Who are our first customers?", "Ten retailers in Lisbon."],
      ["Plan a pilot for 40 customers.", "Pilot plan: 4 weeks, 40 customers."],
    ]);
  });
});

describe("GroupService", () => {
  it("creates, renames, lists and deletes groups, with change events", async () => {
    const { service } = await setup();
    const changes: string[] = [];
    service.onChanged((change) => changes.push(`${change.groupId}:${change.group?.title ?? "-"}`));
    const created = await service.create("  Pilot  ");
    expect(created.title).toBe("Pilot");
    expect(created.state).toBe("idle");
    const untitled = await service.create();
    expect(untitled.title).toBe("New group");
    await service.rename(created.id, "Pilot 40");
    expect(service.list().map((item) => item.title)).toEqual(["Pilot 40", "New group"]);
    expect(service.list()[0]?.preview).toBe("No messages yet");
    await expect(service.rename(created.id, "   ")).rejects.toThrow("title");
    await service.remove(untitled.id);
    expect(service.list().map((item) => item.id)).toEqual([created.id]);
    expect(changes).toEqual([
      `${created.id}:Pilot`,
      `${untitled.id}:New group`,
      `${created.id}:Pilot 40`,
      `${untitled.id}:-`,
    ]);
  });

  it("invites an agent with its identity only and a conversation with the suggested excerpt", async () => {
    const { service } = await setup();
    const result = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    expect(result.review).toBe(false);
    expect(result.group.title).toBe("Pilot");
    const conversation = result.group.participations[0];
    expect(conversation?.origin).toEqual({ kind: "conversation", id: "bia" });
    const excerpt = result.group.excerpts.find((item) => item.id === conversation?.excerptId);
    // Last question + last finished final reply; the running turn and its partial text stay out.
    expect(excerpt?.entries.map((entry) => entry.text)).toEqual([
      "Plan a pilot for 40 customers.",
      "Pilot plan: 4 weeks, 40 customers.",
    ]);
    expect(excerpt?.text).not.toContain("budget");
    expect(excerpt?.text).not.toContain("Checking the calendar");
    expect(excerpt?.text).not.toContain("calendar.read");
    expect(excerpt).toMatchObject({ version: 1, prev: null, availableExchanges: 2 });
    expect(excerpt?.source).toEqual({
      origin: { kind: "conversation", id: "bia" },
      threadId: "thread-bia",
      cutoffTurnId: "t2",
    });
    expect(excerpt).toMatchObject({ fingerprint: "t2", originState: "working" });

    const identity = await service.invite({
      target: { groupId: result.group.id },
      origin: { kind: "agent", id: "caio" },
    });
    const caio = identity.group.participations.find((item) => item.botId === "caio");
    expect(caio?.origin.kind).toBe("agent");
    expect(caio?.excerptId).toBeNull();
    expect(caio?.identity).toMatchObject({ name: "Caio", role: "Caio role", provider: "codex" });
  });

  it("opens review on a second invite of the same origin instead of duplicating it", async () => {
    const { service } = await setup();
    const first = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    const again = await service.invite({
      target: { groupId: first.group.id },
      origin: { kind: "conversation", id: "bia" },
    });
    expect(again).toMatchObject({ review: true, participationId: first.participationId });
    expect(again.group.participations).toHaveLength(1);
    expect(again.group.excerpts).toHaveLength(1);
    // The agent and its conversation are two participations.
    const asAgent = await service.invite({
      target: { groupId: first.group.id },
      origin: { kind: "agent", id: "bia" },
    });
    expect(asAgent.review).toBe(false);
    expect(asAgent.group.participations).toHaveLength(2);
  });

  it("versions an excerpt when it is reduced or widened by whole exchanges", async () => {
    const { service } = await setup();
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    const first = group.excerpts[0];
    const reduced = await service.setExcerpt(group.id, participationId, {
      exchanges: 1,
      includeQuestion: false,
    });
    const answerOnly = reduced.excerpts.at(-1);
    expect(answerOnly?.entries.map((entry) => entry.author)).toEqual(["reply"]);
    expect(answerOnly).toMatchObject({ version: 2, prev: first?.id });
    const widened = await service.setExcerpt(group.id, participationId, {
      exchanges: 5,
      includeQuestion: true,
    });
    const both = widened.excerpts.at(-1);
    expect(both?.version).toBe(3);
    expect(both?.entries.map((entry) => entry.text)).toEqual([
      "Who are our first customers?",
      "Ten retailers in Lisbon.",
      "Plan a pilot for 40 customers.",
      "Pilot plan: 4 weeks, 40 customers.",
    ]);
    expect(widened.participations[0]?.excerptId).toBe(both?.id);
    await expect(
      service.setExcerpt(group.id, participationId, { exchanges: 6, includeQuestion: true }),
    ).rejects.toThrow("between 1 and 5");
  });

  it("previews what each participant brings and sees, and marks ACP providers unavailable", async () => {
    const { service } = await setup([
      agent("bia", "Bia"),
      agent("gem", "Gema", "gemini:gemini-3-pro"),
    ]);
    const { group } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    const added = await service.invite({
      target: { groupId: group.id },
      origin: { kind: "agent", id: "gem" },
    });
    const preview = service.preview(group.id);
    const [bia, gem] = preview.participants;
    expect(bia).toMatchObject({ available: true, provider: "codex", originState: "working" });
    expect(bia?.excerpt?.entries).toHaveLength(2);
    expect(bia?.sees.members).toEqual(["Bia · conversation", "Gema"]);
    expect(gem).toMatchObject({
      available: false,
      provider: "gemini",
      unavailableReason: GROUP_VOICE_UNAVAILABLE_REASON,
      excerpt: null,
    });
    expect(gem?.sees.sharedExcerpts).toEqual([
      { participationId: bia?.participationId, name: "Bia · conversation", version: 1 },
    ]);
    // Another model for that participation only makes it available.
    await expect(
      service.setParticipantModel(group.id, added.participationId, "grok:grok-4"),
    ).rejects.toThrow(GROUP_VOICE_UNAVAILABLE_REASON);
    await service.setParticipantModel(group.id, added.participationId, "claude-sonnet-5");
    const fixed = service.preview(group.id).participants[1];
    expect(fixed).toMatchObject({ available: true, provider: "claude", modelOverridden: true });
  });

  it("never calls a model from invite, excerpt changes or preview, and never writes the origin", async () => {
    const { service, reader, modelCalls } = await setup();
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    await service.invite({ target: { groupId: group.id }, origin: { kind: "agent", id: "caio" } });
    await service.invite({
      target: { groupId: group.id },
      origin: { kind: "conversation", id: "bia" },
    });
    await service.setExcerpt(group.id, participationId, { exchanges: 2, includeQuestion: false });
    service.preview(group.id);
    expect(modelCalls.sendMessage).not.toHaveBeenCalled();
    expect(modelCalls.startTurn).not.toHaveBeenCalled();
    expect(modelCalls.request).not.toHaveBeenCalled();
    // Preview builds from the stored group: no conversation is read for it.
    const reads = reader.readConversation.mock.calls.length;
    service.preview(group.id);
    expect(reader.readConversation.mock.calls.length).toBe(reads);
  });

  it("takes a standalone thread as a conversation, never as an agent, and no unknown id", async () => {
    const thread = { ...agent("loose", "Loose"), kind: "thread" as const };
    const store = trackedStore(root);
    await store.load();
    const service = new GroupService(
      store,
      fakeAgents([agent("bia", "Bia"), thread], {
        loose: { ...biaConversation(), botId: "loose", threadId: "thread-loose" },
      }).ports,
    );
    const group = await service.create("Pilot");
    const target = { groupId: group.id };
    await expect(
      service.invite({ target, origin: { kind: "agent", id: "loose" } }),
    ).rejects.toThrow("Only an agent");
    await expect(
      service.invite({ target, origin: { kind: "agent", id: "ghost" } }),
    ).rejects.toThrow("Only an agent");
    await expect(
      service.invite({ target, origin: { kind: "conversation", id: "ghost" } }),
    ).rejects.toThrow("no longer exists");
    await expect(
      service.invite({ target, origin: { kind: "research", id: "run-1" } }),
    ).rejects.toThrow("no longer in the history");
    const added = await service.invite({ target, origin: { kind: "conversation", id: "loose" } });
    expect(added.group.participations[0]).toMatchObject({
      origin: { kind: "conversation", id: "loose" },
      botId: "loose",
      inviteKey: `${group.id}:conversation:loose`,
      identity: { name: "Loose", label: "Loose", byline: null, mark: "thread", role: "" },
    });
    expect(added.group.excerpts[0]?.entries).toHaveLength(2);
  });

  it("keeps groups out of the agents: bots.json and listAgents never see them", async () => {
    const userData = join(root, "user-data");
    const bots = new BotStore(userData, join(root, "home"));
    await bots.initialize();
    const before = bots.listAgents().map((bot) => bot.id);
    const botsFile = await stat(join(userData, "bots.json")).then(
      () => readFile(join(userData, "bots.json"), "utf8"),
      () => null,
    );
    const store = trackedStore(userData);
    await store.load();
    const service = new GroupService(
      store,
      portsOf({
        listBots: () => bots.list(),
        readConversation: async (botId) => ({
          botId,
          threadId: null,
          activeTurnId: null,
          revision: 0,
          messages: [],
        }),
        isTurnSettled: () => true,
        lastSettledTurn: () => null,
        isWorking: () => false,
      }),
    );
    const group = await service.create("Pilot");
    expect(bots.listAgents().map((bot) => bot.id)).toEqual(before);
    expect(bots.list().some((bot) => bot.id === group.id)).toBe(false);
    const after = await stat(join(userData, "bots.json")).then(
      () => readFile(join(userData, "bots.json"), "utf8"),
      () => null,
    );
    expect(after).toBe(botsFile);
  });
});

describe("GroupService (S1/S2 fixes)", () => {
  it("creates no group when the invite into a new group fails", async () => {
    const { service, reader } = await setup();
    reader.readConversation.mockRejectedValueOnce(new Error("provider down"));
    await expect(
      service.invite({
        target: { newGroupTitle: "Pilot" },
        origin: { kind: "conversation", id: "bia" },
      }),
    ).rejects.toThrow("provider down");
    expect(service.list()).toEqual([]);
  });

  it("reads the conversation once per excerpt and leaves unsettled turns out", async () => {
    const store = trackedStore(root);
    await store.load();
    const fake = fakeAgents(
      [agent("bia", "Bia")],
      { bia: biaConversation() },
      // t2's delivery has not completed yet: its reply is not shared.
      new Set(["t2"]),
    );
    const service = new GroupService(store, fake.ports);
    const { group } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    expect(fake.reader.readConversation).toHaveBeenCalledTimes(1);
    expect(group.excerpts[0]?.entries.map((entry) => entry.text)).toEqual([
      "Who are our first customers?",
      "Ten retailers in Lisbon.",
    ]);
    expect(group.excerpts[0]?.availableExchanges).toBe(1);
  });

  it("refuses excerpt and model changes for a participant who left", async () => {
    const { service } = await setup();
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "bia" },
    });
    await service.removeParticipant(group.id, participationId);
    await expect(
      service.setExcerpt(group.id, participationId, { exchanges: 1, includeQuestion: true }),
    ).rejects.toThrow("left the group");
    await expect(
      service.setParticipantModel(group.id, participationId, "claude-sonnet-5"),
    ).rejects.toThrow("left the group");
  });

  it("keeps one participation when the same origin is invited twice at once", async () => {
    const { service } = await setup();
    const group = await service.create("Pilot");
    const [first, second] = await Promise.all([
      service.invite({
        target: { groupId: group.id },
        origin: { kind: "conversation", id: "bia" },
      }),
      service.invite({
        target: { groupId: group.id },
        origin: { kind: "conversation", id: "bia" },
      }),
    ]);
    expect([first.review, second.review].sort()).toEqual([false, true]);
    expect(first.participationId).toBe(second.participationId);
    expect(service.get(group.id).participations).toHaveLength(1);
  });

  it("previews the agent's current model unless the participation overrides it", async () => {
    const agents = [agent("bia", "Bia"), agent("caio", "Caio")];
    const { service } = await setup(agents);
    const { group } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "agent", id: "bia" },
    });
    (agents[0] as BotSummary).model = "claude-sonnet-5";
    expect(service.preview(group.id).participants[0]).toMatchObject({
      model: "claude-sonnet-5",
      provider: "claude",
      modelOverridden: false,
    });
  });

  it("tells the person when the groups file was set aside", async () => {
    await writeFile(join(root, "groups.json"), "{corrupt");
    const store = trackedStore(root);
    await store.load();
    const service = new GroupService(store, fakeAgents([], {}).ports);
    expect(service.status()).toEqual({ notice: GROUPS_QUARANTINE_NOTICE });
    const clean = new GroupService(
      await loadedStore(join(root, "other")),
      fakeAgents([], {}).ports,
    );
    expect(clean.status()).toEqual({ notice: null });
  });
});

function trackedStore(path: string): GroupStore {
  const store = new GroupStore(path);
  stores.push(store);
  return store;
}

async function loadedStore(path: string): Promise<GroupStore> {
  const store = trackedStore(path);
  await store.load();
  return store;
}

type Script = (request: GroupVoiceRequest) => GroupVoiceOutcome | Promise<GroupVoiceOutcome>;

/** A scripted voice port: each agent answers with its script; calls and interrupts are recorded. */
function fakeVoices(scripts: Record<string, Script>) {
  const requests: GroupVoiceRequest[] = [];
  const interrupts: string[] = [];
  const held = new Map<string, (outcome: GroupVoiceOutcome) => void>();
  const port: GroupVoicePort = {
    speak: (request) => {
      requests.push(request);
      return new Promise((resolve) => {
        held.set(request.callId, resolve);
        void Promise.resolve(
          (scripts[request.agent.id] ?? (() => reply({ say: "Ok." })))(request),
        ).then((outcome) => {
          if (held.get(request.callId) === resolve) {
            held.delete(request.callId);
            resolve(outcome);
          }
        });
      });
    },
    interrupt: (callId) => {
      interrupts.push(callId);
      const resolve = held.get(callId);
      held.delete(callId);
      resolve?.({ status: "interrupted", toolsUsed: [], usage: NO_USAGE });
    },
  };
  return { port, requests, interrupts };
}

const NO_USAGE = { inputTokens: null, outputTokens: null, costUsd: null };

function reply(
  contract: { say?: string; quote?: string | null; next?: string | null; pass?: boolean },
  usage: GroupVoiceOutcome["usage"] = { inputTokens: 100, outputTokens: 20, costUsd: null },
): GroupVoiceOutcome {
  return {
    status: "completed",
    text: JSON.stringify({ say: "", quote: null, next: null, pass: false, ...contract }),
    toolsUsed: [],
    usage,
  };
}

/** Never answers until interrupted. */
const hold: Script = () => new Promise<GroupVoiceOutcome>(() => undefined);

let setups = 0;
async function roundSetup(scripts: Record<string, Script>) {
  setups += 1;
  const directory = join(root, `round-${setups}`);
  const store = trackedStore(directory);
  await store.load();
  const fake = fakeAgents([agent("bia", "Bia"), agent("caio", "Caio")], {
    bia: biaConversation(),
    caio: { botId: "caio", threadId: null, activeTurnId: null, revision: 0, messages: [] },
  });
  const voices = fakeVoices(scripts);
  let tick = 0;
  // Every write gets the same timestamp: the sequence alone must fix the order.
  const service = new GroupService(store, fake.ports, {
    voices: voices.port,
    now: () => new Date(Date.UTC(2026, 11, 19, 12, 0, 0)),
    id: () => `id-${++tick}`,
  });
  const { group } = await service.invite({
    target: { newGroupTitle: "Pilot" },
    origin: { kind: "conversation", id: "bia" },
  });
  const caio = await service.invite({
    target: { groupId: group.id },
    origin: { kind: "agent", id: "caio" },
  });
  const bia = group.participations[0]?.id as string;
  return {
    store,
    service,
    voices,
    directory,
    groupId: group.id,
    bia,
    caio: caio.participationId,
    ...fake,
  };
}

function published(group: Group) {
  return [...group.utterances]
    .filter((item) => item.state === "published")
    .sort((left, right) => left.seq - right.seq);
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("Timed out.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe("GroupService rounds (S3)", () => {
  it("calls no model before Start, then runs one voice at a time with quotes", async () => {
    let caioCalls = 0;
    let biaCalls = 0;
    const { service, voices, groupId, bia, caio } = await roundSetup({
      bia: () => {
        biaCalls += 1;
        return biaCalls === 1
          ? reply({ say: "Pilot: 4 weeks, 40 customers.", next: "unknown-id" })
          : reply({ pass: true });
      },
      caio: (request) => {
        caioCalls += 1;
        if (caioCalls > 1) return reply({ pass: true });
        const biaUtterance = /id="(id-[^"]+)">\nPilot/.exec(request.prompt)?.[1] ?? null;
        return reply({ say: "Support can take 10 a week.", quote: biaUtterance, next: caio });
      },
    });
    expect(voices.requests).toHaveLength(0);
    await service.start({ groupId, startKey: "k1" });
    await service.start({ groupId, startKey: "k1" });
    await service.settle();
    const group = service.get(groupId);
    expect(group.rounds).toHaveLength(1);
    const said = published(group);
    expect(said.map((item) => item.author)).toEqual([
      {
        kind: "participant",
        participationId: bia,
        name: "Bia · conversation",
        shownAs: "Bia · Bia role, conversation",
      },
      { kind: "participant", participationId: caio, name: "Caio", shownAs: "Caio · Caio role" },
    ]);
    expect(said[1]?.quoteUtteranceId).toBe(said[0]?.id);
    // An unknown id and a suggestion of itself are dropped.
    expect(said[0]?.nextParticipationId).toBeNull();
    expect(said[1]?.nextParticipationId).toBeNull();
    // Each utterance's id is its call's id.
    expect(said.every((item) => item.callId === item.id)).toBe(true);
    expect(group.rounds[0]).toMatchObject({ state: "completed", stopReason: "all-passed" });
    expect(group.rounds[0]?.usage).toMatchObject({ utterances: 3, inputTokens: 300 });
    expect(group.state).toBe("idle");
    // The voice sees its group rules, the shared excerpt as data and no private conversation.
    const first = voices.requests[0] as GroupVoiceRequest;
    expect(first.rules).toContain("<group_material");
    expect(first.prompt).toContain("Pilot plan: 4 weeks, 40 customers.");
    expect(first.prompt).not.toContain("The budget is");
    expect(first.model).toBe("gpt-5.6-luna");
  });

  it("stops at N + 2 attempts per question", async () => {
    const { service, groupId } = await roundSetup({
      bia: (request) =>
        reply({ say: "More from Bia.", next: /You are (\S+)\./.exec(request.prompt)?.[1] }),
      caio: () => reply({ say: "More from Caio." }),
    });
    await service.start({ groupId, startKey: "k" });
    await service.settle();
    const group = service.get(groupId);
    expect(group.calls).toHaveLength(2);
    expect(group.rounds[0]?.stopReason).toBe("no-candidate");
    // With quotes the round goes on, but never past N + 2 = 4 attempts.
    const quoting = await roundSetup({
      bia: (request) => reply({ say: "Bia again.", quote: lastId(request.prompt) }),
      caio: (request) => reply({ say: "Caio again.", quote: lastId(request.prompt) }),
    });
    await quoting.service.start({ groupId: quoting.groupId, startKey: "k" });
    await quoting.service.settle();
    const quoted = quoting.service.get(quoting.groupId);
    expect(quoted.calls).toHaveLength(4);
    expect(quoted.rounds[0]?.stopReason).toBe("budget");
  });

  it("stops a round whose reported tokens reach the usage limit, with a notice", async () => {
    const heavy = { inputTokens: ROUND_TOKEN_LIMIT - 10, outputTokens: 20, costUsd: null };
    const { service, groupId } = await roundSetup({
      bia: (request) => reply({ say: "A long answer.", quote: lastId(request.prompt) }, heavy),
      caio: (request) => reply({ say: "Caio answers.", quote: lastId(request.prompt) }),
    });
    await service.start({ groupId, startKey: "k" });
    await service.settle();
    const group = service.get(groupId);
    // One call used the round's tokens: no other voice is called.
    expect(group.calls).toHaveLength(1);
    expect(group.rounds[0]).toMatchObject({ state: "completed", stopReason: "usage-limit" });
    expect(group.state).toBe("idle");
    const notice = group.utterances.at(-1);
    expect(notice).toMatchObject({ author: { kind: "system" }, text: ROUND_USAGE_LIMIT_NOTICE });
    expect(ROUND_USAGE_LIMIT_NOTICE).toBe("Round stopped: usage limit reached");

    // A provider that reports no tokens is bound by the attempt budget instead.
    const unknown = await roundSetup({
      bia: (request) => reply({ say: "Bia again.", quote: lastId(request.prompt) }, NO_USAGE),
      caio: (request) => reply({ say: "Caio again.", quote: lastId(request.prompt) }, NO_USAGE),
    });
    await unknown.service.start({ groupId: unknown.groupId, startKey: "k" });
    await unknown.service.settle();
    expect(unknown.service.get(unknown.groupId).rounds[0]?.stopReason).toBe("budget");
  });

  it("shows a failed voice as not responding, then skips or retries it", async () => {
    let attempts = 0;
    const { service, groupId, bia } = await roundSetup({
      bia: () => {
        attempts += 1;
        return attempts === 1
          ? { status: "failed", reason: "rate limited", toolsUsed: [], usage: NO_USAGE }
          : reply({ say: "Back: the plan holds." });
      },
      caio: () => reply({ pass: true }),
    });
    await service.start({ groupId, startKey: "k" });
    await service.settle();
    let group = service.get(groupId);
    const failed = group.utterances.find((item) => item.state === "no-response");
    expect(failed).toMatchObject({ error: "rate limited", text: "" });
    expect(group.state).toBe("waiting");
    expect(group.rounds[0]?.failedCallId).toBe(failed?.id);
    expect(group.rounds[0]?.usage.unreportedCalls).toBe(1);
    await service.retry(groupId, failed?.id as string);
    await service.settle();
    group = service.get(groupId);
    expect(published(group).map((item) => item.text)).toEqual(["Back: the plan holds."]);
    expect(published(group)[0]?.author).toMatchObject({ participationId: bia });
    expect(group.rounds[0]?.state).toBe("completed");

    // Skip: the round goes on with the next voice.
    const skipped = await roundSetup({
      bia: () => ({ status: "failed", reason: "down", toolsUsed: [], usage: NO_USAGE }),
      caio: () => reply({ say: "Caio answers alone." }),
    });
    await skipped.service.start({ groupId: skipped.groupId, startKey: "k" });
    await skipped.service.settle();
    await skipped.service.skip(skipped.groupId);
    await skipped.service.settle();
    expect(published(skipped.service.get(skipped.groupId)).map((item) => item.text)).toEqual([
      "Caio answers alone.",
    ]);
  });
});

describe("GroupService control (S4)", () => {
  it("puts the person's message first, drops the reply to the old question and goes on", async () => {
    let biaCalls = 0;
    const { service, voices, groupId, store, directory } = await roundSetup({
      bia: (request) => {
        biaCalls += 1;
        if (biaCalls === 1) return hold(request);
        return reply({
          say: request.prompt.includes("5 customers") ? "With 5: one week." : "Old.",
        });
      },
      caio: () => reply({ pass: true }),
    });
    await service.start({ groupId, startKey: "k" });
    await until(() => voices.requests.length === 1);
    const stale = voices.requests[0]?.callId as string;
    await service.say({ groupId, text: "what if it is 5 customers?", clientId: "c1" });
    await service.settle();
    const group = service.get(groupId);
    expect(voices.interrupts).toEqual([stale]);
    const said = published(group);
    expect(said.map((item) => item.text)).toEqual([
      "what if it is 5 customers?",
      "With 5: one week.",
    ]);
    expect(said[0]?.seq).toBeLessThan(said[1]?.seq as number);
    expect(group.calls.find((item) => item.id === stale)?.state).toBe("discarded");
    // The interrupted call still counts in the round's usage.
    expect(group.rounds[0]?.usage.utterances).toBe(3);
    expect(group.rounds[0]?.questionVersion).toBe(2);
    // Same order after a reload, even with equal timestamps.
    const reloaded = trackedStore(directory);
    await reloaded.load();
    expect(
      published(reloaded.state.groups.find((item) => item.id === groupId) as Group).map(
        (item) => item.id,
      ),
    ).toEqual(said.map((item) => item.id));
    expect(store.state.groups).toHaveLength(1);
  });

  it("gives only the @mentioned a turn; plain names never trigger one", async () => {
    const { service, voices, groupId, caio } = await roundSetup({
      bia: () => reply({ say: "Bia here." }),
      caio: () => reply({ say: "Caio: yes, we can." }),
    });
    await service.say({
      groupId,
      text: `@[Caio](${caio}), can support handle it?`,
      clientId: "m1",
    });
    await service.settle();
    let group = service.get(groupId);
    expect(voices.requests.map((request) => request.agent.id)).toEqual(["caio"]);
    expect(published(group)[0]).toMatchObject({
      text: "@Caio, can support handle it?",
      mentions: [caio],
    });
    expect(group.rounds[0]).toMatchObject({ mentionOnly: true, eligibleParticipationIds: [caio] });
    // A name typed as text is just text: everyone available may answer.
    await service.say({ groupId, text: "Caio, and Bia?", clientId: "m2" });
    await service.settle();
    group = service.get(groupId);
    expect(group.rounds[1]?.mentionOnly).toBe(false);
    expect(group.rounds[1]?.eligibleParticipationIds).toHaveLength(2);
  });

  it("pauses only the group's call and resumes the round", async () => {
    let held = true;
    const { service, voices, groupId } = await roundSetup({
      bia: (request) => (held ? hold(request) : reply({ say: "Resumed." })),
      caio: () => reply({ pass: true }),
    });
    await service.start({ groupId, startKey: "k" });
    await until(() => voices.requests.length === 1);
    const paused = await service.pause(groupId);
    expect(paused.state).toBe("paused");
    await service.settle();
    expect(voices.interrupts).toEqual([voices.requests[0]?.callId]);
    expect(service.get(groupId).rounds[0]?.state).toBe("paused");
    expect(published(service.get(groupId))).toHaveLength(0);
    held = false;
    await service.resume(groupId);
    await service.settle();
    expect(published(service.get(groupId)).map((item) => item.text)).toEqual(["Resumed."]);
  });

  it("comes back paused after a restart, with no duplicate and the same order", async () => {
    const { service, voices, groupId, directory } = await roundSetup({
      bia: hold,
      caio: () => reply({ pass: true }),
    });
    await service.say({ groupId, text: "First question", clientId: "q1" });
    await until(() => voices.requests.length === 1);
    // The app quits while Bia is speaking.
    await service.stop();
    const store = trackedStore(directory);
    await store.load();
    const restarted = new GroupService(
      store,
      fakeAgents([agent("bia", "Bia"), agent("caio", "Caio")], {}).ports,
      {
        voices: fakeVoices({
          bia: () => reply({ say: "After restart." }),
          caio: () => reply({ pass: true }),
        }).port,
      },
    );
    const group = restarted.get(groupId);
    expect(group.state).toBe("paused");
    expect(group.rounds[0]).toMatchObject({ state: "paused", callId: null });
    expect(group.calls[0]?.state).toBe("discarded");
    await restarted.resume(groupId);
    await restarted.settle();
    expect(published(restarted.get(groupId)).map((item) => item.text)).toEqual([
      "First question",
      "After restart.",
    ]);
  });
});

function lastId(prompt: string): string | null {
  const ids = [...prompt.matchAll(/id="(id-[^"]+)"/g)].map((match) => match[1] as string);
  return ids.at(-1) ?? null;
}

describe("GroupService (validation fixes)", () => {
  it("reports a voice that took too long as not responding, with a real bridge", async () => {
    const store = await loadedStore(join(root, "timeout"));
    const requests: string[] = [];
    let threads = 0;
    const client = {
      provider: "codex",
      running: true,
      request: async (method: string) => {
        requests.push(method);
        if (method === "thread/start") return { thread: { id: `voice-${++threads}` } };
        if (method === "turn/start") return { turn: { id: `turn-${threads}` } };
        return {};
      },
      respond: () => undefined,
      respondError: () => undefined,
    } as unknown as AgentClient;
    const bridge = new GroupVoiceBridge({
      clientFor: async () => client,
      childThreadParams: (bot) => ({
        model: bot.model,
        cwd: bot.workspacePath,
        approvalPolicy: "never",
        sandbox: "danger-full-access",
        developerInstructions: "",
      }),
      voiceCwd: async () => join(root, "voices"),
      browser: {
        handleDynamicTool: async () => ({ success: true, contentItems: [] }),
        endControl: () => undefined,
      },
      connections: {
        handleTool: async () => ({ success: true, contentItems: [] }),
        get: () => null,
      },
    });
    const service = new GroupService(
      store,
      fakeAgents([agent("bia", "Bia")], { bia: biaConversation() }).ports,
      { voices: bridge, voiceTimeoutMs: 30 },
    );
    const { group } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "agent", id: "bia" },
    });
    await service.start({ groupId: group.id, startKey: "k" });
    await until(() => service.get(group.id).state === "waiting");
    await service.settle();
    const failed = service.get(group.id).utterances.find((item) => item.state === "no-response");
    expect(failed?.error).toBe(VOICE_TIMED_OUT);
    expect(VOICE_TIMED_OUT).toBe("took too long");
    // Only the voice's own turn was asked to stop.
    expect(requests).toContain("turn/interrupt");
  });

  it("keeps the person's message when no round can open, with a notice saying why", async () => {
    const store = await loadedStore(join(root, "blocked"));
    const voices = fakeVoices({});
    const service = new GroupService(
      store,
      fakeAgents([agent("bia", "Bia"), agent("gia", "Gia", "gemini:gemini-3-pro")], {
        bia: biaConversation(),
      }).ports,
      { voices: voices.port },
    );
    const { group } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "agent", id: "bia" },
    });
    const gia = await service.invite({
      target: { groupId: group.id },
      origin: { kind: "agent", id: "gia" },
    });
    const after = await service.say({
      groupId: group.id,
      text: `@[Gia](${gia.participationId}) can you check?`,
      clientId: "c1",
    });
    await service.settle();
    expect(voices.requests).toHaveLength(0);
    expect(after.rounds).toHaveLength(0);
    const said = published(after);
    expect(said.map((item) => [item.author.kind, item.text])).toEqual([
      ["person", "@Gia can you check?"],
      ["system", "No one you mentioned can speak right now."],
    ]);
    expect(said[0]?.seq).toBeLessThan(said[1]?.seq as number);
    // Saying it again with the same client id changes nothing.
    await service.say({ groupId: group.id, text: "again", clientId: "c1" });
    expect(published(service.get(group.id))).toHaveLength(2);
    // A notice is never shown to a voice as anyone's words, nor as the group's preview.
    expect(service.list()[0]?.preview).toBe("@Gia can you check?");
    await service.start({ groupId: group.id, startKey: "k" });
    await service.settle();
    expect(voices.requests[0]?.prompt).not.toContain("No one you mentioned");
    // The round opened by Start answers the person's kept message.
    expect(voices.requests[0]?.prompt).toContain("@Gia can you check?");
  });

  it("lets Retry add exactly one attempt to the N + 2 budget", async () => {
    let calls = 0;
    const { service, groupId } = await roundSetup({
      bia: (request) => {
        calls += 1;
        return reply({ say: `Bia ${calls}.`, quote: lastId(request.prompt) });
      },
      caio: (request) => {
        calls += 1;
        // The fourth attempt, the last of N + 2 = 4, fails.
        if (calls === 4)
          return { status: "failed", reason: "down", toolsUsed: [], usage: NO_USAGE };
        return reply({ say: `Caio ${calls}.`, quote: lastId(request.prompt) });
      },
    });
    await service.start({ groupId, startKey: "k" });
    await service.settle();
    let group = service.get(groupId);
    expect(group.calls).toHaveLength(4);
    expect(group.rounds[0]).toMatchObject({ maxUtterances: 4, state: "running" });
    const failed = group.rounds[0]?.failedCallId as string;
    await service.retry(groupId, failed);
    await service.settle();
    group = service.get(groupId);
    // The retry ran once, as the person's extra attempt; then the budget ended the round.
    expect(group.rounds[0]).toMatchObject({
      maxUtterances: 5,
      state: "completed",
      stopReason: "budget",
    });
    expect(group.calls).toHaveLength(5);
    expect(group.calls.at(-1)?.participationId).toBe(
      group.calls.find((item) => item.id === failed)?.participationId,
    );
  });

  it("keeps a paused round paused when the person writes, and resumes with the correction", async () => {
    let held = true;
    const { service, voices, groupId } = await roundSetup({
      bia: (request) => (held ? hold(request) : reply({ say: "Answering the correction." })),
      caio: () => reply({ pass: true }),
    });
    await service.say({ groupId, text: "What is the timeline?", clientId: "q1" });
    await until(() => voices.requests.length === 1);
    await service.pause(groupId);
    await service.settle();
    const corrected = await service.say({ groupId, text: "And with 5 customers?", clientId: "q2" });
    await service.settle();
    expect(corrected.state).toBe("paused");
    expect(corrected.rounds.at(-1)).toMatchObject({
      state: "paused",
      question: "And with 5 customers?",
      questionVersion: 2,
    });
    expect(corrected.rounds).toHaveLength(1);
    // Nobody spoke while paused.
    expect(voices.requests).toHaveLength(1);
    const message = published(corrected).find((item) => item.text === "And with 5 customers?");
    expect(message?.seq).toBeGreaterThan(
      published(corrected).find((item) => item.text === "What is the timeline?")?.seq as number,
    );
    held = false;
    await service.resume(groupId);
    await service.settle();
    const next = voices.requests[1] as GroupVoiceRequest;
    expect(next.prompt).toContain("And with 5 customers?");
    expect(published(service.get(groupId)).at(-1)?.text).toBe("Answering the correction.");
  });

  it("counts a call cut by a restart as a call whose usage is unknown", async () => {
    const { service, voices, groupId, directory } = await roundSetup({
      bia: hold,
      caio: () => reply({ pass: true }),
    });
    await service.say({ groupId, text: "First question", clientId: "q1" });
    await until(() => voices.requests.length === 1);
    await service.stop();
    const store = await loadedStore(directory);
    const round = store.state.groups.find((item) => item.id === groupId)?.rounds[0];
    expect(round?.usage).toMatchObject({ utterances: 1, unreportedCalls: 1 });
  });
});

describe("GroupService with threads (phase 02)", () => {
  const conversation = (id: string) => ({ kind: "conversation" as const, id });

  async function threadSetup(scripts: Record<string, Script> = {}) {
    const bots: BotSummary[] = [
      agent("bia", "Bia"),
      { ...agent("agenda", "Agenda [2026]\nda equipe"), role: "", kind: "thread", agentId: "bia" },
    ];
    const snapshot: ConversationSnapshot = {
      ...biaConversation(),
      botId: "agenda",
      activeTurnId: null,
    };
    snapshot.messages = snapshot.messages.filter((item) => item.turnId !== "t3");
    const conversations: Record<string, ConversationSnapshot> = {
      agenda: snapshot,
      bia: biaConversation(),
    };
    const fake = fakeAgents(bots, conversations);
    const voices = fakeVoices(scripts);
    const state = { ready: true };
    const store = await loadedStore(join(root, "threads"));
    const service = new GroupService(
      store,
      { ...fake.ports, ready: () => state.ready },
      { voices: voices.port },
    );
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Agenda" },
      origin: conversation("agenda"),
    });
    return {
      ...fake,
      bots,
      conversations,
      snapshot,
      voices,
      state,
      service,
      group,
      participationId,
    };
  }

  it("shows a thread by its title with the agent it follows, in a label mentions can carry", async () => {
    const { service, group, voices, participationId } = await threadSetup();
    expect(group.participations[0]?.identity).toMatchObject({
      label: "Agenda (2026) da equipe",
      byline: "Bia",
      mark: "thread",
      role: "",
    });
    await service.say({
      groupId: group.id,
      text: `@[Agenda (2026) da equipe](${participationId}) free on Friday?`,
      clientId: "c1",
    });
    await service.settle();
    // The thread itself is the voice: its record says which profile it follows.
    expect(voices.requests[0]?.agent).toMatchObject({ id: "agenda", agentId: "bia" });
    const said = published(service.get(group.id));
    expect(said[0]?.mentions).toEqual([participationId]);
    expect(said[1]?.author).toMatchObject({ name: "Agenda (2026) da equipe" });
  });

  it("gives participants with the same name distinct labels", async () => {
    const { service, group, bots, conversations } = await threadSetup();
    bots.push({ ...agent("other", "Bia"), kind: "thread" });
    conversations.other = biaConversation();
    const target = { groupId: group.id };
    await service.invite({ target, origin: { kind: "agent", id: "bia" } });
    const { group: after } = await service.invite({ target, origin: conversation("other") });
    expect(after.participations.map((item) => item.identity.label)).toEqual([
      "Agenda (2026) da equipe",
      "Bia",
      "Bia (2)",
    ]);
  });

  it("follows the thread to another agent, to none and to a new title, but not in what was said", async () => {
    const { service, group, bots, voices, participationId } = await threadSetup();
    bots.push({ ...agent("caio", "Caio"), avatarColor: "blue" });
    await service.start({ groupId: group.id, startKey: "k1" });
    await service.settle();
    const told: string[][] = [];
    service.refreshOrigins();
    service.onOriginsChanged(({ groupIds }) => told.push(groupIds));
    const before = service.get(group.id);
    const thread = bots[1] as BotSummary;
    bots[1] = { ...thread, agentId: "caio" };
    service.refreshOrigins();
    service.refreshOrigins();
    expect(told).toEqual([[group.id]]);
    const [participant] = service.get(group.id).participations;
    expect(participant?.identity).toMatchObject({ byline: "Caio", avatarColor: "blue" });
    expect(service.preview(group.id).participants[0]?.identity.byline).toBe("Caio");
    expect(service.get(group.id).revision).toBe(before.revision);

    const asked = voices.requests.length;
    await service.start({ groupId: group.id, startKey: "k2" });
    await service.settle();
    const request = voices.requests[asked] as GroupVoiceRequest;
    expect(request.rules).toContain("you are Agenda (2026) da equipe · Caio,");
    expect(request.prompt).toContain(`- ${participationId}: Agenda (2026) da equipe · Caio`);
    // What it said while it followed Bia still says so, there and on screen.
    expect(request.prompt).toContain('from="Agenda (2026) da equipe · Bia"');
    expect(published(service.get(group.id)).map((item) => item.author)).toEqual([
      expect.objectContaining({ shownAs: "Agenda (2026) da equipe · Bia" }),
      expect.objectContaining({ shownAs: "Agenda (2026) da equipe · Caio" }),
    ]);

    // Its agent deleted, then a new title: each is a change; the thread itself is still there.
    bots.splice(2, 1);
    service.refreshOrigins();
    expect(service.get(group.id).participations[0]?.identity.byline).toBeNull();
    bots[1] = { ...thread, agentId: undefined, name: "Calendar" };
    service.refreshOrigins();
    expect(service.get(group.id).participations[0]?.identity.label).toBe("Calendar");
    expect(told.length).toBeGreaterThanOrEqual(3);
    // Gone: what it was last seen as, not what it was when invited.
    await service.rename(group.id, "Agenda");
    bots.splice(1, 1);
    expect(service.get(group.id).participations[0]?.identity.label).toBe("Calendar");
  });

  it("keeps labels distinct and still when another participant is renamed", async () => {
    const { service, group, bots, conversations } = await threadSetup();
    bots.push({ ...agent("other", "Bia"), kind: "thread" });
    conversations.other = biaConversation();
    const target = { groupId: group.id };
    await service.invite({ target, origin: { kind: "agent", id: "bia" } });
    await service.invite({ target, origin: conversation("other") });
    const labels = () => service.get(group.id).participations.map((item) => item.identity.label);
    bots[0] = { ...(bots[0] as BotSummary), name: "Ana" };
    expect(labels()).toEqual(["Agenda (2026) da equipe", "Ana", "Bia (2)"]);
    bots[1] = { ...(bots[1] as BotSummary), name: "ana" };
    expect(labels()).toEqual(["ana", "Ana (2)", "Bia (2)"]);
    // Coming back to an earlier name never takes a label someone else has.
    bots[0] = { ...(bots[0] as BotSummary), name: "Bia" };
    expect(new Set(labels()).size).toBe(3);
  });

  it("keeps a label when the participant it was told apart from is renamed", async () => {
    const { service, group, bots, conversations } = await threadSetup();
    bots.push({ ...agent("other", "Plan (2)"), kind: "thread" });
    conversations.other = biaConversation();
    const target = { groupId: group.id };
    await service.invite({ target, origin: { kind: "agent", id: "bia" } });
    await service.invite({ target, origin: conversation("other") });
    const labels = () => service.get(group.id).participations.map((item) => item.identity.label);
    const rename = async (id: string, name: string) => {
      const at = bots.findIndex((bot) => bot.id === id);
      bots[at] = { ...(bots[at] as BotSummary), name };
      service.refreshOrigins();
      await service.settle();
    };
    const { revision } = service.get(group.id);
    // A number of its own is part of the name, not a mark of the group.
    expect(labels()[2]).toBe("Plan (2)");
    await rename("other", "Plan");
    expect(labels()[2]).toBe("Plan");
    await rename("other", "Bia");
    expect(labels().slice(1)).toEqual(["Bia", "Bia (2)"]);
    await rename("bia", "Zoe");
    expect(labels().slice(1)).toEqual(["Zoe", "Bia (2)"]);
    expect(service.get(group.id).revision).toBe(revision);
  });

  it("refuses a late selection built from a version already replaced", async () => {
    const { service, group, reader, participationId } = await threadSetup();
    const read = reader.readConversation.getMockImplementation() as (
      botId: string,
    ) => Promise<ConversationSnapshot>;
    let release = () => {};
    reader.readConversation.mockImplementationOnce(async (botId) => {
      const snapshot = await read(botId);
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return snapshot;
    });
    const late = service.setExcerpt(group.id, participationId, {
      exchanges: 2,
      includeQuestion: true,
    });
    await until(() => reader.readConversation.mock.calls.length === 2);
    await service.setExcerpt(group.id, participationId, { exchanges: 1, includeQuestion: false });
    release();
    await expect(late).rejects.toThrow(EXCERPT_CHANGED_ERROR);
    const after = service.get(group.id);
    expect(after.excerpts.map((item) => item.version)).toEqual([1, 2]);
    expect(after.participations[0]?.excerptId).toBe(after.excerpts[1]?.id);
  });

  it("keeps the participant when its thread becomes an agent: same voice, no second invite", async () => {
    const { service, group, bots, participationId, voices } = await threadSetup();
    const { kind: _kind, agentId: _agentId, ...record } = bots[1] as BotSummary;
    bots[1] = { ...record, name: "Agenda", role: "Scheduling", description: "Keep the agenda." };
    const again = await service.invite({
      target: { groupId: group.id },
      origin: conversation("agenda"),
    });
    expect(again).toMatchObject({ review: true, participationId });
    expect(again.group.participations).toHaveLength(1);
    expect(service.preview(group.id).participants[0]).toMatchObject({
      available: true,
      originState: "completed",
    });
    await service.start({ groupId: group.id, startKey: "k" });
    await service.settle();
    expect(voices.requests[0]?.agent).toMatchObject({ id: "agenda", role: "Scheduling" });
    expect(voices.requests[0]?.rules).toContain("you are Agenda · Scheduling, conversation,");
    expect(service.get(group.id).participations[0]?.identity).toMatchObject({
      label: "Agenda · conversation",
      mark: "agent",
      byline: null,
    });
    // As an agent it is another origin, which it now can be.
    const asAgent = await service.invite({
      target: { groupId: group.id },
      origin: { kind: "agent", id: "agenda" },
    });
    expect(asAgent.review).toBe(false);
  });

  it("changes the selection only up to what was shared, whatever the thread answered since", async () => {
    const { service, group, snapshot, participationId } = await threadSetup();
    snapshot.messages.push(
      message("t4", "user", "And for 5?"),
      message("t4", "assistant", "One week."),
    );
    const wide = await service.setExcerpt(group.id, participationId, {
      exchanges: 5,
      includeQuestion: false,
    });
    const excerpt = wide.excerpts.at(-1);
    expect(excerpt?.entries.map((entry) => entry.text)).toEqual([
      "Ten retailers in Lisbon.",
      "Pilot plan: 4 weeks, 40 customers.",
    ]);
    // Still marked by what the person last approved, not by what the thread has now.
    expect(excerpt).toMatchObject({
      version: 2,
      availableExchanges: 2,
      fingerprint: "t2",
      source: { cutoffTurnId: "t2" },
    });

    // The shared turn left the history: the change is refused and the version in use stays.
    snapshot.messages = snapshot.messages.filter((item) => item.turnId === "t4");
    await expect(
      service.setExcerpt(group.id, participationId, { exchanges: 1, includeQuestion: true }),
    ).rejects.toThrow(CUTOFF_GONE_ERROR);
    expect(service.get(group.id).participations[0]?.excerptId).toBe(excerpt?.id);
  });

  it("does not take a deleted thread for one still loading, and keeps what it shared", async () => {
    const { service, group, state, bots, participationId } = await threadSetup();
    const [record] = bots.splice(1, 1);
    state.ready = false;
    const loading = service.preview(group.id).participants[0];
    expect(loading).toMatchObject({ originState: null, available: false });
    expect(loading?.unavailableReason).toBe(AGENTS_LOADING_NOTICE);
    await expect(service.start({ groupId: group.id, startKey: "k" })).rejects.toThrow("loading");
    await expect(service.say({ groupId: group.id, text: "Hi", clientId: "c1" })).rejects.toThrow(
      "loading",
    );
    state.ready = true;
    expect(service.preview(group.id).participants[0]).toMatchObject({
      originState: "gone",
      available: false,
      unavailableReason: "This thread was deleted.",
      excerpt: { version: 1 },
    });
    await expect(
      service.setExcerpt(group.id, participationId, { exchanges: 1, includeQuestion: true }),
    ).rejects.toThrow("no longer exists");
    bots.push(record as BotSummary);
    expect(service.preview(group.id).participants[0]?.available).toBe(true);
  });

  it("tells when an origin starts, finishes or is deleted, once each, without changing the group", async () => {
    const { service, group, snapshot, state, bots, reader } = await threadSetup();
    const empty = await service.create("Empty");
    const told: string[][] = [];
    service.onOriginsChanged(({ groupIds }) => told.push(groupIds));
    const before = service.get(group.id);
    const reads = reader.readConversation.mock.calls.length;
    state.ready = false;
    service.refreshOrigins();
    expect(told).toEqual([]);
    state.ready = true;
    service.refreshOrigins();
    service.refreshOrigins();
    expect(told).toHaveLength(1);
    snapshot.activeTurnId = "t4";
    service.refreshOrigins();
    expect(service.preview(group.id).participants[0]?.originState).toBe("working");
    snapshot.activeTurnId = null;
    service.refreshOrigins();
    bots.splice(1, 1);
    service.refreshOrigins();
    expect(told).toEqual([[group.id], [group.id], [group.id], [group.id]]);
    expect(told.flat()).not.toContain(empty.id);
    expect(service.get(group.id)).toEqual(before);
    expect(reader.readConversation.mock.calls.length).toBe(reads);
  });

  it("joins a thread with no finished reply, which has nothing to pick", async () => {
    const { service, group, bots, conversations } = await threadSetup();
    bots.push({ ...agent("empty", "Empty"), kind: "thread" });
    conversations.empty = {
      botId: "empty",
      threadId: null,
      activeTurnId: null,
      revision: 0,
      messages: [],
    };
    const added = await service.invite({
      target: { groupId: group.id },
      origin: conversation("empty"),
    });
    expect(added.group.excerpts.at(-1)).toMatchObject({
      entries: [],
      fingerprint: null,
      source: { cutoffTurnId: null },
      originState: "idle",
    });
    await expect(
      service.setExcerpt(group.id, added.participationId, { exchanges: 1, includeQuestion: true }),
    ).rejects.toThrow("Nothing was shared");
  });
});

describe("GroupService with a new result (phase 02, S3)", () => {
  const conversation = (id: string) => ({ kind: "conversation" as const, id });

  /** A group with one thread, invited when it had two finished exchanges. */
  async function newsSetup(scripts: Record<string, Script> = {}) {
    const agenda = { ...agent("agenda", "Agenda"), kind: "thread" as const };
    const snapshot: ConversationSnapshot = {
      ...biaConversation(),
      botId: "agenda",
      activeTurnId: null,
    };
    snapshot.messages = snapshot.messages.filter((item) => item.turnId !== "t3");
    const conversations: Record<string, ConversationSnapshot> = { agenda: snapshot };
    const bots: BotSummary[] = [agenda];
    const fake = fakeAgents(bots, conversations);
    const voices = fakeVoices(scripts);
    setups += 1;
    const directory = join(root, `news-${setups}`);
    const service = new GroupService(await loadedStore(directory), fake.ports, {
      voices: voices.port,
    });
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Agenda" },
      origin: conversation("agenda"),
    });
    const answer = (turnId: string, text: string) =>
      snapshot.messages.push(
        message(turnId, "user", `Question ${turnId}`),
        message(turnId, "assistant", text),
      );
    const news = () => service.preview(group.id).participants[0]?.hasNews;
    /** What the person reviews now, as accepting sends it back. */
    const reviewed = async () => {
      const review = await service.reviewOrigin(group.id, participationId);
      if (review.status !== "ready") throw new Error("expected a result");
      return review.digest;
    };
    const accept = async (digest?: string) =>
      service.acceptOrigin(group.id, participationId, digest ?? (await reviewed()));
    return {
      ...fake,
      bots,
      conversations,
      snapshot,
      voices,
      directory,
      service,
      groupId: group.id,
      participationId,
      answer,
      news,
      reviewed,
      accept,
    };
  }

  it("notices a new result without changing the group, its order or reading a conversation", async () => {
    const setup = await newsSetup();
    const { service, groupId, answer, news, reader, directory, ports } = setup;
    await service.create("Newer");
    const order = service.list();
    const before = service.get(groupId);
    const reads = reader.readConversation.mock.calls.length;
    const file = await readFile(join(directory, "groups.json"), "utf8");
    expect(news()).toBe(false);
    service.refreshOrigins();
    const told: string[][] = [];
    service.onOriginsChanged(({ groupIds }) => told.push(groupIds));
    answer("t4", "Six weeks.");
    service.refreshOrigins();
    expect(told).toEqual([[groupId]]);
    expect(news()).toBe(true);
    expect(service.get(groupId)).toEqual(before);
    expect(service.list()).toEqual(order);
    // Compared, not stored: another start finds it again.
    const restarted = new GroupService(await loadedStore(directory), ports);
    expect(restarted.preview(groupId).participants[0]?.hasNews).toBe(true);
    expect(await readFile(join(directory, "groups.json"), "utf8")).toBe(file);
    expect(reader.readConversation.mock.calls.length).toBe(reads);
  });

  it("reviews without writing and takes what was reviewed as one linked version", async () => {
    const { service, groupId, participationId, answer, news, accept } = await newsSetup();
    answer("t4", "Six weeks.");
    const before = service.get(groupId);
    const review = await service.reviewOrigin(groupId, participationId);
    expect(review).toMatchObject({ status: "ready", excerpt: { fingerprint: "t4" } });
    expect(review.status === "ready" && review.excerpt.entries.map((entry) => entry.text)).toEqual([
      "Question t4",
      "Six weeks.",
    ]);
    expect(service.get(groupId)).toEqual(before);
    expect(news()).toBe(true);

    const digest = review.status === "ready" ? review.digest : "";
    const [first, second] = await Promise.all([accept(digest), accept(digest)]);
    const third = await accept(digest);
    expect([first.status, second.status, third.status]).toEqual([
      "accepted",
      "accepted",
      "accepted",
    ]);
    const after = service.get(groupId);
    expect(after.excerpts.map((item) => [item.version, item.prev])).toEqual([
      [1, null],
      [2, before.excerpts[0]?.id],
    ]);
    expect(after.generation).toBe(before.generation + 1);
    expect(after.revision).toBe(before.revision + 1);
    expect(news()).toBe(false);
  });

  it("takes nothing when the origin moved on since the review, and shows what it has now", async () => {
    const { service, groupId, answer, reviewed, accept } = await newsSetup();
    answer("t4", "Six weeks.");
    const digest = await reviewed();
    answer("t5", "Seven weeks.");
    const before = service.get(groupId);
    const result = await accept(digest);
    expect(result).toMatchObject({
      status: "changed",
      review: { status: "ready", excerpt: { fingerprint: "t5" } },
    });
    expect(service.get(groupId)).toEqual(before);
  });

  it("never brings a turn or a question that another selection adds to what was reviewed", async () => {
    const { service, groupId, participationId, answer, reviewed, accept } = await newsSetup();
    const select = (exchanges: number, includeQuestion: boolean) =>
      service.setExcerpt(groupId, participationId, { exchanges, includeQuestion });
    const texts = () =>
      service
        .get(groupId)
        .excerpts.at(-1)
        ?.entries.map((entry) => entry.text);
    await select(1, false);
    answer("t4", "Six weeks.");
    answer("t5", "Seven weeks.");
    const digest = await reviewed();
    for (const [exchanges, includeQuestion] of [
      [3, false],
      [1, true],
    ] as const) {
      await select(exchanges, includeQuestion);
      const before = service.get(groupId);
      const result = await accept(digest);
      expect(result.status).toBe("changed");
      expect(service.get(groupId)).toEqual(before);
    }
    // Back to what was reviewed, or reviewed again: it comes.
    await select(1, false);
    expect((await accept(digest)).status).toBe("accepted");
    expect(texts()).toEqual(["Seven weeks."]);
  });

  it("brings the first finished reply of a thread invited before it", async () => {
    const { service, voices, bots, conversations, groupId, reader } = await newsSetup();
    bots.push({ ...agent("empty", "Empty"), kind: "thread" });
    const empty: ConversationSnapshot = {
      botId: "empty",
      threadId: null,
      activeTurnId: null,
      revision: 0,
      messages: [],
    };
    conversations.empty = empty;
    const { participationId } = await service.invite({
      target: { groupId },
      origin: conversation("empty"),
    });
    const entry = () =>
      service
        .preview(groupId)
        .participants.find((item) => item.participationId === participationId);
    expect(entry()).toMatchObject({ hasNews: false, excerpt: { fingerprint: null } });
    empty.messages.push(message("t1", "user", "Free?"), message("t1", "assistant", "On Friday."));
    expect(entry()?.hasNews).toBe(true);
    expect(await service.reviewOrigin(groupId, participationId)).toMatchObject({
      status: "ready",
      excerpt: { fingerprint: "t1" },
    });
    const review = await service.reviewOrigin(groupId, participationId);
    await service.acceptOrigin(
      groupId,
      participationId,
      review.status === "ready" ? review.digest : "",
    );
    expect(entry()).toMatchObject({ hasNews: false, excerpt: { version: 2 } });
    await service.start({ groupId, startKey: "k" });
    await service.settle();
    expect(voices.requests[0]?.prompt).toContain("On Friday.");
    expect(voices.requests[0]?.prompt).not.toContain("no finished result yet");
    expect(reader.sendMessage).not.toHaveBeenCalled();
  });

  it("stops telling about a turn that ended with nothing to share", async () => {
    const { service, groupId, participationId, reader, news, snapshot, answer } = await newsSetup();
    const settled = reader.lastSettledTurn.getMockImplementation() as (id: string) => string | null;
    snapshot.messages.push(message("t4", "user", "Stop."));
    reader.lastSettledTurn.mockImplementation(() => "t4");
    expect(news()).toBe(true);
    const told: string[][] = [];
    service.refreshOrigins();
    service.onOriginsChanged(({ groupIds }) => told.push(groupIds));
    expect(await service.reviewOrigin(groupId, participationId)).toEqual({ status: "nothing-new" });
    expect(news()).toBe(false);
    expect(told).toEqual([[groupId]]);
    reader.lastSettledTurn.mockImplementation(settled);
    answer("t5", "Eight weeks.");
    expect(news()).toBe(true);
  });

  it("discards the voice answering from the older version, counts its usage and goes on", async () => {
    let calls = 0;
    const { service, voices, groupId, answer, accept } = await newsSetup({
      agenda: (request) => {
        calls += 1;
        if (calls === 1) return hold(request);
        return request.prompt.includes("Six weeks.")
          ? reply({ say: "Now six weeks." })
          : reply({ say: "Four weeks." });
      },
    });
    await service.start({ groupId, startKey: "k" });
    await until(() => voices.requests.length === 1);
    answer("t4", "Six weeks.");
    await accept();
    await service.settle();
    expect(voices.interrupts).toEqual([voices.requests[0]?.callId]);
    const group = service.get(groupId);
    expect(group.calls[0]?.state).toBe("discarded");
    const said = published(group);
    expect(said[0]?.text).toBe("Now six weeks.");
    expect(said.some((item) => item.callId === group.calls[0]?.id)).toBe(false);
    expect(said[0]?.excerptIds).toEqual([group.excerpts[1]?.id]);
    expect(group.rounds[0]?.usage.utterances).toBe(group.calls.length);
  });

  it("leaves a paused round paused", async () => {
    const { service, voices, groupId, answer, accept } = await newsSetup({ agenda: hold });
    await service.start({ groupId, startKey: "k" });
    await until(() => voices.requests.length === 1);
    await service.pause(groupId);
    await service.settle();
    answer("t4", "Six weeks.");
    await accept();
    await service.settle();
    expect(service.get(groupId)).toMatchObject({ state: "paused", rounds: [{ state: "paused" }] });
    expect(voices.requests).toHaveLength(1);
  });

  it("writes nothing when the origin or the participant goes away during the review", async () => {
    const { service, groupId, participationId, answer, reader, bots, reviewed, accept } =
      await newsSetup();
    answer("t4", "Six weeks.");
    const digest = await reviewed();
    const read = reader.readConversation.getMockImplementation() as (
      botId: string,
    ) => Promise<ConversationSnapshot>;
    const [record] = bots;
    reader.readConversation.mockImplementationOnce(async (botId) => {
      bots.length = 0;
      return read(botId);
    });
    await expect(accept(digest)).rejects.toThrow("no longer exists");
    bots.push(record as BotSummary);
    reader.readConversation.mockImplementationOnce(async (botId) => {
      await service.removeParticipant(groupId, participationId);
      return read(botId);
    });
    await expect(accept(digest)).rejects.toThrow("left the group");
    expect(service.get(groupId).excerpts).toHaveLength(1);
  });
});

describe("GroupService with researches and step attempts (phase 02)", () => {
  const PAGE = "https://a.example/prices";
  const research = (id: string) => ({ kind: "research" as const, id });
  const run = (id: string, question: string, patch: Partial<ResearchRun> = {}): ResearchRun => ({
    id,
    botId: "caio",
    question,
    route: "agent",
    executorBotId: "bia",
    reason: "",
    provider: "claude",
    model: "claude-opus-5",
    childThreadId: null,
    childTurnId: null,
    status: "completed",
    pages: [],
    findings: [{ claim: `Found: ${question}`, url: PAGE, quote: "q", verified: true }],
    contradictions: [],
    pending: [],
    deliveredMessageId: null,
    createdAt: "2026-12-20T10:00:00.000Z",
    ...patch,
  });

  /** Two researches run by the same agent, which itself is not in the group. */
  async function workSetup(scripts: Record<string, Script> = {}) {
    const bots = [agent("bia", "Bia"), agent("caio", "Caio")];
    const work = noWork();
    work.runs.set("r1", run("r1", "Support capacity"));
    work.runs.set("r2", run("r2", "Support capacity"));
    const { reader } = fakeAgents(bots, { bia: biaConversation() });
    const voices = fakeVoices(scripts);
    const service = new GroupService(await loadedStore(join(root, "work")), portsOf(reader, work), {
      voices: voices.port,
    });
    const first = await service.invite({
      target: { newGroupTitle: "Capacity" },
      origin: research("r1"),
    });
    const target = { groupId: first.group.id };
    const second = await service.invite({ target, origin: research("r2") });
    return { bots, work, voices, service, target, first, second, groupId: first.group.id };
  }

  it("keeps two researches of one agent apart: labels, mentions and turns", async () => {
    const { service, voices, groupId, first, second } = await workSetup();
    const [one, two] = service.get(groupId).participations;
    expect(one?.identity.label).toBe("Bia · Research: Support capacity");
    expect(two?.identity.label).toBe("Bia · Research: Support capacity (2)");
    expect([one?.botId, two?.botId]).toEqual(["bia", "bia"]);
    await service.start({ groupId, startKey: "k1" });
    await service.settle();
    const speakers = published(service.get(groupId)).map((item) =>
      item.author.kind === "participant" ? item.author.participationId : null,
    );
    expect(new Set(speakers)).toEqual(new Set([first.participationId, second.participationId]));
    // Each speaks as its executor, with the research's model.
    expect(voices.requests.every((request) => request.model === "claude-opus-5")).toBe(true);
    expect(voices.requests[0]?.prompt).toContain("(Asked by Caio · run by Bia)");
    const before = voices.requests.length;
    await service.say({
      groupId,
      text: `@[Bia · Research: Support capacity (2)](${second.participationId}) sure?`,
      clientId: "c1",
    });
    await service.settle();
    const asked = voices.requests.slice(before);
    expect(asked[0]?.rules).toContain("you are Bia · Research: Support capacity (2),");
  });

  it("marks a page revoked after the invite in the prompt and the preview, with no new version", async () => {
    const { service, work, voices, groupId } = await workSetup();
    const told: string[][] = [];
    service.refreshOrigins();
    service.onOriginsChanged((change) => told.push(change.groupIds));
    const before = service.get(groupId);
    work.revoked.caio = [PAGE, "https://other.example/"];
    service.refreshOrigins();
    service.refreshOrigins();
    expect(told).toEqual([[groupId]]);
    expect(service.preview(groupId).participants[0]?.revokedUrls).toEqual([PAGE]);
    // The run leaving the history does not forget the revocation.
    work.runs.clear();
    await service.start({ groupId, startKey: "k1" });
    await service.settle();
    expect(voices.requests[0]?.prompt).toContain(
      "[Source revoked, not supported]\nFinding: Found: Support capacity",
    );
    expect(service.get(groupId).excerpts).toEqual(before.excerpts);
  });

  it("discards what a voice said on a source revoked meanwhile, and asks it again", async () => {
    let calls = 0;
    let release = (_outcome: GroupVoiceOutcome) => {};
    const { service, work, voices, groupId } = await workSetup({
      bia: (request) => {
        calls += 1;
        if (calls > 1) return reply({ say: `Told: ${request.prompt.includes("Source revoked")}` });
        return new Promise((resolve) => {
          release = resolve;
        });
      },
    });
    await service.start({ groupId, startKey: "k1" });
    await until(() => voices.requests.length === 1);
    const [first] = voices.requests;
    expect(first?.isRevoked?.(PAGE)).toBe(false);
    // Revoked for Caio, who asked; Bia only ran it.
    work.revoked.caio = [PAGE];
    expect(first?.isRevoked?.(`${PAGE}#top`)).toBe(true);
    expect(first?.isRevoked?.("https://other.example/")).toBe(false);
    release(reply({ say: "Built on the page." }));
    await service.settle();
    const group = service.get(groupId);
    expect(group.calls[0]?.state).toBe("discarded");
    const said = published(group).map((item) => item.text);
    expect(said).not.toContain("Built on the page.");
    expect(new Set(said)).toEqual(new Set(["Told: true"]));
    expect(group.rounds[0]?.usage.utterances).toBe(group.calls.length);
  });

  it("keeps speaking from what was shared once the research leaves the history", async () => {
    const { service, work, voices, bots, target, groupId } = await workSetup();
    work.runs.clear();
    expect(service.preview(groupId).participants[0]).toMatchObject({
      originState: "gone",
      available: true,
      model: "claude-opus-5",
    });
    await service.start({ groupId, startKey: "k1" });
    await service.settle();
    expect(voices.requests[0]?.prompt).toContain("Finding: Found: Support capacity");
    await expect(service.invite({ target, origin: research("r9") })).rejects.toThrow(
      "That research is no longer in the history.",
    );
    bots.splice(0, 1);
    expect(service.preview(groupId).participants[0]).toMatchObject({
      available: false,
      unavailableReason: "This agent was deleted.",
    });
  });

  it("tells when a running research ends, and not about its pages", async () => {
    const { service, work, target } = await workSetup();
    const open = run("r3", "Prices", { status: "running", findings: [] });
    work.runs.set("r3", open);
    const { participationId } = await service.invite({ target, origin: research("r3") });
    const news = () => service.preview(target.groupId).participants[2]?.hasNews;
    open.pages.push({ url: PAGE, state: "available", origin: "read" });
    expect(news()).toBe(false);
    work.runs.set("r3", run("r3", "Prices"));
    expect(news()).toBe(true);
    const review = await service.reviewOrigin(target.groupId, participationId);
    if (review.status !== "ready") throw new Error("expected a result");
    expect(review.excerpt.entries.map((entry) => entry.author)).toEqual(["finding"]);
    await service.acceptOrigin(target.groupId, participationId, review.digest);
    expect(news()).toBe(false);
    // Revoking marks what is shared; it is not a new result.
    work.revoked.caio = [PAGE];
    expect(news()).toBe(false);
  });

  it("invites each attempt of a step apart, with no exchanges to choose", async () => {
    const { service, work, target } = await workSetup();
    const session = (attempt: number, status: WorkflowStepSession["status"]) =>
      ({
        id: `s${attempt}`,
        botId: "bia",
        attempt,
        title: "Invites",
        status,
      }) as WorkflowStepSession;
    const sessions = [session(1, "failed"), session(2, "completed")];
    const workflowRun = {
      inputs: [],
      step: { sessionId: "s2" },
      sessions,
      result: { text: "Sent to 12.", at: "", sessionId: "s2" },
    } as unknown as WorkflowRun;
    for (const item of sessions) work.steps.set(item.id, { session: item, run: workflowRun });
    await service.invite({ target, origin: { kind: "step", id: "s1" } });
    const { group, participationId } = await service.invite({
      target,
      origin: { kind: "step", id: "s2" },
    });
    expect(group.participations.slice(2).map((item) => item.identity.label)).toEqual([
      "Bia · Invites · attempt 1",
      "Bia · Invites · attempt 2",
    ]);
    expect(group.excerpts.slice(2).map((item) => item.entries.map((entry) => entry.text))).toEqual([
      [],
      ["Sent to 12."],
    ]);
    await expect(
      service.setExcerpt(group.id, participationId, { exchanges: 1, includeQuestion: true }),
    ).rejects.toThrow("Only a conversation");
  });
});

describe("participant labels", () => {
  it("are one line, without brackets, at most 80 characters and distinct", () => {
    expect(participantLabel(" [A]\n b ")).toBe("(A) b");
    const long = conversationLabel("x".repeat(200));
    expect(long).toHaveLength(80);
    expect(long.endsWith(" · conversation")).toBe(true);
    expect(distinctLabel("Bia", ["Caio"])).toBe("Bia");
    expect(distinctLabel("Bia", ["bia", "Bia (2)"])).toBe("Bia (3)");
    expect(distinctLabel(long, [long])).toHaveLength(80);
  });
});
