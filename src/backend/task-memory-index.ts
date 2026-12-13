import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { ConversationMessage } from "../shared/ipc";
import type { TaskMemoryEntry } from "../shared/task-memory";

type Row = Record<string, SQLOutputValue>;
const entry = (row: Row) => JSON.parse(String(row.data)) as TaskMemoryEntry;
const message = (row: Row) => JSON.parse(String(row.data)) as ConversationMessage;

/** Each message, its searchable text and extracted claims commit together. */
export class TaskMemoryIndex {
  readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON");
      this.transaction(() =>
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, source TEXT NOT NULL, subject TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS entry_subject ON entries(subject);
      CREATE INDEX IF NOT EXISTS entry_source ON entries(source);
      CREATE INDEX IF NOT EXISTS reported_offers ON entries(json_extract(data,'$.author'), substr(subject,1,7), substr(subject, instr(subject,':')+1));
      CREATE INDEX IF NOT EXISTS offer_disposition ON entries(json_extract(data,'$.relatesToSourceId'));
      CREATE TABLE IF NOT EXISTS blocked (source TEXT PRIMARY KEY, erased INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS dependencies (parent TEXT NOT NULL, child TEXT NOT NULL, PRIMARY KEY(parent,child));
      CREATE TABLE IF NOT EXISTS predecessors (source TEXT NOT NULL, prior TEXT NOT NULL, PRIMARY KEY(source,prior));
      CREATE TABLE IF NOT EXISTS selection (request TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(request,source));
      CREATE VIRTUAL TABLE IF NOT EXISTS claim_search USING fts5(terms);
      CREATE VIRTUAL TABLE IF NOT EXISTS history_search USING fts5(terms);
      INSERT INTO claim_search(claim_search,rank) VALUES('secure-delete',1);
      INSERT INTO history_search(history_search,rank) VALUES('secure-delete',1);
    `),
      );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  get<T>(key: string, fallback: T): T {
    const row = this.db.prepare("SELECT value FROM settings WHERE key=?").get(key);
    return row ? JSON.parse(String(row.value)) : fallback;
  }
  set(key: string, value: unknown) {
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)").run(key, JSON.stringify(value));
  }
  get end() {
    return Number(this.db.prepare("SELECT IFNULL(MAX(seq),0) AS n FROM messages").get()?.n);
  }
  indexOf(id: string) {
    return Number(this.db.prepare("SELECT seq FROM messages WHERE id=?").get(id)?.seq ?? 0);
  }
  history() {
    return this.db.prepare("SELECT data FROM messages ORDER BY seq").all().map(message);
  }
  entries() {
    return this.db.prepare("SELECT data FROM entries ORDER BY rowid").all().map(entry);
  }
  readEntry(id: string) {
    const row = this.db.prepare("SELECT data FROM entries WHERE id=?").get(id);
    return row && entry(row);
  }
  bySource(source: string) {
    return this.db.prepare("SELECT data FROM entries WHERE source=?").all(source).map(entry);
  }
  bySubject(subject: string) {
    const row = this.db
      .prepare("SELECT data FROM entries WHERE subject=? ORDER BY rowid DESC LIMIT 1")
      .get(subject);
    return row && entry(row);
  }
  offers(scope: string | undefined) {
    const where = "json_extract(data,'$.author')='user' AND substr(subject,1,7)='oferta-'";
    return scope
      ? this.db
          .prepare(
            "SELECT data FROM entries WHERE " +
              where +
              " AND substr(subject,instr(subject,':')+1)=? LIMIT 2",
          )
          .all(scope)
          .map(entry)
      : this.db
          .prepare("SELECT data FROM entries WHERE " + where + " LIMIT 2")
          .all()
          .map(entry);
  }
  disposition(offer: TaskMemoryEntry) {
    const sole =
      this.bySource(offer.sourceId).filter((e) => e.subject.startsWith("oferta-")).length === 1;
    const row = this.db
      .prepare(
        "SELECT data FROM entries WHERE json_extract(data,'$.relatesToSourceId')=? AND (json_extract(data,'$.relatesToOfferId')=? OR (? AND json_type(data,'$.relatesToOfferId') IS NULL)) ORDER BY rowid DESC LIMIT 1",
      )
      .get(offer.sourceId, offer.id, Number(sole));
    return row && entry(row);
  }
  getMessage(id: string) {
    const row = this.db.prepare("SELECT data FROM messages WHERE id=?").get(id);
    return row && message(row);
  }
  addMessage(value: ConversationMessage) {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO messages(id,data) VALUES(?,?)")
      .run(value.id, JSON.stringify(value));
    if (result.changes)
      this.db
        .prepare("INSERT INTO history_search(rowid,terms) VALUES(?,?)")
        .run(result.lastInsertRowid, value.id + " " + value.text);
    return !!result.changes;
  }
  addEntry(value: TaskMemoryEntry) {
    const result = this.db
      .prepare("INSERT INTO entries VALUES(?,?,?,?)")
      .run(value.id, value.sourceId, value.subject, JSON.stringify(value));
    for (const prior of value.previousSourceIds ?? []) {
      if (prior !== value.sourceId)
        this.db
          .prepare("INSERT OR IGNORE INTO predecessors VALUES(?,?)")
          .run(value.sourceId, prior);
    }
    this.db
      .prepare("INSERT INTO claim_search(rowid,terms) VALUES(?,?)")
      .run(
        result.lastInsertRowid,
        [
          value.id,
          value.sourceId,
          value.subject,
          value.text,
          value.kind,
          value.replaces ? "correcao" : "",
        ].join(" "),
      );
  }
  deleteEntry(id: string) {
    this.db
      .prepare("DELETE FROM claim_search WHERE rowid=(SELECT rowid FROM entries WHERE id=?)")
      .run(id);
    this.db.prepare("DELETE FROM entries WHERE id=?").run(id);
  }
  isBlocked(source: string) {
    return this.db.prepare("SELECT erased FROM blocked WHERE source=?").get(source);
  }
  erased() {
    return this.db
      .prepare("SELECT source FROM blocked WHERE erased=1")
      .all()
      .map((row) => String(row.source));
  }
  block(source: string, erase = false) {
    this.db
      .prepare(
        "INSERT INTO blocked VALUES(?,?) ON CONFLICT(source) DO UPDATE SET erased=MAX(erased,excluded.erased)",
      )
      .run(source, Number(erase));
    this.db
      .prepare("DELETE FROM history_search WHERE rowid=(SELECT seq FROM messages WHERE id=?)")
      .run(source);
  }
  redact(source: string, replacement: string) {
    this.block(source, true);
    const old = this.getMessage(source);
    if (old)
      this.db
        .prepare("UPDATE messages SET data=? WHERE id=?")
        .run(JSON.stringify({ ...old, text: replacement }), source);
  }
  predecessors(source: string) {
    return this.db
      .prepare("SELECT prior FROM predecessors WHERE source=?")
      .all(source)
      .map((row) => String(row.prior));
  }
  children(source: string) {
    return this.db
      .prepare("SELECT child FROM dependencies WHERE parent=?")
      .all(source)
      .map((row) => String(row.child));
  }
  depend(parent: string, child: string) {
    if (parent !== child)
      this.db.prepare("INSERT OR IGNORE INTO dependencies VALUES(?,?)").run(parent, child);
  }
  selected(request: string) {
    return this.db
      .prepare("SELECT source FROM selection WHERE request=?")
      .all(request)
      .map((row) => String(row.source));
  }
  select(request: string, sources: string[]) {
    this.db.prepare("DELETE FROM selection WHERE request=?").run(request);
    const add = this.db.prepare("INSERT OR IGNORE INTO selection VALUES(?,?)");
    for (const source of sources) add.run(request, source);
  }
  search(query: string) {
    if (!query) return [];
    return this.db
      .prepare(
        "SELECT e.data FROM (SELECT rowid FROM claim_search WHERE claim_search MATCH ? ORDER BY rank LIMIT 48) f JOIN entries e ON e.rowid=f.rowid",
      )
      .all(query)
      .map(entry);
  }
  recentEntries(limit = 32) {
    return this.db
      .prepare("SELECT data FROM entries ORDER BY rowid DESC LIMIT ?")
      .all(limit)
      .reverse()
      .map(entry);
  }
  recent(after: number, current: string) {
    return this.db
      .prepare(
        "SELECT data FROM messages WHERE seq>? AND id!=? AND NOT EXISTS(SELECT 1 FROM blocked WHERE source=messages.id) ORDER BY seq DESC LIMIT 12",
      )
      .all(after, current)
      .reverse()
      .map(message);
  }
  relatedHistory(query: string, after: number, current: string) {
    if (!query) return [];
    return this.db
      .prepare(
        "SELECT m.data FROM history_search s JOIN messages m ON m.seq=s.rowid WHERE history_search MATCH ? AND s.rowid>? AND m.id!=? ORDER BY rank LIMIT 8",
      )
      .all(query, after, current)
      .map(message);
  }
}
