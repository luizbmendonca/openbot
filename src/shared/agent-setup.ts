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

/** The sections of an initial prompt, in order; a section with nothing to say is left out. */
export const PROMPT_SECTIONS = ["Role", "How to work", "Always", "Avoid", "Answer format"] as const;
export type PromptSection = (typeof PROMPT_SECTIONS)[number];

/**
 * The deterministic starting prompt built from what the person said while creating the agent,
 * written for the agent's model: second person, in the same short sections as a drafted prompt.
 * It is only a proposal: nothing becomes the agent's prompt until the person saves it.
 */
export function templatePrompt(input: {
  name: string;
  purpose: string;
  questions?: AgentPromptQuestion[];
  answers?: Record<string, string[]>;
}): string {
  const sections: Record<PromptSection, string[]> = {
    Role: [`You are ${input.name.trim()}. Your purpose: ${sentence(input.purpose)}`],
    "How to work": [],
    Always: [],
    Avoid: [],
    "Answer format": [],
  };
  for (const question of input.questions ?? []) {
    const answer = (input.answers?.[question.id] ?? [])
      .map((value) => value.trim())
      .filter(Boolean)
      .join(", ");
    if (!answer) continue;
    sections[sectionFor(question)].push(`- ${question.question.trim()} ${answer}`);
  }
  return PROMPT_SECTIONS.filter((section) => sections[section].length > 0)
    .map((section) => [`## ${section}`, ...sections[section]].join("\n"))
    .join("\n\n");
}

/** Clear phrases that place an answer; a question matching none goes to How to work. */
const SECTION_PHRASES: ReadonlyArray<[PromptSection, RegExp]> = [
  ["Avoid", phrases("avoid|never|don't|do not|must not|evitar|evite|nunca|não deve|não fazer")],
  ["Always", phrases("always|must|check every|always check|sempre|verificar sempre")],
  ["Answer format", phrases("format|formato|length|tamanho")],
];

function phrases(words: string): RegExp {
  return new RegExp(`(?<!\\p{L})(${words})(?!\\p{L})`, "u");
}

/** Where an answer goes in the template: its header decides first, then its question. */
export function sectionFor(
  question: Pick<AgentPromptQuestion, "header" | "question">,
): PromptSection {
  for (const text of [question.header, question.question]) {
    const lower = text.toLowerCase();
    const match = SECTION_PHRASES.find(([, pattern]) => pattern.test(lower));
    if (match) return match[0];
  }
  return "How to work";
}

function sentence(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  return /[.!?…]$/.test(line) ? line : `${line}.`;
}
