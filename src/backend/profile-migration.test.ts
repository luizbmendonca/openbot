// @vitest-environment node
import { mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { backupLegacyProfile, installProfile } from "../../scripts/operator-profile";
import { BotStore } from "./bot-store";
import { MailboxStore } from "./mailbox-store";

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "openbot-migrate-")));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("D01 keeps session, ordered queue, attachments and rollback independent of the source", async () => {
  const meta = join(root, "source-meta");
  const store = new BotStore(meta, root);
  await store.initialize();
  await store.getOrCreate("chief");
  await store.setThreadId("chief", "original-session");
  const mailbox = new MailboxStore(meta, store.sharedRoot);
  await mailbox.initialize();
  const path = join(root, "note.txt");
  await writeFile(path, "IPÊ-27");
  const [draft] = await mailbox.prepareAttachments([path]);
  await mailbox.enqueue({
    sender: { kind: "user" },
    recipientBotIds: ["chief"],
    text: "correção",
    draftIds: [draft.id],
  });
  await mailbox.enqueue({ sender: { kind: "user" }, recipientBotIds: ["chief"], text: "pendente" });
  await mailbox.setPaused("chief", true);
  const before = mailbox.listQueue("chief");
  const sourceWorkspace = join(root, "OpenBot");
  const backup = join(root, "backup");
  const target = join(root, "fork");
  await backupLegacyProfile(meta, sourceWorkspace, backup);
  await backupLegacyProfile(meta, sourceWorkspace, backup);
  await rm(meta, { recursive: true });
  await rm(sourceWorkspace, { recursive: true });
  await Promise.all([
    installProfile(backup, target, "migrate"),
    installProfile(backup, target, "migrate"),
  ]);
  for (const mode of ["migrate", "restore"] as const) {
    const dir = mode === "restore" ? join(root, "rollback") : target;
    await installProfile(backup, dir, mode);
    const data = mode === "restore" ? join(dir, "metadata") : dir;
    const botStore = new BotStore(data, dir, mode === "restore" ? "OpenBot" : "Workspace");
    await botStore.initialize();
    expect(botStore.list()).toHaveLength(1);
    expect(botStore.list()[0]).toMatchObject({
      id: "chief",
      threadId: "original-session",
      workspacePath: join(dir, mode === "restore" ? "OpenBot" : "Workspace", "Bots", "chief"),
    });
    const mail = new MailboxStore(data, botStore.sharedRoot);
    await mail.initialize();
    expect(mail.listQueue("chief")).toEqual(before);
    const attachment = await mail.resolveAttachment(before.deliveries[0].attachments[0].id);
    if (!attachment) throw Error("Migrated attachment is missing.");
    expect(await readFile(attachment.path, "utf8")).toBe("IPÊ-27");
    await botStore.updatePreview("chief", "after migration");
    await installProfile(backup, dir, mode);
    await botStore.initialize();
    expect(botStore.list()[0].preview).toBe("after migration");
  }
  await writeFile(join(backup, "metadata", "bots.json"), "{}");
  await expect(installProfile(backup, join(root, "corrupt"), "migrate")).rejects.toThrow(
    "verification failed",
  );
  expect(await readdir(root)).not.toContain("corrupt");
});

it("refuses linked files and does not activate a partial profile", async () => {
  const meta = join(root, "metadata");
  const store = new BotStore(meta, root);
  await store.initialize();
  await symlink(meta, join(store.sharedRoot, "linked"), "dir");
  const out = join(root, "backup");
  await expect(backupLegacyProfile(meta, join(root, "OpenBot"), out)).rejects.toThrow(
    "ordinary files",
  );
  expect(await readdir(root)).not.toContain("backup");
});
