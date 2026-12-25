import { isRecord } from "../protocol";

/**
 * The event model of an agent's memory record (the "registro"): what is kept for each thing said
 * or done in a conversation, how its identity key is built and who may read it back. Pure code:
 * no storage, no SQL.
 */

export const MEMORY_EVENT_KINDS = [
  "message",
  "answer",
  "tool_call",
  "tool_result",
  "marker",
] as const;
export type MemoryEventKind = (typeof MEMORY_EVENT_KINDS)[number];

/** Who said or did it. A routine, another agent and a research result are never `person`. */
export const MEMORY_ACTORS = [
  "person",
  "agent",
  "tool",
  "bastion",
  "other_agent",
  "routine",
  "research",
] as const;
export type MemoryActor = (typeof MEMORY_ACTORS)[number];

/**
 * Who may read an event back: `search` events are indexed and returned everywhere; `timeline`
 * events show in a timeline and when opened, never in a search; `trace` events are never returned
 * to the agent.
 */
export const MEMORY_VISIBILITIES = ["search", "timeline", "trace"] as const;
export type MemoryVisibility = (typeof MEMORY_VISIBILITIES)[number];

/**
 * How an event reached the record. `recovered`: a tool call or result from before the record
 * existed, taken from the provider's stored session. It is found and opened like any other, and
 * nothing that acts by itself reads it: not the resume notice, upkeep, labels or job memories.
 */
export const MEMORY_ORIGINS = ["live", "import", "sweep", "seed", "recovered"] as const;
export type MemoryOrigin = (typeof MEMORY_ORIGINS)[number];

export const MEMORY_MARKER_TYPES = [
  "compaction",
  "session_started",
  "session_resumed",
  "session_replaced",
  "provider_switch",
  /** Bastion was closed and opened again. */
  "app_restarted",
  /** The provider stopped while a turn of the agent was running. */
  "provider_stopped",
  /** A turn failed or was interrupted, on a provider whose answers cannot tell. */
  "turn_unfinished",
] as const;
export type MemoryMarkerType = (typeof MEMORY_MARKER_TYPES)[number];

