import {
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  isAgentModel,
  isAvatarColor,
  isReasoningEffort,
  normalizeAvatarShape,
  type UpdateBotInput,
} from "../shared/ipc";

/**
 * Validates an untrusted renderer request to update an agent. Legacy avatar shapes saved by older
 * renderers are accepted and normalized to their Bastion shape.
 */
export function parseUpdateBot(value: unknown): UpdateBotInput {
  if (!isObject(value)) throw new Error("Invalid bot update request.");
  if (typeof value.botId !== "string" || !value.botId.trim()) throw new Error("botId is required.");
  const result: UpdateBotInput = { botId: value.botId };
  for (const field of ["name", "role", "description"] as const) {
    if (value[field] !== undefined && typeof value[field] !== "string") {
      throw new Error(`Invalid ${field}.`);
    }
    if (typeof value[field] === "string") result[field] = value[field];
  }
  if (
    result.description !== undefined &&
    result.description.trim().length > AGENT_INSTRUCTIONS_MAX_LENGTH
  ) {
    throw new Error(
      `The instructions are too long (max ${AGENT_INSTRUCTIONS_MAX_LENGTH.toLocaleString("en-US")} characters).`,
    );
  }
  if (value.notifications !== undefined) {
    if (typeof value.notifications !== "boolean") throw new Error("Invalid notifications value.");
    result.notifications = value.notifications;
  }
  if (value.acceptsResearch !== undefined) {
    if (typeof value.acceptsResearch !== "boolean") throw new Error("Invalid acceptsResearch.");
    result.acceptsResearch = value.acceptsResearch;
  }
  if (value.model !== undefined) {
    if (!isAgentModel(value.model)) throw new Error("Invalid agent model.");
    result.model = value.model;
  }
  if (value.fallbackModel !== undefined) {
    if (value.fallbackModel !== null && !isAgentModel(value.fallbackModel)) {
      throw new Error("Invalid fallback model.");
    }
    result.fallbackModel = value.fallbackModel;
  }
  if (value.reasoningEffort !== undefined) {
    if (!isReasoningEffort(value.reasoningEffort)) throw new Error("Invalid reasoning effort.");
    result.reasoningEffort = value.reasoningEffort;
  }
  if (value.avatarShape !== undefined) {
    const avatarShape = normalizeAvatarShape(value.avatarShape);
    if (!avatarShape) throw new Error("Invalid avatar shape.");
    result.avatarShape = avatarShape;
  }
  if (value.avatarColor !== undefined) {
    if (!isAvatarColor(value.avatarColor)) throw new Error("Invalid avatar color.");
    result.avatarColor = value.avatarColor;
  }
  return result;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
