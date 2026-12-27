// @vitest-environment node
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { unavailableText } from "./agent-context-instructions";
import { AgentContextMirror } from "./agent-context-mirror";
import { AgentContextStore, type StoredContextFile } from "./agent-context-store";

let root: string;
let workspace: string;
let folder: string;
let store: AgentContextStore;
let mirror: AgentContextMirror;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-context-mirror-"));
  workspace = join(root, "workspace");
  folder = join(workspace, "bastion-context");
  await mkdir(workspace);
  store = new AgentContextStore(join(root, "user-data"));
  await store.load();
  mirror = new AgentContextMirror(store);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function add(name: string, content: string): Promise<StoredContextFile> {
  const source = join(root, "originals", content);
  await mkdir(source, { recursive: true });
  await writeFile(join(source, name), content);
  return store.addFile("lia", join(source, name));
}

const copy = (file: StoredContextFile) => join(folder, file.id, file.name);
const sync = () => mirror.sync("lia", workspace);

describe("AgentContextMirror", () => {
  it("copies the files, also two of the same name, and touches nothing without any", async () => {
    expect(await sync()).toEqual(new Set());
    expect(await readdir(workspace)).toEqual([]);
    const [one, two] = [await add("a.txt", "one"), await add("a.txt", "two")];
    expect(await sync()).toEqual(new Set());
    expect(await readFile(copy(one), "utf8")).toBe("one");
    expect(await readFile(copy(two), "utf8")).toBe("two");
    expect((await stat(copy(one))).mode & 0o777).toBe(0o600);
    expect(await readdir(join(folder, one.id))).toEqual(["a.txt"]);
    // Already right: the same file stays.
    const { ino } = await stat(copy(one));
    await sync();
    expect((await stat(copy(one))).ino).toBe(ino);
  });

  it("makes a changed, deleted or linked copy again, without following the link", async () => {
    const file = await add("a.txt", "one");
    const outside = join(root, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "a.txt"), "one");
    await sync();
    const breaks: Array<() => Promise<unknown>> = [
      () => writeFile(copy(file), "TWO"),
      () => rm(copy(file)),
      () => rm(folder, { recursive: true }),
      async () => {
        await rm(copy(file));
        await symlink(join(outside, "a.txt"), copy(file));
      },
      async () => {
        await rm(join(folder, file.id), { recursive: true });
        await symlink(outside, join(folder, file.id));
      },
      async () => {
        await rm(folder, { recursive: true });
        await symlink(outside, folder);
      },
    ];
    for (const tamper of breaks) {
      await tamper();
      expect(await sync()).toEqual(new Set());
      expect(await readFile(copy(file), "utf8")).toBe("one");
      for (const path of [folder, join(folder, file.id), copy(file)]) {
        expect((await lstat(path)).isSymbolicLink()).toBe(false);
      }
      expect(await readdir(outside)).toEqual(["a.txt"]);
      expect(await readFile(join(outside, "a.txt"), "utf8")).toBe("one");
    }
  });

  it("takes a removed file away and keeps what is not Bastion's", async () => {
    const [one, two] = [await add("a.txt", "one"), await add("b.txt", "two")];
    await sync();
    await writeFile(join(folder, "mine.md"), "kept");
    await mkdir(join(folder, "ctx-notes"));
    await store.remove("lia", one.id);
    await sync();
    expect((await readdir(folder)).sort()).toEqual(["ctx-notes", two.id, "mine.md"].sort());
    await store.remove("lia", two.id);
    await sync();
    expect((await readdir(folder)).sort()).toEqual(["ctx-notes", "mine.md"]);
    await rm(join(folder, "mine.md"));
    await rm(join(folder, "ctx-notes"), { recursive: true });
    await sync();
    expect(await readdir(workspace)).toEqual([]);
  });

  it("tells which file is unavailable, without failing the others", async () => {
    const [one, two] = [await add("a.txt", "one"), await add("b.txt", "two")];
    await sync();
    await rm(store.filePath("lia", one));
    expect(await sync()).toEqual(new Set([one.id]));
    // A copy Bastion can no longer vouch for goes too.
    expect(await readdir(folder)).toEqual([two.id]);

    await rm(folder, { recursive: true });
    await writeFile(folder, "a file of the agent's");
    expect(await sync()).toEqual(new Set([one.id, two.id]));
    expect(await readFile(folder, "utf8")).toBe("a file of the agent's");

    // A deleted conversation's folder is not made again.
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await rm(workspace, { recursive: true });
    expect(await sync()).toEqual(new Set([one.id, two.id]));
    expect(errors).toHaveBeenCalled();
    await expect(stat(workspace)).rejects.toThrow("ENOENT");
  });

  it("puts a PDF's text next to it, makes a changed one again, and takes both away", async () => {
    store = new AgentContextStore(join(root, "user-data"), async () => "Duas cotações.");
    await store.load();
    mirror = new AgentContextMirror(store);
    const file = await add("a.pdf", "bytes");
    const text = `${copy(file)}.txt`;
    expect(await sync()).toEqual(new Set());
    expect(await readFile(text, "utf8")).toBe("Duas cotações.");
    expect((await stat(text)).mode & 0o777).toBe(0o600);
    const { ino } = await stat(copy(file));

    const outside = join(root, "outside.txt");
    await writeFile(outside, "outside");
    for (const tamper of [
      () => writeFile(text, "Três cotações."),
      () => rm(text),
      () => rm(text).then(() => symlink(outside, text)),
      () => rm(text).then(() => mkdir(join(text, "x"), { recursive: true })),
    ]) {
      await tamper();
      expect(await sync()).toEqual(new Set());
      expect(await readFile(text, "utf8")).toBe("Duas cotações.");
    }
    expect(await readFile(outside, "utf8")).toBe("outside");
    // The PDF itself was right all along.
    expect((await stat(copy(file))).ino).toBe(ino);

    // Bastion's own text was changed: the PDF goes on without it.
    await writeFile(store.textPath("lia", file), "changed");
    expect(await sync()).toEqual(new Set([unavailableText(file)]));
    expect(await readdir(join(folder, file.id))).toEqual(["a.pdf"]);

    await store.remove("lia", file.id);
    await sync();
    expect(await readdir(workspace)).toEqual([]);
  });

  it("runs one sync of a workspace at a time, each with the files of its moment", async () => {
    const file = await add("a.txt", "one");
    const first = sync();
    const second = sync();
    await store.remove("lia", file.id);
    const third = sync();
    await Promise.all([first, second, third]);
    expect(await readdir(workspace)).toEqual([]);
  });
});
