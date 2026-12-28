import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { type AgentModelId, isAgentModel } from "../../src/shared/ipc";
import { AGENT_PROVIDER_IDS, providerOfModel } from "../../src/shared/providers";

/*
 * What a test script may say, and nothing else: every line is checked before the first provider
 * call, so a mistake in line 300 does not cost 299 turns.
 */

/** A mistake in the command, the configuration or the script: nothing was run. */
export class PortUsageError extends Error {}

export const ARMS = [
  "busca",
  "busca-retomada",
  "completo",
  "completo-lembrancas",
  "padrao",
  "padrao-sem-rotulos",
  "nativo",
  "contexto-cheio",
  "oraculo",
] as const;
export type Arm = (typeof ARMS)[number];

/** What an arm gives the agent of Bastion's memory. */
export interface ArmMemory {
  search: boolean;
  notice: boolean;
  notebook: boolean;
  /** The memories of the jobs it did, and what tells it of them. */
  processes: boolean;
  /** Memory upkeep names those jobs, outside the conversation. */
  labels: boolean;
  /** Memory upkeep proposes notes, outside the conversation. */
  notes: boolean;
}

/** The arm has memory upkeep: requests to a small model while the agent is idle. */
export function hasUpkeep({ labels, notes }: Pick<ArmMemory, "labels" | "notes">): boolean {
  return labels || notes;
}

const NO_MEMORY: ArmMemory = {
  search: false,
  notice: false,
  notebook: false,
  processes: false,
  labels: false,
  notes: false,
};
const COMPLETE: ArmMemory = {
  search: true,
  notice: true,
  notebook: true,
  processes: false,
  labels: false,
  notes: true,
};
/** What the app gives an agent when the person changed no setting. */
const DEFAULT: ArmMemory = {
  search: true,
  notice: true,
  notebook: true,
  processes: true,
  labels: true,
  notes: false,
};

export const ARM_MEMORY: Readonly<Record<Arm, ArmMemory>> = {
  busca: { ...NO_MEMORY, search: true },
  "busca-retomada": { ...NO_MEMORY, search: true, notice: true },
  completo: COMPLETE,
  "completo-lembrancas": { ...COMPLETE, processes: true, labels: true },
  padrao: DEFAULT,
  "padrao-sem-rotulos": { ...DEFAULT, labels: false },
  nativo: NO_MEMORY,
  "contexto-cheio": NO_MEMORY,
  oraculo: NO_MEMORY,
};

export const LATER_EVENTS: Readonly<Record<string, string>> = {
  correct: "phase 04 (correcting memory)",
  withdraw: "phase 04 (withdrawing memory)",
  delete: "phase 04 (deleting memory)",
};

export type ProviderId = (typeof AGENT_PROVIDER_IDS)[number];

export const SCENARIO_NAMESPACE = "scenario";
export const ACTION_TOOL = "act";

/** What a `recall` can ask: the memory tools, and `jobs`, the memories of jobs as they are kept. */
export const RECALL_TOOLS = ["search", "open", "timeline", "jobs"] as const;

/** What the fakes do in a turn, with `--fake` only. A real provider is never told of it. */
export interface FakeStep {
  answer?: string;
  /** The turn makes its calls and does not end until it is stopped. */
  hold?: boolean;
  /** The turn fails with this message of the provider's, before it calls or answers anything. */
  fail?: string;
  calls?: Array<FakeCall | FakeCompaction>;
}

/**
 * `namespace` is `bastion_memory` when absent. With `output`, the call is of the shell Codex itself
 * has: `arguments.command` is what it runs and `output` what it prints.
 */
export interface FakeCall {
  namespace?: string;
  tool: string;
  arguments: unknown;
  output?: string;
}

/** The provider compacts the context by itself at this point of the turn. */
export interface FakeCompaction {
  compacts: true;
}

