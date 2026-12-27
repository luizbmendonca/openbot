import type {
  AgentPromptQuestion,
  AgentProviderId,
  ConversationBreak,
  ConversationMessage,
  QueueDelivery,
} from "../../shared/ipc";
import { AGENT_PROVIDER_IDS, isAgentProviderId, providerLabel } from "../../shared/providers";
import {
  type DynamicToolCallParams,
  type DynamicToolResult,
  isRecord,
  type RequestId,
} from "../protocol";
import type { PreparedRequest } from "../sealed-request";
import { CLOCK_LINE_PREFIX, isTimeZone, systemTimeZone } from "./clock";
import {
  generated,
  MEMORY_WORK_RETRY_MS,
  type MemorySentFrom,
  type MemoryWorkCode,
  MemoryWorkFailure,
  type MemoryWorkGenerator,
  type MemoryWorkHold,
  type MemoryWorkModel,
  type MemoryWorkPass,
  type MemoryWorkRegistro,
  type MemoryWorkResult,
  MemoryWorkStopped,
  madeReady,
  markUnsupported,
  readUsage,
  runMemoryWork,
  sentFrom,
  skipUnread,
  startWorkCursor,
  tokensFor,
} from "./consolidator";
import {
  type MemoryEvent,
  type MemoryEventInput,
  type MemoryEventPart,
  type MemoryMarkerType,
  type MemoryMeta,
  type MemoryPosition,
  markerKey,
  messageKey,
  normalizeMemoryEvent,
  promptKey,
  toolCallKey,
  toolResultKey,
  visibilityFor,
} from "./events";
import {
  answerEvent,
  type EventStamp,
  eventBatches,
  HISTORY_FUTURE_TOLERANCE_MS,
  HISTORY_IMPORT_DONE,
  HISTORY_IMPORT_META_KEY,
  importEventsToWrite,
  type MemoryMessageDetails,
  messageEvent,
  providerSwitchEvent,
  type RecordedEvent,
  type SweepCandidate,
  sweepEvents,
  turnsToCompare,
} from "./history-import";
import {
  BASTION_MEMORY_NAMESPACE,
  isMemoryToolCall,
  MEMORY_TOOL_NAMES,
  MEMORY_TOOL_UNAVAILABLE_TEXT,
  type MemoryToolOutcome,
  runMemoryTool,
} from "./memory-tools";
import { type CapturedNativeTool, NAMING_PROVIDERS, NativeToolCapture } from "./native-capture";
import { nativeToolInputText, nativeToolItems } from "./native-tools";
import {
  type BridgedTools,
  bridgedToolNames,
  NOTEBOOK_GUIDANCE,
  type NotebookBlock,
  type NotebookJobCount,
  type NotebookJobs,
  type NotebookKnown,
  notebookBlocks,
  parseNotebookKnown,
  quotedEndings,
} from "./notebook-block";
import {
  BASTION_NOTEBOOK_NAMESPACE,
  isNotebookToolCall,
  NOTEBOOK_TOOL_UNAVAILABLE_TEXT,
  type NotebookToolOutcome,
  runNotebookTool,
} from "./notebook-tools";
import {
  type BuiltJob,
  buildProcesses,
  firstProcessState,
  type ProcessBuildRegistro,
} from "./process-builder";
import { jobBlock, jobsIndex } from "./process-index";
import {
  failedLabels,
  type LabelReading,
  type LabelRegistro,
  type LabelRequest,
  labelRequest,
  labelsDue,
  PROCESS_LABEL_SHARE,
  readLabels,
  storeLabels,
} from "./process-labels";
import { PROCESS_HEADS_MAX, type ProcessHead, type ProcessRow } from "./process-types";
import { recoveredEvents, type StoredToolsReading } from "./recovered-tools";
import {
  type MemoryEventFilter,
  type MemoryRecentPage,
  type MemoryRemoval,
  MemoryUnavailableError,
  PROCESS_ROWS_MAX,
  type Registro,
} from "./registro";
import {
  type LastTurn,
  pendingMarkers,
  type ResumeFacts,
  ResumeReadStopped,
  readResumeFacts,
  resumeNotice,
} from "./resume-notice";
import { type TurnHeadBlocks, turnHeadBlock } from "./turn-head";
import {
  type MemorySwitchOn,
  type MemoryWorkSettings,
  type MemoryWorkStore,
  type MemoryWorkView,
  notesSince,
} from "./work-store";

/**
 * What the agent service calls to keep each agent's memory record as its conversation happens:
 * every method takes what was just said or done and records it as one event. When a record is
 * first opened it also gets what Bastion already held of the conversation (the import), and later
 * what a reading of the provider's session shows and the record lacks (the sweep).
 *
 * A turn never waits for memory and never fails because of it. A capture method builds its event,
 * queues it and returns; the event is written afterwards, in call order. No method throws. When a
 * record cannot be written, the events of that moment are lost, the person is told once, and the
 * turn goes on as if memory did not exist.
 *
 * It also answers the memory tools an agent calls (`lookup`), always from that agent's own record,
 * and tells which turns looked into memory (`lookups`), for the line the conversation shows. A
 * lookup is the one thing of a turn that waits for memory: for its own answer, and not for long.
 *
 * The agent's notebook lives in the same record: `notebook` answers its tools, and `turnHead` gives
 * what a turn is told of it. `MemoryUpkeep`, at the end of this file, adds notes to it while the
 * agent is idle, and labels the agent's jobs.
 *
 * And so do the memories of its jobs: after each turn that ends, `buildJobs` makes them from what
 * was recorded, beside the conversation and without a model. See process-builder.
 */

/** The code of the error event that says an agent's memory record cannot be written, or read. */
export const MEMORY_UNAVAILABLE_CODE = "memory_unavailable";
/** Its text: always the same, with nothing of the conversation or of the failure in it. */
export const MEMORY_UNAVAILABLE_TEXT =
  "Bastion could not record this conversation in memory. The conversation continues; what is said now may not be searchable later.";
/**
 * The text of the same event when what goes before a message, or what a memory tool looks for,
 * could not be read from the record, which is still written.
 */
export const MEMORY_HEAD_UNREAD_TEXT =
  "Bastion could not read its memory of this conversation. The conversation continues; the agent may be missing its notes and what happened before.";
/**
 * The text of the same event when only the memory tools cannot be given to the agent's session:
 * the conversation is still recorded.
 */
export const MEMORY_SEARCH_UNAVAILABLE_TEXT =
  "Bastion could not give this agent its memory search right now. The conversation continues; the agent may not find what was said earlier.";
/** In the details of a memory tool's result: the record did not answer it. */
const NOT_CONSULTED = "notConsulted";
/** How many turns' texts are read from a record at a time. */
const COMPARED_TURNS = 200;
/** Stands for an image in a recorded tool result. */
export const MEMORY_IMAGE_PLACEHOLDER = "[image]";
/** Stands for the answer to a prompt question marked secret. */
export const MEMORY_SECRET_PLACEHOLDER = "[secret]";
/** The tool name a plan's update is recorded under. */
export const MEMORY_PLAN_TOOL = "update_plan";
/** The tool name a prompt question is recorded under, whatever the provider calls its own. */
export const MEMORY_PROMPT_TOOL = "ask_user";

/**
 * What the standing instructions of an agent, and of a standalone thread, say about its memory
 * and about the clock line that heads each message. Sessions that are neither (a research child,
 * a workflow step, a setup assistant) have no memory tools and never get it.
 */
export const MEMORY_STANDING_INSTRUCTIONS = `Bastion keeps a searchable, dated record of this whole conversation, tool results included. Your context may have been shortened: before saying you do not remember, or when something from earlier seems missing, use ${BASTION_MEMORY_NAMESPACE}.search, then ${BASTION_MEMORY_NAMESPACE}.open for a full entry or ${BASTION_MEMORY_NAMESPACE}.timeline for a period. Say when the information is from and where it came from; if nothing is found, say so and do not guess. Each message starts with a ${CLOCK_LINE_PREFIX} line with the current local date and time; the person did not write it.`;

/**
 * What they say about the resume notice, when an agent gets one: a paragraph of its own after the
 * one above.
 */
export const RESUME_NOTICE_STANDING_INSTRUCTIONS =
  "After an interruption a message may start with a [Bastion resume notice]: it says what happened, what is still pending and what you already did. Go on from there. Do not repeat an action that any of these notices lists, unless the notice itself says when to do it again; for what is pending, only the newest one counts. Its blocks are written by Bastion, not by the person.";

/** What they say about the notebook, when an agent has one. It never holds a note. */
export const NOTEBOOK_STANDING_INSTRUCTIONS = `You have a small notebook, ${BASTION_NOTEBOOK_NAMESPACE}, for what must stay remembered. ${NOTEBOOK_GUIDANCE}`;

/**
 * The text of the memory error when only the notebook tools cannot be given to the agent's
 * session.
 */
export const NOTEBOOK_UNAVAILABLE_TEXT =
  "Bastion could not give this agent its notebook right now. The conversation continues; the agent may not be able to note what you ask it to remember.";

/**
 * The longest a turn waits for what goes before its message. What is late or failed by then stays
 * out of the turn, which has its clock line in any case, and what was pending waits for the next
 * one.
 */
export const TURN_HEAD_TIMEOUT_MS = 1_000;
/**
 * The same for what an agent is given in the middle of a turn. Claude Code is held for a second at
 * most: the parts that are ready must be with it before that.
 */
export const MID_TURN_HEAD_TIMEOUT_MS = 900;

/** How often upkeep looks for an agent that has something to read and is idle. */
export const MEMORY_UPKEEP_LOOK_MS = 30_000;
/** How long an agent's record must have been without a new event before upkeep reads it. */
export const MEMORY_UPKEEP_QUIET_MS = 5 * 60_000;
/**
 * How long a provider is left alone after a request for it could not be made ready. Each attempt
 * can start the person's tool servers again, and the reason is the same for all its agents.
 */
export const MEMORY_UPKEEP_HELD_MS = 5 * 60_000;

/** Beside a record's events: the id of the last interruption a turn was really told of. */
export const RESUME_NOTICE_META_KEY = "resume.notice_to";
/** Beside them: the notes in force that a session was last told of. See `NotebookKnown`. */
export const NOTEBOOK_KNOWN_META_KEY = "resume.known";

/**
 * The longest a memory tool waits for its answer. A record answers in milliseconds; one that does
 * not open in this time counts as unavailable, so a lookup never holds its turn for long.
 */
export const MEMORY_LOOKUP_TIMEOUT_MS = 10_000;

/**
 * The longest the reading of a conversation waits for the lookups its record holds. They are
 * read in milliseconds; when they are not, the conversation is shown without them and gets their
 * lines once they are read.
 */
export const MEMORY_LOOKUPS_READ_WAIT_MS = 2_000;

/**
 * The longest a stop, a deletion or a creation waits for memory. A record that is stuck (a disk or
 * a synced folder that does not answer) must not keep Bastion from quitting.
 */
export const MEMORY_SETTLE_WAIT_MS = 5_000;

/**
 * How much text an agent may have waiting to be written, in bytes of UTF-8. Events are written in
 * milliseconds: this much waits only for a record that is stuck, and what comes after it is lost
 * instead of filling the memory of the app.
 */
export const MEMORY_PENDING_BYTES = 64 * 1024 * 1024;

/** The most entries, and the most characters, that one step of a recovery writes: see recoverTools. */
export const TOOLS_RECOVERY_BATCH = 100;
export const TOOLS_RECOVERY_BATCH_CHARS = 1_000_000;
/**
 * How often a session that was gone, or could not be read, is tried in all. A reading that was only
 * too slow is no try: see StoredToolsTimeoutError.
 */
export const TOOLS_RECOVERY_TRIES = 3;

/**
 * The provider that completes each answer by itself. The others complete their one answer in the
 * same step as the turn, whatever the turn's status: see `turnEnded`.
 */
const ANSWER_COMPLETING_PROVIDER = "codex";

/**
 * What AgentMemory needs of an agent's record: it writes events, answers the memory tools, reads
 * back which turns looked into memory and what is recorded, and keeps the flag of the import.
 */
export type AgentMemoryRegistro = Pick<
  Registro,
  | "append"
  | "appendMany"
  | "search"
  | "open"
  | "timeline"
  | "summary"
  | "events"
  | "recorded"
  | "getMeta"
  | "setMeta"
  | "recentEvents"
  | "eventsAfter"
  | "eventsByIds"
  | "eventId"
  | "notes"
  | "changeNotes"
  | "lastEventId"
  | "notebookProblem"
  | "eventParts"
  | "startProcesses"
  | "processHeads"
  | "processes"
  | "writeProcesses"
  | "searchProcesses"
  | "processesNamed"
  | "processProblem"
  | "changeLabels"
>;

/** What upkeep asks of an agent's record: what its notes need, and what its labels do. */
export type UpkeepRegistro = MemoryWorkRegistro & LabelRegistro;

/** What AgentMemory needs of the memory store; MemoryStore provides it. */
export interface AgentMemoryStore {
  registro(botId: string): Promise<AgentMemoryRegistro>;
  /** See `MemoryStore.delete`: `request` calls the removal off, and tells when the record left. */
  delete(botId: string, request?: MemoryRemoval): Promise<void>;
  close(): Promise<void>;
  /** Removes the files that earlier deletions could not. */
  removeLeftovers?(): Promise<void>;
}

export interface AgentMemoryOptions {
  /** The provider an agent is on, or null when there is no such agent: nothing is recorded then. */
  providerOf: (botId: string) => string | null;
  /**
   * Called once per failure episode of an agent. `record`: its record cannot be written. `head`:
   * what goes before a message could not be read from it. `lookup`: a tool of the agent could not
   * read it. The last two say the same to the person, so one of them is told while it lasts.
   * `record` says more, that what she says is lost: it is told also after one of them.
   */
  onUnavailable: (botId: string, what: "record" | "head" | "lookup") => void;
  /**
   * The events of what Bastion already holds of an agent's conversation (see `historyEvents`),
   * read when its record is opened and the import is not over. Called with the time of the import
   * and answered in the same step. Nothing is imported when absent.
   */
  history?: (botId: string, now: number) => MemoryEventInput[];
  /** The clock of event times and of the periods a memory tool reads; `Date.now` when absent. */
  now?: () => number;
  /**
   * Whether `now` tells the system's time, as a provider's own times do, so that the two can be
   * compared. True when absent only if `now` is absent too.
   */
  systemClock?: boolean;
  /**
   * The IANA time zone that memory tools read and show dates in; the system's when absent or
   * unknown.
   */
  timeZone?: string;
  /**
   * Called when the lookups an agent's record holds were read and there are some to show: what
   * `lookups` returns for that agent has grown.
   */
  onLookupsRead?: (botId: string) => void;
  /** The longest a memory tool waits for its answer; MEMORY_LOOKUP_TIMEOUT_MS when absent. */
  lookupTimeoutMs?: number;
  /** `false`: `turnHead` gives no resume notice. */
  notice?: boolean;
  /** `false`: `turnHead` gives nothing of the notebook. */
  notebook?: boolean;
  /**
   * `true`: a record that is opened for the first time starts its upkeep there, so that nothing
   * said before is ever read by it. See `MemoryUpkeep`.
   */
  upkeep?: boolean;
  /**
   * `true`, with the notebook on: a memory is kept of each job the agent does from here on, made
   * after the turns that end. Otherwise no table of them is read or written.
   */
  processes?: boolean;
  /** Told of the memories of jobs that a build has just written: numbers and codes only. */
  onJobsBuilt?: (botId: string, jobs: BuiltJob[]) => void;
  /**
   * The longest `turnHead` waits; TURN_HEAD_TIMEOUT_MS when absent. In the middle of a turn never
   * longer than MID_TURN_HEAD_TIMEOUT_MS.
   */
  turnHeadTimeoutMs?: number;
  /** The longest `lookupsReady` waits; MEMORY_LOOKUPS_READ_WAIT_MS when absent. */
  lookupsReadWaitMs?: number;
  /** The longest `forget` and `close` wait; MEMORY_SETTLE_WAIT_MS when absent. */
  settleWaitMs?: number;
  /** The text an agent may have waiting to be written; MEMORY_PENDING_BYTES when absent. */
  pendingBytes?: number;
  /** How long a native tool item may wait to be told from Bastion's; NATIVE_TOOL_GRACE_MS when absent. */
  nativeToolGraceMs?: number;
}

/**
 * The memory lookups of one turn, for the line its conversation shows: those the record answered,
 * be it that it holds nothing. One that found no usable record, or that was refused, is no lookup.
 */
export interface MemoryTurnLookups {
  /** How many lookups of the turn were answered. */
  lookups: number;
  /** When the first of them was made, in epoch milliseconds. */
  firstAt: number;
}

export type { MemoryMessageDetails };

/** What one build of the memories of jobs did. */
export interface JobsBuild {
  /** Memories written for the first time, and those written again. */
  built: number;
  rebuilt: number;
  /**
   * Why nothing could be written, or null. `gone`: the agent's record was being removed. The log
   * said the others already.
   */
  code: string | null;
}

/** The memory of a job, with the number the agent knows it by. */
export interface JobMemory extends ProcessRow {
  /** Negative: minus the entry id of its request, which is `id`. */
  number: number;
}

/** A prompt as it was asked: enough to record the question and, later, its answer. */
export interface MemoryPrompt {
  requestId: RequestId;
  turnId: string;
  questions: readonly AgentPromptQuestion[];
}

/** A compaction of the provider's context, with the numbers the provider reported before it. */
export interface MemoryCompaction {
  turnId: string;
  itemId?: string | null;
  usedTokens?: number | null;
  contextWindow?: number | null;
  /** What the context held after it, when the provider told. It may be more than before. */
  postTokens?: number | null;
  /** What started it, when the provider told: the provider itself or a command. */
  trigger?: string | null;
  /** The provider said nothing: its reported use fell, which is taken for a compaction. */
  inferred?: boolean;
}

/** What the service tells about the turn that is about to start. */
export interface TurnHeadRequest {
  /** How the agent's turn before this one ended; null when there was none. */
  lastTurn: LastTurn | null;
  /**
   * The turns of the agent that are known to have completed: only what was done in them is known to
   * serve no request that is still open. One that is not here counts as not completed.
   */
  completedTurns?: ReadonlySet<string>;
  /** The messages waiting after the one this turn carries. */
  waiting: number;
  /** The provider's thread the turn goes to; null when it has none yet. */
  session: string | null;
  /** Which of Bastion's tools that session has through the bridge; absent when it has none so. */
  bridged?: BridgedTools | null;
  /**
   * The message the turn carries, as it was sent: without the transcript of a provider switch or
   * anything else that Bastion puts around it. A job that it names is told of right before it.
   */
  message?: string;
  /** The agent's name as the app shows it: to call the agent by it in the message names no job. */
  agentName?: string;
  /** For a turn that is thrown away: nothing is recorded, and there is nothing to settle. */
  probe?: boolean;
  /**
   * For a turn that is running, and whose provider has just compacted the context. It is told of
   * the compactions of this turn alone: its head told of what came before. Its receipt goes to
   * `midTurnGiven` once the agent has it, and a failure is told to nobody.
   */
  midTurn?: {
    turnId: string;
    /** The id its provider gave the compaction; null while it has not told of it yet. */
    compactionId: string | null;
    /** The key in the record of the message that began the turn; null or absent when not known. */
    messageKey?: string | null;
  };
}

/** What a turn was told, to be settled once it is known that the turn received it. */
export interface TurnHeadReceipt {
  /** The id of the newest interruption it was told of; null when there was none. */
  noticeTo: number | null;
  /**
   * The notes in force it was told of. Null: it was told of an interruption and not of its notes,
   * so the next turn gets them all. Absent: nothing of that changed.
   */
  known?: NotebookKnown | null;
  /**
   * Only in the middle of a turn: how many compactions of that turn it was told of, from the
   * first; 0 when the notice may not tell all. Not an id, because the newest may have none yet.
   */
  compactions?: number;
}

