// @vitest-environment node
import { access, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryEventInput } from "./events";
import { MemoryStore, registroPath } from "./registro";

/**
 * How the store takes a record away in one step, whatever the disk does, and how many records it
 * keeps open. The disk fails where these tests tell it to: they may run as root, whom no file mode
 * stops.
 */

const disk = vi.hoisted(() => ({
  rename: null as ((from: string, to: string) => void) | null,
  rm: null as ((path: string) => void) | null,
}));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      disk.rename?.(from, to);
      return fs.rename(from, to);
    },
    rm: async (path: string, options?: Parameters<typeof fs.rm>[1]) => {
      disk.rm?.(path);
      return fs.rm(path, options);
    },
  };
});

const failure = (code: string) => Object.assign(new Error(code), { code });

let root: string;
let store: MemoryStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-registro-store-"));
  store = new MemoryStore(root);
});

afterEach(async () => {
  disk.rename = null;
  disk.rm = null;
  vi.restoreAllMocks();
  await store.close();
  await rm(root, { recursive: true, force: true });
});

const event = (id: string): MemoryEventInput => ({
  key: `msg:${id}`,
  at: 1_000,
  kind: "message",
  actor: "person",
  visibility: "search",
  text: `Texto ${id}`,
});
const add = async (botId: string, id = "a") => (await store.registro(botId)).append(event(id));
const keys = async (botId: string) =>
  (await (await store.registro(botId)).events()).map(({ key }) => key);
const removedFolders = async (folder = root) =>
  (await readdir(folder)).filter((name) => name.startsWith("memory-removed-"));
const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

describe("removing a record", () => {
  it("leaves nothing, in the memory folder or beside it", async () => {
    await add("chief");
    await store.delete("chief");
    expect(await readdir(join(root, "memory"))).toEqual([]);
    expect(await removedFolders()).toEqual([]);
    expect(await keys("chief")).toEqual([]);
  });

  it("refuses with the record whole when the folder cannot leave", async () => {
    await add("chief");
    let tries = 0;
    disk.rename = () => {
      tries += 1;
      throw failure("EPERM");
    };
    const removed = vi.fn();
    disk.rm = removed;
    await expect(store.delete("chief")).rejects.toMatchObject({
      name: "MemoryUnavailableError",
      code: "io",
    });
    expect(tries).toBeGreaterThan(1);
    expect(removed).not.toHaveBeenCalled();
    expect(await keys("chief")).toEqual(["msg:a"]);
    disk.rename = null;
    await store.delete("chief");
    expect(await keys("chief")).toEqual([]);
  });

  it("goes on when files stay behind, and removes them at a later start", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await add("chief");
    await add("scout");
    disk.rm = () => {
      throw failure("EBUSY");
    };
    await store.delete("chief");
    // Gone for whoever looks into the memory folder: a backup, a count, a new agent of that id.
    expect(await readdir(join(root, "memory"))).toEqual(["scout"]);
    expect(await removedFolders()).toHaveLength(1);
    expect(JSON.stringify(warned.mock.calls)).not.toMatch(/chief|memory-removed/);
    await add("chief", "new");
    expect(await keys("chief")).toEqual(["msg:new"]);
    await store.removeLeftovers();
    expect(await removedFolders()).toHaveLength(1);

    disk.rm = null;
    await new MemoryStore(root).removeLeftovers();
    expect(await removedFolders()).toEqual([]);
    expect(await keys("chief")).toEqual(["msg:new"]);
    expect(await keys("scout")).toEqual(["msg:a"]);
  });

  it("has nothing to remove when the memory folder is not a folder or is not there", async () => {
    await store.delete("chief");
    await writeFile(join(root, "memory"), "not a folder");
    await store.delete("chief");
    await store.removeLeftovers();
    expect(await readdir(root)).toEqual(["memory"]);
  });

  it("removes a record behind a link to another disk", async () => {
    const other = join(root, "other-disk");
    await mkdir(join(other, "records"), { recursive: true });
    await symlink(join(other, "records"), join(root, "memory"));
    await add("chief");
    disk.rename = (from, to) => {
      if (from.includes("chief") && dirname(to) === root) throw failure("EXDEV");
    };
    disk.rm = (path) => {
      if (path.includes("memory-removed-")) throw failure("EBUSY");
    };
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await store.delete("chief");
    expect(await readdir(join(other, "records"))).toEqual([]);
    expect(await removedFolders(other)).toHaveLength(1);
    disk.rm = null;
    await store.removeLeftovers();
    expect(await removedFolders(other)).toEqual([]);
  });

  it("gives the record back when the removal is called off while the folder moves", async () => {
    await add("chief");
    const request = { wanted: true, gone: false };
    disk.rename = () => {
      request.wanted = false;
    };
    await expect(store.delete("chief", request)).rejects.toMatchObject({ code: "io" });
    expect(request.gone).toBe(false);
    expect(await keys("chief")).toEqual(["msg:a"]);
    expect(await removedFolders()).toEqual([]);
  });
});

describe("open records", () => {
  const ids = Array.from({ length: 12 }, (_, index) => `agent-${index}`);
  /** An open record has its write-ahead log beside it; closing the file removes the log. */
  const open = async () => {
    const found: string[] = [];
    for (const id of ids) if (await exists(`${registroPath(root, id)}-wal`)) found.push(id);
    return found;
  };

  it("keeps the most recently used ones open, and opens the others again on demand", async () => {
    store = new MemoryStore(root, { openRecords: 3 });
    const records = await Promise.all(ids.map((id) => store.registro(id)));
    for (const record of records) await record.append(event("a"));
    expect(await open()).toEqual(["agent-9", "agent-10", "agent-11"]);

    // One handed out long ago works as if it had stayed open, and is the same one.
    await records[0].append(event("b"));
    expect(await open()).toEqual(["agent-0", "agent-10", "agent-11"]);
    expect(await store.registro("agent-0")).toBe(records[0]);
    expect(await keys("agent-0")).toEqual(["msg:a", "msg:b"]);
    for (const id of ids.slice(1)) expect(await keys(id)).toEqual(["msg:a"]);

    await store.close();
    expect(await open()).toEqual([]);
    await expect(records[0].events()).rejects.toMatchObject({ code: "closed" });
  });

  it("never closes a record under what is using it", async () => {
    store = new MemoryStore(root, { openRecords: 1 });
    // Every record is used by several writers at once, each for longer than one operation.
    await Promise.all(
      ids.flatMap((id) =>
        ["x", "y"].map(async (writer) => {
          const record = await store.registro(id);
          for (let index = 0; index < 5; index += 1) {
            await record.appendMany([event(`${writer}${index}`), event(`${writer}${index}+`)]);
            await record.recorded();
          }
        }),
      ),
    );
    for (const id of ids) expect(await keys(id)).toHaveLength(20);
    expect(await open()).toHaveLength(1);
  });

  it("does not make an empty record of one whose file is gone when it opens again", async () => {
    store = new MemoryStore(root, { openRecords: 1 });
    const record = await store.registro("agent-0");
    await record.append(event("a"));
    await add("agent-1");
    await rm(dirname(registroPath(root, "agent-0")), { recursive: true });
    await expect(record.append(event("b"))).rejects.toMatchObject({ code: "cannot_open" });
    expect(await exists(registroPath(root, "agent-0"))).toBe(false);
  });
});
