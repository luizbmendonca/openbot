import { z } from "zod";
import type { MemorySource } from "./task-memory";

const selection = z
  .object({
    explanation: z.string(),
    sources: z.array(z.string()),
    unresolved: z.array(z.string()),
  })
  .strict();

export function memoryAnswerFormat(sources: MemorySource[]) {
  return {
    name: "memory_sources",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["explanation", "sources", "unresolved"],
      properties: {
        explanation: { type: "string" },
        sources: {
          type: "array",
          items: { type: "string", enum: sources.map((source) => source.key) },
        },
        unresolved: { type: "array", items: { type: "string" } },
      },
    },
  };
}

export function renderMemoryAnswer(reply: string, sources: MemorySource[]) {
  const invalid = new Error(
    "The model returned an unverified memory response. No answer was published.",
  );
  let json: unknown;
  try {
    json = JSON.parse(reply);
  } catch {
    throw invalid;
  }
  const result = selection.safeParse(json);
  if (!result.success) throw invalid;
  const { explanation, unresolved } = result.data;
  // All local message IDs are rendered from host records. Never repair a model's transcription.
  const rawReference = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\bmem:\d+\b|https?:\/\//iu;
  if ([explanation, ...unresolved].some((text) => rawReference.test(text))) throw invalid;
  const byKey = new Map(sources.map((source) => [source.key, source]));
  const lines: string[] = [];
  for (const key of new Set(result.data.sources)) {
    const source = byKey.get(key);
    if (!source) throw invalid;
    lines.push(`${source.label}: ${source.text} [${source.id}]`);
  }
  if (!lines.length) lines.push("As fontes disponíveis na memória não confirmam o pedido.");
  if (explanation.trim()) lines.push(explanation.trim());
  for (const unknown of unresolved.filter((text) => text.trim()))
    lines.push(`Sem confirmação: ${unknown.trim()}`);
  return lines.join("\n");
}
