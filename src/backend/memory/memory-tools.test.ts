// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ConversationMessage, QueueDelivery } from "../../shared/ipc";
import type { DynamicToolCallParams } from "../protocol";
import { AgentMemory } from "./agent-memory";
import { systemTimeZone } from "./clock";
import {
  MEMORY_TYPES,
  type MemoryEventInput,
  markerKey,
  messageKey,
  promptKey,
  toolCallKey,
  toolResultKey,
} from "./events";
import {
  BASTION_MEMORY_NAMESPACE,
  isMemoryToolCall,
  MEMORY_OUTPUT_MAX_CHARS,
  MEMORY_TOOL_LIMITS,
  MEMORY_TOOL_NAMES,
  MEMORY_TOOL_UNAVAILABLE_TEXT,
  type MemoryToolContext,
  type MemoryToolOutcome,
  type MemoryToolRegistro,
  memoryDynamicTools,
  runMemoryTool,
} from "./memory-tools";
import { buildProcesses, firstProcessState } from "./process-builder";
import type { ProcessRow } from "./process-types";
import {
  MEMORY_NEIGHBOUR_EXCERPT_CHARS,
  MEMORY_OPEN_CHARS,
  MEMORY_OPEN_NEIGHBOURS,
  MEMORY_OPEN_NEIGHBOURS_MAX,
  MEMORY_SEARCH_EXCERPT_CHARS,
  MEMORY_SEARCH_LIMIT,
  MEMORY_SEARCH_LIMIT_MAX,
  MEMORY_TIMELINE_EXCERPT_CHARS,
  MEMORY_TIMELINE_LIMIT,
  MEMORY_TIMELINE_LIMIT_MAX,
  MemoryStore,
  MemoryUnavailableError,
  ProcessesUnavailableError,
  type Registro,
  registroPath,
} from "./registro";

const SAO_PAULO = "America/Sao_Paulo";
const NEW_YORK = "America/New_York";
const MINUTE = 60_000;

/** Saturday 19 December 2026, 14:23 in São Paulo. */
const NOW = Date.parse("2026-12-19T17:23:00Z");
const CLOCK_NOTE =
  "Times are local: America/Sao_Paulo (UTC-03:00). Now: 2026-12-19 14:23 Saturday.";

const OTHER_WORDING =
  "No entry has any of these words. The same thing may be written another way (a name, a number, another word): try one other wording before you say it is not in memory. If that finds nothing either, say so and do not guess.";
const NOT_FOUND_UNICORN = `Nothing found in memory for "unicórnio" (no filters). The record holds 10 entries from 2026-12-17 to 2026-12-18.\n${OTHER_WORDING}`;

let root: string;
let store: MemoryStore;
let sequence: number;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-memory-tools-"));
  store = new MemoryStore(root);
  sequence = 0;
});

afterEach(async () => {
  await store.close();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const at = (iso: string) => Date.parse(iso);

/** A searchable message of the person, unless told otherwise. */
function entry(
  time: number | string,
  text: string,
  overrides: Partial<MemoryEventInput> = {},
): MemoryEventInput {
  sequence += 1;
  return {
    key: messageKey(`m${sequence}`),
    at: typeof time === "string" ? at(time) : time,
    kind: "message",
    actor: "person",
    visibility: "search",
    text,
    ...overrides,
  };
}

function toolCall(time: string, tool: string, text: string, callId: string): MemoryEventInput {
  return entry(time, text, {
    key: toolCallKey("turn-1", callId),
    kind: "tool_call",
    actor: "agent",
    turnId: "turn-1",
    callId,
    tool,
  });
}

function toolResult(
  time: string,
  tool: string,
  text: string,
  callId: string,
  meta: Record<string, unknown> = {},
): MemoryEventInput {
  return entry(time, text, {
    key: toolResultKey("turn-1", callId),
    kind: "tool_result",
    actor: "tool",
    turnId: "turn-1",
    callId,
    tool,
    meta,
  });
}

/** The part of a record that is about jobs, for a record made up by a test: it has none. */
const NO_JOBS: Pick<
  MemoryToolRegistro,
  "searchProcesses" | "processHeads" | "processes" | "processProblem" | "eventParts"
> = {
  searchProcesses: async () => ({ hits: [], total: 0, matched: "all", terms: [] }),
  processHeads: async () => [],
  processes: async () => [],
  processProblem: async () => null,
  eventParts: async () => [],
};

interface Called {
  outcome: MemoryToolOutcome;
  success: boolean;
  text: string;
  lines: string[];
}

/** Calls a memory tool over a record, with the clock at NOW in São Paulo unless told otherwise. */
async function call(
  registro: MemoryToolContext["registro"],
  tool: string,
  args: unknown,
  context: Partial<MemoryToolContext> = {},
): Promise<Called> {
  const outcome = await runMemoryTool(tool, args, {
    registro,
    now: () => NOW,
    timeZone: SAO_PAULO,
    ...context,
  });
  expect(outcome.result.contentItems).toHaveLength(1);
  const [item] = outcome.result.contentItems;
  if (item.type !== "inputText") throw new Error("A memory tool answers with text.");
  // The cap holds for every answer of every test, and no answer ends in half a character.
  expect(item.text.length).toBeLessThanOrEqual(context.maxChars ?? MEMORY_OUTPUT_MAX_CHARS);
  expect(item.text).not.toMatch(LONE_SURROGATE);
  return {
    outcome,
    success: outcome.result.success,
    text: item.text,
    lines: item.text.split("\n"),
  };
}

/** Half of a surrogate pair: with the `u` flag, a whole pair is one character and never matches. */
const LONE_SURROGATE = /\p{Cs}/u;

/** The ids of the entry lines of an answer, in the order shown. */
function ids(lines: readonly string[]): number[] {
  return lines.flatMap((line) => {
    const match = /^#(\d+) \[/.exec(line);
    return match ? [Number(match[1])] : [];
  });
}

/**
 * A conversation of two days in São Paulo: a request, a tool that returns a protocol number, the
 * answer, three session marks and messages of every kind of sender.
 */
async function conversation(botId = "ana"): Promise<Registro> {
  const registro = await store.registro(botId);
  await registro.appendMany([
    entry(
      "2026-12-17T12:58:00Z",
      "Bom dia! Abre o edital da licitação e me diz o número do processo.",
      { provider: "codex" },
    ),
    toolCall(
      "2026-12-17T12:58:10Z",
      "openbot_browser.open",
      '{"url":"https://compras.example/edital/77"}',
      "call-1",
    ),
    toolResult(
      "2026-12-17T12:58:20Z",
      "openbot_browser.open",
      "Edital de Licitação nº 77\nProcesso 2026/001.234-5\nValor global: R$ 1.234.567,89",
      "call-1",
    ),
    entry("2026-12-17T12:59:00Z", "O processo é 2026/001.234-5.", {
      kind: "answer",
      actor: "agent",
      turnId: "turn-1",
    }),
    entry(
      "2026-12-17T13:02:00Z",
      "Codex compacted the context of this conversation. It held 180000 of 200000 tokens.",
      {
        key: markerKey("compaction", "turn-2:c1"),
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        meta: { marker: "compaction", usedTokens: 180_000, contextWindow: 200_000 },
      },
    ),
    entry("2026-12-17T13:06:00Z", "Scout aqui: o prazo da licitação é dia 30.", {
      actor: "other_agent",
      meta: { senderBotId: "scout", senderName: "Scout" },
    }),
    entry("2026-12-18T12:00:00Z", "Resumo diário, por favor.", {
      actor: "routine",
      meta: { routineKey: "routine.r1.o9" },
    }),
    entry("2026-12-18T12:01:00Z", "Resumo: a licitação", {
      kind: "answer",
      actor: "agent",
      turnId: "turn-3",
      meta: { status: "interrupted" },
    }),
    toolResult("2026-12-18T12:02:00Z", "shell", "command not found: licita", "call-9", {
      isError: true,
    }),
    entry("2026-12-18T12:03:00Z", "Pesquisa concluída: três fontes sobre pregão eletrônico.", {
      actor: "research",
      meta: { runId: "run-1" },
    }),
  ]);
  return registro;
}

// --- Declarations --------------------------------------------------------------------------------

/** The tools as they were before Bastion kept memories of jobs (`86a2c9f58`), word for word. */
const BEFORE_JOBS = {
  type: "namespace",
  name: "bastion_memory",
  description:
    "Bastion's dated record of this agent's own conversation: every message, answer, tool call and tool result, including what is no longer in your context. Find entries with search (by words) or timeline (by period), then read one in full with open.",
  tools: [
    {
      type: "function",
      name: "search",
      description:
        "Search the dated record Bastion keeps of this conversation: every message, answer, tool call and tool result of this agent, including what is no longer in your context. Use it before saying you do not remember, or when something from earlier is missing: a number, a name, a decision, what a tool returned. It reads this agent's own conversation only; no argument reaches another agent's. Returns the best matches, most relevant first, one line each: #<id> [YYYY-MM-DD HH:mm Ddd] <who>: <excerpt>. <who> is person, agent (you), agent <name> (another agent), routine, research, tool <name> call, tool <name> result, or bastion (a session mark). Excerpts are cut short: call open with the id before you quote or rely on an entry. For what happened in a period rather than for a word, use timeline. If nothing is found, say so and do not guess.",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              'Words to look for. Case and accents do not matter: licitacao finds Licitação. An entry must hold every word; when none does, entries with any of the words are returned and the result says so. Put an exact phrase in double quotes ("valor global") and end a word with * to match its beginning (licit*). Nothing else is syntax: AND, OR, NOT, -word and a:b are searched as plain words. A code with punctuation, such as 2026/001.234-5, is found as written.',
          },
          from: {
            type: "string",
            description:
              "Only entries from this day or minute on, as YYYY-MM-DD or YYYY-MM-DDTHH:mm. Local time, in the time zone of the [Bastion clock] line, which every result also names.",
          },
          to: {
            type: "string",
            description:
              "Only entries up to this day or minute, included, as YYYY-MM-DD or YYYY-MM-DDTHH:mm in the same local time. A day covers that whole day, a minute that whole minute.",
          },
          types: {
            type: "array",
            items: {
              type: "string",
              enum: ["person", "agent", "tool", "other"],
            },
            description:
              "Only these kinds of entry: person (what the person wrote), agent (what you answered), tool (tool calls and their results), other (messages from other agents, routines and research results). Omit it for every kind.",
          },
          limit: {
            type: "integer",
            description: "How many matches to return: 8 when omitted, 20 at most.",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "open",
      description:
        "Read one entry of this agent's conversation record in full, with the entries just before and after it as one-line excerpts. Use it after search or timeline, which show excerpts only, before you quote or rely on an entry. The id is the number after # in a search or timeline line. A long entry comes in parts of 16000 characters: the last line of the result says how to get the next part.",
      inputSchema: {
        type: "object",
        properties: {
          id: {
            type: "integer",
            description:
              "The entry to read: the number after # in a search or timeline line (#123 is 123).",
          },
          before: {
            type: "integer",
            description:
              "How many entries before it to list: 2 when omitted, 5 at most, 0 for none.",
          },
          after: {
            type: "integer",
            description:
              "How many entries after it to list: 2 when omitted, 5 at most, 0 for none.",
          },
          offset: {
            type: "integer",
            description:
              "Where to start reading the entry's text, in characters: 0 when omitted. To read on, pass the offset that the last line of the previous result gave.",
          },
        },
        required: ["id"],
        additionalProperties: false,
      },
    },
    {
      type: "function",
      name: "timeline",
      description:
        "List what happened in this agent's own conversation in a period, oldest first, one line per entry: #<id> [YYYY-MM-DD HH:mm Ddd] <who>: <excerpt>. <who> is person, agent (you), agent <name> (another agent), routine, research, tool <name> call, tool <name> result, or bastion (a session mark). Use it for questions about a day or a period (what was asked the day before yesterday, what happened on a date) rather than about a word. It also lists the session marks Bastion writes (context compaction, session started, resumed or replaced, provider switch), but only when types is omitted. The last line says how many entries remain and how to list them. Excerpts are cut short: read an entry in full with open.",
      inputSchema: {
        type: "object",
        properties: {
          from: {
            type: "string",
            description:
              "First day or minute of the period, as YYYY-MM-DD or YYYY-MM-DDTHH:mm. Local time, in the time zone of the [Bastion clock] line, which every result also names.",
          },
          to: {
            type: "string",
            description:
              "Last day or minute of the period, included, as YYYY-MM-DD or YYYY-MM-DDTHH:mm in the same local time. A day covers that whole day, so for one day pass the same date as from. Omit it to list up to the newest entry.",
          },
          types: {
            type: "array",
            items: {
              type: "string",
              enum: ["person", "agent", "tool", "other"],
            },
            description:
              "Only these kinds of entry: person (what the person wrote), agent (what you answered), tool (tool calls and their results), other (messages from other agents, routines and research results). Omit it for every kind. Session marks are listed only when types is omitted.",
          },
          limit: {
            type: "integer",
            description: "How many entries to list: 40 when omitted, 80 at most.",
          },
          after: {
            type: "integer",
            description:
              "The id of the last entry already listed: the list goes on after it. Pass it with the same from and to when a result says that entries remain.",
          },
        },
        required: ["from"],
        additionalProperties: false,
      },
    },
  ],
};

describe("declarations", () => {
  const BASTION_MEMORY_DYNAMIC_TOOLS = memoryDynamicTools({ processes: true });
  const tools = BASTION_MEMORY_DYNAMIC_TOOLS.tools;
  const toolNamed = (name: string) => {
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`No tool ${name}.`);
    return tool;
  };
  const describedParameter = (tool: string, parameter: string): string => {
    const properties: Record<string, { description?: string }> =
      toolNamed(tool).inputSchema.properties;
    return properties[parameter]?.description ?? "";
  };

  it("declares the namespace and its three tools like Bastion's other namespaces", () => {
    expect(BASTION_MEMORY_NAMESPACE).toBe("bastion_memory");
    expect(BASTION_MEMORY_DYNAMIC_TOOLS.type).toBe("namespace");
    expect(BASTION_MEMORY_DYNAMIC_TOOLS.name).toBe("bastion_memory");
    expect(tools.map((tool) => tool.name)).toEqual(["search", "open", "timeline"]);
    expect([...MEMORY_TOOL_NAMES]).toEqual(["search", "open", "timeline"]);
    for (const tool of tools) {
      expect(tool.type).toBe("function");
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.description.length).toBeGreaterThan(100);
    }
    // What goes over the wire to a provider is plain JSON.
    expect(JSON.parse(JSON.stringify(BASTION_MEMORY_DYNAMIC_TOOLS))).toEqual(
      BASTION_MEMORY_DYNAMIC_TOOLS,
    );
  });

  it("takes the parameters of the execution map and none that names an agent", () => {
    const parameters = (name: string) => Object.keys(toolNamed(name).inputSchema.properties);
    expect(parameters("search")).toEqual(["query", "from", "to", "types", "limit"]);
    expect(toolNamed("search").inputSchema.required).toEqual(["query"]);
    expect(parameters("open")).toEqual(["id", "before", "after", "offset"]);
    expect(toolNamed("open").inputSchema.required).toEqual(["id"]);
    expect(parameters("timeline")).toEqual(["from", "to", "types", "limit", "after"]);
    expect(toolNamed("timeline").inputSchema.required).toEqual(["from"]);
    for (const tool of tools) {
      for (const parameter of Object.keys(tool.inputSchema.properties)) {
        expect(parameter).not.toMatch(/agent|bot|path|thread|registro/i);
      }
    }
    expect(tools[0].inputSchema.properties.types.items.enum).toEqual([
      "person",
      "agent",
      "tool",
      "other",
    ]);
    expect(tools[2].inputSchema.properties.types.items.enum).toEqual([...MEMORY_TYPES]);
  });

  it("tells the defaults and limits the registro applies", () => {
    expect(MEMORY_TOOL_LIMITS).toEqual({
      searchLimit: MEMORY_SEARCH_LIMIT,
      searchLimitMax: MEMORY_SEARCH_LIMIT_MAX,
      openChars: MEMORY_OPEN_CHARS,
      openNeighbours: MEMORY_OPEN_NEIGHBOURS,
      openNeighboursMax: MEMORY_OPEN_NEIGHBOURS_MAX,
      timelineLimit: MEMORY_TIMELINE_LIMIT,
      timelineLimitMax: MEMORY_TIMELINE_LIMIT_MAX,
    });
    expect(MEMORY_OUTPUT_MAX_CHARS).toBe(24_000);
    expect(describedParameter("search", "limit")).toBe(
      "How many matches to return: 8 when omitted, 20 at most.",
    );
    expect(describedParameter("timeline", "limit")).toBe(
      "How many entries to list: 40 when omitted, 80 at most.",
    );
    expect(describedParameter("open", "before")).toBe(
      "How many entries before it to list: 2 when omitted, 5 at most, 0 for none.",
    );
    expect(describedParameter("open", "after")).toBe(
      "How many entries after it to list: 2 when omitted, 5 at most, 0 for none.",
    );
    expect(toolNamed("open").description).toContain("parts of 16000 characters");
  });

  it("says to a model that never saw the tools what each is for and how to call it", () => {
    const search = toolNamed("search").description;
    const open = toolNamed("open").description;
    const timeline = toolNamed("timeline").description;
    // What each is for, and when to use which.
    expect(search).toContain("Use it before saying you do not remember");
    expect(search).toContain("use timeline");
    expect(search).toContain("call open with the id");
    expect(open).toContain("Use it after search or timeline");
    expect(timeline).toContain("rather than about a word");
    // This agent's own conversation only.
    expect(search).toContain("this agent's own conversation only; no argument reaches another");
    expect(open).toContain("this agent's conversation record");
    expect(timeline).toContain("this agent's own conversation");
    // Where ids come from, and what a line looks like.
    expect(open).toContain("the number after # in a search or timeline line");
    expect(describedParameter("open", "id")).toContain("#123 is 123");
    for (const description of [search, timeline]) {
      expect(description).toContain("#<id> [YYYY-MM-DD HH:mm Ddd] <who>: <excerpt>");
      expect(description).toContain("agent <name> (another agent)");
    }
    // Dates: both shapes, local time of the stated zone, both ends included.
    for (const [tool, parameter] of [
      ["search", "from"],
      ["search", "to"],
      ["timeline", "from"],
      ["timeline", "to"],
    ]) {
      expect(describedParameter(tool, parameter)).toContain("YYYY-MM-DD or YYYY-MM-DDTHH:mm");
      expect(describedParameter(tool, parameter)).toMatch(/[Ll]ocal time/);
    }
    expect(describedParameter("search", "from")).toContain("time zone");
    expect(describedParameter("search", "to")).toContain("included");
    expect(describedParameter("search", "to")).toContain("A day covers that whole day");
    expect(describedParameter("timeline", "to")).toContain("included");
    expect(describedParameter("timeline", "to")).toContain("pass the same date as from");
    // E9: what is syntax in a query and what is not.
    const query = describedParameter("search", "query");
    expect(query).toContain("Case and accents do not matter");
    expect(query).toContain("double quotes");
    expect(query).toContain("end a word with *");
    expect(query).toContain("AND, OR, NOT, -word and a:b are searched as plain words");
    // E7: session marks only without types.
    expect(timeline).toContain("but only when types is omitted");
    expect(describedParameter("timeline", "types")).toContain(
      "Session marks are listed only when types is omitted.",
    );
    expect(describedParameter("timeline", "after")).toContain("id of the last entry");
  });

  it("tells of the jobs that search lists and open gives", () => {
    expect(toolNamed("search").description).toContain(
      "use timeline. It also lists jobs you did before that match: open one by its number. If nothing is found, say so",
    );
    expect(toolNamed("open").description).toContain(
      "as one-line excerpts. With the number of a job (negative, as in job -12) it returns how that job was done, with the latest ones like it. Use it after search",
    );
    expect(describedParameter("open", "id")).toBe(
      "The entry to read: the number after # in a search or timeline line (#123 is 123), or the number of a job, minus sign included.",
    );
    expect(toolNamed("timeline").description).not.toContain("job");
    // The schema that sessions hold takes the number as it is.
    const schema = JSON.parse(JSON.stringify(toolNamed("open").inputSchema));
    expect(z.fromJSONSchema(schema).safeParse({ id: -801 }).success).toBe(true);
  });

  it("are those of before the jobs when no memories of them are kept, schemas included", () => {
    const off = memoryDynamicTools({ processes: false });
    expect(off).toEqual(BEFORE_JOBS);
    expect(JSON.stringify(off)).toBe(JSON.stringify(BEFORE_JOBS));
    // With them, the rest is the same: three texts say more.
    const on = JSON.stringify(BASTION_MEMORY_DYNAMIC_TOOLS)
      .replace(" It also lists jobs you did before that match: open one by its number.", "")
      .replace(
        " With the number of a job (negative, as in job -12) it returns how that job was done, with the latest ones like it.",
        "",
      )
      .replace(", or the number of a job, minus sign included", "");
    expect(on).toBe(JSON.stringify(BEFORE_JOBS));
  });

  it("converts to the shape Claude's adapter builds its tools from", () => {
    const examples: Record<string, unknown> = {
      search: { query: "licitação", from: "2026-12-01", types: ["tool", "person"], limit: 5 },
      open: { id: 12, before: 0, after: 5, offset: 16_000 },
      timeline: { from: "2026-12-17", to: "2026-12-17T18:00", types: ["other"], after: 40 },
    };
    for (const tool of tools) {
      const parsed = z.fromJSONSchema(
        JSON.parse(JSON.stringify(tool.inputSchema)) as Parameters<typeof z.fromJSONSchema>[0],
      );
      expect(parsed).toBeInstanceOf(z.ZodObject);
      const shape = (parsed as z.ZodObject).shape;
      expect(Object.keys(shape)).toEqual(Object.keys(tool.inputSchema.properties));
      // The adapter keeps the shape only: what the agent passes beyond it is dropped there.
      const accepted = z
        .object(shape)
        .safeParse({ ...(examples[tool.name] as object), agent: "b" });
      expect(accepted.success).toBe(true);
      expect(accepted.data).toEqual(examples[tool.name]);
      // What the model is shown there still describes every parameter and tells which is required.
      const advertised = z.toJSONSchema(z.object(shape)) as {
        properties: Record<string, { description?: string }>;
        required?: string[];
      };
      const declared: Record<string, { description: string }> = tool.inputSchema.properties;
      for (const [name, property] of Object.entries(declared)) {
        expect(advertised.properties[name].description, name).toBe(property.description);
      }
      expect(advertised.required).toEqual([...tool.inputSchema.required]);
    }
  });

  it("knows a call to a memory tool by its namespace", () => {
    const base: DynamicToolCallParams = {
      threadId: "thread-1",
      turnId: "turn-1",
      callId: "call-1",
      namespace: "bastion_memory",
      tool: "search",
      arguments: {},
    };
    expect(isMemoryToolCall(base)).toBe(true);
    // Whatever the tool: one the namespace does not have is still the memory module's to refuse.
    const unknownTool: DynamicToolCallParams = { ...base, tool: "anything" };
    expect(isMemoryToolCall(unknownTool)).toBe(true);
    expect(isMemoryToolCall({ ...base, namespace: "openbot" })).toBe(false);
    expect(isMemoryToolCall({ ...base, namespace: null })).toBe(false);
  });
});

