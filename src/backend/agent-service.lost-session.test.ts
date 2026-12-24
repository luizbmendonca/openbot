// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppServerError, CodexAppServerClient } from "./app-server-client";
import { MailboxStore } from "./mailbox-store";
import { waitFor } from "./testing/agent-service-fakes";
import { FakeCopilotSdk } from "./testing/copilot-sdk-fake";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import type { MemoryProvider } from "./testing/memory-providers";

/**
 * A provider can lose the session of an agent: it was reinstalled, its files were removed, the
 * profile moved to another machine. The agent goes on in a new session, which gets the transcript
 * of the conversation with its first message, on every provider.
 */

const FIRST = "The code is WOMBAT";
const ANSWER = "Noted: WOMBAT it is.";
const NEXT = "Which code was it?";

/**
 * For the tests that look for words of the conversation in what is sent, to tell what a transcript
 * holds: the resume notice of phase 02 quotes some of them too, and has tests of its own.
 */
const TRANSCRIPT_ONLY = { memory: { notice: false, notebook: false } };

let bench: MemoryBench;

beforeEach(async () => {
  bench = await MemoryBench.open();
});

afterEach(async () => {
  await bench.close();
  vi.restoreAllMocks();
});

/** Makes a provider refuse to open this session, with this error. */
function refuse(provider: MemoryProvider, threadId: string, says: string): void {
  if (provider.provider === "codex") {
    const ask = CodexAppServerClient.prototype.request;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(function (
      this: CodexAppServerClient,
      ...args
    ) {
      const [method, params] = args;
      const asked = (params as { threadId?: string } | undefined)?.threadId;
      const opens = method === "thread/resume" || method === "thread/read";
      if (!opens || asked !== threadId) return ask.apply(this, args);
      return Promise.reject(new AppServerError(says, -32600));
    });
    return;
  }
  const resume = FakeCopilotSdk.prototype.resumeSession;
  vi.spyOn(FakeCopilotSdk.prototype, "resumeSession").mockImplementation(function (
    this: FakeCopilotSdk,
    ...args
  ) {
    return args[0] === threadId ? Promise.reject(new Error(says)) : resume.apply(this, args);
  });
}

const missing = {
  codex: (threadId: string) => `no rollout found for thread id ${threadId}`,
  copilot: () => "Request session.resume failed with message: Session not found",
};

const threadOf = (bastion: Bastion, botId = "chief") =>
  bastion.store.find(botId)?.threadId as string;
const shownTexts = (bastion: Bastion, botId = "chief") =>
  (bastion.shown(botId)?.messages ?? []).map((message) => message.text).filter(Boolean);
const markers = async (botId = "chief") =>
  (await bench.record(botId))
    .filter((event) => event.kind === "marker" && String(event.meta.marker).startsWith("session_"))
    .map((event) => event.meta);
const statusOf = (bastion: Bastion, id: string | undefined, botId = "chief") =>
  bastion.agents.listQueue(botId).deliveries.find((delivery) => delivery.id === id)?.status;

/** Sends a message and waits until it failed. */
async function failedMessage(bastion: Bastion, text: string, botId = "chief"): Promise<string> {
  const sent = await bastion.agents.sendMessage({ botId, text });
  const id = sent.deliveries[0]?.id as string;
  await waitFor(() => statusOf(bastion, id, botId) === "failed");
  return id;
}

/** An agent, or a standalone thread, with one answered message; Bastion was closed after it. */
async function earlier(provider: MemoryProvider, kind: "agent" | "thread" = "agent") {
  const bastion = await bench.start(provider);
  const botId = kind === "agent" ? await bastion.agent("chief") : await bastion.thread();
  await bastion.turn(botId, FIRST, { answer: ANSWER });
  await bastion.agents.stop();
  return { botId, lost: threadOf(bastion, botId) };
}

function expectTranscript(text: string | undefined, message: string): void {
  expect(text).toContain(`Person: ${FIRST}`);
  expect(text).toContain(ANSWER);
  expect(text?.endsWith(message)).toBe(true);
}

