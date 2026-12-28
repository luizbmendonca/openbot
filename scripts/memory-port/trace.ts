import { closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { ToolsRecovery } from "../../src/backend/memory/agent-memory";
import type { MemoryEvent } from "../../src/backend/memory/events";
import { BASTION_MEMORY_NAMESPACE } from "../../src/backend/memory/memory-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "../../src/backend/memory/notebook-tools";
import type { Exposure } from "./exposure";
import type { CallUsage, Compaction } from "./traffic";

export const TRACE_KINDS = [
  "start",
  "seed",
  "jobs",
  "turn",
  "probe",
  "action",
  "compact-request",
  "recall",
  "upkeep",
  "session-replacement",
  "upgrade",
  "unsupported",
  "error",
  "end",
] as const;
export type TraceKind = (typeof TRACE_KINDS)[number];

/** A tool call of an answer, in the order the agent made them. */
export interface TracedToolCall {
  /** `search` for a memory tool, `note` for a notebook tool; else the tool's whole name. */
  command: string;
  args: unknown;
  /** Null when the call has no result: the turn ended first. */
  success: boolean | null;
  text: string | null;
  ms: number | null;
  bytes: number | null;
}

/** What a trace record may hold besides `kind`, `n`, `arm`, `provider`, `model` and `clock`. */
export interface TraceFields {
  line?: number;
  id?: string | null;
  turnId?: string | null;
  nativeThread?: string | null;
  mainThread?: string | null;
  status?: string;
  latencyMs?: number;
  modelReply?: string | null;
  bytes?: number | null;
  wireSha256?: string | null;
  /** A run of upkeep has only what it used. */
  usage?: CallUsage | { inputTokens: number; outputTokens: number } | null;
  /**
   * Of a run of upkeep on Codex: how many tool servers Codex listed for its request, all of them
   * off, and how long it took to know.
   */
  seal?: { servers: number; ms: number };
  exposed?: Exposure[];
  nativeCompactions?: number;
  inferredCompactions?: number;
  compactions?: Compaction[];
  memoryToolCalls?: TracedToolCall[];
  notebookToolCalls?: TracedToolCall[];
  toolCalls?: TracedToolCall[];
  jobsOpened?: number[];
  /** What an `upgrade` with a new record brought back of the tools used before it. */
  recovered?: {
    state: Exclude<ToolsRecovery["state"], "known"> | "none";
    calls: number;
    results: number;
  };
  prior?: string | null;
  current?: string | null;
  reason?: string;
  [extra: string]: unknown;
}

/** Bastion's own memory tools, by the list of a record that has their calls. */
const OWN_TOOLS = {
  memoryToolCalls: `${BASTION_MEMORY_NAMESPACE}.`,
  notebookToolCalls: `${BASTION_NOTEBOOK_NAMESPACE}.`,
} as const;

function listOf(tool: string): keyof SplitToolCalls {
  if (tool.startsWith(OWN_TOOLS.memoryToolCalls)) return "memoryToolCalls";
  return tool.startsWith(OWN_TOOLS.notebookToolCalls) ? "notebookToolCalls" : "toolCalls";
}

export function tracedToolCall(
  tool: string,
  args: unknown,
  outcome: { success: boolean | null; text: string | null },
  ms: number | null,
): TracedToolCall {
  const list = listOf(tool);
  return {
    command: list === "toolCalls" ? tool : tool.slice(OWN_TOOLS[list].length),
    args,
    ...outcome,
    ms,
    bytes: outcome.text === null ? null : Buffer.byteLength(outcome.text),
  };
}

export interface SplitToolCalls {
  memoryToolCalls: TracedToolCall[];
  notebookToolCalls: TracedToolCall[];
  toolCalls: TracedToolCall[];
}

/** Splits calls into what the agent asked its memory, its notebook, and what else it used. */
export function splitToolCalls(
  calls: ReadonlyArray<{ tool: string; call: TracedToolCall }>,
): SplitToolCalls {
  const split: SplitToolCalls = { memoryToolCalls: [], notebookToolCalls: [], toolCalls: [] };
  for (const { tool, call } of calls) split[listOf(tool)].push(call);
  return split;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The tool calls of one turn as the agent's memory record holds them, its lookups included. */
export function recordedToolCalls(
  events: readonly MemoryEvent[],
  timeOf: (callId: string) => number | null,
): ReturnType<typeof splitToolCalls> {
  // A provider that tells again of a memory tool Bastion answered: the same call, not another.
  const told = events.filter((event) => !(event.visibility === "trace" && event.meta.native));
  return splitToolCalls(
    told
      .filter((event) => event.kind === "tool_call")
      .map((event) => {
        const result = told.find(
          (other) => other.kind === "tool_result" && other.callId === event.callId,
        );
        const tool = event.tool ?? "tool";
        const outcome = {
          success: result ? result.meta.isError !== true : null,
          text: result?.text ?? null,
        };
        const ms =
          (event.callId ? timeOf(event.callId) : null) ?? (result ? result.at - event.at : null);
        return { tool, call: tracedToolCall(tool, parsed(event.text), outcome, ms) };
      }),
  );
}

/** The names of environment variables whose values are secrets, whoever set them. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE/i;

/** The secrets in this process's environment, as they read inside JSON. */
export function environmentSecrets(environment: NodeJS.ProcessEnv): string[] {
  return Object.entries(environment)
    .filter(([name, value]) => SECRET_NAME.test(name) && (value?.length ?? 0) >= 8)
    .map(([, value]) => JSON.stringify(value).slice(1, -1))
    .sort((left, right) => right.length - left.length);
}

/**
 * Writes the trace, one JSON object a line, each on the disk before the next call starts: a run
 * that is cut off keeps what it had. An agent can print its environment through a shell, so the
 * secrets in it are replaced wherever they would show.
 */
export class TraceWriter {
  readonly #path: string;
  readonly #file: number;
  readonly #secrets: string[];

  constructor(path: string, environment: NodeJS.ProcessEnv = process.env) {
    this.#path = path;
    mkdirSync(dirname(path), { recursive: true });
    // Never over a file that is there: an earlier trace is evidence.
    this.#file = openSync(path, "wx", 0o600);
    this.#secrets = environmentSecrets(environment);
  }

  write(record: Record<string, unknown>): void {
    let line = JSON.stringify(record);
    for (const secret of this.#secrets) line = line.replaceAll(secret, "[environment secret]");
    writeSync(this.#file, `${line}\n`);
  }

  close(): void {
    closeSync(this.#file);
  }

  /** Takes back the file of a run that never began: this one made it, and nothing is in it. */
  discard(): void {
    rmSync(this.#path, { force: true });
  }
}
