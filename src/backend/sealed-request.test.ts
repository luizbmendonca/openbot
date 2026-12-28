// @vitest-environment node

import { access, lstat, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { UPKEEP_REQUESTS_FOLDER, UpkeepFolders } from "./sealed-request";

let root: string;
let userData: string;
let home: string;
let folders: UpkeepFolders;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bastion-sealed-request-"));
  userData = join(root, "user-data");
  home = join(userData, UPKEEP_REQUESTS_FOLDER);
  await mkdir(userData);
  folders = new UpkeepFolders(userData);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );
/** A folder with something in it, as an agent that worked there would leave it. */
async function filled(path: string): Promise<string> {
  await mkdir(join(path, ".codex"), { recursive: true });
  await writeFile(join(path, ".codex", "config.toml"), "");
  return path;
}
/** A link to a folder: a junction on Windows, which needs no privilege there. */
const link = (target: string, path: string) => symlink(target, path, "junction");

describe("UpkeepFolders", () => {
  it("gives each request a new empty folder and removes it with what is in it", async () => {
    const [one, other] = [await folders.create(), await folders.create()];
    expect(one).not.toBe(other);
    for (const path of [one, other]) {
      expect(dirname(path)).toBe(home);
      expect(basename(path)).toMatch(/^request-[0-9a-f-]{36}$/);
      expect(await readdir(path)).toEqual([]);
    }
    await filled(one);
    await folders.remove(one);
    expect(await readdir(home)).toEqual([basename(other)]);
    await folders.remove(one);
  });

  it("removes nothing but a request's folder", async () => {
    const elsewhere = await filled(join(root, "request-elsewhere"));
    const beside = await filled(join(home, "notes"));
    const inside = await filled(join(home, "notes", "request-1"));
    for (const path of [elsewhere, beside, inside, home, userData, ""]) await folders.remove(path);
    for (const path of [elsewhere, beside, inside]) expect(await exists(path)).toBe(true);
  });

  it("removes at startup what a crash left, and nothing else", async () => {
    // Nothing there at all, in a profile that never made a request.
    await folders.removeLeftovers();
    expect(await exists(home)).toBe(false);

    await filled(join(home, "request-1"));
    await filled(join(home, "notes"));
    const target = await filled(join(root, "target"));
    await link(target, join(home, "request-2"));
    await folders.removeLeftovers();
    expect(await readdir(home)).toEqual(["notes"]);
    // The link went, and not what it led to.
    expect(await readdir(target)).toEqual([".codex"]);
  });

  it("neither uses nor empties a folder it reaches through a link", async () => {
    const target = join(root, "target");
    const theirs = await filled(join(target, "request-1"));
    await link(target, home);
    await folders.removeLeftovers();
    await folders.remove(join(home, "request-1"));
    await expect(folders.create()).rejects.toThrow("not a folder");
    expect(await exists(theirs)).toBe(true);
    expect(await readdir(target)).toEqual(["request-1"]);
    expect((await lstat(home)).isSymbolicLink()).toBe(true);
  });

  it("leaves a file that is where the folder should be", async () => {
    await writeFile(home, "mine");
    await folders.removeLeftovers();
    await folders.remove(join(home, "request-1"));
    await expect(folders.create()).rejects.toThrow();
    expect((await lstat(home)).isFile()).toBe(true);
  });
});
