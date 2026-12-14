import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import type { ConversationMessage } from "../shared/ipc";
import type { TaskMemoryEntry } from "../shared/task-memory";

type Row = Record<string, SQLOutputValue>;
const entry = (row: Row) => JSON.parse(String(row.data)) as TaskMemoryEntry;
const message = (row: Row) => JSON.parse(String(row.data)) as ConversationMessage;

/** Each message, its searchable text and extracted claims commit together. */
export class TaskMemoryIndex {
  readonly db: DatabaseSync;

  constructor(
    path: string,
    readonly owner?: { directory: string; id: string },
  ) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec("PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON");
      if (owner) {
        this.db.prepare("ATTACH DATABASE ? AS scoped").run(owner.directory + "/.scopes.sqlite");
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS scoped.claims(subject TEXT PRIMARY KEY, project TEXT, owner TEXT NOT NULL, entry TEXT NOT NULL, source TEXT NOT NULL);
          CREATE INDEX IF NOT EXISTS scoped.claim_source ON claims(source);
          CREATE TABLE IF NOT EXISTS scoped.project_sources(project TEXT NOT NULL, source TEXT NOT NULL, PRIMARY KEY(project,source));
          CREATE TABLE IF NOT EXISTS scoped.closed(project TEXT PRIMARY KEY);
          CREATE TABLE IF NOT EXISTS scoped.revoked(source TEXT PRIMARY KEY, erased INTEGER NOT NULL);
        `);
      }
      this.transaction(() =>
        this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS strategy_claims (source TEXT NOT NULL, subject TEXT NOT NULL, excerpt TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, deadline TEXT, PRIMARY KEY(source,subject));
      CREATE INDEX IF NOT EXISTS strategy_subject ON strategy_claims(subject) WHERE active=1;
      CREATE INDEX IF NOT EXISTS strategy_deadline ON strategy_claims(deadline) WHERE deadline IS NOT NULL;
      CREATE TABLE IF NOT EXISTS source_retention(source TEXT NOT NULL,segment TEXT NOT NULL,deadline TEXT NOT NULL,request TEXT NOT NULL,expired INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(source,segment));
      CREATE TABLE IF NOT EXISTS source_retention_terms(source TEXT NOT NULL,segment TEXT NOT NULL,term TEXT NOT NULL,PRIMARY KEY(source,segment,term));
      CREATE INDEX IF NOT EXISTS retained_source_due ON source_retention(deadline) WHERE expired=0;
      CREATE TABLE IF NOT EXISTS strategy_sources (source TEXT PRIMARY KEY, strategy TEXT NOT NULL, revision INTEGER NOT NULL, captured INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS pending_strategy_capture (source TEXT PRIMARY KEY, strategy TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS strategy_turns (delivery TEXT PRIMARY KEY, strategy TEXT NOT NULL, revision INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (id TEXT PRIMARY KEY, source TEXT NOT NULL, subject TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS entry_subject ON entries(subject);
      CREATE INDEX IF NOT EXISTS entry_source ON entries(source);
      CREATE INDEX IF NOT EXISTS reported_offers ON entries(json_extract(data,'$.author'), substr(subject,1,7), substr(subject, instr(subject,':')+1));
      CREATE INDEX IF NOT EXISTS offer_disposition ON entries(json_extract(data,'$.relatesToSourceId'));
      CREATE INDEX IF NOT EXISTS purchase_expiry ON entries(json_extract(data,'$.authority.expires'))
        WHERE json_extract(data,'$.authority.expires') IS NOT NULL AND json_extract(data,'$.authority.elapsed') IS NULL;
      CREATE INDEX IF NOT EXISTS retention_due ON entries(json_extract(data,'$.retainUntil')) WHERE json_extract(data,'$.retainUntil') IS NOT NULL;
      CREATE TABLE IF NOT EXISTS excerpts (source TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS blocked (source TEXT PRIMARY KEY, erased INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS dependencies (parent TEXT NOT NULL, child TEXT NOT NULL, PRIMARY KEY(parent,child));
      CREATE INDEX IF NOT EXISTS dependency_child ON dependencies(child,parent);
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
  shared() {
    if (!this.owner) return [];
    return this.db
      .prepare(
        "SELECT * FROM scoped.claims WHERE subject GLOB 'encerramento:*' OR project IS NULL OR project NOT IN (SELECT project FROM scoped.closed)",
      )
      .all() as {
      subject: string;
      project: string | null;
      owner: string;
      entry: string;
      source: string;
    }[];
  }
  closedProjects() {
    return this.owner
      ? this.db
          .prepare("SELECT project FROM scoped.closed")
          .all()
          .map((row) => String(row.project))
      : [];
  }
  closeProject(project: string) {
    if (!this.owner) return;
    this.db.prepare("INSERT OR IGNORE INTO scoped.closed VALUES(?)").run(project);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO scoped.revoked SELECT source,0 FROM scoped.project_sources WHERE project=? AND source NOT IN (SELECT source FROM scoped.claims WHERE subject GLOB 'encerramento:*')",
      )
      .run(project);
  }
  hasReferencedSource(source: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM dependencies WHERE parent=? UNION ALL SELECT 1 FROM selection WHERE source=? LIMIT 1",
      )
      .get(source, source);
  }
  scopedAncestors(source: string) {
    if (!this.owner) return [];
    return this.db
      .prepare(`WITH RECURSIVE ancestors(id) AS (
      SELECT parent FROM dependencies WHERE child=? UNION
      SELECT d.parent FROM dependencies d JOIN ancestors a ON d.child=a.id
    ) SELECT DISTINCT c.source FROM ancestors a JOIN scoped.claims c ON c.source=a.id`)
      .all(source)
      .map((row) => String(row.source));
  }
  pendingScrub() {
    this.set("erasureVersion", this.get("erasureVersion", 0) + 1);
    this.set("pendingErase", true);
  }
  revokedParents() {
    if (!this.owner) return [];
    return this.db
      .prepare(
        "SELECT DISTINCT r.source,r.erased FROM scoped.revoked r JOIN dependencies d ON d.parent=r.source JOIN messages m ON m.id=d.child LEFT JOIN blocked b ON b.source=d.child WHERE b.erased IS NULL OR b.erased<r.erased",
      )
      .all() as { source: string; erased: number }[];
  }
  revokeShared(source: string, erase: boolean) {
    if (!this.owner) return;
    this.db
      .prepare(
        "INSERT INTO scoped.revoked VALUES(?,?) ON CONFLICT(source) DO UPDATE SET erased=MAX(erased,excluded.erased)",
      )
      .run(source, Number(erase));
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
  offers(scope: string | undefined, at?: number) {
    const clauses = ["json_extract(e.data,'$.author')='user'", "substr(e.subject,1,7)='oferta-'"];
    const parameters: (string | number)[] = [];
    if (scope) {
      clauses.push("substr(e.subject,instr(e.subject,':')+1)=?");
      parameters.push(scope);
    }
    if (at !== undefined) {
      clauses.push("e.source IN (SELECT id FROM messages WHERE seq<=?)");
      parameters.push(at);
    }
    return this.db
      .prepare("SELECT e.data FROM entries e WHERE " + clauses.join(" AND ") + " LIMIT 2")
      .all(...parameters)
      .map(entry);
  }
  purchaseReceipts(project?: string) {
    return this.db
      .prepare(
        "SELECT e.data FROM entries e JOIN messages m ON e.source=m.id WHERE e.subject GLOB 'recibo-compra:*' AND json_extract(m.data,'$.itemType')='local-purchase-receipt' AND (? IS NULL OR json_extract(e.data,'$.project')=?) ORDER BY e.rowid DESC",
      )
      .all(project ?? null, project ?? null)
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
  addMessage(value: ConversationMessage, indexForOpenBot = true) {
    const result = this.db
      .prepare("INSERT OR IGNORE INTO messages(id,data) VALUES(?,?)")
      .run(value.id, JSON.stringify(value));
    if (result.changes && indexForOpenBot)
      this.db
        .prepare("INSERT INTO history_search(rowid,terms) VALUES(?,?)")
        .run(result.lastInsertRowid, value.id + " " + value.text);
    return !!result.changes;
  }
  addEntry(value: TaskMemoryEntry) {
    if (this.owner) {
      const kind = value.subject.split(":")[0];
      const project =
        value.project ??
        (/^(?:teto|oferta-|signatario)/u.test(kind) ? value.subject.split(":")[1] : undefined) ??
        (value.relatesToOfferId && this.readEntry(value.relatesToOfferId)?.subject.split(":")[1]);
      if (project)
        this.db
          .prepare("INSERT OR IGNORE INTO scoped.project_sources VALUES(?,?)")
          .run(project, value.sourceId);
    }
    if (this.owner && value.scope) {
      const previous = this.db
        .prepare("SELECT source FROM scoped.claims WHERE subject=?")
        .get(value.subject);
      if (previous && previous.source !== value.sourceId)
        this.revokeShared(String(previous.source), false);
      this.db
        .prepare("INSERT OR REPLACE INTO scoped.claims VALUES(?,?,?,?,?)")
        .run(value.subject, value.project ?? null, this.owner.id, value.id, value.sourceId);
    }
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
    if (this.owner)
      this.db.prepare("DELETE FROM scoped.claims WHERE owner=? AND entry=?").run(this.owner.id, id);
    this.db
      .prepare("DELETE FROM claim_search WHERE rowid=(SELECT rowid FROM entries WHERE id=?)")
      .run(id);
    this.db.prepare("DELETE FROM entries WHERE id=?").run(id);
  }
  setDeadline(item: TaskMemoryEntry, until: string | null) {
    this.db
      .prepare("UPDATE entries SET data=? WHERE id=?")
      .run(JSON.stringify({ ...item, retainUntil: until ?? undefined }), item.id);
  }
  updatePurchaseTerms(item: TaskMemoryEntry, authority: NonNullable<TaskMemoryEntry["authority"]>) {
    this.db
      .prepare("UPDATE entries SET data=? WHERE id=?")
      .run(JSON.stringify({ ...item, authority }), item.id);
  }
  expiringPurchases(now: number) {
    return this.db
      .prepare(
        "SELECT data FROM entries WHERE json_extract(data,'$.authority.elapsed') IS NULL AND json_extract(data,'$.authority.expires')<=?",
      )
      .all(now)
      .map(entry);
  }
  nextDeadline() {
    return this.db
      .prepare(
        "SELECT MIN(deadline) AS deadline FROM (SELECT MIN(json_extract(data,'$.retainUntil')) AS deadline FROM entries WHERE json_extract(data,'$.retainUntil') IS NOT NULL UNION ALL SELECT MIN(deadline) FROM strategy_claims WHERE deadline IS NOT NULL UNION ALL SELECT MIN(deadline) FROM source_retention WHERE expired=0)",
      )
      .get()?.deadline as string | null;
  }
  expired(now: string) {
    return this.db
      .prepare("SELECT data FROM entries WHERE json_extract(data,'$.retainUntil')<=?")
      .all(now)
      .map(entry);
  }
  excerpt(source: string) {
    return !!this.db.prepare("SELECT 1 FROM excerpts WHERE source=?").get(source);
  }
  excerptIds() {
    return this.db
      .prepare("SELECT source FROM excerpts")
      .all()
      .map((row) => String(row.source));
  }
  restrictSource(source: string, text: string, indexForOpenBot = true) {
    const original = this.getMessage(source);
    if (!original) return;
    this.db.prepare("INSERT OR IGNORE INTO excerpts VALUES(?)").run(source);
    this.db
      .prepare("UPDATE messages SET data=? WHERE id=?")
      .run(JSON.stringify({ ...original, text }), source);
    const position = this.indexOf(source);
    this.db.prepare("DELETE FROM history_search WHERE rowid=?").run(position);
    if (indexForOpenBot && !this.isBlocked(source))
      this.db
        .prepare("INSERT INTO history_search(rowid,terms) VALUES(?,?)")
        .run(position, source + " " + text);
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
  linkLegacyEchoes(origin: ConversationMessage, literals: Set<string>) {
    const quoted = [...literals].flatMap((text) => {
      const words = text.match(/[\p{L}\p{N}]+/gu);
      return words && text.length >= 4 && text.length <= 4096 ? ['"' + words.join(" ") + '"'] : [];
    });
    if (!quoted.length) return;
    const rows = this.db
      .prepare(
        "SELECT m.data FROM history_search f JOIN messages m ON m.seq=f.rowid WHERE history_search MATCH ? AND m.seq>? AND json_extract(m.data,'$.author') IN ('assistant','agent')",
      )
      .all(quoted.join(" OR "), this.indexOf(origin.id));
    for (const row of rows) {
      const reply = message(row);
      const text = reply.text.toLocaleLowerCase("pt-BR");
      if ([...literals].some((literal) => text.includes(literal.toLocaleLowerCase("pt-BR"))))
        this.depend(origin.id, reply.id);
    }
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
        "SELECT data FROM messages WHERE seq>? AND id!=? AND EXISTS(SELECT 1 FROM history_search WHERE rowid=messages.seq) AND NOT EXISTS(SELECT 1 FROM blocked WHERE source=messages.id) ORDER BY seq DESC LIMIT 12",
      )
      .all(after, current)
      .reverse()
      .map(message);
  }
  *operatorSources(query: string, after: number, current: string) {
    const statement = this.db.prepare(
      "SELECT m.data FROM history_search s JOIN messages m ON m.seq=s.rowid " +
        "WHERE history_search MATCH ? AND m.seq>? AND m.id!=? AND json_extract(m.data,'$.author')='user' " +
        "AND NOT EXISTS (SELECT 1 FROM blocked WHERE source=m.id) ORDER BY m.seq DESC",
    );
    for (const row of statement.iterate(query, after, current)) yield message(row);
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
