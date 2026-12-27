import { CONTEXT_LIMITS, type ContextNoteInput } from "../shared/agent-context";
import { AgentContextError } from "./agent-context-store";
import { type DynamicToolResult, isRecord } from "./protocol";

export const BASTION_CONTEXT_NAMESPACE = "bastion_context";

const SUGGEST_NOTE_TOOL = {
  type: "function",
  name: "suggest_note",
  description:
    "Suggest one short note for the person to keep in your context: a standing rule or fact they stated about how you should work from now on. Call it in the same turn they state it. It shows them a card and returns at once; nothing is saved unless they accept it.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        maxLength: CONTEXT_LIMITS.noteTitle,
        description: "A few words, in the person's language. Optional.",
      },
      text: {
        type: "string",
        maxLength: CONTEXT_LIMITS.noteText,
        description: "The rule or fact, in the person's language.",
      },
    },
    required: ["text"],
    additionalProperties: false,
  },
} as const;

export const BASTION_CONTEXT_DYNAMIC_TOOLS = {
  type: "namespace",
  name: BASTION_CONTEXT_NAMESPACE,
  description: "Suggest what the person may want to keep in your context.",
  tools: [SUGGEST_NOTE_TOOL],
} as const;

export const NOTE_SUGGESTED =
  "Shown to the person as a suggestion. It is not saved unless they accept it.";

/** The note in a tool call's arguments; its limits are the store's to judge. */
export function readSuggestedNote(input: unknown): ContextNoteInput {
  const { title, text } = isRecord(input) ? input : {};
  if (typeof text !== "string" || (title != null && typeof title !== "string")) {
    throw new AgentContextError("Give the note's text, and a title only if it helps.");
  }
  return { title: title ?? "", text };
}

/** A tool call's answer. A refusal is told as text too: the agent goes on with its reply. */
export function contextToolResult(text: string): DynamicToolResult {
  return { contentItems: [{ type: "inputText", text }], success: true };
}