/** The mailbox takes a while to record that a turn is running, as on a slow disk. */
function slowStarts(ms: number): void {
  const markRunning = MailboxStore.prototype.markRunning;
  vi.spyOn(MailboxStore.prototype, "markRunning").mockImplementation(async function (
    this: MailboxStore,
    ...args
  ) {
    await markRunning.apply(this, args);
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe.sequential("a session that its provider refuses to resume", () => {
  it.each([
    ["codex", "agent"],
    ["codex", "thread"],
    ["copilot", "agent"],
    ["copilot", "thread"],
  ] as const)("is replaced on %s (%s)", async (name, kind) => {
    const provider = await bench.provider(name);
    const { botId, lost } = await earlier(provider, kind);
    refuse(provider, lost, missing[name](lost));

    const bastion = await bench.start(provider);
    // Reading the conversation shows it and replaces nothing.
    const read = await bastion.agents.readConversation(botId);
    expect(read.messages.map((message) => message.text)).toEqual(
      expect.arrayContaining([FIRST, ANSWER]),
    );
    expect(threadOf(bastion, botId)).toBe(lost);

    await bastion.turn(botId, NEXT, { answer: "WOMBAT." });
    const replacing = threadOf(bastion, botId);
    expect(replacing).not.toBe(lost);
    expect(bastion.shown(botId)?.threadId).toBe(replacing);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
    expect(shownTexts(bastion, botId)).toEqual([FIRST, ANSWER, NEXT, "WOMBAT."]);

    // The new session has its own history from then on.
    await bastion.turn(botId, "Thank you");
    expect((await provider.turnTexts()).at(-1)).not.toContain(FIRST);
    expect(threadOf(bastion, botId)).toBe(replacing);
    expect(bastion.errors()).toEqual([]);
    await bastion.agents.stop();
    expect(await markers(botId)).toEqual([
      { marker: "session_started", threadId: lost },
      { marker: "session_replaced", threadId: replacing, previousThreadId: lost },
    ]);
  });

  it("is replaced alone: the agent's session on another provider stays", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const first = await bench.start(codex, claude.options);
    await first.agent("chief");
    await first.agents.updateBot({ botId: "chief", model: claude.model });
    await first.turn("chief", "On Claude", {}, claude);
    const onClaude = threadOf(first);
    await first.agents.updateBot({ botId: "chief", model: codex.model });
    await first.turn("chief", FIRST, { answer: ANSWER });
    await first.agents.stop();
    const lost = threadOf(first);
    refuse(codex, lost, missing.codex(lost));

    const bastion = await bench.start(codex, claude.options);
    await bastion.turn("chief", NEXT);
    const bot = bastion.store.find("chief");
    expect(bot?.providerThreads).toEqual({ codex: threadOf(bastion), claude: onClaude });
    expect(threadOf(bastion)).not.toBe(lost);
    expect(bot?.providerFreshSessions).toBeUndefined();
    // Back on Claude, its own session gets only what was said meanwhile.
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    await bastion.turn("chief", "Back on Claude", {}, claude);
    expect(threadOf(bastion)).toBe(onClaude);
    const back = (await claude.turnTexts()).at(-1);
    expect(back).toContain(`Person: ${FIRST}`);
    expect(back).not.toContain("Person: On Claude");
  });

  it.each(["codex", "copilot"] as const)(
    "is kept on %s when it was refused for another reason",
    async (name) => {
      const provider = await bench.provider(name);
      const { lost } = await earlier(provider);
      refuse(provider, lost, "model not found: no such file or directory");
      const bastion = await bench.start(provider);
      await failedMessage(bastion, NEXT);
      expect(threadOf(bastion)).toBe(lost);
      expect(bastion.store.find("chief")).not.toHaveProperty("providerFreshSessions");
      expect(await provider.turnTexts()).toHaveLength(1);
    },
  );

  it("is found missing when a message is refused on a session that was open", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const lost = threadOf(bastion);
    const ask = CodexAppServerClient.prototype.request;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(function (
      this: CodexAppServerClient,
      ...args
    ) {
      const asked = (args[1] as { threadId?: string } | undefined)?.threadId;
      if (asked !== lost) return ask.apply(this, args);
      return Promise.reject(new AppServerError(`thread not found: ${lost}`, -32600));
    });
    await failedMessage(bastion, "Refused");
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });
});

describe.sequential("a Claude session that is gone, which shows only as a failed turn", () => {
  it.each([
    { exits: true, slow: 0, kind: "agent" },
    { exits: true, slow: 60, kind: "agent" },
    { exits: false, slow: 60, kind: "agent" },
    { exits: true, slow: 0, kind: "thread" },
  ] as const)(
    "is replaced for the next message (client exits: $exits, start recorded late by $slow, $kind)",
    async ({ exits, slow, kind }) => {
      const provider = await bench.provider("claude");
      if (!provider.claude) throw new Error("No fake Claude.");
      const { botId, lost } = await earlier(provider, kind);
      provider.claude.missing.add(lost);
      provider.claude.exitsOnMissing = exits;
      if (slow) slowStarts(slow);

      const bastion = await bench.start(provider, TRANSCRIPT_ONLY);
      await failedMessage(bastion, "Are you there?", botId);
      await waitFor(() => bastion.store.find(botId)?.threadId === null);
      await bastion.turn(botId, NEXT, { answer: "WOMBAT." });
      const replacing = threadOf(bastion, botId);
      expect(replacing).not.toBe(lost);
      const sent = await provider.turnTexts();
      // The message that met the loss was sent once. A transcript holds what an agent received,
      // so a failed message is not in it.
      expect(sent).toHaveLength(3);
      expectTranscript(sent[2], NEXT);
      expect(sent[2]).not.toContain("Are you there?");
      expect(shownTexts(bastion, botId)).toEqual([
        FIRST,
        ANSWER,
        "Are you there?",
        NEXT,
        "WOMBAT.",
      ]);
      // One card in the conversation, with what the provider said.
      expect(
        bastion.events.flatMap((event) =>
          event.type === "error" && event.botId === botId ? [event.message] : [],
        ),
      ).toEqual([`No conversation found with session ID: ${lost}`]);

      await bastion.turn(botId, "Thank you");
      expect((await provider.turnTexts()).at(-1)).not.toContain(FIRST);
      await bastion.agents.stop();
      expect((await markers(botId)).at(-1)).toEqual({
        marker: "session_replaced",
        threadId: replacing,
        previousThreadId: lost,
      });
    },
  );

  it("lets a message that was waiting go on by itself, not on the client that is exiting", async () => {
    const provider = await bench.provider("claude");
    const { lost } = await earlier(provider);
    provider.claude?.missing.add(lost);
    const bastion = await bench.start(provider);
    await bastion.agents.setQueuePaused("chief", true);
    const first = await bastion.agents.sendMessage({ botId: "chief", text: "Are you there?" });
    const second = await bastion.agents.sendMessage({ botId: "chief", text: NEXT });
    await bastion.agents.setQueuePaused("chief", false);
    await bastion.ended("chief", second.deliveries[0]?.id);
    expect(statusOf(bastion, first.deliveries[0]?.id)).toBe("failed");
    expect(provider.claude?.clients).toHaveLength(3);
    const sent = await provider.turnTexts();
    expect(sent).toHaveLength(3);
    expectTranscript(sent[2], NEXT);
  });

  it.each([
    { what: "another error", script: { fails: "Claude ran out of memory." } },
    { what: "part of an answer", script: { answer: "Let me see", fails: "gone" } },
    { what: "a tool call", script: { calls: ["shell"], fails: "gone" } },
  ])("is kept, and nothing is sent again, after a turn with $what", async ({ script }) => {
    const provider = await bench.provider("claude");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const threadId = threadOf(bastion);
    const { calls, fails, ...rest } = script as {
      calls?: string[];
      fails: string;
      answer?: string;
    };
    await provider.script({
      when: "Fail here",
      ...rest,
      ...(calls ? { calls: [provider.native.called("n-1", "ls")] } : {}),
      fails: fails === "gone" ? `No conversation found with session ID: ${threadId}` : fails,
    });
    await failedMessage(bastion, "Fail here");
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).toBe(threadId);
    const sent = await provider.turnTexts();
    expect(sent).toHaveLength(3);
    expect(sent[2]).not.toContain(FIRST);
  });
});

