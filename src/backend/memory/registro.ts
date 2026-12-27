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
  isMemoryTime,
  isMemoryType,
  isSearchable,
  MEMORY_ACTORS,
  MEMORY_EVENT_KINDS,
  MEMORY_MARKER_TYPES,
  MEMORY_ORIGINS,
  MEMORY_TYPE_RULES,
  MEMORY_VISIBILITIES,
  type MemoryActor,
  type MemoryEntry,
  type MemoryEvent,
  type MemoryEventHead,
  type MemoryEventInput,
  type MemoryEventKind,
  type MemoryEventPart,
  type MemoryMarkerType,
  type MemoryMeta,
  type MemoryOrigin,
  type MemoryPosition,
  type MemoryType,
  type MemoryVisibility,
  markerKey,
  type NormalizedMemoryEvent,
  normalizeMemoryEvent,
} from "./events";
import type { RecordedEvent } from "./history-import";
import {
  closesOver,
  type MemoryNote,
  NOTE_BASES,
  NOTE_CLOSERS,
  NOTE_CLOSINGS,
  NOTE_KINDS,
  NOTE_ORIGINS,
  NOTE_SOURCE_ROLES,
  type NoteBasis,
  type NoteCloser,
  type NoteClosing,
  type NoteClosureWrite,
  type NoteCreation,
  type NoteKind,
  type NoteOrigin,
  type NoteSource,
  type NoteSourceInput,
  type NoteSourceRole,
  type NoteWrite,
} from "./notebook";
import {
  PROCESS_HEADS_MAX,
  type ProcessBuilt,
  type ProcessEnded,
  type ProcessHead,
  type ProcessLabel,
  type ProcessRow,
  type ProcessSourceRole,
  type ProcessTries,
  type ProcessVerdict,
} from "./process-types";

export { PROCESS_HEADS_MAX };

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
/** Events one bounded read returns, unless it asks for fewer or more, and the most it may ask. */
export const MEMORY_READ_LIMIT = 100;
export const MEMORY_READ_LIMIT_MAX = 1_000;
/** Characters of each text a bounded read returns, unless it asks otherwise. */
export const MEMORY_READ_HEAD_CHARS = 300;
/**
 * Events one bounded read passes over at most, whatever it finds. The store works on the main
 * process and no query of it can be interrupted: a read that needs more goes on in another call.
 */
export const MEMORY_READ_WALK = 5_000;
/** A bounded read stops before the event whose text takes the texts it read past this size. */
export const MEMORY_READ_BYTES = 1_000_000;

/** Version of the notebook tables this build reads and writes, kept under this key of `meta`. */
export const NOTEBOOK_VERSION = 1;
export const NOTEBOOK_VERSION_KEY = "notebook_version";

/** Version of the tables of the memories of jobs, kept under this key of `meta`. */
export const PROCESSES_VERSION = 1;
export const PROCESSES_VERSION_KEY = "processes_version";
/** The key of `meta` that holds how far the building of these memories got. */
export const PROCESSES_STATE_KEY = "processes.state";
/** Whole jobs one read returns at most. */
export const PROCESS_ROWS_MAX = 10;
/** Entries `eventParts` reads at most in one call. */
export const PROCESS_PARTS_MAX = 500;
/** Jobs one `changeLabels` reads and writes at most. */
export const PROCESS_CHANGE_MAX = 500;
export const PROCESS_SEARCH_LIMIT = 50;
export const PROCESS_SEARCH_LIMIT_MAX = 200;
/** Only this many characters of each message of a job are indexed with it. */
export const PROCESS_INDEXED_SAID_CHARS = 4_000;
/**
 * What is indexed of the work itself: so much of the last answer, so much of each call and result,
 * so much in all, and so many entries. SQLite reads a text whole to cut its beginning, so these
 * also bound what a write reads: a job may have thousands of entries, and some are long.
 */
const PROCESS_INDEXED_ANSWER_CHARS = 4_000;
const PROCESS_INDEXED_STEP_CHARS = 1_000;
const PROCESS_INDEXED_WORK_CHARS = 40_000;
const PROCESS_INDEXED_ENTRIES = 400;
/** A term of the work has so many letters at least: "o", "x" and "é" name none. */
const PROCESS_TERM_LETTERS = 2;
/** Terms one search over jobs uses, the first of the query: each one is looked up by itself. */
const PROCESS_WORK_TERMS = 16;
/**
 * A job that holds so many terms of a message is named by it, also when they are not more than half:
 * a request told again with new details still names its job. `[ASSUMED]`
 */
const PROCESS_NAMED_TERMS = 3;
const PROCESS_TIME_TERMS = 8;
/** Digits that make a number a name when the query names no work: "1182", not "300" or "15". */
const PROCESS_NAMING_DIGITS = 4;
/** A word of so many letters is searched for in its forms; a shorter one as written. */
const PROCESS_FORMS_LETTERS = 4;
/** A word of so many letters is searched for by its beginning; a shorter one as a whole word. */
const PROCESS_INFLECTED_LETTERS = 6;
/** The least letters of such a beginning. */
const PROCESS_BEGINNING_LETTERS = 5;
/** How many letters an ending takes: "semana", "semanal" and "semanais" begin alike. */
const PROCESS_ENDING_LETTERS = 2;
/** A beginning the person wrote (`re*`) of fewer characters is in every job, and slow to look up. */
const PROCESS_WRITTEN_BEGINNING = 3;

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

export type NotebookProblem = "newer_version" | "corrupt";

const NOTEBOOK_TEXT: Record<NotebookProblem, string> = {
  newer_version: "The notebook was written by a newer version.",
  corrupt: "The notebook is damaged.",
};

/**
 * Only the notebook of a record cannot be used: events are still recorded, searched and read. Its
 * tables are left as they are.
 */
export class NotebookUnavailableError extends MemoryUnavailableError {
  constructor(readonly problem: NotebookProblem) {
    super(problem);
    this.name = "NotebookUnavailableError";
    this.message = NOTEBOOK_TEXT[problem];
  }
}

export type ProcessesProblem = "newer_version" | "corrupt";

const PROCESSES_TEXT: Record<ProcessesProblem, string> = {
  newer_version: "The memories of jobs were written by a newer version.",
  corrupt: "The memories of jobs are damaged.",
};

/**
 * Only the memories of jobs of a record cannot be used: its events and its notebook work as
 * always. Their tables are left as they are.
 */
