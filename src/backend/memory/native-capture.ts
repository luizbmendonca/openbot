import { isRecord } from "../protocol";
import type { MemoryVisibility } from "./events";
import { BASTION_MEMORY_NAMESPACE, MEMORY_TOOL_NAMES } from "./memory-tools";
import {
  holdsToolName,
  isAcpTitleToolName,
  type NativeToolCallItem,
  type NativeToolItem,
  type NativeToolResultItem,
  nativeToolInputText,
} from "./native-tools";
import { BASTION_NOTEBOOK_NAMESPACE, NOTEBOOK_TOOL_NAMES } from "./notebook-tools";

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
 * back, so what may be a copy waits: a result for a moment, or until Bastion answered the call it
 * may be a copy of; a call for a moment too, or until its result when it does not say what it was
 * given or resembles a call Bastion got. Nothing waits past the turn, nor beyond WAITING_LENGTH.
 *
 * Losing what a tool returned from search is worse than finding a passage twice: a result is a copy
 * only when at least half of it is Bastion's answer. So two things may stay searchable: a reworked
 * or partial copy of a memory answer that an ACP agent shows under a title of its own, and the
 * call to a memory tool that such an agent tells of more than a moment before Bastion gets it.
 *
 * Pure code, no storage: `write` receives what is to be recorded.
 */

/** The providers whose adapters recognise every one of Bastion's own tools by its exact name. */
export const NAMING_PROVIDERS: ReadonlySet<string> = new Set(["codex", "claude", "copilot"]);

/** How long an ACP call or result waits for a Bastion call it may be a copy of. */
export const NATIVE_TOOL_GRACE_MS = 1_000;

/** The turns of an agent that are remembered: what a provider tells late belongs to a recent one. */
const REMEMBERED_TURNS = 4;

/** Below this many letters and digits a text proves nothing by itself: many tools say "done". */
const TELLING_LENGTH = 16;
/** From this many on, a passage of an answer can be a copy of it whatever its share of the answer. */
const PASSAGE_LENGTH = 64;
/** The part of an answer looked for to find where a shortened copy starts or ends. */
const ANCHOR_LENGTH = 32;

/**
 * An output longer than this many times an answer, and LAYOUT_LENGTH, cannot be half made of it and
 * is not compared: comparing megabytes would hold the app. The letters of an answer take at most
 * six times their length when JSON escapes each one, the most any wrapping seen adds.
 */
const COMPARED_TIMES = 8;
/** What an agent may put around an answer too short to be measured by its own length. */
const LAYOUT_LENGTH = 1_000;
/** Arguments up to this length are kept once their call is recorded, to tell its result by. */
const KEPT_ARGUMENTS_LENGTH = 4_000;
/**
 * How much text of a turn may wait to be told from Bastion's, in characters. A memory answer has
 * 24,000 at most, so this holds every copy worth waiting for; beyond it, what came first is
 * recorded as native.
 */
export const WAITING_LENGTH = 4_000_000;
/** What is longer than this cannot be a copy of a memory answer: see COMPARED_TIMES. */
const LARGEST_COPY_LENGTH = 24_000 * COMPARED_TIMES + LAYOUT_LENGTH;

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
  /** What an ACP agent says the call does (`execute`, `read`), when it says it. */
  kind?: string;
  /** The recorded input is the adapter's description of the call, not the tool's own arguments. */
  described?: true;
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
  /** What the call calls itself: see `titlesOf`. */
  titles: string[];
  /** What the tool was given; null once the comparison is over or when it is too long to keep. */
  input: unknown;
  /** The native call does not say what the tool was given, so nothing speaks against it. */
  silent: boolean;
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
  /** The length of what waits of it, as counted in its turn's `waiting`. */
  waiting: number;
}

interface Turn {
  id: string;
  /** Native calls wait until it is clear that they are not Bastion's. */
  holds: boolean;
  own: Map<string, OwnCall>;
  native: Map<string, NativeCall>;
  order: number;
  /** The length of everything that waits. */
  waiting: number;
}

