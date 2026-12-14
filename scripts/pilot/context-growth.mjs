// Bundle task-memory.ts at each revision and pass its module path to this script.
// Each invocation measures a fresh process and an equally sized, synthetic task.
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [modulePath, countArg] = process.argv.slice(2);
const { TaskMemory } = await import(pathToFileURL(resolve(modulePath)).href);
const count = Number(countArg);
if (!Number.isSafeInteger(count) || count < 0) throw Error("Expected a nonnegative record count");
const profile = await mkdtemp(join(tmpdir(), "openbot-growth-"));
let memory = new TaskMemory(profile);
const capture = (id, text) =>
  memory.capture(
    "piloto",
    {
      id,
      author: "user",
      text,
      status: "completed",
      createdAt: "2026-12-12T09:00:00Z",
    },
    null,
  );
const lookup = (messageId, query) =>
  memory.turnContext("piloto", messageId, 8192, query, false, true);
const bytes = async () => {
  const dir = join(profile, "task-memory");
  const names = await readdir(dir).catch(() => []);
  return (await Promise.all(names.map(async (name) => (await stat(join(dir, name))).size))).reduce(
    (a, b) => a + b,
    0,
  );
};
try {
  const start = performance.now();
  for (let n = 1; n <= count; n++) {
    const number = String(n).padStart(3, "0");
    await capture(
      "m-" + number,
      "Observação: a caixa de arquivo " + number + " está na estante norte.",
    );
  }
  const captureMs = performance.now() - start;
  const storedBytes = await bytes();
  memory.close?.();
  const reopen = performance.now();
  memory = new TaskMemory(profile);
  // Real first read on reopen. The operator's inspection is measured separately from retrieval.
  const view = await memory.inspect("piloto");
  const reopenInspectMs = performance.now() - reopen;
  const lookupStart = performance.now();
  const independent = await lookup("pedido", "Traduza “bom dia” para inglês.");
  const retrievalMs = performance.now() - lookupStart;
  const sqlitePath = join(profile, "task-memory", "piloto.sqlite");
  const jsonPath = join(profile, "task-memory", "piloto.json");
  const snapshot = async () => {
    const data = await readFile(sqlitePath).catch(() => null);
    if (!data) return { rewrittenFile: (await stat(jsonPath).catch(() => null))?.size ?? 0 };
    const db = new DatabaseSync(sqlitePath, { readOnly: true });
    try {
      const rows = new Map();
      for (const table of ["entries", "messages"])
        for (const row of db.prepare("SELECT id,data FROM " + table).all())
          rows.set(table + "/" + row.id, row.data);
      return { data, rows, pageSize: db.prepare("PRAGMA page_size").get().page_size };
    } finally {
      db.close();
    }
  };
  const before = await snapshot();
  const extra = performance.now();
  await capture("ref", "O marcador do projeto é IPÊ-27.");
  const singleCaptureMs = performance.now() - extra;
  const after = await snapshot();
  let isolatedWrite = { replacedJsonBytes: after.rewrittenFile };
  if (before.rows && after.rows) {
    let changedPages = 0,
      priorRecordsChanged = 0,
      insertedJsonBytes = 0;
    for (
      let offset = 0;
      offset < Math.max(before.data.length, after.data.length);
      offset += before.pageSize
    )
      if (
        !before.data
          .subarray(offset, offset + before.pageSize)
          .equals(after.data.subarray(offset, offset + before.pageSize))
      )
        changedPages++;
    for (const [id, value] of after.rows) {
      if (!before.rows.has(id)) insertedJsonBytes += Buffer.byteLength(value);
      else if (before.rows.get(id) !== value) priorRecordsChanged++;
    }
    isolatedWrite = {
      pageSize: before.pageSize,
      changedPages,
      databaseBytes: after.data.length,
      insertedRecords: after.rows.size - before.rows.size,
      priorRecordsChanged,
      insertedJsonBytes,
    };
  }
  const control = await lookup("controle", "Qual foi o marcador do projeto?");
  console.log(
    JSON.stringify({
      count,
      node: process.version,
      priorEntries: view.entries?.length,
      captureMs,
      reopenInspectMs,
      retrievalMs,
      singleCaptureMs,
      isolatedWrite,
      storedBytes,
      independentBytes: Buffer.byteLength(independent.text),
      irrelevant: (independent.text.match(/caixa de arquivo/g) || []).length,
      controlBytes: Buffer.byteLength(control.text),
      marker: control.text.includes("IPÊ-27"),
      peakRssKiB: process.resourceUsage().maxRSS,
    }),
  );
} finally {
  memory.close?.();
  await rm(profile, { recursive: true, force: true });
}
