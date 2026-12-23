import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  lstat,
  mkdir,
  open as openFile,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import * as sqlite from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { isNewerStateVersion } from "../../shared/state-version";
import { isRecord } from "../protocol";
import {
  isMemoryType,
  isSearchable,
  MEMORY_EVENT_KINDS,
  MEMORY_TYPE_RULES,
  MEMORY_VISIBILITIES,
  type MemoryActor,
  type MemoryEntry,
  type MemoryEvent,
  type MemoryEventHead,
  type MemoryEventInput,
  type MemoryEventKind,
  type MemoryMeta,
  type MemoryOrigin,
  type MemoryType,
  type MemoryVisibility,
  type NormalizedMemoryEvent,
  normalizeMemoryEvent,
} from "./events";
import type { RecordedEvent } from "./history-import";

/**
 * The storage of agent memory: one append-only SQLite database per agent, in
 * userData/memory/<botId>/registro.sqlite, with a full-text index over what is searchable. This is
 * the only file that knows SQL or imports node:sqlite. Everything it hands out is a promise of
 * plain objects, so the storage can move to a worker without changing a caller.
 */

/**
 * Highest memory state version this build reads and writes: the `version` of userData/memory.json
 * and the `user_version` of every registro.
 */
export const MEMORY_STATE_VERSION = 1;
/** The file in userData that tells which version wrote the memory folder: `{"version":1}`. */
export const MEMORY_STATE_FILE = "memory.json";
/** The folder in userData that holds one folder per agent. */
export const MEMORY_FOLDER = "memory";
/** An agent's database, inside its folder. SQLite keeps `-wal` and `-shm` files beside it. */
export const REGISTRO_FILE = "registro.sqlite";

/** Only this many characters of an event's text are indexed; the text is stored whole. */
export const MEMORY_INDEXED_CHARS = 200_000;
/**
 * A text may be JSON that holds JSON as a string, which holds JSON again: the index reads through
 * this many levels of escapes.
 */
export const MEMORY_INDEXED_JSON_LEVELS = 3;
/** Only this many characters of a search query are read. */
export const MEMORY_QUERY_CHARS = 2_000;
/** Only this many terms of a search query are used. */
export const MEMORY_QUERY_TERMS = 32;
export const MEMORY_SEARCH_LIMIT = 8;
export const MEMORY_SEARCH_LIMIT_MAX = 20;
export const MEMORY_SEARCH_EXCERPT_CHARS = 280;
export const MEMORY_OPEN_CHARS = 16_000;
export const MEMORY_OPEN_NEIGHBOURS = 2;
export const MEMORY_OPEN_NEIGHBOURS_MAX = 5;
export const MEMORY_NEIGHBOUR_EXCERPT_CHARS = 280;
export const MEMORY_TIMELINE_LIMIT = 40;
export const MEMORY_TIMELINE_LIMIT_MAX = 80;
export const MEMORY_TIMELINE_EXCERPT_CHARS = 160;

// --- Failure -------------------------------------------------------------------------------------

export type MemoryUnavailableCode =
  /** The folder or the file cannot be created, opened or read. */
  | "cannot_open"
  /** The file is not an SQLite database, or not one this module made. */
  | "not_a_database"
  /** A newer Bastion wrote the file or the memory folder. */
  | "newer_version"
  /** The database, or memory.json, is damaged. */
  | "corrupt"
  /** The record was closed, by the store or because its agent was deleted. */
  | "closed"
  /** Reading or writing failed after the record was open. */
  | "io";

const UNAVAILABLE_TEXT: Record<MemoryUnavailableCode, string> = {
  cannot_open: "The memory record could not be opened.",
  not_a_database: "The memory record is not a memory database.",
  newer_version: "The memory record was written by a newer version.",
  corrupt: "The memory record is damaged.",
  closed: "The memory record is closed.",
  io: "The memory record could not be read or written.",
};

/**
 * Memory cannot be used right now. The file at fault is left as it is: never deleted, replaced or
 * repaired. Neither the message nor the code holds a path or anything said in a conversation; the
 * original error, which may name a path, is in `cause`.
 */
export class MemoryUnavailableError extends Error {
  constructor(
    readonly code: MemoryUnavailableCode,
    options?: { cause?: unknown },
  ) {
    super(UNAVAILABLE_TEXT[code], options);
    this.name = "MemoryUnavailableError";
  }
}

const SQLITE_CORRUPT = 11;
const SQLITE_NOTADB = 26;

/**
 * How long the store's own connection waits for a lock held by another connection, in
 * milliseconds. Short: the store works on the main process, which waits with it.
 */
const BUSY_TIMEOUT_MS = 200;

function errorCode(error: unknown): unknown {
  return isRecord(error) ? error.code : undefined;
}

function isMissing(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

/** The failure as a MemoryUnavailableError; `fallback` is its code when the error tells no more. */
function unavailable(error: unknown, fallback: MemoryUnavailableCode): MemoryUnavailableError {
  if (error instanceof MemoryUnavailableError) return error;
  const code = errorCode(error);
  if (isRecord(error) && code === "ERR_SQLITE_ERROR") {
    const errcode = error.errcode;
    // Extended result codes keep the primary code in their low byte.
    const primary = typeof errcode === "number" ? errcode & 0xff : 0;
    if (primary === SQLITE_NOTADB) {
      return new MemoryUnavailableError("not_a_database", { cause: error });
    }
    if (primary === SQLITE_CORRUPT) return new MemoryUnavailableError("corrupt", { cause: error });
  }
  if (code === "ERR_INVALID_STATE") return new MemoryUnavailableError("closed", { cause: error });
  return new MemoryUnavailableError(fallback, { cause: error });
}

// --- Disk layout ---------------------------------------------------------------------------------

/** The pattern of an agent id, as src/backend/bot-store.ts validates it. */
const BOT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function isMemoryBotId(value: unknown): value is string {
  return typeof value === "string" && BOT_ID.test(value) && basename(value) === value;
}

/** Where an agent's database is. Throws for an id that is not an agent id. */
export function registroPath(userDataPath: string, botId: string): string {
  if (!isMemoryBotId(botId)) throw new Error("Invalid bot id.");
  return join(userDataPath, MEMORY_FOLDER, botId, REGISTRO_FILE);
}

/** The size of a regular file, or null when nothing or something else is there. */
async function regularFileSize(path: string): Promise<number | null> {
  try {
    const info = await lstat(path);
    return info.isFile() ? info.size : null;
  } catch (error) {
    if (isMissing(error)) return null;
    throw error;
  }
}

/**
 * Creates the memory folder and, when absent, memory.json. A memory.json from a newer version, or
 * one that cannot be understood, is left alone and makes memory unavailable.
 */
async function prepareMemoryRoot(userDataPath: string): Promise<void> {
  try {
    await mkdir(join(userDataPath, MEMORY_FOLDER), { recursive: true, mode: 0o700 });
    const statePath = join(userDataPath, MEMORY_STATE_FILE);
    let raw: string;
    try {
      raw = await readFile(statePath, "utf8");
    } catch (error) {
      if (!isMissing(error)) throw error;
      const temporaryPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporaryPath, `${JSON.stringify({ version: MEMORY_STATE_VERSION })}\n`, {
          encoding: "utf8",
          mode: 0o600,
        });
        await rename(temporaryPath, statePath);
      } catch (writeError) {
        await rm(temporaryPath, { force: true }).catch(() => undefined);
        throw writeError;
      }
      return;
    }
    let version: unknown;
    try {
      const parsed: unknown = JSON.parse(raw);
      version = isRecord(parsed) ? parsed.version : undefined;
    } catch (error) {
      throw new MemoryUnavailableError("corrupt", { cause: error });
    }
    if (version === MEMORY_STATE_VERSION) return;
    throw new MemoryUnavailableError(
      isNewerStateVersion(version, MEMORY_STATE_VERSION) ? "newer_version" : "corrupt",
    );
  } catch (error) {
    throw unavailable(error, "cannot_open");
  }
}

const SQLITE_MAGIC = "SQLite format 3\u0000";
const SQLITE_HEADER_BYTES = 100;
/** Where the header keeps `user_version`, as a big-endian signed integer. */
const USER_VERSION_OFFSET = 60;

