import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, resolve, sep } from "node:path";
import type {
  OriginProgram,
  OriginSearch,
  OriginSummary,
  OriginsSnapshot,
} from "../../../shared/ipc";
import { hostLabel } from "../direct-flow";
import { probeServer } from "../direct-probe";
import { type FetchFn, guardedFetch, normalizeTarget } from "../direct-url";
import { redactText } from "../redact";
import { type ClassifiedEntry, classify, markOpen } from "./classify";
import type { KnownOrigin, KnownOriginsStore } from "./known-origins";
import {
  guessedPaths,
  KNOWN_PROGRAMS,
  type KnownProgram,
  PROGRAM_LABELS,
  type ProgramContext,
  programAlias,
  programConfigPath,
} from "./paths";
import { parseJsonc, type ReadConfig, readerOf } from "./readers";

/** A configuration file larger than this is not read. */
export const MAX_ORIGIN_FILE_BYTES = 256 * 1024;
const PROBE_TTL_MS = 10 * 60_000;

export interface ProgramOriginsOptions {
  store: KnownOriginsStore;
  context: ProgramContext;
  /**
   * Whether the server at an address answers without any sign-in (then the entry can be linked).
   * Left out, address entries are offered to set up directly.
   */
  probeOpen?: (url: string) => Promise<boolean>;
}

type FileRead =
  | { status: "missing"; reason: string }
  | { status: "unreadable"; reason: string }
  | { status: "ok"; config: ReadConfig | null };

export interface OriginRead {
  origin: KnownOrigin;
  status: "ok" | "missing" | "unreadable";
  reason: string | null;
  entries: ClassifiedEntry[];
}

export type FindResult =
  | { found: true; origin: KnownOrigin; read: OriginRead; searched: OriginSearch[] }
  | { found: false; searched: OriginSearch[]; message: string };

/**
 * The programs other than Codex whose MCP configuration Bastion reads: Claude Desktop, Claude
 * Code, Cursor, VS Code and files the person names (a corporate tool's). Each read goes to the
 * file again, so the list follows the program's changes. Values read there (environment, headers,
 * secret arguments) stay in this layer: only masked entries and secret-free targets leave it.
 */
export class ProgramOrigins {
  readonly #options: ProgramOriginsOptions;
  readonly #probes = new Map<string, { open: boolean; at: number }>();

  constructor(options: ProgramOriginsOptions) {
    this.#options = options;
  }

  get context(): ProgramContext {
    return this.#options.context;
  }

  /** Every known program origin as the screen shows it. */
  async summaries(): Promise<OriginSummary[]> {
    const origins = await this.#options.store.list();
    return Promise.all(origins.map(async (origin) => summaryOf(await this.read(origin))));
  }

  async snapshot(): Promise<OriginsSnapshot> {
    return { origins: await this.summaries() };
  }

  /** Reads a known origin by id (or the given record) and classifies what it declares. */
  async read(origin: KnownOrigin | string): Promise<OriginRead> {
    const record = typeof origin === "string" ? await this.#options.store.get(origin) : origin;
    if (!record) throw new Error("Bastion does not know this origin.");
    const file = await readConfigFile(record.path, record.program);
    if (file.status !== "ok") {
      return { origin: record, status: file.status, reason: file.reason, entries: [] };
    }
    if (!file.config) {
      return {
        origin: record,
        status: "unreadable",
        reason: `${record.path} no longer declares MCP servers in a format Bastion reads.`,
        entries: [],
      };
    }
    const label = record.label;
    const entries = await Promise.all(
      file.config.entries.map(async (raw) => {
        const classified = classify(raw, { programLabel: label });
        if (classified.openCandidate && (await this.#isOpen(classified.openCandidate))) {
          return markOpen(classified);
        }
        return classified;
      }),
    );
    return { origin: record, status: "ok", reason: null, entries };
  }

  async #isOpen(url: string): Promise<boolean> {
    const probe = this.#options.probeOpen;
    if (!probe) return false;
    const cached = this.#probes.get(url);
    if (cached && Date.now() - cached.at < PROBE_TTL_MS) return cached.open;
    const open = await probe(url).catch(() => false);
    this.#probes.set(url, { open, at: Date.now() });
    return open;
  }

