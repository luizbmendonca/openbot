// @vitest-environment node
import { mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ProviderFiles } from "./provider-files";

let files: ProviderFiles, dir: string, path: string;
beforeEach(async () => {
  files = new ProviderFiles();
  dir = await mkdtemp(join(tmpdir(), "openbot-file-versions-"));
  path = join(dir, "selected.txt");
  await writeFile(path, "versão A");
});
afterEach(async () => {
  await files.clear();
  await rm(dir, { recursive: true, force: true });
});

it("pins the operator grant for the task and leaves pre-grant and revoked turns unbound", async () => {
  const prior = files.access("a");
  await files.grant("a", path);
  const a = files.access("a");
  const b = files.access("b");
  const signal = new AbortController().signal;
  expect(prior.available()).toBe(false);
  expect(b.available()).toBe(false);
  expect(a.current()).toBe(false);
  expect(await a.read(signal)).toBe("versão A");
  expect(a.current()).toBe(true);
  await files.grant("b", path);
  expect(b.available()).toBe(false);
  await files.revoke("b");
  expect(a.current()).toBe(true);
  await files.grant("a", path);
  expect(a.available()).toBe(false);
  expect(a.current()).toBe(false);
  await expect(a.read(signal)).rejects.toThrow("revoked");
  const again = files.access("a");
  expect(await again.read(signal)).toBe("versão A");
  await files.revoke("a");
  expect(again.current()).toBe(false);
});

it("invalidates the old bytes after an in-place edit and requires a fresh grant after replacement", async () => {
  await files.grant("a", path);
  const signal = new AbortController().signal;
  const first = files.access("a");
  await first.read(signal);
  await writeFile(path, "versão B");
  expect(first.current()).toBe(false);
  const second = files.access("a");
  expect(await second.read(signal)).toBe("versão B");
  expect(second.current()).toBe(true);
  const next = join(dir, "next.txt");
  await writeFile(next, "versão B");
  const originalId = (await stat(path, { bigint: true })).ino;
  const replacementId = (await stat(next, { bigint: true })).ino;
  expect(replacementId).not.toBe(originalId);
  if (process.platform === "win32") {
    // Windows can refuse to overwrite an open destination. Move it aside while its grant is live.
    try {
      await rename(path, join(dir, "original.txt"));
    } catch (error) {
      if (!["EBUSY", "EACCES", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      // If the filesystem also locks the rename, verify the original before releasing its handle.
      expect((await stat(path, { bigint: true })).ino).toBe(originalId);
      expect(second.current()).toBe(true);
      expect(await second.read(signal)).toBe("versão B");
      await files.revoke("a");
    }
  }
  await rename(next, path);
  expect((await stat(path, { bigint: true })).ino).toBe(replacementId);
  expect(second.current()).toBe(false);
  expect(second.available()).toBe(false);
  await expect(second.read(signal)).rejects.toThrow("replaced");
  await files.grant("a", path);
  const third = files.access("a");
  expect(await third.read(signal)).toBe("versão B");
  expect(third.current()).toBe(true);
});

it("keeps cancellation and superseded pending selections from leaving valid read receipts", async () => {
  const losing = files.grant("a", path);
  const discarded = expect(losing).rejects.toThrow("superseded");
  await files.revoke("a");
  await discarded;
  expect(files.available("a")).toBe(false);
  const secondPath = join(dir, "second.txt");
  await writeFile(secondPath, "última seleção");
  const first = files.grant("a", path);
  const superseded = expect(first).rejects.toThrow("superseded");
  await files.grant("a", secondPath);
  await superseded;
  const access = files.access("a");
  const cancel = new AbortController();
  expect(await access.read(cancel.signal)).toBe("última seleção");
  cancel.abort();
  expect(access.current()).toBe(false);
  await expect(access.read(cancel.signal)).rejects.toThrow();
  const active = files.access("a");
  const reading = active.read(new AbortController().signal);
  const interrupted = expect(reading).rejects.toThrow();
  await files.clear();
  await interrupted;
  expect(active.current()).toBe(false);
});

it("preserves the selected UTF-8 bytes in literal text and rejects invalid or oversized material", async () => {
  const text = "\uFEFF  maçã\r\nlinha dois\n";
  await writeFile(path, text);
  await files.grant("a", path);
  const access = files.access("a");
  const signal = new AbortController().signal;
  expect(await access.read(signal)).toBe(text);
  expect(access.current()).toBe(true);
  await writeFile(path, Buffer.from([0xff]));
  await expect(access.read(signal)).rejects.toThrow();
  expect(access.current()).toBe(false);
  await writeFile(path, Buffer.alloc(65537));
  await expect(access.read(signal)).rejects.toThrow("64 KiB");
  expect(access.current()).toBe(false);
});
