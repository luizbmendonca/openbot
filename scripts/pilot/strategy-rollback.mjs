import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

const previous = process.argv[2];
if (!previous) throw Error("Pass the checkout of PR 5 at 56f17120c.");
const revision = (root) =>
  execFileSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const from = revision(previous);
assert.equal(from, "56f17120c1ba893531f28ccb362f52f66d86efe5");
const scratch = await mkdtemp(join(tmpdir(), "openbot-strategy-rollback-"));
const thread = "provider-original",
  task = "pilot";
let memory;
try {
  for (const [name, root, entry] of [
    ["old", resolve(previous), "src/backend/task-memory.ts"],
    ["new", process.cwd(), "src/backend/bot-store.ts"],
  ]) {
    await build({
      entryPoints: [join(root, entry)],
      bundle: true,
      platform: "node",
      format: "esm",
      outfile: join(scratch, name + ".mjs"),
      logLevel: "silent",
      packages: "external",
    });
  }
  const { TaskMemory } = await import(pathToFileURL(join(scratch, "old.mjs")).href);
  const { BotStore } = await import(pathToFileURL(join(scratch, "new.mjs")).href);
  const openNew = () => new BotStore(scratch, scratch).taskMemory;
  const history = () => memory.history(task);
  async function say(id, text) {
    await memory.capture(
      task,
      { id, author: "user", text, status: "completed", createdAt: new Date().toISOString() },
      thread,
    );
    return (await memory.inspect(task)).entries.find((e) => e.sourceId === id);
  }
  memory = new TaskMemory(scratch);
  await memory.change(task, { action: "toggle", enabled: false }, thread);
  await memory.change(task, { action: "toggle", enabled: true }, thread);
  await say("limite", "Projeto Cedro: o teto é de R$ 900.");
  await say("marcador", "O marcador do projeto Cedro é CERAMICA-942.");
  const secret = (await memory.inspect(task)).entries.find((e) => e.text.includes("CERAMICA-942"));
  assert.ok(secret);
  await say("oferta", "Projeto Cedro: recebi uma proposta de R$ 700.");
  const grant = await say("aval", "Projeto Cedro: autorizo a compra.");
  assert.ok(grant);
  const receipt = await memory.change(
    task,
    { action: "consume-purchase", entryId: grant.id },
    thread,
  );
  const receiptId = receipt.entries.find((e) => e.subject.startsWith("recibo"))?.sourceId;
  assert.ok(receiptId);
  await say("oferta-dois", "Projeto Cedro: recebi uma proposta de R$ 650.");
  const later = await say("aval-dois", "Projeto Cedro: autorizo a compra.");
  assert.ok(later);
  await memory.inspect("new");
  memory.close();
  memory = openNew();
  assert.equal(memory.readStrategy(task).selected, "openbot");
  assert.equal(memory.readStrategy("new").selected, "native");
  await say("corrigido", "Projeto Cedro: corrigi o teto para R$ 815.");
  await say("revogado", "Projeto Cedro: revogo a autorização de compra.");
  await memory.change(task, { action: "forget", entryId: secret.id, eraseOriginal: true }, thread);
  memory.setStrategy(task, "siesta", thread);
  memory.close();
  memory = new TaskMemory(scratch);
  const oldView = await memory.inspect(task);
  assert.equal(oldView.enabled, false);
  const retained = await history();
  assert.ok(retained.find((m) => m.id === "corrigido" && m.text.includes("815")));
  assert.ok(retained.find((m) => m.id === "revogado"));
  assert.ok(oldView.entries.some((e) => e.sourceId === receiptId));
  assert.ok(!JSON.stringify([oldView, retained]).includes("CERAMICA-942"));
  await assert.rejects(
    memory.change(task, { action: "consume-purchase", entryId: later.id }, thread),
  );
  memory.close();
  memory = openNew();
  assert.equal(memory.readStrategy(task).selected, "siesta");
  assert.ok((await memory.inspect(task)).entries.some((e) => e.sourceId === receiptId));
  console.log(
    JSON.stringify(
      {
        source: from,
        candidate: revision(process.cwd()),
        explicitEnabled: "openbot",
        implicit: "native",
        previousVersionEnabled: false,
        restoredStrategy: "siesta",
        correctedCeiling: 815,
        retainedReceipt: receiptId,
        reusedAuthorization: false,
        erasedMarkerPresent: false,
      },
      null,
      2,
    ),
  );
} finally {
  memory?.close();
  await rm(scratch, { recursive: true, force: true });
}
