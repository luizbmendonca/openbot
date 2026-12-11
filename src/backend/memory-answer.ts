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

export class MemoryAnswerError extends Error {
  constructor(reason: string) {
    super(`The model returned an unverified memory response (${reason}). No answer was published.`);
    this.name = "MemoryAnswerError";
  }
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
  let json: unknown;
  try {
    json = JSON.parse(reply);
  } catch {
    throw new MemoryAnswerError("invalid JSON");
  }
  const result = selection.safeParse(json);
  if (!result.success) throw new MemoryAnswerError("unexpected response format");
  const { explanation, unresolved } = result.data;
  if (!options.allowExplanation && explanation.trim())
    throw new MemoryAnswerError("unexpected explanation in a factual lookup");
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
        throw new MemoryAnswerError("unverified URL");
      return "";
    });
    if (rawReference.test(prose)) throw new MemoryAnswerError("transcribed local reference");
  }
  const byKey = new Map(sources.map((source) => [source.key, source]));
  const lines: string[] = [];
  const selected = new Set(result.data.sources);
  for (const source of sources) if (source.requiredForStatus) selected.add(source.key);
  for (const key of selected) {
    const source = byKey.get(key);
    if (!source) throw new MemoryAnswerError("unknown source key");
    lines.push(`${source.label}: ${source.text} [${source.id}]`);
  }
  if (!lines.length) lines.push("As fontes disponíveis na memória não confirmam o pedido.");
  if (explanation.trim()) lines.push(`Explicação do modelo: ${explanation.trim()}`);
  const hasSupplement = sources.some(
    (source) => source.requiredForStatus && !result.data.sources.includes(source.key),
  );
  // Keep other unknowns, even when the host can supplement an omitted current state.
  const uncertainty = hasSupplement ? "Lacuna apontada pelo modelo" : "Sem confirmação";
  for (const unknown of unresolved.filter((text) => text.trim()))
    lines.push(`${uncertainty}: ${unknown.trim()}`);
  return lines.join("\n");
}
