import { z } from "zod";
import type { MemorySource } from "./task-memory";

const selection = z
  .object({
    explanation: z.string(),
    sources: z.array(z.string()),
    unresolved: z.array(z.string()),
  })
  .strict();

export interface MemoryAnswerOptions {
  allowExplanation: boolean;
  verifiedUrls: string[];
}

export function memoryAnswerFormat(sources: MemorySource[], allowExplanation: boolean) {
  return {
    name: "memory_sources",
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["explanation", "sources", "unresolved"],
      properties: {
        explanation: allowExplanation ? { type: "string" } : { type: "string", enum: [""] },
        sources: {
          type: "array",
          items: sources.length
            ? { type: "string", enum: sources.map((source) => source.key) }
            : { type: "string" },
          ...(sources.length ? {} : { maxItems: 0 }),
        },
        unresolved: { type: "array", items: { type: "string" } },
      },
    },
  };
}

export function renderMemoryAnswer(
  reply: string,
  sources: MemorySource[],
  options: MemoryAnswerOptions,
) {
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
  if (!options.allowExplanation && explanation.trim()) throw invalid;
  // All local message IDs are rendered from host records. Never repair a model's transcription.
  // A malformed generated ID must not escape just because a group lost digits.
  // Requiring the long hexadecimal ends also keeps ordinary dates and arithmetic in prose.
  const rawReference = /\b[0-9a-f]{6,12}-(?:[0-9a-f]{0,8}-){2,4}[0-9a-f]{7,16}\b|\bmem:\d+\b/iu;
  for (const text of [explanation, ...unresolved]) {
    const prose = text.replace(/https?:\/\/[^\s<>"')\]]+/giu, (url) => {
      // A sentence may end directly after the URL.
      if (
        !options.verifiedUrls.includes(url) &&
        !options.verifiedUrls.includes(url.replace(/[.,;:!?]+$/u, ""))
      )
        throw invalid;
      return "";
    });
    if (rawReference.test(prose)) throw invalid;
  }
  const byKey = new Map(sources.map((source) => [source.key, source]));
  const lines: string[] = [];
  for (const key of new Set(result.data.sources)) {
    const source = byKey.get(key);
    if (!source) throw invalid;
    lines.push(`${source.label}: ${source.text} [${source.id}]`);
  }
  if (!lines.length) lines.push("As fontes disponíveis na memória não confirmam o pedido.");
  if (explanation.trim()) lines.push(`Explicação do modelo: ${explanation.trim()}`);
  for (const unknown of unresolved.filter((text) => text.trim()))
    lines.push(`Sem confirmação: ${unknown.trim()}`);
  return lines.join("\n");
}
