import { z } from "zod";
import { purchaseReportFormat, renderPurchaseReport } from "./purchase-report";
import type { MemorySource } from "./task-memory";

const selection = z
  .object({
    explanation: z.string(),
    sources: z.array(z.string()),
    unresolved: z.array(
      z
        .object({
          field: z.enum(["message_id", "recorded_status", "other"]),
          record: z.string(),
          detail: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

export interface MemoryAnswerOptions {
  allowExplanation: boolean;
  verifiedUrls: string[];
  canonicalLookup?: boolean;
}

export class MemoryAnswerError extends Error {
  constructor(reason: string) {
    super(`The model returned an unverified memory response (${reason}). No answer was published.`);
    this.name = "MemoryAnswerError";
  }
}

export function memoryAnswerFormat(sources: MemorySource[], allowExplanation: boolean) {
  if (sources.some((s) => s.purchase)) return purchaseReportFormat(sources);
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
        unresolved: {
          type: "array",
          description:
            "Only requested details still missing. Every selected record has an exact local message ID supplied by OpenBot. A pending authorization is a known state.",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["field", "record", "detail"],
            properties: {
              field: {
                type: "string",
                enum: ["message_id", "recorded_status", "other"],
                description:
                  "Use message_id for the local message identifier, recorded_status for the status of a matter, other for substantive missing facts such as authorship, dates or reasons.",
              },
              record: {
                type: "string",
                enum: ["", ...sources.map((source) => source.key)],
                description:
                  "Exact key of the record whose own field is requested. Use an empty string when the requested record is unavailable.",
              },
              detail: {
                type: "string",
                description:
                  "Name the requested missing information in the user's language, without asserting an unverified outcome.",
              },
            },
          },
        },
      },
    },
  };
}

function normalizedStatement(text: string) {
  return text
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/\.$/u, "")
    .toLocaleLowerCase("pt-BR");
}

export function renderMemoryAnswer(
  reply: string,
  sources: MemorySource[],
  options: MemoryAnswerOptions,
) {
  if (sources.some((s) => s.purchase)) return renderPurchaseReport(reply, sources);
  // The selector proved that these records completely answer this exact lookup within
  // its budget. The provider turn still runs, but no model-generated field is evidence.
  const sourceLine = (source: MemorySource) => `${source.label}: ${source.text} [${source.id}]`;
  if (options.canonicalLookup && !options.allowExplanation && sources.length)
    return sources.map(sourceLine).join("\n");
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
  for (const text of [explanation, ...unresolved.map((gap) => gap.detail)]) {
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
    lines.push(sourceLine(source));
  }
  if (!lines.length) lines.push("As fontes disponíveis na memória não confirmam o pedido.");
  if (explanation.trim()) lines.push(`Explicação do modelo: ${explanation.trim()}`);
  const hasSupplement = sources.some(
    (source) => source.requiredForStatus && !result.data.sources.includes(source.key),
  );
  // Keep other unknowns, even when the host can supplement an omitted current state.
  const uncertainty = hasSupplement ? "Lacuna apontada pelo modelo" : "Sem confirmação";
  const states = sources.filter((source) => selected.has(source.key) && source.requiredForStatus);
  const hasVerifiedPurchaseStatus = states.some(
    (state) =>
      state.verifiedStatus &&
      state.provenance?.author === "user" &&
      state.provenance.status === "purchase",
  );
  const sentences = new Intl.Segmenter("pt-BR", { granularity: "sentence" });
  for (const gap of unresolved) {
    const source = byKey.get(gap.record);
    if (gap.record && !source) throw new MemoryAnswerError("unknown source key");
    const provenance = source?.provenance;
    // The host's provenance annotation on an unused assistant report is not a missing purchase state.
    if (
      hasVerifiedPurchaseStatus &&
      source &&
      !selected.has(source.key) &&
      gap.field === "recorded_status" &&
      provenance &&
      "claim" in provenance &&
      gap.detail === `claim: ${provenance.claim}`
    )
      continue;
    if (
      source &&
      selected.has(source.key) &&
      (gap.field === "message_id" || (gap.field === "recorded_status" && source.requiredForStatus))
    )
      continue;
    // Without a record handle, a repeated sentence is unambiguous only when a single
    // authoritative state is displayed. An equal sentence on a different record stays visible.
    const state = source ?? (states.length === 1 ? states[0] : undefined);
    if (
      state?.verifiedStatus &&
      state.requiredForStatus &&
      selected.has(state.key) &&
      !gap.detail.includes("?")
    ) {
      const missing = normalizedStatement(gap.detail);
      if (
        missing &&
        [...sentences.segment(state.verifiedStatus)].some(
          ({ segment }) => normalizedStatement(segment) === missing,
        )
      )
        continue;
    }
    if (gap.detail.trim()) lines.push(`${uncertainty}: ${gap.detail.trim()}`);
  }
  return lines.join("\n");
}