function userVersion(db: sqlite.DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

/**
 * Looks at an agent's database file before anything may write to it, so that a file that is not
 * ours stays byte for byte as it is. Returns false when no file is there, true when the file may
 * be opened. Throws for anything that is not a database or that a newer version wrote.
 */
async function inspectRegistroFile(path: string): Promise<boolean> {
  let info: Awaited<ReturnType<typeof lstat>>;
  try {
    info = await lstat(path);
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
  if (!info.isFile()) throw new MemoryUnavailableError("cannot_open");
  // An empty file is an empty database: one whose creation never got to write anything.
  if (info.size === 0) return true;
  const header = Buffer.alloc(SQLITE_HEADER_BYTES);
  const handle = await openFile(path, "r");
  let bytesRead: number;
  try {
    ({ bytesRead } = await handle.read(header, 0, SQLITE_HEADER_BYTES, 0));
  } finally {
    await handle.close();
  }
  if (
    bytesRead < SQLITE_HEADER_BYTES ||
    header.toString("latin1", 0, SQLITE_MAGIC.length) !== SQLITE_MAGIC
  ) {
    throw new MemoryUnavailableError("not_a_database");
  }
  if (header.readInt32BE(USER_VERSION_OFFSET) > MEMORY_STATE_VERSION) {
    throw new MemoryUnavailableError("newer_version");
  }
  // The header is stale while a write-ahead log holds newer pages. A read-only connection reads
  // through the log and, unlike one that may write, never moves the log into the file on close.
  if (((await regularFileSize(`${path}-wal`)) ?? 0) > 0) {
    const reader = new sqlite.DatabaseSync(path, { readOnly: true });
    try {
      isEmptyDatabase(reader);
    } finally {
      reader.close();
    }
  }
  return true;
}

// --- Schema --------------------------------------------------------------------------------------

/**
 * `text` is the last column, so that reading the others never walks a long text. The index is an
 * FTS5 table without content of its own: a text is stored once, in `events`, and the index holds
 * only the words of what indexedBody() makes of a searchable event, under the event's `seq`.
 *
 * A registro made by the first build of this module (same `user_version`, never released) has one
 * more object: a view, `events_search`, that its index names as its content. Nothing reads that
 * view any more. Such a file opens and works as it is: its older rows keep the index entries they
 * have, and new rows are indexed as in any other registro.
 *
 * Two things to know before writing a statement here. node:sqlite binds a JavaScript number as
 * REAL: comparing it with an INTEGER column works, but FTS5 silently ignores a `rowid = ?` whose
 * value is not an INTEGER (every match comes back), so such a parameter needs CAST(? AS INTEGER).
 * (A rowid given to an INSERT is different: SQLite makes it an INTEGER or refuses it.) And FTS5's
 * snippet() and highlight() take time quadratic in the matches of one document (seconds for a
 * long list that repeats the word searched for): excerpts are cut in this file.
 */
const SCHEMA = `
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL,
  visibility TEXT NOT NULL,
  origin TEXT NOT NULL,
  turn_id TEXT,
  call_id TEXT,
  tool TEXT,
  provider TEXT,
  meta TEXT,
  text TEXT NOT NULL
);
CREATE INDEX events_at ON events (at, seq);
CREATE INDEX events_turn ON events (turn_id);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
CREATE VIRTUAL TABLE events_fts USING fts5(body, content='',
  tokenize="unicode61 remove_diacritics 2");
PRAGMA user_version = ${MEMORY_STATE_VERSION};
`;

/** What every registro has, whichever build made it. */
const SCHEMA_OBJECTS = ["events", "meta", "events_fts"] as const;

/** Events a memory tool may show: all but the traces of the memory tools themselves. */
const SHOWN = "e.visibility <> 'trace'";

const HEAD_COLUMNS =
  "e.seq AS id, e.key, e.at, e.kind, e.actor, e.visibility, e.origin, e.turn_id, e.call_id, " +
  "e.tool, e.provider, e.meta, length(e.text) AS length";

const FIND_BY_KEY = "SELECT seq FROM events WHERE key = ?";
const INSERT_EVENT =
  "INSERT INTO events (key, at, kind, actor, visibility, origin, turn_id, call_id, tool, " +
  "provider, meta, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (key) DO NOTHING";
/** Indexes an event under its `seq`; the body is what indexedBody() makes of its text. */
const INDEX_EVENT = "INSERT INTO events_fts (rowid, body) VALUES (?, ?)";
const COUNT_MATCHES = "SELECT count(*) AS total FROM events_fts WHERE events_fts MATCH ?";
/** A search hit: its head and the part of its text that is indexed, where its excerpt is cut. */
const HIT_BY_ID = `SELECT ${HEAD_COLUMNS}, substr(e.text, 1, ?) AS head FROM events e WHERE e.seq = ?`;
const POSITION_BY_ID = `SELECT e.at FROM events e WHERE e.seq = ? AND ${SHOWN}`;
const OPEN_BY_ID =
  `SELECT ${HEAD_COLUMNS}, substr(e.text, ?, ?) AS chunk, ` +
  `length(substr(e.text, ?, ?)) AS taken FROM events e WHERE e.seq = ? AND ${SHOWN}`;
/**
 * The start of a text, for the excerpt of a listed event: its first characters after any leading
 * white space, so that a text that begins with many blank lines still lists by its first words.
 * Takes two parameters, the ones headParameters() gives.
 */
const LISTED_HEAD = "substr(ltrim(e.text, ?), 1, ?) AS head";
const NEIGHBOURS_BEFORE =
  `SELECT ${HEAD_COLUMNS}, ${LISTED_HEAD} FROM events e ` +
  `WHERE (e.at, e.seq) < (?, ?) AND ${SHOWN} ORDER BY e.at DESC, e.seq DESC LIMIT ?`;
const NEIGHBOURS_AFTER =
  `SELECT ${HEAD_COLUMNS}, ${LISTED_HEAD} FROM events e ` +
  `WHERE (e.at, e.seq) > (?, ?) AND ${SHOWN} ORDER BY e.at, e.seq LIMIT ?`;
const SUMMARY =
  "SELECT count(*) AS entries, min(e.at) AS first_at, max(e.at) AS last_at " +
  `FROM events e WHERE ${SHOWN}`;
const META_GET = "SELECT value FROM meta WHERE key = ?";
const META_SET =
  "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value";

/**
 * Whether a database is an empty one (true) or a registro of a version this build reads (false).
 * Throws for one that a newer version wrote and for any other database. Only reads.
 */
function isEmptyDatabase(db: sqlite.DatabaseSync): boolean {
  const version = userVersion(db);
  if (version > MEMORY_STATE_VERSION) throw new MemoryUnavailableError("newer_version");
  const objects = new Set(
    db
      .prepare("SELECT name FROM sqlite_master")
      .all()
      .map((row) => String(row.name)),
  );
  if (version === 0 && objects.size === 0) return true;
  if (version !== MEMORY_STATE_VERSION || SCHEMA_OBJECTS.some((name) => !objects.has(name))) {
    throw new MemoryUnavailableError("not_a_database");
  }
  return false;
}

/**
 * Creates the schema in an empty database and sets how the connection writes. Nothing is written
 * to a database that is neither empty nor a registro of a version this build reads.
 */
function prepareDatabase(db: sqlite.DatabaseSync): void {
  // A copy for a backup or a count for the diagnostics may hold a lock for a moment, on a
  // connection of its own: this one waits that long instead of failing the read or the write.
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  const fresh = isEmptyDatabase(db);
  // WAL with synchronous=NORMAL: a commit does not wait for the disk, so an operating system crash
  // may lose the last writes, never corrupt the file.
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = NORMAL");
  // Sorting stays in memory: no conversation text in a temporary file outside the profile.
  db.exec("PRAGMA temp_store = MEMORY");
  if (fresh) db.exec(`BEGIN IMMEDIATE;${SCHEMA}COMMIT;`);
}

// --- Rows ----------------------------------------------------------------------------------------

type Row = Record<string, sqlite.SQLOutputValue>;

function textOrNull(value: sqlite.SQLOutputValue | undefined): string | null {
  return typeof value === "string" && value ? value : null;
}

function metaOf(value: sqlite.SQLOutputValue | undefined): MemoryMeta {
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function headOf(row: Row): MemoryEventHead {
  return {
    id: Number(row.id),
    key: String(row.key),
    at: Number(row.at),
    kind: String(row.kind) as MemoryEventKind,
    actor: String(row.actor) as MemoryActor,
    visibility: String(row.visibility) as MemoryVisibility,
    origin: String(row.origin) as MemoryOrigin,
    turnId: textOrNull(row.turn_id),
    callId: textOrNull(row.call_id),
    tool: textOrNull(row.tool),
    provider: textOrNull(row.provider),
    meta: metaOf(row.meta),
    length: Number(row.length),
  };
}

// --- Excerpts ------------------------------------------------------------------------------------

/** White space or a control character: what an excerpt shows as a space. */
const BLANK = "\\s\\p{Cc}";
const BLANKS = new RegExp(`[${BLANK}]+`, "gu");
const NOT_BLANK = new RegExp(`[^${BLANK}]`, "u");

/** Every run of white space and control characters as one space. */
function collapse(text: string): string {
  return text.replace(BLANKS, " ");
}

/** The text on one line. */
function oneLine(text: string): string {
  return collapse(text).trim();
}

let blankCharacters: string | null = null;

/**
 * Every character that is BLANK, as one string: what SQLite's ltrim() skips at the start of a
 * text. The usual ones come first, since ltrim() tries them in order. Without NUL, which no stored
 * text holds and which would end the string for SQLite.
 */
function blanks(): string {
  if (blankCharacters === null) {
    const blank = new RegExp(`[${BLANK}]`, "u");
    let characters = " \n\t\r";
    // Every such character is in the Basic Multilingual Plane.
    for (let code = 1; code <= 0xffff; code += 1) {
      const character = String.fromCharCode(code);
      if (blank.test(character) && !characters.includes(character)) characters += character;
    }
    blankCharacters = characters;
  }
  return blankCharacters;
}

/** The parameters of LISTED_HEAD for an excerpt of at most `limit` characters. */
function headParameters(limit: number): [string, number] {
  // Four times the excerpt, since runs of white space shrink, and one more character, which
  // tells that the text goes on.
  return [blanks(), limit * 4 + 1];
}

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The first `count` characters of a text, counted as SQLite counts them: Unicode code points. */
function firstCharacters(text: string, count: number): string {
  // A text of at most `count` UTF-16 units has at most as many characters.
  if (text.length <= count) return text;
  let end = 0;
  for (let taken = 0; taken < count && end < text.length; taken += 1) {
    const pair = isHighSurrogate(text.charCodeAt(end)) && isLowSurrogate(text.charCodeAt(end + 1));
    end += pair ? 2 : 1;
  }
  return text.slice(0, end);
}

/**
 * At most `limit` characters of a line, with `…` where it was cut. A cut line keeps the character
 * at `focus` in view, with a quarter of the room before it.
 */
function clip(line: string, limit: number, focus = 0): string {
  if (line.length <= limit) return line;
  let start = Math.max(0, Math.min(focus - Math.floor(limit / 4), line.length - limit + 1));
  // Cutting one character to write `…` in its place gains nothing.
  if (start <= 1) start = 0;
  let end = start + limit - (start > 0 ? 1 : 0);
  if (end < line.length) end -= 1;
  // Never half of a surrogate pair.
  if (start > 0 && isLowSurrogate(line.charCodeAt(start))) start += 1;
  if (end < line.length && isHighSurrogate(line.charCodeAt(end - 1))) end -= 1;
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${end < line.length ? "…" : ""}`;
}

/** The excerpt of a listed event: the start of its text. `more`: the text goes on after `head`. */
function headExcerpt(head: string, more: boolean, limit: number): string {
  const line = oneLine(head);
  return clip(more ? `${line}…` : line, limit);
}

/**
 * The excerpt of a search hit: its text around `focus`, the place where the terms were found, or
 * its first words when `focus` is -1. `more`: the text goes on after `text`.
 */
function matchExcerpt(text: string, more: boolean, focus: number, limit: number): string {
  // Where the text begins: white space before its first word is neither shown nor marked as cut.
  const first = Math.max(0, text.search(NOT_BLANK));
  const from = focus < 0 ? first : focus;
  // Enough around the place to fill the excerpt once runs of white space have shrunk.
  let start = Math.max(first, focus - limit);
  let end = Math.min(text.length, from + limit * 4);
  if (start > first && isLowSurrogate(text.charCodeAt(start))) start += 1;
  if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
  if (focus < 0) return headExcerpt(text.slice(from, end), more || end < text.length, limit);
  // The place is the start of a word: no run of white space crosses it.
  const before = `${start > first ? "…" : ""}${collapse(text.slice(start, focus)).trimStart()}`;
  const after = collapse(text.slice(focus, end)).trimEnd();
  return clip(`${before}${after}${end < text.length || more ? "…" : ""}`, limit, before.length);
}

// --- Queries -------------------------------------------------------------------------------------

/** A period of the record: `from <= at < to`, in epoch milliseconds. Either end may be absent. */
export interface MemoryPeriod {
  from?: number | null;
  to?: number | null;
}

export interface MemoryAppendResult {
  /** The id of the event with this key: the new one, or the one already recorded. */
  id: number;
  /** False when the key was already recorded: nothing was written and the first event stands. */
  added: boolean;
}

export interface MemorySearchQuery extends MemoryPeriod {
  /**
   * Words and "quoted phrases", matched without regard to case or accents. A trailing `*` matches
   * a prefix. Nothing else is syntax: `NOT`, `-x`, `a:b` and `2026/001.234-5` are plain words.
   */
  query: string;
  types?: readonly MemoryType[] | null;
  /** Hits to return: MEMORY_SEARCH_LIMIT by default, at most MEMORY_SEARCH_LIMIT_MAX. */
  limit?: number | null;
}

export interface MemorySearchResult {
  /** By relevance, then newest first. Each excerpt is at most MEMORY_SEARCH_EXCERPT_CHARS long. */
  hits: MemoryEntry[];
  /** How many events match, of which `hits` holds the first. */
  total: number;
  /**
   * `all`: every term is in each hit. `any`: no event has every term, so the hits hold at least
   * one of them. Say so when showing them.
   */
  matched: "all" | "any";
  /** The terms searched for, as read from the query; a prefix term ends in `*`. */
  terms: string[];
}

export interface MemoryOpenRequest {
  id: number;
  /** Events to show before and after: MEMORY_OPEN_NEIGHBOURS by default, at most ..._MAX. */
  before?: number | null;
  after?: number | null;
  /** Where to start reading the text; `nextOffset` of the previous call continues it. */
  offset?: number | null;
}

export interface MemoryOpened {
  entry: MemoryEventHead;
  /** At most MEMORY_OPEN_CHARS characters of the text, from `offset`. */
  text: string;
  offset: number;
  /** Where the text continues, or null when this call reached its end. */
  nextOffset: number | null;
  /** The events just before and just after, oldest first, as excerpts. Never a trace. */
  before: MemoryEntry[];
  after: MemoryEntry[];
}

export interface MemoryTimelineQuery extends MemoryPeriod {
  types?: readonly MemoryType[] | null;
  /** Entries to return: MEMORY_TIMELINE_LIMIT by default, at most MEMORY_TIMELINE_LIMIT_MAX. */
  limit?: number | null;
  /** The id of the last entry already seen: the page starts after it. */
  after?: number | null;
}

export interface MemoryTimelinePage {
  /** Oldest first. Markers are included unless `types` was given. */
  entries: MemoryEntry[];
  /** How many more entries of the period come after these. */
  remaining: number;
}

export interface MemoryEventFilter extends MemoryPeriod {
  turnId?: string | null;
  kinds?: readonly MemoryEventKind[] | null;
  visibility?: readonly MemoryVisibility[] | null;
  limit?: number | null;
  /** The texts are left empty: for what only the heads of many long events tell. */
  withoutText?: boolean;
}

export interface MemorySummary {
  /** Events a memory tool can show (traces are not counted). */
  entries: number;
  /** The time of the oldest and of the newest of them, or null when there is none. */
  firstAt: number | null;
  lastAt: number | null;
}

/**
 * One agent's record. Lengths and offsets count characters as SQLite does (Unicode code points),
 * the unit of MEMORY_INDEXED_CHARS as well.
 */
export interface Registro {
  /**
   * Records one event, in one transaction, before this call returns: events are stored in call
   * order. A key already recorded writes nothing.
   */
  append(event: MemoryEventInput): Promise<MemoryAppendResult>;
  /** Records a batch in one transaction: all of it or, on failure, none. Results in input order. */
  appendMany(events: readonly MemoryEventInput[]): Promise<MemoryAppendResult[]>;
  /** Full-text search over searchable events. Never rejects because of what the query holds. */
  search(query: MemorySearchQuery): Promise<MemorySearchResult>;
  /** One entry with its text and neighbours; null when no entry a tool may show has this id. */
  open(request: MemoryOpenRequest): Promise<MemoryOpened | null>;
  /** The entries of a period in reading order; null when `after` is not the id of an entry. */
  timeline(query?: MemoryTimelineQuery): Promise<MemoryTimelinePage | null>;
  /**
   * Whole events in reading order, traces included: for Bastion's own use (the lookup mark, the
   * test port), never to answer a memory tool.
   */
  events(filter?: MemoryEventFilter): Promise<MemoryEvent[]>;
  /**
   * What the import and the sweep need to know of each event, in reading order and without its
   * text: all of them, or only the `last` ones, none later than `until`. With `turnIds`, only what was said in those turns
   * (messages and answers), with its text and who said it.
   */
  recorded(filter?: {
    last?: number | null;
    until?: number | null;
    turnIds?: readonly string[] | null;
  }): Promise<RecordedEvent[]>;
  summary(): Promise<MemorySummary>;
  /** A value kept beside the events, such as the flag of a finished import; null when unset. */
  getMeta(key: string): Promise<string | null>;
  setMeta(key: string, value: string): Promise<void>;
}

interface Conditions {
  sql: string[];
  params: sqlite.SQLInputValue[];
}

function marks(count: number): string {
  return Array.from({ length: count }, () => "?").join(", ");
}

function addPeriod(conditions: Conditions, period: MemoryPeriod): void {
  for (const [bound, operator] of [
    [period.from, ">="],
    [period.to, "<"],
  ] as const) {
    if (bound === undefined || bound === null) continue;
    if (typeof bound !== "number" || !Number.isFinite(bound)) {
      throw new TypeError("Invalid memory period.");
    }
    // Times are whole milliseconds: rounding a bound up keeps both comparisons exact.
    conditions.sql.push(`e.at ${operator} ?`);
    conditions.params.push(Math.ceil(bound));
  }
}

function addTypes(conditions: Conditions, types: readonly MemoryType[] | null | undefined): void {
  if (!types?.length) return;
  const alternatives: string[] = [];
  for (const type of new Set(types)) {
    if (!isMemoryType(type)) throw new TypeError("Invalid memory type.");
    const rule = MEMORY_TYPE_RULES[type];
    let alternative = `e.kind IN (${marks(rule.kinds.length)})`;
    conditions.params.push(...rule.kinds);
    if (rule.actors) {
      alternative += ` AND e.actor IN (${marks(rule.actors.length)})`;
      conditions.params.push(...rule.actors);
    }
    alternatives.push(`(${alternative})`);
  }
  conditions.sql.push(`(${alternatives.join(" OR ")})`);
}

function addValues<T extends string>(
  conditions: Conditions,
  column: string,
  allowed: readonly T[],
  values: readonly T[] | null | undefined,
  label: string,
): void {
  if (!values?.length) return;
  const chosen = [...new Set(values)];
  if (chosen.some((value) => !allowed.includes(value))) {
    throw new TypeError(`Invalid memory ${label}.`);
  }
  conditions.sql.push(`${column} IN (${marks(chosen.length)})`);
  conditions.params.push(...chosen);
}

/** A whole number from an optional argument, kept within its bounds. */
function bounded(value: unknown, fallback: number, least: number, most: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(most, Math.max(least, Math.trunc(value)));
}

interface SearchTerm {
  text: string;
  prefix: boolean;
}

const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** White space or a control character: what separates the terms of a query. */
function isBreak(character: string): boolean {
  const code = character.charCodeAt(0);
  return code <= 0x20 || code === 0x7f || /\s/.test(character);
}

/**
 * The terms of a query: words split on white space, and "quoted phrases" kept whole. A `*` right
 * after a term asks for a prefix match. A term without a letter or digit matches nothing, so it
 * is dropped; an unclosed quote runs to the end.
 */
function searchTerms(query: string): SearchTerm[] {
  const source = typeof query === "string" ? query.slice(0, MEMORY_QUERY_CHARS) : "";
  const terms: SearchTerm[] = [];
  const seen = new Set<string>();
  let index = 0;
  while (index < source.length && terms.length < MEMORY_QUERY_TERMS) {
    if (isBreak(source[index])) {
      index += 1;
      continue;
    }
    let text: string;
    let prefix = false;
    if (source[index] === '"') {
      const close = source.indexOf('"', index + 1);
      const end = close === -1 ? source.length : close;
      // A control character would end the expression SQLite parses: inside a phrase it is a space.
      text = Array.from(source.slice(index + 1, end), (character) =>
        isBreak(character) ? " " : character,
      )
        .join("")
        .trim();
      index = Math.min(end + 1, source.length);
      while (source[index] === "*") {
        prefix = true;
        index += 1;
      }
    } else {
      let end = index;
      while (end < source.length && source[end] !== '"' && !isBreak(source[end])) end += 1;
      const word = source.slice(index, end);
      text = word.replace(/\*+$/, "");
      prefix = text.length < word.length;
      index = end;
    }
    if (!HAS_LETTER_OR_DIGIT.test(text)) continue;
    const shown = `${text}${prefix ? "*" : ""}`;
    if (seen.has(shown)) continue;
    seen.add(shown);
    terms.push({ text, prefix });
  }
  return terms;
}

/**
 * The FTS5 expression for the terms. Every term is a quoted string, so nothing in it is read as
 * an operator, a column or a negation; the `*` of a prefix stays outside the quotes.
 */
function matchExpression(terms: readonly SearchTerm[], operator: "AND" | "OR"): string {
  return terms
    .map((term) => `"${term.text.replaceAll('"', '""')}"${term.prefix ? "*" : ""}`)
    .join(` ${operator} `);
}

const WORD = "\\p{L}\\p{N}";
/**
 * The combining accents, which the index takes as part of the letter before them. Without U+0345:
 * ignoring case, it would stand for the Greek letter iota as well.
 */
const ACCENT = "\\u0300-\\u0344\\u0346-\\u036f";
const ACCENTS = new RegExp(`[${ACCENT}]+`, "gu");
const NOT_IN_A_WORD = new RegExp(`[^${WORD}${ACCENT}]+`, "u");

/** The letter without its accents, in lower case. */
function plainLetter(letter: string): string {
  return letter.normalize("NFD").replace(ACCENTS, "").toLowerCase();
}

/** The accented forms of each plain Latin letter (`c`: `çćĉċč…`), which the index reads as it. */
const ACCENTED_FORMS = new Map<string, string>();
for (const [first, last] of [
  [0x00c0, 0x024f],
  [0x1e00, 0x1eff],
]) {
  for (let code = first; code <= last; code += 1) {
    const letter = String.fromCodePoint(code);
    const plain = plainLetter(letter);
    if (/^[a-z]$/.test(plain)) {
      ACCENTED_FORMS.set(plain, `${ACCENTED_FORMS.get(plain) ?? ""}${letter}`);
    }
  }
}

function letterPattern(letter: string): string {
  const plain = plainLetter(letter);
  const forms = ACCENTED_FORMS.get(plain);
  // A letter or a digit is never special in a pattern.
  return `${forms ? `[${plain}${forms}]` : letter}[${ACCENT}]*`;
}

/** A phrase is found by its first words: the work at each place of the text stays bounded. */
const PHRASE_WORDS_SOUGHT = 8;
/** Only this many places where terms are found count when choosing where to cut an excerpt. */
const PLACES_SEEN = 256;

/**
 * A pattern that finds a term in a text much as the index matches it: whole words, in any case,
 * with or without accents, the words of a phrase apart by anything that is not a letter or digit.
 */
function termPattern(term: SearchTerm): string | null {
  const words = term.text
    .normalize("NFC")
    .split(NOT_IN_A_WORD)
    .map((word) => Array.from(word.replace(ACCENTS, ""), letterPattern).join(""))
    .filter(Boolean);
  if (!words.length) return null;
  const whole = words.length > PHRASE_WORDS_SOUGHT || !term.prefix;
  return (
    words.slice(0, PHRASE_WORDS_SOUGHT).join(`(?![${ACCENT}])[^${WORD}]+`) +
    (whole ? `(?![${WORD}])` : "")
  );
}

/**
 * Tells where to cut the excerpt of a hit: the first place of its text where most of the terms are
 * found within `span` characters, or -1 when it finds none (the index and this pattern may differ
 * on an unusual letter). Linear in the text, whatever it holds.
 */
function excerptFinder(terms: readonly SearchTerm[], span: number): (text: string) => number {
  const patterns = terms.map(termPattern).filter((pattern) => pattern !== null);
  let finder: RegExp;
  try {
    if (!patterns.length) return () => -1;
    finder = new RegExp(
      `(?<![${WORD}${ACCENT}])(?:${patterns.map((pattern) => `(${pattern})`).join("|")})`,
      "giu",
    );
  } catch {
    // A pattern the engine refuses, for its size: the excerpt is then the start of the text.
    return () => -1;
  }
  const most = patterns.length === 1 ? 1 : PLACES_SEEN;
  return (text) => {
    const places: { at: number; term: number }[] = [];
    finder.lastIndex = 0;
    while (places.length < most) {
      const match = finder.exec(text);
      if (!match) break;
      places.push({ at: match.index, term: match.indexOf(match[0], 1) });
    }
    let best = -1;
    let found = 0;
    for (let first = 0; first < places.length && found < patterns.length; first += 1) {
      const seen = new Set<number>();
      for (
        let next = first;
        next < places.length && places[next].at - places[first].at < span;
        next += 1
      ) {
        seen.add(places[next].term);
      }
      if (seen.size > found) {
        found = seen.size;
        best = places[first].at;
      }
    }
    return best;
  };
}

/**
 * node:sqlite reads a text back only up to its first NUL character, and SQLite measures and cuts
 * it the same way: a NUL is stored as U+FFFD, the replacement character, so nothing after it is
 * lost. (A lone surrogate becomes U+FFFD as well, when the text is encoded.)
 */
function storable(text: string): string {
  return text.includes("\u0000") ? text.replaceAll("\u0000", "\uFFFD") : text;
}

function storableOrNull(text: string | null): string | null {
  return text === null ? null : storable(text);
}

/**
 * A JSON escape as it is written in a text: two `\u` escapes that together are one character, one
 * `\u` escape, or a short one. Lower case only, as JSON has them.
 */
const JSON_ESCAPE =
  /\\(?:u([dD][89abAB][0-9a-fA-F]{2})\\u([dD][c-fC-F][0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|(["\\/bfnrt]))/g;

/**
 * The text with each JSON escape replaced by what it stands for, one level deep. A line break, a
 * tab or any other control character becomes a space: all the index needs is that it separates
 * words. What is not an escape stays as written, and so does half of a surrogate pair, which
 * stands for no character.
 */
function unescapeJson(text: string): string {
  return text.replace(
    JSON_ESCAPE,
    (written: string, high?: string, low?: string, unit?: string, short?: string) => {
      if (short !== undefined)
        return short === '"' || short === "/" || short === "\\" ? short : " ";
      if (high !== undefined && low !== undefined) {
        return String.fromCharCode(Number.parseInt(high, 16), Number.parseInt(low, 16));
      }
      const code = Number.parseInt(unit ?? "", 16);
      if (isHighSurrogate(code) || isLowSurrogate(code)) return written;
      return code < 0x20 || (code >= 0x7f && code <= 0x9f) ? " " : String.fromCharCode(code);
    },
  );
}

/**
 * What the index reads of a text: its first MEMORY_INDEXED_CHARS characters and, when they hold
 * JSON escapes, a second copy of them with the escapes replaced by what they stand for. A tool's
 * arguments and many results are kept as JSON, where a line break is written `\n` and a letter
 * may be written `\u00e7`: read as written, the word after a line break is glued to that `n` and
 * `Licita\u00e7\u00e3o` is three pieces, so neither is found. Both copies are indexed because a
 * text that is not JSON may hold the same characters: `C:\new\table` is still found by `new`.
 * The stored text is never changed: only the index sees the second copy.
 */
function indexedBody(text: string): string {
  const head = firstCharacters(text, MEMORY_INDEXED_CHARS);
  if (!head.includes("\\")) return head;
  let plain = head;
  for (let level = 0; level < MEMORY_INDEXED_JSON_LEVELS; level += 1) {
    const next = unescapeJson(plain);
    if (next === plain) break;
    plain = next;
  }
  return plain === head ? head : `${head}\n${plain}`;
}

interface StoredEvent extends NormalizedMemoryEvent {
  metaJson: string | null;
}

function storedEvent(input: MemoryEventInput): StoredEvent {
  const normalized = normalizeMemoryEvent(input);
  const event: NormalizedMemoryEvent = {
    ...normalized,
    key: storable(normalized.key),
    turnId: storableOrNull(normalized.turnId),
    callId: storableOrNull(normalized.callId),
    tool: storableOrNull(normalized.tool),
    provider: storableOrNull(normalized.provider),
    text: storable(normalized.text),
  };
  let metaJson: string | null = null;
  if (Object.keys(event.meta).length) {
    try {
      metaJson = JSON.stringify(event.meta) ?? null;
    } catch {
      throw new TypeError("Invalid memory event meta.");
    }
  }
  return { ...event, metaJson };
}

/** Opens the database at `path`, which must have passed inspectRegistroFile. */
function openDatabase(path: string): sqlite.DatabaseSync {
  let db: sqlite.DatabaseSync | null = null;
  try {
    // No integrity check here: it reads the whole file, so its cost grows with the registro, and
    // it would run on the main process at an agent's first use of memory. A damaged file is
    // reported by the read or the write that meets the damage, as a MemoryUnavailableError.
    db = new sqlite.DatabaseSync(path);
    prepareDatabase(db);
    return db;
  } catch (error) {
    try {
      db?.close();
    } catch {
      // The first failure is the one to report.
    }
    throw unavailable(error, "cannot_open");
  }
}

class SqliteRegistro implements Registro {
  readonly #path: string;
  readonly #used: (registro: SqliteRegistro) => void;
  readonly #statements = new Map<string, sqlite.StatementSync>();
  /** The open database, or null while it rests. */
  #open: sqlite.DatabaseSync | null = null;
  #closed = false;

  /** Opens the database. `used` is told at each use, right after the database is open. */
  constructor(path: string, used: (registro: SqliteRegistro) => void) {
    this.#path = path;
    this.#used = used;
    this.#open = openDatabase(path);
    used(this);
  }

  /**
   * Closes the files until the next use, which opens them again: whoever holds this record notices
   * nothing. Every operation runs from start to end inside its call, so none is ever under way
   * when this is called.
   */
  rest(): void {
    const db = this.#open;
    this.#open = null;
    this.#statements.clear();
    try {
      // The last connection to close moves the write-ahead log into the file and removes it.
      db?.close();
    } catch {
      // Nothing to do for a database that does not close: it is not used again.
    }
  }

  /** Closes the record for good. */
  close(): void {
    this.#closed = true;
    this.rest();
  }

  get #db(): sqlite.DatabaseSync {
    if (this.#open) return this.#open;
    // It was there when the record was handed out. Opening a file that is gone would make an empty
    // record in its place, without its history and without a word.
    if (!existsSync(this.#path)) throw new MemoryUnavailableError("cannot_open");
    this.#open = openDatabase(this.#path);
    return this.#open;
  }

  append(event: MemoryEventInput): Promise<MemoryAppendResult> {
    return this.#run(() => {
      const stored = storedEvent(event);
      const existing = this.#find(stored.key);
      if (existing !== null) return { id: existing, added: false };
      return this.#transaction(() => this.#insert(stored));
    });
  }

  appendMany(events: readonly MemoryEventInput[]): Promise<MemoryAppendResult[]> {
    return this.#run(() => {
      // Every event is checked before the first is written.
      const stored = events.map(storedEvent);
      if (!stored.length) return [];
      return this.#transaction(() =>
        stored.map((event) => {
          const existing = this.#find(event.key);
          return existing === null ? this.#insert(event) : { id: existing, added: false };
        }),
      );
    });
  }

  search(query: MemorySearchQuery): Promise<MemorySearchResult> {
    return this.#run(() => {
      const terms = searchTerms(query.query);
      const limit = bounded(query.limit, MEMORY_SEARCH_LIMIT, 1, MEMORY_SEARCH_LIMIT_MAX);
      const filter: Conditions = { sql: [], params: [] };
      addPeriod(filter, query);
      addTypes(filter, query.types);
      const result: MemorySearchResult = {
        hits: [],
        total: 0,
        matched: "all",
        terms: terms.map((term) => `${term.text}${term.prefix ? "*" : ""}`),
      };
      if (!terms.length) return result;
      let match = matchExpression(terms, "AND");
      let ids = this.#rank(match, filter, limit);
      if (!ids.length && terms.length > 1) {
        match = matchExpression(terms, "OR");
        ids = this.#rank(match, filter, limit);
        if (ids.length) result.matched = "any";
      }
      if (!ids.length) return result;
      result.total = ids.length < limit ? ids.length : this.#countMatches(match, filter);
      // Terms count as found together when one excerpt can show them.
      const focusOf = excerptFinder(terms, Math.floor(MEMORY_SEARCH_EXCERPT_CHARS / 2));
      for (const id of ids) {
        const row = this.#statement(HIT_BY_ID).get(MEMORY_INDEXED_CHARS, id);
        if (!row) continue;
        const head = headOf(row);
        const indexed = String(row.head ?? "");
        result.hits.push({
          ...head,
          excerpt: matchExcerpt(
            indexed,
            head.length > MEMORY_INDEXED_CHARS,
            focusOf(indexed),
            MEMORY_SEARCH_EXCERPT_CHARS,
          ),
        });
      }
      return result;
    });
  }

  open(request: MemoryOpenRequest): Promise<MemoryOpened | null> {
    return this.#run(() => {
      if (!Number.isSafeInteger(request.id)) return null;
      const offset = bounded(request.offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const row = this.#statement(OPEN_BY_ID).get(
        offset + 1,
        MEMORY_OPEN_CHARS,
        offset + 1,
        MEMORY_OPEN_CHARS,
        request.id,
      );
      if (!row) return null;
      const entry = headOf(row);
      const end = offset + Number(row.taken);
      const neighbours = (sql: string, count: number): MemoryEntry[] =>
        count
          ? this.#statement(sql)
              .all(...headParameters(MEMORY_NEIGHBOUR_EXCERPT_CHARS), entry.at, entry.id, count)
              .map((neighbour) => this.#entry(neighbour, MEMORY_NEIGHBOUR_EXCERPT_CHARS))
          : [];
      return {
        entry,
        text: String(row.chunk),
        offset: Math.min(offset, entry.length),
        nextOffset: end < entry.length ? end : null,
        before: neighbours(
          NEIGHBOURS_BEFORE,
          bounded(request.before, MEMORY_OPEN_NEIGHBOURS, 0, MEMORY_OPEN_NEIGHBOURS_MAX),
        ).reverse(),
        after: neighbours(
          NEIGHBOURS_AFTER,
          bounded(request.after, MEMORY_OPEN_NEIGHBOURS, 0, MEMORY_OPEN_NEIGHBOURS_MAX),
        ),
      };
    });
  }

  timeline(query: MemoryTimelineQuery = {}): Promise<MemoryTimelinePage | null> {
    return this.#run(() => {
      const limit = bounded(query.limit, MEMORY_TIMELINE_LIMIT, 1, MEMORY_TIMELINE_LIMIT_MAX);
      const conditions: Conditions = { sql: [SHOWN], params: [] };
      addPeriod(conditions, query);
      addTypes(conditions, query.types);
      if (query.after !== undefined && query.after !== null) {
        const position = Number.isSafeInteger(query.after)
          ? this.#statement(POSITION_BY_ID).get(query.after)
          : undefined;
        if (!position) return null;
        conditions.sql.push("(e.at, e.seq) > (?, ?)");
        conditions.params.push(Number(position.at), query.after);
      }
      const where = conditions.sql.join(" AND ");
      const entries = this.#db
        .prepare(
          `SELECT ${HEAD_COLUMNS}, ${LISTED_HEAD} FROM events e WHERE ${where} ` +
            "ORDER BY e.at, e.seq LIMIT ?",
        )
        .all(...headParameters(MEMORY_TIMELINE_EXCERPT_CHARS), ...conditions.params, limit)
        .map((row) => this.#entry(row, MEMORY_TIMELINE_EXCERPT_CHARS));
      let remaining = 0;
      if (entries.length === limit) {
        const counted = this.#db
          .prepare(`SELECT count(*) AS total FROM events e WHERE ${where}`)
          .get(...conditions.params);
        remaining = Number(counted?.total ?? 0) - entries.length;
      }
      return { entries, remaining };
    });
  }

  events(filter: MemoryEventFilter = {}): Promise<MemoryEvent[]> {
    return this.#run(() => {
      const conditions: Conditions = { sql: [], params: [] };
      if (filter.turnId !== undefined && filter.turnId !== null) {
        conditions.sql.push("e.turn_id = ?");
        conditions.params.push(storable(String(filter.turnId)));
      }
      addValues(conditions, "e.kind", MEMORY_EVENT_KINDS, filter.kinds, "kind");
      addValues(conditions, "e.visibility", MEMORY_VISIBILITIES, filter.visibility, "visibility");
      addPeriod(conditions, filter);
      const where = conditions.sql.length ? `WHERE ${conditions.sql.join(" AND ")}` : "";
      const limit = bounded(filter.limit, -1, 1, Number.MAX_SAFE_INTEGER);
      return this.#db
        .prepare(
          `SELECT ${HEAD_COLUMNS}, ${filter.withoutText ? "''" : "e.text"} AS text FROM events e ${where} ORDER BY e.at, e.seq LIMIT ?`,
        )
        .all(...conditions.params, limit)
        .map((row) => ({ ...headOf(row), text: String(row.text) }));
    });
  }

  recorded(
    filter: {
      last?: number | null;
      until?: number | null;
      turnIds?: readonly string[] | null;
    } = {},
  ): Promise<RecordedEvent[]> {
    return this.#run(() => {
      const limit = bounded(filter.last, -1, 1, Number.MAX_SAFE_INTEGER);
      const { turnIds, until } = filter;
      const conditions: Conditions = { sql: [], params: [] };
      if (turnIds) {
        // As one parameter: a statement takes a bounded number of them.
        conditions.sql.push("turn_id IN (SELECT value FROM json_each(?))");
        conditions.sql.push("kind IN ('message', 'answer')");
        conditions.params.push(JSON.stringify(turnIds.map(storable)));
      }
      if (until !== undefined && until !== null) {
        conditions.sql.push("at <= ?");
        conditions.params.push(until);
      }
      const where = conditions.sql.length ? `WHERE ${conditions.sql.join(" AND ")} ` : "";
      return this.#db
        .prepare(
          `SELECT key, at, kind, turn_id, provider, origin${turnIds ? ", actor, text" : ""} ` +
            `FROM events ${where}ORDER BY at DESC, seq DESC LIMIT ?`,
        )
        .all(...conditions.params, limit)
        .map((row) => ({
          ...(turnIds ? { actor: String(row.actor) as MemoryActor, text: String(row.text) } : {}),
          key: String(row.key),
          at: Number(row.at),
          kind: String(row.kind) as MemoryEventKind,
          turnId: textOrNull(row.turn_id),
          provider: textOrNull(row.provider),
          origin: String(row.origin) as MemoryOrigin,
        }))
        .reverse();
    });
  }

  summary(): Promise<MemorySummary> {
    return this.#run(() => {
      const row = this.#statement(SUMMARY).get();
      const entries = Number(row?.entries ?? 0);
      return {
        entries,
        firstAt: entries ? Number(row?.first_at) : null,
        lastAt: entries ? Number(row?.last_at) : null,
      };
    });
  }

  getMeta(key: string): Promise<string | null> {
    return this.#run(() => {
      const row = this.#statement(META_GET).get(storable(String(key)));
      return typeof row?.value === "string" ? row.value : null;
    });
  }

  setMeta(key: string, value: string): Promise<void> {
    return this.#run(() => {
      if (typeof key !== "string" || !key || typeof value !== "string") {
        throw new TypeError("Invalid memory meta.");
      }
      this.#statement(META_SET).run(storable(key), storable(value));
    });
  }

  /**
   * Runs the work now, inside the call, so that writes keep the order of the calls. A failure of
   * the database rejects with a MemoryUnavailableError; a bad argument with a TypeError.
   */
  #run<T>(work: () => T): Promise<T> {
    try {
      if (this.#closed) throw new MemoryUnavailableError("closed");
      void this.#db;
      this.#used(this);
      return Promise.resolve(work());
    } catch (error) {
      return Promise.reject(error instanceof TypeError ? error : unavailable(error, "io"));
    }
  }

  #statement(sql: string): sqlite.StatementSync {
    let statement = this.#statements.get(sql);
    if (!statement) {
      statement = this.#db.prepare(sql);
      this.#statements.set(sql, statement);
    }
    return statement;
  }

  #transaction<T>(work: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      } catch {
        // The first failure is the one to report.
      }
      throw error;
    }
  }

  #find(key: string): number | null {
    const row = this.#statement(FIND_BY_KEY).get(key);
    return row ? Number(row.seq) : null;
  }

  /** Writes an event whose key #find did not see, and indexes it. Call inside a transaction. */
  #insert(event: StoredEvent): MemoryAppendResult {
    const written = this.#statement(INSERT_EVENT).run(
      event.key,
      event.at,
      event.kind,
      event.actor,
      event.visibility,
      event.origin,
      event.turnId,
      event.callId,
      event.tool,
      event.provider,
      event.metaJson,
      event.text,
    );
    if (Number(written.changes) === 0) {
      // Another connection recorded the key since #find looked: its event stands.
      const existing = this.#find(event.key);
      if (existing === null) throw new MemoryUnavailableError("io");
      return { id: existing, added: false };
    }
    const id = Number(written.lastInsertRowid);
    // Only what a search may return is indexed.
    if (isSearchable(event.visibility)) {
      this.#statement(INDEX_EVENT).run(id, indexedBody(event.text));
    }
    return { id, added: true };
  }

  /** The ids of the best matches: by relevance, then newest first. */
  #rank(match: string, filter: Conditions, limit: number): number[] {
    const where = ["events_fts MATCH ?", "e.visibility = 'search'", ...filter.sql].join(" AND ");
    return this.#db
      .prepare(
        "SELECT e.seq AS id FROM events_fts JOIN events e ON e.seq = events_fts.rowid " +
          `WHERE ${where} ORDER BY bm25(events_fts), e.at DESC, e.seq DESC LIMIT ?`,
      )
      .all(match, ...filter.params, limit)
      .map((row) => Number(row.id));
  }

  #countMatches(match: string, filter: Conditions): number {
    if (!filter.sql.length) {
      // Only searchable events are in the index: with no filter, the index alone can count.
      const all = this.#statement(COUNT_MATCHES).get(match);
      return Number(all?.total ?? 0);
    }
    const where = ["events_fts MATCH ?", "e.visibility = 'search'", ...filter.sql].join(" AND ");
    const row = this.#db
      .prepare(
        "SELECT count(*) AS total FROM events_fts JOIN events e ON e.seq = events_fts.rowid " +
          `WHERE ${where}`,
      )
      .get(match, ...filter.params);
    return Number(row?.total ?? 0);
  }

  /** A listed event: its head and the start of its text, read as LISTED_HEAD for `limit`. */
  #entry(row: Row, limit: number): MemoryEntry {
    const read = String(row.head ?? "");
    const start = firstCharacters(read, limit * 4);
    // One character more than the excerpt reads was asked for: when it came, the text goes on.
    return { ...headOf(row), excerpt: headExcerpt(start, start.length < read.length, limit) };
  }
}

