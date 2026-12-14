// Instrument only the measurement subprocess. Count logical records crossing SQLite's API and
// changed database pages independently; cached reads and physical SSD traffic are different.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";

const bytes = (v) =>
  Buffer.byteLength(
    JSON.stringify(v, (_, value) => (typeof value === "bigint" ? String(value) : value)) ?? "",
  );
export function watchSql() {
  const counts = {};
  const seen = new Map();
  let phase = null;
  const prepare = DatabaseSync.prototype.prepare;
  DatabaseSync.prototype.prepare = function (sql) {
    const statement = prepare.call(this, sql);
    const path = this.location() ?? ":memory:";
    const domain = /(?:task-memory|siesta)/i.test(path) ? "memory" : "host";
    for (const mode of ["all", "get", "run", "iterate"]) {
      const original = statement[mode].bind(statement);
      statement[mode] = (...args) => {
        const result = original(...args);
        if (!phase) return result;
        const stats = counts[phase][domain];
        stats.statements++;
        if (domain === "memory") {
          const key = phase + "|" + path + "|" + sql;
          const prior = seen.get(key);
          if (prior) prior.calls++;
          else seen.set(key, { phase, db: this, sql, args, calls: 1 });
        }
        if (mode === "run") {
          if (/^(?:INSERT|UPDATE|DELETE|REPLACE)/i.test(sql.trim())) {
            stats.rowsChanged += Number(result.changes);
            stats.boundWriteBytes += bytes(args);
          }
        } else {
          const record = (row) => {
            if (row !== undefined) {
              stats.rowsRead++;
              stats.readBytes += bytes(row);
            }
          };
          if (mode === "all") for (const row of result) record(row);
          if (mode === "get") record(result);
          if (mode === "iterate")
            return (function* () {
              for (const row of result) {
                record(row);
                yield row;
              }
            })();
        }
        return result;
      };
    }
    return statement;
  };
  const blank = () => ({
    statements: 0,
    rowsRead: 0,
    readBytes: 0,
    rowsChanged: 0,
    boundWriteBytes: 0,
  });
  return {
    counts,
    plans() {
      const scans = [];
      for (const { phase, db, sql, args, calls } of seen.values()) {
        let plan;
        try {
          plan = prepare
            .call(db, "EXPLAIN QUERY PLAN " + sql)
            .all(...args)
            .map((row) => row.detail);
        } catch {
          continue;
        }
        if (plan.some((step) => /\bSCAN\b/i.test(step))) scans.push({ phase, sql, calls, plan });
      }
      return scans;
    },
    start(name) {
      counts[name] = { memory: blank(), host: blank() };
      phase = name;
    },
    stop() {
      phase = null;
    },
  };
}

export async function memoryPages(profile) {
  const blocks = {};
  for (const e of await readdir(profile, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    const rel = relative(profile, path);
    if (!/(?:task-memory|siesta)/i.test(rel)) continue;
    const data = await readFile(path);
    const size =
      data.subarray(0, 15).toString("utf8") === "SQLite format 3"
        ? data.readUInt16BE(16) === 1
          ? 65536
          : data.readUInt16BE(16)
        : 4096;
    for (let i = 0; i < data.length; i += size) {
      const page = data.subarray(i, i + size);
      blocks[rel + ":" + i] = {
        hash: createHash("sha256").update(page).digest("hex"),
        bytes: page.length,
      };
    }
  }
  return blocks;
}
export function mutation(before, after) {
  let pages = 0,
    bytesChanged = 0;
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[id]?.hash === after[id]?.hash) continue;
    pages++;
    bytesChanged += Math.max(before[id]?.bytes ?? 0, after[id]?.bytes ?? 0);
  }
  return { pages, bytesChanged };
}
