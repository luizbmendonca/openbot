// @vitest-environment node

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import {
  MemoryCommandInputError,
  type MemoryStrategyEngine,
  MemoryStrategyRegistry,
} from "./memory-strategies";
import { createSiestaStrategy } from "./siesta-strategy";
import { TaskMemory } from "./task-memory";
import { TaskMemoryIndex } from "./task-memory-index";

let root: string;
let memory: TaskMemory;
const target = { provider: "codex", destination: "codex", window: 32768, tools: true };
function msg(
  id: string,
  text: string,
  author: ConversationMessage["author"] = "user",
): ConversationMessage {
  return {
    id,
    text,
    author,
    source: author === "system" ? "system" : author,
    createdAt: new Date().toISOString(),
    status: "completed",
  };
}
function fixture(): MemoryStrategyEngine {
  return {
    id: "fixture",
    label: "Additional strategy",
    version: "2.3",
    requirements: [],
    operations: ["recall"],
    reads: ["own sources"],
    writes: ["notes"],
    prepare: vi.fn(async () => ({ text: "", sourceIds: [] })),
    capture: vi.fn(async () => {}),
    unavailable: (t) => (t.tools === false ? "Model tools unavailable" : undefined),
  };
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openbot-strategy-"));
});
afterEach(() => {
  memory?.close();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});
function db(id = "a") {
  return new DatabaseSync(join(root, "task-memory", id + ".sqlite"));
}
function open(...engines: MemoryStrategyEngine[]) {
  return new TaskMemory(root, new MemoryStrategyRegistry(engines));
}

it("migrates proven operator choices only and survives an interruption while committing a switch", async () => {
  mkdirSync(join(root, "task-memory"), { recursive: true });
  const old = new TaskMemory(root);
  await old.change("explicit", { action: "toggle", enabled: false }, null);
  await old.change("explicit", { action: "toggle", enabled: true }, null);
  await old.change("off", { action: "toggle", enabled: false }, null);
  old.close();
  const unknown = new TaskMemoryIndex(join(root, "task-memory", "unknown.sqlite"));
  unknown.set("enabled", "true");
  unknown.db.close();
  const bare = new TaskMemoryIndex(join(root, "task-memory", "bare.sqlite"));
  bare.set("enabled", true);
  bare.db.close();
  writeFileSync(
    join(root, "task-memory", "imported.json"),
    JSON.stringify({
      version: 1,
      enabled: true,
      entries: [],
      history: [],
      contextStart: 0,
      invalidThread: null,
      retiredSources: [],
    }),
  );
  memory = open();
  for (const id of ["bare", "off", "unknown", "new", "imported"])
    expect(memory.readStrategy(id).selected).toBe("native");
  expect(memory.readStrategy("explicit").effective).toBe("openbot");
  const sqlite = db("explicit");
  sqlite.exec(
    "CREATE TRIGGER fail_selection BEFORE INSERT ON settings WHEN new.key='strategyRevision' BEGIN SELECT RAISE(ABORT,'simulated interruption'); END;",
  );
  expect(() => memory.setStrategy("explicit", "native", "thread")).toThrow("interruption");
  sqlite.exec("DROP TRIGGER fail_selection");
  sqlite.close();
  memory.close();
  memory = open();
  expect(memory.readStrategy("explicit")).toMatchObject({
    selected: "openbot",
    effective: "openbot",
    revision: 1,
  });
  expect(memory.setStrategy("explicit", "native", "thread").revision).toBe(2);
  const rollback = new TaskMemory(root);
  expect((await rollback.inspect("explicit")).enabled).toBe(false);
  rollback.close();
});

