// @vitest-environment node
import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type MemoryEventInput, markerKey, messageKey, toolCallKey } from "./events";
import {
  isRegistroAlias,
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

type Backup = typeof import("node:sqlite").backup;

/**
 * What stands in the place of this Node's backup() while a test says so: a function, or `none`
 * for a Node that has no backup(). `looked` counts how often the module under test asked for it.
 */
const replaced = vi.hoisted(() => ({
  backup: undefined as Backup | "none" | undefined,
  looked: 0,
}));

vi.mock("node:sqlite", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:sqlite")>();
  return {
    ...original,
    // Read each time it is used: with nothing in its place, this Node's own backup().
    get backup() {
      replaced.looked += 1;
      if (replaced.backup === "none") return undefined;
      return replaced.backup ?? original.backup;
    },
  };
});

/** Runs `work` on a Node whose backup() is `fake`, or one that has none. */
async function withBackup<T>(fake: Backup | "none", work: () => Promise<T>): Promise<T> {
  replaced.backup = fake;
  replaced.looked = 0;
  try {
    return await work();
  } finally {
    replaced.backup = undefined;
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

  it("knows a side file, and the registro itself, under any spelling a file system reads", () => {
    for (const name of [
      "registro.sqlite-WAL",
      "registro.sqlite-Shm",
      "registro.sqlite-JOURNAL",
      "REGISTRO.SQLITE-WAL",
      // Windows drops what ends these names, and reads the last one as a part of the log itself.
      "registro.sqlite-wal.",
      "registro.sqlite-wal ",
      "registro.sqlite-shm. .",
      "registro.sqlite-wal::$DATA",
      // Letters a file system folds onto plain ones.
      "reg\u0131stro.sqlite-wal",
      "regi\u017ftro.\u017fqlite-\u017fhm",
    ]) {
      expect(isRegistroSideFile(name), name).toBe(true);
      expect(isRegistroAlias(name), name).toBe(false);
    }
    for (const name of [
      "REGISTRO.SQLITE",
      "Registro.Sqlite",
      "registro.sqlite.",
      "registro.sqlite ",
      "registro.sqlite::$DATA",
    ]) {
      expect(isRegistroAlias(name), name).toBe(true);
      expect(isRegistroSideFile(name), name).toBe(false);
    }
    // The registro's own name is no other spelling of itself, and other names are neither.
    for (const name of [
      "registro.sqlite",
      "registro.sqlite-wal2",
      "registro.sqlite.bak",
      "other.sqlite-WAL",
      "x-registro.sqlite",
    ]) {
      expect(isRegistroAlias(name), name).toBe(false);
      expect(isRegistroSideFile(name), name).toBe(false);
    }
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
    const foreign = join(root, "foreign.sqlite");
    const other = new DatabaseSync(foreign);
    other.exec("CREATE TABLE notes (body TEXT); INSERT INTO notes VALUES ('de outro programa')");
    other.close();
    const foreignBytes = await readFile(foreign);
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
    expect(await listing(root)).toEqual(["foreign.sqlite", "garbage.sqlite", "profile", "staging"]);
    expect((await readFile(foreign)).equals(foreignBytes)).toBe(true);
  });

  it("copies a registro file with nothing in it as an empty record", async () => {
    // What the store leaves when it stops between making an agent's file and writing to it.
    const userData = join(root, "profile");
    const source = registroPath(userData, "scout");
    await mkdir(dirname(source), { recursive: true });
    await writeFile(source, "");
    const staging = join(root, "staging");
    const destination = join(staging, "registro.sqlite");
    await mkdir(staging);
    await writeFile(destination, "an older copy");

    for (const method of ["backup", "vacuum"] as const) {
      expect(await snapshotRegistro(source, destination, { method })).toEqual({
        events: 0,
        bytes: 0,
      });
      // One file, empty and private; the source was not written to and has nothing beside it.
      expect(await listing(staging)).toEqual(["registro.sqlite"]);
      expect((await stat(destination)).size).toBe(0);
      if (process.platform !== "win32") {
        expect((await stat(destination)).mode & 0o777).toBe(0o600);
      }
      expect(await listing(dirname(source))).toEqual(["registro.sqlite"]);
      expect((await stat(source)).size).toBe(0);
    }
    // The store reads the copy as it reads the original: a record with no event, which grows.
    const copy = await restored(destination, "empty-copy");
    expect(await copy.registro.events()).toEqual([]);
    await copy.registro.append(said(1));
    expect((await copy.registro.search({ query: "peroba" })).total).toBe(1);
    // In the counts it is a record that could be read, with no event.
    expect(await memoryStats(userData)).toEqual({
      agents: 1,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 0,
    });
    expect((await listRegistros(userData)).map((file) => file.botId)).toEqual(["scout"]);
    expect((await stat(source)).size).toBe(0);
  });
});

