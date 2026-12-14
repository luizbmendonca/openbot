import type { AgentPromptQuestion } from "./ipc";

/** The one-line purpose given while creating an agent. */
export const AGENT_PURPOSE_MAX_LENGTH = 200;
/** The agent title shown under its name, derived from the purpose line. */
export const AGENT_ROLE_MAX_LENGTH = 120;
export const AGENT_NAME_MAX_LENGTH = 80;

/** Shortcuts that fill the purpose line while creating an agent. */
export const AGENT_PURPOSE_SHORTCUTS: ReadonlyArray<{ label: string; purpose: string }> = [
  {
    label: "Work & projects",
    purpose: "Plans, organizes and moves my work and projects forward.",
  },
  {
    label: "Research & writing",
    purpose: "Researches topics and turns the findings into clear writing.",
  },
  {
    label: "Sales & outreach",
    purpose: "Researches prospects, prepares personalized outreach and keeps follow-ups on track.",
  },
];

/** The agent title is the purpose line, kept short enough for the header. */
export function roleFromPurpose(purpose: string): string {
  const line = purpose.replace(/\s+/g, " ").trim();
  if (line.length <= AGENT_ROLE_MAX_LENGTH) return line;
  return `${line.slice(0, AGENT_ROLE_MAX_LENGTH - 1).trimEnd()}…`;
}

/**
 * The deterministic starting prompt built from what the person said while creating the agent.
 * It is only a proposal: nothing becomes the agent's prompt until the person saves it.
 */
export function templatePrompt(input: {
  name: string;
  purpose: string;
  questions?: AgentPromptQuestion[];
  answers?: Record<string, string[]>;
}): string {
  const name = input.name.trim();
  const purpose = sentence(input.purpose);
  const answered = (input.questions ?? []).flatMap((question) => {
    const answer = (input.answers?.[question.id] ?? [])
      .map((value) => value.trim())
      .filter(Boolean)
      .join(", ");
    return answer ? [`- ${question.question.trim()} ${answer}`] : [];
  });
  return [
    `You are ${name}.`,
    "",
    `Your purpose: ${purpose}`,
    ...(answered.length > 0 ? ["", "What I told you when I created you:", ...answered] : []),
    "",
    "How you work:",
    "- Stay focused on this purpose. If a request falls outside it, say so briefly and help if you reasonably can.",
    "- When something important is unclear, ask one short question instead of guessing.",
    "- Be direct and concise: lead with the answer, then the details that matter.",
    "- Say plainly what you did, what you could not do, and what you need from me.",
  ].join("\n");
}

function sentence(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  return /[.!?…]$/.test(line) ? line : `${line}.`;
}