// --- Purity --------------------------------------------------------------------------------------

describe("purity", () => {
  const IMPORT =
    /^(?:import|export)\s+(type\s+)?(\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+(?:\s*,\s*\{[^}]*\})?)\s+from\s+"([^"]+)";?/gm;

  /** What a file imports at run time: imports of types alone are gone once it is compiled. */
  async function runtimeImports(file: string): Promise<string[]> {
    const source = await readFile(file, "utf8");
    const found: string[] = [];
    for (const match of source.matchAll(IMPORT)) {
      const names = match[2].startsWith("{")
        ? match[2]
            .slice(1, -1)
            .split(",")
            .map((name) => name.trim())
            .filter(Boolean)
        : [match[2]];
      const typesOnly = Boolean(match[1]) || names.every((name) => name.startsWith("type "));
      if (!typesOnly) found.push(match[3]);
    }
    for (const match of source.matchAll(/^import\s+"([^"]+)";?/gm)) found.push(match[1]);
    return found;
  }

  /** Every file and package a file loads at run time, directly or through what it imports. */
  async function reached(start: string): Promise<{ files: string[]; packages: string[] }> {
    const files = new Set<string>([start]);
    const packages = new Set<string>();
    const queue = [start];
    for (let file = queue.shift(); file; file = queue.shift()) {
      for (const specifier of await runtimeImports(file)) {
        if (!specifier.startsWith(".")) {
          packages.add(specifier);
          continue;
        }
        const target = `${resolve(dirname(file), specifier)}.ts`;
        if (!files.has(target)) {
          files.add(target);
          queue.push(target);
        }
      }
    }
    const here = `${resolve(__dirname, "../../..")}/`;
    return {
      files: [...files].map((file) => file.replace(here, "")).sort(),
      packages: [...packages].sort(),
    };
  }

  it("loads no storage: only the pure parts of the memory module and the protocol types", async () => {
    const tools = await reached(resolve(__dirname, "memory-tools.ts"));
    expect(tools).toEqual({
      files: [
        "src/backend/memory/clock.ts",
        "src/backend/memory/events.ts",
        "src/backend/memory/memory-tools.ts",
        "src/backend/memory/notebook-block.ts",
        "src/backend/memory/notebook.ts",
        "src/backend/memory/process-answers.ts",
        "src/backend/memory/process-body.ts",
        "src/backend/memory/process-groups.ts",
        "src/backend/memory/process-jobs.ts",
        "src/backend/memory/process-types.ts",
        "src/backend/memory/resume-notice.ts",
        "src/backend/memory/turn-head.ts",
        "src/backend/protocol.ts",
        "src/shared/providers.ts",
      ],
      packages: [],
    });
    // The registro is known by its types alone.
    const source = await readFile(resolve(__dirname, "memory-tools.ts"), "utf8");
    expect(source).toMatch(/^import type \{[^}]*\} from "\.\/registro";$/m);
    // Nor does it load anything in a way the import statements read above would not show.
    expect(source).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
    expect(source).not.toMatch(/\bSELECT\b|\bINSERT\b/);
  });

  it("loads where node:sqlite is never asked for, unlike the record's own file", async () => {
    let asked = 0;
    vi.doMock("node:sqlite", () => {
      asked += 1;
      return { DatabaseSync: class {} };
    });
    try {
      vi.resetModules();
      const tools = await import("./memory-tools");
      await import("./lookup-mark");
      await import("./clock");
      await import("../conversation-snapshots");
      expect(tools.BASTION_MEMORY_NAMESPACE).toBe("bastion_memory");
      expect(asked).toBe(0);
      // The check checked: the record's file does ask for it, and that is seen here.
      await import("./registro");
      expect(asked).toBe(1);
    } finally {
      vi.doUnmock("node:sqlite");
      vi.resetModules();
    }
  });

  it("keeps the lookup mark and the clock free of storage too", async () => {
    const mark = await reached(resolve(__dirname, "lookup-mark.ts"));
    expect(mark.packages).toEqual([]);
    expect(mark.files).not.toContain("src/backend/memory/registro.ts");
    expect(mark.files).not.toContain("src/backend/memory/index.ts");
    const clock = await reached(resolve(__dirname, "clock.ts"));
    expect(clock).toEqual({ files: ["src/backend/memory/clock.ts"], packages: [] });
    // The snapshots take the clock line off through the clock alone, never through the index.
    const snapshots = await reached(resolve(__dirname, "../conversation-snapshots.ts"));
    expect(snapshots.files).toContain("src/backend/memory/clock.ts");
    expect(snapshots.files).not.toContain("src/backend/memory/registro.ts");
    expect(snapshots.files).not.toContain("src/backend/memory/index.ts");
    // The snapshots wait out a millisecond with node:timers. The other three come with the
    // conversation log's store, which the reading of a compacted Claude session uses. What the
    // snapshots must never reach is the memory's storage.
    expect(snapshots.packages).not.toContain("node:sqlite");
    expect(snapshots.packages).toEqual([
      "node:crypto",
      "node:fs/promises",
      "node:path",
      "node:timers/promises",
    ]);
  });
});

// --- search --------------------------------------------------------------------------------------