  /**
   * Looks in every known program's usual place ("Look in other programs"). A program whose file
   * declares at least one MCP server becomes a known origin; nothing else is saved.
   */
  async discover(options: { persist?: boolean } = {}): Promise<OriginSearch[]> {
    const persist = options.persist !== false;
    const searched: OriginSearch[] = [];
    for (const program of KNOWN_PROGRAMS) {
      const path = programConfigPath(program, this.#options.context);
      const search = await this.#search(program, path, PROGRAM_LABELS[program]);
      searched.push(search.search);
      if (persist && search.search.result === "found") {
        await this.#options.store.add({
          id: program,
          program,
          path,
          label: PROGRAM_LABELS[program],
        });
      }
    }
    return searched;
  }

  async #search(
    program: OriginProgram,
    path: string,
    label: string,
  ): Promise<{ search: OriginSearch; file: FileRead }> {
    const file = await readConfigFile(path, program);
    const servers = file.status === "ok" ? (file.config?.entries.length ?? 0) : 0;
    // A file the person names must hold an MCP section; a known program's file may have none.
    const result: OriginSearch["result"] =
      file.status !== "ok"
        ? file.status
        : servers
          ? "found"
          : !file.config && program === "file"
            ? "unreadable"
            : "empty";
    return { search: { label, path, result, servers }, file };
  }

  /**
   * Looks for one program's MCP servers (the assistant's find_origin): a known program at its
   * usual place, a file the person names (under their home folder, .json, at most 256 KB), or
   * for an unknown program a few guessed places. Saved as an origin only when servers are found.
   */
  async find(name: string, path?: string): Promise<FindResult> {
    const known = programAlias(name);
    const label = known ? PROGRAM_LABELS[known] : cleanLabel(name);
    if (path?.trim()) {
      const checked = await this.#checkCustomPath(path.trim());
      if ("error" in checked) {
        return {
          found: false,
          searched: [{ label, path: checked.shown, result: "unreadable", servers: 0 }],
          message: `${checked.error} Nothing was saved.`,
        };
      }
      const program: OriginProgram = known ?? "file";
      const search = await this.#search(program, checked.path, label);
      return this.#hit(program, checked.path, label, [search.search], search.search);
    }
    if (known) {
      const target = programConfigPath(known, this.#options.context);
      const search = await this.#search(known, target, label);
      return this.#hit(known, target, label, [search.search], search.search);
    }
    const searched: OriginSearch[] = [];
    for (const guess of guessedPaths(name, this.#options.context)) {
      const search = await this.#search("file", guess, label);
      searched.push(search.search);
      if (search.search.result === "found") {
        return this.#hit("file", guess, label, searched, search.search);
      }
    }
    return {
      found: false,
      searched,
      message: `Bastion does not know where ${label} keeps its MCP servers and found none in the places it tried. Nothing was saved.`,
    };
  }

  async #hit(
    program: OriginProgram,
    path: string,
    label: string,
    searched: OriginSearch[],
    search: OriginSearch,
  ): Promise<FindResult> {
    if (search.result !== "found") {
      const why =
        search.result === "missing"
          ? `There is no file at ${path}.`
          : search.result === "empty"
            ? `${path} declares no MCP servers.`
            : `${path} could not be read as an MCP configuration (valid JSON with mcpServers or servers).`;
      return { found: false, searched, message: `${why} Nothing was saved.` };
    }
    const id = program === "file" ? fileOriginId(path) : program;
    const origin = await this.#options.store.add({ id, program, path, label });
    return { found: true, origin, read: await this.read(origin), searched };
  }

  /** A path the person named: inside their home folder (links resolved), .json, small enough. */
  async #checkCustomPath(
    input: string,
  ): Promise<{ path: string; shown: string } | { error: string; shown: string }> {
    const home = this.#options.context.home;
    const expanded =
      input === "~" || input.startsWith("~/") || input.startsWith("~\\")
        ? `${home}${input.slice(1)}`
        : input;
    const shown = redactText(expanded).slice(0, 500);
    if (!isAbsolute(expanded)) {
      return { error: "Give the full path of the file (or one starting with ~/).", shown };
    }
    if (!/\.json$/i.test(expanded)) {
      return { error: "Bastion reads only a .json configuration file.", shown };
    }
    let real: string;
    let realHome: string;
    try {
      real = await realpath(resolve(expanded));
      realHome = await realpath(home);
    } catch {
      return { error: `There is no file at ${shown}.`, shown };
    }
    if (!real.startsWith(realHome.endsWith(sep) ? realHome : `${realHome}${sep}`)) {
      return { error: "Bastion reads only files inside the home folder.", shown };
    }
    return { path: real, shown };
  }

  /**
   * Reads an origin again and finds one entry by key. Throws with a reason for the person when
   * the origin cannot be read; entry is null when the file no longer declares it.
   */
  async entry(
    originId: string,
    key: string,
  ): Promise<{ read: OriginRead; entry: ClassifiedEntry | null }> {
    const read = await this.read(originId);
    if (read.status !== "ok") throw new Error(read.reason ?? "This origin cannot be read now.");
    return { read, entry: read.entries.find((candidate) => candidate.entry.key === key) ?? null };
  }

  /** The secret-free target and header names to open the add dialog with for one entry. */
  async directTarget(
    originId: string,
    key: string,
  ): Promise<{ target: string; headerNames: string[]; label: string }> {
    const read = await this.read(originId);
    if (read.status !== "ok") throw new Error(read.reason ?? "This origin cannot be read now.");
    const entry = read.entries.find((candidate) => candidate.entry.key === key);
    if (!entry) throw new Error(`${read.origin.label} no longer declares this server.`);
    if (!entry.direct) {
      throw new Error(entry.entry.reason ?? "Bastion cannot set this server up directly.");
    }
    return { ...entry.direct, label: read.origin.label };
  }
}