/** What the fakes answer the requests of memory upkeep in an `idle`, with `--fake` only. */
export interface FakeWork {
  /**
   * A text is answered as it is to the requests for notes. No operations and no labels when absent.
   * `operations`: those proposed; one without `source_id` gets the number of the newest entry that
   * holds its `quote`.
   * `labels`: those given to jobs. One without `job` gets the number of the newest job whose request
   * holds its `request`, and what it says in `said` without `source_id` the number of the newest
   * message about that job, or else the newest entry, that holds its `quote`. A text is answered as
   * it is.
   */
  answer?:
    | string
    | {
        operations?: Array<Record<string, unknown>>;
        labels?: string | Array<Record<string, unknown>>;
      };
  /** What the provider says it used; it says nothing when absent. */
  usage?: { inputTokens: number; outputTokens: number };
  /** The request fails. */
  fail?: boolean;
}

export const SEED_AUTHORS = [
  "person",
  "agent",
  "tool",
  "other_agent",
  "routine",
  "research",
] as const;

export interface SeedLine {
  at: string | number;
  who: (typeof SEED_AUTHORS)[number];
  text: string;
  /** `who: "tool"`: the tool's name, and its arguments when its call is to be recorded too. */
  tool?: string;
  args?: unknown;
  /** `who: "other_agent"`: its name. */
  name?: string;
}

interface Asked {
  text: string;
  /** What the `oraculo` arm puts before the text. The other arms ignore it. */
  evidence?: string;
  fake?: FakeStep;
}

export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** One result a call, in order; the last one is given again. */
  results: string[];
  /** The first case whose `args` are all in the call's arguments answers it, before `results`. */
  cases: Array<{ args: Record<string, unknown>; result: string }>;
  success: boolean;
}

export type ScriptEvent = { line: number; id: string | null } & (
  | { event: "seed"; events: SeedLine[] }
  | ({ event: "turn" } & Asked)
  | ({ event: "action"; expect: "call" | "no_call" } & Asked)
  | ({ event: "probe" } & Asked)
  | { event: "tool"; tool: ToolDeclaration }
  | { event: "compact" }
  | { event: "kill" }
  | { event: "restart" }
  /** `newRecord`: the agent's record is not there after it, as before memory existed. */
  | { event: "upgrade"; newRecord: boolean }
  | { event: "idle"; seeded: boolean; fake?: FakeWork }
  | {
      event: "recall";
      tool: (typeof RECALL_TOOLS)[number];
      args: Record<string, unknown>;
      expect: string[];
    }
  | { event: "switch"; provider: ProviderId; model: AgentModelId }
  | { event: "clock"; set: string | null; advance: number | null }
  | { event: "later"; name: string; phase: string }
);

/** MailboxStore refuses a longer message; the oracle's evidence and its blank line count too. */
const MAX_TEXT_LENGTH = 99_990;

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseLines(text: string, name: string): Array<{ line: number; value: Fields }> {
  return text.split(/\r?\n/).flatMap((raw, index) => {
    if (!raw.trim()) return [];
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new PortUsageError(`${name}, line ${index + 1}: not valid JSON.`);
    }
    if (!isFields(value)) throw new PortUsageError(`${name}, line ${index + 1}: not an object.`);
    return [{ line: index + 1, value }];
  });
}

class Reader {
  constructor(
    readonly where: string,
    readonly fields: Fields,
  ) {}

  fail(message: string): never {
    throw new PortUsageError(`${this.where}: ${message}`);
  }

  only(...names: string[]): this {
    const unknown = Object.keys(this.fields).find((name) => !names.includes(name));
    if (unknown) this.fail(`unknown field "${unknown}".`);
    return this;
  }

  text(name: string): string {
    const value = this.fields[name];
    if (typeof value !== "string" || !value.trim()) this.fail(`"${name}" must be a text.`);
    return value as string;
  }

  optional(name: string): string | undefined {
    return this.fields[name] === undefined ? undefined : this.text(name);
  }

