import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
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
import { readClaudePlugins } from "./claude-plugins";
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

/** A file the person (or the assistant) names larger than this is not read. */
export const MAX_ORIGIN_FILE_BYTES = 256 * 1024;
/** A known program's own file (~/.claude.json grows with history) larger than this is not read. */
export const MAX_PROGRAM_FILE_BYTES = 16 * 1024 * 1024;

/** The size limit for an origin's file: larger for a known program's usual file. */
export function fileLimit(program: OriginProgram): number {
  return program === "file" ? MAX_ORIGIN_FILE_BYTES : MAX_PROGRAM_FILE_BYTES;
}

/** Which address entries a read checks with the probe: every one, only one entry, or none. */
export type ProbeScope = { probe?: "all" | "none" } | { probe: "key"; key: string };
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
  #realHome: string | null = null;

  constructor(options: ProgramOriginsOptions) {
    this.#options = options;
  }

  get context(): ProgramContext {
    return this.#options.context;
  }

  /**
   * The home folder as configured and as its real path (links resolved, cached): a home reached
   * through a link (macOS's /var → /private/var, a moved /home) is the same folder under both names.
   */
  get homes(): string[] {
    const home = this.#options.context.home;
    if (!home) return [];
    if (this.#realHome === null) {
      try {
        this.#realHome = realpathSync(home);
      } catch {
        // Not there yet: tried again next time.
        return [home];
      }
    }
    return this.#realHome === home ? [home] : [home, this.#realHome];
  }

  /** Every known program origin as the screen shows it. */
  async summaries(): Promise<OriginSummary[]> {
    const origins = await this.#options.store.list();
    const homes = this.homes;
    return Promise.all(origins.map(async (origin) => summaryOf(await this.read(origin), homes)));
  }

  async snapshot(): Promise<OriginsSnapshot> {
    return { origins: await this.summaries() };
  }

  /**
   * Reads a known origin by id (or the given record) and classifies what it declares. Address
   * entries are checked with the probe (all by default; a link checks only its own entry).
   */
  async read(origin: KnownOrigin | string, options: ProbeScope = {}): Promise<OriginRead> {
    const record = typeof origin === "string" ? await this.#options.store.get(origin) : origin;
    if (!record) throw new Error("Bastion does not know this origin.");
    const file = await this.#readOrigin(record.program, record.path);
    if (file.status !== "ok") {
      return { origin: record, status: file.status, reason: file.reason, entries: [] };
    }
    if (!file.config) {
      return {
        origin: record,
        status: "unreadable",
        reason: `${this.shown(record.path)} no longer declares MCP servers in a format Bastion reads.`,
        entries: [],
      };
    }
    const label = record.label;
    const entries = await Promise.all(
      file.config.entries.map(async (raw) => {
        const classified = classify(raw, { programLabel: label, home: this.#options.context.home });
        const probe =
          options.probe === "key" ? classified.entry.key === options.key : options.probe !== "none";
        if (probe && classified.openCandidate && (await this.#isOpen(classified.openCandidate))) {
          return markOpen(classified);
        }
        return classified;
      }),
    );
    return { origin: record, status: "ok", reason: null, entries };
  }

  /** A path as shown to the person and the assistant: ~/… inside the home folder. */
  shown(path: string): string {
    return homeRelative(path, this.homes);
  }

  /**
   * Reads an origin's file. A file the person named is checked again at every read: still
   * inside the home folder, still the file it was (a link swapped in since is refused). Claude
   * Code's own file comes with the MCP servers its plugins bring.
   */
  async #readOrigin(program: OriginProgram, path: string): Promise<FileRead> {
    if (program === "file") {
      const confined = await this.#confined(path);
      if (confined) return confined;
    }
    const file = await readConfigFile(path, program, this.shown(path));
    if (program !== "claude-code") return file;
    const plugins = await readClaudePlugins(this.#options.context.home).catch(() => []);
    if (!plugins.length) return file;
    if (file.status === "ok") {
      return {
        status: "ok",
        config: {
          entries: [...(file.config?.entries ?? []), ...plugins],
          inputs: file.config?.inputs ?? [],
        },
      };
    }
    if (file.status === "missing")
      return { status: "ok", config: { entries: plugins, inputs: [] } };
    return file;
  }

  /** Null when a named file is still where it was found, inside the home folder. */
  async #confined(path: string): Promise<FileRead | null> {
    const shown = this.shown(path);
    let real: string;
    let realHome: string;
    try {
      realHome = await realpath(this.#options.context.home);
      real = await realpath(path);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ENOENT" || code === "ENOTDIR") {
        return { status: "missing", reason: `There is no file at ${shown} anymore.` };
      }
      return { status: "unreadable", reason: `Bastion is not allowed to read ${shown}.` };
    }
    if (!isInside(real, realHome) || real !== path) {
      return {
        status: "unreadable",
        reason: `${shown} now points somewhere else. Bastion reads only the file it found, inside the home folder: look for it again.`,
      };
    }
    return null;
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
    const file = await this.#readOrigin(program, path);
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
    return { search: { label, path: this.shown(path), result, servers }, file };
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
      // A path the person (or the assistant) names is its own origin, never a known program's
      // origin repointed: only the program's usual file is that program.
      const usual = known
        ? await realpath(programConfigPath(known, this.#options.context)).catch(() => null)
        : null;
      const program: OriginProgram = known && usual === checked.path ? known : "file";
      // A file the person named is shown by its file name: the name the assistant gave it ("a
      // corporate tool") says less than the file itself.
      const fileLabel =
        program !== "file"
          ? label
          : known
            ? `${label} (${basename(checked.path)})`
            : cleanLabel(basename(checked.path));
      const search = await this.#search(program, checked.path, fileLabel);
      return this.#hit(program, checked.path, fileLabel, [search.search], search.search);
    }
    if (known) {
      const target = programConfigPath(known, this.#options.context);
      const search = await this.#search(known, target, label);
      return this.#hit(known, target, label, [search.search], search.search);
    }
    const searched: OriginSearch[] = [];
    for (const guess of guessedPaths(name, this.#options.context)) {
      const checked = await this.#checkCustomPath(guess);
      if ("error" in checked) {
        searched.push({ label, path: this.shown(guess), result: "missing", servers: 0 });
        continue;
      }
      const search = await this.#search("file", checked.path, label);
      searched.push(search.search);
      if (search.search.result === "found") {
        return this.#hit("file", checked.path, label, searched, search.search);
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
      const shown = this.shown(path);
      const why =
        search.result === "missing"
          ? `There is no file at ${shown}.`
          : search.result === "empty"
            ? `${shown} declares no MCP servers.`
            : `${shown} could not be read as an MCP configuration (valid JSON with mcpServers or servers).`;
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
    const shown = redactText(homeRelative(expanded, this.homes)).slice(0, 500);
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
    if (!isInside(real, realHome)) {
      return { error: "Bastion reads only files inside the home folder.", shown };
    }
    try {
      const info = await stat(real);
      if (info.size > MAX_ORIGIN_FILE_BYTES) {
        return { error: `${shown} is too large to be an MCP configuration.`, shown };
      }
    } catch {
      return { error: `There is no file at ${shown}.`, shown };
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
    options: { probe?: false } = {},
  ): Promise<{ read: OriginRead; entry: ClassifiedEntry | null }> {
    // Only this entry's address is probed: a link's test or call never contacts the others. A
    // file-only check (probe: false) contacts nothing.
    const read = await this.read(
      originId,
      options.probe === false ? { probe: "none" } : { probe: "key", key },
    );
    if (read.status !== "ok") throw new Error(read.reason ?? "This origin cannot be read now.");
    return { read, entry: read.entries.find((candidate) => candidate.entry.key === key) ?? null };
  }

  /** The secret-free target and header names to open the add dialog with for one entry. */
  async directTarget(
    originId: string,
    key: string,
  ): Promise<{ target: string; headerNames: string[]; label: string }> {
    const read = await this.read(originId, { probe: "none" });
    if (read.status !== "ok") throw new Error(read.reason ?? "This origin cannot be read now.");
    const entry = read.entries.find((candidate) => candidate.entry.key === key);
    if (!entry) throw new Error(`${read.origin.label} no longer declares this server.`);
    if (!entry.direct) {
      throw new Error(entry.entry.reason ?? "Bastion cannot set this server up directly.");
    }
    return { ...entry.direct, label: read.origin.label };
  }
}

function summaryOf(read: OriginRead, homes: readonly string[]): OriginSummary {
  return {
    originId: read.origin.id,
    label: read.origin.label,
    kind: "program",
    program: read.origin.program,
    source: homeRelative(read.origin.path, homes),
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

/** Whether a real path is inside a real folder. */
function isInside(path: string, folder: string): boolean {
  return path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

/**
 * A path as ~/… when it is inside the home folder (no user name shown to the assistant). Several
 * names of the home folder may be given (as configured and its real path): the longest that holds
 * the path is used.
 */
export function homeRelative(path: string, home: string | readonly string[]): string {
  const homes = (typeof home === "string" ? [home] : [...home])
    .filter(Boolean)
    .map((folder) => (folder.length > 1 && folder.endsWith(sep) ? folder.slice(0, -1) : folder))
    .sort((a, b) => b.length - a.length);
  for (const trimmed of homes) {
    if (path === trimmed) return "~";
    if (path.startsWith(`${trimmed}${sep}`)) return `~${path.slice(trimmed.length)}`;
  }
  return path;
}

/**
 * Reads one configuration file: missing, unreadable, or its MCP section (null when none). A known
 * program's file may be up to 16 MB (~/.claude.json keeps history); a named file 256 KB.
 */
export async function readConfigFile(
  path: string,
  program: OriginProgram,
  shownPath: string = path,
): Promise<FileRead> {
  const name = basename(path);
  const limit = fileLimit(program);
  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) return { status: "unreadable", reason: `${shownPath} is not a file.` };
    size = info.size;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing", reason: `There is no ${name} at ${shownPath} anymore.` };
    }
    return { status: "unreadable", reason: `Bastion is not allowed to read ${shownPath}.` };
  }
  if (size > limit) {
    return {
      status: "unreadable",
      reason: `${shownPath} is too large to be an MCP configuration.`,
    };
  }
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch {
    return { status: "unreadable", reason: `Bastion is not allowed to read ${shownPath}.` };
  }
  let json: unknown;
  try {
    json = parseJsonc(text);
  } catch {
    // The parser's message may quote the file: it is never shown.
    return { status: "unreadable", reason: `${shownPath} is not valid JSON.` };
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
