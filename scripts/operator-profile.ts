import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

type Inventory = Record<string, string>;
interface Manifest {
  version: 1;
  metadata: string;
  workspace: string;
  originalMetadata: string;
  originalWorkspace: string;
  files: Inventory;
}
const metadataNames = [
  "bots.json",
  "mailbox.json",
  "openbot-setup-v2.json",
  "openbot-browser-state-v1.json",
  "attachment-drafts",
];
const manifestFile = "openbot-profile-manifest.json";
const receiptFile = "openbot-profile-receipt.json";

async function fileHash(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

function inside(parent: string, child: string) {
  const suffix = relative(parent, child);
  return !isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(`..${sep}`);
}

async function exists(path: string) {
  try {
    await lstat(path);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw e;
  }
}

async function inventory(metadata: string, workspace: string) {
  const files: Inventory = Object.create(null);
  async function scan(path: string, key: string) {
    const stat = await lstat(path);
    if (stat.isDirectory()) {
      files[key] = "directory";
      for (const name of (await readdir(path)).sort())
        await scan(join(path, name), `${key}/${name}`);
    } else if (stat.isFile()) files[key] = await fileHash(path);
    else throw Error(`Only ordinary files and directories can be imported: ${key}`);
  }
  for (const name of metadataNames)
    if (await exists(join(metadata, name))) await scan(join(metadata, name), `metadata/${name}`);
  await scan(workspace, "workspace");
  return files;
}

async function destination(path: string, sources: string[]) {
  const target = join(await realpath(dirname(resolve(path))), basename(resolve(path)));
  for (const source of sources) {
    if (inside(source, target) || inside(target, source))
      throw Error("Choose separate, non-overlapping directories.");
  }
  return target;
}

function digest(manifest: Manifest) {
  return createHash("sha256").update(JSON.stringify(manifest)).digest("hex");
}

async function publish(
  target: string,
  marker: string,
  expected: string,
  build: (stage: string) => Promise<void>,
) {
  const completed = async () => {
    if (!(await exists(target))) return false;
    const stat = await lstat(target);
    if (
      stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      (await exists(join(target, marker))) &&
      (await readFile(join(target, marker), "utf8")) === expected
    )
      return true;
    throw Error(`Destination exists and belongs to another copy: ${target}`);
  };
  if (await completed()) return;
  const stage = await mkdtemp(join(dirname(target), ".openbot-profile-"));
  try {
    await build(stage);
    await writeFile(join(stage, marker), expected, { mode: 0o600, flag: "wx" });
    try {
      await rename(stage, target);
    } catch (error) {
      if (!(await completed())) throw error;
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function backupLegacyProfile(
  metadataPath: string,
  workspacePath: string,
  backupPath: string,
) {
  const metadata = await realpath(metadataPath);
  const workspace = await realpath(workspacePath);
  const target = await destination(backupPath, [metadata, workspace]);
  if (await exists(join(metadata, "openbot.db")))
    throw Error("The source uses SQLite. Select the v0.1.11 profile.");
  const bots = JSON.parse(await readFile(join(metadata, "bots.json"), "utf8"));
  if (bots.version !== 1 || !Array.isArray(bots.bots)) throw Error("Expected v0.1.11 agent state.");
  const files = await inventory(metadata, workspace);
  const manifest: Manifest = {
    version: 1,
    metadata,
    workspace,
    originalMetadata: resolve(metadataPath),
    originalWorkspace: resolve(workspacePath),
    files,
  };
  const encoded = JSON.stringify(manifest);
  await publish(target, manifestFile, encoded, async (stage) => {
    const out = join(stage, "metadata");
    await mkdir(out, { mode: 0o700 });
    for (const name of metadataNames)
      if (Object.hasOwn(files, `metadata/${name}`))
        await cp(join(metadata, name), join(out, name), { recursive: true });
    await cp(workspace, join(stage, "workspace"), { recursive: true });
    if (
      JSON.stringify(await inventory(out, join(stage, "workspace"))) !== JSON.stringify(files) ||
      JSON.stringify(await inventory(metadata, workspace)) !== JSON.stringify(files)
    )
      throw Error("Source changed during copy. Close the source app and repeat.");
  });
  // Check retained bytes on repeat as well.
  if (
    JSON.stringify(await inventory(join(target, "metadata"), join(target, "workspace"))) !==
    JSON.stringify(files)
  )
    throw Error("Backup verification failed.");
  return digest(manifest);
}

export async function installProfile(
  backupPath: string,
  destinationPath: string,
  mode: "restore" | "migrate",
) {
  const backup = await realpath(backupPath);
  const manifest: Manifest = JSON.parse(await readFile(join(backup, manifestFile), "utf8"));
  if (manifest.version !== 1 || !isAbsolute(manifest.metadata) || !isAbsolute(manifest.workspace))
    throw Error("Unsupported profile manifest.");
  const target = await destination(destinationPath, [
    backup,
    manifest.metadata,
    manifest.workspace,
  ]);
  const sourceMeta = join(backup, "metadata");
  const sourceWork = join(backup, "workspace");
  const checked = await inventory(sourceMeta, sourceWork);
  if (JSON.stringify(checked) !== JSON.stringify(manifest.files))
    throw Error("Backup verification failed.");
  const workspaceName = mode === "restore" ? "OpenBot" : "Workspace";
  const metadataName = mode === "restore" ? "metadata" : "";
  const receipt = JSON.stringify({ version: 1, mode, digest: digest(manifest) });
  await publish(target, receiptFile, receipt, async (stage) => {
    const metadata = join(stage, metadataName);
    const workspace = join(stage, workspaceName);
    await mkdir(metadata, { recursive: true, mode: 0o700 });
    // Copy the allow-listed files only, even when the backup contains unrelated files.
    for (const name of metadataNames)
      if (Object.hasOwn(checked, `metadata/${name}`))
        await cp(join(sourceMeta, name), join(metadata, name), { recursive: true });
    await cp(sourceWork, workspace, { recursive: true });
    if (JSON.stringify(await inventory(metadata, workspace)) !== JSON.stringify(checked))
      throw Error("Staged copy failed verification.");
    const botsPath = join(metadata, "bots.json");
    const bots = JSON.parse(await readFile(botsPath, "utf8"));
    if (bots.version !== 1 || !Array.isArray(bots.bots)) throw Error("Unsupported agent data.");
    for (const bot of bots.bots) {
      if (typeof bot.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(bot.id))
        throw Error("Invalid agent ID.");
      bot.workspacePath = join(target, workspaceName, "Bots", bot.id);
    }
    await writeFile(botsPath, `${JSON.stringify(bots, null, 2)}\n`, { mode: 0o600 });
    const mailboxPath = join(metadata, "mailbox.json");
    if (await exists(mailboxPath)) {
      const mailbox = JSON.parse(await readFile(mailboxPath, "utf8"));
      if (
        mailbox.version !== 1 ||
        !Array.isArray(mailbox.drafts) ||
        !Array.isArray(mailbox.messages)
      )
        throw Error("Unsupported mailbox data.");
      const relocate = async (attachment: { path: string; sha256: string }, draft: boolean) => {
        const roots = draft
          ? [manifest.metadata, manifest.originalMetadata]
          : [manifest.workspace, manifest.originalWorkspace];
        const suffix = roots
          .filter((root) => typeof root === "string" && isAbsolute(root))
          .map((root) =>
            relative(
              draft ? join(root, "attachment-drafts") : join(root, "Shared", "Transfers"),
              attachment.path,
            ),
          )
          .find((candidate) => candidate && inside(".", candidate));
        if (!suffix) throw Error("Attachment lies outside the managed source directory.");
        const name = draft
          ? join(metadataName, "attachment-drafts", suffix)
          : join(workspaceName, "Shared", "Transfers", suffix);
        if ((await fileHash(join(stage, name))) !== attachment.sha256)
          throw Error("Attachment hash differs from the message receipt.");
        attachment.path = join(target, name);
      };
      for (const draft of mailbox.drafts) await relocate(draft, true);
      for (const message of mailbox.messages)
        for (const attachment of message.attachments) await relocate(attachment, false);
      await writeFile(mailboxPath, `${JSON.stringify(mailbox, null, 2)}\n`, { mode: 0o600 });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...args] = process.argv.slice(2);
  if (action === "backup" && args.length === 3) {
    console.log(await backupLegacyProfile(args[0], args[1], args[2]));
  } else if ((action === "restore" || action === "migrate") && args.length === 2) {
    console.error(
      "This legacy snapshot ends at backup time. Later corrections, deletions, revocations and receipts are outside the copy. Reconcile them before opening the restored profile or resuming linked provider sessions.",
    );
    await installProfile(args[0], args[1], action);
    console.log(resolve(args[1]));
  } else
    throw Error(
      "Use backup <legacy-metadata> <legacy-workspace> <new-backup>, or migrate|restore <backup> <new-destination>.",
    );
}
