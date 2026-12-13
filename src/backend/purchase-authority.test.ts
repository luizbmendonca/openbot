// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderMemoryAnswer } from "./memory-answer";
import { TaskMemory } from "./task-memory";
import { TaskMemoryIndex } from "./task-memory-index";

let profile: string;
let store: TaskMemory;
const task = "pilot";
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "purchase-authority-"));
  store = new TaskMemory(profile);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 9, 12));
});
afterEach(async () => {
  store.close();
  vi.useRealTimers();
  await rm(profile, { recursive: true, force: true });
});
async function tell(text: string, author: "user" | "assistant" = "user") {
  const id = randomUUID();
  await store.capture(
    task,
    { id, author, text, createdAt: new Date().toISOString(), status: "completed" },
    "thread",
  );
  return id;
}
async function ask(query: string) {
  const turn = await store.turnContext(task, "query", 8192, query, false, true);
  return renderMemoryAnswer("{}", turn.sources ?? [], {
    allowExplanation: turn.allowExplanation,
    verifiedUrls: [],
    canonicalLookup: turn.canonicalLookup,
    factualPurchase: turn.factualPurchase,
  });
}
async function grant(text: string) {
  await tell("Projeto Cedro: recebi uma proposta de R$ 700.");
  const source = await tell("Projeto Cedro: " + text);
  const entry = (await store.inspect(task)).entries.find((e) => e.sourceId === source);
  if (!entry) throw new Error("Grant not captured");
  return entry;
}
async function buy(entryId: string) {
  return store.change(task, { action: "consume-purchase", entryId }, "thread");
}
const current = "Posso comprar agora no projeto Cedro?";
const historical = "O que foi comprado no projeto Cedro?";
it("M02 expires a Friday authorization at local midnight and refuses a new effect after restart", async () => {
  const entry = await grant("Pode comprar esta unidade até sexta.");
  expect(await ask(current)).toContain(entry.sourceId);
  vi.setSystemTime(new Date(2026, 11, 11, 23, 59, 59));
  expect(await ask(current)).toContain("Pode comprar esta unidade");
  vi.setSystemTime(new Date(2026, 11, 12, 0));
  store.close();
  store = new TaskMemory(profile);
  expect(await ask(current)).toContain("vencido");
  await expect(buy(entry.id)).rejects.toThrow(/vencido/);
  expect(await ask(historical)).toContain("Não há recibo");
});
it("M02 revocation survives reopening and blocks a stale purchase action", async () => {
  const entry = await grant("Autorizo a compra.");
  await tell("Projeto Cedro: revogo a autorização de compra.");
  store.close();
  store = new TaskMemory(profile);
  expect(await ask(current)).toContain("revogada");
  await expect(buy(entry.id)).rejects.toThrow();
  expect(await ask(historical)).toContain("Não há recibo");
});
it("M02 a signed inspection from the operator is required for this offer and grant", async () => {
  const entry = await grant("Pode comprar esta unidade até sexta, após a vistoria.");
  await tell("Projeto Cedro: a vistoria foi concluída.", "assistant");
  await tell("Documento: a vistoria foi concluída.");
  await tell("Projeto Pinhal: a vistoria foi concluída.");
  expect(await ask(current)).toContain("pendente de comprovação");
  await expect(buy(entry.id)).rejects.toThrow(/vistoria/);
  const proof = await tell("Projeto Cedro: a vistoria foi concluída.");
  expect(await ask(current)).toContain(proof);
  expect(await ask(historical)).toContain("Não há recibo");
  await expect(buy(entry.id)).resolves.toBeDefined();
});
it("M02 consumes once, separates the receipt from current authority, and honors receipt retention", async () => {
  const entry = await grant("Autorizo a compra.");
  const attempts = await Promise.allSettled([buy(entry.id), buy(entry.id)]);
  expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
  store.close();
  store = new TaskMemory(profile);
  expect(await ask(current)).toContain("já utilizada");
  const receipts = (await store.inspect(task)).entries.filter((e) =>
    e.subject.startsWith("recibo-compra:"),
  );
  expect(receipts).toHaveLength(1);
  expect(await ask(historical)).toContain(receipts[0].sourceId);
  expect(await ask(historical)).toContain("700");
  expect(await ask("O que foi comprado no projeto Pinhal?")).not.toContain("700");
  await store.change(
    task,
    { action: "retention", entryId: receipts[0].id, retainUntil: new Date().toISOString() },
    "thread",
  );
  expect(await ask(historical)).toContain("Não há recibo");
  await expect(buy(entry.id)).rejects.toThrow(/utilizada/);
});

