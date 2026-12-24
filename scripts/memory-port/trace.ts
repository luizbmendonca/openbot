import { closeSync, mkdirSync, openSync, rmSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { MemoryEvent } from "../../src/backend/memory/events";
import { BASTION_MEMORY_NAMESPACE } from "../../src/backend/memory/memory-tools";
import type { CallUsage, Compaction } from "./traffic";

export const TRACE_KINDS = [
  "start",
  "seed",
  "turn",
  "probe",
  "action",
  "compact-request",
  "recall",
  "session-replacement",
  "upgrade",
  "unsupported",
  "error",
  "end",
] as const;
export type TraceKind = (typeof TRACE_KINDS)[number];

/** A tool call of an answer, in the order the agent made them. */
export interface TracedToolCall {
  /** `search`, `open` or `timeline` for a memory tool; else the tool's whole name. */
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
  usage?: CallUsage | null;
  nativeCompactions?: number;
  compactions?: Compaction[];
  memoryToolCalls?: TracedToolCall[];
  toolCalls?: TracedToolCall[];
  prior?: string | null;
  current?: string | null;
  reason?: string;
  [extra: string]: unknown;
}

const MEMORY_PREFIX = `${BASTION_MEMORY_NAMESPACE}.`;

export function tracedToolCall(
  tool: string,
  args: unknown,
  outcome: { success: boolean | null; text: string | null },
  ms: number | null,
): TracedToolCall {
  return {
    command: tool.startsWith(MEMORY_PREFIX) ? tool.slice(MEMORY_PREFIX.length) : tool,
    args,
    ...outcome,
    ms,
    bytes: outcome.text === null ? null : Buffer.byteLength(outcome.text),
  };
}

const isMemoryTool = (tool: string) => tool.startsWith(MEMORY_PREFIX);

/** Splits calls into what the agent asked its memory and what else it used. */
export function splitToolCalls(calls: ReadonlyArray<{ tool: string; call: TracedToolCall }>): {
  memoryToolCalls: TracedToolCall[];
  toolCalls: TracedToolCall[];
} {
  const of = (memory: boolean) =>
    calls.filter(({ tool }) => isMemoryTool(tool) === memory).map(({ call }) => call);
  return { memoryToolCalls: of(true), toolCalls: of(false) };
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
