import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = fileURLToPath(new URL("../", import.meta.url));
const manifestFile = new URL("../bastion-overlay.json", import.meta.url);
const defaultUrl = "https://bastion-assets.bmn-luiz.chatgpt.site/main-v1/";
const scopes = {
  all: "",
  desktop: "build/",
  extension: "apps/browser-extension/",
  mobile: "apps/mobile/",
  web: "apps/auth-api/",
};

function remoteSource(value) {
  const url = new URL(`${value.replace(/\/+$/, "")}/`);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("BASTION_MAIN_BRAND_URL must be a plain HTTPS directory URL.");
  }
  return async (file) => {
    const path = file.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(new URL(path, url), {
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Asset ${file} returned HTTP ${response.status}.`);
    return Buffer.from(await response.arrayBuffer());
  };
}

function checksum(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function prepareOverlay(root, scope, cacheExisting = false) {
  if (!Object.hasOwn(scopes, scope)) throw new Error(`Unknown Bastion asset scope: ${scope}`);
  const local = process.env.BASTION_MAIN_BRAND_DIR;
  const read = local
    ? (file) => readFile(join(local, file))
    : remoteSource(process.env.BASTION_MAIN_BRAND_URL ?? defaultUrl);
  const manifest = JSON.parse(await readFile(manifestFile, "utf8"));
  const filesByHash = new Map();
  const files = [];
  for (const { file, sha256 } of manifest) {
    if (
      !/^(build|apps\/(mobile|auth-api|browser-extension))\/[\w./@-]+\.(png|ico|icns)$/.test(file) ||
      file.split("/").some((segment) => segment === ".." || segment === "." || segment === "")
    ) {
      throw new Error(`Unexpected Bastion asset path: ${file}`);
    }
    if (!file.startsWith(scopes[scope])) continue;
    const destination = join(root, file);
    if (cacheExisting) {
      try {
        const bytes = await readFile(destination);
        if (checksum(bytes) === sha256) {
          filesByHash.set(sha256, bytes);
          continue;
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    let bytes = filesByHash.get(sha256);
    if (!bytes) {
      bytes = await read(file);
      if (checksum(bytes) !== sha256) throw new Error(`Checksum mismatch: ${file}`);
      filesByHash.set(sha256, bytes);
    }
    files.push({ destination, bytes });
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
}

export default async function prepareDesktopIcons() {
  // Electron Builder calls this before packing resources and creating platform installers.
  await prepareOverlay(join(repository, ".openbot-build", "bastion"), "desktop", true);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , directory, scope = "all"] = process.argv;
  if (!directory) throw new Error("Pass a disposable build directory and optionally an asset scope.");
  const root = resolve(directory);
  await stat(join(root, "package.json"));
  await prepareOverlay(root, scope);
}