  list(name: string): unknown[] {
    const value = this.fields[name];
    if (!Array.isArray(value) || !value.length) this.fail(`"${name}" must be a list with items.`);
    return value as unknown[];
  }
}

/** `2d 3h 15m`, in milliseconds. */
export function parseDuration(value: string): number | null {
  if (!/^\s*(?:\d+\s*[dhms]\s*)+$/.test(value)) return null;
  const units = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1_000 };
  let total = 0;
  for (const [, count, unit] of value.matchAll(/(\d+)\s*([dhms])/g)) {
    total += Number(count) * units[unit as keyof typeof units];
  }
  return total > 0 && Number.isSafeInteger(total) ? total : null;
}

const resultText = (value: unknown): string =>
  typeof value === "string" ? value : JSON.stringify(value);

function readTool(reader: Reader): ToolDeclaration {
  const { fields } = reader.only(
    "event",
    "id",
    "name",
    "description",
    "parameters",
    "result",
    "results",
    "cases",
    "success",
  );
  const name = reader.text("name");
  if (!/^[a-z][a-z0-9_]{0,40}$/.test(name)) {
    reader.fail('"name" must be lower-case letters, digits and "_".');
  }
  const parameters = fields.parameters ?? { type: "object", properties: {} };
  if (!isFields(parameters)) reader.fail('"parameters" must be a JSON schema.');
  const cases = (fields.cases === undefined ? [] : reader.list("cases")).map((entry) => {
    if (!isFields(entry) || !isFields(entry.args) || entry.result === undefined) {
      return reader.fail('each case needs "args" and "result".');
    }
    return { args: entry.args, result: resultText(entry.result) };
  });
  if (fields.result !== undefined && fields.results !== undefined) {
    reader.fail('give "result" or "results", not both.');
  }
  const results =
    fields.results !== undefined
      ? reader.list("results").map(resultText)
      : fields.result !== undefined
        ? [resultText(fields.result)]
        : [];
  if (!results.length && !cases.length) reader.fail('it needs "result", "results" or "cases".');
  return {
    name,
    description: reader.optional("description") ?? "A tool of this scenario.",
    parameters: parameters as Fields,
    results,
    cases,
    success: fields.success !== false,
  };
}

function readSeedLine(where: string, fields: Fields): SeedLine {
  const reader = new Reader(where, fields).only("at", "who", "text", "tool", "args", "name");
  const { at, who } = fields;
  if (typeof at !== "string" && typeof at !== "number") reader.fail('"at" must be a date.');
  if (!(SEED_AUTHORS as readonly unknown[]).includes(who)) {
    reader.fail(`"who" must be one of ${SEED_AUTHORS.join(", ")}.`);
  }
  if (typeof fields.text !== "string") reader.fail('"text" must be a text.');
  if (who === "tool") reader.text("tool");
  return fields as unknown as SeedLine;
}

function readAsked(reader: Reader): Asked {
  const { fake } = reader.fields;
  if (fake !== undefined) {
    if (!isFields(fake)) reader.fail('"fake" must be an object.');
    const step = new Reader(`${reader.where}, "fake"`, fake as Fields).only(
      "answer",
      "calls",
      "hold",
      "fail",
    );
    const { hold } = step.fields;
    if (hold !== undefined && typeof hold !== "boolean") step.fail('"hold" must be true or false.');
    if (step.optional("fail") !== undefined && Object.keys(step.fields).length > 1) {
      step.fail('a turn that fails does nothing else: give "fail" alone.');
    }
    for (const call of step.fields.calls === undefined ? [] : step.list("calls")) {
      const compacts = isFields(call) && call.compacts === true && Object.keys(call).length === 1;
      if (!compacts && (!isFields(call) || typeof call.tool !== "string")) {
        step.fail('each call needs "tool", or is {"compacts":true}.');
      }
      if (isFields(call) && call.output !== undefined && typeof call.output !== "string") {
        step.fail('"output" must be a text.');
      }
    }
  }
  const text = reader.text("text");
  const evidence = reader.optional("evidence");
  if (text.length + (evidence?.length ?? 0) > MAX_TEXT_LENGTH) {
    reader.fail(`Bastion takes messages of ${MAX_TEXT_LENGTH} characters at most.`);
  }
  return {
    text,
    evidence,
    fake: fake as FakeStep | undefined,
  };
}

