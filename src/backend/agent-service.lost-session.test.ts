// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isGoneOnResume, isMissingSession, isSessionGoneOnRead } from "./agent-service";
import { AppServerError, CodexAppServerClient } from "./app-server-client";
import { BotStore } from "./bot-store";
import { MailboxStore } from "./mailbox-store";
import { instructionsBlock } from "./memory/turn-head";
import { waitFor } from "./testing/agent-service-fakes";
import { FakeCopilotSdk } from "./testing/copilot-sdk-fake";
import { type Bastion, MemoryBench } from "./testing/memory-bench";
import { type MemoryProvider, turnItems } from "./testing/memory-providers";
import { screenAtRest } from "./testing/screen";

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

/** What a move to another provider is answered while a message is starting. */
const MOVE_REFUSED = "Stop the current reply before switching models.";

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

/** Answers some of the requests to Codex in place of the fake; undefined leaves one to it. */
function answerCodex(
  answer: (method: string, params: { threadId?: string }) => Promise<unknown> | undefined,
): void {
  const ask = CodexAppServerClient.prototype.request;
  vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(function (
    this: CodexAppServerClient,
    ...args
  ) {
    const [method, params] = args;
    return (answer(method, (params ?? {}) as { threadId?: string }) ??
      ask.apply(this, args)) as never;
  });
}
const refused = (says: string, code = -32600) => Promise.reject(new AppServerError(says, code));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** What Codex 0.144 and 0.180 said when a required MCP server had lost its own session. */
const REQUIRED_MCP =
  "error resuming thread: Fatal error: Failed to initialize session: required MCP servers failed to initialize: need: handshaking with MCP server failed: JSON-RPC error: -32001: Session not found";

/** What Codex 0.144, 0.177 and 0.180 say of a session whose file is empty, or lost its first line. */
const metadataUnread = (id: string, what: string) =>
  `failed to read thread: thread-store internal error: failed to read session metadata /home/x/.codex/sessions/2026/12/24/rollout-2026-12-24T14-00-00-${id}.jsonl: rollout at /home/x/.codex/sessions/2026/12/24/rollout-2026-12-24T14-00-00-${id}.jsonl ${what}`;
const emptyFile = (id: string) => metadataUnread(id, "is empty");
const damagedFile = (id: string) => metadataUnread(id, "does not start with session metadata");
/** What Copilot 1.0.112 says of a session whose files were removed while it ran. */
const COPILOT_REMOVED_WHILE_OPEN =
  "Request session.resume failed with message: session resume failed: Session file is corrupted or incompatible";
const archived = (id: string) =>
  `session ${id} is archived. Run \`codex unarchive ${id}\` to unarchive it first.`;

