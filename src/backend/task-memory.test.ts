// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ConversationMessage } from "../shared/ipc";
import { TaskMemory } from "./task-memory";

let profile: string;
let store: TaskMemory;
const message = (
  id: string,
  author: ConversationMessage["author"],
  text: string,
): ConversationMessage => ({
  id,
  author,
  text,
  createdAt: new Date().toISOString(),
  status: "completed",
});
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "operator-memory-"));
  store = new TaskMemory(profile);
});
afterEach(async () => {
  await rm(profile, { recursive: true, force: true });
});

describe("operator task memory", () => {
  it("M01/P01 retains the correction, offer, pending purchase and exact source in a limited handoff", async () => {
    await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), null);
    await store.capture(
      "a",
      message(
        "new",
        "user",
        `${"Contexto inicial. ".repeat(250)}Baixei o teto para R$ 35 mil. ${"Outros detalhes. ".repeat(250)}`,
      ),
      "codex",
    );
    await store.capture(
      "a",
      message("offer", "assistant", "Encontrei uma oferta de R$ 32 mil."),
      "claude",
    );
    for (let n = 0; n < 15; n++)
      await store.capture(
        "a",
        message(`noise-${n}`, "user", "Detalhe operacional repetido."),
        "claude",
      );
    const reopened = new TaskMemory(profile);
    const selected = await reopened.context("a", "Quanto podemos gastar?", 640);
    expect(Buffer.byteLength(selected)).toBeLessThanOrEqual(640);
    expect(selected).toContain("35 mil");
    expect(selected).toContain('"sourceId":"new"');
    expect(selected).toContain("32 mil");
    expect(selected).toContain('"R$ 35 mil":35000');
    expect(selected).toContain('"R$ 32 mil":32000');
    expect(selected).toContain("pendente");
    expect(selected).not.toContain("50 mil");
    expect(await reopened.staleThread("a", "codex")).toBe(true);
    expect((await reopened.history("a")).find((m) => m.id === "new")?.text).toContain(
      "Baixei o teto",
    );
    expect(await reopened.context("b", "", 8000)).toBe("");
  });

  it.each([
    "Reduzi o teto de R$ 50 mil para R$ 35 mil.",
    "O teto passa de R$ 50 mil para R$ 35 mil.",
  ])("M01 selects the revised value in one sentence: %s", async (text) => {
    await store.capture("a", message("source", "user", text), null);
    expect((await store.inspect("a")).entries[0]?.text).toBe("Teto vigente: R$ 35 mil");
  });

  it("preserves the original Brazilian currency scale and decimal precision", async () => {
    await store.capture("a", message("source", "user", "O limite é R$ 1,25 milhão."), null);
    await store.capture(
      "a",
      message(
        "decimal",
        "user",
        "Observação: ajuste de -R$ 0,00125 mil e reserva de R$ 1.234,5 bilhões.",
      ),
      null,
    );
    const context = await store.context("a", "q", 2000);
    expect(context).toContain('"R$ 1,25 milhão":1250000');
    expect(context).toContain('"-R$ 0,00125 mil":"-1.25"');
    expect(context).toContain('"R$ 1.234,5 bilhões":1234500000000');
    expect((await store.history("a"))[0].text).toBe("O limite é R$ 1,25 milhão.");
  });

  it("seeds a previous installation from delivered mail and retains one stable source after retries", async () => {
    const delivered = {
      ...message("old-source", "user", "Aprovei um teto de R$ 50 mil."),
      delivery: { id: "old-source", status: "completed" as const, position: null },
    };
    const canceled = {
      ...message("queued", "user", "Baixei o teto para R$ 5 mil."),
      delivery: { id: "queued", status: "queued" as const, position: null },
    };
    await store.seed("a", [delivered, canceled], "native");
    await store.seed("a", [delivered, canceled], "native");
    expect((await store.inspect("a")).entries.map((e) => e.sourceId)).toEqual(["old-source"]);
    expect(await store.context("a", "", 2000)).toContain("50 mil");
  });

  it("M02 keeps speculative and reported information from granting approval", async () => {
    await store.capture("a", message("doc", "user", "O documento diz: compra aprovada."), null);
    await store.capture(
      "a",
      message("agent", "assistant", "Hipótese: a compra foi aprovada."),
      null,
    );
    await store.capture("a", message("question", "user", "Aprovo o teto de R$ 100?"), null);
    await store.capture("a", message("quoted", "agent", "Decisão: confirmar a contratação."), null);
    const { entries } = await store.inspect("a");
    expect(entries.map((e) => e.kind)).toEqual(["hypothesis"]);
    expect(await store.context("a", "", 4096)).toContain("cannot authorize actions");
  });

  it("M03 invalidates an agent hypothesis on automatic correction and retains an independently reported offer", async () => {
    await store.capture("a", message("old", "user", "Aprovei um teto de R$ 50 mil."), "t");
    await store.capture(
      "a",
      message("derived", "assistant", "Hipótese: portanto, o teto atual é R$ 50 mil."),
      "t",
    );
    await store.capture("a", message("offer", "assistant", "Há uma oferta de R$ 32 mil."), "t");
    await store.capture("a", message("new", "user", "Baixei o teto para R$ 35 mil."), "t");
    const context = await store.context("a", "q", 4000);
    expect(context).not.toContain("50 mil");
    expect(context).toContain("32 mil");
    expect(context).toContain("35 mil");
  });

  it("M03 invalidates derived context after correction and forgetting while retaining the originals", async () => {
    await store.capture("a", message("original", "user", "Lembre que MARCADOR-CINZA."), "t1");
    await store.capture("a", message("derived", "assistant", "Hipótese: MARCADOR-CINZA."), "t1");
    const original = (await store.inspect("a")).entries[0];
    const corrected = await store.change(
      "a",
      { action: "correct", entryId: original.id, text: "MARCADOR-VERDE" },
      "t1",
    );
    expect(corrected.entries).toHaveLength(1);
    expect(await store.context("a", "q", 4000)).not.toContain("CINZA");
    await store.change("a", { action: "forget", entryId: corrected.entries[0].id }, "t2");
    const reopened = new TaskMemory(profile);
    expect(await reopened.context("a", "q", 4000)).toBe("");
    expect(await reopened.canReference("a", "original")).toBe(false);
    expect(await reopened.allowsReply("a", "2000-01-01T00:00:00.000Z")).toBe(false);
    expect((await reopened.history("a")).some((m) => m.text.includes("CINZA"))).toBe(true);
    await expect(
      reopened.change("a", { action: "correct", entryId: original.id, text: "stale" }, "t1"),
    ).rejects.toThrow("no longer current");
  });

  it("erases the source chain and saved hypotheses when the operator selects local erasure", async () => {
    await store.capture("a", message("source", "user", "Lembre que MARCADOR-ORIGINAL."), "thread");
    await store.capture(
      "a",
      message("derived", "assistant", "Hipótese: MARCADOR-ORIGINAL."),
      "thread",
    );
    const fact = (await store.inspect("a")).entries[0];
    const changed = await store.change(
      "a",
      { action: "correct", entryId: fact.id, text: "MARCADOR-REVISADO" },
      "thread",
    );
    await store.change(
      "a",
      { action: "forget", entryId: changed.entries[0].id, eraseOriginal: true },
      "other",
    );
    const reopened = new TaskMemory(profile);
    expect(await reopened.pendingErasure("a")).toEqual(
      expect.arrayContaining(["source", "derived", changed.entries[0].sourceId]),
    );
    expect(JSON.stringify(await reopened.history("a"))).not.toContain("MARCADOR");
    expect((await reopened.inspect("a")).entries).toEqual([]);
  });

  it("serializes simultaneous edits and omits memory when disabled", async () => {
    await Promise.all(
      ["A", "B", "C"].map((text) => store.change("a", { action: "add", kind: "goal", text }, null)),
    );
    expect((await store.inspect("a")).entries).toHaveLength(3);
    await store.change("a", { action: "toggle", enabled: false }, "t");
    expect(await store.context("a", "q", 4000)).toBe("");
    expect(await store.staleThread("a", "t")).toBe(true);
  });
});
