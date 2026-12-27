import { describe, expect, it } from "vitest";
import {
  RESEARCH_CARRY_MAX,
  type ResearchFinding,
  type ResearchRun,
  researchCarryText,
  researchCarryTexts,
} from "./research";

const finding = (index: number, patch: Partial<ResearchFinding> = {}): ResearchFinding => ({
  claim: `Claim ${index}.`,
  url: `https://example.com/${index}`,
  quote: `Quote ${index} ${"q".repeat(400)}`,
  verified: true,
  ...patch,
});

type Carried = Pick<
  ResearchRun,
  "question" | "status" | "summary" | "findings" | "contradictions" | "pending"
>;

const run = (patch: Partial<Carried> = {}): Carried => ({
  question: "Which suppliers raised prices?",
  status: "partial",
  summary: "Two did.",
  findings: [finding(1), finding(2, { verified: false })],
  contradictions: [{ topic: "By how much", sides: [finding(3), finding(4)] }],
  pending: ["Page could not be read: https://closed.example/"],
  ...patch,
});

describe("researchCarryText", () => {
  it("carries the question, what is pending and each finding with its page and quote", () => {
    const text = researchCarryText(run(), []);
    expect(text).toContain("Delegated research: Which suppliers raised prices?");
    expect(text).toContain("Status: partial");
    expect(text).toContain("Summary: Two did.");
    expect(text).toContain("- Page could not be read: https://closed.example/");
    expect(text).toContain("- Claim 1.\n  Source: https://example.com/1\n  Quote: “Quote 1");
    expect(text).toContain("- Claim 2. (not supported)");
    expect(text).toContain("- By how much\n  - Claim 3.");
    expect(text).toContain("q".repeat(400));
  });

  it("marks a finding on a page revoked since as not supported", () => {
    expect(researchCarryText(run(), ["https://example.com/1"])).toContain(
      "- Claim 1. (not supported)",
    );
  });

  it("shortens the quotes first, then drops those of contradictions", () => {
    const full = researchCarryText(run(), []).length;
    const shorter = researchCarryText(run(), [], full - 1);
    expect(shorter.match(/Quote: “/g)).toHaveLength(4);
    expect(shorter).not.toContain("q".repeat(200));
    const fewer = researchCarryText(run(), [], shorter.length - 1);
    expect(fewer.match(/Quote: “/g)).toHaveLength(2);
    expect(fewer).toContain("Claim 4.");
  });

  it("then leaves out the last findings, whole, and says how many", () => {
    const many = run({
      contradictions: [],
      findings: Array.from({ length: 40 }, (_, index) =>
        finding(index + 1, { claim: `Claim ${index + 1}. ${"c".repeat(1_500)}` }),
      ),
    });
    const text = researchCarryText(many, []);
    expect(text.length).toBeLessThanOrEqual(RESEARCH_CARRY_MAX);
    const kept = text.match(/^- Claim \d+\. c+$/gm) ?? [];
    expect(kept.length).toBeGreaterThan(5);
    expect(kept.every((line) => line.endsWith("c".repeat(1_500)))).toBe(true);
    expect(text).toContain(`- ${40 - kept.length} more findings not included.`);
    expect(text).toContain("https://closed.example/");
  });

  it("shortens long pending items before it leaves out a single finding", () => {
    const findings = Array.from({ length: 10 }, (_, index) =>
      finding(index + 1, { quote: `Quote ${index + 1}.` }),
    );
    const pending = Array.from({ length: 40 }, (_, index) => `Pending ${index} ${"p".repeat(700)}`);
    const text = researchCarryText(run({ findings, contradictions: [], pending }), []);
    expect(text.length).toBeLessThanOrEqual(RESEARCH_CARRY_MAX);
    expect(text.match(/^ {2}Source: /gm)).toHaveLength(10);
    expect(text.match(/^- Pending \d+ p+…$/gm)).toHaveLength(40);
    expect(text).not.toContain("not included");
  });

  it("then leaves out the last pending items and contradictions, counted, and keeps the findings", () => {
    const findings = Array.from({ length: 10 }, (_, index) =>
      finding(index + 1, { quote: `Quote ${index + 1}.` }),
    );
    const text = researchCarryText(
      run({
        findings,
        pending: Array.from({ length: 300 }, (_, index) => `Pending ${index} ${"p".repeat(700)}`),
        contradictions: Array.from({ length: 30 }, (_, index) => ({
          topic: `Topic ${index} ${"t".repeat(1_500)}`,
          sides: [finding(1), finding(2)],
        })),
      }),
      [],
    );
    expect(text.length).toBeLessThanOrEqual(RESEARCH_CARRY_MAX);
    expect(text.match(/^ {2}Source: /gm)).toHaveLength(10);
    const pending = text.match(/^- Pending \d+ /gm) ?? [];
    expect(pending.length).toBeGreaterThan(0);
    expect(text).toContain(`- ${300 - pending.length} more pending items not included.`);
    const topics = text.match(/^- Topic \d+ /gm) ?? [];
    expect(topics.length).toBeGreaterThan(0);
    expect(text).toContain(`- ${30 - topics.length} more contradictions not included.`);
  });

  it("stays bounded whatever is long", () => {
    const huge = "x".repeat(4_000);
    const text = researchCarryText(
      run({
        question: huge,
        summary: huge,
        pending: Array.from({ length: 40 }, () => huge).map((item, index) => `${index}${item}`),
        contradictions: Array.from({ length: 40 }, () => ({ topic: huge, sides: [finding(1)] })),
      }),
      [],
      1_000,
    );
    expect(text.length).toBeLessThanOrEqual(1_000);
    expect(text).toContain("40 more pending items not included.");
    expect(text).toContain("Summary: too long to include.");
  });

  it("shares one budget between researches, in their order", () => {
    const long = run({
      question: "Long one",
      findings: Array.from({ length: 40 }, (_, index) =>
        finding(index, { claim: "c".repeat(3_000) }),
      ),
    });
    const texts = researchCarryTexts([long, run({ question: "Short one" })], []);
    expect(texts[0]).toContain("Long one");
    expect(texts[1]).toBe(researchCarryText(run({ question: "Short one" }), []));
    expect(texts.join("").length).toBeLessThanOrEqual(RESEARCH_CARRY_MAX);
    // What the short one does not use is the long one's.
    expect(texts[0].length).toBeGreaterThan(RESEARCH_CARRY_MAX / 2);
  });
});
