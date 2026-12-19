// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GROUP_VOICE_UNAVAILABLE_REASON } from "../shared/groups";
import type { BotSummary, ConversationMessage, ConversationSnapshot } from "../shared/ipc";
import { BotStore } from "./bot-store";
import { conversationExchanges, type GroupAgentPorts, GroupService } from "./group-service";
import { GroupStore } from "./group-store";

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
function fakeAgents(agents: BotSummary[], conversations: Record<string, ConversationSnapshot>) {
  const modelCalls = { sendMessage: vi.fn(), startTurn: vi.fn(), request: vi.fn() };
  const ports: GroupAgentPorts & typeof modelCalls = {
    ...modelCalls,
    listAgents: vi.fn(() => agents),
    readConversation: vi.fn(async (botId: string) =>
      structuredClone(conversations[botId] as ConversationSnapshot),
    ),
    turnReply: vi.fn(async (botId: string, turnId: string) => {
      const snapshot = conversations[botId];
      if (!snapshot || snapshot.activeTurnId === turnId) return null;
      const reply = [...snapshot.messages]
        .reverse()
        .find((item) => item.turnId === turnId && item.author === "assistant");
      return reply ? { messageId: reply.id, text: reply.text } : null;
    }),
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
      turnReply: async () => null,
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
