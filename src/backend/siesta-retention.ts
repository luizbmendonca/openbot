import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Entry } from "../../vendor/siesta/src/types";
import type { MemoryWithdrawal } from "./memory-strategies";
import { napKey, noteKey, type SiestaStore } from "./siesta-store";

type BookSnapshot = ReturnType<SiestaStore["read"]>;
export const hash = (x: unknown) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
export const sourceId = (entry: Entry) =>
  entry.source.kind === "conversation" ? entry.source.id : "";

export function purgeDerived(
  store: SiestaStore,
  book: string,
  raw: BookSnapshot,
  affected: Set<number>,
  invalidInput: (id: string, digest: string) => boolean,
) {
  const invalid = (key: string) => {
    const deps = raw.dependencies.get(key);
    return (
      deps &&
      (deps.entries.some((id) => affected.has(id)) ||
        deps.inputs.some(([id, digest]) => invalidInput(id, digest)))
    );
  };
  // Causal edges refer to preceding observations. Entries are ordered by their stable Siesta ID.
  for (const entry of raw.entries) {
    if (entry.blanked || !invalid(noteKey(entry.id))) continue;
    affected.add(entry.id);
    store.putEntry(book, { ...entry, text: "", pins: [], blanked: true }, "");
  }
  for (const n of raw.nodes)
    if (invalid(napKey(n.lo, n.hi)) || [...affected].some((id) => id >= n.lo && id < n.hi))
      store.dropNode(book, n.lo, n.hi);
}

// Retention belongs to the host and stays active when the optional engine is absent.
export function withdrawSiestaSources(store: SiestaStore, profile: string, w: MemoryWithdrawal) {
  if (!existsSync(join(profile, "siesta.sqlite"))) return;
  const raw = store.read(w.conversationId);
  const removed = raw.entries.filter(
    (e, i) =>
      !e.blanked &&
      w.sourceIds.includes(sourceId(e)) &&
      !w.source(sourceId(e))?.includes(raw.excerpts[i] ?? ""),
  );
  const invalidInput = (id: string, digest: string) =>
    w.sourceIds.includes(id) && (w.source(id) === null || hash(w.source(id)) !== digest);
  if (
    w.reason !== "delete" &&
    !removed.length &&
    ![...raw.dependencies.values()].some((dep) =>
      dep.inputs.some(([id, digest]) => invalidInput(id, digest)),
    )
  )
    return;
  store.edit(w.conversationId, raw.revision, () => {
    if (w.reason === "delete") {
      store.clear(w.conversationId);
      return;
    }
    const affected = new Set<number>();
    for (const e of removed) {
      affected.add(e.id);
      // Walk every ancestor, including chains created by an older pilot.
      let parent = e.corrects;
      const seen = new Set<number>([e.id]);
      while (parent !== undefined && !seen.has(parent)) {
        seen.add(parent);
        affected.add(parent);
        parent = raw.entries[parent]?.corrects;
      }
      store.putEntry(w.conversationId, { ...e, text: "", pins: [], blanked: true }, "");
      store.markRemoved(w.conversationId, sourceId(e), hash(raw.excerpts[e.id]));
    }
    purgeDerived(store, w.conversationId, raw, affected, invalidInput);
  });
}