function readWork(reader: Reader): FakeWork | undefined {
  const { fake } = reader.fields;
  if (fake === undefined) return undefined;
  if (!isFields(fake)) return reader.fail('"fake" must be an object.');
  const work = new Reader(`${reader.where}, "fake"`, fake).only("answer", "usage", "fail");
  const { answer, usage, fail } = fake;
  if (answer !== undefined && typeof answer !== "string") {
    const isList = (value: unknown) => Array.isArray(value) && value.every(isFields);
    const { operations, labels } = isFields(answer) ? answer : {};
    if (
      (operations === undefined && labels === undefined) ||
      !(operations === undefined || isList(operations)) ||
      !(labels === undefined || typeof labels === "string" || isList(labels))
    ) {
      work.fail('"answer" must be a text or an object with a list of "operations" or "labels".');
    }
    for (const label of isList(labels) ? (labels as Fields[]) : []) {
      const told = new Reader(`${reader.where}, a label`, label);
      if (label.job === undefined) told.text("request");
      if (label.said !== undefined && !isList(label.said)) told.fail('"said" must be a list.');
    }
  }
  const isCount = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;
  if (
    usage !== undefined &&
    !(isFields(usage) && isCount(usage.inputTokens) && isCount(usage.outputTokens))
  ) {
    work.fail('"usage" must have the whole numbers "inputTokens" and "outputTokens".');
  }
  if (fail !== undefined && typeof fail !== "boolean") {
    work.fail('"fail" must be true or false.');
  }
  return fake as FakeWork;
}