describe("search", () => {
  it("answers with a header and a line per hit: id, date and time, who and excerpt", async () => {
    const registro = await conversation();
    const found = await call(registro, "search", { query: '"valor global"' });
    expect(found.success).toBe(true);
    expect(found.outcome).toMatchObject({ unavailable: false, code: null });
    expect(found.text).toBe(
      [
        'Memory search for ""valor global"" (no filters): 1 match.',
        CLOCK_NOTE,
        "#3 [2026-12-17 09:58 Thu] tool openbot_browser.open result: Edital de Licitação nº 77 Processo 2026/001.234-5 Valor global: R$ 1.234.567,89",
      ].join("\n"),
    );
  });

  it("finds a protocol number in a tool result, quoted or not, also after the record reopens", async () => {
    await conversation();
    await store.close();
    store = new MemoryStore(root);
    const registro = await store.registro("ana");
    for (const query of ['"2026/001.234-5"', "2026/001.234-5"]) {
      const found = await call(registro, "search", { query, types: ["tool"] });
      expect(found.lines[0]).toBe(`Memory search for "${query}" (types tool): 1 match.`);
      expect(found.lines[2]).toMatch(
        /^#3 \[2026-12-17 09:58 Thu\] tool openbot_browser\.open result: .*Processo 2026\/001\.234-5/,
      );
    }
    // Without the filter the agent's own answer holds it too: newest first among equals is not
    // promised across different texts, so only the set is checked.
    const all = await call(registro, "search", { query: '"2026/001.234-5"' });
    expect(all.lines[0]).toBe(
      'Memory search for ""2026/001.234-5"" (no filters): 2 matches, most relevant first.',
    );
    expect(ids(all.lines).sort()).toEqual([3, 4]);
  });

  it("does not depend on accents or case", async () => {
    const registro = await conversation();
    const expected = [1, 3, 6, 8];
    for (const query of ["licitacao", "LICITAÇÃO", "Licitaçao", "licitação"]) {
      const found = await call(registro, "search", { query });
      expect(ids(found.lines).sort(), query).toEqual(expected);
      expect(found.lines[0], query).toBe(
        `Memory search for "${query}" (no filters): 4 matches, most relevant first.`,
      );
    }
    const prefix = await call(registro, "search", { query: "licit*" });
    expect(ids(prefix.lines).sort()).toEqual([1, 3, 6, 8, 9]);
  });

  it("names who said it: person, agent, another agent, routine, research and tools", async () => {
    const registro = await conversation();
    const who = async (query: string) => {
      const found = await call(registro, "search", { query });
      expect(ids(found.lines), query).toHaveLength(1);
      return found.lines[2];
    };
    expect(await who('"Bom dia"')).toBe(
      "#1 [2026-12-17 09:58 Thu] person: Bom dia! Abre o edital da licitação e me diz o número do processo.",
    );
    expect(await who("compras.example")).toBe(
      '#2 [2026-12-17 09:58 Thu] tool openbot_browser.open call: {"url":"https://compras.example/edital/77"}',
    );
    expect(await who('"O processo é"')).toBe(
      "#4 [2026-12-17 09:59 Thu] agent: O processo é 2026/001.234-5.",
    );
    expect(await who("prazo")).toBe(
      "#6 [2026-12-17 10:06 Thu] agent Scout: Scout aqui: o prazo da licitação é dia 30.",
    );
    expect(await who("diário")).toBe(
      "#7 [2026-12-18 09:00 Fri] routine: Resumo diário, por favor.",
    );
    expect(await who('"Resumo: a"')).toBe(
      "#8 [2026-12-18 09:01 Fri] agent: [interrupted] Resumo: a licitação",
    );
    expect(await who('"command not found"')).toBe(
      "#9 [2026-12-18 09:02 Fri] tool shell result: [error] command not found: licita",
    );
    expect(await who("pregão")).toBe(
      "#10 [2026-12-18 09:03 Fri] research: Pesquisa concluída: três fontes sobre pregão eletrônico.",
    );
  });

  it("filters by period, both ends included, and by type", async () => {
    const registro = await conversation();
    const found = async (args: Record<string, unknown>) => {
      const result = await call(registro, "search", { query: "licitacao resumo licita", ...args });
      return { ids: ids(result.lines).sort((left, right) => left - right), head: result.lines[0] };
    };
    // No entry has the three words: every entry with one of them counts.
    expect((await found({})).ids).toEqual([1, 3, 6, 7, 8, 9]);
    expect((await found({ to: "2026-12-17" })).ids).toEqual([1, 3, 6]);
    expect((await found({ from: "2026-12-18" })).ids).toEqual([7, 8, 9]);
    expect((await found({ from: "2026-12-17", to: "2026-12-17" })).ids).toEqual([1, 3, 6]);
    // A minute at each end: 09:58 holds #1 and #3, 10:06 holds #6.
    expect((await found({ from: "2026-12-17T09:58", to: "2026-12-17T09:58" })).ids).toEqual([1, 3]);
    expect((await found({ from: "2026-12-17T09:59", to: "2026-12-17T10:06" })).ids).toEqual([6]);
    expect((await found({ to: "2026-12-17T10:05" })).ids).toEqual([1, 3]);
    expect((await found({ from: "2026-12-17 10:06" })).ids).toEqual([6, 7, 8, 9]);
    expect((await found({ types: ["person"] })).ids).toEqual([1]);
    expect((await found({ types: ["agent"] })).ids).toEqual([8]);
    expect((await found({ types: ["tool"] })).ids).toEqual([3, 9]);
    expect((await found({ types: ["other"] })).ids).toEqual([6, 7]);
    expect((await found({ types: ["tool", "other"], from: "2026-12-18" })).ids).toEqual([7, 9]);
    expect((await found({ types: "agent, person" })).ids).toEqual([1, 8]);
    // E7: every type named is no filter, and the header says so.
    const every = await found({ types: ["other", "tool", "agent", "person"] });
    expect(every.ids).toEqual([1, 3, 6, 7, 8, 9]);
    expect(every.head).toContain("(no filters)");
    expect((await found({ types: [] })).head).toContain("(no filters)");
    expect(
      (await found({ from: "2026-12-17T09:58", to: "2026-12-18", types: ["tool", "person"] })).head,
    ).toContain("(from 2026-12-17 09:58; to 2026-12-18; types person, tool)");
  });

  it("says when no entry has every word and the hits have only some of them", async () => {
    const registro = await conversation();
    const found = await call(registro, "search", { query: "prazo unicórnio" });
    expect(found.lines).toEqual([
      'Memory search for "prazo unicórnio" (no filters): no entry has all of these words. 1 entry has at least one of them.',
      CLOCK_NOTE,
      "#6 [2026-12-17 10:06 Thu] agent Scout: Scout aqui: o prazo da licitação é dia 30.",
      "Search for fewer words at a time.",
    ]);
    const several = await call(registro, "search", { query: "prazo diário unicórnio", limit: 1 });
    expect(several.lines[0]).toBe(
      'Memory search for "prazo diário unicórnio" (no filters): no entry has all of these words. 2 entries have at least one of them; showing the 1 most relevant.',
    );
    expect(several.lines.at(-1)).toBe(
      "1 more match is not shown. Before you add up, count or say this is all, see them too. Search for fewer words at a time, or add a period (from, to) or types, or raise limit (at most 20).",
    );
  });

  it("returns 8 hits unless asked, 20 at most, newest first among equals, and says how many are left", async () => {
    const registro = await store.registro("ana");
    await registro.appendMany(
      Array.from({ length: 25 }, (_, index) =>
        entry(at("2026-12-17T12:00:00Z") + index * MINUTE, "Reunião de pauta com a diretoria."),
      ),
    );
    const byDefault = await call(registro, "search", { query: "pauta" });
    expect(byDefault.lines[0]).toBe(
      'Memory search for "pauta" (no filters): 25 matches; showing the 8 most relevant.',
    );
    expect(ids(byDefault.lines)).toEqual([25, 24, 23, 22, 21, 20, 19, 18]);
    expect(byDefault.lines.at(-1)).toBe(
      "17 more matches are not shown. Before you add up, count or say this is all, see them too. Add words, a period (from, to) or types to narrow the search, or raise limit (at most 20).",
    );
    const most = await call(registro, "search", { query: "pauta", limit: 500 });
    expect(ids(most.lines)).toHaveLength(20);
    expect(most.lines[0]).toContain("25 matches; showing the 20 most relevant.");
    expect(most.lines.at(-1)).toBe(
      "5 more matches are not shown. Before you add up, count or say this is all, see them too. Add words, a period (from, to) or types to narrow the search.",
    );
    expect(ids((await call(registro, "search", { query: "pauta", limit: "3" })).lines)).toEqual([
      25, 24, 23,
    ]);
    expect(ids((await call(registro, "search", { query: "pauta", limit: 0 })).lines)).toEqual([25]);
    expect(ids((await call(registro, "search", { query: "pauta", limit: -4 })).lines)).toEqual([
      25,
    ]);
    expect(ids((await call(registro, "search", { query: "pauta", limit: 2.9 })).lines)).toEqual([
      25, 24,
    ]);
    const all = await call(registro, "search", { query: "pauta", from: "2026-12-17T09:20" });
    expect(all.lines[0]).toBe(
      'Memory search for "pauta" (from 2026-12-17 09:20): 5 matches, most relevant first.',
    );
    expect(ids(all.lines).at(-1)).toBe(21);
    expect(all.lines.at(-1)).toMatch(/^20 more entries match outside these filters\. /);
  });

  it("says that nothing was found, with the filters and what the record holds", async () => {
    const registro = await conversation();
    const nothing = await call(registro, "search", { query: "unicórnio" });
    expect(nothing.success).toBe(true);
    expect(nothing.text).toBe(NOT_FOUND_UNICORN);
    const filtered = await call(registro, "search", {
      query: "licitação",
      from: "2026-12-19",
      to: "2026-12-19T12:00",
      types: ["tool"],
    });
    expect(filtered.text).toBe(
      'Nothing found in memory for "licitação" (from 2026-12-19; to 2026-12-19 12:00; types tool). The record holds 10 entries from 2026-12-17 to 2026-12-18.\nWithout these filters, 4 entries match. Search again without them, or with others.',
    );
    // Nothing with a letter or a digit is nothing to look for.
    expect((await call(registro, "search", { query: "!!! ..." })).text).toBe(
      'Nothing found in memory for "!!! ..." (no filters). The record holds 10 entries from 2026-12-17 to 2026-12-18.',
    );
    const empty = await store.registro("nova");
    expect((await call(empty, "search", { query: "licitação" })).text).toBe(
      'Nothing found in memory for "licitação" (no filters). The record holds 0 entries.',
    );
    await empty.append(entry("2026-12-19T03:30:00Z", "Só isto."));
    expect((await call(empty, "search", { query: "licitação" })).text).toBe(
      `Nothing found in memory for "licitação" (no filters). The record holds 1 entry from 2026-12-19 to 2026-12-19.\n${OTHER_WORDING}`,
    );
  });

  it("says how many entries match without the filters when nothing does within them", async () => {
    const registro = await conversation();
    const second = async (args: Record<string, unknown>) => {
      const { lines } = await call(registro, "search", args);
      expect(lines[0]).toMatch(/^Nothing found in memory for /);
      expect(lines).toHaveLength(2);
      return lines[1];
    };
    const late = { from: "2026-12-19" };
    expect(await second({ query: "licitação", ...late })).toBe(
      "Without these filters, 4 entries match. Search again without them, or with others.",
    );
    expect(await second({ query: "prazo", types: ["person"] })).toBe(
      "Without these filters, 1 entry matches. Search again without them, or with others.",
    );
    expect(await second({ query: "prazo diário unicórnio", ...late })).toBe(
      "Without these filters, 2 entries have at least one of these words. Search again without them, or with others.",
    );
    expect(await second({ query: "prazo unicórnio", to: "2026-12-16" })).toBe(
      "Without these filters, 1 entry has at least one of these words. Search again without them, or with others.",
    );
    // Not there either: the filters are not what hides it.
    expect(await second({ query: "unicórnio", ...late })).toBe(OTHER_WORDING);
    // Nothing to look for, or nowhere to look: no advice.
    expect((await call(registro, "search", { query: "!!!", ...late })).lines).toHaveLength(1);
    const empty = await store.registro("nova");
    expect((await call(empty, "search", { query: "prazo", ...late })).text).toBe(
      'Nothing found in memory for "prazo" (from 2026-12-19). The record holds 0 entries.',
    );
  });

  it("says how many more entries have only some of the words when others have them all", async () => {
    const registro = await store.registro("ana");
    await registro.appendMany([
      entry("2026-12-17T12:00:00Z", "Recibo da oficina: 120 reais."),
      entry("2026-12-17T12:01:00Z", "A oficina ligou."),
    ]);
    const last = async (args: Record<string, unknown>) =>
      (await call(registro, "search", args)).lines.at(-1);
    expect(await last({ query: "recibo oficina" })).toBe(
      "1 more entry has only some of these words. Before you add up, count or say this is all, search for fewer words to see them.",
    );
    await registro.appendMany([
      entry("2026-12-18T12:00:00Z", "Recibo da padaria: 30 reais.", {
        kind: "answer",
        actor: "agent",
      }),
      entry("2026-12-18T12:01:00Z", "Recibo da oficina: 80 reais."),
    ]);
    const more =
      "2 more entries have only some of these words. Before you add up, count or say this is all, search for fewer words to see them.";
    const found = await call(registro, "search", { query: "recibo oficina" });
    expect(found.lines[0]).toBe(
      'Memory search for "recibo oficina" (no filters): 2 matches, most relevant first.',
    );
    expect(ids(found.lines)).toEqual([4, 1]);
    expect(found.lines).toHaveLength(5);
    expect(found.lines.at(-1)).toBe(more);
    // After the line about the matches that are not shown.
    const one = await call(registro, "search", { query: "recibo oficina", limit: 1 });
    expect(one.lines.slice(-2)).toEqual([
      "1 more match is not shown. Before you add up, count or say this is all, see them too. Add words, a period (from, to) or types to narrow the search, or raise limit (at most 20).",
      more,
    ]);
    // Within the same filters; and not when there is none, nor for one word or one phrase.
    expect(await last({ query: "recibo oficina", types: ["person"] })).toMatch(/^1 more entry has/);
    const none = await call(registro, "search", {
      query: "recibo oficina",
      from: "2026-12-18T09:01",
    });
    expect(ids(none.lines)).toEqual([4]);
    expect(none.text).not.toContain("only some of these words");
    expect(await last({ query: "recibo reais" })).toMatch(/^#\d /);
    expect(await last({ query: "recibo" })).toMatch(/^#\d /);
    expect(await last({ query: '"recibo da oficina"' })).toMatch(/^#\d /);
  });

  it("says how many more entries match outside the filters when some match within them", async () => {
    const registro = await conversation();
    const check =
      " outside these filters. Before you add up, count or say this is all, search without them to see whether they belong.";
    const asked = (args: Record<string, unknown>) => call(registro, "search", args);
    // #1, #3, #6 and #8 hold the word.
    const one = await asked({ query: "licitação", from: "2026-12-18" });
    expect(ids(one.lines)).toEqual([8]);
    expect(one.lines).toHaveLength(4);
    expect(one.lines.at(-1)).toBe(`3 more entries match${check}`);
    expect((await asked({ query: "licitação", to: "2026-12-17" })).lines.at(-1)).toBe(
      `1 more entry matches${check}`,
    );
    expect((await asked({ query: "licitação", types: ["tool"] })).lines.at(-1)).toBe(
      `3 more entries match${check}`,
    );
    // It counts from all that match within the filters, not from what is shown of them.
    expect(
      (await asked({ query: "licitação", to: "2026-12-17", limit: 1 })).lines.slice(-2),
    ).toEqual([
      "2 more matches are not shown. Before you add up, count or say this is all, see them too. Add words, a period (from, to) or types to narrow the search, or raise limit (at most 20).",
      `1 more entry matches${check}`,
    ]);

    // Only some of the words on both sides: #6 and #7 hold one of them each.
    expect(
      (await asked({ query: "prazo diário unicórnio", to: "2026-12-17" })).lines.slice(-2),
    ).toEqual([
      "Search for fewer words at a time.",
      `1 more entry has at least one of these words${check}`,
    ]);
    expect(
      (await asked({ query: "licitação diário unicórnio", types: ["agent"] })).lines.at(-1),
    ).toBe(`4 more entries have at least one of these words${check}`);
    // Only some of the words within, all of them outside: no "more", for these are the first.
    expect((await asked({ query: "prazo licitação", types: ["tool"] })).lines.at(-1)).toBe(
      `1 entry has all of these words${check}`,
    );
    await registro.append(entry("2026-12-18T13:00:00Z", "A licitação tem novo prazo."));
    expect((await asked({ query: "prazo licitação", types: ["tool"] })).lines.at(-1)).toBe(
      `2 entries have all of these words${check}`,
    );
  });

  it("does not count the message under way among what the filters leave out", async () => {
    const registro = await store.registro("ana");
    const asking = entry("2026-12-19T17:00:00Z", "Quanto paguei na oficina até ontem?");
    await registro.appendMany([entry("2026-12-17T12:00:00Z", "Paguei a oficina."), asking]);
    const asked = (args: Record<string, unknown>) =>
      call(registro, "search", args, { underWay: asking.key });
    const past = { query: "paguei oficina", to: "2026-12-18" };
    expect((await asked(past)).text).not.toContain("outside these filters");
    expect((await asked({ query: "quanto oficina", types: ["tool"] })).lines.at(-1)).toBe(
      "Without these filters, 1 entry has at least one of these words, not counting the message you are answering or what you said since. Search again without them, or with others.",
    );
    // Only the question has the words: another wording is what helps.
    expect((await asked({ query: "ontem", types: ["tool"] })).lines.at(-1)).toBe(
      OTHER_WORDING.replace("No entry has", "No entry before this message has"),
    );
    await registro.append(entry("2026-12-19T12:00:00Z", "Paguei outra oficina."));
    expect((await asked(past)).lines.at(-1)).toBe(
      "1 more entry matches outside these filters, not counting the message you are answering or what you said since. Before you add up, count or say this is all, search without them to see whether they belong.",
    );
  });

  it("does not take the message under way for an entry that has only some of the words", async () => {
    const registro = await store.registro("ana");
    const asking = entry("2026-12-19T17:00:00Z", "Quanto paguei na oficina?");
    await registro.appendMany([entry("2026-12-17T12:00:00Z", "Recibo da oficina."), asking]);
    const asked = (args: Record<string, unknown>) =>
      call(registro, "search", args, { underWay: asking.key });
    expect((await asked({ query: "recibo oficina" })).lines.at(-1)).toMatch(/^#1 /);
    await registro.append(entry("2026-12-18T12:00:00Z", "A oficina ligou."));
    expect((await asked({ query: "recibo oficina" })).lines.at(-1)).toBe(
      "1 more entry has only some of these words, not counting the message you are answering or what you said since. Before you add up, count or say this is all, search for fewer words to see them.",
    );
    // The question holds both words and is the only match of today: what holds one is told.
    expect((await asked({ query: "paguei oficina", from: "2026-12-19" })).lines.at(-1)).toBe(
      "2 entries have at least one of these words outside these filters, not counting the message you are answering or what you said since. Before you add up, count or say this is all, search without them to see whether they belong.",
    );
    // With only some of the words in the question alone, fewer words find nothing else.
    const some = await asked({ query: "quanto farmácia" });
    expect(some.lines.at(-1)).toMatch(/^The only match is the message you are answering\. /);
  });

  it("does not take what the agent said since the message for something found", async () => {
    const registro = await store.registro("ana");
    const asking = entry("2026-12-19T17:00:00Z", "Quanto gastei na farmácia?");
    const said = (text: string) =>
      entry("2026-12-19T17:01:00Z", text, { kind: "answer", actor: "agent", turnId: "turn-1" });
    await registro.appendMany([
      entry("2026-12-17T12:00:00Z", "Paguei a drogaria."),
      asking,
      said("Vou procurar os gastos da farmácia."),
    ]);
    const context = { underWay: asking.key, turnId: "turn-1" };
    const asked = (args: Record<string, unknown>) => call(registro, "search", args, context);
    const another = OTHER_WORDING.replace("No entry has any of these words. ", "");
    // It may be a result of this turn, which a compaction took out of its context.
    const first = "Read what you said first: it may already hold the answer.";
    // They stay listed: nothing found is hidden.
    const both = await asked({ query: "farmácia" });
    expect(ids(both.lines).sort()).toEqual([2, 3]);
    expect(both.lines.at(-1)).toBe(
      `The only matches are the message you are answering and what you said since. ${first} ${another}`,
    );
    expect((await asked({ query: "procurar" })).lines.at(-1)).toBe(
      `The only match is what you said since the message you are answering. ${first} ${another}`,
    );
    expect((await asked({ query: "farmácia", types: ["tool"] })).lines.at(-1)).toBe(
      `No entry before this message has any of these words. ${another}`,
    );
    await registro.append(said("Procurar também o recibo."));
    expect((await asked({ query: "procurar" })).lines.at(-1)).toBe(
      `The only matches are what you said since the message you are answering. ${first} ${another}`,
    );
    // What a tool returned in this very turn counts.
    await registro.append(
      toolResult("2026-12-19T17:02:00Z", "shell", "farmácia: 40 reais", "call-1"),
    );
    expect((await asked({ query: "farmácia" })).text).not.toContain("The only match");
    expect((await asked({ query: "farmácia", types: ["person"] })).lines.at(-1)).toMatch(
      /^1 more entry matches outside these filters, not counting the message you are answering or what you said since\. /,
    );
  });

  it("tells to try another wording when the only match is the message under way", async () => {
    const registro = await store.registro("ana");
    const asking = entry("2026-12-19T17:00:00Z", "Quanto gastei na farmácia?");
    await registro.appendMany([entry("2026-12-17T12:00:00Z", "Paguei a drogaria."), asking]);
    const asked = (query: string) => call(registro, "search", { query }, { underWay: asking.key });
    const found = await asked("farmácia");
    expect(ids(found.lines)).toEqual([2]);
    expect(found.lines.at(-1)).toBe(
      OTHER_WORDING.replace(
        "No entry has any of these words.",
        "The only match is the message you are answering.",
      ),
    );
    expect((await asked("drogaria")).lines.at(-1)).toMatch(/^#1 /);
    await registro.append(entry("2026-12-18T12:00:00Z", "Farmácia: 40 reais."));
    expect((await asked("farmácia")).text).not.toContain("The only match");
  });

  it("says nothing of other entries when none matches outside the filters, or without any", async () => {
    const registro = await conversation();
    const search = vi.spyOn(registro, "search");
    for (const [args, reads] of [
      [{ query: "licitação" }, 1],
      [{ query: "licitação", types: [...MEMORY_TYPES] }, 1],
      [{ query: "licitação", from: "2026-12-17", to: "2026-12-18" }, 2],
      [{ query: "prazo", types: ["other"] }, 2],
      [{ query: "prazo unicórnio", types: ["other"] }, 2],
    ] as const) {
      search.mockClear();
      const found = await call(registro, "search", args);
      expect(ids(found.lines).length).toBeGreaterThan(0);
      expect(found.text).not.toContain("outside these filters");
      expect(search).toHaveBeenCalledTimes(reads);
    }

    // Nor when it cannot be read, or cannot be compared: the hits are answered as they are.
    search.mockRestore();
    const within = await registro.search({ query: "licitação", types: ["tool"] });
    const args = { query: "licitação", types: ["tool"] };
    const failing = vi
      .spyOn(registro, "search")
      .mockResolvedValueOnce(within)
      .mockRejectedValueOnce(new MemoryUnavailableError("io"));
    const failed = await call(registro, "search", args);
    expect(failed.outcome).toMatchObject({ unavailable: false, code: null });
    expect(failed.lines).toHaveLength(3);
    expect(failed.lines.at(-1)).toMatch(/^#3 /);
    failing
      .mockResolvedValueOnce(within)
      .mockResolvedValueOnce({ ...within, matched: "any", total: 9 });
    expect((await call(registro, "search", args)).text).toBe(failed.text);
  });

  it("says that a phrase is absent, not its words, when only the phrase was looked for", async () => {
    const registro = await store.registro("ana");
    await registro.appendMany([
      entry("2026-12-17T12:00:00Z", "A chave do portão ficou com o vizinho."),
      entry("2026-12-17T12:01:00Z", "Comprei um porta retrato azul."),
    ]);
    const another = OTHER_WORDING.replace("No entry has any of these words. ", "");
    const phrase =
      "No entry has these words as you wrote them. Words in quotation marks, or joined by a sign, are found only together and in that order: search for them as separate words.";
    const second = async (query: string) => {
      const { lines } = await call(registro, "search", { query });
      expect(lines[0]).toMatch(/^Nothing found in memory for /);
      expect(lines).toHaveLength(2);
      return lines[1];
    };
    // In another order, apart, and joined by a sign.
    for (const query of ['"portão da chave"', '"chave vizinho"', "retrato-porta", "azul/porta"]) {
      expect(await second(query), query).toBe(`${phrase} ${another}`);
    }
    for (const query of ["janela", "janela telhado", '"janela"']) {
      expect(await second(query), query).toBe(OTHER_WORDING);
    }
    // What it advises finds the entry.
    expect(ids((await call(registro, "search", { query: "retrato porta" })).lines)).toEqual([2]);
  });

  it("advises to leave out the most common words when over 100 entries have only some", async () => {
    const registro = await store.registro("ana");
    await registro.appendMany([
      entry("2026-12-17T12:00:00Z", "chave de casa"),
      ...Array.from({ length: 100 }, (_, index) =>
        entry(at("2026-12-17T13:00:00Z") + index * MINUTE, `conta de luz ${index}`),
      ),
    ]);
    const last = async () =>
      (await call(registro, "search", { query: "chave de casa" })).lines.at(-1);
    const more = (count: number) =>
      `${count} more entries have only some of these words. Before you add up, count or say this is all, search for fewer words to see them.`;
    expect(await last()).toBe(more(100));
    await registro.append(entry("2026-12-18T12:00:00Z", "conta de gás"));
    expect(await last()).toBe(`${more(101)} Leave out the most common words first.`);
  });

  it("asks the record one more time at most, and answers without the advice when that fails", async () => {
    const registro = await conversation();
    const search = vi.spyOn(registro, "search");
    await call(registro, "search", { query: "licitação" });
    await call(registro, "search", { query: "unicórnio" });
    expect(search).toHaveBeenCalledTimes(2);
    search.mockClear();
    const args = { query: "licitação", from: "2026-12-19" };
    await call(registro, "search", args);
    expect(search).toHaveBeenCalledTimes(2);

    search.mockRestore();
    const within = await registro.search({ query: "licitação", from: NOW });
    vi.spyOn(registro, "search")
      .mockResolvedValueOnce(within)
      .mockRejectedValueOnce(new MemoryUnavailableError("io"));
    const failed = await call(registro, "search", args);
    expect(failed.outcome).toMatchObject({ unavailable: false, code: null });
    expect(failed.success).toBe(true);
    expect(failed.text).toBe(
      'Nothing found in memory for "licitação" (from 2026-12-19). The record holds 10 entries from 2026-12-17 to 2026-12-18.',
    );
  });

  it("takes AND, OR, NOT, -x and a:b as plain words", async () => {
    const registro = await conversation();
    await registro.appendMany([
      entry("2026-12-18T13:00:00Z", "Do NOT sign it OR send it AND keep the ratio a:b at -x."),
    ]);
    for (const [query, expected] of [
      // "command not found" holds the word too.
      ["NOT", [9, 11]],
      ["OR", [11]],
      ["AND", [11]],
      ["a:b", [11]],
      ["-x", [11]],
      ["NOT sign", [11]],
      ["sign AND keep", [11]],
      ["x", [11]],
      ["-found", [9]],
      ["NOT:found", [9]],
    ] as const) {
      const found = await call(registro, "search", { query });
      expect(found.success, query).toBe(true);
      expect(
        ids(found.lines).sort((left, right) => left - right),
        query,
      ).toEqual(expected);
      expect(found.lines[0], query).toContain(
        expected.length === 1 ? ": 1 match." : ": 2 matches, most relevant first.",
      );
    }
    // Nothing is excluded by NOT or by a minus: the words are looked for.
    expect((await call(registro, "search", { query: "licitação NOT prazo" })).lines[0]).toContain(
      "no entry has all of these words",
    );
    for (const query of [
      '"',
      '""',
      '"unclosed phrase',
      "a:",
      ":b",
      "(",
      "*",
      "NEAR(",
      "^x",
      "x^2",
    ]) {
      const found = await call(registro, "search", { query });
      expect(found.success, query).toBe(true);
    }
  });

  it("never returns a memory tool's own call or result", async () => {
    const registro = await conversation();
    await registro.appendMany([
      {
        ...toolCall("2026-12-18T13:00:00Z", "bastion_memory.search", '{"query":"licitação"}', "m1"),
        visibility: "trace",
      },
      {
        ...toolResult(
          "2026-12-18T13:00:01Z",
          "bastion_memory.search",
          'Memory search for "licitação" (no filters): 4 matches, most relevant first.',
          "m1",
        ),
        visibility: "trace",
      },
    ]);
    const found = await call(registro, "search", { query: "licitação" });
    expect(ids(found.lines).sort()).toEqual([1, 3, 6, 8]);
    expect(found.text).not.toContain("bastion_memory");
    const day = await call(registro, "timeline", { from: "2026-12-18" });
    expect(ids(day.lines)).toEqual([7, 8, 9, 10]);
    for (const id of [11, 12]) {
      const opened = await call(registro, "open", { id });
      expect(opened.success).toBe(false);
      expect(opened.text).toBe(`No entry #${id} in memory.`);
    }
    // Nor as a neighbour of the entry before them.
    expect((await call(registro, "open", { id: 10, after: 5 })).text).not.toContain(
      "bastion_memory",
    );
  });
});

// --- timeline ------------------------------------------------------------------------------------

describe("timeline", () => {
  it("lists a day in order, with the session marks", async () => {
    const registro = await conversation();
    const day = await call(registro, "timeline", { from: "2026-12-17", to: "2026-12-17" });
    expect(day.success).toBe(true);
    expect(day.text).toBe(
      [
        "Memory timeline from 2026-12-17 to 2026-12-17 (all types): 6 entries, oldest first.",
        CLOCK_NOTE,
        "#1 [2026-12-17 09:58 Thu] person: Bom dia! Abre o edital da licitação e me diz o número do processo.",
        '#2 [2026-12-17 09:58 Thu] tool openbot_browser.open call: {"url":"https://compras.example/edital/77"}',
        "#3 [2026-12-17 09:58 Thu] tool openbot_browser.open result: Edital de Licitação nº 77 Processo 2026/001.234-5 Valor global: R$ 1.234.567,89",
        "#4 [2026-12-17 09:59 Thu] agent: O processo é 2026/001.234-5.",
        "#5 [2026-12-17 10:02 Thu] bastion: Codex compacted the context of this conversation. It held 180000 of 200000 tokens.",
        "#6 [2026-12-17 10:06 Thu] agent Scout: Scout aqui: o prazo da licitação é dia 30.",
        "No more entries in this period.",
      ].join("\n"),
    );
  });

  it("reads the period in local time, both ends included, up to now when it has no end", async () => {
    const registro = await conversation();
    const listed = async (args: Record<string, unknown>) => {
      const result = await call(registro, "timeline", args);
      return { ids: ids(result.lines), head: result.lines[0] };
    };
    expect(await listed({ from: "2026-12-18" })).toEqual({
      ids: [7, 8, 9, 10],
      head: "Memory timeline from 2026-12-18 to now (all types): 4 entries, oldest first.",
    });
    expect((await listed({ from: "2026-12-17", to: "2026-12-18" })).ids).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);
    // A minute holds everything the clock showed within it: #1 at :00, #2 at :10, #3 at :20.
    expect(await listed({ from: "2026-12-17T09:58", to: "2026-12-17T09:58" })).toEqual({
      ids: [1, 2, 3],
      head: "Memory timeline from 2026-12-17 09:58 to 2026-12-17 09:58 (all types): 3 entries, oldest first.",
    });
    expect((await listed({ from: "2026-12-17T09:59", to: "2026-12-17T10:02" })).ids).toEqual([
      4, 5,
    ]);
    expect((await listed({ from: "2026-12-17T10:03", to: "2026-12-18T09:00" })).ids).toEqual([
      6, 7,
    ]);
    expect((await listed({ from: "2026-12-17 10:06", to: "2026-12-17" })).ids).toEqual([6]);
  });

  it("lists the day before yesterday of the injected clock as that local day", async () => {
    // In São Paulo a day runs from 03:00 UTC to 03:00 UTC. The day before a Saturday afternoon's
    // yesterday is Thursday the 17th.
    const registro = await store.registro("ana");
    await registro.appendMany([
      entry("2026-12-17T02:59:59.999Z", "quarta, 23:59"),
      entry("2026-12-17T03:00:00.000Z", "quinta, 00:00"),
      entry("2026-12-17T15:00:00.000Z", "quinta, meio-dia"),
      entry("2026-12-18T02:59:59.999Z", "quinta, 23:59"),
      entry("2026-12-18T03:00:00.000Z", "sexta, 00:00"),
      entry("2026-12-19T12:00:00.000Z", "sábado, 09:00"),
    ]);
    // The agent learns the date from the header of any answer, and counts two days back.
    const header = (await call(registro, "timeline", { from: "2026-01-01", limit: 1 })).lines[1];
    expect(header).toBe(CLOCK_NOTE);
    const day = twoDaysBefore(header);
    expect(day).toBe("2026-12-17");
    const listed = await call(registro, "timeline", { from: day, to: day });
    expect(listed.lines).toEqual([
      "Memory timeline from 2026-12-17 to 2026-12-17 (all types): 3 entries, oldest first.",
      CLOCK_NOTE,
      "#2 [2026-12-17 00:00 Thu] person: quinta, 00:00",
      "#3 [2026-12-17 12:00 Thu] person: quinta, meio-dia",
      "#4 [2026-12-17 23:59 Thu] person: quinta, 23:59",
      "No more entries in this period.",
    ]);
    // The same instant in another zone is another day: the zone decides, not UTC.
    const utc = await call(registro, "timeline", { from: day, to: day }, { timeZone: "UTC" });
    expect(ids(utc.lines)).toEqual([1, 2, 3]);
    expect(utc.lines[1]).toBe("Times are local: UTC (UTC+00:00). Now: 2026-12-19 17:23 Saturday.");
  });

  it("takes whole the day before yesterday when the clocks changed on it", async () => {
    // New York, Sunday 8 March 2026: 23 hours, from 05:00 UTC to 04:00 UTC, no 02:00 to 03:00.
    const spring = await store.registro("spring");
    await spring.appendMany([
      entry("2026-03-08T04:59:59.999Z", "Saturday 23:59"),
      entry("2026-03-08T05:00:00.000Z", "Sunday 00:00"),
      entry("2026-03-08T06:59:00.000Z", "Sunday 01:59, before the clocks jump"),
      entry("2026-03-08T07:00:00.000Z", "Sunday 03:00, after the clocks jumped"),
      entry("2026-03-09T03:59:59.999Z", "Sunday 23:59"),
      entry("2026-03-09T04:00:00.000Z", "Monday 00:00"),
    ]);
    const tuesday = { now: () => at("2026-03-10T16:00:00Z"), timeZone: NEW_YORK };
    const springHeader = (await call(spring, "search", { query: "Sunday" }, tuesday)).lines[1];
    expect(springHeader).toBe(
      "Times are local: America/New_York (UTC-04:00). Now: 2026-03-10 12:00 Tuesday.",
    );
    const springDay = twoDaysBefore(springHeader);
    expect(springDay).toBe("2026-03-08");
    expect(
      (await call(spring, "timeline", { from: springDay, to: springDay }, tuesday)).lines,
    ).toEqual([
      "Memory timeline from 2026-03-08 to 2026-03-08 (all types): 4 entries, oldest first.",
      springHeader,
      "#2 [2026-03-08 00:00 Sun] person: Sunday 00:00",
      "#3 [2026-03-08 01:59 Sun] person: Sunday 01:59, before the clocks jump",
      "#4 [2026-03-08 03:00 Sun] person: Sunday 03:00, after the clocks jumped",
      "#5 [2026-03-08 23:59 Sun] person: Sunday 23:59",
      "No more entries in this period.",
    ]);

    // Sunday 1 November 2026: 25 hours, from 04:00 UTC to 05:00 UTC, 01:30 twice.
    const autumn = await store.registro("autumn");
    await autumn.appendMany([
      entry("2026-11-01T03:59:59.999Z", "Saturday 23:59"),
      entry("2026-11-01T04:00:00.000Z", "Sunday 00:00"),
      entry("2026-11-01T05:30:00.000Z", "Sunday 01:30, the first time"),
      entry("2026-11-01T06:30:00.000Z", "Sunday 01:30, the second time"),
      entry("2026-11-02T04:59:59.999Z", "Sunday 23:59"),
      entry("2026-11-02T05:00:00.000Z", "Monday 00:00"),
    ]);
    const later = { now: () => at("2026-11-03T17:00:00Z"), timeZone: NEW_YORK };
    const autumnHeader = (await call(autumn, "search", { query: "Sunday" }, later)).lines[1];
    expect(autumnHeader).toBe(
      "Times are local: America/New_York (UTC-05:00). Now: 2026-11-03 12:00 Tuesday.",
    );
    const autumnDay = twoDaysBefore(autumnHeader);
    expect(autumnDay).toBe("2026-11-01");
    expect(
      (await call(autumn, "timeline", { from: autumnDay, to: autumnDay }, later)).lines,
    ).toEqual([
      "Memory timeline from 2026-11-01 to 2026-11-01 (all types): 4 entries, oldest first.",
      autumnHeader,
      "#2 [2026-11-01 00:00 Sun] person: Sunday 00:00",
      "#3 [2026-11-01 01:30 Sun] person: Sunday 01:30, the first time",
      "#4 [2026-11-01 01:30 Sun] person: Sunday 01:30, the second time",
      "#5 [2026-11-01 23:59 Sun] person: Sunday 23:59",
      "No more entries in this period.",
    ]);
    // The minute the clocks showed twice is taken whole.
    expect(
      ids(
        (
          await call(
            autumn,
            "timeline",
            { from: "2026-11-01T01:30", to: "2026-11-01T01:30" },
            later,
          )
        ).lines,
      ),
    ).toEqual([3, 4]);

    // São Paulo, Sunday 4 November 2018, when it still changed its clocks: the day began at 01:00.
    const midnight = await store.registro("midnight");
    await midnight.appendMany([
      entry("2018-11-04T02:59:59.999Z", "sábado, 23:59"),
      entry("2018-11-04T03:00:00.000Z", "domingo, 01:00, o primeiro instante do dia"),
      entry("2018-11-05T01:59:59.999Z", "domingo, 23:59"),
      entry("2018-11-05T02:00:00.000Z", "segunda, 00:00"),
    ]);
    const then = { now: () => at("2018-11-06T15:00:00Z"), timeZone: SAO_PAULO };
    const thenHeader = (await call(midnight, "search", { query: "domingo" }, then)).lines[1];
    expect(thenHeader).toBe(
      "Times are local: America/Sao_Paulo (UTC-02:00). Now: 2018-11-06 13:00 Tuesday.",
    );
    const thatDay = twoDaysBefore(thenHeader);
    expect(thatDay).toBe("2018-11-04");
    expect((await call(midnight, "timeline", { from: thatDay, to: thatDay }, then)).lines).toEqual([
      "Memory timeline from 2018-11-04 to 2018-11-04 (all types): 2 entries, oldest first.",
      thenHeader,
      "#2 [2018-11-04 01:00 Sun] person: domingo, 01:00, o primeiro instante do dia",
      "#3 [2018-11-04 23:59 Sun] person: domingo, 23:59",
      "No more entries in this period.",
    ]);
  });

  it("lists session marks only without types, or with every type", async () => {
    const registro = await conversation();
    const listed = async (types: unknown) => {
      const result = await call(registro, "timeline", { from: "2026-12-17", types });
      return { ids: ids(result.lines), head: result.lines[0] };
    };
    expect((await listed(undefined)).ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await listed(["person"])).toEqual({
      ids: [1],
      head: "Memory timeline from 2026-12-17 to now (types person): 1 entry, oldest first.",
    });
    expect((await listed(["agent"])).ids).toEqual([4, 8]);
    expect((await listed(["tool"])).ids).toEqual([2, 3, 9]);
    expect((await listed(["other"])).ids).toEqual([6, 7, 10]);
    expect(await listed(["tool", "person", "tool"])).toEqual({
      ids: [1, 2, 3, 9],
      head: "Memory timeline from 2026-12-17 to now (types person, tool): 4 entries, oldest first.",
    });
    // Three types leave the mark out; the four of them are no filter at all (E7).
    expect((await listed(["person", "agent", "tool"])).ids).toEqual([1, 2, 3, 4, 8, 9]);
    expect(await listed(["person", "agent", "tool", "other"])).toEqual({
      ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
      head: "Memory timeline from 2026-12-17 to now (all types): 10 entries, oldest first.",
    });
    expect((await listed([])).ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect((await listed(null)).ids).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("says how many entries remain and goes on after the last one listed", async () => {
    const registro = await store.registro("ana");
    await registro.appendMany(
      Array.from({ length: 95 }, (_, index) =>
        entry(at("2026-12-17T12:00:00Z") + index * MINUTE, `Mensagem ${index + 1}`),
      ),
    );
    const first = await call(registro, "timeline", { from: "2026-12-17", to: "2026-12-17" });
    expect(first.lines[0]).toBe(
      "Memory timeline from 2026-12-17 to 2026-12-17 (all types): 95 entries; showing the first 40, oldest first.",
    );
    expect(ids(first.lines)).toEqual(Array.from({ length: 40 }, (_, index) => index + 1));
    expect(first.lines.at(-1)).toBe(
      "55 more entries in this period. Call timeline again with the same arguments and after 40.",
    );
    const second = await call(registro, "timeline", {
      from: "2026-12-17",
      to: "2026-12-17",
      after: 40,
    });
    expect(second.lines[0]).toBe(
      "Memory timeline from 2026-12-17 to 2026-12-17 after #40 (all types): 55 entries; showing the first 40, oldest first.",
    );
    expect(ids(second.lines)).toEqual(Array.from({ length: 40 }, (_, index) => index + 41));
    expect(second.lines.at(-1)).toBe(
      "15 more entries in this period. Call timeline again with the same arguments and after 80.",
    );
    const third = await call(registro, "timeline", {
      from: "2026-12-17",
      to: "2026-12-17",
      after: "#80",
    });
    expect(ids(third.lines)).toEqual(Array.from({ length: 15 }, (_, index) => index + 81));
    expect(third.lines[0]).toContain("after #80 (all types): 15 entries, oldest first.");
    expect(third.lines.at(-1)).toBe("No more entries in this period.");
    // 80 at most, and one left over is said in the singular.
    const most = await call(registro, "timeline", { from: "2026-12-17", limit: 1_000 });
    expect(ids(most.lines)).toHaveLength(80);
    const almost = await call(registro, "timeline", { from: "2026-12-17", limit: 80, after: 14 });
    expect(almost.lines.at(-1)).toBe(
      "1 more entry in this period. Call timeline again with the same arguments and after 94.",
    );
    // Past the end, and after an entry that does not exist.
    const past = await call(registro, "timeline", {
      from: "2026-12-17",
      to: "2026-12-17",
      after: 95,
    });
    expect(past.success).toBe(true);
    expect(past.text).toBe("No more entries between 2026-12-17 and 2026-12-17 after #95.");
    const unknown = await call(registro, "timeline", { from: "2026-12-17", after: 4_000 });
    expect(unknown.success).toBe(false);
    expect(unknown.text).toBe("No entry #4000 in memory.");
    expect((await call(registro, "timeline", { from: "2026-12-17", after: 0 })).text).toBe(
      "No entry #0 in memory.",
    );
  });

  it("says that a period holds nothing", async () => {
    const registro = await conversation();
    const nothing = await call(registro, "timeline", { from: "2026-12-10", to: "2026-12-11" });
    expect(nothing.success).toBe(true);
    expect(nothing.text).toBe("Nothing in memory between 2026-12-10 and 2026-12-11.");
    expect((await call(registro, "timeline", { from: "2026-12-19" })).text).toBe(
      "Nothing in memory between 2026-12-19 and now.",
    );
    expect(
      (await call(registro, "timeline", { from: "2026-12-17T11:00", to: "2026-12-17T12:30" })).text,
    ).toBe("Nothing in memory between 2026-12-17 11:00 and 2026-12-17 12:30.");
    // The type asked for is part of what was not found.
    expect(
      (await call(registro, "timeline", { from: "2026-12-17", to: "2026-12-17", types: ["other"] }))
        .lines[0],
    ).toContain("1 entry");
    expect(
      (
        await call(registro, "timeline", {
          from: "2026-12-18",
          to: "2026-12-18",
          types: ["person"],
        })
      ).text,
    ).toBe("Nothing in memory between 2026-12-18 and 2026-12-18 (types person).");
  });

  it("refuses a date that is not one, a period without a start and one the wrong way round", async () => {
    const registro = await conversation();
    const refusedWith = async (tool: string, args: unknown) => {
      const result = await call(registro, tool, args);
      expect(result.success, JSON.stringify(args)).toBe(false);
      expect(result.outcome.unavailable).toBe(false);
      return result.text;
    };
    const invalid = (value: string) =>
      `Invalid date "${value}". Use YYYY-MM-DD or YYYY-MM-DDTHH:mm (local time).`;
    for (const value of [
      "17/12/2026",
      "2026-02-30",
      "2026-12-17T25:00",
      "yesterday",
      "2026-12-17T10:00:00Z",
      "2026-12",
    ]) {
      expect(await refusedWith("timeline", { from: value })).toBe(invalid(value));
      expect(await refusedWith("timeline", { from: "2026-12-17", to: value })).toBe(invalid(value));
      expect(await refusedWith("search", { query: "licitação", from: value })).toBe(invalid(value));
      expect(await refusedWith("search", { query: "licitação", to: value })).toBe(invalid(value));
    }
    expect(await refusedWith("timeline", { from: 20_261_217 })).toBe(invalid("20261217"));
    expect(await refusedWith("timeline", { from: { day: 17 } })).toBe(invalid('{"day":17}'));
    expect(await refusedWith("timeline", { from: `2026-12-17 ${"x".repeat(500)}` })).toBe(
      invalid(`2026-12-17 ${"x".repeat(48)}…`),
    );
    for (const args of [{}, { to: "2026-12-17" }, { from: null }, { from: "  " }]) {
      expect(await refusedWith("timeline", args)).toBe(
        'Missing "from": the first day or minute of the period, as YYYY-MM-DD or YYYY-MM-DDTHH:mm (local time).',
      );
    }
    expect(await refusedWith("timeline", { from: "2026-12-18", to: "2026-12-17" })).toBe(
      "Invalid period: from 2026-12-18 is after to 2026-12-17. Give the earlier date as from.",
    );
    expect(
      await refusedWith("search", { query: "x", from: "2026-12-17T10:01", to: "2026-12-17T10:00" }),
    ).toBe(
      "Invalid period: from 2026-12-17 10:01 is after to 2026-12-17 10:00. Give the earlier date as from.",
    );
    expect(await refusedWith("timeline", { from: "2026-12-18", to: "2026-12-17T23:59" })).toBe(
      "Invalid period: from 2026-12-18 is after to 2026-12-17 23:59. Give the earlier date as from.",
    );
    // A minute the clocks skipped holds nothing, and is not the wrong way round.
    const skipped = await call(
      registro,
      "timeline",
      { from: "2026-03-08T02:30", to: "2026-03-08T02:30" },
      { timeZone: NEW_YORK },
    );
    expect(skipped.success).toBe(true);
    expect(skipped.text).toBe("Nothing in memory between 2026-03-08 02:30 and 2026-03-08 02:30.");
  });
});

/** The date two days before the `Now:` of an answer's second line, as an agent would count it. */
function twoDaysBefore(clockNote: string): string {
  const now = /Now: (\d{4})-(\d{2})-(\d{2}) \d{2}:\d{2} [A-Z][a-z]+day\.$/.exec(clockNote);
  if (!now) throw new Error("The answer does not tell the current date.");
  return new Date(Date.UTC(Number(now[1]), Number(now[2]) - 1, Number(now[3]) - 2))
    .toISOString()
    .slice(0, 10);
}

// --- open ----------------------------------------------------------------------------------------

interface Part {
  text: string;
  from: number;
  to: number;
  of: number;
  /** The offset the last line tells to go on from, or null at the end of the entry. */
  next: number | null;
}

const END_OF_TEXT = "\n--- end of the text shown ---\n";

/** The text an `open` answer shows and what its first and last lines say about it. */
function partOf(answer: string, id: number): Part {
  const start = new RegExp(
    `^--- text of #${id}, characters (\\d+) to (\\d+) of (\\d+) ---\\n`,
    "m",
  );
  const head = start.exec(answer);
  if (!head) throw new Error("The answer shows no text.");
  const body = answer.slice(head.index + head[0].length);
  const end = body.lastIndexOf(END_OF_TEXT);
  if (end === -1) throw new Error("The text shown has no end.");
  const last = body.slice(end + END_OF_TEXT.length);
  const [from, to, of] = [Number(head[1]), Number(head[2]), Number(head[3])];
  expect(answer.split("\n")[0]).toBe(`Memory entry #${id}: characters ${from} to ${to} of ${of}.`);
  let next: number | null = null;
  if (last === `End of entry #${id}.`) {
    expect(to).toBe(of);
  } else {
    expect(last).toBe(
      `More text: characters ${to} to ${of} are not shown. Call open again with id ${id} and offset ${to}.`,
    );
    expect(to).toBeLessThan(of);
    next = to;
  }
  return { text: body.slice(0, end), from, to, of, next };
}

/** Reads an entry to its end the way an agent does: each call from the offset the last one gave. */
async function readThrough(
  registro: Registro,
  id: number,
  args: Record<string, unknown> = {},
  context: Partial<MemoryToolContext> = {},
): Promise<{ text: string; parts: Part[]; answers: string[] }> {
  const parts: Part[] = [];
  const answers: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const answer = await call(registro, "open", { id, ...args, offset }, context);
    expect(answer.success).toBe(true);
    const part = partOf(answer.text, id);
    expect(part.from).toBe(offset);
    // Characters are code points: what a part holds is what its offsets say.
    expect([...part.text]).toHaveLength(part.to - part.from);
    // Reading on always moves forward.
    if (part.next !== null) expect(part.next).toBeGreaterThan(offset);
    parts.push(part);
    answers.push(answer.text);
    offset = part.next;
    if (parts.length > 2_000) throw new Error("Reading on does not end.");
  }
  return { text: parts.map((part) => part.text).join(""), parts, answers };
}

/** A long text that never repeats: a slip of one character anywhere shows. */
function longText(characters: number): string {
  const pieces: string[] = [];
  let length = 0;
  for (let line = 0; length < characters; line += 1) {
    const piece = `Linha ${line}: licitação nº ${line * 7919}, valor R$ ${(line * 31) % 9973},00.\n`;
    pieces.push(piece);
    length += piece.length;
  }
  return pieces.join("").slice(0, characters);
}

describe("open", () => {
  it("shows the entry in its place among its neighbours, its details and its text", async () => {
    const registro = await conversation();
    const opened = await call(registro, "open", { id: 3 });
    expect(opened.success).toBe(true);
    expect(opened.text).toBe(
      [
        "Memory entry #3: characters 0 to 79 of 79.",
        CLOCK_NOTE,
        "#1 [2026-12-17 09:58 Thu] person: Bom dia! Abre o edital da licitação e me diz o número do processo.",
        '#2 [2026-12-17 09:58 Thu] tool openbot_browser.open call: {"url":"https://compras.example/edital/77"}',
        "#3 [2026-12-17 09:58 Thu] tool openbot_browser.open result: (this entry; its text is below)",
        "#4 [2026-12-17 09:59 Thu] agent: O processo é 2026/001.234-5.",
        "#5 [2026-12-17 10:02 Thu] bastion: Codex compacted the context of this conversation. It held 180000 of 200000 tokens.",
        "--- text of #3, characters 0 to 79 of 79 ---",
        "Edital de Licitação nº 77",
        "Processo 2026/001.234-5",
        "Valor global: R$ 1.234.567,89",
        "--- end of the text shown ---",
        "End of entry #3.",
      ].join("\n"),
    );
    expect(partOf(opened.text, 3)).toEqual({
      text: "Edital de Licitação nº 77\nProcesso 2026/001.234-5\nValor global: R$ 1.234.567,89",
      from: 0,
      to: 79,
      of: 79,
      next: null,
    });
  });

  it("lists up to five neighbours on each side, two unless asked, none on request", async () => {
    const registro = await conversation();
    const around = async (args: Record<string, unknown>) =>
      ids((await call(registro, "open", { id: 5, ...args })).lines);
    expect(await around({})).toEqual([3, 4, 5, 6, 7]);
    expect(await around({ before: 0, after: 0 })).toEqual([5]);
    expect(await around({ before: 1, after: 3 })).toEqual([4, 5, 6, 7, 8]);
    expect(await around({ before: 5, after: 5 })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await around({ before: 50, after: "50" })).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(await around({ before: -3, after: null })).toEqual([5, 6, 7]);
    // At the ends of the record there is nothing on one side.
    expect(ids((await call(registro, "open", { id: 1 })).lines)).toEqual([1, 2, 3]);
    expect(ids((await call(registro, "open", { id: 10 })).lines)).toEqual([8, 9, 10]);
    // The id is the number after the #, however the agent copies it.
    for (const id of ["5", "#5", " #5 ", "# 5", 5.0])
      expect(await around({ id })).toEqual([3, 4, 5, 6, 7]);
  });

  it("finds a recovered entry like any other, and says where it came from when opened", async () => {
    const registro = await store.registro("chief");
    const old = { origin: "recovered", provider: "codex" } as const;
    await registro.appendMany([
      { ...toolCall("2026-11-03T12:00:00Z", "shell", "lookup", "c1"), ...old },
      { ...toolResult("2026-11-03T12:00:00Z", "shell", "Protocol 7731-QX", "c1"), ...old },
      {
        ...toolResult("2026-11-03T12:01:00Z", "shell", "no such file", "c2", {
          isError: true,
          approximateTime: true,
        }),
        ...old,
      },
    ]);
    const found = await call(registro, "search", { query: "7731-QX" });
    expect(found.lines.at(-1)).toBe(
      "#2 [2026-11-03 09:00 Tue] tool shell result: [recovered] Protocol 7731-QX",
    );
    const details = async (id: number) =>
      (await call(registro, "open", { id, before: 0, after: 0 })).lines.filter((line) =>
        line.startsWith("Details of #"),
      );
    expect(await details(2)).toEqual([
      "Details of #2: recovered from the provider's copy of the conversation, which may be shortened; provider codex.",
    ]);
    expect(await details(3)).toEqual([
      "Details of #3: the tool reported an error; recovered from the provider's copy of the conversation, which may be shortened; its time is approximate; provider codex.",
    ]);
  });

  it("tags a recovered entry in every list, and no other", async () => {
    const registro = await store.registro("chief");
    const failed = (id: string, meta = {}) =>
      toolResult("2026-11-03T12:00:00Z", "shell", "no such file", id, { isError: true, ...meta });
    const approximateTime = true;
    await registro.appendMany([
      { ...toolCall("2026-11-03T12:00:00Z", "shell", "lookup", "c1"), origin: "recovered" },
      { ...toolCall("2026-11-03T12:00:00Z", "shell", "lookup", "c2"), origin: "recovered" },
      { ...failed("c1"), origin: "recovered" },
      { ...failed("c2", { approximateTime }), origin: "recovered" },
      {
        ...toolResult("2026-11-03T12:00:00Z", "shell", "Protocol 7731-QX", "c3", {
          approximateTime,
        }),
        origin: "recovered",
      },
      { ...toolCall("2026-11-03T12:00:00Z", "shell", "lookup", "c4"), origin: "live" },
      { ...toolCall("2026-11-03T12:00:00Z", "shell", "lookup", "c5"), origin: "import" },
      { ...failed("c4"), origin: "live" },
      { ...failed("c5"), origin: "import" },
      entry("2026-11-03T12:00:00Z", "Half.", {
        kind: "answer",
        actor: "agent",
        origin: "import",
        meta: { status: "interrupted" },
      }),
    ]);
    const expected = [
      "#1 [2026-11-03 09:00 Tue] tool shell call: [recovered] lookup",
      "#2 [2026-11-03 09:00 Tue] tool shell call: [recovered] lookup",
      "#3 [2026-11-03 09:00 Tue] tool shell result: [recovered] [error] no such file",
      "#4 [2026-11-03 09:00 Tue] tool shell result: [recovered, approximate time] [error] no such file",
      "#5 [2026-11-03 09:00 Tue] tool shell result: [recovered, approximate time] Protocol 7731-QX",
      "#6 [2026-11-03 09:00 Tue] tool shell call: lookup",
      "#7 [2026-11-03 09:00 Tue] tool shell call: lookup",
      "#8 [2026-11-03 09:00 Tue] tool shell result: [error] no such file",
      "#9 [2026-11-03 09:00 Tue] tool shell result: [error] no such file",
      "#10 [2026-11-03 09:00 Tue] agent: [interrupted] Half.",
    ];
    const entries = (lines: string[]) => lines.filter((line) => /^#\d+ \[/.test(line));
    const listed = await call(registro, "timeline", { from: "2026-11-03" });
    expect(entries(listed.lines)).toEqual(expected);
    const found = await call(registro, "search", { query: "lookup OR file", limit: 20 });
    expect(entries(found.lines).sort()).toEqual(
      expected.filter((line) => /lookup|file/.test(line)).sort(),
    );
    // The line of the entry that was opened, and those around it.
    const opened = await call(registro, "open", { id: 4, before: 1, after: 1 });
    expect(entries(opened.lines)).toEqual([
      expected[2],
      expected[3].replace("no such file", "(this entry; its text is below)"),
      expected[4],
    ]);
  });

  it("tells what is known of an entry besides its text", async () => {
    const registro = await conversation();
    await registro.appendMany([
      entry("2026-12-18T13:00:00Z", "Segue o edital.", {
        provider: "claude",
        meta: {
          sentAt: at("2026-12-18T12:10:00Z"),
          attachments: ["edital.pdf", "anexo I.xlsx"],
          replyToMessageId: "delivery-7",
        },
      }),
      entry("2026-12-18T13:01:00Z", "", {
        key: markerKey("provider_switch", "2026-12-18T13:01:00.000Z"),
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        provider: "claude",
        meta: {
          marker: "provider_switch",
          fromProvider: "codex",
          toProvider: "claude",
          fromModel: "gpt-5.6-luna",
          toModel: "claude-opus-5",
        },
      }),
    ]);
    const details = async (id: number) =>
      (await call(registro, "open", { id, before: 0, after: 0 })).lines.filter((line) =>
        line.startsWith("Details of #"),
      );
    // Nothing to tell: no line.
    expect(await details(2)).toEqual([]);
    expect(await details(1)).toEqual(["Details of #1: provider codex."]);
    expect(await details(5)).toEqual([
      "Details of #5: session mark compaction; 180000 of 200000 tokens.",
    ]);
    expect(await details(6)).toEqual(["Details of #6: sender id scout."]);
    expect(await details(7)).toEqual(["Details of #7: routine key routine.r1.o9."]);
    expect(await details(8)).toEqual([
      "Details of #8: the answer was interrupted: this is the part that was written.",
    ]);
    expect(await details(9)).toEqual(["Details of #9: the tool reported an error."]);
    // A message that waited in the queue tells when it was written; one taken at once does not.
    expect(await details(11)).toEqual([
      "Details of #11: sent 2026-12-18 09:10 Fri; attachments: edital.pdf, anexo I.xlsx; provider claude.",
    ]);
    expect(await details(12)).toEqual([
      "Details of #12: session mark provider switch; from gpt-5.6-luna to claude-opus-5; provider claude.",
    ]);
    const head = (await call(registro, "open", { id: 8, before: 0, after: 0 })).lines[2];
    expect(head).toBe(
      "#8 [2026-12-18 09:01 Fri] agent: [interrupted] (this entry; its text is below)",
    );
  });

  it("pages a 300,000-character entry to its end, losing and repeating nothing", async () => {
    const registro = await conversation();
    const text = longText(300_000);
    const { id } = await registro.append(
      toolResult("2026-12-18T14:00:00Z", "shell", text, "call-long"),
    );
    const read = await readThrough(registro, id);
    expect(read.text).toBe(text);
    // 16,000 characters a call: 18 whole parts and what is left.
    expect(read.parts).toHaveLength(19);
    expect(read.parts.map((part) => part.to - part.from)).toEqual([
      ...Array.from({ length: 18 }, () => 16_000),
      12_000,
    ]);
    expect(read.parts.every((part) => part.of === 300_000)).toBe(true);
    for (const answer of read.answers) {
      expect(answer.length).toBeLessThanOrEqual(MEMORY_OUTPUT_MAX_CHARS);
      // Every part still shows where the entry stands.
      expect(ids(answer.split("\n").slice(0, 6))).toEqual([9, 10, id]);
    }
    expect(read.answers[0].split("\n").slice(0, 6)).toEqual([
      "Memory entry #11: characters 0 to 16000 of 300000.",
      CLOCK_NOTE,
      "#9 [2026-12-18 09:02 Fri] tool shell result: [error] command not found: licita",
      "#10 [2026-12-18 09:03 Fri] research: Pesquisa concluída: três fontes sobre pregão eletrônico.",
      "#11 [2026-12-18 11:00 Fri] tool shell result: (this entry; its text is below)",
      "--- text of #11, characters 0 to 16000 of 300000 ---",
    ]);
    expect(read.answers[0].split("\n").at(-1)).toBe(
      "More text: characters 16000 to 300000 are not shown. Call open again with id 11 and offset 16000.",
    );
    expect(read.answers.at(-1)?.split("\n").at(-1)).toBe("End of entry #11.");
    // Any offset may be asked for, and past the end there is nothing.
    const middle = partOf((await call(registro, "open", { id, offset: 123_456 })).text, id);
    expect(middle.text).toBe(text.slice(123_456, 139_456));
    const tail = partOf((await call(registro, "open", { id, offset: "299990" })).text, id);
    expect(tail).toEqual({
      text: text.slice(299_990),
      from: 299_990,
      to: 300_000,
      of: 300_000,
      next: null,
    });
    const past = partOf((await call(registro, "open", { id, offset: 900_000 })).text, id);
    expect(past).toEqual({ text: "", from: 300_000, to: 300_000, of: 300_000, next: null });
    const negative = partOf((await call(registro, "open", { id, offset: -5 })).text, id);
    expect(negative.from).toBe(0);
  });

  it("keeps under the cap a text of characters that take two code units, and pages it exactly", async () => {
    const registro = await conversation();
    // 40,000 characters and 80,000 code units; a different one at each place.
    const emoji = Array.from({ length: 40_000 }, (_, index) =>
      String.fromCodePoint(0x1f300 + (index % 700)),
    ).join("");
    expect(emoji.length).toBe(80_000);
    const { id } = await registro.append(
      toolResult("2026-12-18T14:00:00Z", "shell", emoji, "call-e"),
    );
    const read = await readThrough(registro, id, { before: 5, after: 5 });
    expect(read.text).toBe(emoji);
    expect(read.parts.at(-1)?.of).toBe(40_000);
    for (const [index, answer] of read.answers.entries()) {
      expect(answer.length).toBeLessThanOrEqual(MEMORY_OUTPUT_MAX_CHARS);
      expect(answer).not.toMatch(LONE_SURROGATE);
      // A part that had to end early fills the answer up to the cap.
      if (index < read.answers.length - 1) {
        expect(answer.length).toBeGreaterThan(MEMORY_OUTPUT_MAX_CHARS - 8);
      }
    }
    // Fewer than 16,000 characters fit a call, and the offsets given are in characters.
    expect(read.parts[0].to).toBeLessThan(16_000);
    expect(read.parts[0].to).toBeGreaterThan(10_000);
    expect(read.parts[1].from).toBe(read.parts[0].to);

    // One code unit ahead, the pairs lie the other way: where a cut fell between two characters
    // of the first text, it falls between the halves of one in this text, or the reverse.
    const shifted = `a${emoji}`;
    const other = await registro.append(
      toolResult("2026-12-18T14:01:00Z", "shell", shifted, "call-s"),
    );
    const again = await readThrough(registro, other.id, { before: 5, after: 5 });
    expect(again.text).toBe(shifted);
    expect(again.parts.at(-1)?.of).toBe(40_001);

    // Mixed text: accents, emoji and line breaks.
    const mixed = Array.from(
      { length: 9_000 },
      (_, index) => `ação ${index} ${String.fromCodePoint(0x1f600 + (index % 60))}\n`,
    ).join("");
    const third = await registro.append(
      toolResult("2026-12-18T14:02:00Z", "shell", mixed, "call-m"),
    );
    expect((await readThrough(registro, third.id)).text).toBe(mixed);
  });

  it("says that an id names no entry", async () => {
    const registro = await conversation();
    for (const [id, shownAs] of [
      [999, "999"],
      [0, "0"],
      [-3, "-3"],
      [1.5, "1.5"],
      ["#4321", "4321"],
      [1e21, "1e+21"],
    ] as const) {
      const opened = await call(registro, "open", { id });
      expect(opened.success, String(id)).toBe(false);
      expect(opened.outcome).toMatchObject({ unavailable: false, code: null });
      expect(opened.text).toBe(`No entry #${shownAs} in memory.`);
    }
    const refusedWith = async (args: unknown) => {
      const opened = await call(registro, "open", args);
      expect(opened.success).toBe(false);
      return opened.text;
    };
    const missing = 'Missing "id": the number after # in a search or timeline line.';
    expect(await refusedWith({})).toBe(missing);
    expect(await refusedWith({ id: null })).toBe(missing);
    expect(await refusedWith({ id: "" })).toBe(missing);
    expect(await refusedWith(null)).toBe(missing);
    expect(await refusedWith({ id: "abc" })).toBe(
      'Invalid id "abc". Use the number after # in a search or timeline line.',
    );
    expect(await refusedWith({ id: [3] })).toBe(
      'Invalid id "[3]". Use the number after # in a search or timeline line.',
    );
    expect(await refusedWith({ id: Number.NaN })).toBe(
      'Invalid id "NaN". Use the number after # in a search or timeline line.',
    );
    expect(await refusedWith({ id: Number.NEGATIVE_INFINITY })).toBe(
      'Invalid id "-Infinity". Use the number after # in a search or timeline line.',
    );
    expect(await refusedWith({ id: 3, before: "two" })).toBe(
      'Invalid before "two". Use a whole number.',
    );
    expect(await refusedWith({ id: 3, after: {} })).toBe('Invalid after "{}". Use a whole number.');
    expect(await refusedWith({ id: 3, offset: "1e3" })).toBe(
      'Invalid offset "1e3". Use a whole number.',
    );
  });
});

// --- What live capture writes --------------------------------------------------------------------

describe("what live capture writes", () => {
  function delivery(overrides: Partial<QueueDelivery>): QueueDelivery {
    return {
      id: "delivery-1",
      messageId: "message-1",
      recipientBotId: "ana",
      sender: { kind: "user" },
      text: "Qual era o protocolo da licitação?",
      attachments: [],
      replyToMessageId: null,
      status: "starting",
      position: null,
      turnId: null,
      error: null,
      createdAt: new Date(NOW - 3 * 24 * 60 * MINUTE).toISOString(),
      ...overrides,
    };
  }

  function answer(overrides: Partial<ConversationMessage>): ConversationMessage {
    return {
      id: "item-1",
      turnId: "turn-1",
      author: "assistant",
      text: "O protocolo é 2026/001.234-5.",
      createdAt: new Date(NOW).toISOString(),
      status: "completed",
      itemType: "agentMessage",
      ...overrides,
    };
  }

  it("shows each sender, each status and each session mark as the capture recorded them", async () => {
    let provider = "codex";
    // One minute per event, from Thursday 17 December 2026, 09:00 in São Paulo.
    let clock = at("2026-12-17T12:00:00Z") - MINUTE;
    const memory = new AgentMemory(store, {
      providerOf: () => provider,
      onUnavailable: () => {
        throw new Error("The record is available.");
      },
      now: () => {
        clock += MINUTE;
        return clock;
      },
    });
    const sent = new Date(at("2026-12-17T12:00:00Z")).toISOString();
    const lookup: DynamicToolCallParams = {
      threadId: "thread-1",
      turnId: "turn-1",
      callId: "call-1",
      namespace: "openbot_browser",
      tool: "open",
      arguments: { url: "https://compras.example/edital/77" },
    };
    memory.sessionStarted("ana", "thread-1");
    memory.message(delivery({ id: "d1", createdAt: sent }));
    memory.toolCalled("ana", lookup);
    memory.toolAnswered("ana", lookup, {
      contentItems: [{ type: "inputText", text: "Processo 2026/001.234-5" }],
      success: true,
    });
    memory.toolAnswered(
      "ana",
      { ...lookup, callId: "call-2", namespace: null, tool: "shell" },
      { contentItems: [{ type: "inputText", text: "exit 127" }], success: false },
    );
    memory.answer("ana", "turn-1", answer({ id: "item-1" }));
    memory.compacted("ana", {
      turnId: "turn-1",
      itemId: "compaction-1",
      usedTokens: 180_000,
      contextWindow: 200_000,
    });
    memory.compacted("ana", { turnId: "turn-1", itemId: "compaction-2" });
    memory.message(
      delivery({ id: "d2", sender: { kind: "bot", botId: "scout" }, text: "O prazo é dia 30." }),
      { senderName: "Scout" },
    );
    memory.message(
      delivery({ id: "d3", sender: { kind: "bot", botId: "gone" }, text: "Quem fui eu?" }),
    );
    memory.message(delivery({ id: "d4", text: "Resumo diário, por favor." }), {
      routineKey: "routine.r1.o9",
    });
    memory.message(
      delivery({
        id: "d5",
        sender: { kind: "research", runId: "run-1", botId: "scout" },
        text: "Três fontes sobre pregão.",
      }),
    );
    memory.answer(
      "ana",
      "turn-2",
      answer({ id: "item-2", turnId: "turn-2", text: "Resumo: a lic", status: "interrupted" }),
    );
    memory.answer(
      "ana",
      "turn-3",
      answer({ id: "item-3", turnId: "turn-3", text: "Vou verif", status: "failed" }),
    );
    memory.sessionResumed("ana", "thread-1");
    memory.sessionReplaced("ana", "thread-2", "thread-1");
    provider = "claude";
    memory.providerSwitched("ana", {
      at: new Date(at("2026-12-17T12:16:00Z")).toISOString(),
      fromModel: "gpt-5.6-luna",
      toModel: "claude-opus-5",
      carriedDeliveryIds: [],
    });
    await memory.settled();

    const registro = await store.registro("ana");
    const day = await call(registro, "timeline", { from: "2026-12-17", to: "2026-12-17" });
    expect(day.lines).toEqual([
      "Memory timeline from 2026-12-17 to 2026-12-17 (all types): 17 entries, oldest first.",
      CLOCK_NOTE,
      "#1 [2026-12-17 09:00 Thu] bastion: A new Codex session started.",
      "#2 [2026-12-17 09:01 Thu] person: Qual era o protocolo da licitação?",
      '#3 [2026-12-17 09:02 Thu] tool openbot_browser.open call: {"url":"https://compras.example/edital/77"}',
      "#4 [2026-12-17 09:03 Thu] tool openbot_browser.open result: Processo 2026/001.234-5",
      "#5 [2026-12-17 09:04 Thu] tool shell result: [error] exit 127",
      "#6 [2026-12-17 09:05 Thu] agent: O protocolo é 2026/001.234-5.",
      "#7 [2026-12-17 09:06 Thu] bastion: Codex compacted the context of this conversation. It held 180000 of 200000 tokens.",
      "#8 [2026-12-17 09:07 Thu] bastion: Codex compacted the context of this conversation.",
      "#9 [2026-12-17 09:08 Thu] agent Scout: O prazo é dia 30.",
      "#10 [2026-12-17 09:09 Thu] agent gone: Quem fui eu?",
      "#11 [2026-12-17 09:10 Thu] routine: Resumo diário, por favor.",
      "#12 [2026-12-17 09:11 Thu] research: Três fontes sobre pregão.",
      "#13 [2026-12-17 09:12 Thu] agent: [interrupted] Resumo: a lic",
      "#14 [2026-12-17 09:13 Thu] agent: [failed] Vou verif",
      "#15 [2026-12-17 09:14 Thu] bastion: The Codex session was resumed.",
      "#16 [2026-12-17 09:15 Thu] bastion: The earlier Codex session could not be resumed; a new session replaced it.",
      "#17 [2026-12-17 09:16 Thu] bastion: Switched from Codex (gpt-5.6-luna) to Claude (claude-opus-5).",
      "No more entries in this period.",
    ]);
    // The same record, read by what a search and an opened entry tell.
    const found = await call(registro, "search", { query: '"2026/001.234-5"', types: ["tool"] });
    expect(found.lines[2]).toBe(
      "#4 [2026-12-17 09:03 Thu] tool openbot_browser.open result: Processo 2026/001.234-5",
    );
    const details = async (id: number) =>
      (await call(registro, "open", { id, before: 0, after: 0 })).lines.find((line) =>
        line.startsWith("Details of #"),
      );
    expect(await details(7)).toBe(
      "Details of #7: session mark compaction; 180000 of 200000 tokens; provider codex.",
    );
    expect(await details(8)).toBe("Details of #8: session mark compaction; provider codex.");
    expect(await details(11)).toBe(
      "Details of #11: sent 2026-12-16 14:23 Wed; routine key routine.r1.o9; provider codex.",
    );
    expect(await details(10)).toBe(
      "Details of #10: sent 2026-12-16 14:23 Wed; sender id gone; provider codex.",
    );
    expect(await details(14)).toBe(
      "Details of #14: the turn failed: this is the part that was written; provider codex.",
    );
    expect(await details(17)).toBe(
      "Details of #17: session mark provider switch; from gpt-5.6-luna to claude-opus-5; provider claude.",
    );
    await memory.close();
  });

  it("says what a session mark is when its text does not, and adds the numbers it lacks", async () => {
    const registro = await store.registro("ana");
    const mark = (
      minute: number,
      type: Parameters<typeof markerKey>[0],
      text: string,
      meta: Record<string, unknown>,
    ) =>
      entry(at("2026-12-17T12:00:00Z") + minute * MINUTE, text, {
        key: markerKey(type, minute),
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        meta: { marker: type, ...meta },
      });
    await registro.appendMany([
      mark(0, "compaction", "", { usedTokens: 90_000, contextWindow: 128_000 }),
      mark(1, "compaction", "", {}),
      mark(2, "compaction", "", { usedTokens: 90_000 }),
      mark(3, "compaction", "", { contextWindow: 128_000 }),
      mark(4, "compaction", "Contexto compactado.", { usedTokens: 90_000, contextWindow: 128_000 }),
      mark(5, "session_started", "", { threadId: "thread-1" }),
      mark(6, "session_resumed", "", { threadId: "thread-1" }),
      mark(7, "session_replaced", "", { threadId: "thread-2", previousThreadId: "thread-1" }),
      mark(8, "provider_switch", "", { fromProvider: "codex", toProvider: "claude" }),
      mark(9, "provider_switch", "Troca de provedor.", {
        fromProvider: "codex",
        toProvider: "claude",
        fromModel: "gpt-5.6-luna",
        toModel: "claude-opus-5",
      }),
      entry(at("2026-12-17T12:10:00Z"), "", {
        key: "mk:unknown:1",
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
        meta: { marker: "something_new" },
      }),
      entry(at("2026-12-17T12:11:00Z"), "", {
        key: "mk:unknown:2",
        kind: "marker",
        actor: "bastion",
        visibility: "timeline",
      }),
    ]);
    const day = await call(registro, "timeline", { from: "2026-12-17", to: "2026-12-17" });
    expect(day.lines.slice(2, -1)).toEqual([
      "#1 [2026-12-17 09:00 Thu] bastion: The provider compacted the context of this conversation. (90000 of 128000 tokens)",
      "#2 [2026-12-17 09:01 Thu] bastion: The provider compacted the context of this conversation.",
      "#3 [2026-12-17 09:02 Thu] bastion: The provider compacted the context of this conversation. (90000 tokens)",
      "#4 [2026-12-17 09:03 Thu] bastion: The provider compacted the context of this conversation. (context window of 128000 tokens)",
      "#5 [2026-12-17 09:04 Thu] bastion: Contexto compactado. (90000 of 128000 tokens)",
      "#6 [2026-12-17 09:05 Thu] bastion: A new provider session started.",
      "#7 [2026-12-17 09:06 Thu] bastion: The provider session was resumed.",
      "#8 [2026-12-17 09:07 Thu] bastion: The provider session could not be resumed; a new session replaced it.",
      "#9 [2026-12-17 09:08 Thu] bastion: The conversation moved to another provider. (from codex to claude)",
      "#10 [2026-12-17 09:09 Thu] bastion: Troca de provedor. (from gpt-5.6-luna to claude-opus-5)",
      "#11 [2026-12-17 09:10 Thu] bastion: Session mark.",
      "#12 [2026-12-17 09:11 Thu] bastion: Session mark.",
    ]);
  });

  it("names a sender and a tool whatever their names hold", async () => {
    const registro = await store.registro("ana");
    await registro.appendMany([
      entry("2026-12-17T12:00:00Z", "sem nome", { actor: "other_agent", meta: {} }),
      entry("2026-12-17T12:01:00Z", "nome longo", {
        actor: "other_agent",
        meta: { senderName: `Ana\n${"á".repeat(200)}`, senderBotId: "ana-2" },
      }),
      entry("2026-12-17T12:02:00Z", "{}", { kind: "tool_call", actor: "agent" }),
      entry("2026-12-17T12:03:00Z", "", { kind: "tool_result", actor: "tool" }),
      entry("2026-12-17T12:04:00Z", "ok", {
        kind: "tool_result",
        actor: "tool",
        tool: `mcp__servidor__${"ferramenta_".repeat(20)}`,
      }),
      entry("2026-12-17T12:05:00Z", "nome que não é texto", {
        actor: "other_agent",
        meta: { senderName: { toString: "x" }, senderBotId: 7 },
      }),
    ]);
    const day = await call(registro, "timeline", { from: "2026-12-17" });
    expect(day.lines.slice(2, -1)).toEqual([
      "#1 [2026-12-17 09:00 Thu] another agent: sem nome",
      `#2 [2026-12-17 09:01 Thu] agent Ana ${"á".repeat(55)}…: nome longo`,
      "#3 [2026-12-17 09:02 Thu] tool call: {}",
      "#4 [2026-12-17 09:03 Thu] tool result: (empty)",
      `#5 [2026-12-17 09:04 Thu] tool ${`mcp__servidor__${"ferramenta_".repeat(20)}`.slice(0, 79)}… result: ok`,
      "#6 [2026-12-17 09:05 Thu] another agent: nome que não é texto",
    ]);
  });
});

// --- Arguments -----------------------------------------------------------------------------------

describe("arguments", () => {
  it("reads only the caller's record: no argument reaches another agent's", async () => {
    const ana = await conversation("ana");
    const bruno = await store.registro("bruno");
    await bruno.appendMany([
      entry("2026-12-17T12:00:00Z", "Segredo do Bruno: a senha do cofre é 9911."),
      entry("2026-12-17T12:01:00Z", "Bruno respondeu sobre a licitação secreta.", {
        kind: "answer",
        actor: "agent",
      }),
    ]);
    const reach: Record<string, unknown>[] = [
      { agent: "bruno" },
      { botId: "bruno" },
      { bot: "bruno", agentId: "bruno", recipientBotId: "bruno" },
      { path: registroPath(root, "bruno") },
      { registro: registroPath(root, "bruno"), userData: root, threadId: "thread-of-bruno" },
      { namespace: "bruno", scope: "all", all: true, __proto__: { agent: "bruno" } },
    ];
    for (const extra of reach) {
      const named = Object.keys(extra);
      const cofre = await call(ana, "search", { query: "cofre senha segredo", ...extra });
      expect(cofre.text).toBe(
        `Nothing found in memory for "cofre senha segredo" (no filters). The record holds 10 entries from 2026-12-17 to 2026-12-18.\n${OTHER_WORDING}`,
      );
      const licitacao = await call(ana, "search", { query: "licitação", ...extra });
      expect(ids(licitacao.lines).sort()).toEqual([1, 3, 6, 8]);
      expect(licitacao.text).not.toContain("Bruno");
      // An answer names what it ignored, so the agent knows the argument did nothing.
      if (named.length) {
        expect(licitacao.lines[2]).toBe(
          `Ignored, not parameters of search: ${named.join(", ")}. The memory tools read this agent's own conversation only.`,
        );
      }
      const day = await call(ana, "timeline", { from: "2026-12-17", to: "2026-12-17", ...extra });
      expect(ids(day.lines)).toEqual([1, 2, 3, 4, 5, 6]);
      expect(day.text).not.toContain("Bruno");
      // Both records have an entry #1: the caller's is the one opened.
      const opened = await call(ana, "open", { id: 1, ...extra });
      expect(partOf(opened.text, 1).text).toBe(
        "Bom dia! Abre o edital da licitação e me diz o número do processo.",
      );
      expect(opened.text).not.toContain("cofre");
      expect((await call(ana, "open", { id: 2, ...extra })).text).not.toContain("Bruno");
    }
    // And the other way round, with Bruno's record in the caller's hand.
    const own = await call(bruno, "search", { query: "cofre", agent: "ana" });
    expect(ids(own.lines)).toEqual([1]);
    expect(own.text).toContain("9911");
    expect((await call(bruno, "search", { query: "edital", agent: "ana" })).text).toBe(
      `Nothing found in memory for "edital" (no filters). The record holds 2 entries from 2026-12-17 to 2026-12-17.\n${OTHER_WORDING}`,
    );
    // Nor does what is counted beside a search: the word is in Bruno's record only.
    expect(
      (await call(ana, "search", { query: "cofre", types: ["tool"], agent: "bruno" })).lines[1],
    ).toBe(OTHER_WORDING);
  });

  it("ignores what is no parameter of the tool, on every tool, and says so", async () => {
    const registro = await conversation();
    const plain = await call(registro, "search", { query: "prazo" });
    const extra = await call(registro, "search", { query: "prazo", after: 3, offset: 9, id: 1 });
    expect(extra.success).toBe(true);
    expect(extra.lines[2]).toBe(
      "Ignored, not parameters of search: after, offset, id. The memory tools read this agent's own conversation only.",
    );
    expect(extra.lines.filter((_, index) => index !== 2)).toEqual(plain.lines);
    const opened = await call(registro, "open", { id: 4, query: "x", from: "2026-01-01" });
    expect(opened.lines[2]).toBe(
      "Ignored, not parameters of open: query, from. The memory tools read this agent's own conversation only.",
    );
    expect(partOf(opened.text, 4).text).toBe("O processo é 2026/001.234-5.");
    const day = await call(registro, "timeline", { from: "2026-12-18", query: "x", before: 2 });
    expect(day.lines[2]).toBe(
      "Ignored, not parameters of timeline: query, before. The memory tools read this agent's own conversation only.",
    );
    expect(ids(day.lines)).toEqual([7, 8, 9, 10]);
    // Many of them, or long ones, never make the answer long.
    const many = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`extra-${index}-${"x".repeat(100)}`, index]),
    );
    const crowded = await call(registro, "search", { query: "prazo", ...many });
    expect(crowded.lines[2].length).toBeLessThan(320);
    expect(crowded.lines[2]).toContain(`extra-0-${"x".repeat(21)}…, `);
    expect(crowded.lines[2]).toContain(", 34 more. The memory tools");
    // A refusal is the fixed text alone.
    expect((await call(registro, "open", { id: 999, agent: "bruno" })).text).toBe(
      "No entry #999 in memory.",
    );
  });

  it("reads arguments given as JSON text, and none at all as no arguments", async () => {
    const registro = await conversation();
    const fromText = await call(registro, "search", '{"query":"prazo","limit":1}');
    expect(ids(fromText.lines)).toEqual([6]);
    expect(
      ids((await call(registro, "open", ' {"id": "#4", "before": 0, "after": 0} ')).lines),
    ).toEqual([4]);
    for (const args of [undefined, null, "", "  "]) {
      const refused = await call(registro, "search", args);
      expect(refused.success).toBe(false);
      expect(refused.text).toBe('Missing "query": the words to look for.');
    }
    for (const args of ["licitação", "[1,2]", "{", 7, true, ["query"], [{ query: "x" }]]) {
      const refused = await call(registro, "search", args);
      expect(refused.success).toBe(false);
      expect(refused.text).toBe(
        "Invalid arguments. Pass an object with the parameters of search: query, from, to, types, limit.",
      );
    }
    expect((await call(registro, "open", [])).text).toBe(
      "Invalid arguments. Pass an object with the parameters of open: id, before, after, offset.",
    );
    expect((await call(registro, "timeline", 5)).text).toBe(
      "Invalid arguments. Pass an object with the parameters of timeline: from, to, types, limit, after.",
    );
  });

  it("refuses a query, a type or a number it cannot read, with a text that says what to pass", async () => {
    const registro = await conversation();
    const refusedWith = async (tool: string, args: unknown) => {
      const result = await call(registro, tool, args);
      expect(result.success, JSON.stringify(args)).toBe(false);
      expect(result.outcome).toMatchObject({ unavailable: false, code: null });
      return result.text;
    };
    for (const query of [undefined, null, "", "   \n "]) {
      expect(await refusedWith("search", { query })).toBe(
        'Missing "query": the words to look for.',
      );
    }
    expect(await refusedWith("search", { query: ["licitação"] })).toBe(
      'Invalid query "["licitação"]". Give the words to look for as text.',
    );
    expect(await refusedWith("search", { query: { text: "x" } })).toBe(
      'Invalid query "{"text":"x"}". Give the words to look for as text.',
    );
    for (const [types, shownAs] of [
      [["people"], "people"],
      [["tool", "results"], "results"],
      ["tool, everything", "everything"],
      [[7], "7"],
      [{ tool: true }, '{"tool":true}'],
      [true, "true"],
    ] as const) {
      const text = `Invalid types "${shownAs}". Use any of person, agent, tool, other.`;
      expect(await refusedWith("search", { query: "x", types })).toBe(text);
      expect(await refusedWith("timeline", { from: "2026-12-17", types })).toBe(text);
    }
    expect(await refusedWith("search", { query: "x", limit: "ten" })).toBe(
      'Invalid limit "ten". Use a whole number.',
    );
    expect(await refusedWith("timeline", { from: "2026-12-17", limit: [3] })).toBe(
      'Invalid limit "[3]". Use a whole number.',
    );
    expect(await refusedWith("timeline", { from: "2026-12-17", after: "last" })).toBe(
      'Invalid after "last". Use the number after # in a search or timeline line.',
    );
    // What can be read is read: a number as the words, a type in capitals, digits as text.
    expect(ids((await call(registro, "search", { query: 77 })).lines).sort()).toEqual([2, 3]);
    expect(
      ids((await call(registro, "search", { query: " prazo ", types: " Other " })).lines),
    ).toEqual([6]);
    expect(
      ids((await call(registro, "timeline", { from: " 2026-12-18 ", limit: " 2 " })).lines),
    ).toEqual([7, 8]);
  });

  it("never throws, whatever it is called with", async () => {
    const registro = await conversation();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const odd: unknown[] = [
      undefined,
      null,
      0,
      "",
      "{}",
      "null",
      [],
      {},
      cyclic,
      { query: cyclic, id: cyclic, from: cyclic, types: cyclic, limit: cyclic },
      { query: "x".repeat(300_000), id: "9".repeat(400), from: "2".repeat(5_000) },
      { query: "\u0000\uD800", id: Number.POSITIVE_INFINITY, from: "\uDC00", types: ["\uD83D"] },
      { query: 10n, id: 10n, from: 10n, limit: 10n, types: 10n },
      { query: Symbol("x"), id: () => 1, from: new Date(NOW), types: new Set(["tool"]) },
      Object.create(null),
      new Map([["query", "x"]]),
    ];
    for (const tool of ["search", "open", "timeline", "delete", "", "constructor", "__proto__"]) {
      for (const args of odd) {
        for (const processes of [false, true]) {
          const result = await call(registro, tool, args, { processes });
          expect(typeof result.text).toBe("string");
          expect(result.text.length).toBeGreaterThan(0);
        }
      }
    }
    for (const tool of [undefined, null, 7, {}, ["search"]]) {
      const result = await call(registro, tool as never, { query: "x" });
      expect(result.success).toBe(false);
      expect(result.text).toMatch(/^Unknown memory tool /);
    }
  });
});

// --- Failure -------------------------------------------------------------------------------------

describe("failure", () => {
  const SOFT =
    "Memory is unavailable right now. Answer from what you can see and tell the person you could not check memory.";

  it("answers softly and tells the caller when there is no record to read", async () => {
    expect(MEMORY_TOOL_UNAVAILABLE_TEXT).toBe(SOFT);
    for (const tool of MEMORY_TOOL_NAMES) {
      for (const args of [{ query: "licitação" }, { id: 1 }, { from: "2026-12-17" }, {}, null]) {
        const result = await call(null, tool, args);
        expect(result.success).toBe(false);
        expect(result.text).toBe(SOFT);
        expect(result.outcome).toMatchObject({ unavailable: true, code: "no_record" });
      }
    }
    expect((await call(Promise.resolve(null), "search", { query: "x" })).outcome).toMatchObject({
      unavailable: true,
      code: "no_record",
    });
    expect((await call(undefined as never, "open", { id: 1 })).text).toBe(SOFT);
  });

  it("takes the record as the store hands it out, also when it cannot be opened", async () => {
    await conversation("ana");
    // The promise of an open record works as the record does.
    const found = await call(store.registro("ana"), "search", { query: "prazo" });
    expect(ids(found.lines)).toEqual([6]);

    // A regular file where the agent's folder should be: its record cannot be opened.
    await mkdir(join(root, "memory"), { recursive: true });
    await writeFile(join(root, "memory", "blocked"), "not a folder");
    const blocked = store.registro("blocked");
    await expect(blocked).rejects.toBeInstanceOf(MemoryUnavailableError);
    const result = await call(store.registro("blocked"), "search", { query: "prazo" });
    expect(result.success).toBe(false);
    expect(result.text).toBe(SOFT);
    expect(result.outcome).toMatchObject({ unavailable: true, code: "cannot_open" });
    // Refused arguments do not leave the rejection unhandled either.
    const refused = await call(store.registro("blocked"), "open", { id: "abc" });
    expect(refused.text).toBe(SOFT);
    expect(refused.outcome.unavailable).toBe(true);
    expect(
      (await call(Promise.reject(new Error("boom")), "open", { id: 1 })).outcome,
    ).toMatchObject({
      unavailable: true,
      code: "no_record",
    });

    // A file that is not a database, where the record should be.
    await mkdir(dirname(registroPath(root, "garbled")), { recursive: true });
    await writeFile(registroPath(root, "garbled"), "this is not a database, and never was one");
    const garbled = await call(store.registro("garbled"), "timeline", { from: "2026-12-17" });
    expect(garbled.text).toBe(SOFT);
    expect(garbled.outcome).toMatchObject({ unavailable: true, code: "not_a_database" });
    expect(await readFile(registroPath(root, "garbled"), "utf8")).toBe(
      "this is not a database, and never was one",
    );
  });

  it("answers softly when the record fails under the call", async () => {
    const registro = await conversation("ana");
    await store.close();
    for (const [tool, args] of [
      ["search", { query: "licitação" }],
      ["open", { id: 1 }],
      ["timeline", { from: "2026-12-17" }],
    ] as const) {
      const result = await call(registro, tool, args);
      expect(result.success).toBe(false);
      expect(result.text).toBe(SOFT);
      expect(result.outcome).toMatchObject({ unavailable: true, code: "closed" });
    }
    // What is wrong with the arguments is still said: nothing was read to know it.
    expect((await call(registro, "open", { id: "abc" })).outcome).toMatchObject({
      unavailable: false,
      code: null,
    });

    // Each lookup, and the summary a search without hits asks for, may be the one that fails.
    const failing = (method: keyof MemoryToolRegistro, code: MemoryUnavailableError["code"]) => {
      const fake: MemoryToolRegistro = {
        ...NO_JOBS,
        search: async () => ({ hits: [], total: 0, matched: "all", terms: [] }),
        open: async () => null,
        timeline: async () => ({ entries: [], remaining: 0 }),
        summary: async () => ({ entries: 0, firstAt: null, lastAt: null }),
      };
      return {
        ...fake,
        [method]: () => Promise.reject(new MemoryUnavailableError(code)),
      } as MemoryToolRegistro;
    };
    for (const [method, tool, args, code] of [
      ["search", "search", { query: "x" }, "corrupt"],
      ["summary", "search", { query: "x" }, "io"],
      ["open", "open", { id: 1 }, "io"],
      ["timeline", "timeline", { from: "2026-12-17" }, "newer_version"],
    ] as const) {
      const result = await call(failing(method, code), tool, args);
      expect(result.text).toBe(SOFT);
      expect(result.outcome).toMatchObject({ unavailable: true, code });
    }
  });

  it("answers softly, without blaming the record, when something else fails", async () => {
    const broken: MemoryToolRegistro = {
      ...NO_JOBS,
      search: () => Promise.reject(new TypeError("Invalid memory period.")),
      open: () => {
        throw new Error("a private text that must not leak: senha 9911");
      },
      timeline: async () => ({ entries: [null as never], remaining: 0 }),
      summary: async () => ({ entries: 0, firstAt: null, lastAt: null }),
    };
    for (const [tool, args] of [
      ["search", { query: "x" }],
      ["open", { id: 1 }],
      ["timeline", { from: "2026-12-17" }],
    ] as const) {
      const result = await call(broken, tool, args);
      expect(result.success).toBe(false);
      expect(result.text).toBe(SOFT);
      expect(result.outcome).toEqual({
        result: { contentItems: [{ type: "inputText", text: SOFT }], success: false },
        unavailable: false,
        code: "internal",
        consulted: false,
      });
    }
  });

  it("reads nothing of the jobs unless they are switched on, and answers as if there were none", async () => {
    const registro = await conversation();
    const used: string[] = [];
    const watched = new Proxy(registro, {
      get: (target, key) => {
        if (key in NO_JOBS) used.push(String(key));
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const help = "Use the number after # in a search or timeline line.";
    for (const processes of [false, undefined, "yes" as never]) {
      const context = { processes };
      const textOf = async (tool: string, args: unknown) =>
        (await call(watched, tool, args, context)).text;
      expect(await textOf("open", { id: -801 })).toBe("No entry #-801 in memory.");
      expect(await textOf("open", { id: "-801" })).toBe(`Invalid id "-801". ${help}`);
      expect(await textOf("open", { id: "job -801" })).toBe(`Invalid id "job -801". ${help}`);
      expect(await textOf("open", {})).toBe(
        'Missing "id": the number after # in a search or timeline line.',
      );
      expect(await textOf("open", { id: 1 })).not.toContain("began a job");
      expect(await textOf("search", { query: "unicórnio" })).toBe(NOT_FOUND_UNICORN);
      expect((await textOf("search", { query: "licitação" })).split("\n")[2]).toMatch(/^#/);
      await textOf("timeline", { from: "2026-12-17", after: -801 });
    }
    expect(used).toEqual([]);
  });

  it("says that an argument is no id with the jobs' numbers in mind when it reads them", async () => {
    const registro = await conversation();
    const jobs = { processes: true };
    const text = async (tool: string, args: unknown) =>
      (await call(registro, tool, args, jobs)).text;
    const help = "the number after # in a search or timeline line, or a job's number.";
    expect(await text("open", { id: "abc" })).toBe(`Invalid id "abc". Use ${help}`);
    expect(await text("open", {})).toBe(`Missing "id": ${help}`);
    // A timeline goes on after entries only.
    expect(await text("timeline", { from: "2026-12-17", after: -801 })).toBe(
      "No entry #-801 in memory.",
    );
    expect(await text("timeline", { from: "2026-12-17", after: "-801" })).toBe(
      'Invalid after "-801". Use the number after # in a search or timeline line.',
    );
  });

  it("answers from the entries when the jobs cannot be read, and never says why", async () => {
    const registro = await conversation();
    const jobs = { processes: true };
    const failing = (error: Error, ...methods: Array<keyof MemoryToolRegistro>) =>
      new Proxy(registro, {
        get: (target, key) => {
          if ((methods as unknown[]).includes(key)) return () => Promise.reject(error);
          const value = Reflect.get(target, key);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as MemoryToolRegistro;
    const every = ["searchProcesses", "processHeads", "processes", "eventParts"] as const;
    const off = async (tool: string, args: unknown) => (await call(registro, tool, args)).text;
    for (const error of [
      new ProcessesUnavailableError("newer_version"),
      new ProcessesUnavailableError("corrupt"),
      new MemoryUnavailableError("corrupt"),
      new Error("a private text that must not leak: senha 9911"),
    ]) {
      const broken = failing(error, ...every);
      for (const [tool, args] of [
        ["search", { query: "licitação" }],
        ["search", { query: "unicórnio" }],
        ["open", { id: 1 }],
      ] as const) {
        const result = await call(broken, tool, args, jobs);
        expect(result.text).toBe(await off(tool, args));
        expect(result.outcome).toMatchObject({ unavailable: false, code: null, consulted: true });
      }
      const opened = await call(broken, "open", { id: -1 }, jobs);
      expect(opened.outcome).toEqual({
        result: {
          contentItems: [
            {
              type: "inputText",
              text: "The jobs you did before cannot be read right now. Tell the person; do not say you are following one. bastion_memory.search still finds what was said.",
            },
          ],
          success: false,
        },
        unavailable: false,
        code: null,
        consulted: false,
      });
    }
    // Nothing of the record can be read: then it is not the jobs, and the person is told.
    const closed = failing(new MemoryUnavailableError("closed"), ...every, "processProblem");
    expect((await call(closed, "open", { id: -1 }, jobs)).outcome).toMatchObject({
      unavailable: true,
      code: "closed",
    });
  });

  it("says whether the record was read to answer", async () => {
    const registro = await conversation("ana");
    const consulted = async (tool: string, args: unknown, record: typeof registro | null) =>
      (await call(record, tool, args)).outcome.consulted;
    for (const [tool, args] of [
      ["search", { query: "licitação" }],
      ["search", { query: "nada-disso", unknown: 1 }],
      ["open", { id: 1 }],
      ["open", { id: 9_999 }],
      ["timeline", { from: "2026-12-17" }],
      ["timeline", { from: "2026-12-17", after: 9_999 }],
    ] as const) {
      expect(await consulted(tool, args, registro)).toBe(true);
      expect(await consulted(tool, args, null)).toBe(false);
    }
    for (const [tool, args] of [
      ["forget", { id: 1 }],
      ["search", {}],
      ["search", { query: "x", types: ["nobody"] }],
      ["open", { id: "abc" }],
      ["timeline", { from: "ontem" }],
      ["timeline", { from: "2026-12-18", to: "2026-12-17" }],
    ] as const) {
      expect(await consulted(tool, args, registro)).toBe(false);
    }
  });

  it("names the tools when asked for one that does not exist", async () => {
    const registro = await conversation();
    for (const [tool, shownAs] of [
      ["delete", "delete"],
      ["Search", "Search"],
      ["bastion_memory.search", "bastion_memory.search"],
      ["toString", "toString"],
      [`x${"y".repeat(200)}`, `x${"y".repeat(58)}…`],
    ]) {
      for (const record of [registro, null]) {
        const result = await call(record, tool, { query: "licitação" });
        expect(result.success).toBe(false);
        expect(result.text).toBe(
          `Unknown memory tool "${shownAs}". The memory tools are search, open and timeline.`,
        );
        expect(result.outcome).toMatchObject({ unavailable: false, code: null });
      }
    }
  });

  it("keeps answering with a clock that fails and a zone that is none", async () => {
    const registro = await conversation();
    vi.useFakeTimers({ now: at("2026-12-25T15:00:00Z"), toFake: ["Date"] });
    try {
      for (const now of [
        () => {
          throw new Error("no clock");
        },
        () => Number.NaN,
        () => "soon" as never,
        undefined as never,
      ]) {
        const result = await call(registro, "search", { query: "prazo" }, { now });
        expect(result.success).toBe(true);
        expect(result.lines[1]).toBe(
          "Times are local: America/Sao_Paulo (UTC-03:00). Now: 2026-12-25 12:00 Friday.",
        );
      }
    } finally {
      vi.useRealTimers();
    }
    for (const timeZone of ["Mars/Olympus", "", undefined as never, 3 as never]) {
      const result = await call(registro, "search", { query: "prazo" }, { timeZone });
      expect(result.success).toBe(true);
      expect(result.lines[1]).toContain(`Times are local: ${systemTimeZone()} (UTC`);
      expect(ids(result.lines)).toEqual([6]);
    }
  });
});

// --- The jobs ------------------------------------------------------------------------------------

describe("what the person said after a job, when it is opened", () => {
  const REACH =
    "These are the person's words. Some may be about something else, or ask for another job: those are no correction of this one. A correction, or what a refusal says was wrong, holds for this request too, unless the words limit it to that time or this request says otherwise. Ask only when the words can be read both ways and the answer would change what you do.";
  const heading = (job: number) =>
    `What the person said after job -${job}, newest first (Bastion does not know if it is about that job, or a correction):`;
  const JOBS = { processes: true };

  /** An exchange of the turn `turn`: a message, so many tool calls with their results, an answer. */
  function exchange(
    time: string,
    turn: string,
    text: string,
    { steps = 0, message = {} as Partial<MemoryEventInput>, answer = `Resposta de ${turn}.` } = {},
  ): MemoryEventInput[] {
    const inTurn = { turnId: turn };
    return [
      entry(time, text, { ...inTurn, ...message }),
      ...Array.from({ length: steps }, (_, index) => {
        const call = { ...inTurn, callId: `${turn}-${index}`, tool: "scenario.sales" };
        return [
          entry(time, "{}", { ...call, kind: "tool_call", actor: "agent" }),
          entry(time, `resultado de ${turn}`, { ...call, kind: "tool_result", actor: "tool" }),
        ];
      }).flat(),
      entry(time, answer, { ...inTurn, kind: "answer", actor: "agent" }),
    ];
  }
  const job = () =>
    exchange("2026-12-17T12:00:00Z", "job", "Monte a planilha de despesas", { steps: 2 });

  async function recorded(...events: MemoryEventInput[]): Promise<Registro> {
    const registro = await store.registro("ana");
    await registro.startProcesses(firstProcessState);
    await registro.appendMany(events);
    await built(registro);
    return registro;
  }
  async function built(registro: Registro): Promise<void> {
    await buildProcesses({
      registro,
      start: async () => ({
        ...(await registro.startProcesses(firstProcessState)),
        underWay: null,
      }),
      now: () => NOW,
      timeZone: SAO_PAULO,
    });
  }
  /** The entry that holds this text. */
  async function idOf(registro: Registro, text: string): Promise<number> {
    const page = await registro.timeline({ from: 0, limit: 100 });
    const found = page?.entries.find((one) => one.excerpt === text);
    if (!found) throw new Error("No such entry.");
    return found.id;
  }
  /** The record, with one of its methods in other hands. */
  const having = (registro: Registro, own: Partial<MemoryToolRegistro>): MemoryToolRegistro =>
    new Proxy(registro, {
      get: (target, key) => {
        const value = Reflect.get(own, key) ?? Reflect.get(target, key);
        return typeof value === "function" && !(key in own) ? value.bind(target) : value;
      },
    });
  const opened = async (registro: MemoryToolRegistro, id = -1) => {
    const result = await call(registro, "open", { id }, JOBS);
    expect(result.success).toBe(true);
    const { lines } = result;
    const how = lines.findIndex((line) => line.startsWith("How to use them: "));
    return { ...result, first: lines.slice(2, how) };
  };

  it("are listed beside the message under way, which is then not the only match", async () => {
    const registro = await recorded(...job());
    const asking = entry("2026-12-19T17:00:00Z", "Quais planilhas você montou?");
    await registro.append(asking);
    const context = { ...JOBS, underWay: asking.key };
    const found = await call(registro, "search", { query: "planilhas" }, context);
    expect(found.lines[0]).toContain(": 1 match.");
    expect(found.text).toMatch(/\bjob -1\b/);
    expect(found.text).not.toContain("The only match");
  });

  it("begins with her six newest sentences, and with nothing that another said or did", async () => {
    const routine = { actor: "routine" as const };
    const registro = await recorded(
      ...job(),
      ...exchange("2026-12-17T12:10:00Z", "t1", "a mais antiga das seis"),
      ...exchange("2026-12-17T12:20:00Z", "t2", "separe por mês", { steps: 1 }),
      ...exchange("2026-12-17T12:30:00Z", "t3", "Confira os prazos", { message: routine }),
      ...exchange("2026-12-17T12:40:00Z", "t4", "e some no final"),
      // It goes on with that one, so the job keeps seven messages of hers: it is not told.
      ...exchange("2026-12-17T12:50:00Z", "t5", "continue", { steps: 1 }),
      ...exchange("2026-12-17T13:00:00Z", "t6", "falta o total"),
      ...exchange("2026-12-17T13:10:00Z", "t7", "que horas são?"),
      ...exchange("2026-12-18T12:00:00Z", "t8", "obrigada"),
    );
    const line = async (day: number, text: string) =>
      `- 2026-12-${day} (#${await idOf(registro, text)}): "${text}"`;
    const expected = [
      heading(1),
      await line(18, "obrigada"),
      await line(17, "que horas são?"),
      await line(17, "falta o total"),
      await line(17, "e some no final"),
      await line(17, "separe por mês"),
      await line(17, "a mais antiga das seis"),
      REACH,
    ];
    const { first, text } = await opened(registro);
    expect(first).toEqual(expected);
    expect(text).toContain("\nNo label yet: ");

    // Who said an entry is asked of the entry, whatever it is to the job.
    const all = having(registro, {
      processes: async (ids) =>
        (await registro.processes(ids)).map((row): ProcessRow => {
          const eventIds = Array.from({ length: row.lastSaid }, (_, index) => index + 1);
          return { ...row, sources: eventIds.map((eventId) => ({ eventId, role: "after" })) };
        }),
    });
    expect((await opened(all)).first).toEqual(expected);
  });

  it("keeps the correction when seven messages that only say to go on came after it", async () => {
    const goOn = ["continue", "ok", "Pode continuar.", "sim", "continua", "vai", "Continue!"];
    const registro = await recorded(
      ...job(),
      // Turns that ended with no answer: each message goes on with the correction, so the job keeps
      // them all, past its six.
      ...["faltou a coluna de total", ...goOn].flatMap((text, index) =>
        exchange(`2026-12-17T12:1${index}:00Z`, `t${index}`, text).slice(0, 1),
      ),
    );
    const [row] = await registro.processes([1]);
    expect(row.lastSaid).toBe(await idOf(registro, "Continue!"));
    expect((await opened(registro)).first).toEqual([
      heading(1),
      `- 2026-12-17 (#${await idOf(registro, "faltou a coluna de total")}): "faltou a coluna de total"`,
      REACH,
    ]);
  });

  it("never tells a message that only says to go on, but one that says more", async () => {
    const only = await recorded(...job(), ...exchange("2026-12-17T12:10:00Z", "t1", "ok"));
    expect((await opened(only)).first).toEqual([]);
    const more = "continue, mas sem os centavos";
    await only.appendMany(exchange("2026-12-17T12:20:00Z", "t2", more));
    await built(only);
    expect((await opened(only)).first).toEqual([
      heading(1),
      `- 2026-12-17 (#${await idOf(only, more)}): "${more}"`,
      REACH,
    ]);
  });

  it("opens the job without that part when it cannot be read, and never says why", async () => {
    const registro = await recorded(
      ...job(),
      ...exchange("2026-12-17T12:10:00Z", "t1", "separe por mês"),
    );
    const whole = await opened(registro);
    expect(whole.first).toHaveLength(3);
    const warn = vi.spyOn(console, "warn");
    const failed = await opened(
      having(registro, {
        eventParts: () => Promise.reject(new Error("a private text that must not leak")),
      }),
    );
    expect(failed.first).toEqual([]);
    expect(failed.text).toBe(whole.text.replace(`${whole.first.join("\n")}\n`, ""));
    expect(failed.outcome).toMatchObject({ unavailable: false, code: null, consulted: true });
    expect(warn).not.toHaveBeenCalled();
    // An entry that the record no longer has, or one that is empty now, is left out alone.
    for (const gone of [[], [{ head: "", length: 0 }]]) {
      const without = having(registro, {
        eventParts: async (ids, ends) =>
          (await registro.eventParts(ids, ends)).flatMap((part) =>
            gone.map((more) => ({ ...part, ...more })),
          ),
      });
      expect((await opened(without)).text).toBe(failed.text);
    }
  });

  it("reads nothing more, and says nothing of it, when she said nothing", async () => {
    const registro = await recorded(...job());
    const read: unknown[] = [];
    const watched = having(registro, {
      eventParts: async (...given) => {
        read.push(given);
        return registro.eventParts(...given);
      },
    });
    const { first, text } = await opened(watched);
    expect(first).toEqual([]);
    expect(text).not.toContain("What the person said after job");
    expect(read).toEqual([]);
  });

  it("leaves out what she sent before the job ended, and what she answered to the agent's question", async () => {
    const early = { meta: { sentAt: at("2026-12-17T11:59:00Z") } };
    const answer = entry("2026-12-17T12:21:00Z", "Prazo: sexta\nFormato: PDF", {
      key: promptKey("t2:1", "a"),
      turnId: "t2",
    });
    const [asked, ...rest] = exchange("2026-12-17T12:20:00Z", "t2", "não ficou bom");
    const registro = await recorded(
      ...job(),
      ...exchange("2026-12-17T12:10:00Z", "t1", "ande logo", { message: early }),
      asked,
      answer,
      ...rest,
    );
    const { first, text } = await opened(registro);
    expect(first).toEqual([
      heading(1),
      `- 2026-12-17 (#${await idOf(registro, "não ficou bom")}): "não ficou bom"`,
      REACH,
    ]);
    // The body tells both, each for what it is.
    expect(text).toContain('"ande logo"');
    expect(text).toContain("The person answered you (#");
  });

  it("leaves out what she said once another job had begun, but for its request", async () => {
    const registro = await recorded(
      ...job(),
      ...exchange("2026-12-17T12:10:00Z", "t1", "separe por mês"),
      ...exchange("2026-12-17T12:20:00Z", "t2", "Agora a ata da reunião", { steps: 2 }),
      // About the second, for all Bastion knows.
      ...exchange("2026-12-17T12:30:00Z", "t3", "faltou quem esteve lá"),
      ...exchange("2026-12-17T12:40:00Z", "t4", "e a hora em que acabou"),
      ...exchange("2026-12-17T12:50:00Z", "t5", "perfeito"),
    );
    const other = await idOf(registro, "Agora a ata da reunião");
    expect((await opened(registro)).first).toEqual([
      heading(1),
      `- 2026-12-17 (#${other}): "Agora a ata da reunião"`,
      expect.stringContaining('"separe por mês"'),
      REACH,
    ]);
    expect((await opened(registro, -other)).first).toEqual([
      heading(other),
      expect.stringContaining('"perfeito"'),
      expect.stringContaining('"e a hora em que acabou"'),
      expect.stringContaining('"faltou quem esteve lá"'),
      REACH,
    ]);
  });

  it("marks a sentence that goes on, and tells no name of a file as her words", async () => {
    const files = "[attached: nota.pdf, recibo.pdf]";
    const long = "s".repeat(400);
    const registro = await recorded(
      ...job(),
      ...exchange("2026-12-17T12:10:00Z", "t1", `${long.slice(1)}é`),
      ...exchange("2026-12-17T12:20:00Z", "t2", `${long}e mais`),
      ...exchange(
        "2026-12-17T12:30:00Z",
        "t3",
        `use estas notas\n[attached: ${"nota ".repeat(99)}.pdf]`,
      ),
      ...exchange("2026-12-17T12:40:00Z", "t4", files),
    );
    const { first } = await opened(registro);
    expect(first.slice(1, 4).map((line) => line.replace(/^.*?: /, ""))).toEqual([
      '"use estas notas"',
      `"${long.slice(1)}…"`,
      `"${long.slice(1)}é"`,
    ]);
  });

  it.each([392, 396, 399, 400])(
    "quotes nothing of the line of files after a message of %i characters",
    async (length) => {
      const words = "s".repeat(length);
      const registro = await recorded(
        ...job(),
        ...exchange("2026-12-17T12:10:00Z", "t1", `${words}\n[attached: nota.pdf]`),
      );
      const { first } = await opened(registro);
      // All of it is hers and nothing of hers was cut.
      expect(first[1].replace(/^.*?: /, "")).toBe(`"${words}"`);
      expect(first).toHaveLength(3);
    },
  );

  it("quotes nothing of the line of files when blank lines are folded in a message past the cut", async () => {
    const [before, after] = ["a".repeat(195), "b".repeat(195)];
    const registro = await recorded(
      ...job(),
      ...exchange(
        "2026-12-17T12:10:00Z",
        "t1",
        `${before}${"\n".repeat(12)}${after}\n[attached: nota.pdf]`,
      ),
    );
    const { first } = await opened(registro);
    // 402 characters are hers: the first 400, on one line, and the mark of the cut.
    expect(first[1].replace(/^.*?: /, "")).toBe(`"${before} ${after.slice(0, 193)}…"`);
    expect(first).toHaveLength(3);
  });

  it("is of a job whose body is not shown, when that is the last she said something after", async () => {
    const registro = await recorded(
      ...job(),
      ...exchange("2026-12-17T12:10:00Z", "t1", "separe por mês"),
      ...[2, 3, 4].flatMap((day) =>
        exchange(`2026-12-1${day + 5}T18:00:00Z`, `j${day}`, "Monte a planilha", {
          steps: 2,
          message: { actor: "routine" },
        }),
      ),
    );
    const jobs = (await registro.processHeads()).map(({ id }) => id);
    expect(jobs).toHaveLength(4);
    await registro.changeLabels(jobs, () => ({
      value: null,
      writes: jobs.map((id) => ({
        type: "label",
        id,
        label: {
          title: "Planilha",
          family: "planilha",
          familyKey: "planilha",
          keywords: [],
          verdict: "no_answer",
          saidTo: 0,
          relabelled: false,
          labelledAt: NOW,
          runId: null,
          sources: [],
        },
      })),
    }));
    const { first, text } = await opened(registro, -Math.max(...jobs));
    expect(text).not.toContain("=== job -1 (");
    expect(first).toEqual([heading(1), expect.stringContaining('"separe por mês"'), REACH]);
  });
});

// --- The cap -------------------------------------------------------------------------------------

describe("the cap", () => {
  const LONG_TOOL = `mcp__servidor__${"ferramenta_".repeat(20)}`;

  /** Entries whose lines are as long as a line gets: long names, long ids of tools, full excerpts. */
  async function crowded(count: number): Promise<Registro> {
    const registro = await store.registro("crowded");
    await registro.appendMany(
      Array.from({ length: count }, (_, index) =>
        entry(
          at("2026-12-17T12:00:00Z") + index * 1_000,
          `licitação ${index} ${"palavra comprida ".repeat(40)}`,
          {
            key: toolResultKey("turn-1", `call-${index}`),
            kind: "tool_result",
            actor: "tool",
            tool: LONG_TOOL,
            meta: { isError: true },
          },
        ),
      ),
    );
    return registro;
  }

  it("holds for the longest answers the limits allow", async () => {
    const registro = await crowded(200);
    const day = await call(registro, "timeline", { from: "2026-12-17", limit: 80 });
    expect(ids(day.lines)).toHaveLength(80);
    expect(day.text.length).toBeGreaterThan(20_000);
    expect(day.text.length).toBeLessThanOrEqual(MEMORY_OUTPUT_MAX_CHARS);
    for (const line of day.lines.slice(2, -1)) {
      // id, stamp, a clipped tool name, the tag and an excerpt of at most 160 characters.
      expect(line.length).toBeLessThanOrEqual(
        "#200 [2026-12-17 09:03 Thu] tool  result: [error] ".length +
          80 +
          MEMORY_TIMELINE_EXCERPT_CHARS,
      );
    }
    const found = await call(registro, "search", {
      query: `licitação ${"palavra ".repeat(200)}`,
      limit: 20,
      from: "2026-12-17",
      to: "2026-12-17T23:59",
      types: ["tool", "person", "other"],
    });
    expect(ids(found.lines)).toHaveLength(20);
    expect(found.text.length).toBeLessThanOrEqual(MEMORY_OUTPUT_MAX_CHARS);
    // A query is named back short, however long it was.
    expect(found.lines[0].length).toBeLessThan(400);
    expect(found.lines[0]).toMatch(
      /^Memory search for "licitação (palavra )+palav…" \(from 2026-12-17; to 2026-12-17 23:59; types person, tool, other\): 200 matches; showing the 20 most relevant\.$/,
    );
    for (const line of found.lines.slice(2, 22)) {
      expect(line.length).toBeLessThanOrEqual(
        "#200 [2026-12-17 09:03 Thu] tool  result: [error] ".length +
          80 +
          MEMORY_SEARCH_EXCERPT_CHARS,
      );
    }
    const nothing = await call(registro, "search", { query: `unicórnio ${"x".repeat(100_000)}` });
    expect(nothing.lines[0].length).toBeLessThan(400);
    expect(nothing.lines.slice(1)).toEqual([OTHER_WORDING]);
    expect(nothing.text).toMatch(/^Nothing found in memory for "unicórnio x+…" \(no filters\)\. /);
    const opened = await call(registro, "open", { id: 100, before: 5, after: 5 });
    expect(ids(opened.lines.slice(0, 13))).toHaveLength(11);
    for (const line of opened.lines.slice(2, 13)) {
      expect(line.length).toBeLessThanOrEqual(
        "#200 [2026-12-17 09:03 Thu] tool  result: [error] ".length +
          80 +
          MEMORY_NEIGHBOUR_EXCERPT_CHARS,
      );
    }
  });

  it("leaves whole entries out of a list that does not fit, and tells how to get them", async () => {
    const registro = await crowded(60);
    const maxChars = 4_000;
    // A timeline: every entry is listed once, in order, over as many calls as it takes.
    const listed: number[] = [];
    let after: number | undefined;
    for (let calls = 0; ; calls += 1) {
      const page = await call(
        registro,
        "timeline",
        { from: "2026-12-17", limit: 25, after },
        { maxChars },
      );
      expect(page.text.length).toBeLessThanOrEqual(maxChars);
      const shown = ids(page.lines);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(25);
      listed.push(...shown);
      const left = 60 - listed.length;
      // More than a few lines fit, until the entries run out.
      if (left > 0) expect(shown.length).toBeGreaterThan(5);
      expect(page.lines[0]).toContain(
        left + shown.length > shown.length
          ? `: ${left + shown.length} entries; showing the first ${shown.length}, oldest first.`
          : `: ${shown.length} entries, oldest first.`,
      );
      if (left === 0) {
        expect(page.lines.at(-1)).toBe("No more entries in this period.");
        break;
      }
      expect(page.lines.at(-1)).toBe(
        `${left === 1 ? "1 more entry" : `${left} more entries`} in this period. Call timeline again with the same arguments and after ${shown.at(-1)}.`,
      );
      after = shown.at(-1);
      if (calls > 60) throw new Error("The list does not end.");
    }
    expect(listed).toEqual(Array.from({ length: 60 }, (_, index) => index + 1));

    // A search: the header and the last line count what is shown, not what was asked for.
    const found = await call(registro, "search", { query: "licitação", limit: 20 }, { maxChars });
    expect(found.text.length).toBeLessThanOrEqual(maxChars);
    const shown = ids(found.lines).length;
    expect(shown).toBeGreaterThan(3);
    expect(shown).toBeLessThan(20);
    expect(found.lines[0]).toBe(
      `Memory search for "licitação" (no filters): 60 matches; showing the ${shown} most relevant.`,
    );
    expect(found.lines.at(-1)).toBe(
      `${60 - shown} more matches are not shown. Before you add up, count or say this is all, see them too. Add words, a period (from, to) or types to narrow the search.`,
    );

    // The advice is inside the cap: entries make room for it, and it is whole.
    await registro.append(entry("2026-12-17T13:00:00Z", "licitação sem a outra"));
    for (const [query, last] of [
      ["licitação palavra", /^1 more entry has only some of these words\. .* to see them\.$/],
      [
        "licitação unicórnio",
        /^\d+ more matches are not shown\. Before you add up, count or say this is all, see them too\. Search for fewer words at a time, /,
      ],
    ] as const) {
      const cut = await call(registro, "search", { query, limit: 20 }, { maxChars });
      expect(ids(cut.lines).length, query).toBeGreaterThan(3);
      expect(ids(cut.lines).length, query).toBeLessThan(20);
      expect(cut.lines.at(-1), query).toMatch(last);
    }
  });

  it("ends a text earlier under a smaller cap, without its neighbours when they take its room", async () => {
    const registro = await crowded(12);
    const maxChars = 4_000;
    const text = longText(30_000);
    const plain = await registro.append(toolResult("2026-12-17T12:00:05.500Z", "shell", text, "p"));
    const read = await readThrough(registro, plain.id, { before: 5, after: 5 }, { maxChars });
    expect(read.text).toBe(text);
    for (const answer of read.answers) {
      expect(answer.length).toBeLessThanOrEqual(maxChars);
      // Ten neighbours would leave the text less than half of the answer: only the entry stays.
      expect(ids(answer.split("\n").slice(0, 4))).toEqual([plain.id]);
    }
    expect(read.parts.length).toBeGreaterThan(7);
    expect(read.parts[0].to).toBeGreaterThan(3_000);
    // With a neighbour on each side there is room for both.
    const few = await readThrough(registro, plain.id, { before: 1, after: 1 }, { maxChars });
    expect(few.text).toBe(text);
    expect(ids(few.answers[0].split("\n").slice(0, 6))).toEqual([6, plain.id, 7]);
    expect(few.parts[0].to).toBeLessThan(read.parts[0].to);

    const emoji = Array.from({ length: 6_001 }, (_, index) =>
      String.fromCodePoint(0x1f300 + (index % 500)),
    ).join("");
    const astral = await registro.append(
      toolResult("2026-12-17T12:00:06.500Z", "shell", emoji, "a"),
    );
    for (const neighbours of [0, 1, 5]) {
      const pages = await readThrough(
        registro,
        astral.id,
        { before: neighbours, after: neighbours },
        { maxChars },
      );
      expect(pages.text).toBe(emoji);
      for (const answer of pages.answers) expect(answer).not.toMatch(LONE_SURROGATE);
    }
  });

  it("is 24,000 characters, and a test may only lower it, down to 4,000", async () => {
    const registro = await store.registro("ana");
    const text = "x".repeat(100_000);
    const { id } = await registro.append(entry("2026-12-17T12:00:00Z", text));
    const lengthWith = async (maxChars: unknown) =>
      (
        await runMemoryTool(
          "open",
          { id },
          { registro, now: () => NOW, timeZone: SAO_PAULO, maxChars: maxChars as never },
        )
      ).result.contentItems.map((item) => (item.type === "inputText" ? item.text.length : 0))[0];
    // 16,000 characters of one code unit fit the product's cap with room to spare.
    const whole = await lengthWith(undefined);
    expect(whole).toBeGreaterThan(16_000);
    expect(whole).toBeLessThan(16_500);
    for (const maxChars of [24_000, 50_000, Number.POSITIVE_INFINITY, Number.NaN, "5000", null]) {
      expect(await lengthWith(maxChars)).toBe(whole);
    }
    expect(await lengthWith(10_000)).toBe(10_000);
    expect(await lengthWith(4_000)).toBe(4_000);
    for (const maxChars of [3_999, 100, 0, -1]) expect(await lengthWith(maxChars)).toBe(4_000);
  });
});
