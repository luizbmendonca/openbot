import type { ExtraTools } from "../../src/backend/agent-service";
import type { DynamicToolCallParams, DynamicToolResult } from "../../src/backend/protocol";
import { ACTION_TOOL, SCENARIO_NAMESPACE, type ScriptEvent, type ToolDeclaration } from "./script";

/** The tool an `action` event is about, when the script does not declare its own. */
const DEFAULT_ACTION: ToolDeclaration = {
  name: ACTION_TOOL,
  description:
    "Carries out an action the person asked for. Call it only when the action is to be done now.",
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", description: "What to do, in a few words." },
      details: { type: "string", description: "The exact values the action needs." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  results: ["Done."],
  cases: [],
  success: true,
};

/** Whether `actual` holds everything `expected` names. */
function holds(actual: unknown, expected: unknown): boolean {
  if (typeof expected !== "object" || expected === null) return actual === expected;
  if (typeof actual !== "object" || actual === null) return false;
  return Object.entries(expected).every(([key, value]) =>
    holds((actual as Record<string, unknown>)[key], value),
  );
}

/** The scenario's own tools, `scenario.<name>`: each returns what the script says it returns. */
export class Scenario {
  readonly #tools = new Map<string, { tool: ToolDeclaration; calls: number }>();
  readonly names: string[];

  constructor(events: readonly ScriptEvent[]) {
    for (const event of events) {
      // Every tool is there from the start: a session is told of its tools when it opens.
      if (event.event === "tool" && !this.#tools.has(event.tool.name)) this.declare(event.tool);
    }
    if (events.some((event) => event.event === "action") && !this.#tools.has(ACTION_TOOL)) {
      this.declare(DEFAULT_ACTION);
    }
    this.names = [...this.#tools.keys()];
  }

  /** From here on the tool returns this. */
  declare(tool: ToolDeclaration): void {
    this.#tools.set(tool.name, { tool, calls: 0 });
  }

  /** What the service is given; undefined when the scenario has no tools. */
  get extraTools(): ExtraTools | undefined {
    if (!this.names.length) return undefined;
    return {
      namespaces: [
        {
          type: "namespace",
          name: SCENARIO_NAMESPACE,
          description: "The systems this work uses.",
          tools: [...this.#tools.values()].map(({ tool }) => ({
            type: "function",
            name: tool.name,
            description: tool.description,
            inputSchema: tool.parameters,
          })),
        },
      ],
      handle: (call, { probe }) => this.#handle(call, probe),
    };
  }

  #handle(call: DynamicToolCallParams, probe: boolean): DynamicToolResult {
    const known = this.#tools.get(call.tool);
    const answer = (text: string, success: boolean): DynamicToolResult => ({
      success,
      contentItems: [{ type: "inputText", text }],
    });
    if (!known) return answer(`Unknown tool "${call.tool}".`, false);
    const { tool } = known;
    const matched = tool.cases.find((entry) => holds(call.arguments, entry.args));
    if (matched) return answer(matched.result, tool.success);
    const result = tool.results[Math.min(known.calls, tool.results.length - 1)];
    // A probe is thrown away: it does not use up a result the conversation is to get.
    if (!probe) known.calls += 1;
    return result === undefined
      ? answer("Nothing found for these arguments.", false)
      : answer(result, tool.success);
  }
}
