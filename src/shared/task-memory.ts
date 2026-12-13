export const REMOVED_SOURCE_TEXT = "[Original text removed by the operator]";
/** The content of an explicit request to save a statement. This prefix carries no action authority. */
export function rememberedStatement(text: string, sourceId?: string): string | undefined {
  const trimmed = text.trim();
  const label = sourceId === undefined ? "" : `[${sourceId}] `;
  const value = label && trimmed.startsWith(label) ? trimmed.slice(label.length) : trimmed;
  const prefix =
    /^(?:lembre(?:-se)?(?:\s+de)?(?:\s+que)?|guarde(?:\s+que)?|anote(?:\s+que)?|remember(?:\s+that)?)\b/iu.exec(
      value,
    );
  return prefix ? value.slice(prefix[0].length).trimStart() : undefined;
}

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
  authority?: {
    elapsed?: boolean;
    expires?: number;
    inspection?: boolean;
    revoked?: boolean;
    supplier?: string;
    unsupported?: boolean;
  };
  derivedFrom?: string[];
  previousSourceIds?: string[];
  retainUntil?: string;
  /** Original sentence containing this claim. Used for selective source erasure. */
  sourceExcerpt?: string;
  scope?: "project" | "personal";
  project?: string;
}

export interface MemoryStrategyChoice {
  id: string;
  version: string;
  label: string;
  available: boolean;
  reason?: string;
}

export interface ConversationMemoryStrategy {
  selected: string;
  effective: string | null;
  revision: number;
  choices: MemoryStrategyChoice[];
}

export interface TaskMemoryView {
  enabled: boolean;
  entries: TaskMemoryEntry[];
  sharedReferences?: { sourceId: string; text: string; retainUntil?: string }[];
}

export type TaskMemoryChange =
  | { action: "toggle"; enabled: boolean }
  | { action: "consume-purchase"; entryId: string }
  | { action: "forget"; entryId: string; eraseOriginal?: boolean }
  | { action: "source-retention"; sourceId: string; retainUntil: string }
  | { action: "retention"; entryId: string; retainUntil: string | null }
  | { action: "correct"; entryId: string; text: string }
  | { action: "add"; kind: MemoryKind; text: string };

/** An absolute deadline must designate a real calendar day and carry an explicit UTC offset. */
export function parseMemoryInstant(input: string): number | undefined {
  const parts =
    /^(\d{4}-\d{2}-\d{2})t(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/iu.exec(
      input,
    );
  if (!parts) return;
  const midnight = new Date(parts[1] + "T00:00:00Z");
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== parts[1])
    return;
  const time = Date.parse(input);
  return Number.isFinite(time) ? time : undefined;
}

export function retentionDeadline(input: string | null) {
  if (input === null) return null;
  const time = parseMemoryInstant(input);
  if (time === undefined) throw new Error("Invalid retention deadline.");
  return new Date(time).toISOString();
}

export function parseTaskMemoryChange(value: unknown): TaskMemoryChange {
  if (!value || typeof value !== "object" || !("action" in value))
    throw new Error("Invalid memory change.");
  if (
    value.action === "source-retention" &&
    "sourceId" in value &&
    typeof value.sourceId === "string" &&
    value.sourceId.trim() &&
    "retainUntil" in value &&
    typeof value.retainUntil === "string"
  ) {
    const until = retentionDeadline(value.retainUntil);
    if (until) return { action: "source-retention", sourceId: value.sourceId, retainUntil: until };
  }
  if (value.action === "toggle" && "enabled" in value && typeof value.enabled === "boolean") {
    return { action: "toggle", enabled: value.enabled };
  }
  if (
    value.action === "consume-purchase" &&
    "entryId" in value &&
    typeof value.entryId === "string"
  )
    return { action: "consume-purchase", entryId: value.entryId };
  if (
    value.action === "retention" &&
    "entryId" in value &&
    typeof value.entryId === "string" &&
    "retainUntil" in value &&
    (value.retainUntil === null || typeof value.retainUntil === "string")
  ) {
    return {
      action: "retention",
      entryId: value.entryId,
      retainUntil: retentionDeadline(value.retainUntil),
    };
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
