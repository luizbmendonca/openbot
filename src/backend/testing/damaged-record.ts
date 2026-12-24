import { DatabaseSync } from "node:sqlite";

/**
 * Damages the search index of a closed record, and nothing else of it.
 *
 * From 24.14 on, Node opens a database with SQLite's defensive flag, and SQLite then refuses a
 * write to the tables of the index itself ("table events_fts_data may not be modified"). The flag
 * is switched off for this one connection. `defensive` is not in the types of the Node that this
 * project builds on, and an older Node ignores it.
 */
export function breakSearchIndex(recordPath: string): void {
  const options: object = { defensive: false };
  const database = new DatabaseSync(recordPath, options);
  try {
    const damaged = database.prepare("UPDATE events_fts_data SET block = ? WHERE id = 10");
    const { changes } = damaged.run(Buffer.alloc(64, 0xff));
    if (changes !== 1) throw new Error(`The search index is as it was: ${changes} rows changed.`);
  } finally {
    database.close();
  }
}
