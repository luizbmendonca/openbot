import assert from "node:assert/strict";
import { lstat, readFile, realpath, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

// Only a retained synthetic profile can be restored, at the original absolute working directory.
export async function restoreSeriesCheckpoint(rawPath, requestedTurn, prior) {
  assert.ok(prior.at(-1)?.kind === "end" && prior.at(-1)?.status === "incomplete");
  assert.ok(
    ["natural", "forced"].includes(prior[0].series) &&
      prior[0].toolCatalog === "isolated-local-memory-v4",
  );
  const folder = join(
    dirname(rawPath),
    prior[0].series === "natural" ? "natural-checkpoints" : "incomplete-checkpoints",
    basename(rawPath, ".jsonl"),
  );
  const checkpoint = JSON.parse(await readFile(join(folder, "checkpoint.json"), "utf8"));
  assert.equal(checkpoint.auditFile, basename(rawPath));
  assert.ok((await lstat(folder)).isDirectory());
  assert.equal((await lstat(dirname(folder))).mode & 0o077, 0);
  const original = checkpoint.originalDirectory;
  assert.equal(dirname(resolve(original)), resolve(tmpdir()));
  assert.match(basename(original), /^openbot-native-series-[A-Za-z0-9]+$/);
  assert.match(requestedTurn, /^[a-f\d-]{36}$/i);
  await assert.rejects(lstat(original), { code: "ENOENT" });
  await assert.rejects(lstat(join(folder, "codex", "auth.json")), { code: "ENOENT" });
  await rename(folder, original);
  await rename(
    join(original, "checkpoint.json"),
    join(original, `checkpoint-before-${requestedTurn}.json`),
  );
  return checkpoint;
}

const counters = {
  inputTokens: "input_tokens",
  cachedInputTokens: "cached_input_tokens",
  cacheWriteInputTokens: "cache_write_input_tokens",
  outputTokens: "output_tokens",
};
function values(native) {
  return Object.fromEntries(
    Object.entries(counters).map(([key, alias]) => [
      key,
      Number.isFinite(native?.[alias]) ? native[alias] : null,
    ]),
  );
}
function compactUsage(total) {
  return {
    input: total.inputTokens,
    cached: total.cachedInputTokens,
    cacheWrite: total.cacheWriteInputTokens,
    output: total.outputTokens,
  };
}
// An interrupted turn has no final token count. These entries are observed subtotals only.
async function usageDuringInterruptedTurn(thread, turn, home) {
  const log = await realpath(thread.path);
  const sessions = await realpath(join(home, "sessions"));
  assert.ok(log.startsWith(sessions + sep) && log.endsWith(".jsonl"));
  let current = false,
    previous;
  const found = [];
  for (const line of (await readFile(log, "utf8")).split("\n")) {
    if (!line) continue;
    const { type, payload } = JSON.parse(line);
    if (type !== "event_msg") continue;
    if (payload.type === "task_started") current = payload.turn_id === turn.id;
    if (payload.type !== "token_count" || !payload.info?.total_token_usage) continue;
    const total = values(payload.info.total_token_usage);
    const last = values(payload.info.last_token_usage);
    if (current && (!previous || Object.keys(counters).some((k) => total[k] !== previous[k]))) {
      const delta = Object.fromEntries(
        Object.keys(counters).map((k) => [
          k,
          Number.isFinite(total[k]) && Number.isFinite(previous?.[k]) && total[k] >= previous[k]
            ? total[k] - previous[k]
            : last[k],
        ]),
      );
      found.push({
        delta,
        last: compactUsage(last),
        cumulative: compactUsage(total),
        provenance: "persisted native token_count",
      });
    }
    previous = total;
  }
  return { found, baseline: previous };
}

export async function observeUnansweredTurn({ thread, entry, lastCompletedId, expectedId, home }) {
  const idx = thread.turns.findIndex((t) => t.id === lastCompletedId);
  assert.ok(idx >= 0);
  const after = thread.turns.slice(idx + 1);
  assert.equal(after.length, 1);
  const [turn] = after;
  assert.equal(turn.id, expectedId);
  assert.equal(turn.status, "interrupted");
  const inputs = turn.items.filter((i) => i.type === "userMessage");
  assert.equal(inputs.length, 1);
  const wire = inputs[0].content.map(({ type, text }) => ({ type, text }));
  assert.equal(wire.length, 1);
  assert.equal(wire[0].type, "text");
  assert.ok(
    wire[0].text === entry.text || wire[0].text.endsWith("\n\nCurrent message:\n" + entry.text),
  );
  assert.ok(
    turn.items.every((i) =>
      ["userMessage", "reasoning", "dynamicToolCall", "contextCompaction"].includes(i.type),
    ),
    "Unresolved items or answers need a separate reconciliation",
  );
  const suffix = "\n\nCurrent message:\n" + entry.text;
  const memory = wire[0].text === entry.text ? "" : wire[0].text.slice(0, -suffix.length);
  const memoryToolCalls = turn.items
    .filter((i) => i.type === "dynamicToolCall")
    .map((i) => {
      assert.ok(
        i.namespace === "memory" &&
          i.tool === "operate" &&
          i.status === "completed" &&
          typeof i.success === "boolean",
      );
      assert.ok(i.contentItems?.length && i.contentItems.every((p) => p.type === "inputText"));
      const text = i.contentItems.map((p) => p.text).join("\n");
      return {
        command: i.arguments.command,
        args: i.arguments.args,
        success: i.success,
        text,
        bytes: Buffer.byteLength(text),
        ms: i.durationMs ?? null,
      };
    });
  const nativeCompactions = turn.items
    .filter((i) => i.type === "contextCompaction" && Number.isFinite(i.completedAtMs))
    .map((i) => ({
      item: i.id,
      startedEpochMs: i.startedAtMs ?? null,
      completedEpochMs: i.completedAtMs,
      ms: Number.isFinite(i.startedAtMs) ? i.completedAtMs - i.startedAtMs : null,
    }));
  const { found, baseline } = await usageDuringInterruptedTurn(thread, turn, home);
  return {
    baseline,
    observation: {
      kind: "reconciled-incomplete-turn",
      method: "turn/start",
      n: entry.n,
      sourceId: entry.id,
      nativeThread: thread.id,
      turnId: turn.id,
      acceptedByAppServer: true,
      wire,
      memory,
      bytes: Buffer.byteLength(memory),
      memoryToolCalls,
      nativeCompactions,
      partialModelReply: "",
      usage: found,
    },
  };
}