/** What tells that a native call is one of Bastion's. */
interface Likeness {
  named: boolean;
  sameArguments: boolean;
  /** See NativeCall. */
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
        native.silent = isSilent(item);
        native.titles = titlesOf(item);
        native.call = { item, stamp };
      } else {
        if (native.resultSeen) continue;
        native.resultSeen = true;
        native.resultAt = ++turn.order;
        native.name ||= item.name ?? "";
        if (!native.callSeen) native.titles = [native.name];
        native.result = { item, stamp };
      }
      this.#settle(botId, turn, native);
      if (native.call || native.result) this.#wait(botId, turn, native);
    }
    this.#limitWaiting(botId, turn);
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
      turn = {
        id: turnId,
        holds: holds ?? true,
        own: new Map(),
        native: new Map(),
        order: 0,
        waiting: 0,
      };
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
    turn.waiting -= native.waiting;
    native.waiting =
      lengthWithin(native.call?.item.input, WAITING_LENGTH + 1) +
      (native.result?.item.output.length ?? 0);
    turn.waiting += native.waiting;
  }

  /**
   * Records as native what is too much to wait, the oldest first. What is small enough to be a copy
   * of a memory answer goes on waiting for as long as it is not itself too much.
   */
  #limitWaiting(botId: string, turn: Turn): void {
    while (turn.waiting > WAITING_LENGTH) {
      const waiting = [...turn.native.values()].filter((native) => native.waiting > 0);
      const oldest =
        waiting.find((native) => native.waiting > LARGEST_COPY_LENGTH) ?? waiting.at(0);
      if (!oldest) return;
      this.#write(botId, turn, oldest, "search", "search");
    }
  }

  /**
   * Records what is decided about a native call and leaves the rest waiting. `cleared`: a call to
   * a Bastion tool just arrived, so what cannot be that call need not wait for another.
   */
  #settle(botId: string, turn: Turn, native: NativeCall, { cleared = false } = {}): void {
    if (!native.call && !native.result) return;
    if (!native.copy && !native.recorded) {
      if (namesTool(native, MEMORY_NAME)) native.copy = "trace";
      // Recorded where Bastion answers it, with its arguments and its answer.
      else if (namesTool(native, NOTEBOOK_NAME)) native.copy = "drop";
    }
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
        if (passed && (!turn.holds || !native.silent)) {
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
    const mayBeNext = cleared && !native.waited && native.silent;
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
    turn.waiting -= native.waiting;
    native.waiting = 0;
    // Files are written through arguments: megabytes that the turn need not keep.
    // Accepted limit: without them a short answer told late may be recorded a second time.
    if (
      native.resultSeen ||
      lengthWithin(native.input, KEPT_ARGUMENTS_LENGTH + 1) > KEPT_ARGUMENTS_LENGTH
    ) {
      native.input = null;
    }
    for (const { part, visibility } of waiting) {
      if (!part || visibility === "drop") continue;
      const kind = part.item.type === "toolCall" ? kindOf(part.item) : null;
      this.#options.write(botId, {
        item: part.item,
        name: native.name || "tool",
        visibility,
        turnId: turn.id,
        stamp: part.stamp,
        ...(kind ? { kind } : {}),
        ...(part.item.type === "toolCall" && part.item.inputIsDescription
          ? { described: true }
          : {}),
      });
    }
  }
}

function newNativeCall(): NativeCall {
  return {
    name: "",
    titles: [],
    input: null,
    silent: true,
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
    waiting: 0,
  };
}

function stopWaiting(native: NativeCall): void {
  if (native.timer) clearTimeout(native.timer);
  native.timer = null;
}

/** The length of the texts in a value, counted no further than `limit`. */
function lengthWithin(value: unknown, limit: number): number {
  if (typeof value === "string") return Math.min(value.length, limit);
  if (typeof value !== "object" || value === null) return 1;
  let length = 1;
  for (const [key, held] of Object.entries(value)) {
    if (length >= limit) break;
    length += key.length + lengthWithin(held, limit - length);
  }
  return Math.min(length, limit);
}

// --- Likeness ------------------------------------------------------------------------------------

/**
 * A namespace as a provider writes it: `bastion_memory`, alone, or after `mcp` or the name
 * Bastion's MCP server has in an ACP session. Exactly that as the name of a tool or of its server: before a tool anywhere in the text, alone
 * only where the text starts or as the server's mark. Not a longer name that holds it
 * (`my_bastion_memory`), nor a file or a folder called like it (`bastion_memory.md`), nor a text
 * that only mentions it (`grep -rn bastion_memory src/`).
 */
const namespaceName = (namespace: string, tools: readonly string[]) => {
  const server = String.raw`(?:mcp[_./:]{1,2})?(?:bastion(?:-app(?:-\d+)?)?[_./:]{1,2})?${namespace.replace("_", "[_-]")}`;
  return new RegExp(
    [
      String.raw`(?<![\w./\\-])${server}(?:__\w+|[_.:/-]{1,2}(?:${tools.join("|")}))(?![\w/\\]|\.\w)`,
      String.raw`^[\s@"'\x60(\[]*${server}(?![\w/\\-]|\.\w)`,
      String.raw`\(${server} MCP Server\)\s*$`,
    ].join("|"),
    "i",
  );
};
const MEMORY_NAME = namespaceName(BASTION_MEMORY_NAMESPACE, MEMORY_TOOL_NAMES);
const NOTEBOOK_NAME = namespaceName(BASTION_NOTEBOOK_NAMESPACE, NOTEBOOK_TOOL_NAMES);
/** A field of the arguments that is a tool's name, for an agent whose one tool calls the others. */
const TOOL_NAME_FIELD = /^[\w.:/-]{1,120}$/;

