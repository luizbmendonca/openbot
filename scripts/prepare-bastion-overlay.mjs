import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const directory = process.argv[2];
const local = process.env.BASTION_MAIN_BRAND_DIR;
const remote = process.env.BASTION_MAIN_BRAND_URL;
if (!directory || (!local && !remote)) {
  throw new Error("Pass a build directory and set BASTION_MAIN_BRAND_DIR or BASTION_MAIN_BRAND_URL.");
}

const root = resolve(directory);
const manifest = JSON.parse(await readFile(new URL("../bastion-overlay.json", import.meta.url), "utf8"));
await stat(join(root, "package.json"));

function remoteSource(value) {
  const url = new URL(`${value.replace(/\/+$/, "")}/`);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("BASTION_MAIN_BRAND_URL must be a plain HTTPS directory URL.");
  }
  return async (file) => {
    const response = await fetch(new URL(file, url), {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Asset ${file} returned HTTP ${response.status}.`);
    return Buffer.from(await response.arrayBuffer());
  };
}

const read = local ? (file) => readFile(join(local, file)) : remoteSource(remote);
const filesByHash = new Map();
const files = [];
for (const { file, sha256 } of manifest) {
  if (
    !/^(build|apps\/(mobile|auth-api|browser-extension))\/[\w./@-]+\.(png|ico|icns)$/.test(file) ||
    file.split("/").some((segment) => segment === ".." || segment === "." || segment === "")
  ) {
    throw new Error(`Unexpected Bastion asset path: ${file}`);
  }
  let bytes = filesByHash.get(sha256);
  if (!bytes) {
    bytes = await read(file);
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
      throw new Error(`Checksum mismatch: ${file}`);
    }
    filesByHash.set(sha256, bytes);
  }
  files.push({ destination: join(root, file), bytes });
}

for (const { destination, bytes } of files) {
  const scratch = `${destination}.${randomUUID()}.tmp`;
  await mkdir(dirname(destination), { recursive: true });
  try {
    await writeFile(scratch, bytes, { flag: "wx" });
    await rename(scratch, destination);
  } finally {
    await rm(scratch, { force: true });
  }
}
