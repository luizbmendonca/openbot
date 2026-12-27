import {
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  type ConvertThreadInput,
  type CreateThreadInput,
  isAvatarColor,
  isAvatarShape,
  type SetThreadAgentInput,
} from "../shared/ipc";

/** Validates an untrusted renderer request to open a thread, with or without an agent. */
export function parseCreateThread(value: unknown): CreateThreadInput {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) throw new Error("Invalid thread request.");
  if (value.agentId === undefined) return {};
  return { agentId: requireId(value.agentId, "agentId") };
}

/** Validates an untrusted renderer request to change a thread's agent; null removes it. */
export function parseSetThreadAgent(value: unknown): SetThreadAgentInput {
  if (!isObject(value)) throw new Error("Invalid thread agent request.");
  return {
    botId: requireId(value.botId, "botId"),
    // An absent agentId is a mistake, never a request to remove the agent.
    agentId: value.agentId === null ? null : requireId(value.agentId, "agentId"),
  };
}

/** Validates an untrusted renderer request to turn a thread into an agent. */
export function parseConvertThread(value: unknown): ConvertThreadInput {
  if (!isObject(value)) throw new Error("Invalid thread conversion request.");
  const { role, description, avatarShape, avatarColor } = value;
  if (typeof role !== "string") throw new Error("role is required.");
  if (typeof description !== "string") throw new Error("description is required.");
  // Refused, never cut: the person would lose part of the prompt without knowing.
  if (description.trim().length > AGENT_INSTRUCTIONS_MAX_LENGTH) {
    throw new Error("The prompt is too long.");
  }
  if (!isAvatarShape(avatarShape)) throw new Error("Invalid avatar shape.");
  if (!isAvatarColor(avatarColor)) throw new Error("Invalid avatar color.");
  return {
    botId: requireId(value.botId, "botId"),
    name: requireId(value.name, "name"),
    role,
    description,
    avatarShape,
    avatarColor,
  };
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field} is required.`);
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