describe("snapshotRegistro where backup() cannot be used", () => {
  /** The error Node throws for an argument it does not take, as the macOS 26 CI reported it. */
  function refused(code: string): Error {
    return Object.assign(
      new RangeError('The "options.rate" argument must be a positive integer.'),
      { code },
    );
  }

  async function expectWholeCopy(destination: string, events: number, name: string) {
    // One file: no log, no partial copy.
    expect(await listing(dirname(destination))).toEqual(["registro.sqlite"]);
    const header = await readFile(destination);
    expect(header.toString("latin1", 0, 15)).toBe("SQLite format 3");
    expect([header[18], header[19]]).toEqual([1, 1]);
    expect(header.readInt32BE(60)).toBe(MEMORY_STATE_VERSION);
    // Alone, where a restore would put it, it opens with every event and can be searched.
    const copy = await restored(destination, name);
    expect(await copy.registro.events()).toHaveLength(events);
    expect((await copy.registro.search({ query: "peroba" })).total).toBe(events - 2);
    expect(await copy.registro.events({ visibility: ["trace"] })).toHaveLength(1);
  }

  for (const [code, how] of [
    ["ERR_OUT_OF_RANGE", "throws"],
    ["ERR_INVALID_ARG_TYPE", "throws"],
    ["ERR_INVALID_ARG_VALUE", "rejects"],
  ] as const) {
    it(`copies another way when backup() refuses its arguments (${code})`, async () => {
      const { userData, store } = await seeded(300);
      const source = registroPath(userData, "chief");
      // The events are still in the write-ahead log.
      expect((await stat(`${source}-wal`)).size).toBeGreaterThan((await stat(source)).size);
      const destination = join(root, "staging", "chief", "registro.sqlite");
      const asked: unknown[][] = [];
      const refusing: Backup = (...given) => {
        asked.push(given);
        if (how === "rejects") return Promise.reject(refused(code));
        throw refused(code);
      };

      const snapshot = await withBackup(refusing, () => snapshotRegistro(source, destination));
      // backup() was asked first, once, for every page in one step: never -1, which it refused.
      expect(asked).toHaveLength(1);
      expect(dirname(String(asked[0]?.[1]))).toBe(dirname(destination));
      expect(asked[0]?.[2]).toEqual({ rate: 2_147_483_647 });
      // The copy is complete all the same.
      expect(snapshot).toEqual({ events: 300, bytes: (await stat(destination)).size });
      await expectWholeCopy(destination, 300, `refused-${code}`);
      // The source was only read, and the store goes on writing.
      expect(await listing(dirname(source))).toEqual([
        "registro.sqlite",
        "registro.sqlite-shm",
        "registro.sqlite-wal",
      ]);
      const live = await store.registro("chief");
      await live.append(said(9_999, "escrito depois da cópia"));
      expect(await live.events()).toHaveLength(301);
    });
  }

  it("copies another way on a Node that has no backup()", async () => {
    const { userData } = await seeded(120);
    const source = registroPath(userData, "chief");
    const destination = join(root, "staging", "chief", "registro.sqlite");
    const snapshot = await withBackup("none", () => snapshotRegistro(source, destination));
    // The module looked for backup() and found none: the copy was made without it.
    expect(replaced.looked).toBeGreaterThan(0);
    expect(snapshot).toEqual({ events: 120, bytes: (await stat(destination)).size });
    await expectWholeCopy(destination, 120, "no-backup");
  });

  it("does not try another way when the copy fails for any other reason", async () => {
    const { userData } = await seeded(20);
    const source = registroPath(userData, "chief");
    const staging = join(root, "staging");
    const destination = join(staging, "registro.sqlite");
    for (const [failure, code] of [
      // The source cannot be read: SQLite found it damaged while copying.
      [
        Object.assign(new Error("database disk image is malformed"), {
          code: "ERR_SQLITE_ERROR",
          errcode: 11,
        }),
        "corrupt",
      ],
      [
        Object.assign(new Error("disk I/O error"), { code: "ERR_SQLITE_ERROR", errcode: 10 }),
        "cannot_open",
      ],
      [new Error("anything else"), "cannot_open"],
    ] as const) {
      let asked = 0;
      const failing: Backup = () => {
        asked += 1;
        return Promise.reject(failure);
      };
      await expect(
        withBackup(failing, () => snapshotRegistro(source, destination)),
      ).rejects.toMatchObject({ name: "MemoryUnavailableError", code });
      expect(asked).toBe(1);
      // No copy made another way, and nothing left behind.
      expect(await listing(staging)).toEqual([]);
    }
    // Not a registro: refused before backup() is asked at all.
    const garbage = join(root, "garbage.sqlite");
    await writeFile(garbage, "not a database at all, only some text ".repeat(10));
    let asked = 0;
    const counting: Backup = () => {
      asked += 1;
      return Promise.resolve(0);
    };
    await expect(
      withBackup(counting, () => snapshotRegistro(garbage, destination)),
    ).rejects.toMatchObject({ code: "not_a_database" });
    expect(asked).toBe(0);
    expect(await listing(staging)).toEqual([]);
    // With this Node's own backup() back in place, the same source is copied.
    expect(await snapshotRegistro(source, destination)).toMatchObject({ events: 20 });
  });
});

