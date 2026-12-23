import { isRecord } from "../protocol";
import type { MemoryVisibility } from "./events";
import {
  holdsToolName,
  type NativeToolCallItem,
  type NativeToolItem,
  type NativeToolResultItem,
  nativeToolInputText,
} from "./native-tools";

/**
 * Decides how each provider-native tool call and result enters an agent's memory record: as a
 * searchable event, as a trace no memory tool returns, or not at all, because it is one of
 * Bastion's own tools seen a second time through the provider. Bastion's own calls are recorded
 * where Bastion answers them, so the same call told again would be a second copy, and a memory
 * lookup told again would make a search find earlier searches.
 *
 * Codex, Claude and Copilot name every tool exactly and their adapters leave Bastion's own out:
 * their calls are recorded as they arrive. An ACP agent may show a title of its own instead of the
 * tool's name, so its calls are compared with the calls Bastion answered in the same turn, by
 * name, arguments and answer. Either side may arrive first, and what is recorded cannot be taken
 * back, so an ACP call waits for its result, a result for a moment, and neither past the turn.
 *
 * Pure code, no storage: `write` receives what is to be recorded.
 */

/** The providers whose adapters recognise every one of Bastion's own tools by its exact name. */
const NAMING_PROVIDERS = new Set(["codex", "claude", "copilot"]);

/** How long an ACP call or result waits for a Bastion call it may be a copy of. */
export const NATIVE_TOOL_GRACE_MS = 1_000;

/** The turns of an agent that are remembered: what a provider tells late belongs to a recent one. */
const REMEMBERED_TURNS = 4;

/** Below this many letters and digits a text proves nothing by itself: many tools say "done". */
const TELLING_LENGTH = 16;
/** From this many on, a passage of an answer is a copy of it whatever its share of the answer. */
const PASSAGE_LENGTH = 64;
/** The part of an answer looked for to find where a shortened copy starts or ends. */
const ANCHOR_LENGTH = 32;

/** The time and provider of an item when it arrived: it may be recorded a moment later. */
export interface NativeToolStamp {
  at: number;
  provider: string;
}

export interface CapturedNativeTool {
  item: NativeToolItem;
  /** The name of the tool, also for a result that does not say it. */
  name: string;
  visibility: MemoryVisibility;
  turnId: string;
  stamp: NativeToolStamp;
}

export interface BastionToolCall {
  turnId: string;
  callId: string;
  namespace?: string | null;
  tool: string;
  arguments: unknown;
  /** One of the memory tools. */
  memory: boolean;
}

export interface NativeToolCaptureOptions {
  /** Records an event. Must not throw. */
  write: (botId: string, captured: CapturedNativeTool) => void;
  /** Something failed outside a call to this object. Must not throw. */
  failed: (botId: string, error: unknown) => void;
  /** NATIVE_TOOL_GRACE_MS when absent. */
  graceMs?: number;
}

/** A tool call Bastion answers itself. */
interface OwnCall {
  call: BastionToolCall;
  /** When it was made and answered, in the order of what happened in the turn. */
  calledAt: number;
  answeredAt: number;
  answer: string | null;
  /** The answer as `essence` gives it, once needed. */
  essence: string | null;
}

/** A native call and its result, as far as they arrived. */
interface NativeCall {
  name: string;
  input: unknown;
  /** Not recorded yet. */
  call: { item: NativeToolCallItem; stamp: NativeToolStamp } | null;
  result: { item: NativeToolResultItem; stamp: NativeToolStamp } | null;
  callSeen: boolean;
  resultSeen: boolean;
  /** The call was recorded as a searchable event. */
  recorded: boolean;
  /** The call is a memory lookup, or was dropped as a copy: its result is never searchable. */
  copy: "trace" | "drop" | null;
  calledAt: number;
  resultAt: number;
  /** The result's text as `essence` gives it, once needed. */
  essence: string | null;
  waited: boolean;
  timer: NodeJS.Timeout | null;
}

interface Turn {
  id: string;
  /** Native calls wait until it is clear that they are not Bastion's. */
  holds: boolean;
  own: Map<string, OwnCall>;
  native: Map<string, NativeCall>;
  order: number;
}

/** What tells that a native call is one of Bastion's. */
interface Likeness {
  named: boolean;
  sameArguments: boolean;
  /** The native call does not say what the tool was given, so nothing speaks against it. */
  silent: boolean;
}

export class NativeToolCapture {
  readonly #options: NativeToolCaptureOptions;
  readonly #graceMs: number;
  readonly #turns = new Map<string, Map<string, Turn>>();

  constructor(options: NativeToolCaptureOptions) {
    this.#options = options;
    this.#graceMs = options.graceMs ?? NATIVE_TOOL_GRACE_MS;
  }