// --- Store ---------------------------------------------------------------------------------------

/**
 * How many records a store keeps open at once, about three files each: more than are in use at one
 * time, and few enough for hundreds of agents and threads to have their record read at the start.
 */
export const MEMORY_OPEN_RECORDS = 32;

/** How the folder of a removed record is called while it is not gone yet: in no other's way. */
const REMOVED_FOLDER_PREFIX = "memory-removed-";
/** Why a rename may fail for a moment on Windows: a file just closed may still be held. */
const HELD_FILE_CODES = new Set<unknown>(["EBUSY", "EPERM", "EACCES"]);
const HELD_FILE_RETRIES = 5;
const HELD_FILE_DELAY_MS = 50;

/** A removal under way, for a caller that may stop waiting for it. */
export interface MemoryRemoval {
  /** Set to false to call the removal off: nothing is removed that was not removed yet. */
  wanted: boolean;
  /** The record is gone from the agent, though its files may still be there under another name. */
  gone: boolean;
}

async function renameHeld(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      if (attempt >= HELD_FILE_RETRIES || !HELD_FILE_CODES.has(errorCode(error))) throw error;
      await delay(HELD_FILE_DELAY_MS);
    }
  }
}

/**
 * The memory of every agent of a profile: one registro per agent under userData/memory, opened on
 * first use, and userData/memory.json, which records the version that wrote them.
 */