function summaryOf(read: OriginRead): OriginSummary {
  return {
    originId: read.origin.id,
    label: read.origin.label,
    kind: "program",
    program: read.origin.program,
    source: read.origin.path,
    status: read.status,
    reason: read.reason,
    entries: read.entries.map((entry) => entry.entry),
    linked: 0,
    plugins: {},
  };
}

function fileOriginId(path: string): string {
  return `file-${createHash("sha256").update(path).digest("hex").slice(0, 12)}`;
}

function cleanLabel(name: string): string {
  const label = redactText(name.replace(/[\r\n\t]+/g, " ").trim()).slice(0, 60);
  return label || "Other program";
}

/** Reads one configuration file: missing, unreadable, or its MCP section (null when none). */
export async function readConfigFile(path: string, program: OriginProgram): Promise<FileRead> {
  const name = basename(path);
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) return { status: "unreadable", reason: `${path} is not a file.` };
    size = info.size;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing", reason: `There is no ${name} at ${path} anymore.` };
    }
    return { status: "unreadable", reason: `Bastion is not allowed to read ${path}.` };
  }
  if (size > MAX_ORIGIN_FILE_BYTES) {
    return { status: "unreadable", reason: `${path} is too large to be an MCP configuration.` };
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { status: "unreadable", reason: `Bastion is not allowed to read ${path}.` };
  }
  let json: unknown;
  try {
    json = parseJsonc(text);
  } catch {
    // The parser's message may quote the file: it is never shown.
    return { status: "unreadable", reason: `${path} is not valid JSON.` };
  }
  return { status: "ok", config: readerOf(program)(json) };
}

export type { KnownProgram };

/**
 * Checks whether a server on the internet answers without any sign-in. Addresses on this computer
 * or the local network are never contacted on a configuration file's word, nor plain http.
 */
export function openServerProbe(fetchFn?: FetchFn): (url: string) => Promise<boolean> {
  return async (url) => {
    let target: ReturnType<typeof normalizeTarget>;
    try {
      target = normalizeTarget(url);
    } catch {
      return false;
    }
    if (target.kind !== "http" || target.local || target.insecure || target.secrets.length) {
      return false;
    }
    const result = await probeServer(target.url, {
      fetch: guardedFetch({ allowLocal: false, fetch: fetchFn }),
      local: false,
      label: hostLabel(target.url),
      timeoutMs: 5_000,
    });
    return result.kind === "open";
  };
}

/** The real context of this computer: platform, home folder and the settings folders. */
export function currentProgramContext(): ProgramContext {
  return {
    platform: process.platform,
    home: homedir(),
    env: { APPDATA: process.env.APPDATA, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME },
  };
}