describe("a registro left with its log", () => {
  it("is counted and copied through the log, and both stay as a crash left them", async () => {
    const { userData, store } = await seeded(300);
    const live = registroPath(userData, "chief");
    // What a crash leaves: the database, its last writes still in the log, and nobody using it.
    const crashedData = join(root, "crashed");
    const crashed = registroPath(crashedData, "chief");
    await mkdir(dirname(crashed), { recursive: true });
    for (const suffix of ["", "-wal", "-shm"]) {
      await copyFile(`${live}${suffix}`, `${crashed}${suffix}`);
    }
    await store.close();
    const left = { main: await readFile(crashed), log: await readFile(`${crashed}-wal`) };
    expect(left.log.length).toBeGreaterThan(left.main.length);
    const expectAsLeft = async () => {
      expect(await listing(dirname(crashed))).toEqual([
        "registro.sqlite",
        "registro.sqlite-shm",
        "registro.sqlite-wal",
      ]);
      expect((await readFile(crashed)).equals(left.main)).toBe(true);
      expect((await readFile(`${crashed}-wal`)).equals(left.log)).toBe(true);
    };

    // The events are in the log: a reader that may write would move them into the file here.
    expect(await memoryStats(crashedData)).toMatchObject({ agents: 1, events: 300, unreadable: 0 });
    await expectAsLeft();
    for (const method of ["backup", "vacuum"] as const) {
      const destination = join(root, `after-crash-${method}.sqlite`);
      expect(await snapshotRegistro(crashed, destination, { method })).toMatchObject({
        events: 300,
      });
      await expectAsLeft();
      const copy = await restored(destination, `after-crash-${method}`);
      expect(await copy.registro.events()).toHaveLength(300);
    }
    // The next start reads the log into the record.
    expect(await (await openStore(crashedData).registro("chief")).events()).toHaveLength(300);
  });
});