export class MemoryStore {
  readonly #userDataPath: string;
  readonly #registros = new Map<string, Promise<SqliteRegistro>>();
  readonly #removals = new Map<string, Promise<void>>();
  /** The records whose files are open, the least recently used first. */
  readonly #open = new Set<SqliteRegistro>();
  readonly #openRecords: number;
  #root: Promise<void> | null = null;

  constructor(userDataPath: string, { openRecords = MEMORY_OPEN_RECORDS } = {}) {
    this.#userDataPath = userDataPath;
    this.#openRecords = Math.max(1, openRecords);
  }

  /**
   * The agent's record, created when the agent has none. Rejects with a MemoryUnavailableError
   * when it cannot be opened, is not a database or was written by a newer version; nothing on disk
   * changes then, and the next call tries again. The record stays good for as long as it is not
   * deleted and the store is not closed: its files are closed while others are used more.
   */
  registro(botId: string): Promise<Registro> {
    let opening = this.#registros.get(botId);
    if (!opening) {
      const attempt = this.#openRecord(botId);
      opening = attempt;
      this.#registros.set(botId, attempt);
      attempt.catch(() => {
        if (this.#registros.get(botId) === attempt) this.#registros.delete(botId);
      });
    }
    return opening;
  }

  /**
   * Closes the agent's record and removes its folder, with the database and its side files. A
   * record handed out before stops working; the agent's next record starts empty.
   *
   * The folder first leaves the memory folder in one step. When that fails this rejects, and the
   * record is whole. Once it left, the record is gone: files that cannot be removed then are left
   * to `removeLeftovers`. A profile whose memory folder is not a folder holds no record: there is
   * nothing to remove.
   */
  delete(botId: string, request: MemoryRemoval = { wanted: true, gone: false }): Promise<void> {
    const opening = this.#registros.get(botId);
    this.#registros.delete(botId);
    const removal = this.#remove(botId, opening, this.#removals.get(botId), request);
    this.#removals.set(botId, removal);
    const forget = () => {
      if (this.#removals.get(botId) === removal) this.#removals.delete(botId);
    };
    removal.then(forget, forget);
    return removal;
  }

  /** Closes every open record. Records open again on their next use. */
  async close(): Promise<void> {
    const openings = [...this.#registros.values()];
    this.#registros.clear();
    await Promise.allSettled([...this.#removals.values()]);
    for (const opening of openings) this.#shut(await opening.catch(() => null));
  }

  /** Removes what earlier deletions could not. Never rejects: what stays is tried again later. */
  async removeLeftovers(): Promise<void> {
    for (const home of await this.#removedHomes()) {
      const names = await readdir(home).catch(() => []);
      for (const name of names) {
        if (!name.startsWith(REMOVED_FOLDER_PREFIX)) continue;
        await rm(join(home, name), { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /**
   * Where a removed record goes: beside the memory folder, never inside it, where a backup or a
   * count would take it for a record. When the memory folder is a link to another disk, beside
   * what it links to: a folder does not move between disks in one step.
   */
  async #removedHomes(): Promise<string[]> {
    const linked = await realpath(join(this.#userDataPath, MEMORY_FOLDER)).catch(() => null);
    const own = await realpath(this.#userDataPath).catch(() => null);
    const beside = linked === null ? null : dirname(linked);
    return [this.#userDataPath, ...(beside !== null && beside !== own ? [beside] : [])];
  }

  /** A record is used now: the files of the least recently used ones are closed. */
  #used(registro: SqliteRegistro): void {
    this.#open.delete(registro);
    this.#open.add(registro);
    for (const idle of this.#open) {
      if (this.#open.size <= this.#openRecords) return;
      this.#open.delete(idle);
      idle.rest();
    }
  }

  #shut(registro: SqliteRegistro | null | undefined): void {
    if (!registro) return;
    this.#open.delete(registro);
    registro.close();
  }

  async #openRecord(botId: string): Promise<SqliteRegistro> {
    const path = registroPath(this.#userDataPath, botId);
    // A folder being removed is gone before a new record is made in its place.
    await this.#removals.get(botId)?.catch(() => undefined);
    try {
      await this.#prepareRoot();
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      if (!(await inspectRegistroFile(path))) {
        // Created here so that the database, and the side files that copy its mode, are private.
        await writeFile(path, "", { flag: "wx", mode: 0o600 }).catch((error: unknown) => {
          if (errorCode(error) !== "EEXIST") throw error;
        });
      }
    } catch (error) {
      throw unavailable(error, "cannot_open");
    }
    return new SqliteRegistro(path, (registro) => this.#used(registro));
  }

  #prepareRoot(): Promise<void> {
    if (!this.#root) {
      const preparing = prepareMemoryRoot(this.#userDataPath);
      this.#root = preparing;
      preparing.catch(() => {
        if (this.#root === preparing) this.#root = null;
      });
    }
    return this.#root;
  }

  async #remove(
    botId: string,
    opening: Promise<SqliteRegistro> | undefined,
    earlier: Promise<void> | undefined,
    request: MemoryRemoval,
  ): Promise<void> {
    const folder = dirname(registroPath(this.#userDataPath, botId));
    await earlier?.catch(() => undefined);
    this.#shut(await opening?.catch(() => null));
    let aside: string | null;
    try {
      aside = await this.#moveAside(folder, request);
      if (aside !== null && !request.wanted) {
        // Called off while the folder moved: the agent stays, and so does its record.
        await renameHeld(aside, folder);
        throw new MemoryUnavailableError("io");
      }
    } catch (error) {
      throw unavailable(error, "io");
    }
    request.gone = true;
    if (aside === null) return;
    // Retried: on Windows a file just closed may still be held for a moment.
    await rm(aside, {
      recursive: true,
      force: true,
      maxRetries: HELD_FILE_RETRIES,
      retryDelay: HELD_FILE_DELAY_MS,
    }).catch(() => {
      console.warn("Memory record removed, but not all of its files: they go at a later start.");
    });
  }

  /** Moves a record's folder out of the memory folder. Null when there is no record to move. */
  async #moveAside(folder: string, request: MemoryRemoval): Promise<string | null> {
    try {
      if (!(await stat(dirname(folder))).isDirectory()) return null;
      const name = `${REMOVED_FOLDER_PREFIX}${randomUUID()}`;
      const [home, linkedHome] = await this.#removedHomes();
      if (!request.wanted) throw new MemoryUnavailableError("io");
      const aside = join(home, name);
      try {
        await renameHeld(folder, aside);
        return aside;
      } catch (error) {
        if (errorCode(error) !== "EXDEV" || linkedHome === undefined) throw error;
        await renameHeld(folder, join(linkedHome, name));
        return join(linkedHome, name);
      }
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }
}

// --- Reading a database file from outside the store ----------------------------------------------

/**
 * A connection that reads a database file and changes nothing. While a write-ahead log is there,
 * another connection may be writing: this one is read-only and reads through the log. With no log,
 * a read-only connection would leave new side files beside the file; one that may write removes
 * its own on close, and `query_only` keeps it from writing.
 */
async function openReader(path: string): Promise<sqlite.DatabaseSync> {
  if ((await regularFileSize(path)) === null) throw new MemoryUnavailableError("cannot_open");
  const shared = (await regularFileSize(`${path}-wal`)) !== null;
  const reader = new sqlite.DatabaseSync(path, { readOnly: shared });
  if (!shared) reader.exec("PRAGMA query_only = ON");
  return reader;
}

function countEvents(db: sqlite.DatabaseSync): number {
  const table = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE name = 'events'").get();
  if (!table) throw new MemoryUnavailableError("not_a_database");
  return Number(db.prepare("SELECT count(*) AS events FROM events").get()?.events ?? 0);
}

/**
 * How many events a registro file holds, read on a connection of its own (the store may have the
 * file open). Rejects with a MemoryUnavailableError when the file cannot be read as a registro of
 * a version this build knows. Changes nothing on disk.
 */
export async function countRegistroEvents(path: string): Promise<number> {
  let reader: sqlite.DatabaseSync | null = null;
  try {
    reader = await openReader(path);
    if (userVersion(reader) > MEMORY_STATE_VERSION) {
      throw new MemoryUnavailableError("newer_version");
    }
    return countEvents(reader);
  } catch (error) {
    throw unavailable(error, "cannot_open");
  } finally {
    reader?.close();
  }
}

export type RegistroCopyMethod = "backup" | "vacuum";

/**
 * The pages backup() copies in one step: the most it takes, far more than a registro has, so the
 * copy is always one step. Not -1, SQLite's own word for "all of them", which some Node versions
 * refuse ("must be a positive integer"), nor 0, with which the copy never ends.
 */
const BACKUP_PAGES_PER_STEP = 2_147_483_647;

/** The codes of the errors node:sqlite throws for an argument it does not accept. */
const ARGUMENT_REFUSED = new Set([
  "ERR_OUT_OF_RANGE",
  "ERR_INVALID_ARG_TYPE",
  "ERR_INVALID_ARG_VALUE",
]);

/**
 * Copies the database `reader` has open to `destination` with backup(). False when this Node has
 * no backup() or its backup() refuses how it is called here: nothing was copied, and the caller
 * copies another way. A failure to read the source or to write the copy is thrown.
 */
async function backedUp(reader: sqlite.DatabaseSync, destination: string): Promise<boolean> {
  if (typeof sqlite.backup !== "function") return false;
  try {
    // In one step: a write on another connection restarts a backup made in several.
    await sqlite.backup(reader, destination, { rate: BACKUP_PAGES_PER_STEP });
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (typeof code === "string" && ARGUMENT_REFUSED.has(code)) return false;
    throw error;
  }
}

/**
 * Writes a complete, consistent copy of a registro file to `destination` (absent or empty), read
 * on a connection of its own while the store may be writing. The copy is one file that opens
 * alone: no write-ahead log goes with it. Returns the events it holds.
 *
 * `backup` copies the pages off the main thread; `vacuum` (VACUUM INTO) blocks while it copies and
 * is used where node:sqlite has no backup() (before Node 22.16) or has one that refuses its
 * arguments.
 */
export async function copyRegistro(
  source: string,
  destination: string,
  method: RegistroCopyMethod = "backup",
): Promise<{ events: number }> {
  let reader: sqlite.DatabaseSync | null = null;
  try {
    reader = await openReader(source);
    countEvents(reader);
    if (method !== "backup" || !(await backedUp(reader, destination))) {
      // It writes the destination only, and SQLite still refuses it under query_only.
      reader.exec("PRAGMA query_only = OFF");
      reader.prepare("VACUUM INTO ?").run(destination);
    }
  } catch (error) {
    throw unavailable(error, "cannot_open");
  } finally {
    reader?.close();
  }
  let copy: sqlite.DatabaseSync | null = null;
  try {
    copy = new sqlite.DatabaseSync(destination);
    // A page copy keeps the write-ahead format, which makes any reader create side files.
    copy.exec("PRAGMA journal_mode = DELETE");
    return { events: countEvents(copy) };
  } catch (error) {
    throw unavailable(error, "io");
  } finally {
    copy?.close();
  }
}
