// @vitest-environment node
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GROUP_VOICE_UNAVAILABLE_REASON,
  GROUPS_QUARANTINE_NOTICE,
  type Group,
} from "../shared/groups";
import type { BotSummary, ConversationMessage, ConversationSnapshot } from "../shared/ipc";
import type { AgentClient } from "./agent-client";
import { BotStore } from "./bot-store";
import {
  conversationExchanges,
  type GroupAgentPorts,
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

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-group-service-"));
});

afterEach(async () => {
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

/** A fake agent backend: reading only. Any model call would be a spy that counts. */
function fakeAgents(
  agents: BotSummary[],
  conversations: Record<string, ConversationSnapshot>,
  unsettled = new Set<string>(),
) {
  const modelCalls = { sendMessage: vi.fn(), startTurn: vi.fn(), request: vi.fn() };
  const ports: GroupAgentPorts & typeof modelCalls = {
    ...modelCalls,
    listAgents: vi.fn(() => agents),
    readConversation: vi.fn(async (botId: string) =>
      structuredClone(conversations[botId] as ConversationSnapshot),
    ),
    isTurnSettled: vi.fn((botId: string, turnId: string) => !unsettled.has(`${botId}:${turnId}`)),
  };
  return { ports, modelCalls };
}

async function setup(agents = [agent("bia", "Bia"), agent("caio", "Caio")]) {
  const store = new GroupStore(root);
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
      kind: "agent-conversation",
      botId: "bia",
    });
    expect(result.review).toBe(false);
    expect(result.group.title).toBe("Pilot");
    const conversation = result.group.participations[0];
    expect(conversation?.kind).toBe("agent-conversation");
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
    expect(excerpt?.source.messageIds).toHaveLength(2);

    const identity = await service.invite({
      target: { groupId: result.group.id },
      kind: "agent",
      botId: "caio",
    });
    const caio = identity.group.participations.find((item) => item.botId === "caio");
    expect(caio?.kind).toBe("agent");
    expect(caio?.excerptId).toBeNull();
    expect(caio?.identity).toMatchObject({ name: "Caio", role: "Caio role", provider: "codex" });
  });

  it("opens review on a second invite of the same origin instead of duplicating it", async () => {
    const { service } = await setup();
    const first = await service.invite({
      target: { newGroupTitle: "Pilot" },
      kind: "agent-conversation",
      botId: "bia",
    });
    const again = await service.invite({
      target: { groupId: first.group.id },
      kind: "agent-conversation",
      botId: "bia",
    });
    expect(again).toMatchObject({ review: true, participationId: first.participationId });
    expect(again.group.participations).toHaveLength(1);
    expect(again.group.excerpts).toHaveLength(1);
    // The agent and its conversation are two participations.
    const asAgent = await service.invite({
      target: { groupId: first.group.id },
      kind: "agent",
      botId: "bia",
    });
    expect(asAgent.review).toBe(false);
    expect(asAgent.group.participations).toHaveLength(2);
  });

  it("versions an excerpt when it is reduced or widened by whole exchanges", async () => {
    const { service } = await setup();
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      kind: "agent-conversation",
      botId: "bia",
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
      kind: "agent-conversation",
      botId: "bia",
    });
    const added = await service.invite({
      target: { groupId: group.id },
      kind: "agent",
      botId: "gem",
    });
    const preview = service.preview(group.id);
    const [bia, gem] = preview.participants;
    expect(bia).toMatchObject({ available: true, provider: "codex", kind: "agent-conversation" });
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
    const { service, ports, modelCalls } = await setup();
    const { group, participationId } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      kind: "agent-conversation",
      botId: "bia",
    });
    await service.invite({ target: { groupId: group.id }, kind: "agent", botId: "caio" });
    await service.invite({
      target: { groupId: group.id },
      kind: "agent-conversation",
      botId: "bia",
    });
    await service.setExcerpt(group.id, participationId, { exchanges: 2, includeQuestion: false });
    service.preview(group.id);
    expect(modelCalls.sendMessage).not.toHaveBeenCalled();
    expect(modelCalls.startTurn).not.toHaveBeenCalled();
    expect(modelCalls.request).not.toHaveBeenCalled();
    // Preview builds from the stored group: no conversation is read for it.
    const reads = vi.mocked(ports.readConversation).mock.calls.length;
    service.preview(group.id);
    expect(vi.mocked(ports.readConversation).mock.calls.length).toBe(reads);
  });

  it("refuses a standalone thread or an unknown id as a participant", async () => {
    const thread = { ...agent("loose", "Loose"), kind: "thread" as const };
    const { service } = await setup([agent("bia", "Bia"), thread]);
    const group = await service.create("Pilot");
    await expect(
      service.invite({ target: { groupId: group.id }, kind: "agent", botId: "loose" }),
    ).rejects.toThrow("Only an agent");
    await expect(
      service.invite({ target: { groupId: group.id }, kind: "agent", botId: "ghost" }),
    ).rejects.toThrow("Only an agent");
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
    const store = new GroupStore(userData);
    await store.load();
    const service = new GroupService(store, {
      listAgents: () => bots.listAgents(),
      readConversation: async (botId) => ({
        botId,
        threadId: null,
        activeTurnId: null,
        revision: 0,
        messages: [],
      }),
      isTurnSettled: () => true,
    });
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
    const { service, ports } = await setup();
    vi.mocked(ports.readConversation).mockRejectedValueOnce(new Error("provider down"));
    await expect(
      service.invite({
        target: { newGroupTitle: "Pilot" },
        kind: "agent-conversation",
        botId: "bia",
      }),
    ).rejects.toThrow("provider down");
    expect(service.list()).toEqual([]);
  });

  it("reads the conversation once per excerpt and leaves unsettled turns out", async () => {
    const store = new GroupStore(root);
    await store.load();
    const fake = fakeAgents(
      [agent("bia", "Bia")],
      { bia: biaConversation() },
      // t2's delivery has not completed yet: its reply is not shared.
      new Set(["bia:t2"]),
    );
    const service = new GroupService(store, fake.ports);
    const { group } = await service.invite({
      target: { newGroupTitle: "Pilot" },
      kind: "agent-conversation",
      botId: "bia",
    });
    expect(fake.ports.readConversation).toHaveBeenCalledTimes(1);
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
      kind: "agent-conversation",
      botId: "bia",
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
      service.invite({ target: { groupId: group.id }, kind: "agent-conversation", botId: "bia" }),
      service.invite({ target: { groupId: group.id }, kind: "agent-conversation", botId: "bia" }),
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
      kind: "agent",
      botId: "bia",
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
    const store = new GroupStore(root);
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

async function loadedStore(path: string): Promise<GroupStore> {
  const store = new GroupStore(path);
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
  const store = new GroupStore(directory);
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
    kind: "agent-conversation",
    botId: "bia",
  });
  const caio = await service.invite({
    target: { groupId: group.id },
    kind: "agent",
    botId: "caio",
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
      { kind: "participant", participationId: bia, name: "Bia" },
      { kind: "participant", participationId: caio, name: "Caio" },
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
    const reloaded = new GroupStore(directory);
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
    const store = new GroupStore(directory);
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
      kind: "agent",
      botId: "bia",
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
      kind: "agent",
      botId: "bia",
    });
    const gia = await service.invite({
      target: { groupId: group.id },
      kind: "agent",
      botId: "gia",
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
