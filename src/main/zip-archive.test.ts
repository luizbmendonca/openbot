// @vitest-environment node

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  extractZip,
  readZipEntries,
  readZipEntry,
  unsafeEntryName,
  ZipError,
  ZipWriter,
} from "./zip-archive";
import { rawZip } from "./zip-archive.test-helpers";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "openbot-zip-"));
  roots.push(root);
  return root;
}

describe("zip archive", () => {
  it("round-trips files, empty files and folders with UTF-8 names", async () => {
    const root = await temporaryRoot();
    const source = join(root, "big.txt");
    const big = Buffer.from("Bastion ".repeat(200_000));
    await writeFile(source, big);
    await writeFile(join(root, "empty.txt"), "");
    const archive = join(root, "out.zip");
    const writer = await ZipWriter.create(archive);
    await writer.addDirectory("a/empty-folder");
    const added = await writer.addFile("a/big.txt", source, new Date("2026-12-14T10:00:00"));
    await writer.addFile("a/empty.txt", join(root, "empty.txt"), new Date());
    await writer.addBuffer("ação/notes.md", Buffer.from("olá"));
    await writer.close();
    expect(added.size).toBe(big.length);
    expect(added.sha256).toMatch(/^[0-9a-f]{64}$/);

    const entries = await readZipEntries(archive);
    expect(entries.map((entry) => entry.name)).toEqual([
      "a/empty-folder",
      "a/big.txt",
      "a/empty.txt",
      "ação/notes.md",
    ]);
    const destination = join(root, "out");
    await mkdir(destination);
    await extractZip(archive, destination, entries);
    expect(await readFile(join(destination, "a", "big.txt"))).toEqual(big);
    expect(await readFile(join(destination, "a", "empty.txt"), "utf8")).toBe("");
    expect(await readFile(join(destination, "ação", "notes.md"), "utf8")).toBe("olá");
    expect(await readdir(join(destination, "a", "empty-folder"))).toEqual([]);
    const notes = entries.find((entry) => entry.name === "ação/notes.md");
    expect((await readZipEntry(archive, notes as (typeof entries)[number])).toString()).toBe("olá");
    // Compresses and inflates 1.6 MB: on a busy CI runner this alone can pass the 5 s default.
  }, 20_000);

  it("refuses to write unsafe or duplicate names", async () => {
    const root = await temporaryRoot();
    const writer = await ZipWriter.create(join(root, "out.zip"));
    await expect(writer.addBuffer("../evil", Buffer.from("x"))).rejects.toThrow(ZipError);
    await writer.addBuffer("ok", Buffer.from("x"));
    await expect(writer.addBuffer("ok", Buffer.from("y"))).rejects.toThrow(/Duplicate/);
    await writer.abort();
  });

  it.each([
    ["../outside.txt", /unsafe path/],
    ["userData/../../outside.txt", /unsafe path/],
    ["/etc/passwd", /unsafe path/],
    ["C:/Windows/evil", /unsafe path/],
    ["folder\\..\\evil", /unsafe path/],
  ])("refuses the zip-slip path %s before extracting anything", async (name, error) => {
    const root = await temporaryRoot();
    const archive = join(root, "evil.zip");
    await writeFile(
      archive,
      rawZip([
        { name: "fine.txt", data: Buffer.from("ok") },
        { name, data: Buffer.from("x") },
      ]),
    );
    await expect(readZipEntries(archive)).rejects.toThrow(error);
  });

  it("refuses links and special files", async () => {
    const root = await temporaryRoot();
    const archive = join(root, "link.zip");
    await writeFile(archive, rawZip([{ name: "link", data: Buffer.from("/etc"), mode: 0o120777 }]));
    await expect(readZipEntries(archive)).rejects.toThrow(/link/);
    await writeFile(archive, rawZip([{ name: "fifo", mode: 0o010644 }]));
    await expect(readZipEntries(archive)).rejects.toThrow(/special file/);
  });

  it("refuses names that differ only in case", async () => {
    const root = await temporaryRoot();
    const archive = join(root, "case.zip");
    await writeFile(archive, rawZip([{ name: "A.txt" }, { name: "a.txt" }]));
    await expect(readZipEntries(archive)).rejects.toThrow(/Duplicate/);
  });

  it("detects corrupted data through the CRC", async () => {
    const root = await temporaryRoot();
    const archive = join(root, "bad.zip");
    await writeFile(archive, rawZip([{ name: "a.txt", data: Buffer.from("hello"), crc: 1234 }]));
    const entries = await readZipEntries(archive);
    const destination = join(root, "out");
    await mkdir(destination);
    await expect(extractZip(archive, destination, entries)).rejects.toThrow(/damaged/);
  });

  it("stops inflating an entry that expands beyond its declared size", async () => {
    const root = await temporaryRoot();
    const archive = join(root, "bomb.zip");
    // 8 MB of zeros compress to about 8 KB; the archive claims 10 bytes.
    const expanded = Buffer.alloc(8 * 1024 * 1024);
    await writeFile(
      archive,
      rawZip([{ name: "manifest.json", data: deflateRawSync(expanded), method: 8, size: 10 }]),
    );
    const [entry] = await readZipEntries(archive);
    expect(entry?.size).toBe(10);
    await expect(readZipEntry(archive, entry as NonNullable<typeof entry>)).rejects.toThrow(
      /larger than the archive says/,
    );
    const destination = join(root, "out");
    await mkdir(destination);
    await expect(
      extractZip(archive, destination, [entry as NonNullable<typeof entry>]),
    ).rejects.toThrow(/larger than the archive says/);
  });

  it("refuses a file that is not a ZIP", async () => {
    const root = await temporaryRoot();
    await writeFile(join(root, "x.zip"), "not a zip");
    await expect(readZipEntries(join(root, "x.zip"))).rejects.toThrow(/not a ZIP/);
  });

  it("names unsafe paths", () => {
    expect(unsafeEntryName("userData/bots.json")).toBeNull();
    expect(unsafeEntryName("a/./b")).not.toBeNull();
    expect(unsafeEntryName("a//b")).not.toBeNull();
    expect(unsafeEntryName("")).not.toBeNull();
  });
});
