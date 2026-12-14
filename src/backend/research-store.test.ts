// @vitest-environment node
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResearchRun } from "../shared/research";
import { RESTART_PENDING, ResearchStore } from "./research-store";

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
        state: "authorized",
        via: "approval",
        text: "Preço: R$ 10",
        fetchedAt: "2026-12-14T00:00:00.000Z",
        capturePath: "/captures/a.png",
      },
    ],
    findings: [{ claim: "A custa 10", url: "https://a.example/", quote: "R$ 10", verified: true }],
    contradictions: [],
    pending: [],
    summary: "ok",
    transcript: [{ at: "2026-12-14T00:00:00.000Z", kind: "agent", text: "lendo" }],
    deliveredMessageId: status === "completed" ? "message-1" : null,
    createdAt: "2026-12-14T00:00:00.000Z",
  };
}

describe("ResearchStore", () => {
  it("starts empty when no file exists", async () => {
    const store = new ResearchStore(root);
    await store.load();
    expect(store.state).toEqual({ version: 1, runs: [], revocations: {} });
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

  it("marks running and awaiting runs interrupted on load, keeping their data", async () => {
    const store = new ResearchStore(root);
    await store.load();
    await store.update((state) => {
      state.runs.push(run("r1", "running"), run("r2", "awaiting_approval"), run("r3", "partial"));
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

  it("refuses to overwrite a corrupt file", async () => {
    await writeFile(join(root, "research.json"), JSON.stringify({ version: 2, runs: [] }));
    await expect(new ResearchStore(root).load()).rejects.toThrow(/refusing to overwrite/);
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
