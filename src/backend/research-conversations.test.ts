// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResearchRun } from "../shared/research";
import { toolItemText } from "./conversation-snapshots";
import {
  childRequestMessageId,
  childResultMessageId,
  type ResearchConversationEvent,
  ResearchConversations,
} from "./research-conversations";
import { ResearchConversationStore } from "./research-store";

let root: string;
let runs: Map<string, ResearchRun>;

function makeRun(patch: Partial<ResearchRun> = {}): ResearchRun {
  return {
    id: "run-1",
    botId: "chief",
    question: "Compare",
    route: "ephemeral",
    executorBotId: "chief",
    reason: "test",
    provider: "codex",
    model: "gpt-test",
    childThreadId: null,
    childTurnId: null,
    status: "running",
    pages: [],
    findings: [],
    contradictions: [],
    pending: [],
    deliveredMessageId: null,
    createdAt: "2026-12-14T00:00:00.000Z",
    ...patch,
  };
}

function source() {
  return {
    get: (runId: string) => runs.get(runId) ?? null,
    revokedUrls: () => [],
  };
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-research-chat-"));
  runs = new Map();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("tool steps", () => {
  it("labels every tool item as <namespace.tool> <short argument>", () => {
    expect(toolItemText({ type: "commandExecution", id: "1", command: "ls -la /tmp" })).toBe(
      "shell ls -la /tmp",
    );
    expect(
      toolItemText({
        type: "mcpToolCall",
        id: "2",
        server: "docs",
        tool: "read",
        arguments: { path: "/a" },
      }),
    ).toBe("docs.read /a");
    expect(toolItemText({ type: "webSearch", id: "3", query: "preço caixa" })).toBe(
      "web_search preço caixa",
    );
    expect(
      toolItemText({ type: "fileChange", id: "4", changes: [{ path: "a.ts" }, { path: "b.ts" }] }),
    ).toBe("file_change a.ts, b.ts");
    expect(
      toolItemText({
        type: "dynamicToolCall",
        id: "5",
        namespace: "openbot_browser",
        tool: "open",
        arguments: { url: "https://a.example/" },
      }),
    ).toBe("openbot_browser.open https://a.example/");
    expect(
      toolItemText({
        type: "toolCall",
        id: "6",
        name: "mcp__openbot_research__read_page",
        input: { url: "https://a.example/" },
      }),
    ).toBe("openbot_research.read_page https://a.example/");
    expect(
      toolItemText({ type: "toolCall", id: "7", name: "Bash", input: { command: "pwd" } }),
    ).toBe("Bash pwd");
    expect(toolItemText({ type: "agentMessage", id: "8", text: "hi" })).toBeNull();
    expect(
      toolItemText({ type: "commandExecution", id: "9", command: `echo ${"x".repeat(400)}` })
        ?.length,
    ).toBeLessThan(180);
  });
});

describe("ResearchConversations", () => {
  it("builds the child chat with the shared reducers and throttles snapshot events", async () => {
    const chats = new ResearchConversations(null, source(), { throttleMs: 30 });
    const events: ResearchConversationEvent[] = [];
    chats.onEvent((event) => events.push(event));
    const run = makeRun();
    runs.set(run.id, run);

    chats.begin(run, "Question: Compare");
    chats.setThread(run.id, "child-1");
    chats.turnStarted(run.id, "turn-1");
    chats.applyDelta(run.id, "msg-1", "turn-1", "Lendo ");
    chats.applyDelta(run.id, "msg-1", "turn-1", "as páginas");
    chats.applyItem(
      run.id,
      {
        type: "dynamicToolCall",
        id: "call-1",
        namespace: "openbot_browser",
        tool: "open",
        arguments: { url: "https://a.example/" },
      },
      "turn-1",
      false,
    );
    chats.applyItem(
      run.id,
      {
        type: "dynamicToolCall",
        id: "call-1",
        namespace: "openbot_browser",
        tool: "open",
        arguments: { url: "https://a.example/" },
      },
      "turn-1",
      true,
    );

    // Deltas go out at once; snapshots wait for the throttle and come once.
    expect(events.map((event) => event.type)).toEqual([
      "research-conversation-delta",
      "research-conversation-delta",
    ]);
    await until(() => events.some((event) => event.type === "research-conversation-changed"));
    const changed = events.filter((event) => event.type === "research-conversation-changed");
    expect(changed).toHaveLength(1);
    const snapshot =
      changed[0]?.type === "research-conversation-changed" ? changed[0].snapshot : null;
    expect(snapshot).toMatchObject({ botId: "chief", threadId: "child-1", activeTurnId: "turn-1" });
    expect(
      snapshot?.messages.map((message) => [message.id, message.itemType, message.text]),
    ).toEqual([
      [childRequestMessageId(run.id), undefined, "Question: Compare"],
      ["msg-1", "agentMessage", "Lendo as páginas"],
      ["call-1", "tool", "openbot_browser.open https://a.example/"],
    ]);
    expect(snapshot?.messages[2]?.status).toBe("completed");

    chats.turnEnded(run.id, "turn-1", "completed");
    const done = await chats.read(run.id);
    expect(done.activeTurnId).toBeNull();
    expect(done.messages[1]?.status).toBe("completed");
  });

  it("ends the chat with the result once and keeps it after a restart", async () => {
    const store = new ResearchConversationStore(root, { debounceMs: 10 });
    const chats = new ResearchConversations(store, source(), { throttleMs: 1 });
    const run = makeRun();
    runs.set(run.id, run);
    chats.begin(run, "Question: Compare");
    chats.turnStarted(run.id, "turn-1");
    chats.applyDelta(run.id, "msg-1", "turn-1", "meio do texto");
    const finished = makeRun({
      status: "partial",
      pending: ["x"],
      finishedAt: "2026-12-14T01:00:00.000Z",
    });
    runs.set(run.id, finished);
    chats.finish(finished);
    chats.finish(finished);
    await chats.flush();

    const live = await chats.read(run.id);
    const results = live.messages.filter((message) => message.id === childResultMessageId(run.id));
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      author: "system",
      itemType: "research-result",
      researchRunId: run.id,
    });
    expect(results[0]?.text).toContain('<research_result run="run-1" status="partial">');
    expect(live.messages[1]?.status).toBe("interrupted");

    // After a restart: read from the file, nothing streaming, result present once.
    const reopened = new ResearchConversations(new ResearchConversationStore(root), source());
    const saved = await reopened.read(run.id);
    expect(saved.messages.map((message) => message.id)).toEqual(
      live.messages.map((message) => message.id),
    );
    expect(saved.activeTurnId).toBeNull();
  });

  it("marks a chat saved mid-turn as interrupted when read after a restart", async () => {
    const store = new ResearchConversationStore(root, { debounceMs: 10 });
    const chats = new ResearchConversations(store, source());
    const run = makeRun();
    runs.set(run.id, run);
    chats.begin(run, "Question: Compare");
    chats.turnStarted(run.id, "turn-1");
    chats.applyDelta(run.id, "msg-1", "turn-1", "meio");
    await chats.flush();
    runs.set(run.id, makeRun({ status: "interrupted" }));

    const after = await new ResearchConversations(
      new ResearchConversationStore(root),
      source(),
    ).read(run.id);
    expect(after.activeTurnId).toBeNull();
    expect(after.messages[1]).toMatchObject({ id: "msg-1", status: "interrupted", text: "meio" });
  });

  it("rebuilds a version 1 run's chat from its transcript", async () => {
    const run = makeRun({
      status: "completed",
      legacyTranscript: [
        { at: "2026-12-14T00:00:01.000Z", kind: "tool", text: "read_page A → ok" },
        { at: "2026-12-14T00:00:02.000Z", kind: "agent", text: "Comparando." },
      ],
    });
    runs.set(run.id, run);
    const chats = new ResearchConversations(new ResearchConversationStore(root), source());
    const chat = await chats.read(run.id);
    expect(chat.messages.map((message) => [message.itemType, message.text])).toEqual([
      [undefined, "Question: Compare"],
      ["tool", "read_page A → ok"],
      ["agentMessage", "Comparando."],
      ["research-result", expect.stringContaining("<research_result")],
    ]);
    await expect(chats.read("unknown")).rejects.toThrow(/not found/);
  });
});