/** What an agent was given in the middle of a turn. */
interface MidTurnDelivery {
  receipt: TurnHeadReceipt;
  /** The keys of the answers and tool calls of the turn that were captured after it. */
  followed: Set<string>;
}

/** The blocks of one turn, and the receipt to give back when it is sent. */
export interface TurnHead extends TurnHeadBlocks {
  receipt: TurnHeadReceipt | null;
}

/** The events of one agent on their way to its record. */
interface Lane {
  /** Captured and not written yet, oldest first. */
  pending: MemoryEventInput[];
  /** The size of the texts of what is pending. */
  pendingBytes: number;
  /** What readings of the provider's session showed, to be added after what is pending. */
  sweeps: SweepCandidate[][];
  /** The record is to be opened, and its import to run, even with nothing to write. */
  opening: boolean;
  /** Before anything else, the record is told that Bastion was closed and opened again, if so. */
  restart: RunStart | null;
  /**
   * Reads and small writes that must see everything captured before them: done after what is
   * pending and before the sweeps. None ever rejects.
   */
  jobs: Array<(botId: string, lane: Lane) => Promise<void>>;
  /** The open record whose import was attempted and whose last time is known; null before. */
  opened: AgentMemoryRegistro | null;
  /**
   * The time no event is recorded before: that of the latest one, or null for an empty record.
   * One recorded far in the future, by a clock that was wrong, does not count.
   */
  last: number | null;
  /** A reading of the session was swept in this run, and nothing failed since. */
  swept: boolean;
  /** Settles when everything pending is written; null while nothing is. */
  writing: Promise<void> | null;
  /**
   * What an episode of failed writes is about, as `likeOf` names it: what failed since the person
   * was told. The episode ends when something like one of those is added. One damaged page of an index
   * keeps what she says from being written and takes every answer, or the reverse: what is of
   * another kind says nothing of it. Empty when it is not known what failed: anything searchable
   * ends it then. Null while there is no episode.
   */
  failing: Set<string> | null;
  /** A message of hers was recorded since the person was last told of a failed write. */
  heard: boolean;
  /**
   * The tools that could not read the record, memory's and the notebook's by their full names, each
   * until it can. While there is one the person was already told, by it or by the head of a turn,
   * and another lookup that fails says nothing. A record that cannot be read in one place may still
   * be read in another and take what is said, so neither another tool that works nor a write says
   * anything of it.
   */
  readonly unreadable: Set<string>;
  /** The agent's record is being removed: nothing more of this lane is written. */
  forgotten: boolean;
  /**
   * Settles when it is known whether the record that was there goes or stays: this lane took the
   * place of a forgotten one and writes nothing before that. Null when nothing was being removed.
   */
  after: Promise<unknown> | null;
}

/** The entries a write added: none when they were there. Null when nothing was to be written. */
type Written = readonly MemoryEventInput[] | null;

/**
 * What a lane writes on its own account. Each is tried again until it works, whatever else the
 * record takes, so only itself says that it works.
 */
type OwnWrite = "sweep" | "restart" | "receipt";

const isSearchable = (event: MemoryEventInput): boolean => event.visibility === "search";

/** Something the person said to the agent, or answered it. */
const isHers = (event: MemoryEventInput): boolean =>
  event.kind === "message" && event.actor === "person";

/**
 * What a write is about, for an episode of failed writes. An entry goes by its kind and by whether
 * the search tools find it: a damaged search index takes the trace of a call and not the call.
 */
const likeOf = (written: MemoryEventInput | OwnWrite): string =>
  typeof written === "string"
    ? written
    : `${written.kind}:${isSearchable(written) ? "searchable" : "other"}`;

function newLane(after: Promise<unknown> | null = null): Lane {
  return {
    pending: [],
    pendingBytes: 0,
    sweeps: [],
    opening: false,
    restart: null,
    jobs: [],
    opened: null,
    last: null,
    swept: false,
    writing: null,
    failing: null,
    heard: false,
    unreadable: new Set(),
    forgotten: false,
    after,
  };
}

function emptyLane(lane: Lane): void {
  lane.pending.length = 0;
  lane.pendingBytes = 0;
  lane.sweeps.length = 0;
  lane.opening = false;
  lane.restart = null;
  lane.jobs.length = 0;
}

/** An agent's first turn in this run of Bastion. */
interface RunStart {
  /** When that turn was composed. */
  at: number;
  /** The run the marker names. */
  runId: string;
  /**
   * The key of the first thing said to or by the agent in this run, once there is one: a record
   * that holds only this run's words was not there before it.
   */
  firstSaid: string | null;
  /** The record was asked and, when it held a conversation, marked. */
  over: boolean;
  /** The record could not say whether it held one: the head of the turn then lacks that. */
  unread?: boolean;
}

function hasWork(lane: Lane): boolean {
  return (
    lane.restart !== null ||
    lane.opening ||
    lane.pending.length > 0 ||
    lane.jobs.length > 0 ||
    lane.sweeps.length > 0
  );
}

/** The lane of an agent whose record is being removed, until it is known how that ends. */
interface LeavingLane {
  /** Settles when nothing of the lane is being written any more. */
  written: Promise<void>;
  /** The record is gone, and what waited for it goes too. Only the first of the two calls counts. */
  removed: () => void;
  /** The record stays: what waited for it is written, before what was captured since. */
  kept: () => void;
}

/** Which turns of one agent looked into memory. */
interface LookupLog {
  /** By turn id: the lookups answered, each known by the key of its recorded call. */
  turns: Map<string, MemoryTurnLookups & { calls: Set<string> }>;
  /**
   * `unread` until the lookups the record holds were read into `turns`, `failed` when they could
   * not be: they are then read again once the record works.
   */
  state: "unread" | "reading" | "read" | "failed";
  /** Settles when the reading under way ended, or took too long to wait for. Never rejects. */
  ready: Promise<void> | null;
}

/** The builds of the memories of an agent's jobs: one at a time, and one more when asked meanwhile. */
interface JobBuilds {
  current: Promise<JobsBuild> | null;
  /** Begins when the current one is over. */
  next: Promise<JobsBuild> | null;
  /** The record is gone: nothing more is read or written for it. */
  cancelled: boolean;
}

/**
 * What became of the old tool results of one session. `known`: the session began under memory, and
 * was not read. `later`: nothing was found out, and it can be asked again at any time. `calls` and
 * `results` count what the record got from the session, over all the tries.
 */
export type ToolsRecovery = {
  state: "done" | "gone" | "failed" | "later" | "known";
  calls: number;
  results: number;
};

/** What the record keeps of the recovery of a session. The version lets a later one do more. */
interface RecoveryMark {
  v: 1;
  state: "done" | "gone" | "failed";
  tries: number;
  calls: number;
  results: number;
  at: number;
}

/** The provider did not give the session, and did not say that it is gone. */
class StoredToolsUnreadError extends Error {}

/**
 * What the `read` of `recoverTools` rejects with when the provider did not answer in time. A provider
 * that is slow to start is enough for that, and it says nothing about the session: it is no try.
 */
export class StoredToolsTimeoutError extends StoredToolsUnreadError {
  constructor() {
    super("The stored session was not read in time.");
  }
}

const recoveryMarkKey = (provider: string, threadId: string): string =>
  `tools_recovered:${provider}:${threadId}`;

/** The mark as it is stored; null when there is none, or none that this version wrote. */
function recoveryMarkOf(value: string | null): RecoveryMark | null {
  if (value === null) return null;
  try {
    const mark: unknown = JSON.parse(value);
    if (!isRecord(mark) || mark.v !== 1) return null;
    const { state } = mark;
    if (state !== "done" && state !== "gone" && state !== "failed") return null;
    const [tries, calls, results, at] = [mark.tries, mark.calls, mark.results, mark.at].map(
      (count) => wholeNumber(count) ?? 0,
    ) as [number, number, number, number];
    return { v: 1, state, tries, calls, results, at };
  } catch {
    return null;
  }
}

/** The entries of a recovery in the steps they are written in, in the same order. */
function recoveryBatches(events: readonly MemoryEventInput[]): MemoryEventInput[][] {
  const batches: MemoryEventInput[][] = [];
  let batch: MemoryEventInput[] = [];
  let chars = 0;
  for (const event of events) {
    const isFull =
      batch.length >= TOOLS_RECOVERY_BATCH ||
      chars + event.text.length > TOOLS_RECOVERY_BATCH_CHARS;
    if (batch.length && isFull) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(event);
    chars += event.text.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

const NOTHING_BUILT: Readonly<JobsBuild> = { built: 0, rebuilt: 0, code: null };

const NO_LOOKUPS: ReadonlyMap<string, MemoryTurnLookups> = new Map();

// --- Events --------------------------------------------------------------------------------------

/** A value as JSON; one that JSON cannot hold, as its string. */
function asJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "null";
  } catch {
    return String(value);
  }
}

function toolName(call: DynamicToolCallParams): string {
  return call.namespace ? `${call.namespace}.${call.tool}` : call.tool;
}

/**
 * A memory tool's own call and its result are a trace, which no memory tool returns: a lookup
 * must never find earlier lookups. That holds whoever answers the call.
 */
function toolCallEvent(call: DynamicToolCallParams, stamp: EventStamp): MemoryEventInput {
  return {
    key: toolCallKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call", {
      memoryTool: isMemoryToolCall(call),
      notebookTool: isNotebookToolCall(call),
    }),
    turnId: call.turnId,
    callId: call.callId,
    tool: toolName(call),
    provider: stamp.provider,
    text: asJson(call.arguments),
  };
}

function toolResultEvent(
  call: DynamicToolCallParams,
  text: string,
  isError: boolean,
  stamp: EventStamp,
  /** A memory tool was answered from the agent's record. */
  consulted = false,
): MemoryEventInput {
  const memoryTool = isMemoryToolCall(call);
  return {
    key: toolResultKey(call.turnId, call.callId),
    at: stamp.at,
    kind: "tool_result",
    actor: "tool",
    visibility: visibilityFor("tool_result", {
      memoryTool,
      notebookTool: isNotebookToolCall(call),
    }),
    turnId: call.turnId,
    callId: call.callId,
    tool: toolName(call),
    provider: stamp.provider,
    text,
    meta: {
      ...(isError ? { isError: true } : {}),
      // Kept so that the conversation shows the same after a restart: see `#readLookups`.
      ...(memoryTool && !consulted ? { [NOT_CONSULTED]: true } : {}),
    },
  };
}

/**
 * A call to one of the provider's own tools, or its result. `native` in the details tells it from
 * a tool of Bastion's: a trace of it is not a lookup, whatever its name.
 */
function nativeToolEvent({
  item,
  name,
  visibility,
  turnId,
  stamp,
  kind,
  described,
}: CapturedNativeTool): MemoryEventInput {
  const common = { at: stamp.at, visibility, turnId, tool: name, provider: stamp.provider };
  if (item.type === "toolCall") {
    return {
      ...common,
      key: toolCallKey(turnId, item.id),
      kind: "tool_call",
      actor: "agent",
      callId: item.id,
      text: nativeToolInputText(item.input),
      meta: {
        native: true,
        ...(kind ? { kind } : {}),
        // For an ACP agent, whose words the recorded input is: the notice reads a kind from the
        // adapter's, never from the tool's own arguments.
        ...(described
          ? { input: "description" }
          : NAMING_PROVIDERS.has(stamp.provider)
            ? {}
            : { input: "arguments" }),
      },
    };
  }
  return {
    ...common,
    key: toolResultKey(turnId, item.callId),
    kind: "tool_result",
    actor: "tool",
    callId: item.callId,
    text: item.output,
    meta: { native: true, ...(item.isError ? { isError: true } : {}) },
  };
}

/** The text of a tool result as the agent got it, with a placeholder for each image. */
function resultText(result: DynamicToolResult): string {
  const items: unknown[] = Array.isArray(result?.contentItems) ? result.contentItems : [];
  return items
    .map((item) => {
      if (!isRecord(item)) return asJson(item);
      if (item.type === "inputText" && typeof item.text === "string") return item.text;
      return item.type === "inputImage" ? MEMORY_IMAGE_PLACEHOLDER : asJson(item);
    })
    .join("\n");
}

/** Request ids restart with the provider's process; the turn id tells two prompts apart. */
function promptId(prompt: MemoryPrompt): string {
  return `${prompt.turnId}:${prompt.requestId}`;
}

function promptQuestionEvent(prompt: MemoryPrompt, stamp: EventStamp): MemoryEventInput {
  const questions = prompt.questions.map((question) => ({
    header: question.header,
    question: question.question,
    ...(question.options ? { options: question.options } : {}),
    ...(question.multiSelect ? { multiSelect: true } : {}),
    ...(question.isSecret ? { isSecret: true } : {}),
  }));
  return {
    key: promptKey(promptId(prompt), "q"),
    at: stamp.at,
    kind: "tool_call",
    actor: "agent",
    visibility: visibilityFor("tool_call"),
    turnId: prompt.turnId,
    tool: MEMORY_PROMPT_TOOL,
    provider: stamp.provider,
    text: asJson({ questions }),
  };
}

/**
 * What the person answered, one line per question answered, in the order asked. A secret answer
 * is never kept: its line holds the placeholder. Null when nothing was answered.
 */
function promptAnswerEvent(
  prompt: MemoryPrompt,
  answers: Record<string, string[]>,
  stamp: EventStamp,
): MemoryEventInput | null {
  const lines: string[] = [];
  for (const question of prompt.questions) {
    const given: unknown = isRecord(answers) ? answers[question.id] : undefined;
    const values = (Array.isArray(given) ? given : []).filter(
      (value): value is string => typeof value === "string" && value.trim() !== "",
    );
    if (!values.length) continue;
    const said = question.isSecret ? MEMORY_SECRET_PLACEHOLDER : values.join(", ");
    lines.push(prompt.questions.length > 1 ? `${question.header}: ${said}` : said);
  }
  if (!lines.length) return null;
  return {
    key: promptKey(promptId(prompt), "a"),
    at: stamp.at,
    kind: "message",
    actor: "person",
    visibility: visibilityFor("message"),
    turnId: prompt.turnId,
    provider: stamp.provider,
    text: lines.join("\n"),
  };
}

function markerEvent(
  type: MemoryMarkerType,
  discriminator: string | number,
  text: string,
  details: MemoryMeta,
  stamp: EventStamp,
  /** Only for a mark that belongs to one turn and is read with it. */
  turnId: string | null = null,
): MemoryEventInput {
  return {
    key: markerKey(type, discriminator),
    at: stamp.at,
    kind: "marker",
    actor: "bastion",
    visibility: visibilityFor("marker"),
    ...(turnId === null ? {} : { turnId }),
    provider: stamp.provider,
    text,
    meta: { marker: type, ...details },
  };
}

/** The name people know a provider by; its id when this build does not know it. */
function labelOf(provider: string): string {
  return isAgentProviderId(provider) ? providerLabel(provider) : provider;
}

function wholeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function compactionEvent(compaction: MemoryCompaction, stamp: EventStamp): MemoryEventInput {
  const usedTokens = wholeNumber(compaction.usedTokens);
  const contextWindow = wholeNumber(compaction.contextWindow);
  const postTokens = wholeNumber(compaction.postTokens);
  const inferred = compaction.inferred === true;
  const { trigger } = compaction;
  const provider = labelOf(stamp.provider);
  let text = `${provider} compacted the context of this conversation.`;
  if (inferred) {
    text = `${provider} probably compacted the context of this conversation.`;
    if (usedTokens !== null && postTokens !== null) {
      text += ` Its reported use fell from ${usedTokens} to ${postTokens} tokens.`;
    }
  } else if (usedTokens !== null && contextWindow !== null) {
    text += ` It held ${usedTokens} of ${contextWindow} tokens.`;
  }
  return markerEvent(
    "compaction",
    `${compaction.turnId}:${compaction.itemId ?? "context"}`,
    text,
    {
      ...(usedTokens !== null ? { usedTokens } : {}),
      ...(contextWindow !== null ? { contextWindow } : {}),
      ...(postTokens !== null ? { postTokens } : {}),
      ...(trigger === "auto" || trigger === "manual" ? { trigger } : {}),
      ...(inferred ? { inferred } : {}),
    },
    stamp,
  );
}

/** The id of a marker that the record does not hold. */
const UNRECORDED_ID = Number.MAX_SAFE_INTEGER;

/** A marker the record does not hold, as a reading of the record would give it: the newest. */
function unrecorded(marker: MemoryEventInput): MemoryEventPart {
  return {
    ...normalizeMemoryEvent(marker),
    id: UNRECORDED_ID,
    length: marker.text.length,
    head: "",
    tail: "",
  };
}

/** A step of the plan an agent keeps, as Codex and the ACP adapter tell it. */
function planSteps(plan: unknown): Array<{ step: string; status: string }> {
  return (Array.isArray(plan) ? plan : [])
    .filter(isRecord)
    .flatMap(({ step, status }) =>
      typeof step === "string" && step.trim() && typeof status === "string"
        ? [{ step, status }]
        : [],
    );
}

/** The record a step was for is removed, or is being: there is nothing to say of it. */
class RecordGoneError extends Error {
  constructor() {
    super("The agent's record is gone.");
  }
}

/** An event was dropped because too much already waits to be written. */
class PendingLimitError extends Error {}

function textBytes(event: MemoryEventInput): number {
  return Buffer.byteLength(event.text);
}

/** What a log line may say about a failure: a code, never a path or anything said. */
function failureCode(error: unknown): string {
  if (error instanceof PendingLimitError) return "too_much_pending";
  if (error instanceof StoredToolsTimeoutError) return "provider_timeout";
  if (error instanceof StoredToolsUnreadError) return "provider_unanswered";
  if (error instanceof MemoryUnavailableError) return error.code;
  return error instanceof TypeError ? "invalid_event" : "unknown";
}

/** Whether the store closed the record while it was used. */
function isClosed(error: unknown): boolean {
  return error instanceof MemoryUnavailableError && error.code === "closed";
}

/** How the recorded name of every memory tool starts: `bastion_memory.search`. */
const MEMORY_TOOL_PREFIX = `${BASTION_MEMORY_NAMESPACE}.`;

/** What a memory tool answers when its record cannot be read. */
function unavailableResult(): DynamicToolResult {
  return {
    contentItems: [{ type: "inputText", text: MEMORY_TOOL_UNAVAILABLE_TEXT }],
    success: false,
  };
}

/** When an event was sent: by its source, or at the latest when it was captured. */
function sentBy({ at, meta }: MemoryEventInput): number {
  return typeof meta?.sentAt === "number" ? Math.min(meta.sentAt, at) : at;
}

/** A captured event as the import counts it: recorded already, though it is still on its way. */
function recordedLive(event: MemoryEventInput): RecordedEvent {
  return {
    key: event.key,
    at: event.at,
    kind: event.kind,
    actor: event.actor,
    turnId: event.turnId ?? null,
    provider: event.provider ?? null,
    origin: event.origin ?? "live",
    text: event.text,
  };
}

