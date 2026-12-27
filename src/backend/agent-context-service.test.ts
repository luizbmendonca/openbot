// @vitest-environment node
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotSummary } from "../shared/ipc";
import { AgentContextService } from "./agent-context-service";
import { AgentContextStore } from "./agent-context-store";

let root: string;
let bots: BotSummary[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-context-service-"));
  bots = [
    conversation("lia"),
    conversation("thread-1", { kind: "thread", agentId: "lia" }),
    conversation("thread-2", { kind: "thread" }),
  ];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function conversation(id: string, extra: Partial<BotSummary> = {}): BotSummary {
  return { id, workspacePath: join(root, "home", id), ...extra } as BotSummary;
}

function bot(id: string): BotSummary {
  return bots.find((candidate) => candidate.id === id) as BotSummary;
}

async function open() {
  const store = new AgentContextStore(join(root, "user-data"));
  await store.load();
  const service = new AgentContextService(store, { conversations: () => bots });
  const changes: string[] = [];
  service.onChanged((ownerId) => changes.push(ownerId));
  return { store, service, changes };
}

describe("AgentContextService", () => {
  it("gives a thread its agent's notes, and its own once it follows none", async () => {
    const { service, changes } = await open();
    await service.addNote("lia", { title: "Agent", text: "Of Lia" });
    await service.addNote("thread-1", { title: "Own", text: "Of the thread" });
    expect(changes).toEqual(["lia", "thread-1"]);
    expect(await service.get("thread-1")).toMatchObject({
      conversationId: "thread-1",
      ownerId: "lia",
      notes: [{ title: "Agent" }],
      files: [],
    });
    expect(service.instructions(bot("thread-1"))).toContain("Of Lia");
    expect(service.instructions(bot("thread-1"))).not.toContain("Of the thread");
    // Never had any: the instructions stay as they were before this feature.
    expect(service.instructions(bot("thread-2"))).toBe("");

    // A dangling agent falls back to the thread itself, as its prompt does.
    bots = bots.filter((candidate) => candidate.id !== "lia");
    expect((await service.get("thread-1")).ownerId).toBe("thread-1");
    expect(service.instructions(bot("thread-1"))).toContain("Of the thread");
  });

  it("forgets a deleted owner, and refuses one that is gone", async () => {
    const { service, store } = await open();
    await service.addNote("lia", { title: "", text: "Of Lia" });
    await service.forgetOwner("lia");
    expect(store.owner("lia")).toBeUndefined();
    await expect(service.addNote("gone", { title: "", text: "x" })).rejects.toThrow("no longer");
    await expect(service.get("gone")).rejects.toThrow("no longer exists");
  });

  it("says why when its file is unreadable, and still lets an agent be deleted", async () => {
    const { store } = await open();
    await writeFile(join(root, "user-data", "agent-context.json"), "{");
    await expect(store.load()).rejects.toThrow();
    const service = new AgentContextService(store, { conversations: () => bots });
    await expect(service.get("lia")).rejects.toThrow("unreadable");
    expect(service.instructions(bot("lia"))).toBe("");
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await service.forgetOwner("lia");
    expect(errors).toHaveBeenCalled();
    errors.mockRestore();
  });
});
