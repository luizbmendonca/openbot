import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Bastion brand art is not committed. It is downloaded from the public catalog at build time and
 * accepted only when its SHA-256 matches the pinned value. See docs/brand/bastion/BUILD.md.
 */
export const DEFAULT_BRAND_URL = "https://bastion-assets.bmn-luiz.chatgpt.site/v1/";
export const DEFAULT_AVATAR_PACK_URL =
  "https://bastion-assets.bmn-luiz.chatgpt.site/avatars/v1/pack.json";
export const AVATAR_PACK_SHA256 =
  "b603ecbe3cbd003afb38c9040d215096a65cf7f76b027ac7461d74a63670ec55";

export interface BrandAsset {
  /** File name in the catalog directory (or BASTION_BRAND_DIR). */
  name: string;
  /** Path relative to the output directory. */
  output: string;
  sha256: string;
}

/** Pinned SHA-256 of the published icon.icns. */
export const BASTION_ICNS_SHA256 =
  "3a09d973f7bdc8ff388f479bb1705a32b4ffedb6e148a306d30977a41e3f6512";

export const BASTION_ICON_ASSETS: readonly BrandAsset[] = [
  {
    name: "icon.icns",
    output: "icon.icns",
    sha256: BASTION_ICNS_SHA256,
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

export type BrandEnvironment = Partial<
  Record<
    | "BASTION_BRAND_DIR"
    | "BASTION_BRAND_URL"
    | "BASTION_BRAND_CHECKSUMS"
    | "BASTION_AVATAR_PACK"
    | "BASTION_AVATAR_PACK_URL"
    | "BASTION_AVATAR_PACK_SHA256",
    string
  >
>;

/** Per-request timeout for the default catalog in optional mode (dev, build, postinstall). */
const OPTIONAL_DOWNLOAD_TIMEOUT_MS = 8_000;
const STRICT_DOWNLOAD_TIMEOUT_MS = 15_000;

interface CommonOptions {
  /**
   * Optional mode (dev, build, postinstall) downloads from the default catalog when no source is
   * configured, and falls back to the built-in art with one warning if that download fails or does
   * not verify. A configured source (env) still fails loudly. Strict mode always fails loudly.
   */
  optional: boolean;
  env: BrandEnvironment;
  fetch?: typeof fetch;
  log?: (message: string) => void;
}

export interface PrepareAssetsOptions extends CommonOptions {
  outputDir: string;
  assets?: readonly BrandAsset[];
}

export type PrepareResult = "cached" | "prepared" | "skipped";

export function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function prepareBastionAssets(options: PrepareAssetsOptions): Promise<PrepareResult> {
  const log = options.log ?? console.warn;
  const assets = await withChecksumOverrides(
    options.assets ?? BASTION_ICON_ASSETS,
    options.env.BASTION_BRAND_CHECKSUMS,
    options.optional,
    log,
  );
  const cached = await Promise.all(
    assets.map((asset) => cachedState(join(options.outputDir, asset.output), asset.sha256)),
  );
  if (cached.every((state) => state === "valid")) return "cached";

  const local = options.env.BASTION_BRAND_DIR;
  const remote = options.env.BASTION_BRAND_URL;
  const fallBack = options.optional && !local && !remote;
  const fetchImpl = options.fetch ?? fetch;
  const read = local
    ? (name: string) => readFile(join(local, name))
    : remoteDirectory(
        remote || DEFAULT_BRAND_URL,
        "BASTION_BRAND_URL",
        fetchImpl,
        timeoutFor(fallBack),
      );
  let files: { path: string; bytes: Buffer }[];
  try {
    files = await Promise.all(
      assets.map(async (asset) => {
        const bytes = await read(asset.name);
        if (sha256(bytes) !== asset.sha256) {
          throw new Error(`Bastion asset checksum mismatch: ${asset.name}`);
        }
        return { path: join(options.outputDir, asset.output), bytes };
      }),
    );
  } catch (error) {
    if (!fallBack) throw error;
    // Never keep unverified art around: the renderer and the window would show it.
    await Promise.all(
      assets.map((asset, index) =>
        cached[index] === "invalid"
          ? rm(join(options.outputDir, asset.output), { force: true })
          : undefined,
      ),
    );
    log(`Bastion brand assets unavailable (${describe(error)}); using the built-in fallback mark.`);
    return "skipped";
  }
  await Promise.all(files.map((file) => writeAtomically(file.path, file.bytes)));
  return "prepared";
}

export interface PrepareAvatarPackOptions extends CommonOptions {
  destination: string;
  sha256?: string;
}

export type PrepareAvatarPackResult = "cached" | "prepared" | "unavailable";

const UNAVAILABLE_PACK = Buffer.from("null\n");

/**
 * Writes the verified avatar pack JSON to `destination`, or the JSON literal `null` when the pack
 * is unavailable in optional mode, so the renderer falls back to its built-in silhouettes.
 */
export async function prepareBastionAvatarPack(
  options: PrepareAvatarPackOptions,
): Promise<PrepareAvatarPackResult> {
  const log = options.log ?? console.warn;
  let expected = options.sha256 ?? AVATAR_PACK_SHA256;
  const override = options.env.BASTION_AVATAR_PACK_SHA256;
  if (override) {
    refuseStrictOverride("BASTION_AVATAR_PACK_SHA256", options.optional);
    expected = requireSha256(override, "BASTION_AVATAR_PACK_SHA256");
    log("BASTION_AVATAR_PACK_SHA256 overrides the pinned avatar pack checksum.");
  }
  const existing = await readOptional(options.destination);
  if (existing && sha256(existing) === expected) return "cached";

  const local = options.env.BASTION_AVATAR_PACK;
  const remote = options.env.BASTION_AVATAR_PACK_URL;
  const fallBack = options.optional && !local && !remote;
  let bytes: Buffer;
  try {
    bytes = local
      ? await readFile(local)
      : await download(
          plainHttpsUrl(remote || DEFAULT_AVATAR_PACK_URL, "BASTION_AVATAR_PACK_URL"),
          options.fetch ?? fetch,
          timeoutFor(fallBack),
        );
    if (sha256(bytes) !== expected) throw new Error("Bastion avatar pack checksum mismatch.");
  } catch (error) {
    if (!fallBack) throw error;
    if (!existing?.equals(UNAVAILABLE_PACK)) {
      await writeAtomically(options.destination, UNAVAILABLE_PACK);
    }
    log(
      `Bastion avatar pack unavailable (${describe(error)}); agents use the built-in silhouettes.`,
    );
    return "unavailable";
  }
  await writeAtomically(options.destination, bytes);
  return "prepared";
}

function timeoutFor(optionalDefault: boolean): number {
  return optionalDefault ? OPTIONAL_DOWNLOAD_TIMEOUT_MS : STRICT_DOWNLOAD_TIMEOUT_MS;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withChecksumOverrides(
  assets: readonly BrandAsset[],
  checksumsPath: string | undefined,
  optional: boolean,
  log: (message: string) => void,
): Promise<readonly BrandAsset[]> {
  if (!checksumsPath) return assets;
  refuseStrictOverride("BASTION_BRAND_CHECKSUMS", optional);
  const parsed: unknown = JSON.parse(await readFile(checksumsPath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("BASTION_BRAND_CHECKSUMS must name a JSON object of file name to SHA-256.");
  }
  const overrides = parsed as Record<string, unknown>;
  log("BASTION_BRAND_CHECKSUMS overrides the pinned brand asset checksums.");
  return assets.map((asset) => {
    const value = overrides[asset.name];
    return value === undefined
      ? asset
      : { ...asset, sha256: requireSha256(value, `BASTION_BRAND_CHECKSUMS ${asset.name}`) };
  });
}

/**
 * Strict mode builds release artifacts, which must ship exactly the pinned art. Checksum overrides
 * exist only for local optional builds that test unpublished art.
 */
function refuseStrictOverride(name: string, optional: boolean): void {
  if (!optional) {
    throw new Error(
      `${name} is not allowed in strict mode; release builds use the pinned checksums.`,
    );
  }
}

function requireSha256(value: unknown, label: string): string {
  if (typeof value !== "string" || !/^[a-f\d]{64}$/i.test(value)) {
    throw new Error(`${label} must be a hex SHA-256.`);
  }
  return value.toLowerCase();
}

async function cachedState(
  path: string,
  expected: string,
): Promise<"valid" | "invalid" | "missing"> {
  const bytes = await readOptional(path);
  if (!bytes) return "missing";
  return sha256(bytes) === expected ? "valid" : "invalid";
}

async function readOptional(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

function plainHttpsUrl(value: string, label: string): URL {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error(`${label} must be a plain HTTPS URL.`);
  }
  return url;
}

function remoteDirectory(
  value: string,
  label: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): (name: string) => Promise<Buffer> {
  const root = plainHttpsUrl(`${value.replace(/\/+$/, "")}/`, label);
  return (name) => download(new URL(name, root), fetchImpl, timeoutMs);
}

async function download(url: URL, fetchImpl: typeof fetch, timeoutMs: number): Promise<Buffer> {
  const response = await fetchImpl(url, {
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Bastion asset ${url.href} returned HTTP ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

async function writeAtomically(path: string, bytes: Uint8Array): Promise<void> {
  const scratch = `${path}.${randomUUID()}.tmp`;
  await mkdir(dirname(path), { recursive: true });
  try {
    await writeFile(scratch, bytes, { flag: "wx" });
    await rename(scratch, path);
  } finally {
    await rm(scratch, { force: true });
  }
}
