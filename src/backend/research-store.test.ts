// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationSnapshot } from "../shared/ipc";
import type { ResearchRun } from "../shared/research";
import {
  APPROVAL_REMOVED_PENDING,
  MAX_CHILD_MESSAGE_TEXT,
  MAX_CHILD_MESSAGES,
  RESTART_PENDING,
  ResearchConversationStore,
  ResearchStore,
} from "./research-store";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-research-store-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function run(id: string, status: ResearchRun["status"]): ResearchRun {
  return {
    id,
    botId: "chief",
    question: "Compare os fornecedores",
    route: "ephemeral",
    executorBotId: "chief",
    reason: "páginas longas",
    provider: "codex",
    model: "gpt-test",
    childThreadId: "thread-1",
    childTurnId: "turn-1",
    status,
    pages: [
      {
        url: "https://a.example/",
        state: "available",
        origin: "read",
        text: "Preço: R$ 10",
        fetchedAt: "2026-12-14T00:00:00.000Z",
        capturePath: "/captures/a.png",
      },
    ],
    findings: [{ claim: "A custa 10", url: "https://a.example/", quote: "R$ 10", verified: true }],
    contradictions: [],
    pending: [],
    summary: "ok",
    deliveredMessageId: status === "completed" ? "message-1" : null,
    createdAt: "2026-12-14T00:00:00.000Z",
  };
}