  /** Native items of a turn, in the order they arrived. An item told again changes nothing. */
  items(
    botId: string,
    turnId: string,
    items: readonly NativeToolItem[],
    stamp: NativeToolStamp,
  ): void {
    if (!items.length) return;
    const turn = this.#turn(botId, turnId, !NAMING_PROVIDERS.has(stamp.provider));
    for (const item of items) {
      const callId = item.type === "toolCall" ? item.id : item.callId;
      let native = turn.native.get(callId);
      if (!native) {
        native = newNativeCall();
        turn.native.set(callId, native);
      }
      if (item.type === "toolCall") {
        if (native.callSeen) continue;
        native.callSeen = true;
        native.calledAt = ++turn.order;
        native.name = item.name;
        native.input = item.input;
        native.call = { item, stamp };
      } else {
        if (native.resultSeen) continue;
        native.resultSeen = true;
        native.resultAt = ++turn.order;
        native.name ||= item.name ?? "";
        native.result = { item, stamp };
      }
      this.#settle(botId, turn, native);
      if (native.call || native.result) this.#wait(botId, turn, native);
    }
  }

  /** The agent called one of Bastion's tools. Call it before that call is recorded. */
  ownCalled(botId: string, call: BastionToolCall): void {
    const turn = this.#turn(botId, call.turnId, null);
    turn.own.set(call.callId, {
      call,
      calledAt: ++turn.order,
      answeredAt: Number.POSITIVE_INFINITY,
      answer: null,
      essence: null,
    });
    // What cannot be this call is recorded before it: in order, and seen by a memory lookup.
    for (const native of turn.native.values()) {
      this.#settle(botId, turn, native, { cleared: true });
    }
  }

  /** What Bastion answered to it, as the agent got it. */
  ownAnswered(botId: string, turnId: string, callId: string, answer: string): void {
    const turn = this.#turns.get(botId)?.get(turnId);
    const own = turn?.own.get(callId);
    if (!turn || !own) return;
    own.answer = answer;
    own.answeredAt = ++turn.order;
    for (const native of turn.native.values()) this.#settle(botId, turn, native);
  }

  /** The turn is over: whatever still waits is decided now, and nothing of the turn waits again. */
  turnEnded(botId: string, turnId: string): void {
    const turn = this.#turns.get(botId)?.get(turnId);
    if (turn) this.#end(botId, turn);
  }

  /** Every turn is over: Bastion is closing its records. */
  endAll(): void {
    for (const [botId, turns] of this.#turns) {
      for (const turn of turns.values()) this.#end(botId, turn);
    }
  }

  /** The agent's record is being removed: what waits for it is lost with it. */
  forget(botId: string): void {
    for (const turn of this.#turns.get(botId)?.values() ?? []) {
      for (const native of turn.native.values()) stopWaiting(native);
    }
    this.#turns.delete(botId);
  }

