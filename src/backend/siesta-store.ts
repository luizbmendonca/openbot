import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Entry, SummaryNode } from "../../vendor/siesta/src/types";

// References only. Source bytes live in the authorized host record or the note itself.
export interface BookDependencies {
  entries: number[];
  inputs: [string, string][];
}
export const noteKey = (id: number) => "note/" + id;
export const napKey = (lo: number, hi: number) => "nap/" + lo + "/" + hi;

export function literalNote(entry: Entry, excerpt: string) {
  return !!excerpt && (entry.text === excerpt || entry.text === '"' + excerpt + '"');
}

/** Siesta owns the log and tree format. The host owns isolation, retention and atomic writes. */
export class SiestaStore {
  #db: DatabaseSync | undefined;
  constructor(private readonly profile: string) {}

  get db() {
    if (this.#db) return this.#db;
    mkdirSync(this.profile, { recursive: true, mode: 0o700 });
    const file = join(this.profile, "siesta.sqlite");
    const db = new DatabaseSync(file);
    try {
      chmodSync(file, 0o600);
      db.exec(`PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS siesta_entries(book TEXT, id INTEGER, source TEXT, excerpt TEXT, body TEXT, PRIMARY KEY(book,id));
        CREATE INDEX IF NOT EXISTS siesta_source ON siesta_entries(book,source);
        CREATE TABLE IF NOT EXISTS siesta_nodes(book TEXT, lo INTEGER, hi INTEGER, body TEXT, PRIMARY KEY(book,lo,hi));
        CREATE TABLE IF NOT EXISTS siesta_removed(book TEXT,source TEXT,digest TEXT, PRIMARY KEY(book,source,digest));
        CREATE TABLE IF NOT EXISTS siesta_dependencies(book TEXT, artifact TEXT, data TEXT NOT NULL, PRIMARY KEY(book,artifact));
        CREATE TABLE IF NOT EXISTS siesta_migrations(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS siesta_revision(book TEXT PRIMARY KEY, revision INTEGER NOT NULL);
      `);
      // Earlier pilot builds lacked provenance for free notes and summaries. Keep
      // literal statements and stable IDs; regenerate derived material from valid sources.
      if (!db.prepare("SELECT 1 FROM siesta_migrations WHERE id='derivatives-v1'").get()) {
        db.exec("BEGIN IMMEDIATE");
        try {
          if (!db.prepare("SELECT 1 FROM siesta_migrations WHERE id='derivatives-v1'").get()) {
            for (const row of db.prepare("SELECT book,id,body,excerpt FROM siesta_entries").all()) {
              const old = JSON.parse(String(row.body)) as Entry;
              if (!old.blanked && !literalNote(old, String(row.excerpt)))
                db.prepare("UPDATE siesta_entries SET body=?,excerpt='' WHERE book=? AND id=?").run(
                  JSON.stringify({ ...old, text: "", pins: [], blanked: true }),
                  row.book,
                  row.id,
                );
            }
            db.exec(
              "DELETE FROM siesta_nodes; INSERT INTO siesta_migrations VALUES('derivatives-v1');",
            );
          }
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
      this.#db = db;
      return db;
    } catch (error) {
      db.close();
      throw error;
    }
  }
  close() {
    this.#db?.close();
    this.#db = undefined;
  }

  read(book: string) {
    this.db.exec("BEGIN");
    try {
      const entries = this.db
        .prepare("SELECT excerpt, body FROM siesta_entries WHERE book=? ORDER BY id")
        .all(book);
      const nodes = this.db
        .prepare("SELECT body FROM siesta_nodes WHERE book=? ORDER BY lo,hi")
        .all(book);
      const dependencies = new Map(
        this.db
          .prepare("SELECT artifact,data FROM siesta_dependencies WHERE book=?")
          .all(book)
          .map((row): [string, BookDependencies] => [
            String(row.artifact),
            JSON.parse(String(row.data)),
          ]),
      );
      const snapshot = {
        dependencies,
        revision: this.revision(book),
        entries: entries.map((r) => JSON.parse(String(r.body)) as Entry),
        excerpts: entries.map((r) => String(r.excerpt)),
        nodes: nodes.map((r) => JSON.parse(String(r.body)) as SummaryNode),
      };
      this.db.exec("COMMIT");
      return snapshot;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  revision(book: string) {
    return Number(
      this.db.prepare("SELECT revision FROM siesta_revision WHERE book=?").get(book)?.revision ?? 0,
    );
  }

  edit(book: string, expected: number, update: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (this.revision(book) !== expected)
        throw Error("The book changed. Read the current memory before retrying.");
      update();
      this.db
        .prepare(
          "INSERT INTO siesta_revision VALUES(?,1) ON CONFLICT(book) DO UPDATE SET revision=revision+1",
        )
        .run(book);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  #saveDependencies(book: string, key: string, deps?: BookDependencies) {
    if (deps)
      this.db
        .prepare("INSERT OR REPLACE INTO siesta_dependencies VALUES(?,?,?)")
        .run(book, key, JSON.stringify(deps));
    else
      this.db.prepare("DELETE FROM siesta_dependencies WHERE book=? AND artifact=?").run(book, key);
  }

  putEntry(book: string, entry: Entry, excerpt: string, deps?: BookDependencies) {
    this.#saveDependencies(book, noteKey(entry.id), deps);
    this.db
      .prepare(
        "INSERT INTO siesta_entries VALUES(?,?,?,?,?) ON CONFLICT(book,id) DO UPDATE SET excerpt=excluded.excerpt,body=excluded.body",
      )
      .run(
        book,
        entry.id,
        entry.source.kind === "conversation" ? entry.source.id : "",
        excerpt,
        JSON.stringify(entry),
      );
  }
  putNode(book: string, node: SummaryNode, deps: BookDependencies) {
    this.#saveDependencies(book, napKey(node.lo, node.hi), deps);
    this.db
      .prepare("INSERT INTO siesta_nodes VALUES(?,?,?,?)")
      .run(book, node.lo, node.hi, JSON.stringify(node));
  }
  dropNode(book: string, lo: number, hi: number) {
    this.#saveDependencies(book, napKey(lo, hi));
    this.db.prepare("DELETE FROM siesta_nodes WHERE book=? AND lo=? AND hi=?").run(book, lo, hi);
  }
  removed(book: string, source: string, digest: string) {
    return Boolean(
      this.db
        .prepare("SELECT 1 FROM siesta_removed WHERE book=? AND source=? AND digest=?")
        .get(book, source, digest),
    );
  }
  markRemoved(book: string, source: string, digest: string) {
    this.db.prepare("INSERT OR IGNORE INTO siesta_removed VALUES(?,?,?)").run(book, source, digest);
  }
  clear(book: string) {
    this.db.prepare("DELETE FROM siesta_dependencies WHERE book=?").run(book);
    this.db.prepare("DELETE FROM siesta_removed WHERE book=?").run(book);
    this.db.prepare("DELETE FROM siesta_entries WHERE book=?").run(book);
    this.db.prepare("DELETE FROM siesta_nodes WHERE book=?").run(book);
  }
}