/**
 * What the call calls itself: its name, and the title an ACP agent shows beside it. A title counts
 * only for a call without a kind, also when the adapter gives it as the name; a programmatic name
 * always counts.
 */
function titlesOf(call: NativeToolCallItem): string[] {
  // Only what the adapter wrote of the call: a `title` that a tool was given is an argument.
  const said = call.inputIsDescription && isRecord(call.input) ? call.input : {};
  if (isAcpTitleToolName(call.kind ?? said.kind)) {
    return typeof said.title === "string" ? [call.name, said.title] : [call.name];
  }
  return call.nameIsTitle ? [] : [call.name];
}

/** The kind of a call: beside its input, or in the description the adapter wrote in its place. */
function kindOf(call: NativeToolCallItem): string | null {
  if (typeof call.kind === "string" && call.kind) return call.kind;
  if (!call.inputIsDescription || !isRecord(call.input)) return null;
  return typeof call.input.kind === "string" && call.input.kind ? call.input.kind : null;
}

/** What `titlesOf` gives, and the tool named in its arguments. */
function namesOf(native: NativeCall): string[] {
  const names = [...native.titles];
  if (!native.silent && isRecord(native.input)) {
    for (const value of Object.values(native.input)) {
      if (typeof value === "string" && TOOL_NAME_FIELD.test(value)) names.push(value);
    }
  }
  return names;
}

/** Never the arguments: a call that is given the name reads or looks for something called so. */
function namesTool(native: NativeCall, namespace: RegExp): boolean {
  return native.titles.some((name) => namespace.test(name));
}

/** Whether the call does not say what the tool was given: an empty input, or one the adapter wrote. */
function isSilent({ input, inputIsDescription }: NativeToolCallItem): boolean {
  if (inputIsDescription || input === null || input === undefined || input === "") return true;
  return isRecord(input) && Object.keys(input).length === 0;
}

function likenessOf(native: NativeCall, own: OwnCall): Likeness {
  const { namespace, tool, memory } = own.call;
  const names = namespace ? [`${namespace}__${tool}`, `${namespace}.${tool}`] : [tool];
  const given = memory ? native.titles.filter((name) => MEMORY_NAME.test(name)) : namesOf(native);
  return {
    named: given.some((name) => holdsToolName(name, names)),
    sameArguments: hasArguments(native.input, own.call.arguments),
    silent: native.silent,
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

/**
 * Whether a native result is the answer Bastion gave to this call, shown again by the provider: the
 * same call by its name and arguments, or a result at least half of which is that answer. The same
 * for a memory answer: a file that quotes what a search found is not a copy of the search.
 * Accepted limit: each answer is measured alone, so a result of several joined stays searchable.
 */
function isCopy(native: NativeCall, own: OwnCall, likeness: Likeness): boolean {
  if (own.answer === null || !native.result) return false;
  if (likeness.named && likeness.sameArguments) return true;
  const { output: shown } = native.result.item;
  if (shown.length > own.answer.length * COMPARED_TIMES + LAYOUT_LENGTH) return false;
  own.essence ??= essence(own.answer);
  native.essence ??= essence(shown);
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
  // The whole answer inside what the agent wraps it in.
  if (answer.length >= TELLING_LENGTH && output.includes(answer)) {
    return answer.length * 2 >= output.length;
  }
  // A part of the answer: the agent shows only some of it.
  if (output.length >= TELLING_LENGTH && answer.includes(output)) {
    if (evidence || output.length * 2 >= answer.length) return true;
    return likeness.silent && output.length >= PASSAGE_LENGTH;
  }
  // The start of the answer, its end or both, beside a note that it was cut short.
  const covered = sharedEnds(output, answer);
  return covered >= PASSAGE_LENGTH && covered * 2 >= output.length;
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
 * its quotes and line breaks escaped, as HTML, or laid out in another way: none of that is
 * compared.
 */
function essence(text: string): string {
  return (
    text
      // First: a pattern that starts with many backslashes would read a long run again and again.
      .replace(/\\{2,}/g, "\\")
      .replace(/\\(?:u([0-9a-fA-F]{4})|[nrtbf])/g, (_escape, code: string | undefined) =>
        code ? String.fromCharCode(Number.parseInt(code, 16)) : "",
      )
      // The five basic HTML entities all stand for punctuation, also when escaped again.
      .replace(/&(?:amp;)*(?:amp|lt|gt|quot|apos|#0?39|#x27);/gi, "")
      .replace(/[^\p{L}\p{N}]+/gu, "")
  );
}