  /** `holds` null: unknown, because one of Bastion's own calls opened the turn. */
  #turn(botId: string, turnId: string, holds: boolean | null): Turn {
    let turns = this.#turns.get(botId);
    if (!turns) {
      turns = new Map();
      this.#turns.set(botId, turns);
    }
    let turn = turns.get(turnId);
    if (!turn) {
      turn = { id: turnId, holds: holds ?? true, own: new Map(), native: new Map(), order: 0 };
      turns.set(turnId, turn);
      for (const [id, oldest] of turns) {
        if (turns.size <= REMEMBERED_TURNS) break;
        this.#end(botId, oldest);
        turns.delete(id);
      }
    } else if (holds === false) {
      turn.holds = false;
    }
    return turn;
  }

  #end(botId: string, turn: Turn): void {
    turn.holds = false;
    for (const native of turn.native.values()) this.#settle(botId, turn, native);
  }

  #wait(botId: string, turn: Turn, native: NativeCall): void {
    stopWaiting(native);
    native.waited = false;
    native.timer = setTimeout(() => {
      native.timer = null;
      native.waited = true;
      try {
        this.#settle(botId, turn, native);
      } catch (error) {
        this.#options.failed(botId, error);
      }
    }, this.#graceMs);
    native.timer.unref?.();
  }

  /**
   * Records what is decided about a native call and leaves the rest waiting. `cleared`: a call to
   * a Bastion tool just arrived, so what cannot be that call need not wait for another.
   */
  #settle(botId: string, turn: Turn, native: NativeCall, { cleared = false } = {}): void {
    if (!native.call && !native.result) return;
    if (!native.copy && !native.recorded && namesMemory(native)) native.copy = "trace";
    if (native.copy) {
      this.#write(botId, turn, native, native.copy, native.copy);
      return;
    }
    const passed = !turn.holds || native.waited || cleared;
    if (!native.result) {
      // Without its result only the name and the arguments can tell. A naming provider's call is
      // never Bastion's; another's is recorded once it is clear that it is none.
      const alike = this.#alike(turn, native);
      if (alike.length === 0) {
        if (passed && (!turn.holds || !isSilent(native.input))) {
          this.#write(botId, turn, native, "search", "search");
        }
        return;
      }
      if (turn.holds) return;
      const copied = alike.find(
        ({ own, likeness }) =>
          likeness.sameArguments ||
          (likeness.named && likeness.silent) ||
          own.call.callId === native.call?.item.id,
      );
      native.copy = copied ? (copied.own.call.memory ? "trace" : "drop") : null;
      const as = native.copy ?? "search";
      this.#write(botId, turn, native, as, as);
      return;
    }
    for (const own of turn.own.values()) {
      const likeness = likenessOf(native, own);
      if (!isCopy(native, own, likeness)) continue;
      // Another tool returned the same text (a file with it was read): that call did happen.
      const another =
        native.recorded || !(likeness.named || likeness.sameArguments || likeness.silent);
      if (another) {
        this.#write(botId, turn, native, "search", "trace");
      } else {
        native.copy = own.call.memory ? "trace" : "drop";
        this.#write(botId, turn, native, native.copy, native.copy);
      }
      return;
    }
    if (!passed) return;
    const undecided = this.#alike(turn, native).some(({ own }) => own.answer === null);
    // A call that says nothing of what it was given may still be the next one Bastion gets.
    const mayBeNext = cleared && !native.waited && isSilent(native.input);
    if (turn.holds && (undecided || mayBeNext)) return;
    this.#write(botId, turn, native, "search", "search");
  }

  /** Bastion's calls of the turn that the native call may be, by name and arguments. */
  #alike(turn: Turn, native: NativeCall): Array<{ own: OwnCall; likeness: Likeness }> {
    // A naming provider reports nothing before it is certain: see NAMING_PROVIDERS.
    if (native.call && NAMING_PROVIDERS.has(native.call.stamp.provider)) return [];
    const found: Array<{ own: OwnCall; likeness: Likeness }> = [];
    for (const own of turn.own.values()) {
      const likeness = likenessOf(native, own);
      if (likeness.named || likeness.sameArguments || likeness.silent)
        found.push({ own, likeness });
    }
    return found;
  }

  #write(
    botId: string,
    turn: Turn,
    native: NativeCall,
    call: "search" | "trace" | "drop",
    result: "search" | "trace" | "drop",
  ): void {
    stopWaiting(native);
    // Taken first: whatever happens to one, nothing is recorded twice.
    const waiting = [
      { part: native.call, visibility: call },
      { part: native.result, visibility: result },
    ];
    if (native.call && call === "search") native.recorded = true;
    native.call = null;
    native.result = null;
    native.essence = null;
    for (const { part, visibility } of waiting) {
      if (!part || visibility === "drop") continue;
      this.#options.write(botId, {
        item: part.item,
        name: native.name || "tool",
        visibility,
        turnId: turn.id,
        stamp: part.stamp,
      });
    }
  }
}

function newNativeCall(): NativeCall {
  return {
    name: "",
    input: null,
    call: null,
    result: null,
    callSeen: false,
    resultSeen: false,
    recorded: false,
    copy: null,
    calledAt: Number.POSITIVE_INFINITY,
    resultAt: Number.POSITIVE_INFINITY,
    essence: null,
    waited: false,
    timer: null,
  };
}

function stopWaiting(native: NativeCall): void {
  if (native.timer) clearTimeout(native.timer);
  native.timer = null;
}

// --- Likeness ------------------------------------------------------------------------------------

const MEMORY_NAME = /bastion[_-]memory/i;
/** A field of the arguments that is a tool's name, for an agent whose one tool calls the others. */
const TOOL_NAME_FIELD = /^[\w.:/-]{1,120}$/;

/** What the call calls itself: its name, and the tool named in its arguments. */
function namesOf(native: NativeCall): string[] {
  const names = [native.name];
  if (isRecord(native.input)) {
    for (const value of Object.values(native.input)) {
      if (typeof value === "string" && TOOL_NAME_FIELD.test(value)) names.push(value);
    }
  }
  return names;
}

function namesMemory(native: NativeCall): boolean {
  if (MEMORY_NAME.test(native.name)) return true;
  return namesOf(native).some((name) => /(^|[^A-Za-z0-9])bastion_memory(__|\.)\w+$/.test(name));
}

/** The fields the ACP adapter fills when the agent does not say what the tool was given. */
const DESCRIPTION_FIELDS = new Set(["title", "kind", "locations"]);

