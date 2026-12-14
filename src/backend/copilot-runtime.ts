import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { createGunzip } from "node:zlib";
import {
  CodexCliError,
  type CopilotCliInfo,
  type CopilotCliLookup,
  resolveCopilotCli,
} from "./cli";

/**
 * The Copilot runtime Bastion downloads when no compatible Copilot CLI is installed: the platform
 * package of the bundled @github/copilot-sdk, pinned by version and npm integrity. A test fails
 * when the SDK is bumped without updating this table.
 */
export const COPILOT_RUNTIME_VERSION = "1.0.34";
/** The CLI version that runtime carries (the SDK's `copilotCliVersion`). */
export const COPILOT_RUNTIME_CLI_VERSION = "1.0.112";
export const COPILOT_RUNTIME_DOWNLOAD_SIZE = "85 MB";

export type CopilotRuntimePlatform =
  | "darwin-arm64"
  | "darwin-x64"
  | "win32-x64"
  | "win32-arm64"
  | "linux-x64"
  | "linux-arm64"
  | "linuxmusl-x64"
  | "linuxmusl-arm64";

export interface CopilotRuntimePackage {
  url: string;
  integrity: string;
}

const REGISTRY = "https://registry.npmjs.org/@github";

function runtimePackage(platform: CopilotRuntimePlatform, integrity: string) {
  const name = `copilot-sdk-${platform}`;
  return { url: `${REGISTRY}/${name}/-/${name}-${COPILOT_RUNTIME_VERSION}.tgz`, integrity };
}

export const COPILOT_RUNTIME_PACKAGES: Readonly<
  Record<CopilotRuntimePlatform, CopilotRuntimePackage>
> = {
  "darwin-arm64": runtimePackage(
    "darwin-arm64",
    "sha512-zJDSa0Psmtvv2Sn394wqel1AMuzaM/Bm+8rFOw9mLO/bXzPmUIKUutNcn4RkRz3FTxnbeB/914VwL7KB4IFRZQ==",
  ),
  "darwin-x64": runtimePackage(
    "darwin-x64",
    "sha512-bRnCZBbSnkLpKfHEO3harCa1UXwUIDG/tCuwCLhAIUrC9A6vK4Dr7uMPGqPXN+47A3Zpzk/5JmadczY1S0UQdQ==",
  ),
  "win32-x64": runtimePackage(
    "win32-x64",
    "sha512-d8H8C/UBgx06JILbn+AaxpjNlygi2M48T4rHBufiDYHZIeqdGkNk4Idh9dDAYM/Vze1QXS75I7kgzoBa+p49qw==",
  ),
  "win32-arm64": runtimePackage(
    "win32-arm64",
    "sha512-UEpFWlJyaBhTr12JOrFKF6Pp2ydQoLzWSs+t26OJhNDKOcoJ0O/85iIFHJx+/PN/b6FsF/gcsTPdhVeM5aq6Fg==",
  ),
  "linux-x64": runtimePackage(
    "linux-x64",
    "sha512-/3BS48gnx1mEfXXkCO/reFZudVdEb3+BOG+h7SdC/zg25wHg5FvDR0zesNYFfv47W9zOGo6SInVnKf9O1MhJ7g==",
  ),
  "linux-arm64": runtimePackage(
    "linux-arm64",
    "sha512-T1UWVZLQ/6yQIoXvLEepNqLi+15+BxBkkyQW4BbN1n+WJ6SMcUJFVBOVIXXbDFhG7e+xLL2ITzRBS/oRZH06Xw==",
  ),
  "linuxmusl-x64": runtimePackage(
    "linuxmusl-x64",
    "sha512-Ahe0w7JkW40cWtVd1BD2O4AsWzVB2yQw9dcgTuE5hHv1esLNHzun2BKr+kU+ueSFr/tRbJR8EF6UbtGcaYSbmA==",
  ),
  "linuxmusl-arm64": runtimePackage(
    "linuxmusl-arm64",
    "sha512-l5U3Z2/vzPXaKLbmiP0b2iX5Y29lfL+ZhCfHQyaZu/jW2otlF8TjhHedFiSDC2u1fQVfiIRM+L5vpcboLP0/yA==",
  ),
};

const MARKER_FILE = "bastion-runtime.json";
const MAX_DOWNLOAD_BYTES = 256 * 1024 * 1024;
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const STALE_TEMP_MS = 60 * 60 * 1000;
/** A failed install is not retried on every use: only after this, or when the person asks. */
export const COPILOT_RUNTIME_RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const INCOMPATIBLE_FILE = "incompatible-cli.json";