it("keeps an unknown selection across versions, isolates engine data and never captures late replies into the next engine", async () => {
  const engine = fixture();
  engine.prepare = vi.fn(async (t) => ({
    text: t.source("origin") ?? "",
    sourceIds: t.source("origin") ? ["origin"] : [],
  }));
  memory = open(engine);
  expect(memory.readStrategy("a", target).effective).toBe("native");
  await memory.capture("a", msg("native", "O marcador é SILENCIO-91."), null);
  expect((await memory.turnContext("a", "q", 500, "Qual o marcador?")).text).toBe("");
  expect(engine.capture).not.toHaveBeenCalled();
  expect(engine.prepare).not.toHaveBeenCalled();
  memory.setStrategy("a", "fixture", null, target);
  memory.bindTurn("a", "origin", target);
  await memory.capture("a", msg("origin", "o primeiro dado"), null, undefined, target);
  expect(
    (await memory.turnContext("a", "q", 500, "qual?", false, false, undefined, true, target)).text,
  ).toBe("o primeiro dado");
  expect((await memory.turnContext("b", "q", 500, "qual?")).text).toBe("");
  expect(memory.readStrategy("a", { ...target, tools: false })).toMatchObject({
    selected: "fixture",
    effective: null,
  });
  expect(() => memory.bindTurn("a", "disabled", { ...target, tools: false })).toThrow(
    "tools unavailable",
  );
  memory.setStrategy("a", "openbot", null);
  await memory.capture(
    "a",
    msg("late", "Hipótese: REGISTRO-ANTERIOR", "assistant"),
    null,
    "origin",
  );
  const sqlite = db();
  expect(
    sqlite
      .prepare(
        "SELECT count(*) AS n FROM history_search WHERE history_search MATCH 'SILENCIO OR ANTERIOR'",
      )
      .get()?.n,
  ).toBe(0);
  expect(sqlite.prepare("SELECT count(*) AS n FROM entries").get()?.n).toBe(0);
  sqlite.close();
  memory.setStrategy("a", "fixture", null);
  memory.close();
  memory = open();
  expect(memory.readStrategy("a")).toMatchObject({ selected: "fixture", effective: null });
  await expect(memory.turnContext("a", "q", 512)).rejects.toThrow("does not have");
  memory.close();
  memory = open(engine);
  expect(memory.readStrategy("a").effective).toBe("fixture");
});

it("retires a paused ceiling without importing the native correction or marker into either engine", async () => {
  const engine = fixture();
  let visible: string | null | undefined;
  engine.prepare = async (t) => {
    visible = t.source("ceiling");
    return { text: visible ?? "", sourceIds: visible ? ["ceiling"] : [] };
  };
  memory = open(engine);
  for (const strategy of ["fixture", "openbot"]) {
    const id = strategy;
    memory.setStrategy(id, strategy, null);
    await memory.capture(id, msg("ceiling", "Defini o teto de R$ 50 mil."), "thread");
    memory.setStrategy(id, "native", "thread");
    await memory.capture(id, msg("new", "Reduzi o teto para R$ 35 mil."), "native-session");
    await memory.capture(id, msg("new-marker", "O marcador é TUCANO-91."), "native-session");
    memory.setStrategy(id, strategy, "native-session");
    const text = (await memory.turnContext(id, "q", 4096, "Qual o teto vigente?")).text;
    expect(text).not.toMatch(/50 mil|35 mil|TUCANO/u);
    expect((await memory.inspect(id)).entries).toHaveLength(0);
    expect((await memory.history(id)).find((m) => m.id === "new")?.text).toContain("35 mil");
    if (strategy === "fixture") expect(visible).toBe(null);
  }
});

it("retries a failed explicit save with its original source identity after restart", async () => {
  const engine = fixture();
  const captures: string[] = [];
  engine.capture = vi.fn(async (t) => {
    captures.push(t.messageId);
    if (captures.length === 1) throw Error("disk unavailable");
  });
  memory = open(engine);
  memory.setStrategy("a", "fixture", null);
  await expect(
    memory.capture("a", msg("origin", "Lembre que a proposta está pendente."), null),
  ).rejects.toThrow("pending");
  memory.close();
  memory = open(engine);
  await memory.retryPendingCaptures("a", null, target, () => undefined);
  await memory.retryPendingCaptures("a", null, target, () => undefined);
  expect(captures).toEqual(["origin", "origin"]);
  expect((await memory.history("a")).map((m) => m.id)).toEqual(["origin"]);
});