function isSilent(input: unknown): boolean {
  if (input === null || input === undefined || input === "") return true;
  return isRecord(input) && Object.keys(input).every((key) => DESCRIPTION_FIELDS.has(key));
}

function likenessOf(native: NativeCall, own: OwnCall): Likeness {
  const { namespace, tool } = own.call;
  const names = namespace ? [`${namespace}__${tool}`, `${namespace}.${tool}`] : [tool];
  return {
    named: namesOf(native).some((name) => holdsToolName(name, names)),
    sameArguments: hasArguments(native.input, own.call.arguments),
    silent: isSilent(native.input),
  };
}

/** Whether the native input is these arguments, as they are, as JSON or one level inside. */
function hasArguments(input: unknown, args: unknown): boolean {
  if (!isRecord(args) || Object.keys(args).length === 0) return false;
  const given = parsed(input);
  if (!isRecord(given)) return false;
  return [given, ...Object.values(given).map(parsed)].some(
    (candidate) => isRecord(candidate) && sameFields(candidate, args),
  );
}

const MAX_PARSED_LENGTH = 200_000;

function parsed(value: unknown): unknown {
  if (typeof value !== "string" || value.length > MAX_PARSED_LENGTH || !/^\s*\{/.test(value)) {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function sameFields(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  const said = (record: Record<string, unknown>) =>
    Object.keys(record).filter((key) => record[key] !== undefined && record[key] !== null);
  const keys = said(right);
  return (
    said(left).length === keys.length &&
    keys.every((key) => nativeToolInputText(left[key]) === nativeToolInputText(right[key]))
  );
}

// --- Copies --------------------------------------------------------------------------------------

/** Whether a native result is the answer Bastion gave to this call, shown again by the provider. */
function isCopy(native: NativeCall, own: OwnCall, likeness: Likeness): boolean {
  if (own.answer === null || !native.result) return false;
  if (likeness.named && likeness.sameArguments) return true;
  own.essence ??= essence(own.answer);
  native.essence ??= essence(native.result.item.output);
  const answer = own.essence;
  const output = native.essence;
  if (!answer || !output) return false;
  const evidence = likeness.named || likeness.sameArguments;
  if (output === answer) {
    // A short answer says little: it counts with a sign that it is the same call, or when the
    // native call went on around Bastion's, as the same call does.
    return (
      evidence ||
      answer.length >= TELLING_LENGTH ||
      (likeness.silent && native.calledAt < own.calledAt && native.resultAt > own.answeredAt)
    );
  }
  // The whole answer inside what the agent wraps it in. What a memory lookup gave is never
  // searchable again, however much stands around it.
  if (answer.length >= TELLING_LENGTH && output.includes(answer)) {
    return own.call.memory || answer.length * 2 >= output.length;
  }
  // A part of the answer: the agent shows only some of it.
  if (output.length >= TELLING_LENGTH && answer.includes(output)) {
    if (evidence || output.length * 2 >= answer.length) return true;
    return likeness.silent && output.length >= PASSAGE_LENGTH;
  }
  // The start of the answer, its end or both, beside a note that it was cut short.
  const covered = sharedEnds(output, answer);
  if (covered < PASSAGE_LENGTH) return false;
  return own.call.memory || covered * 2 >= output.length;
}

/** How much of the output is the start and the end of the answer. */
function sharedEnds(output: string, answer: string): number {
  if (answer.length < PASSAGE_LENGTH) return 0;
  let head = 0;
  const start = output.indexOf(answer.slice(0, ANCHOR_LENGTH));
  if (start >= 0) {
    while (head < answer.length && output[start + head] === answer[head]) head += 1;
  }
  let tail = 0;
  const last = output.lastIndexOf(answer.slice(-ANCHOR_LENGTH));
  if (last >= 0) {
    const end = last + ANCHOR_LENGTH;
    const limit = Math.min(answer.length - head, end - (start >= 0 ? start + head : 0));
    while (tail < limit && output[end - 1 - tail] === answer[answer.length - 1 - tail]) tail += 1;
  }
  return head + tail;
}

/**
 * The letters and digits of a text. The same answer comes back wrapped in JSON, once or more, with
 * its quotes and line breaks escaped, or laid out in another way: none of that is compared.
 */
function essence(text: string): string {
  return (
    text
      // First: a pattern that starts with many backslashes would read a long run again and again.
      .replace(/\\{2,}/g, "\\")
      .replace(/\\(?:u([0-9a-fA-F]{4})|[nrtbf])/g, (_escape, code: string | undefined) =>
        code ? String.fromCharCode(Number.parseInt(code, 16)) : "",
      )
      .replace(/[^\p{L}\p{N}]+/gu, "")
  );
}
