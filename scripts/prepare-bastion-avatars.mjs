import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";

const packUrl = "https://bastion-assets.bmn-luiz.chatgpt.site/avatars/v1/pack.json";
const expectedSha256 = "b603ecbe3cbd003afb38c9040d215096a65cf7f76b027ac7461d74a63670ec55";
const destination = new URL("../packages/brand/dist/bastion-avatar-pack.generated.json", import.meta.url);
const fallback = Buffer.from("null\n");

function matchesPack(bytes) {
  return createHash("sha256").update(bytes).digest("hex") === expectedSha256;
}

async function downloadPack() {
  const localPack = process.env.BASTION_AVATAR_PACK;
  if (localPack) return readFile(localPack);
  const response = await fetch(packUrl, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Bastion avatar pack returned HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

async function readExistingPack() {
  return readFile(destination).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
}

async function preparePack() {
  const existing = await readExistingPack();
  if (existing && matchesPack(existing)) return;

  let downloaded;
  try {
    downloaded = await downloadPack();
  } catch (error) {
    if (!process.argv.includes("--optional")) throw error;
  }
  if (downloaded && !matchesPack(downloaded)) throw new Error("Bastion avatar pack checksum mismatch.");
  await mkdir(new URL(".", destination), { recursive: true });
  const scratch = new URL(`${destination.href}.${randomUUID()}.tmp`);
  try {
    await writeFile(scratch, downloaded ?? fallback, { flag: "wx" });
    if (downloaded) {
      await rename(scratch, destination);
    } else {
      await installFallback(scratch);
    }
  } finally {
    await rm(scratch, { force: true });
  }
}

async function installFallback(scratch) {
  try {
    await link(scratch, destination);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const existing = await readExistingPack();
    if (existing && matchesPack(existing)) return;
    if (!existing?.equals(fallback)) throw new Error("Existing Bastion avatar pack checksum mismatch.");
  }
  console.warn("Bastion avatar pack unavailable. This setup uses legacy avatars until the pack is prepared.");
}

await preparePack();