describe("ResearchStore", () => {
  it("starts empty when no file exists", async () => {
    const store = new ResearchStore(root);
    await store.load();
    expect(store.state).toEqual({ version: 2, runs: [], revocations: {} });
  });

  it("reloads pages, quotes, approvals and revocations", async () => {
    const store = new ResearchStore(root);
    await store.load();
    await store.update((state) => {
      state.runs.push(run("r1", "completed"));
      state.revocations.chief = ["https://b.example/"];
    });

    const reopened = new ResearchStore(root);
    await reopened.load();
    expect(reopened.state.runs[0]).toEqual(run("r1", "completed"));
    expect(reopened.state.revocations).toEqual({ chief: ["https://b.example/"] });
  });

  it("marks running runs interrupted on load, keeping their data", async () => {
    const store = new ResearchStore(root);
    await store.load();
    await store.update((state) => {
      state.runs.push(run("r1", "running"), run("r2", "interrupted"), run("r3", "partial"));
    });

    const reopened = new ResearchStore(root);
    await reopened.load();
    const [first, second, third] = reopened.state.runs;
    expect(first).toMatchObject({ status: "interrupted", deliveredMessageId: null });
    expect(first?.pending).toContain(RESTART_PENDING);
    expect(first?.pages[0]?.text).toBe("Preço: R$ 10");
    expect(first?.finishedAt).toBeTypeOf("string");
    expect(second?.status).toBe("interrupted");
    expect(third?.status).toBe("partial");
    const onDisk = JSON.parse(await readFile(reopened.path, "utf8"));
    expect(onDisk.runs[0].status).toBe("interrupted");
  });

  it("refuses to overwrite a corrupt or newer file", async () => {
    await writeFile(join(root, "research.json"), JSON.stringify({ version: 2, runs: [] }));
    await expect(new ResearchStore(root).load()).rejects.toThrow(/refusing to overwrite/);
    const newer = { version: 3, runs: [], revocations: {} };
    await writeFile(join(root, "research.json"), JSON.stringify(newer));
    await expect(new ResearchStore(root).load()).rejects.toThrow(/refusing to overwrite/);
    expect(JSON.parse(await readFile(join(root, "research.json"), "utf8"))).toEqual(newer);
  });

  it("migrates a version 1 file in place", async () => {
    const v1Run = (id: string, status: string, pages: unknown[], transcript: unknown[] = []) => {
      const { pages: _pages, ...rest } = run(id, "completed");
      return { ...rest, status, pages, transcript, deliveredMessageId: null };
    };
    const page = (url: string, state: string, via: string, extra = {}) => ({
      url,
      state,
      via,
      ...extra,
    });
    const v1File = JSON.stringify({
      version: 1,
      runs: [
        v1Run("waiting", "awaiting_approval", [
          page("https://w.example/", "pending_approval", "approval", { why: "more" }),
        ]),
        v1Run(
          "done",
          "completed",
          [
            page("https://m.example/", "authorized", "message", { text: "Texto" }),
            page("https://a.example/", "authorized", "approval"),
            page("https://p.example/", "pending_approval", "approval"),
            page("https://d.example/", "denied", "approval"),
            page("https://r.example/", "revoked", "message"),
          ],
          [{ at: "2026-12-14T00:00:00.000Z", kind: "tool", text: "read_page m" }],
        ),
        v1Run("live", "running", []),
      ],
      revocations: { chief: ["https://r.example/"] },
    });
    await writeFile(join(root, "research.json"), v1File);

    const store = new ResearchStore(root);
    await store.load();
    const [waiting, done, live] = store.state.runs;
    expect(waiting).toMatchObject({
      status: "interrupted",
      pending: [APPROVAL_REMOVED_PENDING],
      pages: [{ url: "https://w.example/", state: "unavailable", origin: "read" }],
    });
    expect(waiting?.finishedAt).toBeTypeOf("string");
    expect(waiting?.pages[0]).not.toHaveProperty("why");
    expect(waiting).not.toHaveProperty("transcript");
    expect(waiting).not.toHaveProperty("legacyTranscript");
    expect(done?.status).toBe("completed");
    expect(done?.pages.map((item) => [item.state, item.origin])).toEqual([
      ["available", "request"],
      ["available", "read"],
      ["unavailable", "read"],
      ["unavailable", "read"],
      ["revoked", "request"],
    ]);
    expect(done?.pages[0]?.text).toBe("Texto");
    expect(done?.pages[3]?.error).toMatch(/denied/);
    expect(done?.legacyTranscript).toEqual([
      { at: "2026-12-14T00:00:00.000Z", kind: "tool", text: "read_page m" },
    ]);
    expect(live?.status).toBe("interrupted");
    expect(live?.pending).toEqual([RESTART_PENDING]);
    expect(store.state.revocations).toEqual({ chief: ["https://r.example/"] });

    const onDisk = JSON.parse(await readFile(store.path, "utf8"));
    expect(onDisk.version).toBe(2);
    const reopened = new ResearchStore(root);
    await reopened.load();
    expect(reopened.state).toEqual(store.state);

    // The version 1 file is kept, byte for byte, in a backup written once.
    expect(store.backupPath).toBe(join(root, "research.v1.bak.json"));
    expect(await readFile(store.backupPath, "utf8")).toBe(v1File);
    await writeFile(join(root, "research.json"), v1File.replace("Texto", "Outro"));
    await new ResearchStore(root).load();
    expect(await readFile(store.backupPath, "utf8")).toBe(v1File);
  });

  it("rolls back a failed change and leaves no temporary files", async () => {
    const store = new ResearchStore(root);
    await store.load();
    await expect(
      store.update((state) => {
        state.runs.push(run("r1", "running"));
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(store.state.runs).toEqual([]);
    await store.update((state) => {
      state.revocations.chief = [];
    });
    expect((await readdir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });
});

function snapshot(messages: number, text = "x"): ConversationSnapshot {
  return {
    botId: "chief",
    threadId: "child-1",
    activeTurnId: null,
    revision: messages,
    messages: Array.from({ length: messages }, (_, index) => ({
      id: `m${index}`,
      author: "assistant" as const,
      text,
      createdAt: "2026-12-14T00:00:00.000Z",
      status: "completed" as const,
    })),
  };
}

describe("ResearchConversationStore", () => {
  it("saves the latest snapshot once after the debounce", async () => {
    const store = new ResearchConversationStore(root, { debounceMs: 20 });
    store.schedule("run-1", snapshot(1));
    store.schedule("run-1", snapshot(2));
    expect(await store.read("run-1")).toMatchObject({ revision: 2 });
    const path = store.pathFor("run-1");
    expect(path).toBe(join(root, "research", "run-1", "conversation.json"));
    const deadline = Date.now() + 5_000;
    for (;;) {
      const saved = await readFile(path, "utf8").catch(() => null);
      if (saved) {
        expect(JSON.parse(saved).revision).toBe(2);
        break;
      }
      if (Date.now() > deadline) throw new Error("not saved");
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(
      (await readdir(join(root, "research", "run-1"))).filter((n) => n.endsWith(".tmp")),
    ).toEqual([]);
  });

  it("writes at once on flush and bounds what it keeps", async () => {
    const store = new ResearchConversationStore(root, { debounceMs: 60_000 });
    store.schedule(
      "run-1",
      snapshot(MAX_CHILD_MESSAGES + 5, "y".repeat(MAX_CHILD_MESSAGE_TEXT + 10)),
    );
    await store.flush();
    const saved = JSON.parse(
      await readFile(store.pathFor("run-1"), "utf8"),
    ) as ConversationSnapshot;
    expect(saved.messages).toHaveLength(MAX_CHILD_MESSAGES);
    expect(saved.messages[0]?.id).toBe("m5");
    expect(saved.messages[0]?.text.length).toBe(MAX_CHILD_MESSAGE_TEXT + 1);
    expect(await new ResearchConversationStore(root).read("run-1")).toEqual(saved);
  });

  it("refuses unsafe run ids and reads nothing for unknown runs", async () => {
    const store = new ResearchConversationStore(root);
    expect(() => store.schedule("../x", snapshot(1))).toThrow(/Invalid research/);
    expect(await store.read("missing")).toBeNull();
    expect(await store.read("../x")).toBeNull();
  });
});