describe("memoryStats", () => {
  it("counts nothing where there is no memory", async () => {
    expect(await memoryStats(root)).toEqual({
      agents: 0,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 0,
    });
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
    expect(Object.keys(stats).sort()).toEqual(["agents", "bytes", "events", "notes", "unreadable"]);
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

  it("counts notes, and none in a record that has no notebook or one it cannot read", async () => {
    const { userData, store } = await seeded(5);
    const chief = await store.registro("chief");
    const scout = await store.registro("scout");
    await scout.append(said(1));
    for (const [registro, key] of [
      [chief, "a"],
      [chief, "b"],
      [scout, "a"],
    ] as const) {
      await registro.changeNotes(() => ({
        value: null,
        writes: [
          {
            type: "create",
            key,
            kind: "fact",
            text: "nota privada",
            basis: "person",
            origin: "agent",
            validFrom: null,
            validUntil: null,
            due: null,
            knownAt: NOON,
            turnId: null,
            runId: null,
            sources: [{ role: "statement", eventId: 1, quote: "mensagem" }],
            replaces: [],
          },
        ],
      }));
    }
    expect(await memoryStats(userData)).toMatchObject({ events: 6, notes: 3, unreadable: 0 });
    await store.close();
    const db = new DatabaseSync(registroPath(userData, "scout"));
    db.exec("DROP TABLE notes");
    db.close();
    expect(await memoryStats(userData)).toMatchObject({ events: 6, notes: 2, unreadable: 0 });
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
    expect(await memoryStats(odd)).toEqual({
      agents: 0,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 1,
    });
    await expect(listRegistros(odd)).rejects.toBeInstanceOf(MemoryUnavailableError);
  });

  it("counts as unreadable what is not a file in a folder, and follows no link", async () => {
    const { userData, store } = await seeded(5);
    await store.close();
    const memory = join(userData, MEMORY_FOLDER);
    // A registro outside the profile, with events of its own.
    const outside = join(root, "outside");
    const elsewhere = openStore(outside);
    await (await elsewhere.registro("target")).appendMany([said(1), said(2), said(3)]);
    await elsewhere.close();
    const target = registroPath(outside, "target");
    const targetBytes = await readFile(target);

    // Where an agent's registro should be: a link to a registro, a link to a text file, a link
    // to nothing, a folder.
    await writeFile(join(root, "note.txt"), "alvo");
    const places: [string, string][] = [
      ["linked", target],
      ["linked-text", join(root, "note.txt")],
      ["dangling", join(root, "nowhere.sqlite")],
    ];
    for (const [agent, to] of places) {
      await mkdir(join(memory, agent));
      await symlink(to, join(memory, agent, REGISTRO_FILE));
    }
    await mkdir(join(memory, "folder", REGISTRO_FILE), { recursive: true });
    // Where an agent's folder should be: a file, which nothing can enter, and a link to a folder
    // that holds a registro.
    await writeFile(join(memory, "file"), "not a folder");
    await symlink(dirname(target), join(memory, "linked-folder"), "dir");

    const stats = await memoryStats(userData);
    expect(stats).toEqual({
      agents: 7,
      // Only the one registro that is a file in the profile: nothing behind a link is read.
      events: 5,
      notes: 0,
      bytes: (await stat(registroPath(userData, "chief"))).size,
      unreadable: 6,
    });
    // Nothing was opened behind a link: the registro there is as it was, alone in its folder.
    expect((await readFile(target)).equals(targetBytes)).toBe(true);
    expect(await listing(dirname(target))).toEqual([REGISTRO_FILE]);
    for (const [agent, to] of places) {
      expect(await readlink(join(memory, agent, REGISTRO_FILE))).toBe(to);
      expect(await listing(join(memory, agent))).toEqual([REGISTRO_FILE]);
    }
    expect(await listing(join(memory, "folder", REGISTRO_FILE))).toEqual([]);
    expect(await readFile(join(memory, "file"), "utf8")).toBe("not a folder");

    // A link where the memory folder should be is not followed either.
    const linked = join(root, "linked-profile");
    await mkdir(linked);
    await symlink(memory, join(linked, MEMORY_FOLDER), "dir");
    expect(await memoryStats(linked)).toEqual({
      agents: 0,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 1,
    });
  });

  it.skipIf(process.platform === "win32")(
    "counts a pipe where a registro should be, without opening it",
    async () => {
      const { userData, store } = await seeded(5);
      await store.close();
      const pipe = join(userData, MEMORY_FOLDER, "piped", REGISTRO_FILE);
      await mkdir(dirname(pipe));
      execFileSync("mkfifo", [pipe]);
      // Opening a pipe nobody writes to waits for ever: this call would never return.
      expect(await memoryStats(userData)).toMatchObject({ agents: 2, events: 5, unreadable: 1 });
      expect((await listRegistros(userData)).map((file) => file.botId)).toEqual(["chief"]);
    },
  );

  // Whoever runs as root enters any folder: there this test has nothing to show.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "counts a registro in a folder that cannot be entered",
    async () => {
      const { userData, store } = await seeded(5);
      await (await store.registro("locked")).append(said(1));
      await store.close();
      const memory = join(userData, MEMORY_FOLDER);
      const folder = join(memory, "locked");
      await chmod(folder, 0o000);
      try {
        // There may be a registro in it: one agent more, and one thing that could not be read.
        expect(await memoryStats(userData)).toMatchObject({ agents: 2, events: 5, unreadable: 1 });
      } finally {
        await chmod(folder, 0o700);
      }
      // The memory folder itself: nothing can be counted but that.
      await chmod(memory, 0o000);
      try {
        expect(await memoryStats(userData)).toEqual({
          agents: 0,
          events: 0,
          notes: 0,
          bytes: 0,
          unreadable: 1,
        });
      } finally {
        await chmod(memory, 0o700);
      }
      expect(await memoryStats(userData)).toMatchObject({ agents: 2, events: 6, unreadable: 0 });
    },
  );
});