export class ProcessesUnavailableError extends MemoryUnavailableError {
  constructor(readonly problem: ProcessesProblem) {
    super(problem);
    this.name = "ProcessesUnavailableError";
    this.message = PROCESSES_TEXT[problem];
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

/**
 * The notebook. These tables came after the first released registro and did not raise its version:
 * a build that does not know them leaves them alone, and still reads and writes the events. So
 * they are not in SCHEMA_OBJECTS either, and have a version of their own in `meta`.
 *
 * A row of `notes` is never updated: a correction, a withdrawal, an expiry or a completion is
 * another row, or the clock. A source points at the event it was taken from.
 */
const NOTEBOOK_SCHEMA = `
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  basis TEXT NOT NULL,
  origin TEXT NOT NULL,
  valid_from TEXT,
  valid_until TEXT,
  due TEXT,
  known_at INTEGER NOT NULL,
  turn_id TEXT,
  run_id TEXT
);
CREATE TABLE IF NOT EXISTS note_sources (
  note_id INTEGER NOT NULL,
  act TEXT NOT NULL,
  role TEXT NOT NULL,
  event_id INTEGER NOT NULL,
  quote TEXT NOT NULL,
  PRIMARY KEY (note_id, act, role)
);
CREATE INDEX IF NOT EXISTS note_sources_event ON note_sources (event_id);
CREATE TABLE IF NOT EXISTS note_replaces (
  note_id INTEGER NOT NULL,
  replaced_id INTEGER NOT NULL,
  PRIMARY KEY (note_id, replaced_id)
);
CREATE TABLE IF NOT EXISTS note_closures (
  note_id INTEGER PRIMARY KEY,
  how TEXT NOT NULL,
  by TEXT NOT NULL,
  at INTEGER NOT NULL,
  turn_id TEXT,
  run_id TEXT
);
INSERT INTO meta (key, value) VALUES ('${NOTEBOOK_VERSION_KEY}', '${NOTEBOOK_VERSION}')
  ON CONFLICT (key) DO NOTHING;
`;
const NOTEBOOK_TABLES = ["notes", "note_sources", "note_replaces", "note_closures"] as const;

/**
 * The memories of jobs, added as the notebook was: a version of their own, unknown to an older
 * build, which leaves them alone. The id of a job is the id of the event of its request.
 *
 * What a program built from the record (`processes`, `process_sources`) is apart from what a model
 * called it (`process_labels`, `process_label_sources`, `process_tries`): no write touches both.
 * The index holds its own content, unlike that of the events, because its rows are replaced.
 */
const PROCESSES_SCHEMA = `
CREATE TABLE IF NOT EXISTS processes (
  id INTEGER PRIMARY KEY,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  asked_by TEXT NOT NULL,
  origin TEXT NOT NULL,
  provider TEXT,
  ended TEXT NOT NULL,
  steps INTEGER NOT NULL,
  failed_steps INTEGER NOT NULL,
  request TEXT NOT NULL,
  body TEXT NOT NULL,
  zone TEXT NOT NULL,
  body_version INTEGER NOT NULL,
  last_said INTEGER NOT NULL,
  last_said_at INTEGER NOT NULL,
  built_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS process_sources (
  process_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  PRIMARY KEY (process_id, event_id)
);
CREATE INDEX IF NOT EXISTS process_sources_event ON process_sources (event_id);
CREATE TABLE IF NOT EXISTS process_labels (
  process_id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  family TEXT NOT NULL,
  family_key TEXT NOT NULL,
  keywords TEXT NOT NULL,
  verdict TEXT NOT NULL,
  said_to INTEGER NOT NULL,
  relabelled INTEGER NOT NULL,
  labelled_at INTEGER NOT NULL,
  run_id TEXT
);
CREATE TABLE IF NOT EXISTS process_label_sources (
  process_id INTEGER NOT NULL,
  event_id INTEGER NOT NULL,
  quote TEXT NOT NULL,
  PRIMARY KEY (process_id, event_id)
);
CREATE INDEX IF NOT EXISTS process_label_sources_event ON process_label_sources (event_id);
CREATE TABLE IF NOT EXISTS process_tries (
  process_id INTEGER PRIMARY KEY,
  count INTEGER NOT NULL,
  at INTEGER NOT NULL,
  code TEXT NOT NULL
);
CREATE VIRTUAL TABLE IF NOT EXISTS processes_fts USING fts5(label, said, body,
  tokenize="unicode61 remove_diacritics 2");
INSERT INTO meta (key, value) VALUES ('${PROCESSES_VERSION_KEY}', '${PROCESSES_VERSION}')
  ON CONFLICT (key) DO NOTHING;
`;
const PROCESSES_TABLES = [
  "processes",
  "process_sources",
  "process_labels",
  "process_label_sources",
  "process_tries",
  "processes_fts",
] as const;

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
const SAID_IN_TURN = "SELECT seq FROM events WHERE turn_id = ? AND kind = 'answer' AND seq > ?";
const COUNT_MATCHES =
  "SELECT count(*) AS total FROM events_fts WHERE events_fts MATCH ? " +
  "AND rowid NOT IN (SELECT value FROM json_each(?))";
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
/**
 * The bounded reads: first which events, by index and with the size of each text, which SQLite
 * knows without reading the text (octet_length); then the texts, one event at a time.
 */
const PICKED = "e.at, e.seq AS id, octet_length(e.text) AS bytes";
const PART_BY_ID =
  `SELECT ${HEAD_COLUMNS}, substr(e.text, 1, ?) AS head, substr(e.text, -?, ?) AS tail ` +
  "FROM events e WHERE e.seq = ?";
const WHOLE_BY_ID = `SELECT ${HEAD_COLUMNS}, e.text FROM events e WHERE e.seq = ?`;
/** The last event a walk of the record passes over: from `events_at` alone. */
const WALK_BACK_END =
  "SELECT at, seq AS id FROM events WHERE (at, seq) < (?, ?) ORDER BY at DESC, seq DESC " +
  "LIMIT 1 OFFSET ?";
/** The same in the order of recording: ids only increase, so as many ids hold at most as many events. */
const WALK_BACK_END_BY_ID = "SELECT at, seq AS id FROM events WHERE seq >= ? ORDER BY seq LIMIT 1";
const LAST_ID = "SELECT max(seq) AS id FROM events";

const NOTE_ROWS =
  "SELECT id, key, kind, text, basis, origin, valid_from, valid_until, due, known_at, turn_id, " +
  "run_id FROM notes ORDER BY id";
const NOTE_SOURCE_ROWS =
  "SELECT s.note_id, s.act, s.role, s.event_id, s.quote, e.seq AS id, e.key, e.at, e.kind, " +
  "e.actor, e.visibility, e.origin, e.turn_id, e.call_id, e.tool, e.provider, e.meta " +
  "FROM note_sources s LEFT JOIN events e ON e.seq = s.event_id " +
  "ORDER BY s.note_id, s.act DESC, s.role DESC";
const NOTE_REPLACES_ROWS =
  "SELECT note_id, replaced_id FROM note_replaces ORDER BY note_id, replaced_id";
const NOTE_CLOSURE_ROWS = "SELECT note_id, how, by, at, turn_id, run_id FROM note_closures";
const FIND_NOTE = "SELECT id FROM notes WHERE id = ?";
const FIND_NOTE_BY_KEY = "SELECT id FROM notes WHERE key = ?";
const FIND_CLOSURE = "SELECT by FROM note_closures WHERE note_id = ?";
const FIND_EVENT = "SELECT seq FROM events WHERE seq = ?";
const INSERT_NOTE =
  "INSERT INTO notes (key, kind, text, basis, origin, valid_from, valid_until, due, known_at, " +
  "turn_id, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const INSERT_NOTE_SOURCE =
  "INSERT INTO note_sources (note_id, act, role, event_id, quote) VALUES (?, ?, ?, ?, ?)";
const INSERT_NOTE_REPLACES = "INSERT INTO note_replaces (note_id, replaced_id) VALUES (?, ?)";
const INSERT_NOTE_CLOSURE =
  "INSERT INTO note_closures (note_id, how, by, at, turn_id, run_id) VALUES (?, ?, ?, ?, ?, ?)";
const DELETE_NOTE_CLOSURE = "DELETE FROM note_closures WHERE note_id = ?";
const DELETE_CLOSING_SOURCES = "DELETE FROM note_sources WHERE note_id = ? AND act = 'close'";

/** Ids given as one JSON array: a statement takes a bounded number of parameters. */
const GIVEN_IDS = "(SELECT value FROM json_each(?))";
const NEWEST_PROCESSES = "SELECT id FROM processes ORDER BY id DESC LIMIT ?";
const PROCESS_COLUMNS =
  "id, started_at, ended_at, asked_by, origin, provider, ended, steps, failed_steps, request, " +
  "zone, body_version, last_said, last_said_at, built_at";
const PROCESS_HEAD_ROWS = `SELECT ${PROCESS_COLUMNS} FROM processes WHERE id IN ${GIVEN_IDS}`;
const PROCESS_LABEL_ROWS =
  "SELECT process_id, title, family, family_key, keywords, verdict, said_to, relabelled, " +
  `labelled_at, run_id FROM process_labels WHERE process_id IN ${GIVEN_IDS}`;
const PROCESS_LABEL_SOURCE_ROWS =
  "SELECT process_id, event_id, quote FROM process_label_sources " +
  `WHERE process_id IN ${GIVEN_IDS} ORDER BY process_id, event_id`;
const PROCESS_TRIES_ROWS = `SELECT process_id, count, at, code FROM process_tries WHERE process_id IN ${GIVEN_IDS}`;
/** The texts by which a message names a job. */
const PROCESS_NAMES =
  "SELECT p.id, p.request, l.title, l.family, l.keywords FROM processes p " +
  `LEFT JOIN process_labels l ON l.process_id = p.id WHERE p.id IN ${GIVEN_IDS}`;
const PROCESS_BODY = "SELECT body FROM processes WHERE id = ?";
const PROCESS_SOURCE_ROWS =
  "SELECT event_id, role FROM process_sources WHERE process_id = ? ORDER BY event_id";
/**
 * What was said for a job: its request, of whoever asked for it, and what the person said before,
 * while it was done and after. Not what she asked for in the jobs next to it (`other_job`).
 */
const PROCESS_SAID =
  "SELECT s.role, substr(e.text, 1, ?) AS text FROM process_sources s CROSS JOIN events e " +
  "ON e.seq = s.event_id WHERE s.process_id = ? AND s.role IN ('request', 'before', 'said', 'after') " +
  "AND e.kind = 'message' AND (s.role <> 'said' OR e.actor = 'person') ORDER BY s.event_id";
/** The entries of the work of a job: with them, what others than the person said meanwhile. */
const PROCESS_WORK_SOURCES =
  "SELECT event_id, role FROM process_sources WHERE process_id = ? AND (role IN ('step', 'result') " +
  "OR (role = 'said' AND (SELECT actor FROM events WHERE seq = event_id) <> 'person')) " +
  "ORDER BY event_id";
/** What the work of a job is indexed from, one entry at a time: the tool and the beginning of the text. */
const PROCESS_WORK = "SELECT tool, substr(text, 1, ?) AS text FROM events WHERE seq = ?";
const COUNT_EVENTS = `SELECT count(*) AS found FROM events WHERE seq IN ${GIVEN_IDS}`;
const REPLACE_PROCESS =
  `INSERT OR REPLACE INTO processes (${PROCESS_COLUMNS}, body) ` +
  "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const DELETE_PROCESS_SOURCES = "DELETE FROM process_sources WHERE process_id = ?";
const INSERT_PROCESS_SOURCE =
  "INSERT INTO process_sources (process_id, event_id, role) VALUES (?, ?, ?)";
const REPLACE_PROCESS_LABEL =
  "INSERT OR REPLACE INTO process_labels (process_id, title, family, family_key, keywords, " +
  "verdict, said_to, relabelled, labelled_at, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
const DELETE_PROCESS_LABEL_SOURCES = "DELETE FROM process_label_sources WHERE process_id = ?";
const INSERT_PROCESS_LABEL_SOURCE =
  "INSERT INTO process_label_sources (process_id, event_id, quote) VALUES (?, ?, ?)";
const REPLACE_PROCESS_TRIES =
  "INSERT OR REPLACE INTO process_tries (process_id, count, at, code) VALUES (?, ?, ?, ?)";
const DELETE_PROCESS_TRIES = "DELETE FROM process_tries WHERE process_id = ?";
const UNINDEX_PROCESS = "DELETE FROM processes_fts WHERE rowid = CAST(? AS INTEGER)";
const INDEX_PROCESS = "INSERT INTO processes_fts (rowid, label, said, body) VALUES (?, ?, ?, ?)";
/**
 * The order of matching jobs: a word of the label, then one that was said, then any other. The
 * length of the whole job lowers what each counts, and saying a word again raises it: only weights
 * this far apart keep the order when one job has a thousand times the words of another.
 */
const PROCESS_RANK = "bm25(processes_fts, 1000000000.0, 1000.0, 0.001)";
/** The numbers as one text: a term may be in every job, and a row for each is slow to hand over. */
const MATCHING_PROCESSES =
  "SELECT json_group_array(rowid) AS ids FROM processes_fts WHERE processes_fts MATCH ?";
/** The `+` keeps the search index from being asked again for each of the numbers. */
const RANK_PROCESSES =
  "SELECT rowid AS id FROM processes_fts WHERE processes_fts MATCH ? " +
  `AND +rowid IN (SELECT value FROM json_each(?)) ORDER BY ${PROCESS_RANK}, rowid DESC`;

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
  if (fresh) {
    db.exec(`BEGIN IMMEDIATE;${SCHEMA}${NOTEBOOK_SCHEMA}${PROCESSES_SCHEMA}COMMIT;`);
    return;
  }
  for (const part of [NOTEBOOK, PROCESSES]) {
    try {
      if (partState(db, part) === "absent") addPart(db, part);
    } catch {
      // The events can be used without it, and so can the other part. A lock or a full disk may be
      // gone when the part is used, which tries again; damage is reported by the read that meets it.
    }
  }
}

/** Tables that came after the first registro, all together, with a version of their own. */
interface RecordPart {
  schema: string;
  tables: readonly string[];
  versionKey: string;
  version: number;
}

const NOTEBOOK: RecordPart = {
  schema: NOTEBOOK_SCHEMA,
  tables: NOTEBOOK_TABLES,
  versionKey: NOTEBOOK_VERSION_KEY,
  version: NOTEBOOK_VERSION,
};
const PROCESSES: RecordPart = {
  schema: PROCESSES_SCHEMA,
  tables: PROCESSES_TABLES,
  versionKey: PROCESSES_VERSION_KEY,
  version: PROCESSES_VERSION,
};

/** Whether a registro has the tables of a part, and whether this build can use them. Only reads. */
function partState(
  db: sqlite.DatabaseSync,
  { tables, versionKey, version: known }: RecordPart,
): "ready" | "absent" | "newer_version" | "corrupt" {
  const version = db.prepare(META_GET).get(versionKey)?.value;
  if (version === undefined) return "absent";
  if (typeof version !== "string" || !/^[1-9]\d*$/.test(version)) return "corrupt";
  if (Number(version) > known) return "newer_version";
  const { found } = db
    .prepare(
      `SELECT count(*) AS found FROM sqlite_master WHERE type = 'table' AND name IN (${marks(tables.length)})`,
    )
    .get(...tables) ?? { found: 0 };
  // The tables and the version were written together. A table that is gone took its rows with it:
  // made again, the ids of notes would start over and old sources would point at new notes.
  return Number(found) === tables.length ? "ready" : "corrupt";
}

/** Gives a registro made before a part its tables, all of them or none. */
function addPart(db: sqlite.DatabaseSync, { schema }: RecordPart): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec(`${schema}COMMIT;`);
  } catch (error) {
    try {
      if (db.isTransaction) db.exec("ROLLBACK");
    } catch {
      // The first failure is the one to report.
    }
    throw error;
  }
}

/** Why a part cannot be used. One that could not be added when the record opened is now. */
function partProblem(
  db: sqlite.DatabaseSync,
  part: RecordPart,
): "newer_version" | "corrupt" | null {
  const state = partState(db, part);
  if (state === "absent") addPart(db, part);
  return state === "ready" || state === "absent" ? null : state;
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
  return { ...entryOf(row), length: Number(row.length) };
}

function entryOf(row: Row): Omit<MemoryEventHead, "length"> {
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
  };
}

function processHeadOf(row: Row): ProcessHead {
  return {
    id: Number(row.id),
    startedAt: Number(row.started_at),
    endedAt: Number(row.ended_at),
    askedBy: String(row.asked_by) as MemoryActor,
    origin: String(row.origin) as ProcessBuilt["origin"],
    provider: textOrNull(row.provider),
    ended: String(row.ended) as ProcessEnded,
    steps: Number(row.steps),
    failedSteps: Number(row.failed_steps),
    request: String(row.request),
    zone: String(row.zone),
    bodyVersion: Number(row.body_version),
    lastSaid: Number(row.last_said),
    lastSaidAt: Number(row.last_said_at),
    builtAt: Number(row.built_at),
    label: null,
    tries: null,
  };
}

function processLabelOf(row: Row): ProcessLabel {
  return {
    title: String(row.title),
    family: String(row.family),
    familyKey: String(row.family_key),
    keywords: keywordsOf(row.keywords),
    verdict: String(row.verdict) as ProcessVerdict,
    saidTo: Number(row.said_to),
    relabelled: Number(row.relabelled) !== 0,
    labelledAt: Number(row.labelled_at),
    runId: textOrNull(row.run_id),
    sources: [],
  };
}

