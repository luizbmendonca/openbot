import { readFileSync, writeFileSync } from "node:fs";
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

/**
 * Damages one page of the index of a closed record's turns: the one where an entry with no turn
 * goes next. A message has no turn when it is recorded, so the record refuses each and still takes
 * what is said in a turn, provided that the page holds no turn that sorts near the ones to come.
 *
 * The bytes of the file are overwritten, which no version of SQLite can refuse.
 */
export function breakMessageIndex(recordPath: string): void {
  const database = new DatabaseSync(recordPath);
  let root: number;
  let withoutTurn: number;
  try {
    database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const index = database.prepare("SELECT rootpage FROM sqlite_schema WHERE name = 'events_turn'");
    root = Number(index.get()?.rootpage);
    const count = database.prepare("SELECT count(*) AS count FROM events WHERE turn_id IS NULL");
    withoutTurn = Number(count.get()?.count);
  } finally {
    database.close();
  }
  const file = readFileSync(recordPath);
  const pageSize = file.readUInt16BE(16);
  /** The leaves under a page, in order. */
  const leaves = (page: number): number[] => {
    const start = (page - 1) * pageSize;
    // Of the SQLite file format: 2 is an inner page of an index, 10 a leaf.
    if (file[start] === 10) return [page];
    if (file[start] !== 2) throw new Error("The index of the turns is not as expected.");
    const cells = Array.from({ length: file.readUInt16BE(start + 3) }, (_, cell) =>
      file.readUInt32BE(start + file.readUInt16BE(start + 12 + 2 * cell)),
    );
    return [...cells, file.readUInt32BE(start + 8)].flatMap(leaves);
  };
  const all = leaves(root);
  if (all.length < 2)
    throw new Error("The index of the turns is a single page: nothing would work.");
  let passed = 0;
  // Between two leaves there is one entry, on the page above them.
  const next = all.find((page) => {
    passed += file.readUInt16BE((page - 1) * pageSize + 3) + 1;
    return passed > withoutTurn;
  });
  if (next === undefined) throw new Error("No page was found for an entry with no turn.");
  file.fill(0xff, (next - 1) * pageSize, next * pageSize);
  writeFileSync(recordPath, file);
}

/**
 * Damages the search index of the jobs of a closed record, and nothing else of it: the events, the
 * notebook and the rows of the jobs stay whole. See `breakSearchIndex` for the flag.
 */
export function breakProcessIndex(recordPath: string): void {
  const options: object = { defensive: false };
  const database = new DatabaseSync(recordPath, options);
  try {
    const damaged = database.prepare("UPDATE processes_fts_data SET block = ? WHERE id = 10");
    const { changes } = damaged.run(Buffer.alloc(64, 0xff));
    if (changes !== 1) throw new Error(`The index of the jobs is as it was: ${changes} changed.`);
  } finally {
    database.close();
  }
}
