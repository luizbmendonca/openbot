import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export async function rssTree(root) {
  const { stdout } = await exec("ps", ["-axo", "pid=,ppid=,rss=,comm="], {
    maxBuffer: 16 * 1024 * 1024,
  });
  const rows = stdout.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    return m
      ? [{ pid: Number(m[1]), parent: Number(m[2]), kib: Number(m[3]), command: basename(m[4]) }]
      : [];
  });
  const tree = [],
    ids = new Set([root]);
  for (let i = ids.size; ; i = ids.size) {
    for (const r of rows) if (ids.has(r.parent)) ids.add(r.pid);
    if (i === ids.size) break;
  }
  for (const r of rows) if (ids.has(r.pid)) tree.push(r);
  return {
    time: Date.now(),
    kib: tree.reduce((v, r) => v + r.kib, 0),
    processes: tree.map((r) => ({ nome: r.command, rssKiB: r.kib })),
  };
}