it("opens the first napped source after restarting and isolates another conversation", async () => {
  memory = open(createSiestaStrategy(root));
  const local = { ...target, window: 16384 };
  const operate = (chat: string, message: string, command: string, args: object) =>
    memory.executeStrategy(chat, message, command, args, local, 16384);
  const record = async (chat: string, sourceId: string, text: string) => {
    memory.bindTurn(chat, sourceId, local);
    await memory.capture(chat, msg(sourceId, text), null, undefined, local);
    return JSON.parse(
      await operate(chat, sourceId, "note", { sourceId, text, excerpt: text, tag: "observed" }),
    );
  };
  const first = "A placa Manacá precisa do pigmento amora.";
  const privateText = "O lote reservado é JOANINHA-732.";
  const privateId = "canhoto-terceiro";
  memory.setStrategy("terceiros", "siesta", null, local);
  await record("terceiros", privateId, privateText);
  memory.setStrategy("oficina", "siesta", null, local);
  let message = "placa-00";
  expect(await record("oficina", message, first)).toMatchObject({ id: 0, saved: true });
  for (let n = 1; n < 39; n++) {
    message = `placa-${String(n).padStart(2, "0")}`;
    await record("oficina", message, `A etiqueta da outra estante tem o número ${n}.`);
  }
  const inBook = (command: string, args: object) => operate("oficina", message, command, args);
  const proposal = JSON.parse(await inBook("nap", {}));
  expect(proposal).toMatchObject({
    block: "0-1",
    prompt: expect.stringContaining(first),
    token: expect.any(String),
  });
  const summary = "A oficina conferiu o estoque de pigmentos e as etiquetas.";
  expect(
    JSON.parse(await inBook("nap", { block: proposal.block, token: proposal.token, text: summary }))
      .saved,
  ).toBe(true);
  memory.close();
  memory = open(createSiestaStrategy(root));

  const hit = await inBook("recall", { query: "pigmento amora" });
  const block = await inBook("zoom", { block: proposal.block });
  expect(block).toContain(summary);
  for (const result of [hit, block]) {
    expect(result).toMatch(/#0 [^\n]*\[#placa-00\]/);
    expect(result).toContain(first);
    expect(result).not.toContain(privateText);
  }
  const sourceId = hit.match(/\[#([^\]]+)\]/)?.[1] ?? "";
  expect(await memory.referenceText("oficina", sourceId)).toBe(first);
  expect(await operate("terceiros", privateId, "recall", { query: "JOANINHA-732" })).toContain(
    privateText,
  );
  expect(await memory.referenceText("terceiros", privateId)).toBe(privateText);
  expect(await inBook("recall", { query: "JOANINHA-732" })).toBe("No match.");
  expect(await memory.referenceText("oficina", privateId)).toBeNull();
});

it("withdraws one expired assertion from a paused book and its descendants before resuming", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
  const engine = fixture();
  const withdrawn: string[] = [];
  engine.withdraw = (w) => {
    withdrawn.push(...w.sourceIds);
  };
  engine.prepare = async (t) => ({
    text: t.source("origin") ?? "",
    sourceIds: t.source("origin") ? ["origin"] : [],
  });
  memory = open(engine);
  memory.setStrategy("a", "fixture", null);
  await memory.capture(
    "a",
    msg("origin", "O teto é de R$ 8 mil. O marcador é JACUTINGA-91."),
    null,
  );
  await memory.capture("a", msg("policy", "Guarde o marcador por 2 segundos."), null);
  await memory.capture("a", msg("echo", "JACUTINGA-91", "assistant"), null, "origin");
  const guard = memory.guardTurn("a", target);
  vi.advanceTimersByTime(2500);
  expect(guard()).toBe(false);
  memory.setStrategy("a", "native", null);
  expect(await memory.referenceText("a", "origin")).toContain("8 mil");
  expect(await memory.referenceText("a", "origin")).not.toContain("JACUTINGA");
  expect(await memory.referenceText("a", "echo")).toBeNull();
  expect(withdrawn).toEqual(expect.arrayContaining(["origin", "echo"]));
  memory.close();
  memory = open(engine);
  memory.setStrategy("a", "fixture", null);
  const result = await memory.turnContext("a", "q", 4096);
  expect(result.text).toContain("8 mil");
  expect(result.text).not.toContain("JACUTINGA");
});

it("preserves the active turn when a revision command rejects its arguments before any write", async () => {
  const engine = fixture();
  engine.revisesContext = ["correct"];
  engine.execute = async () => {
    throw new MemoryCommandInputError("Invalid excerpt.");
  };
  memory = open(engine);
  await memory.setStrategy("a", engine.id, null, target);
  memory.bindTurn("a", "edit", target);
  const current = memory.guardTurn("a", target);
  await expect(memory.executeStrategy("a", "edit", "correct", {}, target, 512)).rejects.toThrow(
    "Invalid excerpt",
  );
  expect(current()).toBe(true);
});

it("retires an enriched session even when a book edit commits before its acknowledgement fails", async () => {
  const engine = fixture();
  engine.revisesContext = ["correct"];
  engine.execute = async () => {
    throw Error("lost acknowledgement");
  };
  memory = open(engine);
  memory.setStrategy("a", "fixture", null);
  memory.bindTurn("a", "edit", target);
  await memory.capture("a", msg("edit", "Corrija esta nota."), null, undefined, target);
  const original = memory.guardPolicy("a");
  await expect(memory.executeStrategy("a", "edit", "correct", {}, target, 512)).rejects.toThrow(
    "lost acknowledgement",
  );
  expect(original()).toBe(false);
  expect(await memory.staleThread("a", "old-thread")).toBe(true);
});

it.each(["openbot", "siesta"])(
  "supersedes a ceiling saved with 'Lembre que' in %s, including profiles from the previous pilot",
  async (engine) => {
    memory = open(createSiestaStrategy(root));
    for (const legacy of [false, true]) {
      const id = legacy ? "legacy" : "fresh";
      memory.setStrategy(id, engine, null, target);
      await memory.capture(id, msg("old", "Lembre que o teto do projeto Cedro é R$ 8.378."), null);
      await memory.capture(
        id,
        msg("independent", "Lembre que o animal da reserva é CANARIO-86."),
        null,
      );
      if (legacy) {
        const index = db(id);
        // Recreate the former classification before processing the native correction.
        index
          .prepare("UPDATE strategy_claims SET subject='Lembre que-old-0' WHERE source='old'")
          .run();
        index
          .prepare(
            "UPDATE entries SET subject='Lembre que-old-0',data=json_set(data,'$.subject','Lembre que-old-0','$.kind','observation') WHERE source='old'",
          )
          .run();
        index.close();
      }
      memory.setStrategy(id, "native", null);
      await memory.capture(id, msg("new", "Projeto Cedro: corrigi o teto para R$ 6.459."), null);
      if (legacy) {
        memory.close();
        const index = db(id);
        index.exec("DELETE FROM settings WHERE key='rememberedCeilingsV1'");
        index.close();
        memory = open(createSiestaStrategy(root));
      }
      memory.setStrategy(id, engine, null, target);
      const retained =
        engine === "openbot"
          ? JSON.stringify((await memory.inspect(id)).entries)
          : await memory.context(id, "", 8000);
      expect(retained).not.toMatch(/8\.378|6\.459/u);
      expect(retained).toContain("CANARIO-86");
      expect(await memory.referenceText(id, "new")).toContain("6.459");
      if (engine === "siesta")
        expect(readFileSync(join(root, "siesta.sqlite")).includes(Buffer.from("8.378"))).toBe(
          false,
        );
    }
  },
);

it("recognizes supported save requests even in an older book, without granting conditional or negated statements", async () => {
  memory = open(createSiestaStrategy(root));
  const id = "phrases";
  memory.setStrategy(id, "siesta", null, target);
  for (const [source, text] of [
    ["guarde", "Guarde que o teto do projeto Cedro é R$ 50 mil."],
    ["anote", "Anote que o teto do PROJETO Laranjal é R$ 63 mil."],
    ["capital", "GUARDE QUE O TETO DO PROJETO CEDRO BRANCO É DE R$ 75 MIL."],
    ["lembre", "Lembre-se de que o teto do projeto Jatobá é R$ 19 mil."],
    ["if", "Guarde que o teto do projeto Cedro é R$ 90 mil se a vistoria passar."],
    ["negative", "Lembre que não autorizei a compra."],
    ["buy", "Anote que aprovo a compra."],
    ["foreign", "[fornecedor] Guarde que o teto do projeto Cedro é R$ 73 mil."],
  ])
    await memory.capture(id, msg(source, text), null);
  const stored = db(id);
  const row = (source: string) =>
    stored
      .prepare("SELECT subject FROM strategy_claims WHERE source=? AND subject LIKE 'teto%'")
      .get(source);
  expect([row("guarde"), row("anote"), row("lembre")]).toEqual([
    { subject: "teto:cedro" },
    { subject: "teto:laranjal" },
    { subject: "teto:jatobá" },
  ]);
  expect(row("capital")).toEqual({ subject: "teto:cedro branco" });
  expect(row("if")).toBeUndefined();
  expect(row("foreign")).toBeUndefined();
  expect(
    stored
      .prepare(
        "SELECT count(*) AS n FROM strategy_claims WHERE subject LIKE 'compra%' AND source IN ('negative','buy')",
      )
      .get()?.n,
  ).toBe(0);
  // Older books captured "guarde" and "anote", while the old host had no ceiling record for them.
  stored.exec("DELETE FROM strategy_claims WHERE source IN ('guarde','anote','lembre')");
  stored.close();
  memory.setStrategy(id, "native", null);
  await memory.capture(id, msg("new", "Projeto Cedro: corrigi o teto para R$ 35 mil."), null);
  memory.close();
  const old = db(id);
  old.exec("DELETE FROM settings WHERE key='rememberedCeilingsV1'");
  old.close();
  memory = open(createSiestaStrategy(root));
  memory.setStrategy(id, "siesta", null, target);
  const book = await memory.context(id, "", 16384);
  expect(book).not.toMatch(/50 mil|35 mil/u);
  expect(book).toMatch(/63 mil/u);
  expect(book).toMatch(/19 mil/u);
});
