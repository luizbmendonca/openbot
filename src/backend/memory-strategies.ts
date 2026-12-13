import type { ConversationMessage } from "../shared/ipc";
import type { ConversationMemoryStrategy, MemoryStrategyChoice } from "../shared/task-memory";

/** A public argument error raised before the attempted operation can write anything. */
export class MemoryCommandInputError extends Error {
  result() {
    return JSON.stringify({
      error: "invalid_memory_arguments",
      applied: false,
      message: this.message,
    });
  }
}

export interface MemoryTarget {
  provider?: string;
  destination?: string;
  window?: number;
  tools?: boolean;
}

export interface MemoryTurn {
  conversationId: string;
  messageId: string;
  query: string;
  budget: number;
  revision: number;
  target: MemoryTarget;
  isCurrent(): boolean;
  /** One policy snapshot for this set of source IDs. Missing keys are unauthorized. */
  readSources?(ids: readonly string[]): ReadonlyMap<string, string>;
  sourceAuthor?(id: string): ConversationMessage["author"] | undefined;
  source(id: string): string | null;
}

export interface MemoryContribution {
  text: string;
  sourceIds: string[];
}

export interface MemoryCapture extends MemoryTurn {
  message: ConversationMessage;
}

export interface MemoryWithdrawal {
  conversationId: string;
  sourceIds: string[];
  reason: "withdraw" | "erase" | "delete";
  source(id: string): string | null;
}

/** Version 1 host boundary. A book only sees the authorized sources of its own conversation. */
export interface MemoryStrategyEngine {
  id: string;
  version: string;
  label: string;
  requirements: readonly string[];
  operations: readonly string[];
  /** Successful operations after which the provider must reopen without the old contribution. */
  revisesContext?: readonly string[];
  reads: readonly string[];
  writes: readonly string[];
  unavailable?(target: MemoryTarget): string | undefined;
  prepare(input: MemoryTurn): Promise<MemoryContribution>;
  capture?(input: MemoryCapture): Promise<void>;
  withdraw?(input: MemoryWithdrawal): void;
  close?(): void;
  execute?(input: MemoryTurn, command: string, args: unknown): Promise<string>;
}

const builtIns: MemoryStrategyChoice[] = [
  { id: "native", label: "Native", version: "1", available: true },
  { id: "openbot", label: "OpenBot", version: "1", available: true },
];

export class MemoryStrategyRegistry {
  readonly #engines = new Map<string, MemoryStrategyEngine>();

  constructor(engines: MemoryStrategyEngine[] = []) {
    for (const engine of engines) this.register(engine);
  }

  register(engine: MemoryStrategyEngine) {
    if (
      !/^[a-z][a-z0-9-]{0,63}$/.test(engine.id) ||
      !engine.version ||
      builtIns.some((choice) => choice.id === engine.id) ||
      this.#engines.has(engine.id)
    )
      throw new Error("Invalid or duplicate memory strategy.");
    this.#engines.set(engine.id, engine);
  }

  close() {
    for (const engine of this.#engines.values()) engine.close?.();
  }

  engine(id: string) {
    return this.#engines.get(id);
  }

  describe(selected: string, revision: number, target: MemoryTarget): ConversationMemoryStrategy {
    const choices = [
      ...builtIns,
      ...Array.from(this.#engines.values(), (engine) => {
        const reason = engine.unavailable?.(target);
        return {
          id: engine.id,
          version: engine.version,
          label: engine.label,
          available: !reason,
          reason,
        };
      }),
    ];
    if (!choices.some((item) => item.id === selected))
      choices.push({
        id: selected,
        version: "unknown",
        label: selected,
        available: false,
        reason: "This version of OpenBot does not have the selected memory strategy.",
      });
    return {
      selected,
      effective: choices.find((item) => item.id === selected)?.available ? selected : null,
      revision,
      choices,
    };
  }
}

export function memoryStrategyTools(engine?: MemoryStrategyEngine) {
  return engine?.execute
    ? [
        {
          type: "namespace",
          name: "memory",
          description: "Memory operations for this conversation.",
          tools: [
            {
              type: "function",
              name: "operate",
              description:
                "Use the selected memory book. Supported commands: " + engine.operations.join(", "),
              inputSchema: {
                type: "object",
                properties: {
                  command: { type: "string" },
                  args: { type: "object", additionalProperties: true },
                },
                required: ["command", "args"],
                additionalProperties: false,
              },
            },
          ],
        },
      ]
    : [];
}
