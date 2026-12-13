export const REMOVED_SOURCE_TEXT = "[Original text removed by the operator]";
export const memoryKinds = [
  "decision",
  "goal",
  "pending",
  "preference",
  "observation",
  "hypothesis",
] as const;
export type MemoryKind = (typeof memoryKinds)[number];

export interface TaskMemoryEntry {
  id: string;
  subject: string;
  kind: MemoryKind;
  text: string;
  sourceId: string;
  author: "user" | "assistant" | "agent";
  replaces?: string;
  /** Operator disposition for this particular reported offer. */
  relatesToSourceId?: string;
  /** Distinguishes offers reported in the same operator message. */
  relatesToOfferId?: string;
  derivedFrom?: string[];
  previousSourceIds?: string[];
}

export interface TaskMemoryView {
  enabled: boolean;
  entries: TaskMemoryEntry[];
}

export type TaskMemoryChange =
  | { action: "toggle"; enabled: boolean }
  | { action: "forget"; entryId: string; eraseOriginal?: boolean }
  | { action: "correct"; entryId: string; text: string }
  | { action: "add"; kind: MemoryKind; text: string };

export function parseTaskMemoryChange(value: unknown): TaskMemoryChange {
  if (!value || typeof value !== "object" || !("action" in value))
    throw new Error("Invalid memory change.");
  if (value.action === "toggle" && "enabled" in value && typeof value.enabled === "boolean") {
    return { action: "toggle", enabled: value.enabled };
  }
  if (value.action === "forget" && "entryId" in value && typeof value.entryId === "string") {
    return {
      action: "forget",
      entryId: value.entryId,
      eraseOriginal: "eraseOriginal" in value && value.eraseOriginal === true,
    };
  }
  if (
    "text" in value &&
    typeof value.text === "string" &&
    value.text.trim() &&
    value.text.length <= 2000
  ) {
    if (value.action === "correct" && "entryId" in value && typeof value.entryId === "string") {
      return { action: "correct", entryId: value.entryId, text: value.text.trim() };
    }
    if (
      value.action === "add" &&
      "kind" in value &&
      memoryKinds.includes(value.kind as MemoryKind)
    ) {
      return { action: "add", kind: value.kind as MemoryKind, text: value.text.trim() };
    }
  }
  throw new Error("Invalid memory change.");
}
