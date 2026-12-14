import { AGENT_NAME_MAX_LENGTH, AGENT_PURPOSE_MAX_LENGTH } from "../shared/agent-setup";
import {
  AGENT_INSTRUCTIONS_MAX_LENGTH,
  AGENT_SETUP_STAGES,
  type AgentSetupStage,
  type ConfirmAgentSetupInput,
  type DraftAgentSetupInput,
  type SaveAgentSetupStepInput,
} from "../shared/ipc";

const MAX_ANSWERED_QUESTIONS = 3;
const MAX_ANSWER_VALUES = 8;
const MAX_ANSWER_LENGTH = 1_000;
const MAX_ANSWER_ID_LENGTH = 40;
const RESERVED_ANSWER_IDS = new Set(["__proto__", "constructor", "prototype"]);

/** Validates an untrusted renderer request to save a step of the guided agent creation. */
export function parseSaveSetupStep(value: unknown): SaveAgentSetupStepInput {
  if (!isObject(value)) throw new Error("Invalid agent setup request.");
  const botId = requireBotId(value.botId);
  if (
    typeof value.stage !== "string" ||
    !AGENT_SETUP_STAGES.includes(value.stage as AgentSetupStage)
  ) {
    throw new Error("Invalid setup stage.");
  }
  const result: SaveAgentSetupStepInput = { botId, stage: value.stage as AgentSetupStage };
  if (value.name !== undefined) {
    result.name = boundedLine(value.name, "Agent name", AGENT_NAME_MAX_LENGTH);
  }
  if (value.purpose !== undefined) {
    result.purpose = boundedLine(value.purpose, "Purpose", AGENT_PURPOSE_MAX_LENGTH);
  }
  if (value.answers !== undefined) result.answers = parseAnswers(value.answers);
  if (value.useTemplate !== undefined) {
    if (value.useTemplate !== true) throw new Error("Invalid agent setup request.");
    result.useTemplate = true;
  }
  return result;
}

/** Validates an untrusted renderer request to draft the questions or the prompt of a new agent. */
export function parseDraftSetup(value: unknown): DraftAgentSetupInput {
  if (!isObject(value)) throw new Error("Invalid agent setup request.");
  const botId = requireBotId(value.botId);
  if (value.phase !== "questions" && value.phase !== "prompt") {
    throw new Error("Invalid draft phase.");
  }
  return { botId, phase: value.phase };
}

/** Validates an untrusted renderer request to save the reviewed prompt of a new agent. */
export function parseConfirmSetup(value: unknown): ConfirmAgentSetupInput {
  if (!isObject(value)) throw new Error("Invalid agent setup request.");
  const botId = requireBotId(value.botId);
  if (typeof value.prompt !== "string" || !value.prompt.trim()) {
    throw new Error("The prompt is required.");
  }
  if (value.prompt.trim().length > AGENT_INSTRUCTIONS_MAX_LENGTH) {
    throw new Error(
      `The instructions are too long (max ${AGENT_INSTRUCTIONS_MAX_LENGTH.toLocaleString("en-US")} characters).`,
    );
  }
  return { botId, prompt: value.prompt };
}

function parseAnswers(value: unknown): Record<string, string[]> {
  if (!isObject(value)) throw new Error("Invalid answers.");
  const entries = Object.entries(value);
  if (entries.length > MAX_ANSWERED_QUESTIONS) throw new Error("Too many answers.");
  const answers: Record<string, string[]> = Object.create(null) as Record<string, string[]>;
  for (const [id, values] of entries) {
    if (
      !id ||
      id.length > MAX_ANSWER_ID_LENGTH ||
      RESERVED_ANSWER_IDS.has(id) ||
      !Array.isArray(values) ||
      values.length > MAX_ANSWER_VALUES ||
      !values.every((item) => typeof item === "string" && item.length <= MAX_ANSWER_LENGTH)
    ) {
      throw new Error("Invalid answers.");
    }
    answers[id] = values as string[];
  }
  return { ...answers };
}

function boundedLine(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${label} is required.`);
  if (value.trim().length > max) throw new Error(`${label} is too long (max ${max} characters).`);
  return value.trim();
}

function requireBotId(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("botId is required.");
  return value;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