function keywordsOf(value: sqlite.SQLOutputValue | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(String(value));
    return Array.isArray(parsed) ? parsed.filter((word) => typeof word === "string") : [];
  } catch {
    return [];
  }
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
  /**
   * Only counts, outside the period and the types given: `total` is how many events match there,
   * and `hits` stays empty. Nothing is ranked, which is most of the cost of a search.
   */
  outside?: boolean;
  /**
   * The message under way, by its key, and the turn that answers it. Neither that message nor what
   * the agent said since in that turn is counted in `partial` or with `outside`; both may be hits.
   */
  besides?: { message: string; turnId: string | null } | null;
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
  /**
   * How many more events, within the same filters, hold only some of the terms. Only where `hits`
   * hold them all and there are two terms or more, and absent when it could not be counted.
   */
  partial?: number;
  /**
   * Of `total`, what `besides` names: whether the message is one, and how many are the agent's own
   * words since. Only when nothing else matches and `hits` shows them all.
   */
  onlyBesides?: { message: boolean; said: number };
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

/** Which events a bounded read returns. What is absent, null or empty selects everything. */
export interface MemoryReadFilter {
  kinds?: readonly MemoryEventKind[] | null;
  actors?: readonly MemoryActor[] | null;
  origins?: readonly MemoryOrigin[] | null;
  visibility?: readonly MemoryVisibility[] | null;
  /** Events to return: MEMORY_READ_LIMIT by default, at most MEMORY_READ_LIMIT_MAX. */
  limit?: number | null;
  /** Characters from the start of each text: MEMORY_READ_HEAD_CHARS by default, null for all. */
  headChars?: number | null;
  /** Characters from its end: none by default. */
  tailChars?: number | null;
}

export interface MemoryRecentQuery extends MemoryReadFilter {
  /**
   * What "newest" means: "time", the record's reading order, unless it says "recorded", the order
   * in which the events were written. The two part when a wrong clock was put right. In the order
   * of recording only the `id` of a position counts.
   */
  order?: "time" | "recorded" | null;
  /** Only markers of these types, which are found without passing over other events. */
  markerTypes?: readonly MemoryMarkerType[] | null;
  /** Only events before this position in the record's order; an event is a position. */
  before?: MemoryPosition | null;
  /** Only events after this position. */
  after?: MemoryPosition | null;
  /** Only events whose id is above this one. */
  aboveId?: number | null;
}

export interface MemoryRecentPage {
  /** Newest first. */
  events: MemoryEventPart[];
  /**
   * Null when nothing older is left to look at. Otherwise the read stopped, at its limit or at its
   * bound (then with fewer events than asked for, or none): `before: next` continues it.
   */
  next: MemoryPosition | null;
}

export interface MemoryAfterQuery extends MemoryReadFilter {
  /** Only events whose id is above this one. */
  id: number;
  /**
   * Characters of all texts together, as cut by headChars and tailChars: the read stops before the
   * event that takes them past it, but returns at least one.
   */
  maxChars?: number | null;
}

export interface MemoryAfterPage {
  /** In the order they were recorded. */
  events: MemoryEventPart[];
  /** Every event up to this id was looked at, those the filter leaves out included. */
  through: number;
  /** There are events above `through`: `id: through` continues the read. */
  more: boolean;
}

/** What a caller of `changeNotes` decided, with the notes in front of it. */
export interface NoteChange<T> {
  /** Handed back to the caller. */
  value: T;
  /** Written in this order, all or none. Empty: nothing changes, `meta` apart. */
  writes: readonly NoteWrite[];
  /** Values of `meta` written with them. */
  meta?: Readonly<Record<string, string>>;
}

export interface NoteWritten {
  /** The note created or closed, as it is after all the writes. */
  note: MemoryNote;
  /** False when the key, or a closure of the note, was already there: this write wrote nothing. */
  added: boolean;
}

/** What a build pass wrote and how far it got. */
export interface ProcessesWrite {
  /** Each takes the place of the job with its id, or is a new one. May be empty. */
  rows: readonly ProcessBuilt[];
  /** The time of the build. */
  builtAt: number;
  /** The state of the building after this write. */
  state: string;
  /** The state the pass began from, as `processState` gave it. */
  expected: string | null;
}

export interface ProcessState {
  /** What the last build pass left, or null when none was ever started. */
  state: string | null;
  /** The highest id recorded; 0 when nothing is. */
  lastEventId: number;
}

/** What upkeep writes of one job. A label takes the place of the one before, its sources included. */
export type ProcessLabelWrite =
  | { type: "label"; id: number; label: ProcessLabel }
  /** Null: the job has no failed try any more. */
  | { type: "tries"; id: number; tries: ProcessTries | null };

/** What a caller of `changeLabels` decided, with the jobs in front of it. */
export interface ProcessLabelChange<T> {
  /** Handed back to the caller. */
  value: T;
  /** Written in this order, all or none. Only jobs that `decide` was given. */
  writes: readonly ProcessLabelWrite[];
}

/** A search over jobs. A period keeps the jobs under way at any moment of it. */
export interface ProcessSearchQuery extends MemoryPeriod {
  query: string;
  /** Jobs to return: PROCESS_SEARCH_LIMIT by default, at most PROCESS_SEARCH_LIMIT_MAX. */
  limit?: number | null;
}

export interface ProcessSearchResult {
  /** The best first; the newest first among equals. */
  hits: ProcessHead[];
  /** How many jobs match, those beyond the limit included. */
  total: number;
  /**
   * `all`: the first job holds every term of the query that names the work, or that finds a job
   * by itself when none does. `any`: it does not.
   */
  matched: "all" | "any";
  /** The terms as read from the query, those that find no job included; a prefix term ends in `*`. */
  terms: string[];
}

/** A job that a message names. */
export interface ProcessNamed {
  id: number;
  /** How many of the message's different terms that name a work its request or its label holds. */
  held: number;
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
  /**
   * The newest events that match, before a position, with the ends of their texts. Bounded: it
   * passes over at most MEMORY_READ_WALK events and reads about MEMORY_READ_BYTES of text. Traces
   * included, as in every read down to `lastEventId`: for Bastion's own use.
   */
  recentEvents(query?: MemoryRecentQuery): Promise<MemoryRecentPage>;
  /** The events recorded after one, in the order of their ids. Bounded like `recentEvents`. */
  eventsAfter(query: MemoryAfterQuery): Promise<MemoryAfterPage>;
  /**
   * Whole events by id, in the order asked for, without the ids that no event has. At most
   * MEMORY_READ_LIMIT_MAX ids. The texts are whole however long: ask for the few that are needed.
   */
  eventsByIds(ids: readonly number[]): Promise<MemoryEvent[]>;
  /** The id of the event recorded with this key, or null. */
  eventId(key: string): Promise<number | null>;
  /** The highest id recorded; 0 when nothing is. */
  lastEventId(): Promise<number>;
  /**
   * Why the notebook of this record cannot be used, or null when it can. The two methods below
   * reject with a NotebookUnavailableError for as long as there is a problem; all others work.
   */
  notebookProblem(): Promise<NotebookProblem | null>;
  /** Every note, past ones included, by id, with its sources, replacements and closure. */
  notes(): Promise<MemoryNote[]>;
  /**
   * Changes the notebook in one transaction. `decide` gets every note as it is now and says what
   * to write: nothing can change between what it saw and what is written. It must be synchronous
   * and must not call this record. When it throws, or a write fails, nothing is written.
   */
  changeNotes<T>(
    decide: (notes: MemoryNote[]) => NoteChange<T>,
  ): Promise<{ value: T; written: NoteWritten[] }>;
  /**
   * The two ends of the texts of events by id, in the order asked for, without the ids that no
   * event has. At most PROCESS_PARTS_MAX ids. A long text is read whole, however little of it is
   * asked for: keep the lengths of the texts of one call within about MEMORY_READ_BYTES. Needs no table of the jobs, so it works whatever their state.
   */
  eventParts(
    ids: readonly number[],
    ends?: { headChars?: number | null; tailChars?: number | null },
  ): Promise<MemoryEventPart[]>;
  /**
   * Why the memories of jobs of this record cannot be used, or null when they can. The methods
   * below, down to `changeLabels`, reject with a ProcessesUnavailableError for as long as there is
   * a problem; all others work.
   */
  processProblem(): Promise<ProcessesProblem | null>;
  /** The state of the building and the last event, read in one step. */
  processState(): Promise<ProcessState>;
  /**
   * Sets the state of a record that has none to what `first` makes of its highest event id, and
   * leaves any other as it is. Returns the state as it is now.
   */
  startProcesses(first: (lastEventId: number) => string): Promise<ProcessState & { state: string }>;
  /** The newest PROCESS_HEADS_MAX jobs, by the order in which they were asked for, newest first. */
  processHeads(): Promise<ProcessHead[]>;
  /**
   * Whole jobs by id (positive), in the order asked for, without the ids that no job has. Their
   * sources are in the order of recording. At most PROCESS_ROWS_MAX ids.
   */
  processes(ids: readonly number[]): Promise<ProcessRow[]>;
  /**
   * Search by words over the labels, the messages, the tool calls and results and the last answers
   * of the jobs. The terms are read as `search` reads them, but for a final `'s`, and each is one of
   * three kinds. Common words ("como", "para", "make") are not used. Words of time and repetition
   * ("novembro", "hoje", "again"), and terms with a digit, only order the jobs found. Every other
   * term names the work, and is searched for in its forms ("semanais" finds "semanal").
   *
   * A job is listed when its label or what was said holds such a term, unless another holds two
   * more of them. The jobs that hold more terms come first; but right after the best one comes one
   * that names a term it does not, however few it holds, and the others of that kind come among the
   * rest, by the first term of the query that each names. Only when no job names one are the calls,
   * results and answers enough: two terms in them, or the only one of the query.
   *
   * A query that names no work goes by its months, its days of the week and its terms with a digit
   * that are no amount: the jobs whose label or request holds one, those with more of them first,
   * then those with more of its other words of time, then of its common words.
   */
  searchProcesses(query: ProcessSearchQuery): Promise<ProcessSearchResult>;
  /**
   * The jobs that a message names, so that the agent can be told, right before it, of work it did
   * before: those whose request (as a head gives it) or label holds more than half of the message's
   * terms that name a work, or three of them, however many the message has. Its terms are read as
   * `searchProcesses` reads a query, except that words of courtesy ("bom dia", "obrigada"), verbs of
   * making ("gere", "monta"), words for the usual ("sempre") and the words of `agentName`, by which
   * the person calls the agent, are no terms here, nor is a phrase of nothing but these, common
   * words and words of time. Never by what she said after a job nor by its steps. The most terms
   * first, then those that hold a word of the name that stands with other words of the work, then
   * the newest.
   */
  processesNamed(message: string, agentName?: string): Promise<ProcessNamed[]>;
  /**
   * Writes the jobs of a build pass and its state in one transaction. False, with nothing written,
   * when the state is no longer the expected one. Never touches a label, its sources or its tries.
   */
  writeProcesses(write: ProcessesWrite): Promise<boolean>;
  /**
   * Changes labels and tries in one transaction. `decide` gets the jobs with these ids as they are
   * now, in the order asked for, without those that are gone. As for `changeNotes`, it must be
   * synchronous and must not call this record; when it throws, or a write fails, nothing is
   * written. At most PROCESS_CHANGE_MAX ids. Never touches a body or its sources.
   */
  changeLabels<T>(
    ids: readonly number[],
    decide: (jobs: ProcessHead[]) => ProcessLabelChange<T>,
  ): Promise<T>;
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
    conditions.sql.push(`e.at ${operator} ?`);
    conditions.params.push(periodBound(bound));
  }
}

function periodBound(bound: unknown): number {
  if (typeof bound !== "number" || !Number.isFinite(bound)) {
    throw new TypeError("Invalid memory period.");
  }
  // Times are whole milliseconds: rounding a bound up keeps both comparisons exact.
  return Math.ceil(bound);
}