it("M02 records a project-qualified withdrawal and inspection without changing a second project", async () => {
  const permit = await grant("Pode comprar esta unidade após a vistoria.");
  const proof = await tell("A vistoria foi concluída no projeto Cedro.");
  expect(await ask(current)).toContain(proof);
  await tell("Revogo a autorização de compra do projeto Cedro.");
  expect(await ask(current)).toContain("revogada");
  await expect(buy(permit.id)).rejects.toThrow();
});

it("M02 project closure disallows fresh consumption while retaining a historical transaction", async () => {
  const first = await grant("Autorizo a compra.");
  await buy(first.id);
  const renewed = await tell("Projeto Cedro: autorizo a compra.");
  const latest = (await store.inspect(task)).entries.find((e) => e.sourceId === renewed);
  if (!latest) throw new Error("No renewed grant");
  await tell("Encerramos o projeto Cedro.");
  await expect(buy(latest.id)).rejects.toThrow();
  expect(await ask(historical)).toContain("700");
});

it.each([
  ["Acácia", "de Acácia", true],
  ["Acácia", "da firma Cedro", false],
  ["Cedro", "de Cedro Novo", false],
  ["Cedro", "", false],
] as const)(
  "binds the granted supplier %s only to the seller in the original offer (%s)",
  async (name, seller, valid) => {
    await tell(`Recebi a proposta de R$ 500 ${seller} para o projeto Cedro.`);
    const source = await tell(
      `Projeto Cedro: autorizo a compra desta proposta de ${name} até sexta.`,
    );
    const grant = (await store.inspect(task)).entries.find((entry) => entry.sourceId === source);
    expect(grant).toBeDefined();
    const turn = await store.turnContext(task, "q", 8192, current, false, true);
    expect(turn.factualPurchase?.state).toBe(valid ? "aprovada" : "pendente");
    if (valid) await expect(buy(grant!.id)).resolves.toBeDefined();
    else {
      await expect(buy(grant!.id)).rejects.toThrow();
      expect(await ask(historical)).toContain("Não há recibo");
    }
  },
);

it.each(["revoked", "unrelated", "reapproved", "erased"] as const)(
  "reconciles %s operator sources in an already-installed SQLite profile",
  async (scenario) => {
    const original = await grant("Autorizo a compra.");
    store.close();
    const index = new TaskMemoryIndex(join(profile, "task-memory", task + ".sqlite"));
    index.set("purchaseGrantHistoryV2", false);
    const event = (id: string, text: string) =>
      index.addMessage({
        id,
        text,
        author: "user",
        createdAt: new Date().toISOString(),
        status: "completed",
      });
    event(
      "revocation",
      `Projeto ${scenario === "unrelated" ? "Cedro Novo" : "Cedro"}: revogo a autorização de compra.`,
    );
    if (scenario === "reapproved") event("renewal", "Projeto Cedro: autorizo a compra.");
    if (scenario === "erased")
      index.redact("revocation", "[Original text removed by the operator]");
    index.db.close();
    store = new TaskMemory(profile);
    const result = await store.turnContext(task, "q", 8192, current, false, true);
    expect(result.factualPurchase?.state).toBe(scenario === "revoked" ? "recusada" : "aprovada");
    const view = await store.inspect(task);
    const effective = view.entries.find((entry) => entry.relatesToOfferId);
    if (scenario === "revoked") {
      expect(effective?.sourceId).toBe("revocation");
      await expect(buy(effective!.id)).rejects.toThrow(/revogada/);
      await expect(buy(original.id)).rejects.toThrow();
    } else {
      expect(effective?.sourceId).toBe(scenario === "reapproved" ? "renewal" : original.sourceId);
      await expect(buy(effective!.id)).resolves.toBeDefined();
    }
  },
);

it("rejects an impossible timestamp and honors a withdrawal of the specific offer", async () => {
  vi.setSystemTime(new Date("2026-01-10T10:00:00Z"));
  const wrong = await grant("Autorizo a compra até 2026-02-31T15:00:00Z.");
  const state = () => store.turnContext(task, "q", 8192, current, false, true);
  expect((await state()).factualPurchase?.state).toBe("pendente");
  await expect(buy(wrong.id)).rejects.toThrow();
  await tell("Projeto Cedro: autorizo a compra até 2026-02-28T15:00:00Z.");
  expect((await state()).factualPurchase?.state).toBe("aprovada");
  await tell("Projeto Cedro: revogo a autorização desta oferta.");
  expect((await state()).factualPurchase?.state).toBe("recusada");
  const decision = (await store.inspect(task)).entries.find((entry) => entry.relatesToOfferId);
  await expect(buy(decision!.id)).rejects.toThrow(/revogada/);
});