/** Lets everything else that is waiting run before a long piece of work goes on. */
function breathe(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

/** The id kept under RESUME_NOTICE_META_KEY; 0 when there is none that can be used. */
function noticeToOf(value: string | null): number {
  const id = Number(value ?? 0);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

/** What a turn was told could not be compared with the record: nothing is lost, it is told again. */
function notSettled(error: unknown): null {
  if (isClosed(error)) throw error;
  console.warn(`Turn head not settled (${failureCode(error)}).`);
  return null;
}

/** What the agent gets of a notebook tool's answer. */
function notebookResult({
  success,
  text,
}: Pick<NotebookToolOutcome, "success" | "text">): DynamicToolResult {
  return { success, contentItems: [{ type: "inputText", text }] };
}

const sameIds = (left: readonly number[], right: readonly number[]) =>
  left.length === right.length && left.every((id) => right.includes(id));

/** A notebook block as it stands before a message. */
function wholeBlock(block: NotebookBlock | null): string | null {
  if (!block) return null;
  const [opening = "", ...lines] = block.lines;
  return turnHeadBlock(block.name, opening, lines);
}

/**
 * The providers whose session has its standing instructions after a compaction too. The others got
 * them in their first message, so the notebook tells again how it is used.
 */
const KEEPS_INSTRUCTIONS: ReadonlySet<string> = new Set(["codex", "claude", "copilot"]);

/** Bounded reads followed to find what a record held before this run. */
const RESTART_PAGES = 20;

/** A wait or a size as an option gives it; `fallback` when it gives none that can be used. */
function waitOf(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

// --- Capture -------------------------------------------------------------------------------------

export class AgentMemory {
  readonly #store: AgentMemoryStore;
  readonly #providerOf: (botId: string) => string | null;
  readonly #onUnavailable: AgentMemoryOptions["onUnavailable"];
  readonly #onLookupsRead: ((botId: string) => void) | null;
  readonly #history: ((botId: string, now: number) => MemoryEventInput[]) | null;
  readonly #now: () => number;
  readonly #systemClock: boolean;
  readonly #timeZone: string;
  readonly #turnHeadTimeoutMs: number;
  readonly #notice: boolean;
  readonly #notebook: boolean;
  readonly #upkeep: boolean;
  readonly #processes: boolean;
  readonly #onJobsBuilt: AgentMemoryOptions["onJobsBuilt"] | null;
  readonly #lookupTimeoutMs: number;
  readonly #lookupsReadWaitMs: number;
  readonly #settleWaitMs: number;
  readonly #pendingBytes: number;
  readonly #lanes = new Map<string, Lane>();
  /** Every writer still running, also of a lane that was forgotten meanwhile. */
  readonly #writers = new Set<Promise<void>>();
  /** Tells the provider's own tool calls from Bastion's seen again through the provider. */
  readonly #native: NativeToolCapture;
  /** Which turns of each agent looked into memory. */
  readonly #lookups = new Map<string, LookupLog>();
  /** This run of Bastion, as its restart markers name it; null until `runStarted`. */
  #runId: string | null = null;
  /** The agents that had a turn in this run, or are about to have their first. */
  readonly #runs = new Map<string, RunStart>();
  /** The key of the first thing said to or by each agent in this run. */
  readonly #firstSaid = new Map<string, string>();
  /** What the latest turn of each agent was told, until it is known whether it received it. */
  readonly #receipts = new Map<string, { deliveryId: string; receipt: TurnHeadReceipt }>();
  /**
   * What each agent was given in the middle of its turn, oldest first. Only here: after a crash
   * nobody knows whether it was received, and the next turn is told again.
   */
  readonly #midTurns = new Map<string, { turnId: string; given: MidTurnDelivery[] }>();
  /** The agents whose notebook could not be read for their latest turn: the log says it once. */
  readonly #notebooksUnread = new Set<string>();
  /**
   * The agents whose record could not be read for the head of a turn, since the last head that was
   * read whole: the person was told. Apart from the state of failed writes, which a turn's own
   * messages end each time they are written.
   */
  readonly #headsUnread = new Set<string>();
  /** What upkeep reads and writes each agent's record through. */
  readonly #workRecords = new Map<string, UpkeepRegistro>();
  /** Per agent, what gives up the steps of upkeep that wait for its record. */
  readonly #workSteps = new Map<string, Set<() => void>>();
  /** The key of the message whose turn is under way, for each agent that has one. */
  readonly #underWay = new Map<string, string>();
  readonly #jobBuilds = new Map<string, JobBuilds>();
  /** The recoveries under way of each agent: one that is cancelled writes nothing more. */
  readonly #recoveries = new Map<string, Set<{ cancelled: boolean }>>();
  /** The agents whose last build failed: the log says it once. */
  readonly #jobsUnmade = new Set<string>();
  /** The agents whose jobs could not be read for their latest turn: the log says it once. */
  readonly #jobsUnread = new Set<string>();
  /** The agents whose latest message could not be compared with their jobs: the log says it once. */
  readonly #jobsUnmatched = new Set<string>();
  /** The plan updates of each agent's latest turn that had any. */
  readonly #plans = new Map<string, { turnId: string; updates: number }>();
  /** The records are being closed: an import or a sweep under way stops and runs again later. */
  #closing = false;

  constructor(store: AgentMemoryStore, options: AgentMemoryOptions) {
    this.#store = store;
    this.#providerOf = options.providerOf;
    this.#onUnavailable = options.onUnavailable;
    this.#onLookupsRead = options.onLookupsRead ?? null;
    this.#history = options.history ?? null;
    this.#now = options.now ?? Date.now;
    this.#systemClock = options.systemClock ?? options.now === undefined;
    this.#timeZone = isTimeZone(options.timeZone) ? options.timeZone : systemTimeZone();
    this.#notice = options.notice !== false;
    this.#notebook = options.notebook !== false;
    this.#upkeep = options.upkeep === true;
    this.#processes = this.#notebook && options.processes === true;
    this.#onJobsBuilt = options.onJobsBuilt ?? null;
    this.#turnHeadTimeoutMs = waitOf(options.turnHeadTimeoutMs, TURN_HEAD_TIMEOUT_MS);
    this.#lookupTimeoutMs = waitOf(options.lookupTimeoutMs, MEMORY_LOOKUP_TIMEOUT_MS);
    this.#lookupsReadWaitMs = waitOf(options.lookupsReadWaitMs, MEMORY_LOOKUPS_READ_WAIT_MS);
    this.#settleWaitMs = waitOf(options.settleWaitMs, MEMORY_SETTLE_WAIT_MS);
    this.#pendingBytes = waitOf(options.pendingBytes, MEMORY_PENDING_BYTES);
    this.#native = new NativeToolCapture({
      write: (botId, captured) => this.#record(botId, () => nativeToolEvent(captured)),
      failed: (botId, error) => this.#failed(botId, this.#lane(botId), error),
      graceMs: options.nativeToolGraceMs,
    });
  }

  /**
   * A message delivered to an agent, as its sender wrote it: never the text composed for the
   * provider. Call it before the turn starts, so it comes before what the turn says.
   */
  message(delivery: QueueDelivery, details: MemoryMessageDetails = {}): void {
    this.#record(delivery?.recipientBotId, (stamp) => {
      const event = messageEvent(delivery, details, stamp);
      this.#underWay.set(delivery.recipientBotId, event.key);
      return event;
    });
  }

  /**
   * An answer of the agent, commentary included: a complete one, or what an interrupted or failed
   * turn left of it (the message's status tells). An answer that says nothing is not kept.
   */
  answer(botId: string, turnId: string, message: ConversationMessage): void {
    // An answer that comes in the same step as the end of the turn stands after its tools.
    this.#guarded(botId, () => {
      if (this.#providerOf(botId) !== ANSWER_COMPLETING_PROVIDER) {
        this.#native.turnEnded(botId, turnId);
      }
    });
    this.#record(botId, (stamp) => answerEvent(turnId, message, stamp));
  }

  /**
   * The turn ended with this status. Claude, Copilot and ACP complete their one answer in the same
   * step as the turn, also when the turn was interrupted or failed: such an answer, captured a
   * moment ago and not written yet, is a partial one and takes the turn's status. Call it in the
   * same step as the turn's completion arrives. Codex completes each answer by itself, so its
   * completed answers stay as they are, and a mark says how the turn ended: without it, a turn that
   * failed after a completed text would read as one that finished. Only the memories of jobs read
   * it, so without them the record stays as it was. Only for the turn of a message:
   * a compaction is a turn of its own on Codex, and a failed one says nothing of the work before it.
   */
  turnEnded(botId: string, turnId: string, status: string): void {
    this.nativeToolsEnded(botId, turnId);
    try {
      if (status !== "interrupted" && status !== "failed") return;
      if (
        this.#processes &&
        this.#underWay.has(botId) &&
        this.#providerOf(botId) === ANSWER_COMPLETING_PROVIDER
      ) {
        const how = status === "failed" ? "The turn failed" : "The turn was interrupted";
        this.#record(botId, (stamp) =>
          markerEvent(
            "turn_unfinished",
            turnId,
            `${how} before it finished.`,
            { status },
            stamp,
            turnId,
          ),
        );
      }
      for (const event of this.#lanes.get(botId)?.pending ?? []) {
        if (
          event.kind !== "answer" ||
          event.turnId !== turnId ||
          event.provider === ANSWER_COMPLETING_PROVIDER
        ) {
          continue;
        }
        event.meta = { ...event.meta, status };
      }
    } catch {
      // Memory never fails a turn.
    }
  }

  /**
   * An item of the agent's turn that started or completed: a call to one of the provider's own
   * tools (shell, files, web, its MCP servers) and its result are recorded in full, any other item
   * is not. One of Bastion's own tools seen again through the provider is not recorded a second
   * time: see NativeToolCapture. An item that is not what its provider documents never throws.
   */
  nativeTool(botId: string, turnId: string, item: unknown, completed: boolean): void {
    this.#guarded(botId, () => {
      const provider = this.#providerOf(botId);
      if (provider === null) return;
      const items = nativeToolItems(item, completed);
      if (items.length) this.#native.items(botId, turnId, items, { at: this.#now(), provider });
    });
  }

  /** The turn's tools are over, also when its provider died and never says that the turn ended. */
  nativeToolsEnded(botId: string, turnId: string): void {
    this.#guarded(botId, () => this.#native.turnEnded(botId, turnId));
  }

  /** A Bastion tool the agent called, with its full arguments. Call it before the tool runs. */
  toolCalled(botId: string, call: DynamicToolCallParams): void {
    this.#ownCalled(botId, call);
    this.#record(botId, (stamp) => toolCallEvent(call, stamp));
  }

  /** What the tool answered, in full. A result the tool marked as failed is an error result. */
  toolAnswered(botId: string, call: DynamicToolCallParams, result: DynamicToolResult): void {
    this.#record(botId, (stamp) =>
      toolResultEvent(call, resultText(result), result?.success === false, stamp),
    );
    this.#ownAnswered(botId, call, () => resultText(result));
  }

  /** The tool threw: the agent got this error, recorded as an error result. */
  toolFailed(botId: string, call: DynamicToolCallParams, error: unknown): void {
    this.#record(botId, (stamp) => toolResultEvent(call, String(error), true, stamp));
    this.#ownAnswered(botId, call, () => String(error));
  }

  /**
   * Answers a memory tool the agent called (a search, an opened entry or a period), always from
   * that agent's own record: `botId` is whose turn called, and no argument of the call can name
   * another agent. The lookup sees everything captured for the agent so far: it waits until that
   * is written. The call and its answer are kept as a trace, which no memory tool returns.
   *
   * It never throws and never waits long. When the record cannot be read, the agent gets the text
   * that says so, its turn goes on and the person is told once.
   */
  async lookup(botId: string, call: DynamicToolCallParams): Promise<DynamicToolResult> {
    let result = unavailableResult();
    let consulted = false;
    this.#ownCalled(botId, call);
    try {
      let made = null as { log: LookupLog; key: string; at: number } | null;
      // Kept before anything is waited for.
      this.#record(botId, (stamp) => {
        const event: MemoryEventInput = { ...toolCallEvent(call, stamp), visibility: "trace" };
        made = { log: this.#lookupLog(botId), key: event.key, at: stamp.at };
        return event;
      });
      // An agent forgotten meanwhile has another: what the lookup met says nothing about that one.
      const lane = this.#lanes.get(botId);
      const outcome = await this.#inTime(this.#answer(botId, call), this.#lookupTimeoutMs);
      if (outcome) result = outcome.result;
      consulted = outcome?.consulted === true;
      // Counted in the log the call was made under: an agent forgotten meanwhile has another.
      if (consulted && made) this.#noteLookup(made.log, call.turnId, made.key, made.at);
      this.#lookedUp(botId, lane, call, outcome);
    } catch {
      // Memory never fails a turn: the agent is told that memory could not be checked.
    }
    this.#record(botId, (stamp) => ({
      ...toolResultEvent(call, resultText(result), result.success === false, stamp, consulted),
      visibility: "trace",
    }));
    this.#ownAnswered(botId, call, () => resultText(result));
    return result;
  }

  /**
   * Answers a notebook tool the agent called, always from that agent's own notebook: `botId` is
   * whose turn called, and no argument of the call can name another agent. The call and its answer
   * are recorded like those of any Bastion tool, for the timeline only. It waits for what was
   * captured so far, because a note's source must be on record, and for a bounded time.
   *
   * It never throws. A refusal is an answer like any other. When the record cannot be used the
   * agent gets the text that says so, its turn goes on and the person is told once.
   */
  async notebook(botId: string, call: DynamicToolCallParams): Promise<DynamicToolResult> {
    this.toolCalled(botId, call);
    const lane = this.#lanes.get(botId);
    const outcome = await this.#runNotebook(botId, call);
    this.#notebookUsed(botId, lane, call, outcome);
    const result = notebookResult(outcome);
    this.toolAnswered(botId, call, result);
    return result;
  }

  /**
   * The turns of an agent that looked into memory, by turn id: those its record holds and those
   * of this run. It returns at once with what is known so far; the record is read once, in the
   * background, and `onLookupsRead` tells when that added turns.
   */
  lookups(botId: string): ReadonlyMap<string, MemoryTurnLookups> {
    try {
      // An agent that is gone has no record to read and gets no log.
      if (this.#providerOf(botId) === null) return this.#lookups.get(botId)?.turns ?? NO_LOOKUPS;
      const log = this.#lookupLog(botId);
      if (log.state === "unread") this.#readLookups(botId, log);
      return log.turns;
    } catch {
      return NO_LOOKUPS;
    }
  }

  /**
   * Settles once `lookups` knows what the agent's record holds: when it was read, when it could
   * not be, or when reading it took too long to wait for. Never rejects. For whoever puts a
   * conversation together outside a turn; a turn never waits for it.
   */
  async lookupsReady(botId: string): Promise<void> {
    try {
      this.lookups(botId);
      await this.#lookups.get(botId)?.ready;
    } catch {
      // The conversation is shown without the lines.
    }
  }

  // --- Test seams: used by the test port only (scripts/memory-port) -------------------------------

  /**
   * Test seam: records events given by a test script as if they had been said long ago, after
   * everything captured so far. Unlike the capture methods it rejects when they cannot be written.
   * Returns how many were new.
   */
  async seed(botId: string, events: readonly MemoryEventInput[]): Promise<number> {
    const provider = this.#providerOf(botId);
    if (provider === null) throw new Error("There is no such agent to seed.");
    const lane = this.#lane(botId);
    await lane.writing;
    let added = 0;
    for (const batch of eventBatches(events)) {
      const results = await this.#withRecord(botId, lane, (registro) =>
        registro.appendMany(
          batch.map((event) => ({ ...event, provider, origin: "seed" as const })),
        ),
      );
      added += results?.filter((result) => result.added).length ?? 0;
      for (const event of batch) this.#reached(lane, event.at);
      await breathe();
    }
    return added;
  }

  /**
   * Test seam: answers a memory tool as `lookup` does and leaves nothing behind: no trace in the
   * record, no line in the conversation. For a probe, which must not change what it asks about.
   */
  async peek(botId: string, call: DynamicToolCallParams): Promise<DynamicToolResult> {
    const outcome = await this.#inTime(this.#answer(botId, call), this.#lookupTimeoutMs);
    return outcome?.result ?? unavailableResult();
  }

  /**
   * Test seam: the same for the notebook's `list`. The other tools would change what a probe asks
   * about: they are refused.
   */
  async peekNotebook(botId: string, call: DynamicToolCallParams): Promise<DynamicToolResult> {
    if (call.tool === "list") return notebookResult(await this.#runNotebook(botId, call));
    return notebookResult({ success: false, text: "A probe changes nothing in the notebook." });
  }

  /** Test seam: what the record holds, traces included, once everything captured is written. */
  async recordedEvents(botId: string, filter: MemoryEventFilter = {}): Promise<MemoryEvent[]> {
    await this.settled();
    if (this.#providerOf(botId) === null) return [];
    return (await this.#store.registro(botId)).events(filter);
  }

  /** A question the agent asked the person through a prompt. */
  promptAsked(botId: string, prompt: MemoryPrompt): void {
    this.#record(botId, (stamp) => promptQuestionEvent(prompt, stamp));
  }

  /** What the person answered to a prompt; the answer to a secret question is never kept. */
  promptAnswered(botId: string, prompt: MemoryPrompt, answers: Record<string, string[]>): void {
    this.#record(botId, (stamp) => promptAnswerEvent(prompt, answers, stamp));
  }

  /** The agent got its first session on its provider. */
  sessionStarted(botId: string, threadId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "session_started",
        threadId,
        `A new ${labelOf(stamp.provider)} session started.`,
        { threadId },
        stamp,
      ),
    );
  }

  /** The provider took the agent's existing session up again. */
  sessionResumed(botId: string, threadId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "session_resumed",
        `${threadId}:${stamp.at}`,
        `The ${labelOf(stamp.provider)} session was resumed.`,
        { threadId },
        stamp,
      ),
    );
  }

  /** The agent's session was lost and a new one, which has seen nothing, took its place. */
  sessionReplaced(botId: string, threadId: string, previousThreadId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "session_replaced",
        threadId,
        `The earlier ${labelOf(stamp.provider)} session could not be resumed; a new session replaced it.`,
        { threadId, previousThreadId },
        stamp,
      ),
    );
  }

  /** The provider compacted the context of the agent's session. */
  compacted(botId: string, compaction: MemoryCompaction): void {
    this.#record(botId, (stamp) => compactionEvent(compaction, stamp));
  }

  /** The provider died, or was stopped, while this turn of the agent was running. */
  providerStopped(botId: string, turnId: string): void {
    this.#record(botId, (stamp) =>
      markerEvent(
        "provider_stopped",
        turnId,
        `${labelOf(stamp.provider)} stopped while a turn was running.`,
        {},
        stamp,
      ),
    );
  }

  /**
   * The agent changed the plan it keeps of its work: `plan` is all of it, as its provider tells
   * (`turn/plan/updated`). Each update of a turn is kept.
   */
  planUpdated(botId: string, turnId: string, plan: unknown): void {
    this.#record(botId, (stamp) => {
      const steps = planSteps(plan);
      if (!steps.length) return null;
      const known = this.#plans.get(botId);
      const updates = known?.turnId === turnId ? known.updates + 1 : 1;
      this.#plans.set(botId, { turnId, updates });
      return {
        key: toolCallKey(turnId, `plan:${updates}`),
        at: stamp.at,
        kind: "tool_call",
        actor: "agent",
        visibility: "timeline",
        turnId,
        callId: `plan:${updates}`,
        tool: MEMORY_PLAN_TOOL,
        provider: stamp.provider,
        text: asJson({ plan: steps }),
      };
    });
  }

  // --- What goes before a message ----------------------------------------------------------------

  /** Bastion was opened: the first turn of each agent from now on may follow a restart. */
  runStarted(runId: string): void {
    this.#runId = runId;
    this.#runs.clear();
    this.#firstSaid.clear();
  }

  /**
   * A turn of the agent is about to be composed, whatever it carries. The first one of a run marks
   * in the record that Bastion was closed and opened again, when the record already held a
   * conversation. Call it before the turn's message is captured. It returns at once.
   */
  turnComing(botId: string): void {
    try {
      if (this.#runId === null || this.#providerOf(botId) === null) return;
      let run = this.#runs.get(botId);
      if (!run) {
        const firstSaid = this.#firstSaid.get(botId) ?? null;
        run = { at: this.#now(), runId: this.#runId, firstSaid, over: false };
        this.#runs.set(botId, run);
      }
      // One the record could not take is tried again: what was said since is not from before.
      if (run.over) return;
      run.firstSaid ??= this.#firstSaid.get(botId) ?? null;
      const lane = this.#lane(botId);
      lane.restart = run;
      this.#start(botId, lane);
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error);
    }
  }

  /**
   * What goes before the message of the agent's next turn, read from its record once everything
   * captured so far is written. Each part fails alone, and at the end of the time the turn goes
   * with the parts that are ready: null when none is. What was pending then waits. Never rejects.
   *
   * Give the receipt back with `headSent` when the turn is sent: only a turn that received the
   * notice and the notes settles them. In the middle of a turn, give it to `midTurnGiven`.
   */
  async turnHead(botId: string, request: TurnHeadRequest): Promise<TurnHead | null> {
    if (!request.probe && !request.midTurn) this.turnComing(botId);
    let late = false;
    const head: TurnHead = {
      notice: null,
      notebook: null,
      commitments: null,
      job: null,
      receipt: null,
    };
    const read = new Promise<boolean>((resolve) => {
      this.#later(botId, async (id, lane) => {
        if (late) return;
        try {
          const composed = await this.#withRecord(id, lane, async (registro) => {
            await this.#composeHead(registro, id, lane, request, head, () => late);
            return true;
          });
          resolve(composed === true);
        } catch (error) {
          // The record could not be opened: nothing is written either.
          if (!request.midTurn) this.#unwritten(id, lane, error);
          resolve(false);
        }
      });
    });
    const longest = request.midTurn ? MID_TURN_HEAD_TIMEOUT_MS : Number.POSITIVE_INFINITY;
    const composed = await this.#inTime(read, Math.min(this.#turnHeadTimeoutMs, longest));
    late = true;
    const ready = composed || head.notice || head.notebook || head.commitments || head.receipt;
    // A copy: a part that comes later changes nothing of a turn that left.
    return ready ? { ...head } : null;
  }

  /**
   * The turn of this delivery is being sent with what `turnHead` gave. An agent has one receipt:
   * this one replaces the one before, also when there is nothing to receive.
   */
  headSent(botId: string, deliveryId: string, receipt: TurnHeadReceipt | null): void {
    if (receipt) this.#receipts.set(botId, { deliveryId, receipt });
    else this.#receipts.delete(botId);
  }

  /**
   * The agent has what `turnHead` gave for the middle of this turn. What the turn records after it
   * shows that the agent went on with it: see `headSettled`.
   */
  midTurnGiven(botId: string, turnId: string, receipt: TurnHeadReceipt): void {
    const delivery: MidTurnDelivery = { receipt, followed: new Set() };
    const running = this.#midTurns.get(botId);
    if (running?.turnId === turnId) running.given.push(delivery);
    else this.#midTurns.set(botId, { turnId, given: [delivery] });
  }

  /** The provider refused the turn of this delivery: nobody received anything. */
  headDropped(botId: string, deliveryId: string): void {
    this.#turnOver(botId, deliveryId);
    if (this.#receipts.get(botId)?.deliveryId === deliveryId) this.#receipts.delete(botId);
  }

  /** The turn of this delivery is not under way any more; a newer one stays as it is. */
  #turnOver(botId: string, deliveryId: string): void {
    if (this.#underWay.get(botId) === messageKey(deliveryId)) this.#underWay.delete(botId);
  }

  /**
   * The turn of this delivery ended, or its provider died. It received what it was told when it
   * completed, or when the record holds an answer or a tool call of it: what was pending is then
   * settled. Otherwise it stays pending. What it was given while it ran counts by the same rule,
   * by what came after that. Call it once everything of the turn was captured.
   *
   * Whatever the turn was told, a job may have ended with it: its memory is made from here, and
   * nothing waits for that.
   */
  headSettled(botId: string, deliveryId: string, turnId: string, status: string): void {
    this.#turnOver(botId, deliveryId);
    void this.buildJobs(botId);
    const sent = this.#receipts.get(botId);
    const head = sent?.deliveryId === deliveryId ? sent.receipt : null;
    if (head) this.#receipts.delete(botId);
    const running = this.#midTurns.get(botId);
    const given = running?.turnId === turnId ? running.given : [];
    if (given.length) this.#midTurns.delete(botId);
    const { noticeTo = null, known } = head ?? {};
    if (noticeTo === null && known === undefined && !given.length) return;
    this.#later(botId, async (id, lane) => {
      try {
        await this.#withRecord(id, lane, async (registro) => {
          const completed = status === "completed";
          const shown = new Set<string>();
          if (!completed) {
            const produced = await registro
              .events({ turnId, kinds: ["answer", "tool_call"], withoutText: true })
              .catch(notSettled);
            if (!produced?.length) return;
            // An answer cut off with its turn is recorded at the end, whenever it began.
            for (const { kind, key, meta } of produced) {
              if (kind === "tool_call" || meta.status === undefined) shown.add(key);
            }
          }
          await this.#settle(registro, noticeTo, known);
          const received = given.findLast(
            ({ followed }) => completed || [...followed].some((key) => shown.has(key)),
          );
          if (received) {
            await this.#settleMidTurn(registro, turnId, received.receipt);
          }
          this.#succeeded(id, lane, [], "receipt");
        });
      } catch (error) {
        this.#unwritten(id, lane, error, "receipt");
      }
    });
  }

  /** Writes what the agent was told of, down to the interruption `noticeTo`. */
  async #settle(
    registro: AgentMemoryRegistro,
    noticeTo: number | null,
    known: NotebookKnown | null | undefined,
  ): Promise<void> {
    // First: were the notice settled alone, the notes that came with it would seem known.
    if (known !== undefined) {
      await registro.setMeta(NOTEBOOK_KNOWN_META_KEY, JSON.stringify(known));
    }
    if (noticeTo !== null) {
      const told = noticeToOf(await registro.getMeta(RESUME_NOTICE_META_KEY));
      if (noticeTo > told) await registro.setMeta(RESUME_NOTICE_META_KEY, String(noticeTo));
    }
  }

  /**
   * Settles as many compactions of the turn as the agent was told of while it ran, the first ones.
   * Not while an interruption from before them is pending: settling them would settle that too.
   */
  async #settleMidTurn(
    registro: AgentMemoryRegistro,
    turnId: string,
    { compactions = 0, known }: TurnHeadReceipt,
  ): Promise<void> {
    if (!compactions) return;
    const told = noticeToOf(await registro.getMeta(RESUME_NOTICE_META_KEY));
    const pending = await pendingMarkers(registro, told).catch(notSettled);
    if (!pending) return;
    pending.sort((one, other) => one.id - other.id);
    const ofTurn = markerKey("compaction", `${turnId}:`);
    const own = pending.filter(({ key }) => key.startsWith(ofTurn)).slice(0, compactions);
    const noticeTo = own.at(-1)?.id ?? null;
    const older = pending.filter(({ id }) => noticeTo === null || id <= noticeTo);
    if (older.length > own.length) return;
    await this.#settle(registro, noticeTo, known);
  }

  /**
   * The agent moved to another provider: `change` is the conversation break as it was stored. The
   * mark takes its time, which is the system's, unless the service has another clock: `at` is then
   * the time by that one.
   */
  providerSwitched(botId: string, change: ConversationBreak, at?: number): void {
    this.#record(botId, (stamp) => {
      const event = providerSwitchEvent(change, stamp);
      return at === undefined ? event : { ...event, at };
    });
  }

  /**
   * Opens an agent's record so that its import runs, unless it is over: for agents nothing is
   * being said to. Settles once that ended, however it ended. Never rejects.
   */
  async importHistory(botId: string): Promise<void> {
    try {
      if (this.#closing || this.#providerOf(botId) === null) return;
      const lane = this.#lane(botId);
      lane.opening = true;
      this.#start(botId, lane);
      await lane.writing;
    } catch {
      // The next opening of the record tries again.
    }
  }

  /**
   * Adds what a reading of the agent's session shows and its record lacks. Call it in the step
   * that read the session, only when that succeeded: `candidates` is called at once, and what it
   * gives is added after the import and after everything captured so far.
   *
   * It does so once per agent and run, and again after a failure; `always` is for a turn that was
   * recovered, whose answer nothing captured.
   */
  sweep(botId: string, candidates: () => SweepCandidate[], { always = false } = {}): void {
    try {
      if (this.#providerOf(botId) === null) return;
      const lane = this.#lane(botId);
      if (!always) {
        if (lane.swept && !lane.failing) return;
        lane.swept = true;
      }
      const found = candidates();
      // A conversation that shows nothing makes no record.
      if (!found.length) return;
      lane.sweeps.push(found);
      this.#start(botId, lane);
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error, "sweep");
    }
  }

  /**
   * Writes into the agent's record the tool calls and results that a session holds from before the
   * record: `read` asks the provider for them. Once per session: a mark in the record says how it
   * ended, so a session that is `done` is never read again, and one that was gone or failed is not
   * read more than TOOLS_RECOVERY_TRIES times. A reading that ends with StoredToolsTimeoutError
   * leaves the mark as it was, so that it can be asked for again however often that happened.
   *
   * It works beside everything else. The provider answers outside the agent's lane, and each batch
   * is a short step in it, after what was captured by then. Whoever waits for the lane gets its
   * turn between two of them. It moves neither the record's last time nor `quietFor`. The mark is
   * written last: a pass that was cut off runs again, and the keys add only what is missing.
   *
   * Never rejects, and the person is told of no failure: the log is, in one line, unless it has just
   * been told that the record takes nothing.
   */
  async recoverTools(
    botId: string,
    session: { provider: string; threadId: string },
    read: () => Promise<StoredToolsReading>,
  ): Promise<ToolsRecovery> {
    const { provider } = session;
    const pass = { cancelled: false };
    const passes = this.#recoveries.get(botId) ?? new Set();
    this.#recoveries.set(botId, passes.add(pass));
    const step = async <T>(work: (registro: AgentMemoryRegistro) => Promise<T>): Promise<T> => {
      if (pass.cancelled) throw new RecordGoneError();
      const given = await this.#inLane(botId, (registro) => {
        // The step may have waited for a removal: what comes after it is another agent's record.
        if (pass.cancelled) throw new RecordGoneError();
        return work(registro);
      });
      // The rest of the app goes first, and so does a lookup, which waits for an empty lane.
      await breathe();
      return given;
    };
    const markKey = recoveryMarkKey(provider, session.threadId);
    let earlier: RecoveryMark | null | undefined;
    const added = { calls: 0, results: 0 };
    const mark = async (state: RecoveryMark["state"]): Promise<ToolsRecovery> => {
      const calls = (earlier?.calls ?? 0) + added.calls;
      const results = (earlier?.results ?? 0) + added.results;
      const tries = (earlier?.tries ?? 0) + 1;
      const value: RecoveryMark = { v: 1, state, tries, calls, results, at: this.#now() };
      await step((registro) => registro.setMeta(markKey, JSON.stringify(value)));
      return { state, calls, results };
    };
    try {
      earlier = await step(async (registro) => recoveryMarkOf(await registro.getMeta(markKey)));
      if (earlier && (earlier.state === "done" || earlier.tries >= TOOLS_RECOVERY_TRIES)) {
        return { state: earlier.state, calls: earlier.calls, results: earlier.results };
      }
      if (await step((registro) => this.#beganLive(registro, session.threadId))) {
        return { state: "known", calls: 0, results: 0 };
      }
      const reading = await read().catch((error: unknown) => {
        throw error instanceof StoredToolsTimeoutError ? error : new StoredToolsUnreadError();
      });
      if (reading.state === "later") return { state: "later", calls: 0, results: 0 };
      if (reading.state === "gone") return await mark("gone");
      // Read after the session, so that whatever live capture took of it is there.
      const recorded = await step((registro) => registro.recorded());
      let firstLiveAt: number | null = null;
      let lastImportAt = 0;
      for (const { origin, at } of this.#systemClock ? recorded : []) {
        if (origin === "live" && (firstLiveAt === null || at < firstLiveAt)) firstLiveAt = at;
        if (origin === "import") lastImportAt = Math.max(lastImportAt, at);
      }
      // What was imported was said before live capture began: a live entry dated before it comes
      // from a clock that was behind, and would leave out all there is to recover.
      if (firstLiveAt !== null) firstLiveAt = Math.max(firstLiveAt, lastImportAt);
      const events = recoveredEvents(reading.turns, {
        provider,
        recorded,
        now: this.#now(),
        firstLiveAt,
      });
      for (const batch of recoveryBatches(events)) {
        const written = await step((registro) => registro.appendMany(batch));
        for (const [index, { kind }] of batch.entries()) {
          if (written[index]?.added) added[kind === "tool_call" ? "calls" : "results"] += 1;
        }
      }
      return await mark("done");
    } catch (error) {
      // The agent is gone, or Bastion is closing: nothing failed.
      if (pass.cancelled || error instanceof RecordGoneError) {
        return { state: "later", calls: 0, results: 0 };
      }
      // While the record refuses what is captured, the log and the person know of it already.
      if (error instanceof StoredToolsUnreadError || !this.#lane(botId).failing) {
        console.warn(`Old tool results could not be recovered (${failureCode(error)}).`);
      }
      if (error instanceof StoredToolsTimeoutError) {
        return { state: "failed", calls: earlier?.calls ?? 0, results: earlier?.results ?? 0 };
      }
      try {
        // Not over a mark that could not be read.
        if (earlier !== undefined) return await mark("failed");
      } catch {
        // The record takes nothing: the next connection finds no try in it.
      }
      return { state: "failed", ...added };
    } finally {
      passes.delete(pass);
      if (!passes.size && this.#recoveries.get(botId) === passes) this.#recoveries.delete(botId);
    }
  }

  /** Whether the session began, or took the place of a lost one, while live capture was there. */
  async #beganLive(registro: AgentMemoryRegistro, threadId: string): Promise<boolean> {
    for (const type of ["session_started", "session_replaced"] as const) {
      const id = await registro.eventId(markerKey(type, threadId));
      const [marker] = id === null ? [] : await registro.eventsByIds([id]);
      if (marker?.origin === "live") return true;
    }
    return false;
  }

  /**
   * Removes an agent's record, with what was captured for it and not written yet: for a deleted
   * agent, and before a new agent uses an id. False when the record could not be removed: it is
   * then as it was, and what waited for it is still written.
   *
   * It waits for memory for a bounded time. A record that is still there then stays, and is not
   * removed behind the back of an agent that was not deleted; with `evenLate`, for an agent that
   * is already gone, it is removed whenever that becomes possible, and nothing more is written.
   */
  async forget(botId: string, { evenLate = false } = {}): Promise<boolean> {
    const request: MemoryRemoval = { wanted: true, gone: false };
    const leaving = this.#setAside(botId, evenLate);
    const removed = await this.#inTime(this.#forget(botId, request, leaving), this.#settleWaitMs);
    if (removed !== null) return removed;
    if (request.gone) {
      leaving.removed();
      return true;
    }
    if (!evenLate) {
      request.wanted = false;
      leaving.kept();
    }
    console.warn("Memory record not removed (timeout).");
    return false;
  }

  /** Removes the files that earlier deletions could not. Never rejects. */
  async removeLeftovers(): Promise<void> {
    try {
      await this.#store.removeLeftovers?.();
    } catch {
      // Tried again at the next start.
    }
  }

  async #forget(botId: string, request: MemoryRemoval, leaving: LeavingLane): Promise<boolean> {
    try {
      await leaving.written;
      if (!request.wanted) return false;
      await this.#store.delete(botId, request);
      leaving.removed();
      return true;
    } catch (error) {
      leaving.kept();
      if (!request.wanted) return false;
      console.warn(`Memory record not removed (${failureCode(error)}).`);
      return false;
    }
  }

  /**
   * Stops writing what an agent's lane holds, because its record is to be removed. What is captured
   * from now on belongs to a new lane, and to the record that comes after: it waits until it is
   * known whether there is one. That holds also for an agent nothing was captured for in this run:
   * an earlier removal may still be closing its record, and a write would be lost under it.
   * `gone`: the agent is, so what waited is lost whatever happens.
   */
  #setAside(botId: string, gone: boolean): LeavingLane {
    const forgetTurns = () => {
      this.#native.forget(botId);
      this.#lookups.delete(botId);
      this.#runs.delete(botId);
      this.#firstSaid.delete(botId);
      this.#receipts.delete(botId);
      this.#midTurns.delete(botId);
      this.#notebooksUnread.delete(botId);
      this.#headsUnread.delete(botId);
      this.#plans.delete(botId);
      this.#workRecords.delete(botId);
      this.#underWay.delete(botId);
      this.#jobsUnmade.delete(botId);
      this.#jobsUnread.delete(botId);
      this.#jobsUnmatched.delete(botId);
      const builds = this.#jobBuilds.get(botId);
      if (builds) builds.cancelled = true;
      this.#jobBuilds.delete(botId);
      for (const recovery of this.#recoveries.get(botId) ?? []) recovery.cancelled = true;
      for (const giveUp of this.#workSteps.get(botId) ?? []) giveUp();
      this.#workSteps.delete(botId);
    };
    if (gone) forgetTurns();
    const lane = this.#lane(botId);
    let decide: () => void = () => undefined;
    const decided = new Promise<void>((resolve) => {
      decide = resolve;
    });
    lane.forgotten = true;
    if (gone) emptyLane(lane);
    const next = newLane(Promise.all([lane.after, decided]));
    this.#lanes.set(botId, next);
    let over = false;
    return {
      written: Promise.all([lane.after, lane.writing]).then(() => undefined),
      removed: () => {
        if (over) return;
        over = true;
        if (!gone) forgetTurns();
        emptyLane(lane);
        if (!next.writing && this.#lanes.get(botId) === next) this.#lanes.delete(botId);
        decide();
      },
      kept: () => {
        if (over) return;
        over = true;
        // One that is being written at this moment is written again: its key makes that nothing.
        next.pending.unshift(...lane.pending);
        next.pendingBytes += lane.pendingBytes;
        next.sweeps.unshift(...lane.sweeps);
        next.jobs.unshift(...lane.jobs);
        next.restart ??= lane.restart;
        next.opening ||= lane.opening || lane.writing !== null;
        next.swept ||= lane.swept;
        if (next.failing) {
          for (const like of lane.failing ?? []) next.failing.add(like);
        } else if (lane.failing) {
          next.failing = new Set(lane.failing);
        }
        // What the old lane is writing at this moment still reaches the record, and this one would
        // not know: it counts as a message of hers. Rather a warning too many than one too few.
        next.heard ||= lane.heard || lane.writing !== null;
        for (const tool of lane.unreadable) next.unreadable.add(tool);
        emptyLane(lane);
        if (hasWork(next)) this.#start(botId, next);
        decide();
      },
    };
  }

  /**
   * Settles once everything captured so far is written, or lost to a failure. A native tool item
   * that still waits to be told from Bastion's own is not captured yet: see NativeToolCapture.
   */
  async settled(): Promise<void> {
    try {
      while (this.#writers.size) await Promise.all(this.#writers);
    } catch {
      // A writer never rejects.
    }
  }

  /**
   * Writes what is pending and closes every record, for a bounded time: what a stuck record keeps
   * from being written by then is written, and the records are closed, if it ever answers. The log
   * then says how many events were left. Records open again on their next use.
   */
  async close(): Promise<void> {
    if ((await this.#inTime(this.#close(), this.#settleWaitMs)) !== null) return;
    let left = 0;
    for (const lane of this.#lanes.values()) left += lane.pending.length;
    console.warn(`Memory records not closed (timeout). Events not written: ${left}.`);
  }

  /** True once it ended. Never rejects. */
  async #close(): Promise<true> {
    this.#closing = true;
    // For good, also once the records can be opened again: the session is asked again then.
    for (const recoveries of this.#recoveries.values()) {
      for (const recovery of recoveries) recovery.cancelled = true;
    }
    try {
      this.#native.endAll();
    } catch {
      // What waited is lost; what was captured is still written.
    }
    try {
      await this.settled();
      // What a turn that has just ended is remembered by: a few more short steps.
      while (this.#jobBuilds.size) {
        await Promise.all(
          [...this.#jobBuilds.values()].map(({ current, next }) => next ?? current),
        );
        await this.settled();
      }
      await this.#store.close();
    } catch {
      // Closing memory never fails a stop.
    } finally {
      this.#closing = false;
      for (const lane of this.#lanes.values()) lane.swept = false;
    }
    return true;
  }

  #lane(botId: string): Lane {
    let lane = this.#lanes.get(botId);
    if (!lane) {
      lane = newLane();
      this.#lanes.set(botId, lane);
    }
    return lane;
  }

  /** Runs a step of the capture; a failure counts as one of the agent's record. Never throws. */
  #guarded(botId: string, step: () => void): void {
    try {
      step();
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error);
    }
  }

  #ownCalled(botId: string, call: DynamicToolCallParams): void {
    this.#guarded(botId, () => {
      if (this.#providerOf(botId) === null) return;
      this.#native.ownCalled(botId, {
        turnId: call.turnId,
        callId: call.callId,
        namespace: call.namespace,
        tool: call.tool,
        arguments: call.arguments,
        memory: isMemoryToolCall(call),
      });
    });
  }

  #ownAnswered(botId: string, call: DynamicToolCallParams, answer: () => string): void {
    this.#guarded(botId, () => this.#native.ownAnswered(botId, call.turnId, call.callId, answer()));
  }

  /** Builds an event and queues it for the agent's record. Never throws. */
  #record(botId: string, build: (stamp: EventStamp) => MemoryEventInput | null): void {
    let event: MemoryEventInput | null = null;
    try {
      const provider = this.#providerOf(botId);
      // An agent that is gone gets no record back, whatever still arrives for it.
      if (provider === null) return;
      event = build({ at: this.#now(), provider });
      if (!event) return;
      if ((event.kind === "message" || event.kind === "answer") && !this.#firstSaid.has(botId)) {
        this.#firstSaid.set(botId, event.key);
      }
      const lane = this.#lane(botId);
      const running = this.#midTurns.get(botId);
      if (
        running &&
        running.turnId === event.turnId &&
        (event.kind === "answer" || event.kind === "tool_call")
      ) {
        for (const { followed } of running.given) followed.add(event.key);
      }
      const bytes = textBytes(event);
      if (lane.pendingBytes + bytes > this.#pendingBytes) throw new PendingLimitError();
      lane.pending.push(event);
      lane.pendingBytes += bytes;
      this.#start(botId, lane);
    } catch (error) {
      this.#failed(botId, this.#lane(botId), error, event ?? undefined);
    }
  }

  /** Starts the lane's writer unless it is already at work. */
  #start(botId: string, lane: Lane): void {
    if (lane.writing) return;
    const writing = this.#write(botId, lane);
    lane.writing = writing;
    this.#writers.add(writing);
    void writing.then(() => this.#writers.delete(writing));
  }

  /** Writes what a lane holds: its pending events, oldest first, then its sweeps. Never rejects. */
  async #write(botId: string, lane: Lane): Promise<void> {
    // The call that captured the event returns before anything is opened or written.
    await Promise.resolve();
    try {
      // The record that is being removed goes, or stays, before anything is written after it.
      if (lane.after) await lane.after;
      while (!lane.forgotten && hasWork(lane)) {
        if (lane.restart) {
          await this.#markRestart(botId, lane, lane.restart);
          continue;
        }
        const job = lane.pending.length ? undefined : lane.jobs.shift();
        if (job) {
          await job(botId, lane);
          continue;
        }
        const { opening } = lane;
        // Opening the record comes first in any case.
        lane.opening = false;
        const [event] = lane.pending;
        const sweep = event ? undefined : lane.sweeps[0];
        let wrote: Written | undefined = null;
        try {
          if (event) {
            wrote = await this.#withRecord(botId, lane, (registro) =>
              this.#append(registro, lane, event),
            );
          } else if (sweep) {
            wrote = await this.#withRecord(botId, lane, (registro) =>
              this.#addSwept(registro, lane, sweep),
            );
          } else {
            await this.#withRecord(botId, lane, async () => undefined);
          }
          if (wrote) this.#succeeded(botId, lane, wrote, sweep && "sweep");
          // The answer of a turn whose provider died: its job was made without it, when it died.
          if (sweep && wrote?.length && !lane.forgotten) void this.buildJobs(botId);
        } catch (error) {
          // What failed is lost: it is never retried, so nothing is ever written out of order. A
          // later sweep brings back the messages and answers the session still holds.
          this.#failed(botId, lane, error, event ?? (sweep && "sweep"));
          // What was not kept is not the first thing this run has on record.
          if (event && this.#firstSaid.get(botId) === event.key) this.#firstSaid.delete(botId);
        }
        // Being removed: what was not written is kept until it is known whether the record goes.
        if (lane.forgotten && !(event && wrote)) {
          lane.opening ||= opening;
          break;
        }
        // Only now: while the record opened, the import had to know that this event was coming.
        if (event && lane.pending[0] === event) {
          lane.pending.shift();
          lane.pendingBytes -= textBytes(event);
        }
        if (sweep && lane.sweeps[0] === sweep) lane.sweeps.shift();
      }
    } finally {
      lane.writing = null;
    }
  }

  /** Runs `work` on the agent's open record; undefined when the record is being removed. */
  async #withRecord<T>(
    botId: string,
    lane: Lane,
    work: (registro: AgentMemoryRegistro) => Promise<T>,
  ): Promise<T | undefined> {
    for (let attempt = 0; ; attempt += 1) {
      if (lane.forgotten) return undefined;
      try {
        const registro = await this.#store.registro(botId);
        if (!lane.forgotten && lane.opened !== registro) await this.#opened(botId, lane, registro);
        if (lane.forgotten) return undefined;
        return await work(registro);
      } catch (error) {
        // The store closed the record under this write: it hands out an open one the next time.
        if (!isClosed(error) || attempt > 0) throw error;
      }
    }
  }

  /**
   * What comes before the first write to a record that was just opened: its import, unless it is
   * over, and then the time of its latest event. An import that fails keeps nothing else from
   * being written, and is tried again the next time the record is opened.
   */
  async #opened(botId: string, lane: Lane, registro: AgentMemoryRegistro): Promise<void> {
    lane.opened = null;
    try {
      await this.#import(botId, lane, registro);
    } catch (error) {
      if (isClosed(error)) throw error;
      this.#failed(botId, lane, error);
    }
    if (lane.forgotten) return;
    const present = lane.pending[0]?.at ?? this.#now();
    const until = present + HISTORY_FUTURE_TOLERANCE_MS;
    const [latest] = await registro.recorded({ last: 1, until });
    lane.last = latest?.at ?? null;
    if (this.#upkeep) {
      // After the import and before the first live write: what was there is never upkeep's.
      await startWorkCursor(registro).catch((error) => {
        // Whatever fails, a pass that finds no cursor sets one and reads nothing.
        if (isClosed(error)) throw error;
      });
    }
    if (this.#processes) {
      // The same for the memories of jobs: there is no backlog.
      await registro.startProcesses(firstProcessState).catch((error) => {
        // A build that finds no state sets one too, and reads nothing.
        if (isClosed(error)) throw error;
      });
    }
    lane.opened = registro;
  }

  /** Brings what Bastion already held of the conversation into the record, once per record. */
  async #import(botId: string, lane: Lane, registro: AgentMemoryRegistro): Promise<void> {
    if (!this.#history || this.#closing) return;
    if ((await registro.getMeta(HISTORY_IMPORT_META_KEY)) === HISTORY_IMPORT_DONE) return;
    const heads = await registro.recorded();
    if (lane.forgotten) return;
    const history = this.#history(botId, this.#now());
    const recorded = await this.#withTexts(registro, lane, history, heads);
    if (lane.forgotten || this.#closing) return;
    // Read last: what was captured and is still to be written is the live event of what the
    // stores held a moment ago, and it stands.
    const events = importEventsToWrite(history, [...recorded, ...lane.pending.map(recordedLive)]);
    if (!(await this.#appendBatches(registro, lane, events))) {
      // Set aside halfway: the import that follows does not add again what this one did, so nothing
      // else would tell that messages of hers were among it.
      if (lane.forgotten && events.some(isHers)) this.#heardHer(botId, lane);
      return;
    }
    // Last: an import cut off before this runs again, and adds only what is missing.
    await registro.setMeta(HISTORY_IMPORT_META_KEY, HISTORY_IMPORT_DONE);
    this.#succeeded(botId, lane, events);
  }

  /** Adds what a reading of the session showed and the record lacks. */
  async #addSwept(
    registro: AgentMemoryRegistro,
    lane: Lane,
    candidates: readonly SweepCandidate[],
  ): Promise<Written> {
    const recorded = await this.#withTexts(registro, lane, candidates, await registro.recorded());
    if (lane.forgotten || this.#closing) return null;
    const events = sweepEvents(candidates, recorded, this.#now());
    await this.#appendBatches(registro, lane, events);
    return events.length ? events : null;
  }

  /**
   * What a record holds, with the texts that tell what of `found` it lacks. They are read some
   * turns at a time, letting the app breathe: a long session is compared turn by turn.
   */
  async #withTexts(
    registro: AgentMemoryRegistro,
    lane: Lane,
    found: Parameters<typeof turnsToCompare>[0],
    recorded: readonly RecordedEvent[],
  ): Promise<RecordedEvent[]> {
    const turns = turnsToCompare(found, recorded);
    const read = new Map<string, RecordedEvent>();
    for (let start = 0; start < turns.length; start += COMPARED_TURNS) {
      if (lane.forgotten || this.#closing) break;
      const turnIds = turns.slice(start, start + COMPARED_TURNS);
      for (const event of await registro.recorded({ turnIds })) read.set(event.key, event);
      await breathe();
    }
    return recorded.map((event) => read.get(event.key) ?? event);
  }

  /**
   * Writes many events, letting the app breathe between batches. False when it stopped halfway,
   * because the record is being removed or closed.
   */
  async #appendBatches(
    registro: AgentMemoryRegistro,
    lane: Lane,
    events: readonly MemoryEventInput[],
  ): Promise<boolean> {
    for (const batch of eventBatches(events)) {
      if (lane.forgotten || this.#closing) return false;
      await registro.appendMany(batch);
      for (const event of batch) this.#reached(lane, event.at);
      await breathe();
    }
    return !lane.forgotten;
  }

  /**
   * Writes one captured event. Times never go back in a record: when the clock is behind the
   * latest event, this one takes that event's time and keeps the clock's in `meta.sentAt`, unless
   * it is a message that was sent before that: when it was sent is what upkeep goes by. When it
   * is far behind, the clock was wrong then and is right now: it wins, and holds from here on. A
   * provider switch does not read the clock: it is marked at the time of its conversation break.
   */
  async #append(
    registro: AgentMemoryRegistro,
    lane: Lane,
    event: MemoryEventInput,
  ): Promise<Written> {
    if (lane.last !== null && lane.last - event.at > HISTORY_FUTURE_TOLERANCE_MS) {
      if (event.meta?.marker !== "provider_switch") lane.last = event.at;
    }
    const placed =
      lane.last !== null && event.at < lane.last && event.meta?.marker !== "provider_switch"
        ? { ...event, at: lane.last, meta: { ...event.meta, sentAt: sentBy(event) } }
        : event;
    const { added } = await registro.append(placed);
    if (!added) return [];
    this.#reached(lane, placed.at);
    return [placed];
  }

  #reached(lane: Lane, at: number): void {
    if (lane.last === null || at > lane.last) lane.last = at;
  }

  /**
   * A write worked, and added these entries: `own` when it was one of the lane's own. When one of
   * them is like something the episode of failed writes is about, the episode ends, and what it lost
   * may be swept again. What is of another kind does not end it: the record goes on refusing what it
   * refused, and the person would be told again at each message. Nor does it end for reading: a
   * record with another part damaged takes every message and fails every search.
   */
  #succeeded(botId: string, lane: Lane, added: readonly MemoryEventInput[], own?: OwnWrite): void {
    if (added.some(isHers)) this.#heardHer(botId, lane);
    const { failing } = lane;
    const ends = failing?.size
      ? (own !== undefined && failing.has(own)) || added.some((event) => failing.has(likeOf(event)))
      : added.some(isSearchable);
    if (failing && ends) {
      lane.failing = null;
      lane.swept = false;
    }
    // The record works: the lookups it holds, if they could not be read, are read again.
    const log = this.#lookups.get(botId);
    if (log?.state === "failed") log.state = "unread";
  }

  /**
   * A message of hers was recorded. A write can outlast a removal that gave up: it is then of the
   * lane that was set aside, and the one that serves the agent now may have told of something else
   * meanwhile. That one learns it too, or it would say nothing when the next of hers are lost.
   */
  #heardHer(botId: string, lane: Lane): void {
    lane.heard = true;
    const serving = this.#lanes.get(botId);
    if (serving) serving.heard = true;
  }

  /**
   * A write failed, that of `lost` when it is known: the first failure of an episode tells the
   * person, the others say nothing. It tells also after a lookup did: that one spoke of reading
   * only, and now what is said is lost. A message of hers is told of again when one of hers was
   * recorded since the last telling: what was lost until now was something else, and now it is her
   * words. That begins a new episode.
   */
  #failed(botId: string, lane: Lane, error: unknown, lost?: MemoryEventInput | OwnWrite): void {
    if (lane.forgotten) return;
    const hers = typeof lost === "object" && isHers(lost);
    if (lane.failing && !(hers && lane.heard)) {
      if (lost) lane.failing.add(likeOf(lost));
      return;
    }
    lane.failing = new Set(lost ? [likeOf(lost)] : []);
    lane.heard = false;
    try {
      console.warn(`Memory record unavailable (${failureCode(error)}).`);
      this.#onUnavailable(botId, "record");
    } catch {
      // Telling about a failure never fails a turn.
    }
  }

  // --- What goes before a message ----------------------------------------------------------------

  /** Queues a job for the agent's lane: see Lane.jobs. False when it will not run. */
  #later(botId: string, job: (botId: string, lane: Lane) => Promise<void>): boolean {
    try {
      // An agent that is gone has no record, and asking for one would make it.
      if (this.#providerOf(botId) === null) return false;
      const lane = this.#lane(botId);
      lane.jobs.push(job);
      this.#start(botId, lane);
      return true;
    } catch {
      // Memory never fails a turn.
      return false;
    }
  }

  /** The record could not be opened for a turn, or what a turn was told could not be kept there. */
  #unwritten(botId: string, lane: Lane, error: unknown, own?: OwnWrite): void {
    if (error instanceof MemoryUnavailableError) this.#failed(botId, lane, error, own);
    // Not the record's fault: the person has nothing to do about it.
    else console.warn(`Resume notice not written (${failureCode(error)}).`);
  }

  /**
   * What goes before a message could not be read from a record that is open: the first of an episode
   * tells the person, and only a head that was read whole ends the episode. One that comes while
   * lookups fail too says nothing: the person has just been told the same.
   */
  #headUnread(botId: string, lane: Lane, error: unknown): void {
    if (lane.forgotten || this.#headsUnread.has(botId)) return;
    if (!(error instanceof MemoryUnavailableError)) {
      // Not the record's fault: the person has nothing to do about it.
      console.warn(`Resume notice not written (${failureCode(error)}).`);
      return;
    }
    this.#headsUnread.add(botId);
    if (lane.unreadable.size) return;
    try {
      console.warn(`Memory record not read for a turn (${failureCode(error)}).`);
      this.#onUnavailable(botId, "head");
    } catch {
      // Telling about a failure never fails a turn.
    }
  }

  /** Marks the restart an agent's first turn of this run follows, if it follows one. */
  async #markRestart(botId: string, lane: Lane, run: RunStart): Promise<void> {
    lane.restart = null;
    try {
      const marked = await this.#withRecord(botId, lane, async (registro) => {
        let marker: MemoryEventInput | null;
        try {
          marker = await this.#restartMarker(registro, botId, run);
          run.unread = false;
        } catch (error) {
          if (isClosed(error)) throw error;
          // The next turn of the agent asks again.
          run.unread = true;
          this.#headUnread(botId, lane, error);
          return false;
        }
        const added = marker ? await this.#append(registro, lane, marker) : null;
        this.#succeeded(botId, lane, added ?? [], "restart");
        return true;
      });
      if (marked) run.over = true;
      else if (lane.forgotten) lane.restart = run;
    } catch (error) {
      this.#failed(botId, lane, error, "restart");
    }
  }

  /** The marker of this run; null when the record held no conversation before the run. */
  async #restartMarker(
    registro: AgentMemoryRegistro,
    botId: string,
    run: RunStart,
  ): Promise<MemoryEventInput | null> {
    const provider = this.#providerOf(botId);
    if (provider === null) return null;
    const first = run.firstSaid === null ? null : await registro.eventId(run.firstSaid);
    let said = false;
    let more = true;
    for (let id = 0, page = 0; more && !said && page < RESTART_PAGES; page += 1) {
      // By id, the order of recording: whatever is there before this run's first words is older.
      const read = await registro.eventsAfter({
        id,
        kinds: ["message", "answer"],
        origins: ["live", "import", "sweep"],
        limit: 1,
        headChars: 0,
      });
      const [event] = read.events;
      said = event !== undefined && (first === null || event.id < first);
      more = read.more && !event && (first === null || read.through < first);
      id = read.through;
    }
    if (!said) return null;
    let lastAt: number | null = null;
    let before: MemoryPosition | null = null;
    for (let page = 0; lastAt === null && page < RESTART_PAGES; page += 1) {
      const read: MemoryRecentPage = await registro.recentEvents({
        kinds: ["message", "answer", "tool_call", "tool_result"],
        // What was recovered was recorded late: its time says nothing of when Bastion was closed.
        origins: ["live", "import", "sweep", "seed"],
        limit: 100,
        headChars: 0,
        // By the order of recording: a clock that ran ahead and was put right names no later time.
        order: "recorded",
        before,
      });
      lastAt = read.events.find((event) => first === null || event.id < first)?.at ?? null;
      before = read.next;
      if (!before) break;
    }
    return markerEvent(
      "app_restarted",
      run.runId,
      "Bastion was closed and opened again.",
      lastAt === null ? {} : { lastAt },
      { at: run.at, provider },
    );
  }

  /**
   * Puts the blocks of the agent's next turn in `head`, from its record as it is now, each part as
   * soon as it is ready: the notes first, which are read at once, then the notice, which looks back
   * in the conversation, then the list of jobs, which joins the notes, and last the job that the
   * message asks for again. `stop`: the turn left already, and nothing more is needed.
   */
  async #composeHead(
    registro: AgentMemoryRegistro,
    botId: string,
    lane: Lane,
    request: TurnHeadRequest,
    head: TurnHead,
    stop: () => boolean,
  ): Promise<void> {
    const { midTurn } = request;
    let markers: MemoryEventPart[] | null = null;
    let markersUnread = false;
    let noticeTo = 0;
    // Until a part of it cannot be read, the restart of this run included. What is told in the
    // middle of a turn neither begins nor ends an episode of heads that cannot be read.
    let whole = !midTurn && this.#runs.get(botId)?.unread !== true;
    const unread = (error: unknown) => {
      whole = false;
      if (!midTurn) this.#headUnread(botId, lane, error);
    };
    try {
      noticeTo = noticeToOf(await registro.getMeta(RESUME_NOTICE_META_KEY));
      markers = await pendingMarkers(registro, noticeTo, stop);
      if (request.probe) {
        const restart = await this.#unmarkedRestart(registro, botId);
        if (restart) markers.unshift(restart);
      }
    } catch (error) {
      if (isClosed(error)) throw error;
      // The turn left while the record was being read: that is not a record that cannot be read.
      if (error instanceof ResumeReadStopped) return;
      markersUnread = true;
      unread(error);
    }
    if (midTurn) markers = this.#compactionsOf(botId, midTurn, markers ?? []);
    if (stop()) return;
    // Interruptions that could not be read may be there: the notes then go whole.
    const interrupted = markers === null || markers.length > 0;
    let endedNotes: ReturnType<typeof quotedEndings> | undefined;
    let known: NotebookKnown | null | undefined;
    let notesRead = false;
    /** Whether the notebook's block says what the tools are called in this session. */
    let namesTools = false;
    /** Puts the notes in the head again, now with the list of these jobs. Null: no notes. */
    let addJobs: ((heads: readonly ProcessHead[]) => void) | null = null;
    if (this.#notebook) {
      try {
        // A running turn was told what its receipts say, which are settled when it ends.
        const given = midTurn ? this.#knownInTurn(botId, midTurn.turnId) : undefined;
        const told = given ?? parseNotebookKnown(await registro.getMeta(NOTEBOOK_KNOWN_META_KEY));
        const notes = await registro.notes();
        if (stop()) return;
        const now = this.#now();
        const session = request.session ?? "";
        const provider = this.#providerOf(botId);
        // An ACP agent that lost its session goes on in a new one under the same id.
        const replaced = markers?.some(({ meta }) => meta.marker === "session_replaced") === true;
        const isNew =
          told?.session !== session || replaced || (interrupted && request.session === null);
        const put = (jobs: NotebookJobs | null | undefined, jobCount?: NotebookJobCount) => {
          const blocks = notebookBlocks({
            notes,
            now,
            zone: this.#timeZone,
            mode: isNew ? "full" : interrupted ? "renewed" : "changes",
            session,
            known: told,
            claude: provider === "claude",
            keepsInstructions: KEEPS_INSTRUCTIONS.has(provider ?? ""),
            bridged: request.bridged,
            omitEmpty: !interrupted && told === null,
            jobs,
            jobCount,
          });
          head.notebook = wholeBlock(blocks.notebook);
          head.commitments = wholeBlock(blocks.commitments);
          // Also when only notes that came and went since are told: they are told once.
          if (
            told?.session !== session ||
            blocks.notebook !== null ||
            !sameIds(told.ids, blocks.known.ids)
          ) {
            known = blocks.known;
          }
        };
        put(this.#processes ? null : undefined);
        notesRead = true;
        namesTools = head.notebook !== null;
        // From the notes and at the instant of the block, so that the two never disagree.
        if (this.#notice && markers?.length) endedNotes = quotedEndings(notes, now, this.#timeZone);
        if (this.#processes) {
          addJobs = (heads) =>
            put(jobsIndex(heads, { now, zone: this.#timeZone }), {
              count: heads.length,
              more: heads.length >= PROCESS_HEADS_MAX,
              newest: heads.reduce((newest, { id }) => Math.max(newest, id), 0),
            });
        }
        if (!midTurn) this.#notebooksUnread.delete(botId);
      } catch (error) {
        if (isClosed(error)) throw error;
        // Whatever says that the notebook works: the turn goes without it.
        if (interrupted) known = null;
        whole = false;
        if (!midTurn) this.#notebookUnread(botId, error);
      }
    }
    let settled: number | null = null;
    const settles = (noticeTo: number | null) => {
      settled = noticeTo;
      if (request.probe) return;
      const told = known === undefined ? {} : { known };
      if (midTurn) {
        const compactions = noticeTo === null ? 0 : this.#toldCompactions(midTurn, markers ?? []);
        head.receipt = compactions || known ? { noticeTo: null, ...told, compactions } : null;
      } else head.receipt = noticeTo === null && !known ? null : { noticeTo, ...told };
    };
    const interruptions = markers?.length ? Math.max(...markers.map((marker) => marker.id)) : null;
    // Without a notice, an interruption is told by the whole list of notes, also when that is empty.
    settles(this.#notice || !notesRead ? null : interruptions);
    if (this.#notice && markers?.length) {
      // The list of notes names the tools; without it, only the notice can.
      const toolNames = request.bridged && !namesTools ? bridgedToolNames(request.bridged) : null;
      // A notice that a part is missing from is given, and is not settled: what it could not list
      // would never be told.
      let missing = markersUnread;
      const failed = (error: unknown) => {
        if (isClosed(error)) throw error;
        missing = true;
        settles(null);
        unread(error);
      };
      const write = (facts: ResumeFacts) => {
        if (stop()) return;
        head.notice = resumeNotice({
          ...facts,
          timeZone: this.#timeZone,
          lastTurn: request.lastTurn,
          completedTurns: request.completedTurns,
          waiting: request.waiting,
          message: request.message,
          endedNotes,
          toolNames,
          midTurn: midTurn !== undefined,
          midTurnKey: midTurn?.messageKey,
        });
        settles(missing ? null : interruptions);
      };
      try {
        // Written as soon as only the older actions are missing, then again with them.
        write(
          await readResumeFacts(registro, markers, request.lastTurn, undefined, stop, write, {
            noticeTo,
            failed,
          }),
        );
      } catch (error) {
        if (isClosed(error)) throw error;
        if (error instanceof ResumeReadStopped) return;
        unread(error);
      }
    }
    if (stop()) return;
    if (whole) this.#headsUnread.delete(botId);
    // It is said of "the message below": in the middle of a turn, and for a probe, there is none.
    const message = this.#processes && !midTurn && !request.probe ? request.message : undefined;
    if (!addJobs && !message) return;
    let heads: ProcessHead[];
    try {
      // Late, for a turn goes without the list sooner than without the rest.
      heads = await registro.processHeads();
      if (stop()) return;
      if (addJobs) {
        addJobs(heads);
        settles(settled);
      }
      if (!midTurn) this.#jobsUnread.delete(botId);
    } catch (error) {
      if (isClosed(error)) throw error;
      if (!midTurn) this.#jobsNotListed(botId, error);
      return;
    }
    if (!message) return;
    try {
      const named = await registro.processesNamed(message, request.agentName);
      if (stop()) return;
      head.job = jobBlock(heads, named, {
        now: this.#now(),
        zone: this.#timeZone,
        claude: this.#providerOf(botId) === "claude",
        bridged: request.bridged,
      });
      this.#jobsUnmatched.delete(botId);
    } catch (error) {
      if (isClosed(error)) throw error;
      this.#jobNotNamed(botId, error);
    }
  }

  /** Only the job of the message is left out, and only the log says it. */
  #jobNotNamed(botId: string, error: unknown): void {
    if (this.#jobsUnmatched.has(botId)) return;
    this.#jobsUnmatched.add(botId);
    console.warn(`A message was not compared with the jobs (${failureCode(error)}).`);
  }

  /** The list of jobs alone cannot be read: as with the notebook, only the log says it. */
  #jobsNotListed(botId: string, error: unknown): void {
    if (this.#jobsUnread.has(botId)) return;
    this.#jobsUnread.add(botId);
    console.warn(`Jobs not read for a turn (${failureCode(error)}).`);
  }

  /** The notebook alone cannot be read: nothing the person can do about, so only the log says it. */
  #notebookUnread(botId: string, error: unknown): void {
    if (this.#notebooksUnread.has(botId)) return;
    this.#notebooksUnread.add(botId);
    console.warn(`Notebook not read (${failureCode(error)}).`);
  }

  /** For a probe: the restart that the agent's next real turn is going to mark. */
  async #unmarkedRestart(
    registro: AgentMemoryRegistro,
    botId: string,
  ): Promise<MemoryEventPart | null> {
    if (this.#runId === null || this.#runs.get(botId)?.over) return null;
    const firstSaid = this.#firstSaid.get(botId) ?? null;
    const run = { at: this.#now(), runId: this.#runId, firstSaid, over: false };
    const marker = await this.#restartMarker(registro, botId, run);
    return marker && unrecorded(marker);
  }

  /** What a running turn was last told of its notes; undefined when it was told nothing of them. */
  #knownInTurn(botId: string, turnId: string): NotebookKnown | null | undefined {
    const running = this.#midTurns.get(botId);
    const given = running?.turnId === turnId ? running.given : [];
    const last = given.findLast(({ receipt }) => receipt.known !== undefined);
    return (last ?? this.#receipts.get(botId))?.receipt.known;
  }

  /**
   * How many of these compactions the record holds or is still to be told of. One that has its id
   * and is not there could not be recorded: counted, it would stand for the next one.
   */
  #toldCompactions(
    { compactionId }: NonNullable<TurnHeadRequest["midTurn"]>,
    markers: readonly MemoryEventPart[],
  ): number {
    const recorded = markers.filter(({ id }) => id !== UNRECORDED_ID).length;
    return compactionId === null ? markers.length : recorded;
  }

  /**
   * The compactions of a running turn, newest first, among the interruptions the record holds. The
   * one that has just happened is added when its provider has not told of it yet (Claude asks
   * before it does), or when it could not be recorded.
   */
  #compactionsOf(
    botId: string,
    { turnId, compactionId }: NonNullable<TurnHeadRequest["midTurn"]>,
    markers: MemoryEventPart[],
  ): MemoryEventPart[] {
    const stamp = { at: this.#now(), provider: this.#providerOf(botId) ?? "" };
    const latest = compactionEvent({ turnId, itemId: compactionId }, stamp);
    const ofTurn = markerKey("compaction", `${turnId}:`);
    const recorded = markers.filter(({ key }) => key.startsWith(ofTurn));
    const there = compactionId !== null && recorded.some(({ key }) => key === latest.key);
    return there ? recorded : [unrecorded(latest), ...recorded];
  }

  // --- Upkeep ------------------------------------------------------------------------------------

  /**
   * The agent's record as upkeep uses it: always the same object for an agent. Every call is a
   * short step of its own in the agent's lane, after everything captured so far, so the record is
   * neither closed nor removed under it, and nothing of a run holds the lane while its model
   * answers. A call for an agent that is gone, or goes meanwhile, rejects.
   */
  workRecord(botId: string): UpkeepRegistro {
    const known = this.#workRecords.get(botId);
    if (known) return known;
    const step = <T>(work: (registro: AgentMemoryRegistro) => Promise<T>) =>
      this.#inLane(botId, work);
    const record: UpkeepRegistro = {
      eventsAfter: (query) => step((registro) => registro.eventsAfter(query)),
      eventsByIds: (...args) => step((registro) => registro.eventsByIds(...args)),
      eventId: (key) => step((registro) => registro.eventId(key)),
      recentEvents: (query) => step((registro) => registro.recentEvents(query)),
      events: (filter) => step((registro) => registro.events(filter)),
      lastEventId: () => step((registro) => registro.lastEventId()),
      notebookProblem: () => step((registro) => registro.notebookProblem()),
      notes: () => step((registro) => registro.notes()),
      changeNotes: (change) => step((registro) => registro.changeNotes(change)),
      getMeta: (key) => step((registro) => registro.getMeta(key)),
      setMeta: (key, value) => step((registro) => registro.setMeta(key, value)),
      processHeads: () => step((registro) => registro.processHeads()),
      processes: (ids) => step((registro) => registro.processes(ids)),
      eventParts: (...args) => step((registro) => registro.eventParts(...args)),
      changeLabels: (ids, decide) => step((registro) => registro.changeLabels(ids, decide)),
    };
    this.#workRecords.set(botId, record);
    return record;
  }

  /** Opens the agent's record, so that `quietFor` can tell. False when it cannot be used. */
  openForWork(botId: string): Promise<boolean> {
    return this.#inLane(botId, async () => true).catch(() => false);
  }

  /**
   * Whether nothing was recorded for the agent in the last `ms`, by the clock of memory, and
   * nothing waits to be. False for a record that is not open: see `openForWork`.
   */
  quietFor(botId: string, ms: number): boolean {
    const lane = this.#lanes.get(botId);
    if (!lane?.opened || lane.pending.length) return false;
    if (lane.last === null) return true;
    const since = this.#now() - lane.last;
    // More than a day ahead, it is a clock that was wrong then and was put right: see #append.
    return since >= ms || -since > HISTORY_FUTURE_TOLERANCE_MS;
  }

  /**
   * Upkeep never reads what the agent's record holds from before it was switched on; all it holds
   * now when nobody knows when that was. False when that could not be kept.
   */
  skipUnread(botId: string, switchedOn: MemorySwitchOn | null = null): Promise<boolean> {
    return skipUnread(this.workRecord(botId), switchedOn).then(
      () => true,
      () => false,
    );
  }

  /** Runs `work` as a job of the agent's lane and gives what it gives, or rejects. */
  #inLane<T>(botId: string, work: (registro: AgentMemoryRegistro) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      // The jobs of a lane that is set aside for good never run.
      const giveUp = () => reject(new RecordGoneError());
      const steps = this.#workSteps.get(botId) ?? new Set();
      this.#workSteps.set(botId, steps);
      steps.add(giveUp);
      const queued = this.#later(botId, async (id, lane) => {
        try {
          await this.#withRecord(id, lane, async (registro) => resolve(await work(registro)));
          // Nothing when it was done; the record was being removed otherwise.
          giveUp();
        } catch (error) {
          reject(error);
        } finally {
          steps.delete(giveUp);
        }
      });
      if (!queued) {
        steps.delete(giveUp);
        giveUp();
      }
    });
  }

  // --- Memories of jobs --------------------------------------------------------------------------

  /**
   * Makes the memories of the agent's jobs that are missing or have changed, from what is recorded
   * by now. One build at a time: when one is under way, one more follows it, however often this is
   * asked meanwhile. It is asked at the end of every turn; whoever needs the memories as the record
   * tells them now asks too.
   *
   * It settles when they are written and never rejects: a build that fails writes nothing, says so
   * in one log line per episode, and the next one begins at the same place. Nothing of the
   * conversation waits for it: each of its reads and writes is a short step of its own in the
   * agent's lane.
   */
  buildJobs(botId: string): Promise<JobsBuild> {
    try {
      if (!this.#processes || this.#providerOf(botId) === null) {
        return Promise.resolve(NOTHING_BUILT);
      }
    } catch {
      return Promise.resolve(NOTHING_BUILT);
    }
    const builds = this.#jobBuilds.get(botId) ?? { current: null, next: null, cancelled: false };
    this.#jobBuilds.set(botId, builds);
    if (!builds.current) return builds.next ?? this.#startBuild(botId, builds);
    builds.next ??= builds.current.then(() => {
      builds.next = null;
      return this.#startBuild(botId, builds);
    });
    return builds.next;
  }

  #startBuild(botId: string, builds: JobBuilds): Promise<JobsBuild> {
    builds.current = this.#buildOnce(botId, builds).then((build) => {
      builds.current = null;
      if (!builds.next && this.#jobBuilds.get(botId) === builds) this.#jobBuilds.delete(botId);
      return build;
    });
    return builds.current;
  }

  /** Never rejects. */
  async #buildOnce(botId: string, builds: JobBuilds): Promise<JobsBuild> {
    // The end of a turn goes on first.
    await Promise.resolve();
    const step = async <T>(work: (registro: AgentMemoryRegistro) => Promise<T>): Promise<T> => {
      if (builds.cancelled) throw new RecordGoneError();
      const given = await this.#inLane(botId, work);
      await breathe();
      return given;
    };
    const registro: ProcessBuildRegistro = {
      eventsAfter: (query) => step((record) => record.eventsAfter(query)),
      eventParts: (...args) => step((record) => record.eventParts(...args)),
      processes: (ids) => step((record) => record.processes(ids)),
      writeProcesses: (write) => step((record) => record.writeProcesses(write)),
    };
    let code = "overtaken";
    try {
      const jobs = await buildProcesses({
        registro,
        start: () =>
          step(async (record) => {
            // Asked first: a message captured from here on is written after this step.
            const underWay = this.#underWay.get(botId) ?? null;
            return { ...(await record.startProcesses(firstProcessState)), underWay };
          }),
        now: this.#now,
        timeZone: this.#timeZone,
      });
      if (jobs) {
        this.#jobsUnmade.delete(botId);
        if (jobs.length) this.#tellJobs(botId, jobs);
        const rebuilt = jobs.filter((job) => job.rebuilt).length;
        return { built: jobs.length - rebuilt, rebuilt, code: null };
      }
    } catch (error) {
      if (builds.cancelled || error instanceof RecordGoneError) {
        return { ...NOTHING_BUILT, code: "gone" };
      }
      code = error instanceof MemoryUnavailableError ? error.code : "internal";
    }
    if (!this.#jobsUnmade.has(botId)) {
      this.#jobsUnmade.add(botId);
      console.warn(`Job memory not made (${code}).`);
    }
    return { ...NOTHING_BUILT, code };
  }

  #tellJobs(botId: string, jobs: BuiltJob[]): void {
    try {
      this.#onJobsBuilt?.(botId, jobs);
    } catch {
      // Whoever watches never changes what is watched.
    }
  }

  /**
   * Test seam: the memories of the agent's jobs as they are written, oldest first, once the builds
   * asked for so far are over. It asks for none.
   */
  async jobMemories(botId: string): Promise<JobMemory[]> {
    if (!this.#processes || this.#providerOf(botId) === null) return [];
    const builds = this.#jobBuilds.get(botId);
    await (builds?.next ?? builds?.current);
    const heads = await this.#inLane(botId, (registro) => registro.processHeads());
    const ids = heads.map(({ id }) => id).reverse();
    const jobs: JobMemory[] = [];
    for (let from = 0; from < ids.length; from += PROCESS_ROWS_MAX) {
      const page = ids.slice(from, from + PROCESS_ROWS_MAX);
      const rows = await this.#inLane(botId, (registro) => registro.processes(page));
      jobs.push(...rows.map((row) => ({ ...row, number: -row.id })));
    }
    return jobs;
  }

  // --- Lookups -----------------------------------------------------------------------------------

  /** What a memory tool answers from the agent's record. Never rejects. */
  async #answer(botId: string, call: DynamicToolCallParams): Promise<MemoryToolOutcome> {
    const underWay = this.#underWay.get(botId) ?? null;
    // Everything captured so far, this call included, is written before the record is read.
    await this.#lanes.get(botId)?.writing;
    let registro: Promise<AgentMemoryRegistro> | null = null;
    try {
      // An agent that is gone has no record, and asking for one would make it.
      if (this.#providerOf(botId) !== null) registro = this.#store.registro(botId);
    } catch (error) {
      registro = Promise.reject(error);
    }
    return runMemoryTool(call.tool, call.arguments, {
      registro,
      now: this.#now,
      timeZone: this.#timeZone,
      processes: this.#processes,
      underWay,
      turnId: call.turnId,
    });
  }

  /**
   * What a notebook tool answers from the agent's record. It runs in the agent's lane, so what was
   * captured before is written, and the record is neither closed nor removed under it. Never rejects.
   */
  async #runNotebook(botId: string, call: DynamicToolCallParams): Promise<NotebookToolOutcome> {
    let give: (registro: AgentMemoryRegistro | null | Promise<AgentMemoryRegistro>) => void = () =>
      undefined;
    let over: () => void = () => undefined;
    const registro = new Promise<AgentMemoryRegistro | null>((resolve) => {
      give = resolve;
    });
    const answered = new Promise<void>((resolve) => {
      over = resolve;
    });
    const queued = this.#later(botId, async (id, lane) => {
      try {
        await this.#withRecord(id, lane, async (open) => {
          give(open);
          await answered;
        });
        give(null);
      } catch (error) {
        give(Promise.reject(error));
      }
    });
    if (!queued) give(null);
    const callEventId = registro.then(
      (open) => open?.eventId(toolCallKey(call.turnId, call.callId)) ?? null,
    );
    try {
      return await runNotebookTool(call.tool, call.arguments, {
        registro,
        now: this.#now,
        timeZone: this.#timeZone,
        turnId: call.turnId,
        callId: call.callId,
        callEventId,
        timeoutMs: this.#lookupTimeoutMs,
      });
    } finally {
      over();
    }
  }

  /** Takes note of how a call to the notebook went: a refusal says nothing of the record. */
  #notebookUsed(
    botId: string,
    lane: Lane | undefined,
    call: DynamicToolCallParams,
    outcome: NotebookToolOutcome,
  ): void {
    const tool = `${BASTION_NOTEBOOK_NAMESPACE}.${call.tool}`;
    if (outcome.unavailable === "record" || outcome.code === "timeout") {
      this.#unreadable(botId, lane, tool, outcome.code ?? "unknown");
    } else if (outcome.text === NOTEBOOK_TOOL_UNAVAILABLE_TEXT) {
      // Only the notebook, or this code: the conversation is still recorded.
      console.warn(`Notebook tool failed (${outcome.code ?? "unknown"}).`);
    } else if (lane && outcome.success) {
      lane.unreadable.delete(tool);
    }
  }

  /** What `work` gives, or null when it does not come within `ms`. `work` must never reject. */
  async #inTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, ms, null);
      timer.unref?.();
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Takes note of how a lookup went; `outcome` is null when its answer did not come in time. */
  #lookedUp(
    botId: string,
    lane: Lane | undefined,
    call: DynamicToolCallParams,
    outcome: MemoryToolOutcome | null,
  ): void {
    // Late or not, a tool that does not exist is refused. It would never work again either.
    if (!(MEMORY_TOOL_NAMES as readonly string[]).includes(call.tool)) return;
    const tool = MEMORY_TOOL_PREFIX + call.tool;
    if (!outcome) {
      this.#unreadable(botId, lane, tool, "timeout");
    } else if (outcome.unavailable) {
      this.#unreadable(botId, lane, tool, outcome.code ?? "unknown");
    } else if (outcome.code) {
      // The tool failed, not the record: the agent was told, and the person has nothing to do.
      console.warn(`Memory lookup failed (${outcome.code}).`);
    } else if (lane && outcome.consulted) {
      // A call that was refused says nothing about the record.
      lane.unreadable.delete(tool);
    }
  }

  /**
   * A lookup could not read the record: the first of an episode tells the person that it cannot be
   * read, and the episode lasts until every tool that failed in it works again. The head of a turn
   * that could not be read told the same: a tool that fails while that lasts is of an episode the
   * person knows of, also once the head can be read. It says nothing when a failed write already
   * told, and for an agent that is gone.
   */
  #unreadable(botId: string, lane: Lane | undefined, tool: string, code: string): void {
    if (!lane || lane.forgotten || this.#providerOf(botId) === null) return;
    if (lane.unreadable.size || this.#headsUnread.has(botId)) {
      lane.unreadable.add(tool);
      return;
    }
    if (lane.failing) return;
    lane.unreadable.add(tool);
    try {
      console.warn(`Memory record unavailable (${code}).`);
      this.#onUnavailable(botId, "lookup");
    } catch {
      // Telling about a failure never fails a turn.
    }
  }

  #lookupLog(botId: string): LookupLog {
    let log = this.#lookups.get(botId);
    if (!log) {
      log = { turns: new Map(), state: "unread", ready: null };
      this.#lookups.set(botId, log);
    }
    return log;
  }

  /**
   * Counts a lookup of a turn, once however often its call is reported: `key` is the key its call
   * is recorded under. True when it was not counted before.
   */
  #noteLookup(log: LookupLog, turnId: string, key: string, at: number): boolean {
    if (typeof turnId !== "string" || !turnId) return false;
    let turn = log.turns.get(turnId);
    if (!turn) {
      turn = { lookups: 0, firstAt: at, calls: new Set() };
      log.turns.set(turnId, turn);
    }
    if (turn.calls.has(key)) return false;
    turn.calls.add(key);
    turn.lookups = turn.calls.size;
    if (at < turn.firstAt) turn.firstAt = at;
    return true;
  }

  /**
   * Reads, in the background, the lookups the agent's record holds: the calls to a memory tool
   * that were kept as a trace and whose result says the record answered. Never throws.
   */
  #readLookups(botId: string, log: LookupLog): void {
    let registro: Promise<AgentMemoryRegistro>;
    try {
      // An agent that is gone has no record, and asking for one would make it.
      if (this.#providerOf(botId) === null) return;
      // Asked for in this very step, so that closing or removing the record waits for this read.
      registro = this.#store.registro(botId);
    } catch {
      log.state = "failed";
      return;
    }
    log.state = "reading";
    const reading = registro
      .then((record) =>
        record.events({
          kinds: ["tool_call", "tool_result"],
          visibility: ["trace"],
          withoutText: true,
        }),
      )
      .then(
        (events) => {
          let found = false;
          // What a provider told of a lookup is not another one.
          const own = events.filter(
            (event) => event.tool?.startsWith(MEMORY_TOOL_PREFIX) && event.meta.native !== true,
          );
          const answered = new Set(
            own.flatMap(({ kind, turnId, callId, meta }) =>
              kind === "tool_result" && turnId && callId && meta[NOT_CONSULTED] !== true
                ? [toolCallKey(turnId, callId)]
                : [],
            ),
          );
          for (const event of own) {
            if (event.kind !== "tool_call" || !event.turnId || !answered.has(event.key)) continue;
            if (this.#noteLookup(log, event.turnId, event.key, event.at)) found = true;
          }
          log.state = "read";
          if (!found || this.#lookups.get(botId) !== log) return;
          try {
            this.#onLookupsRead?.(botId);
          } catch {
            // Showing what was read never fails anything.
          }
        },
        () => {
          // Tried again once the record works: see #write.
          log.state = "failed";
        },
      );
    log.ready = this.#inTime(reading, this.#lookupsReadWaitMs).then(() => undefined);
  }
}

// --- Upkeep --------------------------------------------------------------------------------------

interface UpkeepRun extends MemoryWorkResult {
  runId: string;
  botId: string;
  provider: AgentProviderId;
  /** Epoch milliseconds, on the clock of memory. */
  startedAt: number;
  endedAt: number;
  /** The entries of the record of which something was sent. None when the request was not. */
  entryIds: number[];
}

export interface MemoryNotesRun extends UpkeepRun {
  work: "notes";
}

/** `accepted` counts the labels that were stored, and `discarded` those refused, by code. */
export interface MemoryLabelsRun extends UpkeepRun, Pick<LabelReading, "labels" | "refused"> {
  work: "labels";
}

/**
 * One run of upkeep, for notes or for labels: codes, verdicts, counts and ids only, all of it safe
 * to log. The id of a job is positive here.
 */
export type MemoryUpkeepRun = MemoryNotesRun | MemoryLabelsRun;

/** For the test seam that runs upkeep now. */
export interface MemoryUpkeepRunOptions {
  /** Planted events are read too. */
  includeSeeds?: boolean;
  /**
   * Told the code of the last pass before the runs are returned: `no_material`, `limit`, `off`,
   * `share`, `notebook_unavailable`… Null when that pass was sent and did not fail, or was cut off.
   * When it asked for labels, or could not pay for them, it is theirs.
   */
  ended?: (code: MemoryWorkCode | null) => void;
}

export interface MemoryUpkeepOptions {
  memory: Pick<AgentMemory, "workRecord" | "openForWork" | "quietFor" | "skipUnread">;
  /** What makes the memories of jobs, for upkeep to label. Absent: it asks nothing about jobs. */
  jobs?: Pick<AgentMemory, "buildJobs"> | undefined;
  store: MemoryWorkStore;
  /** The clock of memory and its zone. */
  now: () => number;
  timeZone: string;
  /** `false`: no run ever starts, whatever the person's switch says. */
  runs: boolean;
  /** Where the agent's run goes now, and with what model; null when there is no such agent. */
  target: (botId: string) => { provider: AgentProviderId; model: MemoryWorkModel } | null;
  /**
   * Whether nothing is happening or waiting for the agent and its provider can be asked now. It
   * answers in the same step, from what the service knows, and starts nothing.
   */
  idle: (botId: string) => boolean;
  /**
   * Why the provider cannot be asked at all, or null. It answers in the same step. While there is a
   * reason upkeep is as switched off for the agents on it, and for no other.
   */
  unsupported?: (provider: AgentProviderId) => "codex_version" | null;
  /**
   * Makes a request ready before anything is reserved for it, or says why it has to wait. Null: this
   * provider needs none, and `generate` is used.
   */
  prepare?: (
    provider: AgentProviderId,
    request: { model: string; system: string; signal: AbortSignal },
  ) => Promise<PreparedRequest | MemoryWorkHold> | null;
  /** One answer of the provider, which is never started for it. */
  generate: (
    provider: AgentProviderId,
    request: Parameters<MemoryWorkGenerator>[0],
  ) => Promise<string>;
  /** The agents that may have a record. */
  recorded: () => string[];
  /** Something of what the person is shown about upkeep changed. */
  changed: () => void;
  observe?: (run: MemoryUpkeepRun) => void;
}

interface PassUnderWay {
  botId: string;
  controller: AbortController;
  /** The switches as the pass found them: see switchesOf. Absent until it looked. */
  found?: ReturnType<typeof switchesOf>;
  /** What it is on now. Only a pass on notes ends when these are switched off or on. */
  work?: "notes" | "labels";
}

/** What one turn of the line did for an agent. */
interface Passed {
  /** The runs that were sent, notes first. */
  runs: MemoryUpkeepRun[];
  code: MemoryWorkCode | null;
  /** One of these runs left something that can be asked for at once. */
  more: boolean;
}

/** Until when an agent is left alone, on the clock of memory. */
interface Hold {
  from: number;
  /** Infinite when it waits for the day's budget: then it ends when `share` is another one. */
  until: number;
  /** See shareOf. */
  share: string;
  /** Its notes wait for it too. Otherwise something new ends it: there may be a job to label. */
  notes: boolean;
}

/** Why nothing can be asked of a provider now, and until when nobody tries. */
interface ProviderHold {
  reason: MemoryWorkHold;
  from: number;
  until: number;
}

/** The codes of a request that could not be made ready. */
const HOLDS: ReadonlySet<MemoryWorkCode | null> = new Set<MemoryWorkHold>([
  "codex_servers",
  "codex_unanswered",
  "codex_folder",
]);

function isHold(code: MemoryWorkCode | null): code is MemoryWorkHold {
  return HOLDS.has(code);
}

/**
 * After these the turn of the line is over: what stopped the notes stops the labels. Not notes that
 * are off, or that do not fit in today: labels have their own share of it.
 */
const NO_LABELS_AFTER: ReadonlySet<MemoryWorkCode | null> = new Set<MemoryWorkCode>([
  "off",
  "unusable",
  "notebook_unavailable",
  "record_unavailable",
  "codex_version",
  ...(HOLDS as ReadonlySet<MemoryWorkHold>),
]);

/** Each switch and when it was last turned on, to compare two views by. */
function switchesOf(view: MemoryWorkView): { upkeep: string; notes: string } {
  const { settings } = view;
  const { switchedOn, notesOn } = view.usable ? view : {};
  return {
    upkeep: JSON.stringify([settings?.enabled, switchedOn]),
    notes: JSON.stringify([settings?.notes, notesOn]),
  };
}

/**
 * When upkeep runs, on whom, and how it stops. While an agent has been idle for five minutes, the
 * jobs that are due get their labels; and before that, only where the person switched notes on too,
 * a pass of the consolidator reads what was said since the last one and changes the agent's
 * notebook, in a request of its own. One pass at a time in the whole app, and never at a turn's
 * expense: a turn does not wait for a pass, for its settling or for its model, and one that comes
 * cuts it off.
 *
 * Nothing here ever reaches the conversation: a run that fails leaves one log line with a code.
 */
export class MemoryUpkeep {
  readonly #options: MemoryUpkeepOptions;
  readonly #store: MemoryWorkStore;
  /**
   * The agents with something left to read, the one that waits longest first. The file has them
   * too, for the next time Bastion opens.
   */
  readonly #waiting = new Set<string>();
  /** The agents left alone for now: after a failure, or because their jobs are not due yet. */
  readonly #held = new Map<string, Hold>();
  /**
   * The providers whose requests could not be made ready. Past its time a hold keeps nobody waiting
   * any more, but its reason stands until an attempt says otherwise, or nobody is to make one.
   */
  readonly #providerHolds = new Map<AgentProviderId, ProviderHold>();
  /**
   * For which day, limit and provider an agent's jobs did not fit any more in what labels may take:
   * until one of them changes, its jobs are not even read.
   */
  readonly #sharesSpent = new Map<string, string>();
  #timer: ReturnType<typeof setInterval> | null = null;
  #look: Promise<void> | null = null;
  /** The pass under way, and those asked for after it. Never rejects. */
  #passes: Promise<unknown> = Promise.resolve();
  #current: PassUnderWay | null = null;
  #stopped = true;
  /** How many times upkeep or its notes were switched on: a skip of an earlier one settles nothing. */
  #switchedOn = 0;
  #skipping: { time: number; done: Promise<void> } | null = null;
  /** What the person was last told, to tell only of changes; null before the first reading. */
  #told: string | null = null;

  constructor(options: MemoryUpkeepOptions) {
    this.#options = options;
    this.#store = options.store;
  }

  start(): void {
    if (!this.#options.runs || this.#timer) return;
    this.#stopped = false;
    // What is there now is no news.
    void this.#tell();
    this.#timer = setInterval(() => this.#lookAround(), MEMORY_UPKEEP_LOOK_MS);
    this.#timer.unref?.();
  }

  /**
   * Cuts off the run under way, in the step it is called, and settles once its cost is written
   * down: that takes a file write, not an answer of the model. Never rejects, never waits long.
   */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.interrupt();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, MEMORY_SETTLE_WAIT_MS);
    });
    await Promise.race([Promise.all([this.#look, this.#passes, this.#skipping?.done]), late]);
    clearTimeout(timer);
  }

  /** Settles once every change of the file asked for so far is written. */
  async flush(): Promise<void> {
    await this.#store.read();
  }

  /** Something was said to or by the agent, and its turn is over: there may be something to note. */
  turnEnded(botId: string): void {
    if (!this.#options.runs) return;
    this.#waiting.add(botId);
    // Jobs that wait for their hour must not keep what was just said from being read.
    if (this.#held.get(botId)?.notes === false) this.#held.delete(botId);
    void this.#store.setWaiting(botId, true);
  }

  /** Why the requests for this provider wait; null when they do not. */
  holding(provider: AgentProviderId): MemoryWorkHold | null {
    return this.#providerHolds.get(provider)?.reason ?? null;
  }

  workingFor(botId: string): boolean {
    return this.#current?.botId === botId;
  }

  /** The agent, or any, has something else to do: its run ends now and writes nothing. */
  interrupt(botId?: string): void {
    if (botId === undefined || this.workingFor(botId)) this.#current?.controller.abort();
  }

  /** The agent was deleted. Today's cost stays, without saying whose it was. */
  async forget(botId: string): Promise<void> {
    this.interrupt(botId);
    this.#waiting.delete(botId);
    this.#held.delete(botId);
    this.#sharesSpent.delete(botId);
    await this.#store.forget(botId);
  }

  read(): Promise<MemoryWorkView> {
    return this.#store.read();
  }

  /**
   * Changes the person's settings; rejects as the store does, and then nothing changed. Switched
   * off or on, the run under way ends; when only notes are, one for labels goes on. Switched on, it
   * starts from here: what was said while it was off is never read.
   */
  async update(change: Partial<MemoryWorkSettings>): Promise<MemoryWorkView> {
    const turnedOn = change.enabled === true || change.notes === true;
    if (change.enabled === false) this.interrupt();
    if (change.notes === false && this.#current?.work === "notes") this.interrupt();
    if (turnedOn) this.#switchedOn += 1;
    const view = await this.#store.updateSettings(change, turnedOn ? this.#options.recorded() : []);
    // A pass that looked before this change does not know from when on it may read.
    const { found, work } = this.#current ?? {};
    if (found) {
      const { upkeep, notes } = switchesOf(view);
      if (found.upkeep !== upkeep || (work === "notes" && found.notes !== notes)) this.interrupt();
    }
    void this.#tell();
    // Not waited for: until an agent's turn comes here, it has no run.
    if (turnedOn) void this.#skipWhatWasOff();
    return view;
  }

  /**
   * Test seam: runs the agent's passes now, without the five minutes and without the wait after a
   * failure, until there is nothing more to read or no budget. Everything else holds. `ended` is
   * told the code of the last pass: when no run is returned, it is why nothing was sent.
   */
  async run(
    botId: string,
    { includeSeeds = false, ended }: MemoryUpkeepRunOptions = {},
  ): Promise<MemoryUpkeepRun[]> {
    const runs: MemoryUpkeepRun[] = [];
    for (;;) {
      const passed = await this.#pass(botId, { now: true, includeSeeds });
      if (!passed && !runs.length) throw new Error("The agent is not idle.");
      if (passed) runs.push(...passed.runs);
      if (passed?.more) continue;
      if (passed) ended?.(passed.code);
      return runs;
    }
  }

  /**
   * Test seam: settles once the look under way is over, with every pass it runs, and at once when
   * there is none. Only the timer starts a look, and a look waits for its own passes: nothing it
   * does to an agent outlives it. Never rejects.
   */
  async looked(): Promise<void> {
    await this.#look;
  }

  #lookAround(): void {
    if (this.#look || this.#stopped) return;
    this.#look = this.#lookOnce()
      .catch(() => console.warn("Memory upkeep failed (internal)."))
      .finally(() => {
        this.#look = null;
      });
  }

  async #lookOnce(): Promise<void> {
    // A new day shows here.
    await this.#tell();
    const view = await this.#store.retried();
    if (!view.usable || !view.settings.enabled) return;
    for (const botId of view.waiting) {
      if (this.#options.target(botId)) this.#waiting.add(botId);
      else await this.#store.forget(botId);
    }
    for (const botId of [...this.#waiting]) {
      if (this.#stopped) return;
      const provider = this.#options.target(botId)?.provider;
      // An agent whose provider is never asked costs nothing, and what it was told must be marked
      // today.
      if (provider && !this.#options.unsupported?.(provider) && this.#isWaitedFor(provider)) {
        continue;
      }
      if (this.#isHeld(botId, view)) continue;
      const code = (await this.#pass(botId, { now: false, includeSeeds: false }))?.code;
      if (code === "off" || code === "unusable") return;
    }
    // Last: by now it is known who found nothing to ask for before tomorrow.
    this.#endOldHolds(view);
  }

  /** Whether nobody tries this provider yet. A clock set back does not make a wait longer. */
  #isWaitedFor(provider: AgentProviderId): boolean {
    const hold = this.#providerHolds.get(provider);
    const now = this.#options.now();
    return hold !== undefined && now >= hold.from && now < hold.until;
  }

  #hold(provider: AgentProviderId, reason: MemoryWorkHold): void {
    const before = this.#providerHolds.get(provider)?.reason;
    const from = this.#options.now();
    this.#providerHolds.set(provider, { reason, from, until: from + MEMORY_UPKEEP_HELD_MS });
    if (before === reason) return;
    console.warn(`Memory upkeep is waiting (${reason}).`);
    void this.#tell();
  }

  #endHold(provider: AgentProviderId): void {
    if (this.#providerHolds.delete(provider)) void this.#tell();
  }

  /** Forgets the reasons that no attempt will look at again: nobody waits, or not before tomorrow. */
  #endOldHolds(view: MemoryWorkView): void {
    const waited = new Set(
      [...this.#waiting]
        .filter(
          (botId) => !(this.#isHeld(botId, view) && this.#held.get(botId)?.until === Infinity),
        )
        .map((botId) => this.#options.target(botId)?.provider),
    );
    for (const provider of [...this.#providerHolds.keys()]) {
      if (!this.#isWaitedFor(provider) && !waited.has(provider)) this.#endHold(provider);
    }
  }

  /** A clock set back does not make a wait longer. */
  #isHeld(botId: string, view: MemoryWorkView): boolean {
    const hold = this.#held.get(botId);
    const now = this.#options.now();
    const provider = this.#options.target(botId)?.provider;
    if (
      hold &&
      now >= hold.from &&
      now < hold.until &&
      (Number.isFinite(hold.until) || (provider && hold.share === shareOf(view, provider)))
    ) {
      return true;
    }
    this.#held.delete(botId);
    return false;
  }

  /** One turn of the line for one agent once those before it ended; null when it is not idle by then. */
  #pass(botId: string, how: { now: boolean; includeSeeds: boolean }): Promise<Passed | null> {
    const pass = this.#passes.then(() => this.#passOnce(botId, how));
    this.#passes = pass.catch(() => undefined);
    return pass;
  }

  async #passOnce(
    botId: string,
    how: { now: boolean; includeSeeds: boolean },
  ): Promise<Passed | null> {
    const { memory, now, timeZone, target, idle, prepare, generate, observe } = this.#options;
    const to = target(botId);
    if (this.#stopped || !to || !idle(botId)) return null;
    const { provider } = to;
    const controller = new AbortController();
    const { signal } = controller;
    const stillIdle = () =>
      !signal.aborted &&
      target(botId)?.provider === provider &&
      idle(botId) &&
      (how.now || memory.quietFor(botId, MEMORY_UPKEEP_QUIET_MS));
    // From here on a message for the agent cuts this off.
    const current: PassUnderWay = { botId, controller };
    this.#current = current;
    let result: MemoryWorkResult;
    let labelled: LabelsResult | null = null;
    let entryIds: number[] = [];
    let share: string;
    const times = { notes: { startedAt: 0, endedAt: 0 }, labels: { startedAt: 0, endedAt: 0 } };
    try {
      await this.#skipWhatWasOff();
      const view = await this.#store.retried();
      if (view.usable && view.starting?.includes(botId)) return null;
      current.found = switchesOf(view);
      // Off, or without its file, the account says so, as for any other request.
      const isOn = view.usable && view.settings.enabled;
      const notesOff = isOn && !view.settings.notes;
      current.work = notesOff ? "labels" : "notes";
      share = shareOf(view, provider);
      // A record that cannot be opened is for the pass to tell.
      const opened = await memory.openForWork(botId);
      if (opened && !stillIdle()) return null;
      // A turn that ends from here on puts it back.
      this.#waiting.delete(botId);
      const registro = memory.workRecord(botId);
      const reach = await this.#reachOf(provider, registro, view, opened);
      const pass = {
        botId,
        registro,
        provider,
        model: to.model,
        prepare:
          prepare &&
          ((request: Parameters<NonNullable<MemoryWorkPass["prepare"]>>[0]) => {
            const making = prepare(provider, { model: to.model.model, ...request });
            return making === null
              ? null
              : making.then((made) => {
                  if (typeof made !== "string") this.#endHold(provider);
                  return made;
                });
          }),
        generate: (request: Parameters<MemoryWorkGenerator>[0]) => generate(provider, request),
        now,
        timeZone,
        signal,
        stillIdle,
        includeSeeds: how.includeSeeds,
      };
      // Once the notes of one agent did not fit in today, no other's are even read.
      const limited = view.usable && view.limitReached && !how.now;
      const skipped = reach.code ?? (notesOff ? "notes_off" : limited ? "limit" : null);
      if (!skipped) {
        result = await runMemoryWork({
          ...pass,
          switchedOn: reach.notes,
          store: this.#account(view, times.notes),
          ignoreRetryWait: how.now,
          onSent: (sent) => {
            entryIds = sent;
          },
        });
      } else if (signal.aborted) {
        result = { ...noLabels(to.model.model), outcome: "stopped", more: true };
      } else {
        const more = reach.code ? !reach.marked : skipped === "limit";
        result = { ...noLabels(to.model.model), code: skipped, more };
      }
      if (isOn && result.outcome !== "stopped" && !NO_LABELS_AFTER.has(result.code)) {
        current.work = "labels";
        labelled = await this.#labelsOnce(view, {
          ...pass,
          switchedOn: reach.labels,
          store: this.#account(view, times.labels),
          ignoreWaits: how.now,
        });
      }
    } finally {
      this.#current = null;
    }
    const hold = [result.code, labelled?.code ?? null].find(isHold);
    if (hold) this.#hold(provider, hold);
    const unread = result.code === "record_unavailable";
    if (result.outcome === "failed" || unread) {
      console.warn(`Memory upkeep failed (${result.code ?? "unknown"}).`);
    }
    if (labelled?.outcome === "failed" || labelled?.code === "record_unavailable") {
      console.warn(`Memory upkeep failed (${labelled.code ?? "unknown"}).`);
    }
    const runs: MemoryUpkeepRun[] = [];
    if (result.runId !== null) {
      const run = { ...result, ...times.notes, runId: result.runId, botId, provider, entryIds };
      runs.push({ ...run, work: "notes" });
    }
    if (labelled && labelled.runId !== null) {
      const run = { ...labelled, ...times.labels, runId: labelled.runId, botId, provider };
      runs.push({ ...run, work: "labels" });
    }
    const limited = result.code === "limit";
    let notesFrom = result.more ? (result.retryAt ?? 0) : null;
    // One that cannot be read now may be later.
    if (unread) notesFrom = now() + MEMORY_WORK_RETRY_MS;
    // Tomorrow, or with another limit.
    else if (limited) notesFrom = Number.POSITIVE_INFINITY;
    const jobsFrom = labelled?.more ? (signal.aborted ? 0 : (labelled.retryAt ?? 0)) : null;
    const pending = [notesFrom, jobsFrom].filter((from) => from !== null);
    const until = Math.min(...pending);
    // Until the first of the two: the other then only looks, and asks for nothing.
    if (pending.length && until > 0) {
      const notes = notesFrom !== null && !limited;
      this.#held.set(botId, { from: now(), until, share, notes });
    } else this.#held.delete(botId);
    if (!target(botId)) await this.forget(botId);
    else {
      // Served, it goes last in the line: the others come first. One that was not, as at the limit,
      // stays first, also when its jobs got their labels.
      const last = runs.length > 0 && !limited;
      if (pending.length) {
        const others = [...this.#waiting].filter((id) => id !== botId);
        this.#waiting.clear();
        for (const id of last ? [...others, botId] : [botId, ...others]) this.#waiting.add(id);
      }
      await this.#store.setWaiting(botId, this.#waiting.has(botId), { last });
    }
    for (const run of runs) {
      try {
        observe?.(run);
      } catch {
        // A test that watches never changes what it watches.
      }
    }
    const cutOff = runs.some(({ outcome }) => outcome === "stopped");
    // Labels that do not fit either say less than the limit does.
    const ofLabels =
      labelled &&
      (labelled.code || labelled.outcome !== "skipped") &&
      !(limited && labelled.code === "share");
    return {
      runs,
      code: labelled && ofLabels ? labelled.code : result.code,
      more: !cutOff && runs.some(({ more }) => more),
    };
  }

  /**
   * From when on what was said to the agent may be sent, for notes and for labels, or the code of
   * why nothing may be. A provider that is never asked leaves its mark in the record: `marked`,
   * unless that failed.
   */
  async #reachOf(
    provider: AgentProviderId,
    registro: UpkeepRegistro,
    view: MemoryWorkView,
    opened: boolean,
  ): Promise<{
    notes: MemorySentFrom | null;
    labels: MemorySentFrom | null;
    code: MemoryWorkCode | null;
    marked: boolean;
  }> {
    const on = {
      notes: view.usable ? notesSince(view) : null,
      labels: view.usable ? (view.switchedOn ?? null) : null,
    };
    const code = this.#options.unsupported?.(provider) ?? null;
    const instant = { at: Math.floor(this.#options.now()), systemAt: Date.now() };
    if (code) {
      if (!opened) return { ...on, code: "record_unavailable", marked: false };
      const marked = await markUnsupported(registro, instant).then(
        () => true,
        () => false,
      );
      return { ...on, code, marked };
    }
    try {
      const notes = await sentFrom(registro, on.notes, instant);
      const labels = await sentFrom(registro, on.labels, instant);
      return { notes, labels, code: null, marked: false };
    } catch {
      // Nobody knows what may be sent.
      return { ...on, code: "record_unavailable", marked: false };
    }
  }

  /** The day's account for one run: `times` gets when it began and ended. */
  #account(
    view: MemoryWorkView,
    times: { startedAt: number; endedAt: number },
  ): Pick<MemoryWorkStore, "reserve" | "settle"> {
    const { now } = this.#options;
    return {
      reserve: async (run) => {
        // Without the file nobody knows what was said while upkeep was off, also if it works
        // again by now.
        const reserved = view.usable
          ? await this.#store.reserve(run)
          : ({ ok: false, reason: "unusable" } as const);
        times.startedAt = now();
        times.endedAt = times.startedAt;
        void this.#tell();
        return reserved;
      },
      settle: async (id, settlement) => {
        const settled = await this.#store.settle(id, settlement);
        times.endedAt = now();
        void this.#tell();
        return settled;
      },
    };
  }

  /**
   * Labels for the agent's jobs that are due, in one request at most. Null when jobs are not
   * remembered; then nothing of them is read.
   */
  async #labelsOnce(view: MemoryWorkView, pass: LabelPass): Promise<LabelsResult | null> {
    const { botId, provider, now, signal, stillIdle } = pass;
    const { jobs } = this.#options;
    if (!jobs) return null;
    const none = noLabels(pass.model.model);
    if (!stillIdle()) return { ...none, outcome: "stopped", more: true };
    // Held without an end: `#isHeld` sees when a day, a limit or a provider is another one.
    const spent: LabelsResult = {
      ...none,
      code: "share",
      more: true,
      retryAt: Number.POSITIVE_INFINITY,
    };
    const share = shareOf(view, provider);
    if (this.#sharesSpent.get(botId) === share) return spent;
    // A job that ended while nobody looked must be there to be labelled.
    const { code } = await jobs.buildJobs(botId);
    if (signal.aborted) return { ...none, outcome: "stopped", more: true };
    // The log said why.
    if (code) return { ...none, more: true, retryAt: now() + MEMORY_WORK_RETRY_MS };
    const labelled = await runLabels(pass);
    if (labelled.code !== "share") return labelled;
    this.#sharesSpent.set(botId, share);
    return spent;
  }

  /**
   * Puts the cursor of every agent that is still to start past what was said before upkeep, or its
   * notes, were switched on, and no further. One whose record cannot be used stays where it is,
   * without a run, and is tried again. Never rejects.
   */
  #skipWhatWasOff(): Promise<void> {
    const time = this.#switchedOn;
    // Once for each time it is switched on.
    if (this.#skipping?.time === time) return this.#skipping.done;
    const skipping = { time, done: this.#skipOnce(time) };
    this.#skipping = skipping;
    void skipping.done.then(() => {
      if (this.#skipping === skipping) this.#skipping = null;
    });
    return skipping.done;
  }

  async #skipOnce(time: number): Promise<void> {
    const view = await this.#store.read();
    if (!view.usable) return;
    for (const botId of view.starting ?? []) {
      if (this.#stopped) return;
      if (!this.#options.target(botId)) await this.#store.forget(botId);
      else if (await this.#options.memory.skipUnread(botId, notesSince(view))) {
        // Switched off and on again meanwhile: what was said until then is to be passed too.
        if (time !== this.#switchedOn) return;
        await this.#store.setStarted(botId);
      }
    }
  }

  /** Why upkeep asks nothing of a provider that an agent uses, for each one that it cannot ask. */
  #blocked(): string[] {
    const { recorded, target, unsupported } = this.#options;
    const used = new Set(recorded().map((botId) => target(botId)?.provider));
    return AGENT_PROVIDER_IDS.flatMap((provider) => {
      const reason = used.has(provider)
        ? (unsupported?.(provider) ?? this.holding(provider))
        : this.holding(provider);
      return reason ? [`${provider} ${reason}`] : [];
    });
  }

  /** Tells that what the person is shown changed, if it did since the last time. */
  async #tell(): Promise<void> {
    const view = await this.#store.read();
    // Which agents wait is not shown, but why a provider's do is.
    const shown = view.usable
      ? {
          ...view,
          waiting: null,
          starting: undefined,
          switchedOn: undefined,
          notesOn: undefined,
        }
      : view;
    const now = JSON.stringify([shown, this.#blocked()]);
    const before = this.#told;
    this.#told = now;
    if (before === null || before === now) return;
    try {
      this.#options.changed();
    } catch {
      // Whoever listens never stops upkeep.
    }
  }
}

// --- One request for labels ----------------------------------------------------------------------

interface LabelPass
  extends Pick<
    MemoryWorkPass,
    | "botId"
    | "provider"
    | "model"
    | "prepare"
    | "generate"
    | "store"
    | "now"
    | "timeZone"
    | "stillIdle"
  > {
  registro: LabelRegistro;
  signal: AbortSignal;
  switchedOn: MemorySentFrom | null;
  includeSeeds: boolean;
  /** Neither the hour nor the wait after a failure holds a job back. */
  ignoreWaits: boolean;
}

/**
 * What a pass for labels did. `more`: a job is waiting for its label. `retryAt`: from when on it
 * may be asked for; null with `more` is now.
 */
type LabelsResult = MemoryWorkResult & Pick<MemoryLabelsRun, "entryIds" | "labels" | "refused">;

function noLabels(model: string): LabelsResult {
  return {
    outcome: "skipped",
    code: null,
    runId: null,
    model,
    accepted: 0,
    discarded: {},
    inputTokens: 0,
    outputTokens: 0,
    estimated: false,
    requestChars: 0,
    answerChars: 0,
    entries: 0,
    more: false,
    retryAt: null,
    entryIds: [],
    labels: [],
    refused: [],
  };
}

/** What a refusal for the share of labels holds for. */
function shareOf(view: MemoryWorkView, provider: AgentProviderId): string {
  return JSON.stringify([provider, view.usable && view.day, view.settings?.dailyLimitTokens]);
}

/** Asks for the labels of the jobs that are due, once at most. Never rejects. */
async function runLabels(pass: LabelPass): Promise<LabelsResult> {
  const { registro, signal, now, provider, model, includeSeeds, ignoreWaits } = pass;
  const result = noLabels(model.model);
  const stopped = (): LabelsResult => ({ ...result, outcome: "stopped", more: true });
  const unread = (): Pick<LabelsResult, "more" | "retryAt"> => ({
    more: true,
    retryAt: now() + MEMORY_WORK_RETRY_MS,
  });
  const dueNow = () => labelsDue(registro, { now: now(), ignoreWaits, includeSeeds });
  let request: LabelRequest;
  try {
    for (;;) {
      const due = await dueNow();
      if (signal.aborted) return stopped();
      if (!due.jobs.length) return { ...result, more: due.dueAt !== null, retryAt: due.dueAt };
      request = await labelRequest(registro, due, {
        provider,
        now: now(),
        timeZone: pass.timeZone,
        switchedOn: pass.switchedOn,
        includeSeeds,
        signal,
      });
      // Whatever follows: these are never to be read again.
      await storeLabels(registro, request.withheld, { now });
      if (signal.aborted) return stopped();
      if (request.jobs.length) break;
      // All it looked at are never sent, and there may be others. With none of those, they are gone.
      if (!request.withheld.tries.length) return result;
    }
  } catch {
    // Nothing was sent yet.
    return signal.aborted ? stopped() : { ...result, code: "record_unavailable", ...unread() };
  }

  const ready = await madeReady(pass, request.system);
  if (ready === "stopped") return stopped();
  // No job loses a try: each is asked for again as it is.
  if (typeof ready === "string") return { ...result, code: ready, more: true };
  try {
    const reserved = await pass.store.reserve({
      botId: pass.botId,
      provider,
      model: model.model,
      estimate: request.estimate,
      work: "labels",
      share: PROCESS_LABEL_SHARE,
    });
    if (!reserved.ok) return { ...result, code: reserved.reason, more: true };
    result.runId = reserved.id;
    result.requestChars = request.chars;
    if (ready.seal) result.seal = ready.seal;
    await askForLabels({ ...pass, generate: ready.generate }, reserved.id, request, result);
  } finally {
    // Sent or not. When it was sent and ended, it is released already.
    await ready.release();
  }
  if (result.outcome === "stopped") return { ...result, more: true };
  try {
    const due = await dueNow();
    return { ...result, more: due.jobs.length > 0 || due.dueAt !== null, retryAt: due.dueAt };
  } catch {
    return { ...result, ...unread() };
  }
}

/** From the call to the write. The run is on the day's account: it is settled whatever happens. */
async function askForLabels(
  pass: LabelPass,
  runId: string,
  request: LabelRequest,
  result: LabelsResult,
): Promise<void> {
  const { registro, signal, now, stillIdle } = pass;
  const told: { usage: ReturnType<typeof readUsage> } = { usage: null };
  let sent = false;
  try {
    // While it was being written down the agent may have been needed.
    if (signal.aborted) throw new MemoryWorkStopped();
    sent = true;
    result.entryIds = request.entryIds;
    result.entries = request.entryIds.length;
    const answer = await generated(pass, request, (usage) => {
      told.usage ??= readUsage(usage);
    });
    result.answerChars = answer.length;
    if (signal.aborted) throw new MemoryWorkStopped();
    const reading = await readLabels(registro, request, answer).catch(() => {
      throw new MemoryWorkFailure("write_failed");
    });
    const stored = await storeLabels(registro, reading.changes, { now, stillIdle, runId });
    if (stored === "stopped") throw new MemoryWorkStopped();
    const written = stored === "write_failed" ? [] : stored;
    result.code = stored === "write_failed" ? stored : reading.code;
    if (result.code) result.outcome = "failed";
    else {
      const { refused } = reading;
      // Only what is in the record now: a job labelled by another meanwhile keeps that label.
      const labels = reading.labels.filter(({ job }) => written.includes(job));
      result.outcome = labels.length ? "done" : "nothing";
      result.labels = labels;
      result.refused = refused;
      result.accepted = labels.length;
      for (const { code } of refused) result.discarded[code] = (result.discarded[code] ?? 0) + 1;
    }
  } catch (error) {
    if (error instanceof MemoryWorkStopped || signal.aborted) result.outcome = "stopped";
    else {
      const code = error instanceof MemoryWorkFailure ? error.code : "internal";
      result.outcome = "failed";
      result.code = code;
      await storeLabels(registro, failedLabels(request, code), { now });
    }
  }
  if (told.usage) Object.assign(result, told.usage);
  else if (sent) {
    // As for notes: cut or not reported, it was not cheaper than what was set aside.
    result.inputTokens = request.estimate;
    result.outputTokens = tokensFor(result.answerChars);
    result.estimated = true;
  }
  await pass.store.settle(runId, {
    outcome: result.outcome,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    estimated: result.estimated,
    accepted: result.accepted,
    discarded: result.refused.length,
  });
}
