// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentService } from "../backend/agent-service";
import { BotStore } from "../backend/bot-store";
import type { BrowserHost } from "../backend/browser-host";
import { GroupService } from "../backend/group-service";
import { GroupStore } from "../backend/group-store";
import { MailboxStore } from "../backend/mailbox-store";
import { RoutineService } from "../backend/routine-service";
import { RoutineStore } from "../backend/routine-store";
import { createGroupPorts } from "./group-ports";

/**
 * The production ports and voice bridge on a real AgentService, driven by the scripted Codex of
 * the e2e scripts: inviting, excerpts and the preview only read; a round runs only on the
 * voices' own threads; the agent's conversation and files never change.
 */

const FAKE_CODEX = resolve(__dirname, "../../scripts/e2e/fake-codex.cjs");
const ENV = [
  "OPENBOT_CODEX_PATH",
  "OPENBOT_CLAUDE_PATH",
  "OPENBOT_COPILOT_PATH",
  "OPENBOT_AGY_PATH",
  "OPENBOT_GROK_PATH",
  "OPENBOT_E2E_CODEX_LOG",
  "OPENBOT_E2E_CONTROL",
] as const;
const saved = new Map<string, string | undefined>();

let root: string;
let logPath: string;
let controlPath: string;
let service: AgentService | null = null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-group-ports-"));
  logPath = join(root, "codex.jsonl");
  controlPath = join(root, "control.json");
  for (const name of ENV) saved.set(name, process.env[name]);
  process.env.OPENBOT_CODEX_PATH = FAKE_CODEX;
  process.env.OPENBOT_CLAUDE_PATH = join(root, "missing-claude");
  process.env.OPENBOT_COPILOT_PATH = join(root, "missing-copilot");
  process.env.OPENBOT_AGY_PATH = join(root, "missing-agy");
  process.env.OPENBOT_GROK_PATH = join(root, "missing-grok");
  process.env.OPENBOT_E2E_CODEX_LOG = logPath;
  process.env.OPENBOT_E2E_CONTROL = controlPath;
  await writeFile(controlPath, "{}");
});

