import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const output = new URL("../build/bastion/", import.meta.url);
const inputs = [
  {
    name: "icon.icns",
    output: "icon.icns",
    sha256: "3a09d973f7bdc8ff388f479bb1705a32b4ffedb6e148a306d30977a41e3f6512",
  },
  {
    name: "icon.ico",
    output: "icon.ico",
    sha256: "59ffb0563f8b16a1c14f4d82b92429e34aa8c7aa0cc093c6fe1908001e3f63fb",
  },
  {
    name: "icon.png",
    output: "renderer/icon.png",
    sha256: "80c68133c6f1fe25104fa6a54a3513e6f25d851acfc670e5502308a5c505e952",
  },
];

function checksum(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function validCachedAsset(asset: (typeof inputs)[number]): Promise<boolean | null> {
  try {
    return checksum(await readFile(new URL(asset.output, output))) === asset.sha256;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

async function download(root: URL, name: string): Promise<Buffer> {
  const response = await fetch(new URL(name, root), {
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Bastion asset ${name} returned HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

async function writeAsset(path: string, bytes: Uint8Array): Promise<void> {
  const destination = new URL(path, output);
  const scratch = new URL(`${path}.${randomUUID()}.tmp`, output);
  await mkdir(new URL(`${dirname(path)}/`, output), { recursive: true });
  try {
    await writeFile(scratch, bytes, { flag: "wx" });
    await rename(scratch, destination);
  } finally {
    await rm(scratch, { force: true });
  }
}

const cached = await Promise.all(inputs.map(validCachedAsset));
if (cached.every(Boolean)) process.exit(0);

const local = process.env.BASTION_BRAND_DIR;
const remote = process.env.BASTION_BRAND_URL;
if (!local && !remote) {
  if (process.argv.includes("--optional") && cached.every((ready) => ready === null))
    process.exit(0);
  throw new Error(
    "Set BASTION_BRAND_DIR to the v1 asset folder or BASTION_BRAND_URL to its HTTPS directory.",
  );
}
function remoteSource(value: string): (name: string) => Promise<Buffer> {
  const url = new URL(`${value.replace(/\/+$/, "")}/`);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("BASTION_BRAND_URL must be a plain HTTPS directory URL.");
  }
  return (name) => download(url, name);
}
const source = local ? (name: string) => readFile(join(local, name)) : remoteSource(remote ?? "");

const files = await Promise.all(
  inputs.map(async (asset) => {
    const bytes = await source(asset.name);
    if (checksum(bytes) !== asset.sha256)
      throw new Error(`Bastion asset checksum mismatch: ${asset.name}`);
    return { path: asset.output, bytes };
  }),
);
await Promise.all(files.map((file) => writeAsset(file.path, file.bytes)));
