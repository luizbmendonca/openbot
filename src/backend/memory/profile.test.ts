// @vitest-environment node
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type MemoryEventInput, markerKey, messageKey, toolCallKey } from "./events";
import {
  isRegistroSideFile,
  listRegistros,
  MEMORY_FOLDER,
  MEMORY_STATE_FILE,
  MEMORY_STATE_VERSION,
  memoryStats,
  REGISTRO_FILE,
  snapshotRegistro,
} from "./profile";
import { MemoryStore, MemoryUnavailableError, registroPath } from "./registro";

const NOON = Date.UTC(2026, 11, 19, 12);

let root: string;
let stores: MemoryStore[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-memory-profile-"));
  stores = [];
});

afterEach(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function openStore(userDataPath: string): MemoryStore {
  const store = new MemoryStore(userDataPath);
  stores.push(store);
  return store;
}

function said(index: number, text = `mensagem ${index} com a palavra peroba`): MemoryEventInput {
  return {
    key: messageKey(`m${index}`),
    at: NOON + index * 1_000,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
  };
}

async function listing(folder: string): Promise<string[]> {
  return (await readdir(folder)).sort();
}

/** A profile whose agent `chief` has `count` events, some of them not searchable. */
async function seeded(count: number): Promise<{ userData: string; store: MemoryStore }> {
  const userData = join(root, "profile");
  const store = openStore(userData);
  const registro = await store.registro("chief");
  await registro.appendMany(Array.from({ length: count - 2 }, (_, index) => said(index)));
  await registro.append({
    ...said(count, "Session started"),
    key: markerKey("session_started", "thread-1"),
    kind: "marker",
    actor: "bastion",
    visibility: "timeline",
  });
  await registro.append({
    ...said(count + 1, '{"query":"peroba"}'),
    key: toolCallKey("turn-1", "mem-1"),
    kind: "tool_call",
    actor: "agent",
    visibility: "trace",
  });
  return { userData, store };
}

/** Puts a snapshot where a restore would, alone, and opens it as an agent's registro. */
async function restored(snapshot: string, name: string) {
  const userData = join(root, name);
  const path = registroPath(userData, "chief");
  await mkdir(dirname(path), { recursive: true });
  await copyFile(snapshot, path);
  return { path, registro: await openStore(userData).registro("chief") };
}

/** Writes `user_version` straight into a closed database's header, as a newer build would. */
async function setUserVersion(path: string, version: number): Promise<void> {
  const handle = await open(path, "r+");
  try {
    const bytes = Buffer.alloc(4);
    bytes.writeInt32BE(version);
    await handle.write(bytes, 0, 4, 60);
  } finally {
    await handle.close();
  }
}

describe("profile names", () => {
  it("names what memory keeps in userData", async () => {
    expect(MEMORY_STATE_VERSION).toBe(1);
    expect(MEMORY_STATE_FILE).toBe("memory.json");
    expect(MEMORY_FOLDER).toBe("memory");
    expect(REGISTRO_FILE).toBe("registro.sqlite");
    for (const name of ["registro.sqlite-wal", "registro.sqlite-shm", "registro.sqlite-journal"]) {
      expect(isRegistroSideFile(name)).toBe(true);
    }
    for (const name of ["registro.sqlite", "memory.json", "other.sqlite-wal", "-wal"]) {
      expect(isRegistroSideFile(name)).toBe(false);
    }
    // The version file is what the profile's other version files are: JSON with a `version`.
    const { userData } = await seeded(3);
    expect(JSON.parse(await readFile(join(userData, MEMORY_STATE_FILE), "utf8"))).toEqual({
      version: MEMORY_STATE_VERSION,
    });
    expect(await listing(userData)).toEqual([MEMORY_FOLDER, MEMORY_STATE_FILE]);
  });
});

describe("snapshotRegistro", () => {
  for (const method of ["backup", "vacuum"] as const) {
    it(`copies an open registro with a pending log into one file (${method})`, async () => {
      const { userData, store } = await seeded(400);
      const source = registroPath(userData, "chief");
      const sourceFolder = dirname(source);
      // The events are still in the write-ahead log: the database file alone does not hold them.
      expect(await listing(sourceFolder)).toEqual([
        "registro.sqlite",
        "registro.sqlite-shm",
        "registro.sqlite-wal",
      ]);
      expect((await stat(`${source}-wal`)).size).toBeGreaterThan((await stat(source)).size);

      const destination = join(root, "staging", "chief", "registro.sqlite");
      const snapshot = await snapshotRegistro(source, destination, { method });
      expect(snapshot).toEqual({ events: 400, bytes: (await stat(destination)).size });
      // One file: no log, no partial copy.
      expect(await listing(dirname(destination))).toEqual(["registro.sqlite"]);
      const header = await readFile(destination);
      expect(header.toString("latin1", 0, 15)).toBe("SQLite format 3");
      // Rollback-journal format: reading it alone creates no side file.
      expect([header[18], header[19]]).toEqual([1, 1]);
      expect(header.readInt32BE(60)).toBe(MEMORY_STATE_VERSION);
      if (process.platform !== "win32") {
        expect((await stat(destination)).mode & 0o777).toBe(0o600);
      }

      // The source was only read, and the store goes on writing.
      expect(await listing(sourceFolder)).toEqual([
        "registro.sqlite",
        "registro.sqlite-shm",
        "registro.sqlite-wal",
      ]);
      const live = await store.registro("chief");
      await live.append(said(9_999, "escrito depois da cópia"));
      expect(await live.events()).toHaveLength(401);

      // Alone, where a restore would put it, the copy opens with every event and can be searched.
      const copy = await restored(destination, `restored-${method}`);
      const events = await copy.registro.events();
      expect(events).toHaveLength(400);
      expect(events.map((event) => event.text)).toEqual(
        (await live.events()).slice(0, 400).map((event) => event.text),
      );
      expect((await copy.registro.search({ query: "peroba" })).total).toBe(398);
      expect((await copy.registro.search({ query: "depois" })).total).toBe(0);
      expect((await copy.registro.timeline({ limit: 80 }))?.remaining).toBe(399 - 80);
      expect(await copy.registro.events({ visibility: ["trace"] })).toHaveLength(1);
      await copy.registro.append(said(10_000, "a cópia aceita novos eventos"));
      expect((await copy.registro.search({ query: "aceita" })).total).toBe(1);
    });

    it(`copies a closed registro without leaving anything beside it (${method})`, async () => {
      const { userData, store } = await seeded(50);
      await store.close();
      const source = registroPath(userData, "chief");
      const bytes = await readFile(source);
      const destination = join(root, "copy.sqlite");
      expect(await snapshotRegistro(source, destination, { method })).toMatchObject({ events: 50 });
      expect(await listing(dirname(source))).toEqual(["registro.sqlite"]);
      expect((await readFile(source)).equals(bytes)).toBe(true);
      expect(
        await (await restored(destination, `closed-${method}`)).registro.events(),
      ).toHaveLength(50);
    });
  }

  it("is consistent while the store keeps writing", async () => {
    const { userData, store } = await seeded(200);
    const live = await store.registro("chief");
    const destination = join(root, "busy.sqlite");
    const copying = snapshotRegistro(registroPath(userData, "chief"), destination);
    for (let index = 1_000; index < 1_200; index += 1) {
      await live.append(said(index));
      // Lets the copy run between the writes.
      if (index % 5 === 0) await new Promise((resolve) => setImmediate(resolve));
    }
    const snapshot = await copying;
    expect(snapshot.events).toBeGreaterThanOrEqual(200);
    expect(snapshot.events).toBeLessThanOrEqual(400);
    // Whatever instant the copy was taken at, its index agrees with its events.
    const copy = (await restored(destination, "busy")).registro;
    const events = await copy.events();
    expect(events).toHaveLength(snapshot.events);
    expect((await copy.search({ query: "peroba" })).total).toBe(snapshot.events - 2);
    expect(await live.events()).toHaveLength(400);
  });

  it("replaces an older copy and leaves nothing behind when it fails", async () => {
    const { userData } = await seeded(10);
    const source = registroPath(userData, "chief");
    const staging = join(root, "staging");
    const destination = join(staging, "registro.sqlite");
    await mkdir(staging);
    await writeFile(destination, "an older copy");
    expect(await snapshotRegistro(source, destination)).toMatchObject({ events: 10 });
    expect(await listing(staging)).toEqual(["registro.sqlite"]);
    const good = await readFile(destination);

    // Not a database: refused, and the copy already there stays.
    const garbage = join(root, "garbage.sqlite");
    await writeFile(garbage, "not a database at all, only some text ".repeat(10));
    await expect(snapshotRegistro(garbage, destination)).rejects.toMatchObject({
      name: "MemoryUnavailableError",
      code: "not_a_database",
    });
    // Another program's database is not a registro.
    const foreign = join(root, "empty.sqlite");
    await writeFile(foreign, "");
    await expect(snapshotRegistro(foreign, destination)).rejects.toBeInstanceOf(
      MemoryUnavailableError,
    );
    for (const missing of [join(root, "absent.sqlite"), root]) {
      await expect(snapshotRegistro(missing, destination)).rejects.toMatchObject({
        code: "cannot_open",
      });
    }
    expect(await listing(staging)).toEqual(["registro.sqlite"]);
    expect((await readFile(destination)).equals(good)).toBe(true);
    expect(await readFile(garbage, "utf8")).toBe(
      "not a database at all, only some text ".repeat(10),
    );
    expect(await listing(root)).toEqual(["empty.sqlite", "garbage.sqlite", "profile", "staging"]);
    expect((await stat(foreign)).size).toBe(0);
  });
});

describe("memoryStats", () => {
  it("counts nothing where there is no memory", async () => {
    expect(await memoryStats(root)).toEqual({ agents: 0, events: 0, bytes: 0, unreadable: 0 });
    expect(await listRegistros(root)).toEqual([]);
    expect(await listing(root)).toEqual([]);
  });

  it("returns numbers only, for open and closed registros alike", async () => {
    const { userData, store } = await seeded(12);
    const scout = await store.registro("scout");
    await scout.appendMany([said(1, "segredo do scout"), said(2), said(3)]);
    await store.close();
    // chief is open again, with its last write still in the log; scout stays closed.
    const chief = await store.registro("chief");
    await chief.append(said(500, "texto privado que não pode aparecer"));
    const before = {
      chief: await listing(dirname(registroPath(userData, "chief"))),
      scout: await listing(dirname(registroPath(userData, "scout"))),
      scoutBytes: await readFile(registroPath(userData, "scout")),
    };
    expect(before.scout).toEqual(["registro.sqlite"]);

    const stats = await memoryStats(userData);
    expect(Object.keys(stats).sort()).toEqual(["agents", "bytes", "events", "unreadable"]);
    for (const value of Object.values(stats)) expect(value).toBeTypeOf("number");
    expect(stats).toMatchObject({ agents: 2, events: 16, unreadable: 0 });
    const files = await listRegistros(userData);
    expect(files.map((file) => file.botId)).toEqual(["chief", "scout"]);
    expect(files[0]?.path).toBe(registroPath(userData, "chief"));
    expect(stats.bytes).toBe(files.reduce((sum, file) => sum + file.bytes, 0));
    expect(files[1]?.bytes).toBe(before.scoutBytes.length);
    expect(files[0]?.bytes).toBeGreaterThan((await stat(registroPath(userData, "chief"))).size);
    // No id, name, text or path.
    const exported = JSON.stringify(stats);
    for (const secret of ["chief", "scout", "segredo", "privado", userData, "registro"]) {
      expect(exported).not.toContain(secret);
    }

    // Reading changed nothing, and left nothing beside the closed registro.
    expect(await listing(dirname(registroPath(userData, "chief")))).toEqual(before.chief);
    expect(await listing(dirname(registroPath(userData, "scout")))).toEqual(before.scout);
    expect((await readFile(registroPath(userData, "scout"))).equals(before.scoutBytes)).toBe(true);
    expect(await chief.events()).toHaveLength(13);
  });

  it("counts what it cannot read and still answers", async () => {
    const { userData, store } = await seeded(5);
    await (await store.registro("future")).append(said(1));
    await store.close();
    await setUserVersion(registroPath(userData, "future"), 2);
    const memory = join(userData, MEMORY_FOLDER);
    await mkdir(join(memory, "broken"));
    await writeFile(join(memory, "broken", REGISTRO_FILE), "this is not a database ".repeat(20));
    // Neither an agent's registro: a folder without one, a stray file, a name no agent has.
    await mkdir(join(memory, "no-registro"));
    await writeFile(join(memory, ".DS_Store"), "x");
    await mkdir(join(memory, "Not An Agent"));
    await writeFile(join(memory, "Not An Agent", REGISTRO_FILE), "x");
    const before = await readFile(join(memory, "broken", REGISTRO_FILE));
    const future = await readFile(registroPath(userData, "future"));

    const stats = await memoryStats(userData);
    expect(stats).toMatchObject({ agents: 3, events: 5, unreadable: 2 });
    expect((await listRegistros(userData)).map((file) => file.botId)).toEqual([
      "broken",
      "chief",
      "future",
    ]);
    expect((await readFile(join(memory, "broken", REGISTRO_FILE))).equals(before)).toBe(true);
    expect((await readFile(registroPath(userData, "future"))).equals(future)).toBe(true);
    expect(await listing(join(memory, "broken"))).toEqual([REGISTRO_FILE]);
    expect(await listing(join(memory, "future"))).toEqual([REGISTRO_FILE]);

    // The memory folder itself cannot be listed: one thing unreadable, no error.
    const odd = join(root, "odd");
    await mkdir(odd);
    await writeFile(join(odd, MEMORY_FOLDER), "a file where the folder should be");
    expect(await memoryStats(odd)).toEqual({ agents: 0, events: 0, bytes: 0, unreadable: 1 });
    await expect(listRegistros(odd)).rejects.toBeInstanceOf(MemoryUnavailableError);
  });
});