/** The values of the `types` filter of the memory tools. */
export const MEMORY_TYPES = ["person", "agent", "tool", "other"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** Small details of an event (sender, routine key, status, `sentAt`, marker numbers), as JSON. */
export type MemoryMeta = Record<string, unknown>;

/**
 * The latest time an event may have, in epoch milliseconds: the last instant a Date can hold. The
 * earliest is 0, the start of 1970.
 */
export const MEMORY_TIME_MAX = 8_640_000_000_000_000;

/** An event to record. */
export interface MemoryEventInput {
  /** Identity: a second event with the same key writes nothing. See the key builders below. */
  key: string;
  /**
   * Epoch milliseconds: the service clock at capture, the original time for an import. Stored as
   * whole milliseconds, from 0 to MEMORY_TIME_MAX: see isMemoryTime.
   */
  at: number;
  kind: MemoryEventKind;
  actor: MemoryActor;
  /** Never `search` for a marker. */
  visibility: MemoryVisibility;
  /** Defaults to `live`. */
  origin?: MemoryOrigin;
  turnId?: string | null;
  callId?: string | null;
  /** The tool's name, for a tool call or result. */
  tool?: string | null;
  /** The provider the agent was on. */
  provider?: string | null;
  /** The full original text (a tool call's arguments as JSON), never Bastion's wrapping. */
  text: string;
  meta?: MemoryMeta | null;
}

/** A recorded event without its text. */
export interface MemoryEventHead {
  /** Increasing and never reused, not gapless. Shown as `#123`; never do arithmetic on it. */
  id: number;
  key: string;
  at: number;
  kind: MemoryEventKind;
  actor: MemoryActor;
  visibility: MemoryVisibility;
  origin: MemoryOrigin;
  turnId: string | null;
  callId: string | null;
  tool: string | null;
  provider: string | null;
  meta: MemoryMeta;
  /** Characters of the full text. */
  length: number;
}

/** A recorded event with its full text. */
export interface MemoryEvent extends MemoryEventHead {
  text: string;
}

/** A recorded event as a memory tool lists it: one line of its text instead of all of it. */
export interface MemoryEntry extends MemoryEventHead {
  excerpt: string;
}

/** Where an event stands in the record's order: by time, then by id. A head is one. */
export interface MemoryPosition {
  at: number;
  id: number;
}

/** A recorded event with the two ends of its text; `length` tells whether that is all of it. */
export interface MemoryEventPart extends MemoryEventHead {
  /** The first characters of the text, as many as were asked for. */
  head: string;
  /** Its last ones. They repeat part of `head` when the text is short. */
  tail: string;
}

/** What `normalizeMemoryEvent` returns: every field present, links as null when absent. */
export interface NormalizedMemoryEvent {
  key: string;
  at: number;
  kind: MemoryEventKind;
  actor: MemoryActor;
  visibility: MemoryVisibility;
  origin: MemoryOrigin;
  turnId: string | null;
  callId: string | null;
  tool: string | null;
  provider: string | null;
  text: string;
  meta: MemoryMeta;
}

// --- Keys ----------------------------------------------------------------------------------------

/** A message (by its delivery id) or an agent answer (by its item id). */
export function messageKey(id: string): string {
  return `msg:${id}`;
}

/** A prompt's question (`q`) or the person's answer to it (`a`). */
export function promptKey(requestId: string | number, part: "q" | "a"): string {
  return `prompt:${requestId}:${part}`;
}

export function toolCallKey(turnId: string, callId: string): string {
  return `tc:${turnId}:${callId}`;
}

export function toolResultKey(turnId: string, callId: string): string {
  return `tr:${turnId}:${callId}`;
}

/** A marker; the discriminator tells two markers of the same type apart (a time, a thread id). */
export function markerKey(type: MemoryMarkerType, discriminator: string | number): string {
  return `mk:${type}:${discriminator}`;
}

// --- Visibility ----------------------------------------------------------------------------------

/**
 * The visibility a new event gets: a marker shows in timelines only, a memory tool's own call and
 * result are a trace, everything else is searchable. A notebook tool's call and result show in
 * timelines only: they repeat what notes say, and a search would return the value of a note that
 * is no longer in force.
 */
export function visibilityFor(
  kind: MemoryEventKind,
  options: { memoryTool?: boolean; notebookTool?: boolean } = {},
): MemoryVisibility {
  if (kind === "marker") return "timeline";
  if (kind !== "tool_call" && kind !== "tool_result") return "search";
  if (options.memoryTool) return "trace";
  return options.notebookTool ? "timeline" : "search";
}

/** Whether a search may return an event of this visibility. */
export function isSearchable(visibility: MemoryVisibility): boolean {
  return visibility === "search";
}

/** Whether a timeline, an opened entry or its neighbours may show an event of this visibility. */
export function isShownToAgent(visibility: MemoryVisibility): boolean {
  return visibility !== "trace";
}

// --- Types filter --------------------------------------------------------------------------------

export interface MemoryTypeRule {
  kinds: readonly MemoryEventKind[];
  /** Absent: any actor. */
  actors?: readonly MemoryActor[];
}

/**
 * What each `types` value selects: `person` what the person said, `agent` what the agent answered,
 * `tool` tool calls and results, `other` what other agents, routines and research sent. A marker
 * has no type: it shows only when no type is asked for.
 */
export const MEMORY_TYPE_RULES: Readonly<Record<MemoryType, MemoryTypeRule>> = {
  person: { kinds: ["message"], actors: ["person"] },
  agent: { kinds: ["answer"] },
  tool: { kinds: ["tool_call", "tool_result"] },
  other: { kinds: ["message"], actors: ["other_agent", "routine", "research"] },
};

/** The `types` value that selects this event, or null when none does. */
export function memoryTypeOf(event: {
  kind: MemoryEventKind;
  actor: MemoryActor;
}): MemoryType | null {
  for (const type of MEMORY_TYPES) {
    const rule = MEMORY_TYPE_RULES[type];
    if (!rule.kinds.includes(event.kind)) continue;
    if (!rule.actors || rule.actors.includes(event.actor)) return type;
  }
  return null;
}

export function isMemoryType(value: unknown): value is MemoryType {
  return typeof value === "string" && (MEMORY_TYPES as readonly string[]).includes(value);
}

// --- Validation ----------------------------------------------------------------------------------

function oneOf<T extends string>(values: readonly T[], value: unknown, label: string): T {
  if (typeof value === "string" && (values as readonly string[]).includes(value)) {
    return value as T;
  }
  throw new TypeError(`Invalid memory event ${label}.`);
}

function optionalText(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new TypeError(`Invalid memory event ${label}.`);
  return value;
}

/**
 * The time as whole milliseconds, or null when a record cannot hold it: anything but a number
 * whose whole part is from 0 to MEMORY_TIME_MAX. A record that took a later time could not be read
 * again: past 2^53 the database hands back a number JavaScript cannot represent.
 */
function wholeTime(value: unknown): number | null {
  if (typeof value !== "number") return null;
  const whole = Math.trunc(value);
  if (!Number.isInteger(whole) || whole < 0 || whole > MEMORY_TIME_MAX) return null;
  // The whole part of -0.5 is -0: stored as 0.
  return whole === 0 ? 0 : whole;
}

/**
 * Whether an event may have this time. One that imports old data makes its times valid before
 * recording them: a batch with one invalid time is refused whole.
 */
export function isMemoryTime(value: unknown): value is number {
  return wholeTime(value) !== null;
}

/**
 * Checks an event before it is recorded and fills what is optional. Throws a TypeError that names
 * the field at fault, never its content.
 */
export function normalizeMemoryEvent(input: MemoryEventInput): NormalizedMemoryEvent {
  if (!isRecord(input)) throw new TypeError("Invalid memory event.");
  if (typeof input.key !== "string" || !input.key) {
    throw new TypeError("Invalid memory event key.");
  }
  const at = wholeTime(input.at);
  if (at === null) throw new TypeError("Invalid memory event time.");
  if (typeof input.text !== "string") throw new TypeError("Invalid memory event text.");
  if (input.meta !== undefined && input.meta !== null && !isRecord(input.meta)) {
    throw new TypeError("Invalid memory event meta.");
  }
  const kind = oneOf(MEMORY_EVENT_KINDS, input.kind, "kind");
  const actor = oneOf(MEMORY_ACTORS, input.actor, "actor");
  const visibility = oneOf(MEMORY_VISIBILITIES, input.visibility, "visibility");
  // A marker is never a search hit: one recorded as searchable would be returned by a search.
  if (kind === "marker" && isSearchable(visibility)) {
    throw new TypeError("Invalid memory event visibility.");
  }
  return {
    key: input.key,
    at,
    kind,
    actor,
    visibility,
    origin: oneOf(MEMORY_ORIGINS, input.origin ?? "live", "origin"),
    turnId: optionalText(input.turnId, "turn id"),
    callId: optionalText(input.callId, "call id"),
    tool: optionalText(input.tool, "tool"),
    provider: optionalText(input.provider, "provider"),
    text: input.text,
    meta: input.meta ?? {},
  };
}