describe("what each provider says of a session it no longer has", () => {
  const ID = "01a2a641-4543-7000";
  const OTHER = "01a2a641-4543-7000-9";

  it.each([
    ["codex", `no rollout found for thread id ${ID}`],
    ["codex", `thread not found: ${ID}`],
    ["claude", `No conversation found with session ID: ${ID}`],
    ["claude", `Something else\nNo conversation found with session ID: ${ID}`],
    [
      "claude",
      `Claude Code returned an error result: No conversation found with session ID: ${ID}`,
    ],
    // The answers of the pinned Copilot runtime to a resume, a message and a read.
    [
      "copilot",
      `Request session.resume failed with message: Failed to load session events: Session not found: ${ID}`,
    ],
    ["copilot", `Request session.send failed with message: Session not found for sessionId: ${ID}`],
    ["copilot", `Request session.getMessages failed with message: Session not found: ${ID}`],
    ["copilot", "Request session.resume failed with message: Session not found"],
  ] as const)("%s: %s", (provider, says) => {
    expect(isMissingSession(provider, new Error(says), ID)).toBe(true);
    expect(isSessionGoneOnRead(provider, new Error(says), ID)).toBe(true);
    // Said of another session, or by another provider, it does not count.
    if (says.includes(ID)) {
      expect(isMissingSession(provider, new Error(says.replace(ID, OTHER)), ID)).toBe(false);
    }
    for (const other of ["codex", "claude", "copilot", "gemini", "grok"] as const) {
      if (other !== provider) expect(isMissingSession(other, new Error(says), ID)).toBe(false);
    }
  });

  it.each([
    REQUIRED_MCP,
    `session ${ID} is archived. Run \`codex unarchive ${ID}\` to unarchive it first.`,
    "Session token not found",
    "Conversation model not found",
    "The session file does not exist",
    "Unknown conversation model: x",
    `error resuming thread: no rollout found for thread id ${ID}`,
    `Request session.resume failed with message: MCP server "need": Session not found: ${ID}`,
    "Request session.resume failed with message: Session not found on MCP server",
    `The tool said: No conversation found with session ID: ${ID}`,
    `thread not loaded: ${ID}`,
    `invalid paginated history lineage for ${ID}: missing source rollout`,
  ])("keeps the session on every provider: %s", (says) => {
    for (const provider of ["codex", "claude", "copilot", "gemini", "grok"] as const) {
      expect(isMissingSession(provider, new Error(says), ID)).toBe(false);
    }
  });

  it.each([
    ["codex", emptyFile(ID)],
    ["codex", `invalid paginated history lineage for ${ID}: missing source rollout`],
    ["copilot", COPILOT_REMOVED_WHILE_OPEN],
  ] as const)("%s, only as the answer to a resume: %s", (provider, says) => {
    expect(isGoneOnResume(provider, new Error(says), ID)).toBe(true);
    expect(isMissingSession(provider, new Error(says), ID)).toBe(false);
    if (says.includes(ID)) {
      const other = says.replaceAll(ID, OTHER);
      expect(isGoneOnResume(provider, new Error(other), ID)).toBe(false);
    }
    for (const other of ["codex", "claude", "copilot", "gemini", "grok"] as const) {
      if (other !== provider) expect(isGoneOnResume(other, new Error(says), ID)).toBe(false);
    }
  });

  it.each([
    REQUIRED_MCP,
    `session ${ID} is archived. Run \`codex unarchive ${ID}\` to unarchive it first.`,
    // By itself it is also said of a healthy session that something else has just unarchived.
    `no archived rollout found for thread id ${ID}`,
    damagedFile(ID),
    `failed to read thread: thread-store internal error: failed to read session metadata /home/x/rollout-${ID}.jsonl: Is a directory (os error 21)`,
    "Request session.resume failed with message: session resume failed: Session file is corrupted (line 1: expected value at line 1 column 1)",
    `Request session.resume failed with message: MCP server "need": ${COPILOT_REMOVED_WHILE_OPEN}`,
    `${COPILOT_REMOVED_WHILE_OPEN} on MCP server`,
  ])("a resume keeps the session on every provider: %s", (says) => {
    for (const provider of ["codex", "claude", "copilot", "gemini", "grok"] as const) {
      expect(isGoneOnResume(provider, new Error(says), ID)).toBe(false);
    }
  });
});

