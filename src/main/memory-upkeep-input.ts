import { isMemoryWorkLimit } from "../backend/memory/work-store";
import type { UpdateMemoryUpkeepInput } from "../shared/ipc";

const FIELDS = new Set(["enabled", "notes", "dailyLimitTokens", "botId"]);

/** Validates an untrusted renderer request to change memory upkeep. */
export function parseUpdateMemoryUpkeep(value: unknown): UpdateMemoryUpkeepInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid memory upkeep request.");
  }
  if (Object.keys(value).some((key) => !FIELDS.has(key))) {
    throw new Error("Invalid memory upkeep request.");
  }
  const { enabled, notes, dailyLimitTokens, botId } = value as Record<string, unknown>;
  const result: UpdateMemoryUpkeepInput = {};
  if (enabled !== undefined) {
    if (typeof enabled !== "boolean") throw new Error("Invalid memory upkeep switch.");
    result.enabled = enabled;
  }
  if (notes !== undefined) {
    if (typeof notes !== "boolean") throw new Error("Invalid memory upkeep switch.");
    result.notes = notes;
  }
  if (dailyLimitTokens !== undefined) {
    if (!isMemoryWorkLimit(dailyLimitTokens)) throw new Error("Invalid memory upkeep limit.");
    result.dailyLimitTokens = dailyLimitTokens;
  }
  if (botId !== undefined) {
    if (typeof botId !== "string" || !botId.trim()) throw new Error("Invalid botId.");
    result.botId = botId;
  }
  return result;
}