/** Reads and checks a whole script. `file` is where it is: a seed file is named from there. */
export function readScript(file: string): { events: ScriptEvent[]; text: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new PortUsageError("The script cannot be read.");
  }
  const declared = new Map<string, string>();
  let talked = false;
  const events = parseLines(text, "script").map(({ line, value }): ScriptEvent => {
    const reader = new Reader(`script, line ${line}`, value);
    const name = reader.text("event");
    const common = { line, id: reader.optional("id") ?? null };
    if (Object.hasOwn(LATER_EVENTS, name)) {
      return { ...common, event: "later", name, phase: LATER_EVENTS[name] };
    }
    switch (name) {
      case "seed": {
        reader.only("event", "id", "events", "file");
        const source = reader.optional("file");
        if ((source === undefined) === (value.events === undefined)) {
          reader.fail('give "events" or "file".');
        }
        if (source === undefined) {
          const lines = reader.list("events").map((entry, index) => {
            if (!isFields(entry)) return reader.fail(`event ${index + 1} is not an object.`);
            return readSeedLine(`${reader.where}, event ${index + 1}`, entry);
          });
          return { ...common, event: "seed", events: lines };
        }
        let seeded: string;
        try {
          seeded = readFileSync(resolve(dirname(file), source), "utf8");
        } catch {
          return reader.fail("the seed file cannot be read.");
        }
        const lines = parseLines(seeded, `${reader.where}, seed file`).map((entry) =>
          readSeedLine(`${reader.where}, seed file, line ${entry.line}`, entry.value),
        );
        return { ...common, event: "seed", events: lines };
      }
      case "turn":
      case "probe":
        reader.only("event", "id", "text", "evidence", "fake");
        talked = true;
        return { ...common, event: name, ...readAsked(reader) };
      case "action": {
        reader.only("event", "id", "text", "evidence", "fake", "expect");
        const { expect } = value;
        if (expect !== "call" && expect !== "no_call") {
          return reader.fail('"expect" must be "call" or "no_call".');
        }
        talked = true;
        return { ...common, event: "action", expect, ...readAsked(reader) };
      }
      case "tool": {
        const tool = readTool(reader);
        const shape = JSON.stringify([tool.description, tool.parameters]);
        const known = declared.get(tool.name);
        // A session is told of its tools when it opens: later only what one returns can change.
        if (talked && known === undefined) {
          reader.fail("declare a tool before the first turn, action or probe.");
        }
        if (known !== undefined && known !== shape) {
          reader.fail("a tool declared again may change what it returns, nothing else.");
        }
        declared.set(tool.name, shape);
        return { ...common, event: "tool", tool };
      }
      case "compact":
      case "kill":
      case "restart":
        reader.only("event", "id");
        return { ...common, event: name };
      case "upgrade": {
        const { record } = reader.only("event", "id", "record").fields;
        if (record !== undefined && record !== "new") {
          return reader.fail('"record" can only be "new".');
        }
        return { ...common, event: "upgrade", newRecord: record === "new" };
      }
      case "idle": {
        reader.only("event", "id", "seeded", "fake");
        const { seeded = false } = value;
        if (typeof seeded !== "boolean") return reader.fail('"seeded" must be true or false.');
        return { ...common, event: "idle", seeded, fake: readWork(reader) };
      }
      case "recall": {
        reader.only("event", "id", "tool", "args", "expect");
        const { tool = "search", args = {} } = value;
        const known = RECALL_TOOLS.find((candidate) => candidate === tool);
        if (!known) return reader.fail(`"tool" must be one of ${RECALL_TOOLS.join(", ")}.`);
        if (!isFields(args)) return reader.fail('"args" must be an object.');
        if (known === "jobs") {
          const { job } = new Reader(`${reader.where}, "args"`, args).only("job").fields;
          if (job !== undefined && !(Number.isSafeInteger(job) && (job as number) < 0)) {
            reader.fail('"job" is the number of a job, with its minus sign.');
          }
        }
        const expected = value.expect === undefined ? [] : reader.list("expect");
        if (!expected.every((text) => typeof text === "string" && text.trim())) {
          reader.fail('"expect" must be a list of texts.');
        }
        return { ...common, event: "recall", tool: known, args, expect: expected as string[] };
      }
      case "switch": {
        reader.only("event", "id", "provider", "model");
        const { provider, model } = readModel(reader, value.provider, value.model);
        return { ...common, event: "switch", provider, model };
      }
      case "clock": {
        reader.only("event", "id", "set", "advance");
        const set = reader.optional("set") ?? null;
        const advance = reader.optional("advance");
        if ((set === null) === (advance === undefined)) reader.fail('give "set" or "advance".');
        const step = advance === undefined ? null : parseDuration(advance);
        if (advance !== undefined && step === null) {
          reader.fail('"advance" is a duration such as "2d 3h 15m".');
        }
        return { ...common, event: "clock", set, advance: step };
      }
      default:
        return reader.fail(`unknown event "${name}".`);
    }
  });
  if (!events.length) throw new PortUsageError("The script has no events.");
  return { events, text };
}

export function readModel(
  reader: { fail(message: string): never },
  provider: unknown,
  model: unknown,
): { provider: ProviderId; model: AgentModelId } {
  if (!(AGENT_PROVIDER_IDS as readonly unknown[]).includes(provider)) {
    reader.fail(`the provider must be one of ${AGENT_PROVIDER_IDS.join(", ")}.`);
  }
  if (!isAgentModel(model)) return reader.fail("Bastion does not know this model.");
  if (providerOfModel(model) !== provider) {
    reader.fail(`that model is not one of ${String(provider)}'s.`);
  }
  return { provider: provider as ProviderId, model };
}