describe.sequential("a session that its provider refuses to resume", () => {
  it.each([
    [REQUIRED_MCP, -32603],
    ["Session token not found", -32600],
    ["Conversation model not found", -32600],
    ["The session file does not exist", -32600],
  ])("is kept on codex, and resumed by the next message, after: %s", async (says, code) => {
    const provider = await bench.provider("codex");
    const { lost: kept } = await earlier(provider);
    let down = true;
    answerCodex((method, { threadId }) =>
      method === "thread/resume" && threadId === kept && down ? refused(says, code) : undefined,
    );
    const bastion = await bench.start(provider, TRANSCRIPT_ONLY);
    await failedMessage(bastion, "Not now");
    expect(threadOf(bastion)).toBe(kept);
    down = false;
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).toBe(kept);
    expect((await provider.turnTexts()).at(-1)).not.toContain(FIRST);
  });

  it.each([
    (id: string) => `thread not loaded: ${id}`,
    (id: string) => `invalid paginated history lineage for ${id}: missing source rollout`,
    (id: string) =>
      `thread ${id} is not materialized yet; includeTurns is unavailable before first user message`,
  ])("is read on codex without a card, and replaces nothing (%s)", async (says) => {
    const provider = await bench.provider("codex");
    const { lost } = await earlier(provider);
    answerCodex((method, { threadId }) => {
      if (threadId !== lost) return undefined;
      if (method === "thread/read") return refused(says(lost));
      return method === "thread/resume" ? refused(missing.codex(lost)) : undefined;
    });
    const bastion = await bench.start(provider);
    const read = await bastion.agents.readConversation("chief");
    expect(read.messages.map((message) => message.text)).toEqual(
      expect.arrayContaining([FIRST, ANSWER]),
    );
    expect(bastion.errors()).toEqual([]);
    expect(threadOf(bastion)).toBe(lost);
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

  it.each([
    ["whose file is empty", emptyFile],
    [
      "whose file was removed while Codex ran",
      (id: string) => `invalid paginated history lineage for ${id}: missing source rollout`,
    ],
  ])("is replaced on codex when it is one %s", async (_, says) => {
    const provider = await bench.provider("codex");
    const { lost } = await earlier(provider);
    refuse(provider, lost, says(lost));
    const bastion = await bench.start(provider);
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
    await bastion.agents.stop();
    expect((await markers()).at(-1)).toMatchObject({
      marker: "session_replaced",
      previousThreadId: lost,
    });
  });

  it("is replaced on copilot when its files were removed while Copilot ran", async () => {
    const provider = await bench.provider("copilot");
    const { lost } = await earlier(provider);
    refuse(provider, lost, COPILOT_REMOVED_WHILE_OPEN);
    const bastion = await bench.start(provider);
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

  /** An archived session: what Codex answers to each of its resumes and to its unarchiving. */
  async function archivedSession(resumes: string[], unarchive: string) {
    const provider = await bench.provider("codex");
    const { lost } = await earlier(provider);
    const asked: string[] = [];
    answerCodex((method, { threadId }) => {
      if (threadId !== lost) return undefined;
      if (method === "thread/unarchive") {
        asked.push(method);
        return refused(unarchive.replaceAll("<id>", lost));
      }
      if (method !== "thread/resume") return undefined;
      asked.push(method);
      const says = resumes.shift();
      return says === undefined ? undefined : refused(says.replaceAll("<id>", lost));
    });
    return { provider, lost, asked, bastion: await bench.start(provider) };
  }
  const NOT_ARCHIVED = "no archived rollout found for thread id <id>";

  it("is replaced on codex when it was archived and its archived file is gone", async () => {
    const says = archived("<id>");
    const { provider, lost, asked, bastion } = await archivedSession([says, says], NOT_ARCHIVED);
    await bastion.turn("chief", NEXT);
    expect(asked).toEqual(["thread/resume", "thread/unarchive", "thread/resume"]);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
    expect(bastion.errors()).toEqual([]);
  });

  it("is kept on codex when something else has just unarchived it", async () => {
    const { provider, lost, asked, bastion } = await archivedSession(
      [archived("<id>")],
      NOT_ARCHIVED,
    );
    await bastion.turn("chief", NEXT);
    expect(asked).toEqual(["thread/resume", "thread/unarchive", "thread/resume"]);
    expect(threadOf(bastion)).toBe(lost);
    expect((await provider.turnTexts()).filter((text) => text.endsWith(NEXT))).toHaveLength(1);
  });

  it.each([
    [[archived("<id>")], "disk full", 2],
    [[archived("<id>")], "no archived rollout found for thread id another", 2],
    [[archived("<id>"), "overloaded"], NOT_ARCHIVED, 3],
    [[archived("<id>"), "MCP server need: the project is archived"], NOT_ARCHIVED, 3],
  ])("is kept on codex when it is archived and %j, %s", async (resumes, unarchive, requests) => {
    const { lost, asked, bastion } = await archivedSession([...resumes], unarchive);
    await failedMessage(bastion, "Not now");
    expect(asked).toHaveLength(requests);
    expect(threadOf(bastion)).toBe(lost);
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).toBe(lost);
  });

  it("is replaced for the next message when it was archived and removed while it was open", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const lost = threadOf(bastion);
    answerCodex((method, { threadId }) => {
      if (threadId !== lost) return undefined;
      return refused(
        method === "thread/unarchive" ? NOT_ARCHIVED.replace("<id>", lost) : archived(lost),
      );
    });
    await failedMessage(bastion, "Refused");
    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

  /** Codex lost the session, and is held at `during` until `open`. */
  async function losing(
    lost: string,
    during: string,
  ): Promise<{ reached: () => Promise<void>; open: () => void }> {
    let reached = false;
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const pass = async (at: string) => {
      if (at !== during || reached) return;
      reached = true;
      await gate;
    };
    const ask = CodexAppServerClient.prototype.request;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(async function (
      this: CodexAppServerClient,
      ...args
    ) {
      await pass(args[0]);
      const { threadId } = (args[1] ?? {}) as { threadId?: string };
      if (args[0] === "thread/resume" && threadId === lost) return refused(missing.codex(lost));
      return ask.apply(this, args) as never;
    });
    const clear = BotStore.prototype.clearThreadId;
    vi.spyOn(BotStore.prototype, "clearThreadId").mockImplementation(async function (
      this: BotStore,
      id,
    ) {
      const cleared = await clear.call(this, id);
      await pass("clearThreadId");
      return cleared;
    });
    return { reached: () => waitFor(() => reached), open };
  }

  it.each(["thread/resume", "clearThreadId", "thread/start"])(
    "stays where it is when the agent is asked to move during %s, and the message gets a new session",
    async (during) => {
      const codex = await bench.provider("codex");
      const claude = await bench.provider("claude");
      const { lost } = await earlier(codex);
      const { reached, open } = await losing(lost, during);
      const bastion = await bench.start(codex, { ...claude.options, ...TRANSCRIPT_ONLY });
      const sent = await bastion.agents.sendMessage({ botId: "chief", text: NEXT });
      await reached();
      await expect(
        bastion.agents.updateBot({ botId: "chief", model: claude.model }),
      ).rejects.toThrow(MOVE_REFUSED);
      open();
      await bastion.ended("chief", sent.deliveries[0]?.id);
      expect(statusOf(bastion, sent.deliveries[0]?.id)).toBe("completed");
      // A session of its own on Codex, in place of the one that was lost.
      expect(bastion.store.find("chief")?.model).toBe(codex.model);
      expect(threadOf(bastion)).toBeTruthy();
      expect(threadOf(bastion)).not.toBe(lost);
      expect(threadOf(bastion)).not.toMatch(/^claude-thread/);
      const told = (await codex.turnTexts()).filter((text) => text.endsWith(NEXT));
      expect(told).toHaveLength(1);
      expectTranscript(told[0], NEXT);
      expect(await claude.turnTexts()).toEqual([]);
      expect(bastion.errors()).toEqual([]);
    },
  );

  it.each(["thread/resume", "clearThreadId", "thread/start"])(
    "ends quietly when its thread is deleted during %s",
    async (during) => {
      const rejected: unknown[] = [];
      const note = (reason: unknown) => rejected.push(reason);
      process.on("unhandledRejection", note);
      try {
        const codex = await bench.provider("codex");
        const { botId, lost } = await earlier(codex, "thread");
        const { reached, open } = await losing(lost, during);
        const bastion = await bench.start(codex);
        await bastion.agents.sendMessage({ botId, text: NEXT });
        await reached();
        const deleted = bastion.agents.deleteThread(botId);
        await waitFor(() => !bastion.store.find(botId));
        open();
        await deleted;
        // How its message ended is the last thing the screen is told of the thread.
        await waitFor(
          () => bastion.shown(botId)?.messages.at(-1)?.delivery?.status === "interrupted",
        );
        // The accounts' usage, read when Bastion starts, is told whenever its provider answers.
        await waitFor(() => bastion.events.some((event) => event.type === "usage-changed"));
        const told = bastion.events.length;
        await pause(150);
        expect(rejected).toEqual([]);
        expect(bastion.store.find(botId)).toBeUndefined();
        expect(bastion.events.slice(told)).toEqual([]);
        expect((await codex.turnTexts()).filter((text) => text.endsWith(NEXT))).toEqual([]);
        expect(bastion.errors()).toEqual([]);
      } finally {
        process.off("unhandledRejection", note);
      }
    },
  );

  it("is told as replaced also when the new one could not be opened at once", async () => {
    const provider = await bench.provider("codex");
    const { lost } = await earlier(provider);
    let down = true;
    answerCodex((method, { threadId }) => {
      if (method === "thread/resume" && threadId === lost) return refused(missing.codex(lost));
      return method === "thread/start" && down ? refused("overloaded", -32001) : undefined;
    });
    const bastion = await bench.start(provider);
    await failedMessage(bastion, "Not now");
    down = false;
    await bastion.turn("chief", NEXT);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
    await bastion.agents.stop();
    expect((await markers()).at(-1)).toEqual({
      marker: "session_replaced",
      threadId: threadOf(bastion),
      previousThreadId: lost,
    });
  });

  it.each(["thread/resume", "clearThreadId", "thread/start"])(
    "never costs the other provider's session when a move is refused during %s",
    async (during) => {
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

      let reached = false;
      let opened = 0;
      let open = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      const ask = CodexAppServerClient.prototype.request;
      vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(async function (
        this: CodexAppServerClient,
        ...args
      ) {
        const [method, params] = args;
        if (method === "thread/start") opened += 1;
        if (method === during) {
          reached = true;
          await gate;
        }
        const { threadId } = (params ?? {}) as { threadId?: string };
        if (method === "thread/resume" && threadId === lost) return refused(missing.codex(lost));
        return ask.apply(this, args) as never;
      });
      if (during === "clearThreadId") {
        const clear = BotStore.prototype.clearThreadId;
        vi.spyOn(BotStore.prototype, "clearThreadId").mockImplementation(async function (
          this: BotStore,
          id,
        ) {
          const cleared = await clear.call(this, id);
          reached = true;
          await gate;
          return cleared;
        });
      }

      const bastion = await bench.start(codex, { ...claude.options, ...TRANSCRIPT_ONLY });
      const sent = await bastion.agents.sendMessage({ botId: "chief", text: NEXT });
      await waitFor(() => reached);
      await expect(
        bastion.agents.updateBot({ botId: "chief", model: claude.model }),
      ).rejects.toThrow(MOVE_REFUSED);
      open();
      // The message goes on in a new session on Codex, once, and nothing was sent to Claude.
      await bastion.ended("chief", sent.deliveries[0]?.id);
      expect(statusOf(bastion, sent.deliveries[0]?.id)).toBe("completed");
      expect(threadOf(bastion)).not.toBe(lost);
      expect(bastion.store.find("chief")?.providerThreads?.claude).toBe(onClaude);
      const told = (await codex.turnTexts()).filter((text) => text.endsWith(NEXT));
      expect(told).toHaveLength(1);
      expectTranscript(told[0], NEXT);
      expect(await claude.turnTexts()).toHaveLength(1);
      expect(opened).toBe(1);
      expect(bastion.errors()).toEqual([]);
      // Once nothing is starting the agent can move, to the session it always had there.
      await bastion.agents.updateBot({ botId: "chief", model: claude.model });
      expect(threadOf(bastion)).toBe(onClaude);
    },
  );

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
    await screenAtRest(bastion, botId);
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
    const clearFresh = BotStore.prototype.clearFreshSession;
    vi.spyOn(BotStore.prototype, "clearFreshSession").mockImplementation(async function (
      this: BotStore,
      ...args
    ) {
      await pause(60);
      return clearFresh.apply(this, args);
    });
    await bastion.turn("chief", NEXT);
    // Bastion goes on recording the start of a turn after the provider took it, and clears the
    // fresh mark there: only once that is over is the agent as the turn leaves it.
    await waitFor(() => bastion.store.find("chief")?.providerFreshSessions === undefined);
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

  it("is found missing when its instructions are refused after a compaction", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    // Not the instructions the session was opened with: a compaction drops them, so they are due
    // again with the next message.
    await bastion.agents.updateBot({ botId: "chief", description: "Looks after the codes." });
    await bastion.turn("chief", "Thank you");
    const lost = threadOf(bastion);
    expect(await bastion.agents.compactNow("chief")).toBe(true);
    const asked: string[] = [];
    answerCodex((method, { threadId }) => {
      if (threadId !== lost) return undefined;
      asked.push(method);
      return refused(`thread not found: ${lost}`);
    });
    await failedMessage(bastion, "Refused");
    expect(asked).toContain("thread/inject_items");
    expect(asked).not.toContain("thread/resume");
    expect(asked).not.toContain("turn/start");
    expect(threadOf(bastion)).toBe(lost);

    await bastion.turn("chief", NEXT);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

  it.each([
    { says: "thread not found: ", next: ["thread/resume", "thread/inject_items", "turn/start"] },
    { says: "the disk is full: ", next: ["thread/inject_items", "turn/start"] },
  ])(
    "is resumed after its instructions were refused only when Codex let go of it ($says)",
    async ({ says, next }) => {
      const provider = await bench.provider("codex");
      const bastion = await bench.start(provider);
      await bastion.agent("chief");
      await bastion.turn("chief", FIRST, { answer: ANSWER });
      await bastion.agents.updateBot({ botId: "chief", description: "Looks after the codes." });
      await bastion.turn("chief", "Thank you");
      const kept = threadOf(bastion);
      expect(await bastion.agents.compactNow("chief")).toBe(true);
      let refuses = true;
      const asked: string[] = [];
      answerCodex((method, { threadId }) => {
        if (threadId !== kept) return undefined;
        if (refuses && method === "thread/inject_items") return refused(`${says}${kept}`);
        if (["thread/resume", "thread/inject_items", "turn/start"].includes(method)) {
          asked.push(method);
        }
        return undefined;
      });
      await failedMessage(bastion, "Refused");
      expect(asked).toEqual([]);
      refuses = false;
      await bastion.turn("chief", NEXT);
      expect(asked).toEqual(next);
      expect(threadOf(bastion)).toBe(kept);
    },
  );
});

describe.sequential("a session whose agent moved before it was saved", () => {
  it("records no instructions on the session an agent went back to while its new one was being saved", async () => {
    const codex = await bench.provider("codex");
    const claude = await bench.provider("claude");
    const bastion = await bench.start(claude, codex.options);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const onClaude = threadOf(bastion);
    await bastion.agents.updateBot({ botId: "chief", model: codex.model });
    await bastion.agents.updateBot({ botId: "chief", description: "Looks after the codes." });

    let reached = false;
    let open = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const save = BotStore.prototype.setThreadId;
    vi.spyOn(BotStore.prototype, "setThreadId").mockImplementationOnce(async function (
      this: BotStore,
      ...args
    ) {
      await save.apply(this, args);
      reached = true;
      await gate;
    });
    const clients = new Set<CodexAppServerClient>();
    const ask = CodexAppServerClient.prototype.request;
    vi.spyOn(CodexAppServerClient.prototype, "request").mockImplementation(function (
      this: CodexAppServerClient,
      ...args
    ) {
      clients.add(this);
      return ask.apply(this, args) as never;
    });
    const sent = await bastion.agents.sendMessage({ botId: "chief", text: "On Codex" });
    await waitFor(() => reached);
    const left = threadOf(bastion);
    // Codex dies meanwhile, which ends the message: the agent can move.
    for (const client of clients) client.emit("exit", new Error("Codex died."));
    await bastion.agents.updateBot({ botId: "chief", model: claude.model });
    expect(threadOf(bastion)).toBe(onClaude);
    expect(statusOf(bastion, sent.deliveries[0]?.id)).toBe("interrupted");
    open();
    // Only promises stand between the end of that save and what followed it: by the next round of
    // the event loop it has happened, or never will.
    await new Promise((resolve) => setImmediate(resolve));

    // That session still has the instructions from before the edit, so it gets the new ones.
    await bastion.turn("chief", NEXT);
    const items = (await turnItems(claude)).at(-1);
    expect(items?.[0]).toBe(
      instructionsBlock((await claude.sessions()).at(-1)?.instructions ?? ""),
    );
    expect(items?.[0]).toContain("Looks after the codes.");
    // Memory was told of the one it left, which it may go back to.
    expect(await markers()).toContainEqual({ marker: "session_started", threadId: left });
  });
});

describe.sequential("a Claude session that is gone, which shows only as a failed turn", () => {
  it.each([
    { slow: 0, kind: "agent" },
    { slow: 60, kind: "agent" },
    { slow: 0, kind: "thread" },
  ] as const)(
    "is replaced for the next message (start recorded late by $slow, $kind)",
    async ({ slow, kind }) => {
      const provider = await bench.provider("claude");
      if (!provider.claude) throw new Error("No fake Claude.");
      const { botId, lost } = await earlier(provider, kind);
      provider.claude.missing.add(lost);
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
      await screenAtRest(bastion, botId);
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

  it("lets a message that was waiting go on by itself, on the client that goes on", async () => {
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
    // The one before the restart, and the one that lost the session and is still there.
    expect(provider.claude?.clients).toHaveLength(2);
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

describe.sequential("dropping a Claude session that is gone", () => {
  it("leaves nothing on a client that goes on, however many sessions it lost", async () => {
    const provider = await bench.provider("claude");
    if (!provider.claude) throw new Error("No fake Claude.");
    const bastion = await bench.start(provider);
    const botIds = Array.from({ length: 12 }, (_, index) => `agent-${index}`);
    for (const botId of botIds) await bastion.agent(botId);
    // Side by side: one after the other, a slow disk is waited for twelve times.
    await Promise.all(botIds.map((botId) => bastion.turn(botId, FIRST, { answer: ANSWER })));
    for (const botId of botIds) provider.claude.missing.add(threadOf(bastion, botId));
    const before = provider.claude.client?.listenerCount("exit");
    for (const botId of botIds) await failedMessage(bastion, "Are you there?", botId);
    await waitFor(() => botIds.every((botId) => bastion.store.find(botId)?.threadId === null));
    expect(provider.claude.client?.listenerCount("exit")).toBe(before);
    // Each queue goes on by itself.
    await Promise.all(botIds.map((botId) => bastion.turn(botId, NEXT)));
    expect(provider.claude.client?.listenerCount("exit")).toBe(before);
  });

  it("lets the queue go on at once: the client does not exit, so nothing waits for it", async () => {
    const provider = await bench.provider("claude");
    const { lost } = await earlier(provider);
    provider.claude?.missing.add(lost);
    const bastion = await bench.start(provider);
    // A wait begun for the lost session would never end by itself here.
    const after = globalThis.setTimeout;
    let waits = 0;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((work: () => void, ms?: number) => {
      const stack = new Error().stack;
      // However the screen is told, the queue does not wait for that.
      const waiting =
        stack?.includes("#dropMissingSession") && !stack.includes("#emitConversation");
      if (waiting) waits += 1;
      return after(work, waiting ? 600_000 : ms);
    }) as typeof setTimeout);
    await failedMessage(bastion, "Are you there?");
    await bastion.turn("chief", NEXT);
    expect(waits).toBe(0);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

  it("gives nothing back to an agent deleted while that is being saved", async () => {
    const provider = await bench.provider("claude");
    const { lost } = await earlier(provider);
    provider.claude?.missing.add(lost);
    const bastion = await bench.start(provider);
    await bastion.agent("scout");
    const clear = BotStore.prototype.clearThreadId;
    let deleted = false;
    let before = 0;
    let saved = false;
    vi.spyOn(BotStore.prototype, "clearThreadId").mockImplementation(async function (
      this: BotStore,
      id,
    ) {
      const cleared = await clear.call(this, id);
      // The failed turn is all on the screen: what comes after the deletion is not of it.
      await screenAtRest(bastion, "chief");
      await bastion.agents.deleteBot("chief");
      deleted = true;
      before = bastion.events.length;
      setTimeout(() => {
        saved = true;
      }, 50);
      return cleared;
    });
    await bastion.agents.sendMessage({ botId: "chief", text: "Are you there?" });
    await waitFor(() => deleted && saved);
    // The screen is told in order: once it has a later turn, it has all that was told before it.
    await bastion.turn("scout", NEXT);
    await screenAtRest(bastion, "scout");
    expect(
      bastion.events
        .slice(before)
        .filter((event) => event.type === "conversation" && event.snapshot.botId === "chief"),
    ).toEqual([]);
    expect(bastion.store.find("chief")).toBeUndefined();
  });

  it("holds the queue until the last who holds it lets go", async () => {
    const provider = await bench.provider("claude");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const clear = BotStore.prototype.clearThreadId;
    let saved: () => void = () => undefined;
    vi.spyOn(BotStore.prototype, "clearThreadId").mockImplementationOnce(async function (
      this: BotStore,
      id,
    ) {
      const cleared = await clear.call(this, id);
      await new Promise<void>((resolve) => {
        saved = resolve;
      });
      return cleared;
    });
    // One drop is still being saved. Another that begins and ends meanwhile frees nothing.
    const first = bastion.agents.dropSession("chief");
    await waitFor(() => bastion.store.find("chief")?.threadId === null);
    const sent = await bastion.agents.sendMessage({ botId: "chief", text: NEXT });
    expect(await bastion.agents.dropSession("chief")).toBeNull();
    await pause(150);
    expect(statusOf(bastion, sent.deliveries[0]?.id)).toBe("queued");
    saved();
    await first;
    await bastion.ended("chief", sent.deliveries[0]?.id);
  });
});

describe("a compaction between two turns", () => {
  it("is not kept as something that a turn produced", async () => {
    const provider = await bench.provider("claude");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const keeping = new Set<Set<unknown>>();
    const add = Set.prototype.add;
    const watched = vi.spyOn(Set.prototype, "add").mockImplementation(function (
      this: Set<unknown>,
      value,
    ) {
      if (value === "between:c-1") add.call(keeping, this);
      return add.call(this, value);
    });
    const params = {
      threadId: threadOf(bastion),
      turnId: "between:c-1",
      item: { type: "contextCompaction", id: "c-1" },
    };
    provider.claude?.client?.emit("notification", { method: "item/completed", params });
    await bastion.turn("chief", NEXT);
    watched.mockRestore();
    expect([...keeping].filter((set) => set.has("between:c-1"))).toEqual([]);
    await bastion.agents.stop();
    expect(
      (await bench.record("chief")).filter((event) => event.meta.marker === "compaction"),
    ).toHaveLength(1);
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

  it("comes before a message whose start was already asked for", async () => {
    const provider = await bench.provider("codex");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    const lost = threadOf(bastion);
    await bastion.agents.setQueuePaused("chief", true);
    const sent = await bastion.agents.sendMessage({ botId: "chief", text: NEXT });
    // The session is dropped between the moment the queue is told to go on and the moment it does.
    const during: unknown[] = [];
    const clear = BotStore.prototype.clearThreadId;
    vi.spyOn(BotStore.prototype, "clearThreadId").mockImplementation(async function (
      this: BotStore,
      id,
    ) {
      await pause(80);
      during.push(statusOf(bastion, sent.deliveries[0]?.id));
      return clear.call(this, id);
    });
    const later = globalThis.queueMicrotask;
    let dropped: Promise<string | null> | null = null;
    vi.spyOn(globalThis, "queueMicrotask").mockImplementation((work) => {
      dropped ??= bastion.agents.dropSession("chief");
      later(work);
    });
    await bastion.agents.setQueuePaused("chief", false);
    // Bastion may still be recording the start of the turn that ended: the queue then goes on when
    // that is over, not at once.
    await waitFor(
      () => dropped !== null,
      () => "the queue to go on after it was unpaused",
    );
    expect(await dropped).toBe(lost);
    expect(during).toEqual(["queued"]);
    await bastion.ended("chief", sent.deliveries[0]?.id);
    expect(threadOf(bastion)).not.toBe(lost);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

  it("waits for the end of a turn that is still being recorded", async () => {
    const provider = await bench.provider("claude");
    const bastion = await bench.start(provider);
    await bastion.agent("chief");
    await bastion.turn("chief", FIRST, { answer: ANSWER });
    let dropped: Promise<string | null> | null = null;
    provider.claude?.client?.on("notification", ({ method }) => {
      if (method === "turn/completed") dropped ??= bastion.agents.dropSession("chief");
    });
    const update = BotStore.prototype.updatePreview;
    vi.spyOn(BotStore.prototype, "updatePreview").mockImplementation(async function (
      this: BotStore,
      ...args
    ) {
      await pause(80);
      return update.apply(this, args);
    });
    const lost = threadOf(bastion);
    await bastion.turn("chief", "Thank you");
    expect(await dropped).toBe(lost);
    // The screen shows the conversation without a session, with the turn that ended in it.
    await waitFor(
      () => bastion.shown("chief")?.threadId === null && shownTexts(bastion).includes("Thank you"),
    );
    await pause(120);
    // What was still being recorded did not put the dropped session back on the conversation.
    expect(bastion.shown("chief")?.threadId).toBeNull();
    await bastion.turn("chief", NEXT);
    expectTranscript((await provider.turnTexts()).at(-1), NEXT);
  });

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