/** Keeps the jobs under way at some moment of a period. A clock put back can end a job before it began. */
function addOverlap(conditions: Conditions, { from, to }: MemoryPeriod): void {
  if (from !== undefined && from !== null) {
    conditions.sql.push("max(p.started_at, p.ended_at) >= ?");
    conditions.params.push(periodBound(from));
  }
  if (to !== undefined && to !== null) {
    conditions.sql.push("min(p.started_at, p.ended_at) < ?");
    conditions.params.push(periodBound(to));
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

function addReadFilter(conditions: Conditions, filter: MemoryReadFilter): void {
  addValues(conditions, "e.kind", MEMORY_EVENT_KINDS, filter.kinds, "kind");
  addValues(conditions, "e.actor", MEMORY_ACTORS, filter.actors, "actor");
  addValues(conditions, "e.origin", MEMORY_ORIGINS, filter.origins, "origin");
  addValues(conditions, "e.visibility", MEMORY_VISIBILITIES, filter.visibility, "visibility");
}

function checkedPosition(position: MemoryPosition | null | undefined): MemoryPosition | null {
  if (position === undefined || position === null) return null;
  if (!Number.isSafeInteger(position.at) || !Number.isSafeInteger(position.id)) {
    throw new TypeError("Invalid memory position.");
  }
  return position;
}

function checkedOrder(order: MemoryRecentQuery["order"]): "time" | "recorded" {
  if (order === undefined || order === null) return "time";
  if (order !== "time" && order !== "recorded") throw new TypeError("Invalid memory order.");
  return order;
}

function checkedId(id: unknown): number {
  if (!Number.isSafeInteger(id)) throw new TypeError("Invalid memory event id.");
  return Number(id);
}

/** More than any text has: SQLite holds at most 2^31 - 1 bytes, and cuts with 32-bit numbers. */
const TEXT_CHARS_MAX = 2_147_483_647;

/** How many characters of a text to read from its start and from its end. */
function partSize({ headChars, tailChars }: MemoryReadFilter): [head: number, tail: number] {
  return [
    headChars === null
      ? TEXT_CHARS_MAX
      : bounded(headChars, MEMORY_READ_HEAD_CHARS, 0, TEXT_CHARS_MAX),
    bounded(tailChars, 0, 0, TEXT_CHARS_MAX),
  ];
}

/** The first rows whose texts together stay within MEMORY_READ_BYTES: at least one. */
function withinBytes(rows: readonly Row[]): Row[] {
  let bytes = 0;
  const kept: Row[] = [];
  for (const row of rows) {
    bytes += Number(row.bytes);
    if (kept.length && bytes > MEMORY_READ_BYTES) break;
    kept.push(row);
  }
  return kept;
}

/** A whole number from an optional argument, kept within its bounds. */
function bounded(value: unknown, fallback: number, least: number, most: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(most, Math.max(least, Math.trunc(value)));
}

interface SearchTerm {
  text: string;
  prefix: boolean;
  /** Written between quotation marks: a phrase to find as it is. */
  quoted?: boolean;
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
    const quoted = source[index] === '"';
    if (quoted) {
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
    terms.push({ text, prefix, quoted });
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
/** A letter with the accents written after it. */
const WHOLE_LETTER = new RegExp(`\\p{L}[${ACCENT}]*`, "gu");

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

/** One of the values a column of the notebook holds, or a TypeError that names the field only. */
function noteValue<T extends string>(allowed: readonly T[], value: T, label: string): T {
  if (!allowed.includes(value)) throw new TypeError(`Invalid note ${label}.`);
  return value;
}

function noteText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new TypeError(`Invalid note ${label}.`);
  return storable(value);
}

function optionalNoteText(value: unknown, label: string): string | null {
  return value === null || value === undefined ? null : noteText(value, label);
}

function noteTime(value: unknown): number {
  if (!isMemoryTime(value)) throw new TypeError("Invalid note time.");
  return Math.trunc(value);
}

const PROCESS_ENDINGS: readonly ProcessEnded[] = ["finished", "failed", "interrupted", "no_answer"];
const PROCESS_VERDICTS: readonly ProcessVerdict[] = [
  "accepted",
  "corrected",
  "refused",
  "no_answer",
];
const PROCESS_ORIGINS: readonly ProcessBuilt["origin"][] = ["live", "seed"];
const PROCESS_ROLES: readonly ProcessSourceRole[] = [
  "request",
  "before",
  "step",
  "said",
  "result",
  "after",
  "other_job",
];

/** One of the values a column of the jobs holds, or a TypeError that names the field only. */
function jobValue<T extends string>(allowed: readonly T[], value: T, label: string): T {
  if (!allowed.includes(value)) throw new TypeError(`Invalid job ${label}.`);
  return value;
}

function jobText(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new TypeError(`Invalid job ${label}.`);
  return storable(value);
}

function optionalJobText(value: unknown, label: string): string | null {
  return value === null || value === undefined ? null : jobText(value, label);
}

/** A whole number from 0 on: a count, a version, or an event id that may be none. */
function jobNumber(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) {
    throw new TypeError(`Invalid job ${label}.`);
  }
  return Number(value);
}

function jobTime(value: unknown): number {
  if (!isMemoryTime(value)) throw new TypeError("Invalid job time.");
  return Math.trunc(value);
}

function checkedJobIds(ids: readonly number[], most: number): readonly number[] {
  if (ids.length > most) throw new TypeError("Too many job ids.");
  if (!ids.every((id) => Number.isSafeInteger(id))) throw new TypeError("Invalid job id.");
  return ids;
}

/** The events a row points at, each once: the tables hold one line for each. */
function checkedJobSources(sources: readonly { eventId: number }[]): void {
  const ids = new Set(sources.map(({ eventId }) => eventId));
  if (ids.size !== sources.length || ![...ids].every((id) => Number.isSafeInteger(id))) {
    throw new TypeError("Invalid job sources.");
  }
}

/** A term as the index of the jobs tells it from another: without case, accents or punctuation. */
function plainTerm({ text, prefix }: SearchTerm): string {
  const words = Array.from(text, plainLetter).join("").split(NOT_IN_A_WORD).filter(Boolean);
  return `${words.join(" ")}${prefix ? "*" : ""}`;
}

/** The words of a text, each as the lists below hold theirs. */
const wordsOf = (text: string): string[] =>
  plainTerm({ text, prefix: false }).split(" ").filter(Boolean);

function wordList(words: string): ReadonlySet<string> {
  return new Set(
    words
      .split(/\s+/)
      .filter(Boolean)
      .map((word) => plainTerm({ text: word, prefix: false })),
  );
}

/**
 * Words that say nothing of a job, in Portuguese and in English: articles, prepositions, pronouns,
 * auxiliaries, question words, a few adverbs, and the words for "do" and "make": "faça o relatório"
 * asks for the job that began with "Monte o relatório". Other verbs of asking tell jobs apart.
 * Compared without case and accents, as the index reads them. A word that also names something
 * people work with ("conta", "nota") is not here.
 */
const COMMON_WORDS = wordList(
  `
  o a os as um uma uns umas ao aos do da dos das no na nos nas num numa pelo pela pelos pelas
  de em com sem por para pra pro até desde entre sobre e ou mas se nem pois porque também então
  eu tu ele ela eles elas nós você vocês me te lhe lhes mim si
  meu minha meus minhas seu sua seus suas dele dela deles delas nosso nossa nossos nossas
  este esta estes estas esse essa esses essas isto isso aquele aquela aqueles aquelas aquilo
  deste desta destes destas desse dessa desses dessas disto disso daquele daquela
  neste nesta nestes nestas nesse nessa nesses nessas nisto nisso
  outro outra outros outras algum alguma alguns algumas cada tudo
  ser é são era foi foram está estão estava estar estou tem têm tinha ter há vai vão vou
  pode podem posso poderia quero queria preciso favor
  faça façam faz fazem fazer fazendo feito feita fiz fez fizemos fizeram
  que quê quem qual quais quando quanto quanta quantos quantas onde como
  não sim já só mais menos muito ainda agora aqui antes depois

  the an of to in on at by for from with without into about over under between before after until
  than and or but if so not i you he she it we they him her us them my your his its our their
  this that these those some any all each other
  am is are was were be been being have has had does did can could will would shall should might
  doing done make makes making made
  must please what which who whom whose when where why how there here just also like
  `,
);

/**
 * Words of courtesy, in Portuguese and in English: greetings, thanks, agreement and the parts of the
 * day. Only `processesNamed` reads them: a person greets and thanks in a message that asks for no
 * work, and "bom dia" must not name the job that began with "Bom dia! Monte o relatório". They are
 * not among the common words, because a search asked with "obrigada" must still find the jobs where
 * that was said. Compared as the common words are.
 *
 * Known costs: "obrigada pelo relatório" names the job of the report, by the one term that is left,
 * and a word of the list that is all the name a job has ("o legal") names nothing.
 */
const COURTESY_WORDS = wordList(
  `
  oi olá opa alô bom boa manhã tarde noite madrugada
  obrigado obrigada obrigados obrigadas brigado brigada valeu grato grata agradeço
  ok okay certo certinho beleza blz perfeito perfeita ótimo ótima excelente maravilha legal show top
  combinado combinada entendi entendido claro exato exatamente tchau abraço abraços beijo beijos bem
  gentileza gostaria

  hi hello hey thanks thank thx good morning afternoon evening night
  great perfect excellent nice awesome cool fine sure right exactly understood
  bye cheers yes yeah yep no nope
  `,
);

/**
 * Verbs that ask for a thing to be made, and words for the usual, in Portuguese and in English. Only
 * `processesNamed` reads them: "gere o relatório" asks for what "faça o relatório" asks for, and
 * neither "gere" nor "o de sempre" says which thing. They are not among the common words, because a
 * search over the jobs still tells them apart by their verbs. Compared as the common words are.
 *
 * The verbs of sending and showing ("manda", "envia", "mostra") are not here on purpose: to send the
 * report to somebody is another work than to make it.
 *
 * "ca" and "wo" are what `withoutContraction` leaves of "can't" and "won't".
 *
 * Known costs: "manda o relatório" names no job of a report that was only made, and a message that
 * asks to make another thing with the same word names the job by that word, as with "faça".
 */
const MAKING_WORDS = wordList(
  `
  gerar gere gera gerem montar monte monta montem preparar prepare prepara preparem
  criar crie cria criem elaborar elabore elabora elaborem produzir produza produz produzam
  emitir emita emite emitam refazer refaça refaz refaçam rodar rode roda rodem
  puxar puxe puxa puxem atualizar atualize atualiza atualizem sempre costume
  escrever escreva escreve escrevam vamos consegue

  generate create build prepare produce write draft run pull redo rerun update
  need want usual always let

  ca wo
  `,
);

/** The months and the days of the week, in Portuguese and in English. */
const NAMED_TIMES = wordList(
  `
  janeiro fevereiro março abril maio junho julho agosto setembro outubro novembro dezembro
  segunda terça quarta quinta sexta sábado domingo
  segundas terças quartas quintas sextas sábados domingos

  january february march april may june july august september october november december
  monday tuesday wednesday thursday friday saturday sunday
  mondays tuesdays wednesdays thursdays fridays saturdays sundays
  `,
);

/**
 * Words of time and of repetition, in Portuguese and in English: the months, the days of the week,
 * and the words for the same work at another time. They tell when a job was asked for, not which.
 * Compared as the common words are.
 */
const TIME_WORDS: ReadonlySet<string> = new Set([
  ...NAMED_TIMES,
  ...wordList(
    `
  feira hoje amanhã ontem semana semanas mês meses ano anos dia dias vez vezes
  novo nova novos novas novamente mesmo mesma passado passada próximo próxima último última atual

  today tomorrow yesterday week weeks month months year years day days time times
  again new same last next previous current latest
  `,
  ),
]);

/**
 * The words that say nothing of which job a message asks for. The common words and those of time
 * name none in a search either; here they also make no term of a phrase with the others: "bom dia"
 * between quotation marks, `bom-dia`.
 */
const NAMING_NO_JOB: ReadonlySet<string> = new Set([
  ...COURTESY_WORDS,
  ...MAKING_WORDS,
  ...COMMON_WORDS,
  ...TIME_WORDS,
]);

/** The English possessive that ends a term: "month's" is the word "month". */
const POSSESSIVE = /['\u2019]s(?=[^\p{L}\p{N}]*$)/iu;

/**
 * The English ending that joins a verb to the word before it: "I'd" says "I", and "don't" says "do".
 * Only `processesNamed` takes it off, so that "I'd like the report" asks for the report.
 */
const CONTRACTION = /(?:n['\u2019]t|['\u2019](?:m|d|ll|re|ve))(?=[^\p{L}\p{N}]*$)/iu;

function withoutContraction(term: SearchTerm): SearchTerm {
  return term.quoted ? term : { ...term, text: term.text.replace(CONTRACTION, "") };
}

/** Whether every word of a term is in a list. A beginning the person wrote herself never is. */
const isMadeOf = (term: SearchTerm, list: ReadonlySet<string>): boolean =>
  !term.prefix &&
  plainTerm(term)
    .split(" ")
    .every((word) => list.has(word));

const isCommon = (term: SearchTerm): boolean => isMadeOf(term, COMMON_WORDS);

/**
 * What a term says of a job: nothing, when it was asked for, or what it was. A phrase is what all
 * its words are ("mês passado"). A beginning the person wrote herself is not a word of a list.
 */
function kindOf(term: SearchTerm): "common" | "time" | "work" {
  const count = (pattern: RegExp) => term.text.match(pattern)?.length ?? 0;
  const words = term.prefix ? [] : plainTerm(term).split(" ");
  if (term.prefix && count(/[\p{L}\p{N}]/gu) < PROCESS_WRITTEN_BEGINNING) return "common";
  if (isCommon(term)) return "common";
  if (count(/\p{N}/gu)) return "time";
  if (words.length && words.every((word) => COMMON_WORDS.has(word) || TIME_WORDS.has(word))) {
    return "time";
  }
  return count(/\p{L}/gu) < PROCESS_TERM_LETTERS ? "common" : "work";
}

/**
 * Whether a term of time finds a job when no word of the query names the work: a month, a day of
 * the week, or a term with a digit that reads as a name ("NF5512", "Q3", "1182", "2027") and not as
 * an amount or an hour ("15%", "R$ 300", "300", "10h"). The others only order: any job may say
 * "hoje".
 */
function findsByItself(term: SearchTerm): boolean {
  const digits = term.text.match(/\p{N}/gu)?.length ?? 0;
  if (!digits) {
    return plainTerm(term)
      .split(" ")
      .some((word) => NAMED_TIMES.has(word));
  }
  const isAmount = /[%\p{Sc}]/u.test(term.text);
  return !isAmount && (digits >= PROCESS_NAMING_DIGITS || /^\P{N}*\p{L}/u.test(term.text));
}

/** The letters of a term that is one word of letters only; none for any other term. */
function lettersOf({ text, prefix }: SearchTerm): string[] {
  const words = text.split(NOT_IN_A_WORD).filter(Boolean);
  const letters = words[0]?.match(WHOLE_LETTER) ?? [];
  return !prefix && words.length === 1 && letters.join("") === words[0] ? letters : [];
}

/** How the plural ends, by the end of the singular, beyond a final `s` ("mãos"); without accents. */
const PLURAL_ENDINGS = [
  ["ao", "oes"],
  ["ao", "aes"],
  ["al", "ais"],
  ["el", "eis"],
  ["ol", "ois"],
  ["m", "ns"],
  ["r", "res"],
  ["z", "zes"],
  ["s", "ses"],
  ["y", "ies"],
] as const;

const HYPHENS = /[-\u2010\u2011]+/gu;

/** A word that the person wrote with hyphens, as the one word without them; null for any other. */
function joinedWord(term: SearchTerm): SearchTerm | null {
  const joined = { text: term.text.replace(HYPHENS, ""), prefix: term.prefix };
  // A date and a range ("10-12") are no words: without the hyphen they are another number.
  const isWord = /\p{L}/u.test(joined.text) && !plainTerm(joined).includes(" ");
  return !term.quoted && isWord && plainTerm(term).includes(" ") ? joined : null;
}

/** A word as written and with a final `s` more or less, and with the other number of its ending. */
function numbersOf(letters: readonly string[]): string[] {
  const isPlural = letters.length > 1 && plainLetter(letters[letters.length - 1]) === "s";
  const singular = (isPlural ? letters.slice(0, -1) : letters).join("");
  return [singular, `${singular}s`, ...otherNumbersOf(letters)];
}

/** The plural and the singular that the ending of a word may have, beyond a final `s`. */
function otherNumbersOf(letters: readonly string[]): string[] {
  const plain = letters.map(plainLetter).join("");
  return PLURAL_ENDINGS.flatMap(([singular, plural]) =>
    [
      [singular, plural],
      [plural, singular],
    ]
      .filter(([from]) => plain.endsWith(from))
      .map(([from, to]) => `${letters.slice(0, -from.length).join("")}${to}`),
  );
}

/**
 * The forms a term of the work is searched for in: plain inflection must not hide a job. A long
 * word is searched for by its beginning, one of four or five letters as written and with a final
 * `s` more or less, and both also in the plural and the singular that their ending may have. A
 * shorter word, a phrase and a beginning the person wrote herself stay as they are. A word with
 * hyphens is searched for as written and as the one word without them ("e-mails": "emails"), both in
 * the singular and in the plural and never by a beginning: "follow-up" is not "follow".
 */
function formsOf(term: SearchTerm): SearchTerm[] {
  const whole = (text: string) => ({ text, prefix: false });
  const joined = joinedWord(term);
  if (joined) {
    const parts = term.text.split(NOT_IN_A_WORD).filter(Boolean);
    const last = lettersOf(whole(parts.at(-1) ?? ""));
    const written =
      term.prefix || !last.length
        ? [term]
        : numbersOf(last).map((end) => whole([...parts.slice(0, -1), end].join(" ")));
    const word = lettersOf(joined);
    const isShort = word.length < PROCESS_FORMS_LETTERS;
    return [...written, ...(isShort ? [joined] : numbersOf(word).map(whole))];
  }
  const letters = lettersOf(term);
  if (letters.length < PROCESS_FORMS_LETTERS) return [term];
  if (letters.length < PROCESS_INFLECTED_LETTERS) return numbersOf(letters).map(whole);
  const others = otherNumbersOf(letters).map(whole);
  const kept = Math.max(PROCESS_BEGINNING_LETTERS, letters.length - PROCESS_ENDING_LETTERS);
  const beginning = { text: letters.slice(0, kept).join(""), prefix: true };
  return [beginning, ...others.filter((other) => !shareWord(beginning, other))];
}

/**
 * The forms of a word of time: as written and with a final `s` more or less, which is taken off
 * only where a word of the list is left ("mês" is not "me").
 */
function timeFormsOf(term: SearchTerm): SearchTerm[] {
  const joined = joinedWord(term);
  if (joined) return [term, ...timeFormsOf(joined)];
  const letters = lettersOf(term);
  if (!letters.length) return [term];
  const forms = [term, { text: `${letters.join("")}s`, prefix: false }];
  const singular = { text: letters.slice(0, -1).join(""), prefix: false };
  if (plainTerm(term).endsWith("s") && TIME_WORDS.has(plainTerm(singular))) forms.push(singular);
  return forms;
}

/** Whether one word of a text may match both. Two phrases do only when they are the same. */
function shareWord(left: SearchTerm, right: SearchTerm): boolean {
  const [one, other] = [plainTerm(left), plainTerm(right)];
  if (one === other) return true;
  if (one.includes(" ") || other.includes(" ")) return false;
  return (
    (left.prefix && other.startsWith(one.slice(0, -1))) ||
    (right.prefix && one.startsWith(other.slice(0, -1)))
  );
}

/**
 * The different terms, each by its forms. Terms that one word of a job would hold are one: two forms
 * of a word, or two of which one begins like the other ("semanal semanais", "venda vendas").
 */
function differentForms(forms: readonly SearchTerm[][]): SearchTerm[][] {
  let different: SearchTerm[][] = [];
  for (const term of forms) {
    const isSame = (other: SearchTerm[]) =>
      other.some((left) => term.some((right) => shareWord(left, right)));
    different = [
      ...different.filter((other) => !isSame(other)),
      [...different.filter(isSame).flat(), ...term],
    ];
  }
  return different;
}

/** The different terms, each as the expression that finds its forms. */
function differentTerms(forms: readonly SearchTerm[][]): string[] {
  return differentForms(forms).map((term) => matchExpression(term, "OR"));
}

/** The terms of a query as a search over jobs reads them: "month's" is the word "month". */
function jobTerms(terms: readonly SearchTerm[]): SearchTerm[] {
  return terms.map((term) => ({ ...term, text: term.text.replace(POSSESSIVE, "") }));
}

/** Of these terms, those that name a work: the first PROCESS_WORK_TERMS. */
function workTerms(terms: readonly SearchTerm[]): SearchTerm[] {
  return terms.filter((term) => kindOf(term) === "work").slice(0, PROCESS_WORK_TERMS);
}

/**
 * The words of a text as the index of the jobs reads them, without case or accents, each between
 * spaces: a word, the beginning of one or a phrase is then looked for as plain text (`soughtIn`).
 */
function wordRow(text: string): string {
  const plain = text.normalize("NFD").replace(ACCENTS, "").toLowerCase();
  return ` ${plain.split(NOT_IN_A_WORD).filter(Boolean).join(" ")} `;
}

/** What stands in a `wordRow` that holds this term. */
function soughtIn({ text, prefix }: SearchTerm): string {
  const row = wordRow(text);
  return prefix ? row.trimEnd() : row;
}

/** How many terms a job holds, by the bits `#termsHeld` gives it. */
function heldBy(terms: ReadonlyMap<number, number>, id: number): number {
  let count = 0;
  for (let bits = terms.get(id) ?? 0; bits; bits &= bits - 1) count += 1;
  return count;
}

/** The items from both ends inwards: the first, the last, the second, the last but one… */
function endsFirst<T>(items: readonly T[]): T[] {
  return items.map((_, index) =>
    index % 2 ? items[items.length - (index + 1) / 2] : items[index / 2],
  );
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
      if (query.outside) {
        if (!filter.sql.length) return result;
        const beyond: Conditions = {
          sql: [`NOT (${filter.sql.join(" AND ")})`],
          params: [...filter.params],
        };
        const { message, said } = this.#besides(query);
        const own = [message, ...said];
        result.total = this.#countMatches(matchExpression(terms, "AND"), beyond, own);
        if (!result.total && terms.length > 1) {
          result.total = this.#countMatches(matchExpression(terms, "OR"), beyond, own);
          if (result.total) result.matched = "any";
        }
        return result;
      }
      let match = matchExpression(terms, "AND");
      let ids = this.#rank(match, filter, limit);
      if (!ids.length && terms.length > 1) {
        match = matchExpression(terms, "OR");
        ids = this.#rank(match, filter, limit);
        if (ids.length) result.matched = "any";
      }
      if (!ids.length) return result;
      result.total = ids.length < limit ? ids.length : this.#countMatches(match, filter);
      try {
        const { message, said } = this.#besides(query);
        const own = [message, ...said];
        if (result.total === ids.length && ids.every((id) => own.includes(id))) {
          const asked = ids.includes(message);
          result.onlyBesides = { message: asked, said: ids.length - (asked ? 1 : 0) };
        }
        if (result.matched === "all" && terms.length > 1) {
          const some = `(${matchExpression(terms, "OR")}) NOT (${match})`;
          result.partial = this.#countMatches(some, filter, own);
        }
      } catch {
        // The hits are there: a count beside them never fails the search.
      }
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

  recentEvents(query: MemoryRecentQuery = {}): Promise<MemoryRecentPage> {
    return this.#run(() => {
      const limit = bounded(query.limit, MEMORY_READ_LIMIT, 1, MEMORY_READ_LIMIT_MAX);
      const before = checkedPosition(query.before);
      const after = checkedPosition(query.after);
      const filter: Conditions = { sql: [], params: [] };
      addReadFilter(filter, query);
      if (query.aboveId !== undefined && query.aboveId !== null) {
        filter.sql.push("+e.seq > ?");
        filter.params.push(checkedId(query.aboveId));
      }
      const byId = checkedOrder(query.order) === "recorded";
      let edge: MemoryPosition | null = null;
      let rows: Row[];
      if (query.markerTypes?.length) {
        rows = this.#markers(query.markerTypes, filter, before, after, limit, byId);
      } else {
        const highest = Number.MAX_SAFE_INTEGER;
        const start = before ?? { at: highest, id: highest };
        // The walk ends here, found or not. Its end is looked up first.
        const end = byId
          ? this.#walkBackEndById(start.id)
          : this.#statement(WALK_BACK_END).get(start.at, start.id, MEMORY_READ_WALK - 1);
        if (end) edge = { at: Number(end.at), id: Number(end.id) };
        if (edge && after && ((byId ? 0 : edge.at - after.at) || edge.id - after.id) <= 0) {
          edge = null;
        }
        const least = edge ?? after;
        const place = byId ? "e.seq" : "(e.at, e.seq)";
        const mark = byId ? "?" : "(?, ?)";
        const values = ({ at, id }: MemoryPosition) => (byId ? [id] : [at, id]);
        const sql = [`${place} < ${mark}`];
        const params = values(start);
        if (least) {
          sql.push(`${place} ${edge ? ">=" : ">"} ${mark}`);
          params.push(...values(least));
        }
        rows = this.#db
          .prepare(
            `SELECT ${PICKED} FROM events e WHERE ${[...sql, ...filter.sql].join(" AND ")} ` +
              `ORDER BY ${byId ? "" : "e.at DESC, "}e.seq DESC LIMIT ?`,
          )
          .all(...params, ...filter.params, limit);
      }
      const kept = withinBytes(rows);
      const events = this.#parts(kept, partSize(query));
      const last = events.at(-1);
      const stopped = last && (kept.length < rows.length || rows.length === limit);
      return { events, next: stopped ? { at: last.at, id: last.id } : edge };
    });
  }

  eventsAfter(query: MemoryAfterQuery): Promise<MemoryAfterPage> {
    return this.#run(() => {
      const id = checkedId(query.id);
      const limit = bounded(query.limit, MEMORY_READ_LIMIT, 1, MEMORY_READ_LIMIT_MAX);
      const most = bounded(query.maxChars, Number.MAX_SAFE_INTEGER, 1, Number.MAX_SAFE_INTEGER);
      const [head, tail] = partSize(query);
      const highest = this.#lastId();
      // Ids only increase: this many ids hold at most this many events.
      const end = Math.min(highest, Math.max(id, 0) + MEMORY_READ_WALK);
      const filter: Conditions = { sql: [], params: [] };
      addReadFilter(filter, query);
      const rows = this.#db
        .prepare(
          `SELECT ${PICKED} FROM events e ` +
            `WHERE ${["e.seq > ?", "e.seq <= ?", ...filter.sql].join(" AND ")} ORDER BY e.seq LIMIT ?`,
        )
        .all(id, end, ...filter.params, limit);
      const events: MemoryEventPart[] = [];
      let characters = 0;
      let whole = rows.length < limit;
      for (const row of withinBytes(rows)) {
        const [event] = this.#parts([row], [head, tail]);
        if (!event) continue;
        characters += Math.min(event.length, head) + Math.min(event.length, tail);
        if (events.length && characters > most) break;
        events.push(event);
      }
      if (events.length < rows.length) whole = false;
      const through = whole ? Math.max(id, end) : (events.at(-1)?.id ?? id);
      return { events, through, more: through < highest };
    });
  }

  eventsByIds(ids: readonly number[]): Promise<MemoryEvent[]> {
    return this.#run(() => {
      if (ids.length > MEMORY_READ_LIMIT_MAX) throw new TypeError("Too many memory event ids.");
      return ids.flatMap((id) => {
        const row = Number.isSafeInteger(id) ? this.#statement(WHOLE_BY_ID).get(id) : undefined;
        return row ? [{ ...headOf(row), text: String(row.text) }] : [];
      });
    });
  }

  eventId(key: string): Promise<number | null> {
    return this.#run(() => this.#find(storable(String(key))));
  }

  lastEventId(): Promise<number> {
    return this.#run(() => this.#lastId());
  }

  notebookProblem(): Promise<NotebookProblem | null> {
    return this.#run(() => partProblem(this.#db, NOTEBOOK));
  }

  notes(): Promise<MemoryNote[]> {
    return this.#run(() => {
      this.#useNotebook();
      return this.#notes();
    });
  }

  changeNotes<T>(
    decide: (notes: MemoryNote[]) => NoteChange<T>,
  ): Promise<{ value: T; written: NoteWritten[] }> {
    return this.#run(() => {
      this.#useNotebook();
      return this.#transaction(() => {
        const { value, writes, meta } = decide(this.#notes());
        const results = writes.map((write) =>
          write.type === "close" ? this.#closeNote(write) : this.#createNote(write),
        );
        for (const [key, text] of Object.entries(meta ?? {})) this.#setMeta(key, text);
        if (!results.length) return { value, written: [] };
        const notes = new Map(this.#notes().map((note) => [note.id, note]));
        const written = results.map(({ id, added }) => {
          const note = notes.get(id);
          if (!note) throw new MemoryUnavailableError("io");
          return { note, added };
        });
        return { value, written };
      });
    });
  }

  eventParts(
    ids: readonly number[],
    ends: { headChars?: number | null; tailChars?: number | null } = {},
  ): Promise<MemoryEventPart[]> {
    return this.#run(() => {
      if (ids.length > PROCESS_PARTS_MAX) throw new TypeError("Too many memory event ids.");
      return this.#parts(
        ids.map((id) => ({ id: checkedId(id) })),
        partSize(ends),
      );
    });
  }

  processProblem(): Promise<ProcessesProblem | null> {
    return this.#run(() => partProblem(this.#db, PROCESSES));
  }

  processState(): Promise<ProcessState> {
    return this.#run(() => {
      this.#useProcesses();
      return { state: this.#getMeta(PROCESSES_STATE_KEY), lastEventId: this.#lastId() };
    });
  }

  startProcesses(
    first: (lastEventId: number) => string,
  ): Promise<ProcessState & { state: string }> {
    return this.#run(() => {
      this.#useProcesses();
      const started = () => {
        const state = this.#getMeta(PROCESSES_STATE_KEY);
        return state === null ? null : { state, lastEventId: this.#lastId() };
      };
      // Almost always there: then nothing waits for the lock of a write.
      return (
        started() ??
        this.#transaction(() => {
          const now = started();
          if (now) return now;
          const lastEventId = this.#lastId();
          const state = first(lastEventId);
          this.#setMeta(PROCESSES_STATE_KEY, state);
          return { state, lastEventId };
        })
      );
    });
  }

  processHeads(): Promise<ProcessHead[]> {
    return this.#run(() => {
      this.#useProcesses();
      const newest = this.#statement(NEWEST_PROCESSES).all(PROCESS_HEADS_MAX);
      return this.#processHeads(newest.map(({ id }) => Number(id)));
    });
  }

  processes(ids: readonly number[]): Promise<ProcessRow[]> {
    return this.#run(() => {
      this.#useProcesses();
      return this.#processHeads(checkedJobIds(ids, PROCESS_ROWS_MAX)).map((head) => ({
        ...head,
        body: String(this.#statement(PROCESS_BODY).get(head.id)?.body ?? ""),
        sources: this.#statement(PROCESS_SOURCE_ROWS)
          .all(head.id)
          .map((row) => ({
            eventId: Number(row.event_id),
            role: String(row.role) as ProcessSourceRole,
          })),
      }));
    });
  }

  searchProcesses(query: ProcessSearchQuery): Promise<ProcessSearchResult> {
    return this.#run(() => {
      this.#useProcesses();
      const terms = searchTerms(query.query);
      const read = jobTerms(terms);
      const work = workTerms(read);
      const time = read.filter((term) => kindOf(term) === "time").slice(0, PROCESS_TIME_TERMS);
      const limit = bounded(query.limit, PROCESS_SEARCH_LIMIT, 1, PROCESS_SEARCH_LIMIT_MAX);
      const filter: Conditions = { sql: [], params: [] };
      addOverlap(filter, query);
      const when = differentTerms(time.map(timeFormsOf));
      const { ids, matched } = work.length
        ? this.#rankProcesses(differentTerms(work.map(formsOf)), when, filter)
        : this.#rankByTime(
            differentTerms(time.filter(findsByItself).map(timeFormsOf)),
            when,
            differentTerms(read.filter(isCommon).map((term) => [term])),
            filter,
          );
      return {
        hits: this.#processHeads(ids.slice(0, limit)),
        total: ids.length,
        matched,
        terms: terms.map((term) => `${term.text}${term.prefix ? "*" : ""}`),
      };
    });
  }

  processesNamed(message: string, agentName = ""): Promise<ProcessNamed[]> {
    return this.#run(() => {
      this.#useProcesses();
      const namingNone = new Set([...NAMING_NO_JOB, ...wordsOf(agentName)]);
      // Before the first terms of the work are taken: a greeting takes the place of none.
      const termsOf = (text: string, isRead: (term: SearchTerm) => boolean) =>
        differentForms(
          workTerms(jobTerms(searchTerms(text)).map(withoutContraction).filter(isRead)).map(
            formsOf,
          ),
        );
      const terms = termsOf(message, (term) => !isMadeOf(term, namingNone));
      if (!terms.length) return [];
      // The name may be a word of the work too ("Vendas"). It names no job, but of jobs that hold as
      // many terms, those that hold it come first. Not where it only calls the agent: "Ana, faz…".
      const clauses = message
        .slice(0, MEMORY_QUERY_CHARS)
        .split(/[,.:;!?\n]+/u)
        .filter((clause) => wordsOf(clause).some((word) => !namingNone.has(word)));
      const nameTerms = termsOf(
        clauses.join("\n"),
        (term) => isMadeOf(term, namingNone) && !isMadeOf(term, NAMING_NO_JOB),
      );
      const isNamed = (held: number) => held * 2 > terms.length || held >= PROCESS_NAMED_TERMS;
      // The index keeps the request with all that was said around the job, so it only tells which
      // jobs may be named: the request and the label themselves decide.
      const told = this.#termsHeld(
        terms.map((term) => matchExpression(term, "OR")),
        { sql: [], params: [] },
        "label said",
      );
      const ids = [...told.keys()]
        .filter((id) => isNamed(heldBy(told, id)))
        .sort((left, right) => right - left)
        .slice(0, PROCESS_HEADS_MAX);
      if (!ids.length) return [];
      const [sought, soughtNames] = [terms, nameTerms].map((some) =>
        some.map((forms) => forms.map(soughtIn)),
      );
      return this.#statement(PROCESS_NAMES)
        .all(JSON.stringify(ids))
        .map((row) => {
          const label = [row.title ?? "", row.family ?? "", ...keywordsOf(row.keywords)];
          const texts = [indexedBody(String(row.request)), label.join("\n")].map(wordRow);
          const isHeld = (forms: string[]) =>
            forms.some((form) => texts.some((text) => text.includes(form)));
          return {
            id: Number(row.id),
            held: sought.filter(isHeld).length,
            names: soughtNames.filter(isHeld).length,
          };
        })
        .filter(({ held }) => isNamed(held))
        .sort(
          (left, right) => right.held - left.held || right.names - left.names || right.id - left.id,
        )
        .map(({ id, held }) => ({ id, held }));
    });
  }

  writeProcesses({ rows, builtAt, state, expected }: ProcessesWrite): Promise<boolean> {
    return this.#run(() => {
      this.#useProcesses();
      const at = jobTime(builtAt);
      return this.#transaction(() => {
        if (this.#getMeta(PROCESSES_STATE_KEY) !== expected) return false;
        for (const row of rows) this.#writeProcess(row, at);
        this.#setMeta(PROCESSES_STATE_KEY, state);
        return true;
      });
    });
  }

  changeLabels<T>(
    ids: readonly number[],
    decide: (jobs: ProcessHead[]) => ProcessLabelChange<T>,
  ): Promise<T> {
    return this.#run(() => {
      this.#useProcesses();
      checkedJobIds(ids, PROCESS_CHANGE_MAX);
      return this.#transaction(() => {
        const jobs = this.#processHeads(ids);
        const known = new Set(jobs.map(({ id }) => id));
        const { value, writes } = decide(jobs);
        for (const write of writes) {
          if (!known.has(write.id)) throw new TypeError("Invalid job id.");
          if (write.type === "label") this.#writeLabel(write.id, write.label);
          else this.#writeTries(write.id, write.tries);
        }
        return value;
      });
    });
  }

  getMeta(key: string): Promise<string | null> {
    return this.#run(() => this.#getMeta(key));
  }

  setMeta(key: string, value: string): Promise<void> {
    return this.#run(() => this.#setMeta(key, value));
  }

  #getMeta(key: string): string | null {
    const row = this.#statement(META_GET).get(storable(String(key)));
    return typeof row?.value === "string" ? row.value : null;
  }

  #setMeta(key: string, value: string): void {
    if (typeof key !== "string" || !key || typeof value !== "string") {
      throw new TypeError("Invalid memory meta.");
    }
    this.#statement(META_SET).run(storable(key), storable(value));
  }

  #lastId(): number {
    return Number(this.#statement(LAST_ID).get()?.id ?? 0);
  }

  /** The last event a walk in the order of recording passes over; undefined when it reaches the first. */
  #walkBackEndById(start: number): Row | undefined {
    const end = Math.min(start, this.#lastId() + 1) - MEMORY_READ_WALK;
    return end > 1 ? this.#statement(WALK_BACK_END_BY_ID).get(end) : undefined;
  }

  /**
   * The newest markers of some types. Their keys begin with the type, so the index of the keys
   * finds them; the `+` keeps SQLite from walking the whole record in reading order instead.
   */
  #markers(
    types: readonly MemoryMarkerType[],
    filter: Conditions,
    before: MemoryPosition | null,
    after: MemoryPosition | null,
    limit: number,
    byId: boolean,
  ): Row[] {
    const sql = ["e.key >= ?", "e.key < ?", "e.kind = 'marker'", ...filter.sql];
    const params = [...filter.params];
    for (const [position, operator] of [
      [before, "<"],
      [after, ">"],
    ] as const) {
      if (!position) continue;
      sql.push(byId ? `+e.seq ${operator} ?` : `(+e.at, +e.seq) ${operator} (?, ?)`);
      params.push(...(byId ? [position.id] : [position.at, position.id]));
    }
    const statement = this.#db.prepare(
      `SELECT ${PICKED} FROM events e WHERE ${sql.join(" AND ")} ` +
        `ORDER BY ${byId ? "" : "+e.at DESC, "}+e.seq DESC LIMIT ?`,
    );
    return [...new Set(types)]
      .flatMap((type) => {
        if (!MEMORY_MARKER_TYPES.includes(type)) throw new TypeError("Invalid memory marker type.");
        const prefix = markerKey(type, "");
        // The character after ":" ends the range of the keys that begin with the prefix.
        return statement.all(prefix, `${prefix.slice(0, -1)};`, ...params, limit);
      })
      .sort(
        (left, right) =>
          (byId ? 0 : Number(right.at) - Number(left.at)) || Number(right.id) - Number(left.id),
      )
      .slice(0, limit);
  }

  #parts(rows: readonly Row[], [head, tail]: [number, number]): MemoryEventPart[] {
    return rows.flatMap(({ id }) => {
      const row = this.#statement(PART_BY_ID).get(head, tail, tail, id);
      return row ? [{ ...headOf(row), head: String(row.head), tail: String(row.tail) }] : [];
    });
  }

  #useNotebook(): void {
    const problem = partProblem(this.#db, NOTEBOOK);
    if (problem) throw new NotebookUnavailableError(problem);
  }

  #notes(): MemoryNote[] {
    const notes = new Map<number, MemoryNote>();
    for (const row of this.#statement(NOTE_ROWS).all()) {
      const id = Number(row.id);
      notes.set(id, {
        id,
        key: String(row.key),
        kind: String(row.kind) as NoteKind,
        text: String(row.text),
        basis: String(row.basis) as NoteBasis,
        origin: String(row.origin) as NoteOrigin,
        validFrom: textOrNull(row.valid_from),
        validUntil: textOrNull(row.valid_until),
        due: textOrNull(row.due),
        knownAt: Number(row.known_at),
        turnId: textOrNull(row.turn_id),
        runId: textOrNull(row.run_id),
        sources: [],
        replaces: [],
        closure: null,
      });
    }
    if (!notes.size) return [];
    for (const row of this.#statement(NOTE_SOURCE_ROWS).all()) {
      notes.get(Number(row.note_id))?.sources.push({
        act: String(row.act) as NoteSource["act"],
        role: String(row.role) as NoteSourceRole,
        eventId: Number(row.event_id),
        quote: String(row.quote),
        entry: row.id === null ? null : entryOf(row),
      });
    }
    for (const row of this.#statement(NOTE_REPLACES_ROWS).all()) {
      notes.get(Number(row.note_id))?.replaces.push(Number(row.replaced_id));
    }
    for (const row of this.#statement(NOTE_CLOSURE_ROWS).all()) {
      const note = notes.get(Number(row.note_id));
      if (!note) continue;
      note.closure = {
        how: String(row.how) as NoteClosing,
        by: String(row.by) as NoteCloser,
        at: Number(row.at),
        turnId: textOrNull(row.turn_id),
        runId: textOrNull(row.run_id),
      };
    }
    return [...notes.values()];
  }

  /** Writes a note with its sources and replacements. Call inside a transaction. */
  #createNote(note: NoteCreation): { id: number; added: boolean } {
    const key = noteText(note.key, "key");
    const existing = this.#statement(FIND_NOTE_BY_KEY).get(key);
    if (existing) return { id: Number(existing.id), added: false };
    const id = Number(
      this.#statement(INSERT_NOTE).run(
        key,
        noteValue(NOTE_KINDS, note.kind, "kind"),
        noteText(note.text, "text"),
        noteValue(NOTE_BASES, note.basis, "basis"),
        noteValue(NOTE_ORIGINS, note.origin, "origin"),
        optionalNoteText(note.validFrom, "date"),
        optionalNoteText(note.validUntil, "date"),
        optionalNoteText(note.due, "date"),
        noteTime(note.knownAt),
        optionalNoteText(note.turnId, "turn id"),
        optionalNoteText(note.runId, "run id"),
      ).lastInsertRowid,
    );
    this.#addSources(id, "create", note.sources);
    for (const replaced of note.replaces) {
      this.#requireNote(replaced, id);
      this.#statement(INSERT_NOTE_REPLACES).run(id, replaced);
    }
    return { id, added: true };
  }

  /**
   * Closes a note. A closing by the person takes the place of the agent's own; any other that is
   * there stays. Call inside a transaction.
   */
  #closeNote(closure: NoteClosureWrite): { id: number; added: boolean } {
    const id = closure.noteId;
    this.#requireNote(id);
    const by = noteValue(NOTE_CLOSERS, closure.by, "closer");
    const before = this.#statement(FIND_CLOSURE).get(id);
    if (before) {
      if (!closesOver({ by }, { by: String(before.by) as NoteCloser })) return { id, added: false };
      this.#statement(DELETE_CLOSING_SOURCES).run(id);
      this.#statement(DELETE_NOTE_CLOSURE).run(id);
    }
    this.#statement(INSERT_NOTE_CLOSURE).run(
      id,
      noteValue(NOTE_CLOSINGS, closure.how, "closing"),
      by,
      noteTime(closure.at),
      optionalNoteText(closure.turnId, "turn id"),
      optionalNoteText(closure.runId, "run id"),
    );
    this.#addSources(id, "close", closure.sources);
    return { id, added: true };
  }

  #requireNote(id: number, except?: number): void {
    if (!Number.isSafeInteger(id) || id === except || !this.#statement(FIND_NOTE).get(id)) {
      throw new TypeError("Invalid note id.");
    }
  }

  /** Every note and closure rests on an entry of this record. */
  #addSources(id: number, act: NoteSource["act"], sources: readonly NoteSourceInput[]): void {
    if (!sources.some(({ role }) => role === "statement")) {
      throw new TypeError("Invalid note sources.");
    }
    for (const { role, eventId, quote } of sources) {
      if (!Number.isSafeInteger(eventId) || !this.#statement(FIND_EVENT).get(eventId)) {
        throw new TypeError("Invalid note source.");
      }
      if (typeof quote !== "string") throw new TypeError("Invalid note quote.");
      this.#statement(INSERT_NOTE_SOURCE).run(
        id,
        act,
        noteValue(NOTE_SOURCE_ROLES, role, "source role"),
        eventId,
        storable(quote),
      );
    }
  }

  #useProcesses(): void {
    const problem = partProblem(this.#db, PROCESSES);
    if (problem) throw new ProcessesUnavailableError(problem);
  }

  /** The jobs with these ids, in this order, with their labels and tries. */
  #processHeads(ids: readonly number[]): ProcessHead[] {
    if (!ids.length) return [];
    const given = JSON.stringify(ids);
    const rows = (sql: string) => this.#statement(sql).all(given);
    const heads = new Map(
      rows(PROCESS_HEAD_ROWS).map((row) => [Number(row.id), processHeadOf(row)]),
    );
    for (const row of rows(PROCESS_LABEL_ROWS)) {
      const head = heads.get(Number(row.process_id));
      if (head) head.label = processLabelOf(row);
    }
    for (const row of rows(PROCESS_LABEL_SOURCE_ROWS)) {
      heads
        .get(Number(row.process_id))
        ?.label?.sources.push({ eventId: Number(row.event_id), quote: String(row.quote) });
    }
    for (const row of rows(PROCESS_TRIES_ROWS)) {
      const head = heads.get(Number(row.process_id));
      if (head) {
        head.tries = { count: Number(row.count), at: Number(row.at), code: String(row.code) };
      }
    }
    return [...new Set(ids)].flatMap((id) => heads.get(id) ?? []);
  }

  /** Writes a job in the place of the one with its id, sources and index too. Call inside a transaction. */
  #writeProcess(job: ProcessBuilt, builtAt: number): void {
    const { id, sources } = job;
    if (!sources.some(({ eventId, role }) => eventId === id && role === "request")) {
      throw new TypeError("Invalid job sources.");
    }
    this.#requireEvents(sources);
    this.#statement(REPLACE_PROCESS).run(
      id,
      jobTime(job.startedAt),
      jobTime(job.endedAt),
      jobValue(MEMORY_ACTORS, job.askedBy, "actor"),
      jobValue(PROCESS_ORIGINS, job.origin, "origin"),
      optionalJobText(job.provider || null, "provider"),
      jobValue(PROCESS_ENDINGS, job.ended, "ending"),
      jobNumber(job.steps, "steps"),
      jobNumber(job.failedSteps, "steps"),
      // Empty for a message that held only an attachment.
      job.request === "" ? "" : jobText(job.request, "request"),
      jobText(job.zone, "zone"),
      jobNumber(job.bodyVersion, "body version"),
      jobNumber(job.lastSaid, "last message"),
      jobTime(job.lastSaidAt),
      builtAt,
      jobText(job.body, "body"),
    );
    this.#statement(DELETE_PROCESS_SOURCES).run(id);
    for (const { eventId, role } of sources) {
      this.#statement(INSERT_PROCESS_SOURCE).run(
        id,
        eventId,
        jobValue(PROCESS_ROLES, role, "source role"),
      );
    }
    this.#indexProcess(id);
  }

  /** Writes the label of a job in the place of the one it has. Call inside a transaction. */
  #writeLabel(id: number, label: ProcessLabel): void {
    this.#requireEvents(label.sources);
    if (!Array.isArray(label.keywords)) throw new TypeError("Invalid job keywords.");
    this.#statement(REPLACE_PROCESS_LABEL).run(
      id,
      jobText(label.title, "title"),
      jobText(label.family, "family"),
      jobText(label.familyKey, "family key"),
      JSON.stringify(label.keywords.map((word) => jobText(word, "keyword"))),
      jobValue(PROCESS_VERDICTS, label.verdict, "verdict"),
      jobNumber(label.saidTo, "last message"),
      label.relabelled ? 1 : 0,
      jobTime(label.labelledAt),
      optionalJobText(label.runId, "run id"),
    );
    this.#statement(DELETE_PROCESS_LABEL_SOURCES).run(id);
    for (const { eventId, quote } of label.sources) {
      this.#statement(INSERT_PROCESS_LABEL_SOURCE).run(id, eventId, jobText(quote, "quote"));
    }
    this.#indexProcess(id);
  }

  #writeTries(id: number, tries: ProcessTries | null): void {
    if (!tries) {
      this.#statement(DELETE_PROCESS_TRIES).run(id);
      return;
    }
    this.#statement(REPLACE_PROCESS_TRIES).run(
      id,
      jobNumber(tries.count, "tries"),
      jobTime(tries.at),
      jobText(tries.code, "code"),
    );
  }

  /** Every source of a job or a label is an event of this record. */
  #requireEvents(sources: readonly { eventId: number }[]): void {
    checkedJobSources(sources);
    const ids = JSON.stringify(sources.map(({ eventId }) => eventId));
    if (Number(this.#statement(COUNT_EVENTS).get(ids)?.found) !== sources.length) {
      throw new TypeError("Invalid job source.");
    }
  }

  /**
   * Indexes a job again from what the tables hold now: its label, what was said, the work. The last
   * two come from the events and not from the body, which cuts them and puts words of Bastion's own
   * around them ("Request", "Steps"): those would find every job. Call inside a transaction.
   */
  #indexProcess(id: number): void {
    const label = this.#processHeads([id])[0]?.label;
    const messages = this.#statement(PROCESS_SAID).all(PROCESS_INDEXED_SAID_CHARS, id);
    const textsOf = (chosen: (role: unknown) => boolean) =>
      messages.filter(({ role }) => chosen(role)).map(({ text }) => String(text));
    // Only so much of a column is indexed: what the job is about first, the way to it last.
    const said = [
      ...textsOf((role) => role === "request"),
      ...textsOf((role) => role === "before" || role === "after"),
      ...textsOf((role) => role === "said"),
    ];
    this.#statement(UNINDEX_PROCESS).run(id);
    this.#statement(INDEX_PROCESS).run(
      id,
      label ? [label.title, label.family, ...label.keywords].join("\n") : "",
      indexedBody(said.join("\n")),
      indexedBody(this.#processWork(id)),
    );
  }

  /**
   * The words of the work of a job: the tools it used, each once, its last answer, and the beginning
   * of its calls and results and of what others said meanwhile, within the limits above. A job too
   * long for them is read from both ends, as its body is: what is left out is in the middle.
   */
  #processWork(id: number): string {
    const sources = this.#statement(PROCESS_WORK_SOURCES).all(id);
    const isResult = ({ role }: Row) => role === "result";
    const entries = [
      ...sources.filter(isResult),
      ...endsFirst(sources.filter((source) => !isResult(source))),
    ];
    const tools = new Set<string>();
    const texts: string[] = [];
    let left = PROCESS_INDEXED_WORK_CHARS;
    for (const { event_id, role } of entries.slice(0, PROCESS_INDEXED_ENTRIES)) {
      if (left <= 0) break;
      const most = role === "result" ? PROCESS_INDEXED_ANSWER_CHARS : PROCESS_INDEXED_STEP_CHARS;
      const row = this.#statement(PROCESS_WORK).get(Math.min(most, left), event_id);
      const text = String(row?.text ?? "");
      if (row?.tool) tools.add(String(row.tool));
      texts.push(text);
      left -= text.length;
    }
    return [...tools, ...texts].join("\n");
  }

  /**
   * The ids of the jobs a search lists, the best first, by the expressions of its different terms:
   * those that name the work choose the jobs and order them, those of time only order.
   */
  #rankProcesses(
    work: readonly string[],
    time: readonly string[],
    filter: Conditions,
  ): { ids: number[]; matched: ProcessSearchResult["matched"] } {
    // Where the request or the label names the work, a word met on the way to it lists no job.
    const told = this.#termsHeld(work, filter, "label said");
    let most = 0;
    for (const id of told.keys()) most = Math.max(most, heldBy(told, id));
    const held = work.length > 1 || !most ? this.#termsHeld(work, filter) : told;
    const least = most ? Math.max(1, most - 1) : Math.min(2, work.length);
    const listed = [...(most ? told : held).keys()].filter(
      (id) => heldBy(most ? told : held, id) >= least,
    );
    let named = 0;
    for (const id of listed) named |= told.get(id) ?? 0;
    // A job that holds fewer terms is listed only for one that none of these holds.
    const others = [...told].filter(([, terms]) => terms & ~named).map(([id]) => id);
    const ordered = this.#inOrder(
      [...listed, ...others],
      [told, held, this.#termsHeld(time, filter), this.#termsHeld(work, filter, "label")],
      work,
    );
    // After the best job, those that name a term none before them names: a client's name in many
    // jobs must not hide the one job of the work asked for.
    const first: number[] = [];
    const rest: number[] = [];
    let seen = 0;
    for (const id of ordered) {
      const terms = told.get(id) ?? 0;
      if (terms & ~seen) first.push(id);
      else if (!most || heldBy(told, id) >= least) rest.push(id);
      seen |= terms;
    }
    // One of them comes second. The others go among the rest by the first term of the query that
    // each names: people say the work before its details, and a job that shares only a detail ("em
    // PDF") must not come before a job of the work whose words the best one also holds.
    const covered = told.get(ordered[0]) ?? 0;
    const firstTerm = (id: number, besides = 0) => {
      const terms = (told.get(id) ?? 0) & ~besides;
      return terms & -terms;
    };
    const naming = first
      .slice(1)
      .sort((left, right) => firstTerm(left, covered) - firstTerm(right, covered));
    const ids = [...first.slice(0, 1), ...naming.splice(0, 1)];
    for (const id of rest) {
      while (naming.length && firstTerm(naming[0], covered) <= firstTerm(id)) {
        ids.push(...naming.splice(0, 1));
      }
      ids.push(id);
    }
    ids.push(...naming);
    return { ids, matched: ids.length && heldBy(held, ids[0]) === work.length ? "all" : "any" };
  }

  /**
   * The same for a query with no word of the work: the jobs whose request or label holds one of its
   * terms that find a job by themselves. Its other words of time and its common words only order:
   * "o DAS de outubro" is the tax slip of that month.
   */
  #rankByTime(
    named: readonly string[],
    time: readonly string[],
    common: readonly string[],
    filter: Conditions,
  ): { ids: number[]; matched: ProcessSearchResult["matched"] } {
    const told = this.#termsHeld(named, filter, "label said");
    if (!told.size) return { ids: [], matched: "any" };
    const when = this.#termsHeld(time, filter, "label said");
    const words = this.#termsHeld(common, filter, "label said");
    const ids = this.#inOrder([...told.keys()], [told, when, words], named);
    return { ids, matched: heldBy(told, ids[0]) === named.length ? "all" : "any" };
  }

  /**
   * These jobs by how many terms of each of `counts` they hold, the first of them above all, then
   * by the rank of the expressions in the search index, then the newest.
   */
  #inOrder(
    ids: readonly number[],
    counts: readonly ReadonlyMap<number, number>[],
    ranked: readonly string[],
  ): number[] {
    if (!ids.length) return [];
    // The counts as the digits of one number: no query has as many terms as the base.
    const base = 2 * MEMORY_QUERY_TERMS;
    return (
      this.#statement(RANK_PROCESSES)
        .all(ranked.map((term) => `(${term})`).join(" OR "), JSON.stringify(ids))
        .map((row) => {
          const id = Number(row.id);
          return { id, held: counts.reduce((sum, terms) => sum * base + heldBy(terms, id), 0) };
        })
        // The sort keeps the order of the rows among the jobs that hold as many terms.
        .sort((left, right) => right.held - left.held)
        .map(({ id }) => id)
    );
  }

  /**
   * Which of the expressions each job matches, in these columns or in any: the bit at the place of
   * each. The jobs that match none are left out.
   */
  #termsHeld(terms: readonly string[], filter: Conditions, columns?: string): Map<number, number> {
    const held = new Map<number, number>();
    const sql = filter.sql.length
      ? "SELECT json_group_array(p.id) AS ids FROM processes_fts " +
        "CROSS JOIN processes p ON p.id = processes_fts.rowid " +
        `WHERE processes_fts MATCH ? AND ${filter.sql.join(" AND ")}`
      : MATCHING_PROCESSES;
    const matching = this.#statement(sql);
    for (const [at, term] of terms.entries()) {
      const expression = columns ? `{${columns}} : (${term})` : term;
      const row = matching.get(expression, ...filter.params);
      const ids = JSON.parse(String(row?.ids ?? "[]")) as number[];
      for (const id of ids) held.set(id, (held.get(id) ?? 0) | (1 << at));
    }
    return held;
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

  /** The ids of what a search does not count: the message, 0 when it is not here, and what was said since. */
  #besides({ besides }: MemorySearchQuery): { message: number; said: number[] } {
    if (!besides) return { message: 0, said: [] };
    const message = this.#find(storable(besides.message)) ?? 0;
    if (besides.turnId === null) return { message, said: [] };
    const said = this.#statement(SAID_IN_TURN).all(storable(besides.turnId), message);
    return { message, said: said.map((row) => Number(row.seq)) };
  }

  /** How many events match, without the ones of `except`: they are passed over in the same read. */
  #countMatches(match: string, filter: Conditions, except: readonly number[] = []): number {
    const left = JSON.stringify(except);
    if (!filter.sql.length) {
      // Only searchable events are in the index: with no filter, the index alone can count.
      const all = this.#statement(COUNT_MATCHES).get(match, left);
      return Number(all?.total ?? 0);
    }
    const where = [
      "events_fts MATCH ?",
      "events_fts.rowid NOT IN (SELECT value FROM json_each(?))",
      "e.visibility = 'search'",
      ...filter.sql,
    ].join(" AND ");
    const row = this.#db
      .prepare(
        "SELECT count(*) AS total FROM events_fts JOIN events e ON e.seq = events_fts.rowid " +
          `WHERE ${where}`,
      )
      .get(match, left, ...filter.params);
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
 * How many notes a registro holds, past ones included: 0 for one without a notebook. A notebook
 * that cannot be read takes nothing from the count of the events.
 */
function countNotes(db: sqlite.DatabaseSync): number {
  try {
    return Number(db.prepare("SELECT count(*) AS notes FROM notes").get()?.notes ?? 0);
  } catch {
    return 0;
  }
}

/**
 * How many events and notes a registro file holds, read on a connection of its own (the store may have the
 * file open). Rejects with a MemoryUnavailableError when the file cannot be read as a registro of
 * a version this build knows. Changes nothing on disk.
 */
export async function countRegistro(path: string): Promise<{ events: number; notes: number }> {
  let reader: sqlite.DatabaseSync | null = null;
  try {
    reader = await openReader(path);
    if (userVersion(reader) > MEMORY_STATE_VERSION) {
      throw new MemoryUnavailableError("newer_version");
    }
    return { events: countEvents(reader), notes: countNotes(reader) };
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
