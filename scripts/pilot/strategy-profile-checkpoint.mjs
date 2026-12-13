import assert from "node:assert/strict";
import { cp, lstat, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export async function preserveSeriesCheckpoint({
  scratch,
  home,
  rawPath,
  series,
  incomplete,
  thread,
}) {
  // A private sibling directory opts into keeping synthetic conversations for extension or reconciliation.
  const checkpoints = join(
    dirname(rawPath),
    series === "natural" ? "natural-checkpoints" : "incomplete-checkpoints",
  );
  const destination = join(checkpoints, basename(rawPath, ".jsonl"));
  const directory = await lstat(checkpoints).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (directory) {
    await rm(join(home, "auth.json"), { force: true });
    assert.ok(
      directory.isDirectory() && (directory.mode & 0o077) === 0,
      "Private checkpoint directory required",
    );
    // Codex stores absolute rollout and working-directory paths in its state database.
    await writeFile(
      join(scratch, "checkpoint.json"),
      JSON.stringify({
        originalDirectory: scratch,
        status: incomplete ? "incomplete" : "completed",
        nativeThread: thread,
        auditFile: basename(rawPath),
      }),
      { flag: "wx", mode: 0o600 },
    );
    await rename(scratch, destination).catch(async (error) => {
      if (error.code !== "EXDEV") throw error;
      await cp(scratch, destination, { recursive: true, errorOnExist: true, force: false });
      await rm(scratch, { recursive: true, force: true });
    });
  } else await rm(scratch, { recursive: true, force: true });
}
