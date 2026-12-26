// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MEMORY_FOLDER,
  type MemoryEventInput,
  MemoryStore,
  messageKey,
  REGISTRO_FILE,
  registroPath,
  toolResultKey,
} from "../backend/memory";
import { exportDiagnostics } from "./maintenance-service";

/** What the Electron app would answer: the profile folder, and the file picked in the dialog. */
const electron = vi.hoisted(() => ({
  userData: "",
  documents: "",
  destination: null as string | null,
}));

vi.mock("electron", () => ({
  app: {
    getPath: (name: string) => (name === "userData" ? electron.userData : electron.documents),
    getVersion: () => "0.5.0",
    isPackaged: false,
  },
  dialog: {
    showSaveDialog: async () =>
      electron.destination === null
        ? { canceled: true, filePath: "" }
        : { canceled: false, filePath: electron.destination },
  },
}));

const NOON = Date.UTC(2026, 11, 19, 12);
const PRIVATE_TEXTS = [
  "o cliente Fulano de Tal deve R$ 12.500",
  "protocolo 2026/001.234-5 do edital",
] as const;

let root: string;
let stores: MemoryStore[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-diagnostics-"));
  stores = [];
  electron.userData = join(root, "Application Support", "OpenBot");
  electron.documents = join(root, "Documents");
  electron.destination = join(electron.documents, "Bastion-diagnostics.json");
  await mkdir(electron.userData, { recursive: true });
  await mkdir(electron.documents, { recursive: true });
});

afterEach(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await rm(root, { recursive: true, force: true });
});

function openMemory(): MemoryStore {
  const store = new MemoryStore(electron.userData);
  stores.push(store);
  return store;
}

function said(index: number, text = `mensagem ${index}`): MemoryEventInput {
  return {
    key: messageKey(`m${index}`),
    at: NOON + index * 1_000,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
  };
}

/** The services the export reads, with two agents and nothing running. */
function context(): Parameters<typeof exportDiagnostics>[0] {
  return {
    parentWindow: null,
    service: {
      getStatus: () => ({
        phase: "ready",
        cliVersion: "1.2.3",
        auth: { kind: "chatgpt" },
        capabilities: {},
        fullAccess: true,
      }),
      listBots: () => [{ id: "chief" }, { id: "scout" }],
      listQueue: () => ({ paused: false, deliveries: [] }),
    },
    browser: { listTabs: () => [], getControlState: () => ({ sessions: [] }) },
    updater: {
      getStatus: () => ({
        phase: "idle",
        currentVersion: "0.5.0",
        availableVersion: null,
        progress: null,
        checkedAt: null,
      }),
    },
  } as unknown as Parameters<typeof exportDiagnostics>[0];
}

async function exported(): Promise<{ text: string; document: Record<string, unknown> }> {
  await expect(exportDiagnostics(context())).resolves.toEqual({ saved: true });
  const text = await readFile(electron.destination as string, "utf8");
  return { text, document: JSON.parse(text) as Record<string, unknown> };
}

/** chief is open with its last writes in the write-ahead log; scout was closed. */
async function seedMemory(): Promise<void> {
  const closed = openMemory();
  await (await closed.registro("scout")).appendMany([said(1), said(2), said(3)]);
  await closed.close();
  const chief = await openMemory().registro("chief");
  await chief.appendMany([
    ...Array.from({ length: 10 }, (_, index) => said(index)),
    said(100, PRIVATE_TEXTS[0]),
    {
      key: toolResultKey("turn-1", "call-1"),
      at: NOON + 200_000,
      kind: "tool_result",
      actor: "tool",
      visibility: "search",
      tool: "read_document",
      text: PRIVATE_TEXTS[1],
    },
  ]);
}

describe("exportDiagnostics", () => {
  it("adds agent memory as six numbers and nothing else", async () => {
    await seedMemory();
    const chiefFolder = dirname(registroPath(electron.userData, "chief"));
    const before = (await readdir(chiefFolder)).sort();

    const { text, document } = await exported();

    expect(document.memory).toEqual({
      agents: 2,
      events: 15,
      notes: 0,
      bytes: expect.any(Number),
      unreadable: 0,
      upkeepRunsToday: 0,
    });
    expect(Object.keys(document.memory as object)).toEqual([
      "agents",
      "events",
      "notes",
      "bytes",
      "unreadable",
      "upkeepRunsToday",
    ]);
    for (const value of Object.values(document.memory as object)) {
      expect(value).toBeTypeOf("number");
    }
    expect((document.memory as { bytes: number }).bytes).toBeGreaterThan(0);
    // The rest of the document is what it was.
    expect(Object.keys(document)).toEqual([
      "schemaVersion",
      "generatedAt",
      "application",
      "agent",
      "browser",
      "memory",
      "update",
      "privacy",
    ]);
    // No text and no path anywhere; no agent id or name in what memory adds.
    for (const secret of [...PRIVATE_TEXTS, "Fulano", "2026/001.234-5", root, REGISTRO_FILE]) {
      expect(text).not.toContain(secret);
    }
    expect(JSON.stringify(document.memory)).not.toMatch(/chief|scout/);
    // Counting changed nothing on disk.
    expect((await readdir(chiefFolder)).sort()).toEqual(before);
  });

  it("counts a registro it cannot read and still exports", async () => {
    await seedMemory();
    const broken = join(electron.userData, MEMORY_FOLDER, "broken", REGISTRO_FILE);
    await mkdir(dirname(broken));
    await writeFile(broken, "this is not a database ".repeat(20));

    const { document } = await exported();

    expect(document.memory).toEqual({
      agents: 3,
      events: 15,
      notes: 0,
      bytes: expect.any(Number),
      unreadable: 1,
      upkeepRunsToday: 0,
    });
    expect(await readFile(broken, "utf8")).toBe("this is not a database ".repeat(20));
    expect(await readdir(dirname(broken))).toEqual([REGISTRO_FILE]);
  });

  it("counts a standalone thread's record in `agents`, and an empty file as an empty record", async () => {
    await (await openMemory().registro("thread-1")).append(said(1));
    const empty = registroPath(electron.userData, "chief");
    await mkdir(dirname(empty), { recursive: true });
    await writeFile(empty, "");

    expect((await exported()).document.memory).toEqual({
      agents: 2,
      events: 1,
      notes: 0,
      bytes: expect.any(Number),
      unreadable: 0,
      upkeepRunsToday: 0,
    });
  });

  it("exports when the memory folder itself cannot be read, and when there is none", async () => {
    expect((await exported()).document.memory).toEqual({
      agents: 0,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 0,
      upkeepRunsToday: 0,
    });
    expect(await readdir(electron.userData)).toEqual([]);

    await writeFile(join(electron.userData, MEMORY_FOLDER), "a file where the folder should be");
    expect((await exported()).document.memory).toEqual({
      agents: 0,
      events: 0,
      notes: 0,
      bytes: 0,
      unreadable: 1,
      upkeepRunsToday: 0,
    });
  });

  it("writes nothing when the person cancels", async () => {
    await seedMemory();
    electron.destination = null;
    await expect(exportDiagnostics(context())).resolves.toEqual({ saved: false });
    expect(await readdir(electron.documents)).toEqual([]);
  });
});