export type FetchLike = (
  url: string,
  init: { signal: AbortSignal; redirect: "manual" },
) => Promise<Response>;
/** Redirects the runtime download follows itself, each only to another HTTPS URL. */
const MAX_REDIRECTS = 5;
export type RuntimeReporter = (message: string) => void;

export function copilotRuntimePlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  musl: boolean = isMusl(platform),
): CopilotRuntimePlatform | null {
  if (arch !== "x64" && arch !== "arm64") return null;
  if (platform === "linux") return musl ? `linuxmusl-${arch}` : `linux-${arch}`;
  if (platform !== "darwin" && platform !== "win32") return null;
  return `${platform}-${arch}`;
}

function isMusl(platform: NodeJS.Platform): boolean {
  if (platform !== "linux") return false;
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } };
  return report?.header?.glibcVersionRuntime === undefined;
}

export interface CopilotRuntimeInstallerOptions {
  /** Where runtimes are installed, normally `<userData>/copilot-runtime`. */
  rootDirectory: string;
  /** Electron's net.fetch in the app, so system and corporate proxies apply. */
  fetch?: FetchLike;
  /** Detected on first use when omitted, never at construction. */
  platform?: CopilotRuntimePlatform | null;
  packages?: Readonly<Record<CopilotRuntimePlatform, CopilotRuntimePackage>>;
  now?: () => number;
}

/**
 * Downloads, verifies and installs the pinned Copilot runtime into Bastion's own data folder. The
 * archive is checked against its sha512 before anything is extracted, extraction refuses paths
 * outside the target and links, and the install becomes visible only by one atomic rename.
 */
export class CopilotRuntimeInstaller {
  readonly #root: string;
  readonly #fetch: FetchLike;
  #platform: CopilotRuntimePlatform | null | undefined;
  readonly #packages: Readonly<Record<CopilotRuntimePlatform, CopilotRuntimePackage>>;
  readonly #now: () => number;
  #install: Promise<CopilotCliInfo> | null = null;
  #abort: AbortController | null = null;
  #cancelled = false;
  #failure: { error: CodexCliError; at: number } | null = null;
  /** When the last download began, failed or not: an implicit reinstall waits out the cooldown. */
  #lastAttemptAt: number | null = null;
  /** The person asked to retry: the next ensure() may download even within the cooldown. */
  #retryAllowed = false;

  constructor(options: CopilotRuntimeInstallerOptions) {
    this.#root = options.rootDirectory;
    this.#fetch = options.fetch ?? ((url, init) => fetch(url, init));
    this.#platform = options.platform;
    this.#packages = options.packages ?? COPILOT_RUNTIME_PACKAGES;
    this.#now = options.now ?? Date.now;
  }

  get rootDirectory(): string {
    return this.#root;
  }

  get #resolvedPlatform(): CopilotRuntimePlatform | null {
    if (this.#platform === undefined) this.#platform = copilotRuntimePlatform();
    return this.#platform;
  }

  get supported(): boolean {
    return this.#resolvedPlatform !== null;
  }