describe.sequential("a session that an ACP agent replaced", () => {
  it.each(["agent", "thread"] as const)(
    "gets the transcript with its first message only (%s)",
    async (kind) => {
      const provider = await bench.provider("gemini");
      const { botId, lost } = await earlier(provider, kind);
      provider.acp?.sessions.clear();
      const bastion = await bench.start(provider);
      await bastion.turn(botId, NEXT);
      expectTranscript((await provider.turnTexts()).at(-1), NEXT);
      // The adapter keeps the thread's id; only the session behind it is new.
      expect(threadOf(bastion, botId)).toBe(lost);
      await bastion.turn(botId, "Thank you");
      expect((await provider.turnTexts()).at(-1)).not.toContain(FIRST);
      expect(bastion.store.find(botId)?.providerFreshSessions).toBeUndefined();
    },
  );

  it("is not replaced when it could not be loaded for another reason", async () => {
    const provider = await bench.provider("gemini");
    const { lost } = await earlier(provider);
    if (!provider.acp) throw new Error("No fake ACP agent.");
    const kept = new Map(provider.acp.sessions);
    provider.acp.sessions.clear();
    provider.acp.missingSession = { code: -32603, message: "The disk is full." };
    const bastion = await bench.start(provider, TRANSCRIPT_ONLY);
    await failedMessage(bastion, "Not now");
    expect(threadOf(bastion)).toBe(lost);
    expect(bastion.store.find("chief")).not.toHaveProperty("providerFreshSessions");
    for (const [id, session] of kept) provider.acp.sessions.set(id, session);
    await bastion.turn("chief", NEXT);
    expect((await provider.turnTexts()).at(-1)).not.toContain(FIRST);
  });
});

