// @vitest-environment node

import { access, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryStore, MemoryUnavailableError, registroPath } from "./memory";
import { waitFor } from "./testing/agent-service-fakes";
import { MemoryBench } from "./testing/memory-bench";

/**
 * The memory record of a standalone thread from its creation to its deletion, and what creating,
 * deleting and stopping do when a record is stuck or its folder cannot be used.
 */

let bench: MemoryBench;

beforeEach(async () => {
  bench = await MemoryBench.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await bench.close();
});

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
const folderOf = (botId: string) => dirname(registroPath(bench.userData, botId));
const texts = async (botId: string) =>
  (await bench.record(botId)).filter(({ kind }) => kind !== "marker").map(({ text }) => text);

describe.sequential("a standalone thread's record", () => {
  it("starts empty, whatever was left under its id", async () => {
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    const { store } = bastion;
    const create = store.createThread.bind(store);
    store.createThread = async () => {
      const bot = await create();
      const leftover = new MemoryStore(bench.userData);
      await (await leftover.registro(bot.id)).append({
        key: "msg:old",
        at: 1,
        kind: "message",
        actor: "person",
        visibility: "search",
        text: "De outra conversa",
      });
      await leftover.close();
      return bot;
    };
    const thread = await bastion.thread();
    expect(await exists(folderOf(thread))).toBe(false);
    await bastion.turn(thread, "Primeira", { answer: "Oi." });
    await bastion.agents.stop();
    expect(await texts(thread)).toEqual(["Primeira", "Oi."]);
  });

  it("goes with the thread, and only it", async () => {
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    const [kept, gone] = [await bastion.thread(), await bastion.thread()];
    await bastion.turn(kept, "Fica", { answer: "Sim." });
    await bastion.turn(gone, "Vai", { answer: "Certo." });
    await waitFor(async () => (await texts(gone)).length === 2);
    await bastion.agents.deleteThread(gone);
    await bastion.agents.stop();
    expect(await readdir(join(bench.userData, "memory"))).toEqual([kept]);
    expect(await readdir(bench.userData)).not.toContainEqual(expect.stringMatching(/removed/));
    expect(await texts(kept)).toEqual(["Fica", "Sim."]);
  });

  it("keeps the thread whole when it cannot be removed, and says whose it is", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    const thread = await bastion.thread();
    await bastion.turn(thread, "Vai", { answer: "Certo." });
    await waitFor(async () => (await texts(thread)).length === 2);
    vi.spyOn(MemoryStore.prototype, "delete").mockRejectedValueOnce(
      new MemoryUnavailableError("io"),
    );
    await expect(bastion.agents.deleteThread(thread)).rejects.toThrow(
      "The thread's memory record could not be removed. Try deleting it again.",
    );
    expect(bastion.agents.listBots().map(({ id }) => id)).toContain(thread);
    expect(await texts(thread)).toEqual(["Vai", "Certo."]);
    await bastion.agents.deleteThread(thread);
    expect(bastion.agents.listBots().map(({ id }) => id)).not.toContain(thread);
    expect(await exists(folderOf(thread))).toBe(false);
  });
});

describe.sequential("a memory that does not work", () => {
  it("does not keep an agent or a thread from being deleted when its folder is no folder", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await mkdir(bench.userData, { recursive: true });
    await writeFile(join(bench.userData, "memory"), "not a folder");
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    await bastion.agent("chief");
    const thread = await bastion.thread();
    await bastion.turn("chief", "Oi", { answer: "Oi." });
    await bastion.agents.deleteBot("chief");
    await bastion.agents.deleteThread(thread);
    const left = bastion.agents.listBots().map(({ id }) => id);
    expect(left).not.toContain("chief");
    expect(left).not.toContain(thread);
  });

  it("removes at a start what an earlier deletion left behind", async () => {
    const leftover = join(bench.userData, "memory-removed-1");
    await mkdir(leftover, { recursive: true });
    await writeFile(join(leftover, "registro.sqlite"), "left over");
    await bench.start(await bench.provider("codex"));
    await waitFor(async () => !(await exists(leftover)));
  });

  it("removes what a deletion found stuck at its end as soon as the record answers", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    const thread = await bastion.thread();
    let release = () => {};
    const stuck = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requests: { wanted: boolean }[] = [];
    vi.spyOn(MemoryStore.prototype, "delete").mockImplementation(async (_botId, request) => {
      if (request) requests.push(request);
      // The first removal goes through; the one after the thread is gone finds the record stuck.
      if (requests.length > 1) await stuck;
    });
    await bastion.agents.deleteThread(thread);
    release();
    expect(bastion.agents.listBots().map(({ id }) => id)).not.toContain(thread);
    // Nobody is left to delete it again, so the late removal is not called off.
    expect(requests.map(({ wanted }) => wanted)).toEqual([true, true]);
  }, 20_000);

  it("holds a deletion, a creation and a stop for five seconds at most when a record is stuck", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const codex = await bench.provider("codex");
    const bastion = await bench.start(codex);
    await bastion.agent("chief");
    const thread = await bastion.thread();
    const never = new Promise<never>(() => undefined);
    vi.spyOn(MemoryStore.prototype, "registro").mockReturnValue(never);
    vi.spyOn(MemoryStore.prototype, "delete").mockReturnValue(never);
    // The turns do not wait at all.
    await bastion.turn("chief", "Oi", { answer: "Oi." });
    await bastion.turn(thread, "Oi", { answer: "Oi." });
    const timed = async (work: Promise<unknown>) => {
      const started = performance.now();
      const outcome = await work.then(
        () => "done",
        (error: Error) => error.message,
      );
      expect(performance.now() - started).toBeLessThan(7_000);
      return outcome;
    };
    expect(
      await Promise.all([
        timed(bastion.agents.deleteBot("chief")),
        timed(bastion.agents.deleteThread(thread)),
        timed(bastion.agents.createBot()),
        timed(bastion.agents.createThread()),
      ]),
    ).toEqual([
      "The agent's memory record could not be removed. Try deleting it again.",
      "The thread's memory record could not be removed. Try deleting it again.",
      "done",
      "done",
    ]);
    expect(bastion.agents.listBots().map(({ id }) => id)).toEqual(
      expect.arrayContaining(["chief", thread]),
    );
    // Something is said again, so the stop too finds a record that is stuck.
    await bastion.turn("chief", "Ainda aí?", { answer: "Sim." });
    expect(await timed(bastion.agents.stop())).toBe("done");
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/chief|thread-/);
  }, 40_000);
});