  get installDirectory(): string | null {
    const platform = this.#resolvedPlatform;
    return platform ? join(this.#root, `${COPILOT_RUNTIME_VERSION}-${platform}`) : null;
  }

  /** The installed runtime, or null; never downloads. */
  async installed(): Promise<CopilotCliInfo | null> {
    const platform = this.#resolvedPlatform;
    const directory = this.installDirectory;
    if (!platform || !directory) return null;
    return verifyInstall(directory, platform, this.#packages[platform].integrity);
  }

  /**
   * Returns the installed runtime, downloading it once; concurrent calls share one download. A
   * failed install is reported again without downloading until the cooldown passes or
   * `allowRetry()` is called (the person asked to retry). An install that vanished or was damaged
   * is downloaded again implicitly at most once per cooldown as well.
   */
  ensure(report: RuntimeReporter = () => undefined): Promise<CopilotCliInfo> {
    if (this.#cancelled) return Promise.reject(cancelledError());
    this.#install ??= this.#ensure(report).finally(() => {
      this.#install = null;
    });
    return this.#install;
  }

  /** The person asked to retry: a failed or missing install may be downloaded at once. */
  allowRetry(): void {
    this.#failure = null;
    this.#retryAllowed = true;
  }

  /** Stops a download in flight (the app is quitting); no download starts until resume(). */
  cancel(): void {
    this.#cancelled = true;
    this.#abort?.abort();
  }

  /** The app started again after cancel(). */
  resume(): void {
    this.#cancelled = false;
  }

  async #ensure(report: RuntimeReporter): Promise<CopilotCliInfo> {
    const platform = this.#resolvedPlatform;
    const directory = this.installDirectory;
    if (!platform || !directory) {
      throw new CodexCliError(
        "GitHub Copilot CLI was not found, and Bastion has no Copilot runtime for this computer. Install the Copilot CLI, run `copilot login`, then check again in Providers.",
        "missing",
      );
    }
    const pinned = this.#packages[platform];
    const explicit = this.#retryAllowed;
    this.#retryAllowed = false;
    const existing = await verifyInstall(directory, platform, pinned.integrity);
    if (existing) {
      this.#failure = null;
      return existing;
    }
    if (this.#cancelled) throw cancelledError();
    if (!explicit) {
      const failure = this.#failure;
      if (failure && this.#now() - failure.at < COPILOT_RUNTIME_RETRY_COOLDOWN_MS) {
        throw failure.error;
      }
      // A runtime that disappeared soon after the last download is not fetched again by itself.
      if (
        this.#lastAttemptAt !== null &&
        this.#now() - this.#lastAttemptAt < COPILOT_RUNTIME_RETRY_COOLDOWN_MS
      ) {
        throw new CodexCliError(
          "The Copilot runtime is missing or damaged. Use Retry to download it again.",
          "invalid",
        );
      }
    }
    this.#lastAttemptAt = this.#now();
    try {
      const installed = await this.#download(platform, directory, report);
      this.#failure = null;
      return installed;
    } catch (error) {
      const failed = installError(error, this.#cancelled);
      if (!this.#cancelled) this.#failure = { error: failed, at: this.#now() };
      throw failed;
    }
  }

  async #download(
    platform: CopilotRuntimePlatform,
    directory: string,
    report: RuntimeReporter,
  ): Promise<CopilotCliInfo> {
    const pinned = this.#packages[platform];
    const abort = new AbortController();
    this.#abort = abort;
    await mkdir(this.#root, { recursive: true });
    await removeStaleTemporaries(this.#root);
    const token = randomUUID();
    const archive = join(this.#root, `.download-${token}.tgz`);
    const staging = join(this.#root, `.staging-${token}`);
    try {
      const label = `Downloading the Copilot runtime (${COPILOT_RUNTIME_DOWNLOAD_SIZE})…`;
      report(label);
      await downloadVerified(this.#fetch, pinned, archive, abort.signal, (percent) =>
        report(`${label} ${percent}%`),
      );
      report("Installing the Copilot runtime…");
      await mkdir(staging);
      await extractTarGz(archive, staging, abort.signal);
      const executable = join(staging, ...runtimeExecutable(platform));
      await requireFile(executable);
      await requireFile(join(staging, "prebuilds", platform, "runtime.node"));
      if (!platform.startsWith("win32")) await chmod(executable, 0o755);
      const files = await listFiles(staging);
      await writeFile(
        join(staging, MARKER_FILE),
        `${JSON.stringify({ version: COPILOT_RUNTIME_VERSION, platform, integrity: pinned.integrity, files })}\n`,
      );
      if (abort.signal.aborted) throw cancelledError();
      await rm(directory, { recursive: true, force: true });
      try {
        await rename(staging, directory);
      } catch (error) {
        // Another Bastion process may have finished the same install first.
        const raced = await verifyInstall(directory, platform, pinned.integrity);
        if (!raced) throw error;
      }
      const installed = await verifyInstall(directory, platform, pinned.integrity);
      if (!installed) throw new Error("The installed Copilot runtime is incomplete.");
      return installed;
    } catch (error) {
      throw installError(error, abort.signal.aborted);
    } finally {
      if (this.#abort === abort) this.#abort = null;
      await Promise.all([
        rm(archive, { force: true }).catch(() => undefined),
        rm(staging, { recursive: true, force: true }).catch(() => undefined),
      ]);
    }
  }
}

function runtimeExecutable(platform: CopilotRuntimePlatform): string[] {
  return [
    "prebuilds",
    platform,
    platform.startsWith("win32") ? "copilot-runtime.exe" : "copilot-runtime",
  ];
}

async function verifyInstall(
  directory: string,
  platform: CopilotRuntimePlatform,
  integrity: string,
): Promise<CopilotCliInfo | null> {
  try {
    const marker = JSON.parse(await readFile(join(directory, MARKER_FILE), "utf8")) as Record<
      string,
      unknown
    >;
    if (
      marker.version !== COPILOT_RUNTIME_VERSION ||
      marker.platform !== platform ||
      marker.integrity !== integrity ||
      !isRecord(marker.files)
    ) {
      return null;
    }
    const files = marker.files;
    const executable = join(directory, ...runtimeExecutable(platform));
    const required = [runtimeExecutable(platform), ["prebuilds", platform, "runtime.node"]];
    if (required.some((path) => typeof files[path.join("/")] !== "number")) return null;
    // Every extracted file must still be there at its installed size.
    const sizes = await Promise.all(
      Object.entries(files).map(async ([path, size]) => {
        if (typeof size !== "number" || path.split("/").includes("..")) return false;
        const info = await stat(join(directory, ...path.split("/")));
        return info.isFile() && info.size === size;
      }),
    );
    if (sizes.includes(false)) return null;
    await requireFile(executable);
    await requireFile(join(directory, "prebuilds", platform, "runtime.node"));
    if (!platform.startsWith("win32")) {
      const mode = (await stat(executable)).mode;
      if ((mode & 0o111) === 0) await chmod(executable, mode | 0o755);
    }
    return { executable, version: COPILOT_RUNTIME_CLI_VERSION, source: "managed" };
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every regular file under `root`, by its `/`-separated relative path, with its size. */
async function listFiles(root: string): Promise<Record<string, number>> {
  const files: Record<string, number> = {};
  const walk = async (directory: string, prefix: string[]): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path, [...prefix, entry.name]);
      else if (entry.isFile()) files[[...prefix, entry.name].join("/")] = (await stat(path)).size;
    }
  };
  await walk(root, []);
  return files;
}

async function requireFile(path: string): Promise<void> {
  const info = await stat(path);
  if (!info.isFile() || info.size === 0) throw new Error(`Missing runtime file: ${path}`);
}

async function removeStaleTemporaries(root: string): Promise<void> {
  const entries = await readdir(root).catch(() => [] as string[]);
  const now = Date.now();
  await Promise.all(
    entries
      .filter((name) => name.startsWith(".download-") || name.startsWith(".staging-"))
      .map(async (name) => {
        const path = join(root, name);
        const info = await stat(path).catch(() => null);
        if (info && now - info.mtimeMs > STALE_TEMP_MS) {
          await rm(path, { recursive: true, force: true }).catch(() => undefined);
        }
      }),
  );
}

export class CopilotRuntimeIntegrityError extends Error {
  constructor() {
    super("The downloaded Copilot runtime did not match its expected checksum.");
    this.name = "CopilotRuntimeIntegrityError";
  }
}

export class CopilotRuntimeArchiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CopilotRuntimeArchiveError";
  }
}

function cancelledError(): CodexCliError {
  return new CodexCliError("The Copilot runtime download was cancelled.", "invalid");
}

function installError(error: unknown, aborted: boolean): CodexCliError {
  if (aborted) return cancelledError();
  if (error instanceof CodexCliError) return error;
  if (error instanceof CopilotRuntimeIntegrityError) {
    return new CodexCliError(
      "The downloaded Copilot runtime failed its integrity check and was discarded. Use Retry to try again.",
      "invalid",
    );
  }
  if (error instanceof CopilotRuntimeArchiveError) {
    return new CodexCliError(
      `The Copilot runtime archive was rejected: ${error.message} Use Retry to try again.`,
      "invalid",
    );
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new CodexCliError(
    `Could not download the Copilot runtime (${detail}). Check your internet connection and the permissions of Bastion's data folder, then use Retry.`,
    "invalid",
  );
}

async function downloadVerified(
  fetchImpl: FetchLike,
  pinned: CopilotRuntimePackage,
  destination: string,
  signal: AbortSignal,
  progress: (percent: number) => void,
): Promise<void> {
  if (new URL(pinned.url).protocol !== "https:") {
    throw new Error("The Copilot runtime must be downloaded over HTTPS.");
  }
  const [algorithm, expected] = splitIntegrity(pinned.integrity);
  const response = await fetchHttpsOnly(fetchImpl, pinned.url, signal);
  const refuse = async (message: string): Promise<never> => {
    // Release the connection instead of leaving the unread body open.
    await response.body?.cancel().catch(() => undefined);
    throw new Error(message);
  };
  if (!response.ok || !response.body) await refuse(`HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  if (total > MAX_DOWNLOAD_BYTES) await refuse("download is larger than expected");

  const hash = createHash(algorithm);
  const file = await open(destination, "wx", 0o600);
  let received = 0;
  let reported = 0;
  try {
    const body = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>, {
      signal,
    });
    for await (const chunk of body as AsyncIterable<Buffer>) {
      received += chunk.length;
      if (received > MAX_DOWNLOAD_BYTES) throw new Error("download is larger than expected");
      hash.update(chunk);
      await file.write(chunk);
      if (total > 0) {
        const percent = Math.min(99, Math.floor((received / total) * 100));
        if (percent >= reported + 5) {
          reported = percent;
          progress(percent);
        }
      }
    }
  } finally {
    await file.close();
  }
  if (hash.digest("base64") !== expected) throw new CopilotRuntimeIntegrityError();
}

/**
 * Fetches with redirects handled here, not by the fetch implementation: Electron's net.fetch does
 * not report a reliable final `response.url`, so each hop is checked before it is followed. Only
 * HTTPS locations are followed, at most MAX_REDIRECTS times.
 */
async function fetchHttpsOnly(
  fetchImpl: FetchLike,
  url: string,
  signal: AbortSignal,
): Promise<Response> {
  let current = url;
  for (let hops = 0; ; hops += 1) {
    const response = await fetchImpl(current, { signal, redirect: "manual" });
    // A standard fetch reports a manual redirect as opaque (status 0, no location): refused below.
    // `response.type` is not checked: net.fetch does not report it correctly.
    const isRedirect = response.status === 0 || (response.status >= 300 && response.status < 400);
    if (!isRedirect) return response;
    await response.body?.cancel().catch(() => undefined);
    const location = response.headers.get("location");
    if (!location) throw new Error("The Copilot runtime download redirected without a location.");
    const next = new URL(location, current);
    if (next.protocol !== "https:") throw new Error("The Copilot runtime download left HTTPS.");
    if (hops >= MAX_REDIRECTS)
      throw new Error("The Copilot runtime download redirected too often.");
    current = next.href;
  }
}

function splitIntegrity(integrity: string): ["sha512", string] {
  const match = integrity.match(/^sha512-([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error("Unsupported runtime integrity.");
  return ["sha512", match[1]];
}

/**
 * Extracts a gzip tar archive into an empty directory, dropping the archive's first path segment
 * (npm's `package/`). Regular files and directories only: links, devices and any path that is
 * absolute or leaves the target are refused, and existing files are never overwritten.
 */
export async function extractTarGz(
  archive: string,
  destination: string,
  signal?: AbortSignal,
): Promise<void> {
  const root = resolve(destination);
  const input = createReadStream(archive).pipe(createGunzip());
  const reader = new ChunkReader(input[Symbol.asyncIterator]() as AsyncIterator<Buffer>);
  let extracted = 0;
  let entries = 0;
  let longName: string | null = null;
  let paxPath: string | null = null;
  let paxSize: number | null = null;
  try {
    for (;;) {
      if (signal?.aborted) throw cancelledError();
      const header = await reader.exact(512);
      if (!header || header.every((byte) => byte === 0)) break;
      verifyChecksum(header);
      const type = String.fromCharCode(header[156] || 0x30);
      const size = paxSize ?? readOctal(header, 124, 12);
      const padded = Math.ceil(size / 512) * 512;

      if (type === "x" || type === "g" || type === "L") {
        if (size > 1024 * 1024) throw new CopilotRuntimeArchiveError("oversized metadata entry.");
        const data = (await reader.exact(padded, true)) as Buffer;
        const content = data.subarray(0, size);
        if (type === "L") longName = content.toString("utf8").replace(/\0.*$/su, "");
        if (type === "x") ({ path: paxPath, size: paxSize } = parsePax(content));
        continue;
      }

      const name = longName ?? paxPath ?? readName(header);
      longName = null;
      paxPath = null;
      paxSize = null;
      entries += 1;
      if (entries > MAX_ENTRIES) throw new CopilotRuntimeArchiveError("too many entries.");
      const target = safeTarget(root, name);

      if (type === "5") {
        if (target) await mkdir(target, { recursive: true });
        await reader.skip(padded);
        continue;
      }
      if (type !== "0" && type !== "7") {
        throw new CopilotRuntimeArchiveError(`unsupported entry type for ${name}.`);
      }
      extracted += size;
      if (extracted > MAX_EXTRACTED_BYTES) {
        throw new CopilotRuntimeArchiveError("archive expands beyond its limit.");
      }
      if (!target) throw new CopilotRuntimeArchiveError(`invalid file entry ${name}.`);
      await mkdir(resolve(target, ".."), { recursive: true });
      const mode = readOctal(header, 100, 8);
      const file = await open(target, "wx", mode & 0o111 ? 0o755 : 0o644).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new CopilotRuntimeArchiveError(`duplicate entry ${name}.`);
          }
          throw error;
        },
      );
      try {
        for await (const chunk of reader.stream(size)) await file.write(chunk);
      } finally {
        await file.close();
      }
      await reader.skip(padded - size);
    }
  } finally {
    input.destroy();
  }
}

function safeTarget(root: string, name: string): string | null {
  if (
    !name ||
    name.includes("\0") ||
    name.includes("\\") ||
    name.startsWith("/") ||
    /^[A-Za-z]:/u.test(name)
  ) {
    throw new CopilotRuntimeArchiveError(`unsafe path ${JSON.stringify(name)}.`);
  }
  const segments = name.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.includes("..")) {
    throw new CopilotRuntimeArchiveError(`unsafe path ${JSON.stringify(name)}.`);
  }
  const inside = segments.slice(1);
  if (inside.length === 0) return null;
  const target = resolve(root, ...inside);
  const fromRoot = relative(root, target);
  if (!fromRoot || fromRoot.startsWith(`..${sep}`) || fromRoot === ".." || isAbsolute(fromRoot)) {
    throw new CopilotRuntimeArchiveError(`unsafe path ${JSON.stringify(name)}.`);
  }
  return target;
}

function verifyChecksum(header: Buffer): void {
  const stored = readOctal(header, 148, 8);
  let sum = 0;
  for (let index = 0; index < 512; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : header[index];
  }
  if (sum !== stored) throw new CopilotRuntimeArchiveError("corrupt header.");
}

function readOctal(header: Buffer, offset: number, length: number): number {
  const field = header.subarray(offset, offset + length);
  if (field[0] & 0x80) throw new CopilotRuntimeArchiveError("unsupported numeric field.");
  const text = field
    .toString("ascii")
    .replace(/[\0 ]+$/u, "")
    .trim();
  if (!text) return 0;
  if (!/^[0-7]+$/u.test(text)) throw new CopilotRuntimeArchiveError("corrupt header.");
  return Number.parseInt(text, 8);
}

function readName(header: Buffer): string {
  const name = cString(header.subarray(0, 100));
  const ustar = header.subarray(257, 262).toString("ascii") === "ustar";
  const prefix = ustar ? cString(header.subarray(345, 500)) : "";
  return prefix ? `${prefix}/${name}` : name;
}

function cString(buffer: Buffer): string {
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end === -1 ? buffer.length : end).toString("utf8");
}

function parsePax(content: Buffer): { path: string | null; size: number | null } {
  let path: string | null = null;
  let size: number | null = null;
  let offset = 0;
  while (offset < content.length) {
    const space = content.indexOf(0x20, offset);
    if (space === -1) break;
    const length = Number(content.subarray(offset, space).toString("ascii"));
    if (!Number.isInteger(length) || length <= 0) {
      throw new CopilotRuntimeArchiveError("corrupt extended header.");
    }
    const record = content.subarray(space + 1, offset + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    const key = record.slice(0, equals);
    const value = record.slice(equals + 1);
    if (key === "path") path = value;
    if (key === "size") {
      if (!/^\d+$/u.test(value)) throw new CopilotRuntimeArchiveError("corrupt extended header.");
      size = Number(value);
    }
    if (key === "linkpath") throw new CopilotRuntimeArchiveError("links are not allowed.");
    offset += length;
  }
  return { path, size };
}

class ChunkReader {
  readonly #source: AsyncIterator<Buffer>;
  #pending: Buffer = Buffer.alloc(0);

  constructor(source: AsyncIterator<Buffer>) {
    this.#source = source;
  }

  async #fill(): Promise<boolean> {
    const next = await this.#source.next();
    if (next.done) return false;
    this.#pending = this.#pending.length
      ? Buffer.concat([this.#pending, next.value])
      : Buffer.from(next.value);
    return true;
  }

  /** Exactly `size` bytes; null at a clean end of input unless `required`. */
  async exact(size: number, required = false): Promise<Buffer | null> {
    while (this.#pending.length < size) {
      if (!(await this.#fill())) {
        if (this.#pending.length === 0 && !required) return null;
        throw new CopilotRuntimeArchiveError("archive is truncated.");
      }
    }
    const out = this.#pending.subarray(0, size);
    this.#pending = this.#pending.subarray(size);
    return out;
  }

  async *stream(size: number): AsyncGenerator<Buffer> {
    let remaining = size;
    while (remaining > 0) {
      if (this.#pending.length === 0 && !(await this.#fill())) {
        throw new CopilotRuntimeArchiveError("archive is truncated.");
      }
      const take = this.#pending.subarray(0, Math.min(remaining, this.#pending.length));
      this.#pending = this.#pending.subarray(take.length);
      remaining -= take.length;
      yield take;
    }
  }

  async skip(size: number): Promise<void> {
    for await (const _chunk of this.stream(size)) {
      // Discard padding and directory payloads.
    }
  }
}

export interface CopilotRuntimeResolverOptions {
  installer: CopilotRuntimeInstaller;
  /** Finds the user's own Copilot CLI; defaults to the PATH and known install locations. */
  resolveInstalled?: (lookup?: CopilotCliLookup) => Promise<CopilotCliInfo>;
  /** An explicit CLI path (OPENBOT_COPILOT_PATH) is used as is, never replaced by a download. */
  explicitPath?: () => string | undefined;
  /**
   * Where installed CLIs that failed the protocol handshake are remembered across launches;
   * defaults to a file in the installer's root.
   */
  incompatibleFile?: string;
  /**
   * The bundled SDK version the handshake was made with; a CLI incompatible with one SDK is tried
   * again after Bastion updates its SDK. Defaults to the pinned SDK version.
   */
  sdkVersion?: string;
}

/**
 * Chooses the Copilot runtime: the person's installed CLI when it is compatible, otherwise the
 * pinned runtime Bastion downloads on first use. Both sign in with the person's own GitHub login.
 */
export class CopilotRuntimeResolver {
  readonly #installer: CopilotRuntimeInstaller;
  readonly #resolveInstalled: (lookup?: CopilotCliLookup) => Promise<CopilotCliInfo>;
  readonly #explicitPath: () => string | undefined;
  readonly #incompatibleFile: string;
  readonly #sdkVersion: string;
  /**
   * Installed CLIs that failed the protocol handshake; skipped, even after a relaunch, until the
   * CLI is updated or moved. An unchanged one is not even started to read its version.
   */
  #incompatible: Promise<IncompatibleCli[]> | null = null;

  constructor(options: CopilotRuntimeResolverOptions) {
    this.#installer = options.installer;
    this.#resolveInstalled = options.resolveInstalled ?? resolveCopilotCli;
    this.#explicitPath = options.explicitPath ?? (() => process.env.OPENBOT_COPILOT_PATH?.trim());
    this.#incompatibleFile =
      options.incompatibleFile ?? join(options.installer.rootDirectory, INCOMPATIBLE_FILE);
    this.#sdkVersion = options.sdkVersion ?? COPILOT_RUNTIME_VERSION;
  }

  #incompatibleClis(): Promise<IncompatibleCli[]> {
    this.#incompatible ??= readFile(this.#incompatibleFile, "utf8")
      .then((text) => {
        const parsed = JSON.parse(text) as { clis?: unknown };
        return (Array.isArray(parsed.clis) ? parsed.clis : []).flatMap(readIncompatibleCli);
      })
      .catch(() => []);
    return this.#incompatible;
  }

  async #isIncompatible(cli: CopilotCliInfo): Promise<boolean> {
    const clis = await this.#incompatibleClis();
    const path = await resolvedPath(cli.executable);
    return clis.some(
      (entry) =>
        entry.path === path && entry.version === cli.version && entry.sdk === this.#sdkVersion,
    );
  }

  /** The version of a remembered incompatible CLI whose file has not changed since. */
  async #knownVersion(executable: string): Promise<string | null> {
    const clis = await this.#incompatibleClis();
    if (clis.length === 0) return null;
    const path = await resolvedPath(executable);
    const info = await stat(path);
    const entry = clis.find(
      (candidate) =>
        candidate.path === path &&
        candidate.sdk === this.#sdkVersion &&
        candidate.size === info.size &&
        candidate.mtimeMs === info.mtimeMs,
    );
    return entry?.version ?? null;
  }

  #lookup(): CopilotCliLookup {
    return { knownVersion: (executable) => this.#knownVersion(executable) };
  }

  async #rememberIncompatible(cli: CopilotCliInfo): Promise<void> {
    const clis = await this.#incompatibleClis();
    const path = await resolvedPath(cli.executable);
    const info = await stat(path).catch(() => null);
    const entry: IncompatibleCli = {
      path,
      version: cli.version,
      sdk: this.#sdkVersion,
      ...(info ? { size: info.size, mtimeMs: info.mtimeMs } : {}),
    };
    const index = clis.findIndex(
      (candidate) =>
        candidate.path === path &&
        candidate.version === cli.version &&
        candidate.sdk === this.#sdkVersion,
    );
    if (index !== -1) {
      if (clis[index]?.size === entry.size && clis[index]?.mtimeMs === entry.mtimeMs) return;
      clis.splice(index, 1, entry);
    } else {
      clis.push(entry);
    }
    try {
      await mkdir(resolve(this.#incompatibleFile, ".."), { recursive: true });
      const temporary = `${this.#incompatibleFile}.${randomUUID()}.tmp`;
      await writeFile(temporary, `${JSON.stringify({ clis })}\n`);
      await rename(temporary, this.#incompatibleFile);
    } catch {
      // Remembered for this session only.
    }
  }

  /** The person asked to retry: retry a failed or missing runtime install at once. */
  allowRetry(): void {
    this.#installer.allowRetry();
  }

  resume(): void {
    this.#installer.resume();
  }

  async resolve(report?: RuntimeReporter): Promise<CopilotCliInfo> {
    if (this.#explicitPath()) return this.#resolveInstalled();
    try {
      const installed = await this.#resolveInstalled(this.#lookup());
      if (!(await this.#isIncompatible(installed))) return { ...installed, source: "installed" };
      // Same version, touched file: remember it as it is now, so it is not started next time.
      await this.#rememberIncompatible(installed);
    } catch (error) {
      if (!(error instanceof CodexCliError)) throw error;
      // Missing, too old or not startable: the managed runtime replaces it.
    }
    return this.#installer.ensure(report);
  }

  /** Called when an installed CLI fails the SDK protocol handshake; returns the managed runtime. */
  async replaceIncompatible(
    cli: CopilotCliInfo,
    report?: RuntimeReporter,
  ): Promise<CopilotCliInfo | null> {
    if (cli.source !== "installed" || this.#explicitPath()) return null;
    await this.#rememberIncompatible(cli);
    return this.#installer.ensure(report);
  }

  /** What is installed, without downloading anything. */
  async probe(): Promise<{ version: string | null; message: string | null }> {
    if (this.#explicitPath()) {
      return { version: (await this.#resolveInstalled()).version, message: null };
    }
    let installedError: unknown = null;
    try {
      const installed = await this.#resolveInstalled(this.#lookup());
      if (!(await this.#isIncompatible(installed))) {
        return { version: installed.version, message: null };
      }
    } catch (error) {
      installedError = error;
    }
    const managed = await this.#installer.installed();
    if (managed) return { version: managed.version, message: null };
    if (!this.#installer.supported && installedError) throw installedError;
    return {
      version: null,
      message: `Bastion downloads the Copilot runtime (${COPILOT_RUNTIME_DOWNLOAD_SIZE}) the first time you use Copilot.`,
    };
  }

  cancel(): void {
    this.#installer.cancel();
  }
}

/**
 * An installed CLI that failed the protocol handshake, by resolved path (the login-shell lookup
 * and the fallback locations may name it through different links) and version (an updated CLI is
 * tried again) and the SDK version it failed with (a CLI is tried again once Bastion's SDK
 * changes; entries from before this was recorded are tried again once). Its size and modification
 * time let a relaunch skip starting it at all.
 */
interface IncompatibleCli {
  path: string;
  version: string;
  sdk?: string;
  size?: number;
  mtimeMs?: number;
}

function readIncompatibleCli(value: unknown): IncompatibleCli[] {
  // Written by an earlier version as "path\0version".
  if (typeof value === "string") {
    const [path, version] = value.split("\0");
    return path && version ? [{ path, version }] : [];
  }
  if (!isRecord(value) || typeof value.path !== "string" || typeof value.version !== "string") {
    return [];
  }
  return [
    {
      path: value.path,
      version: value.version,
      ...(typeof value.sdk === "string" ? { sdk: value.sdk } : {}),
      ...(typeof value.size === "number" ? { size: value.size } : {}),
      ...(typeof value.mtimeMs === "number" ? { mtimeMs: value.mtimeMs } : {}),
    },
  ];
}

function resolvedPath(executable: string): Promise<string> {
  return realpath(executable).catch(() => executable);
}