describe.sequential("dropSession", () => {
  it.each(["codex", "claude"] as const)(
    "holds on %s when it is called while the start of the turn that ended is still being recorded",
    async (name) => {
      const provider = await bench.provider(name);
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      slowStarts(60);
      const ended = new Promise<void>((resolve) => {
        bastion.agents.on("event", (event) => {
          if (event.type === "turn-completed") resolve();
        });
      });
      await provider.script({ when: FIRST, answer: ANSWER });
      await bastion.agents.sendMessage({ botId: "chief", text: FIRST });
      await ended;
      const lost = threadOf(bastion);
      expect(await bastion.agents.dropSession("chief")).toBe(lost);
      const dropped = () => {
        const bot = bastion.store.find("chief");
        return { threadId: bot?.threadId, fresh: bot?.providerFreshSessions };
      };
      expect(dropped()).toEqual({ threadId: null, fresh: [name] });
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(dropped()).toEqual({ threadId: null, fresh: [name] });
      await bastion.turn("chief", NEXT);
      expectTranscript((await provider.turnTexts()).at(-1), NEXT);
    },
  );

  it("still refuses while the agent is working, and its queue goes on afterwards", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await provider.script({ when: "Hold on", hold: true });
    await bastion.agents.sendMessage({ botId: "chief", text: "Hold on" });
    await waitFor(() => Boolean(bastion.shown("chief")?.activeTurnId));
    await expect(bastion.agents.dropSession("chief")).rejects.toThrow("The agent is working.");
    await bastion.agents.interrupt("chief", bastion.shown("chief")?.activeTurnId ?? "");
    // Stopping a reply pauses the queue.
    await bastion.agents.setQueuePaused("chief", false);
    await bastion.turn("chief", NEXT);
  });
});