afterEach(async () => {
  await service?.stop();
  service = null;
  for (const name of ENV) {
    const value = saved.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(root, { recursive: true, force: true });
});

function fakeBrowser(): BrowserHost {
  return {
    onChanged: () => () => undefined,
    onControlChanged: () => () => undefined,
    clearControls: () => undefined,
    getControlState: () => ({ sessions: [] }),
    endControl: () => undefined,
    handleDynamicTool: async () => ({ success: true, contentItems: [] }),
  } as unknown as BrowserHost;
}

async function protocol(): Promise<Array<{ method?: string; params?: Record<string, unknown> }>> {
  try {
    return (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

async function waitFor(check: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for the scripted Codex.");
}

async function readOptional(path: string): Promise<string | null> {
  return readFile(path, "utf8").catch(() => null);
}

/** An agent "chief" with one finished exchange, its stores flushed. */
async function agentWithConversation() {
  const userData = join(root, "user-data");
  const store = new BotStore(userData, join(root, "home"));
  const mailbox = new MailboxStore(userData, store.sharedRoot);
  service = new AgentService(store, mailbox, fakeBrowser());
  await service.initialize();
  const agents = service;
  await agents.sendMessage({ botId: "chief", text: "Plan a pilot for 40 customers." });
  await waitFor(async () => {
    const snapshot = await agents.readConversation("chief");
    return (
      snapshot.activeTurnId === null &&
      snapshot.messages.some((item) => item.author === "assistant" && item.status === "completed")
    );
  });
  await waitFor(() => {
    const thread = store.list().find((bot) => bot.id === "chief")?.threadId;
    return Boolean(thread);
  });
  // Let the delivery settle and every store write land.
  await new Promise((resolve) => setTimeout(resolve, 200));
  await Promise.all([store.flush(), mailbox.flush()]);
  const threadId = store.list().find((bot) => bot.id === "chief")?.threadId as string;
  const files = async () => ({
    bots: await readOptional(join(userData, "bots.json")),
    log: await readOptional(join(userData, "conversation-log.json")),
  });
  return { agents, store, mailbox, threadId, files };
}

describe("group ports on a real AgentService", () => {
  it("invites, changes the excerpt and previews with reads only; no turn starts", async () => {
    const { agents, store, mailbox, files } = await agentWithConversation();
    const before = await files();
    const conversationBefore = await agents.readConversation("chief");
    await writeFile(logPath, "");
    const groups = new GroupService(await loaded(join(root, "groups")), portsOf(agents, mailbox));
    const { group, participationId } = await groups.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "chief" },
    });
    expect(group.excerpts[0]?.entries.map((entry) => entry.author)).toEqual(["question", "reply"]);
    await groups.setExcerpt(group.id, participationId, { exchanges: 1, includeQuestion: false });
    await groups.invite({ target: { groupId: group.id }, origin: { kind: "agent", id: "chief" } });
    groups.preview(group.id);
    const methods = (await protocol()).map((message) => message.method).filter(Boolean);
    expect(methods.every((method) => method === "thread/read" || method === "thread/resume")).toBe(
      true,
    );
    expect(methods).not.toContain("turn/start");
    await Promise.all([store.flush(), mailbox.flush()]);
    expect(await files()).toEqual(before);
    expect(shape(await agents.readConversation("chief"))).toEqual(shape(conversationBefore));
  });

  it("runs voices on their own threads only, and pausing never interrupts the agent", async () => {
    const { agents, store, mailbox, threadId, files } = await agentWithConversation();
    const before = await files();
    const conversationBefore = await agents.readConversation("chief");
    const interrupt = vi.spyOn(agents, "interrupt");
    const events: string[] = [];
    agents.on("event", (event) => {
      if ("botId" in event && event.botId === "chief") events.push(event.type);
    });
    await writeFile(logPath, "");
    const groups = new GroupService(await loaded(join(root, "groups")), portsOf(agents, mailbox), {
      voices: agents.attachGroupVoices(),
    });
    const { group } = await groups.invite({
      target: { newGroupTitle: "Pilot" },
      origin: { kind: "conversation", id: "chief" },
    });
    await groups.start({ groupId: group.id, startKey: "k1" });
    await groups.settle();
    const done = groups.get(group.id);
    const said = done.utterances.filter((item) => item.state === "published");
    expect(said).toHaveLength(1);
    expect(said[0]?.text).toContain("here, on:");
    expect(done.rounds[0]).toMatchObject({ state: "completed" });
    expect(done.rounds[0]?.usage).toMatchObject({ utterances: 1, inputTokens: 1200 });

    // Pause while a voice is speaking: only the voice's turn is interrupted.
    await writeFile(controlPath, JSON.stringify({ voice: "hold" }));
    await groups.say({ groupId: group.id, text: "And with 5 customers?", clientId: "c1" });
    // The second voice turn is running (held) on the scripted Codex; then the person pauses.
    await waitFor(
      async () =>
        (await protocol()).filter(
          (message) => message.method === "turn/start" && message.params?.threadId !== threadId,
        ).length >= 2,
    );
    await groups.pause(group.id);
    await groups.settle();
    await waitFor(async () =>
      (await protocol()).some((message) => message.method === "turn/interrupt"),
    );
    expect(groups.get(group.id).state).toBe("paused");

    const log = await protocol();
    const turnStarts = log.filter((message) => message.method === "turn/start");
    const interrupts = log.filter((message) => message.method === "turn/interrupt");
    expect(turnStarts.length).toBeGreaterThanOrEqual(2);
    expect(turnStarts.every((message) => message.params?.threadId !== threadId)).toBe(true);
    expect(interrupts.every((message) => message.params?.threadId !== threadId)).toBe(true);
    const voiceStarts = log.filter((message) => message.method === "thread/start");
    expect(
      voiceStarts.every(
        (message) =>
          message.params?.ephemeral === true &&
          message.params?.sandbox === "read-only" &&
          message.params?.approvalPolicy === "never" &&
          !((message.params?.dynamicTools ?? []) as Array<{ name: string }>).some(
            (tool) => tool.name === "openbot",
          ),
      ),
    ).toBe(true);
    expect(interrupt).not.toHaveBeenCalled();
    // Nothing of the group reached the agent: no event, no message, no file change.
    expect(events).toEqual([]);
    expect(shape(await agents.readConversation("chief"))).toEqual(shape(conversationBefore));
    await Promise.all([store.flush(), mailbox.flush()]);
    expect(await files()).toEqual(before);
  });
});

describe("a standalone thread in a group, on a real AgentService", () => {
  it("joins by its excerpt and speaks with its agent's profile, leaving the thread as it was", async () => {
    const { agents, store, mailbox, files } = await agentWithConversation();
    const chief = agents.listAgents().find((bot) => bot.id === "chief");
    const thread = await agents.createThread({ agentId: "chief" });
    expect(agents.lastSettledTurn(thread.id)).toBeNull();
    await agents.sendMessage({ botId: thread.id, text: "When is the team free?" });
    expect(agents.isConversationWorking(thread.id)).toBe(true);
    await waitFor(() => agents.lastSettledTurn(thread.id) !== null);
    await waitFor(() => !agents.isConversationWorking(thread.id));
    await new Promise((resolve) => setTimeout(resolve, 200));
    await Promise.all([store.flush(), mailbox.flush()]);
    const before = await files();
    const conversationBefore = await agents.readConversation(thread.id);
    expect(agents.lastSettledTurn(thread.id)).toBe(
      conversationBefore.messages.findLast((item) => item.author === "assistant")?.turnId,
    );
    await writeFile(logPath, "");
    const groups = new GroupService(await loaded(join(root, "groups")), portsOf(agents, mailbox), {
      voices: agents.attachGroupVoices(),
    });
    const { group, participationId } = await groups.invite({
      target: { newGroupTitle: "Agenda" },
      origin: { kind: "conversation", id: thread.id },
    });
    expect(group.participations[0]?.identity).toMatchObject({ mark: "thread", byline: "Chief" });
    expect(group.excerpts[0]?.entries[0]?.text).toBe("When is the team free?");
    expect(group.excerpts[0]?.fingerprint).toBe(agents.lastSettledTurn(thread.id));
    await groups.start({ groupId: group.id, startKey: "k1" });
    await groups.settle();
    expect(groups.get(group.id).utterances.map((item) => [item.state, item.author])).toEqual([
      ["published", expect.objectContaining({ kind: "participant", participationId })],
    ]);
    const starts = (await protocol()).filter((message) => message.method === "thread/start");
    expect(starts).toHaveLength(1);
    const instructions = String(starts[0]?.params?.developerInstructions);
    expect(instructions).toContain("You are Chief, a local Bastion agent");
    expect(instructions).toContain(chief?.description);
    expect(instructions).toContain("Group voice:");
    // The thread stays a thread that got no message.
    await Promise.all([store.flush(), mailbox.flush()]);
    expect(await files()).toEqual(before);
    expect(shape(await agents.readConversation(thread.id))).toEqual(shape(conversationBefore));

    // Another answer in the thread: noticed from local state, with nothing asked of a provider.
    expect(groups.preview(group.id).participants[0]?.hasNews).toBe(false);
    await agents.sendMessage({ botId: thread.id, text: "And on Monday?" });
    await waitFor(() => !agents.isConversationWorking(thread.id));
    await waitFor(() => agents.lastSettledTurn(thread.id) !== group.excerpts[0]?.fingerprint);
    await writeFile(logPath, "");
    groups.refreshOrigins();
    expect(groups.preview(group.id).participants[0]?.hasNews).toBe(true);
    expect(await protocol()).toEqual([]);
    const review = await groups.reviewOrigin(group.id, participationId);
    if (review.status !== "ready") throw new Error("expected a new result");
    expect(review.excerpt.entries[0]?.text).toBe("And on Monday?");
    await groups.acceptOrigin(group.id, participationId, review.digest);
    expect(groups.preview(group.id).participants[0]).toMatchObject({
      hasNews: false,
      excerpt: { version: 2 },
    });
    expect((await protocol()).map((message) => message.method)).not.toContain("turn/start");
  });
});

describe("a grouped thread and what main does to threads", () => {
  /** A finished thread alone in a group, and what the app wires to groups. */
  async function groupedThread() {
    const setup = await agentWithConversation();
    const { agents, mailbox } = setup;
    const thread = await agents.createThread();
    await agents.sendMessage({ botId: thread.id, text: "When is the team free?" });
    await waitFor(() => agents.lastSettledTurn(thread.id) !== null);
    await waitFor(() => !agents.isConversationWorking(thread.id));
    const groups = new GroupService(await loaded(join(root, "groups")), portsOf(agents, mailbox), {
      voices: agents.attachGroupVoices(),
    });
    const { group, participationId } = await groups.invite({
      target: { newGroupTitle: "Agenda" },
      origin: { kind: "conversation", id: thread.id },
    });
    agents.on("event", (event) => {
      if (event.type === "bots-changed") groups.refreshOrigins();
    });
    const hasNews = () => groups.preview(group.id).participants[0]?.hasNews;
    return { ...setup, thread, groups, groupId: group.id, participationId, hasNews };
  }

  it("keeps one participant when the thread turns into an agent, and speaks with its prompt", async () => {
    const { agents, thread, groups, groupId, participationId, hasNews } = await groupedThread();
    const before = groups.get(groupId);
    expect(before.participations[0]?.identity.mark).toBe("thread");
    await agents.convertThread({
      botId: thread.id,
      name: "Nina",
      role: "Researcher",
      description: "Nina answers in tables.",
      avatarShape: "galet",
      avatarColor: "blue",
    });
    expect(agents.isAgent(thread.id)).toBe(true);
    const { participations, excerpts } = groups.get(groupId);
    expect(participations).toHaveLength(1);
    expect(participations[0]).toMatchObject({
      id: participationId,
      origin: { kind: "conversation", id: thread.id },
      removedAt: null,
      identity: { name: "Nina", label: "Nina · conversation", role: "Researcher", mark: "agent" },
    });
    expect(excerpts).toEqual(before.excerpts);
    expect(hasNews()).toBe(false);
    // Invited again, now as an agent's conversation: still the same participant.
    const again = await groups.invite({
      target: { groupId },
      origin: { kind: "conversation", id: thread.id },
    });
    expect(again).toMatchObject({ participationId, review: true });
    expect(again.group.participations).toHaveLength(1);

    await writeFile(logPath, "");
    await groups.start({ groupId, startKey: "k1" });
    await groups.settle();
    expect(groups.get(groupId).utterances).toEqual([
      expect.objectContaining({
        state: "published",
        author: expect.objectContaining({ participationId, name: "Nina · conversation" }),
      }),
    ]);
    const starts = (await protocol()).filter((message) => message.method === "thread/start");
    expect(starts).toHaveLength(1);
    expect(String(starts[0]?.params?.developerInstructions)).toContain("Nina answers in tables.");
    expect(hasNews()).toBe(false);
  });

  it("tells about the reply to a routine of the thread", async () => {
    const { agents, mailbox, thread, groups, groupId, participationId, hasNews } =
      await groupedThread();
    const store = new RoutineStore(join(root, "routines"));
    await store.load();
    const routines = new RoutineService(store, {
      botExists: (botId) => agents.listBots().some((bot) => bot.id === botId),
      enqueue: (input) => agents.enqueueRoutineMessage(input),
      findDelivered: (key) => mailbox.findByIdempotencyKey(key),
    });
    await routines.start();
    const routine = await routines.save(null, 0, {
      name: "Hours",
      botId: thread.id,
      text: "Check the team's hours.",
      schedule: null,
      requiresApproval: false,
      emailResult: false,
    });
    expect(hasNews()).toBe(false);
    await writeFile(controlPath, JSON.stringify({ parentReply: "Open from 9 to 6." }));
    await routines.fire(routine.id, randomUUID());
    await waitFor(() => hasNews() === true);
    const review = await groups.reviewOrigin(groupId, participationId);
    if (review.status !== "ready") throw new Error("expected a new result");
    expect(review.excerpt.entries.map((entry) => entry.text)).toEqual([
      "Check the team's hours.",
      "Open from 9 to 6.",
    ]);
    expect(groups.get(groupId).excerpts).toHaveLength(1);
    await routines.stop();
  });
});

describe("the model of a research", () => {
  it("is used while its provider has not listed its models, then only if listed", () => {
    // Before any provider answers, listModels offers fallback models of several of them.
    const models: Array<{ id: string }> = [{ id: "gpt-5.6-luna" }, { id: "claude-opus-5" }];
    const listed = new Set<string>();
    const agents = {
      listModels: () => models,
      hasListedModels: (provider: string) => listed.has(provider),
    } as unknown as AgentService;
    const ports = portsOf(agents, {} as MailboxStore);
    expect(ports.usableModel("gpt-5.9-new")).toBe("gpt-5.9-new");
    expect(ports.usableModel("not a model")).toBeNull();
    listed.add("claude");
    expect(ports.usableModel("gpt-5.9-new")).toBe("gpt-5.9-new");
    listed.add("codex");
    expect(ports.usableModel("gpt-5.9-new")).toBeNull();
    expect(ports.usableModel("claude-opus-5")).toBe("claude-opus-5");
  });

  it("tells a provider's own list from the fallback one", async () => {
    const { agents } = await agentWithConversation();
    expect(agents.hasListedModels("codex")).toBe(true);
    expect(agents.hasListedModels("claude")).toBe(false);
    expect(agents.listModels().some((model) => model.id === "claude-opus-5")).toBe(true);
  });
});

/** What the person sees of a conversation; the scripted Codex stamps read times anew. */
function shape(snapshot: {
  messages: Array<{ id: string; author: string; text: string; status?: string }>;
}) {
  return snapshot.messages.map(({ id, author, text, status }) => ({ id, author, text, status }));
}

/** The app's ports with no research or workflow in the history. */
function portsOf(agents: AgentService, mailbox: MailboxStore) {
  return createGroupPorts(
    agents,
    mailbox,
    { view: () => null, revokedUrls: () => [] },
    { session: () => null },
  );
}

async function loaded(path: string): Promise<GroupStore> {
  const store = new GroupStore(path);
  await store.load();
  return store;
}
