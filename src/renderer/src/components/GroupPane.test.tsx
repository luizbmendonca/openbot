import { render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Call, Group, Participation, Round, Utterance } from "../../../shared/groups";
import { GroupPane, roundUsageText, splitToolsUsed } from "./GroupPane";
import { markdownPlainText } from "./MessageMarkdown";

const AT = "2026-12-19T12:00:00.000Z";

function participation(id: string, name: string): Participation {
  return {
    id,
    kind: "agent",
    botId: id,
    inviteKey: id,
    identity: {
      name,
      role: "",
      description: "",
      avatarShape: "cercle",
      avatarColor: "orange",
      model: "gpt-5.6-luna",
      provider: "codex",
    },
    modelOverride: null,
    excerptId: null,
    createdAt: AT,
    updatedAt: AT,
    removedAt: null,
  } as Participation;
}

function utterance(id: string, seq: number, text: string, patch: Partial<Utterance> = {}) {
  return {
    id,
    seq,
    author: { kind: "participant", participationId: "p-1", name: "Bia" },
    text,
    quoteUtteranceId: null,
    roundId: "r-1",
    generation: 0,
    excerptIds: [],
    toolsUsed: [],
    state: "published",
    callId: id,
    mentions: [],
    nextParticipationId: null,
    error: null,
    createdAt: AT,
    ...patch,
  } as Utterance;
}

function call(id: string, state: Call["state"]): Call {
  return {
    id,
    roundId: "r-1",
    participationId: "p-1",
    generation: 0,
    questionVersion: 1,
    state,
    quoteUtteranceId: null,
    nextParticipationId: null,
    error: null,
    usage: { inputTokens: null, outputTokens: null, costUsd: null },
    startedAt: AT,
    endedAt: AT,
  };
}

function round(patch: Partial<Round> = {}): Round {
  return {
    id: "r-1",
    seq: 1,
    question: "",
    questionUtteranceId: null,
    startKey: "k",
    generation: 0,
    eligibleParticipationIds: ["p-1"],
    mentionOnly: false,
    questionVersion: 1,
    maxUtterances: 8,
    state: "completed",
    callId: null,
    failedCallId: null,
    usage: {
      utterances: 8,
      inputTokens: 1_000,
      outputTokens: 200,
      costUsd: null,
      unreportedCalls: 0,
    },
    stopReason: "budget",
    createdAt: AT,
    endedAt: AT,
    ...patch,
  };
}

function group(patch: Partial<Group> = {}): Group {
  return {
    id: "g-1",
    title: "Pilot",
    state: "idle",
    nextSeq: 10,
    revision: 1,
    generation: 0,
    createdAt: AT,
    updatedAt: AT,
    participations: [participation("p-1", "Bia")],
    excerpts: [],
    utterances: [],
    rounds: [round()],
    actions: [],
    calls: [],
    ...patch,
  };
}

describe("group round footer", () => {
  it("counts the replies shown apart from passes and discarded turns, leaving zeros out", () => {
    const shown = Array.from({ length: 6 }, (_, index) =>
      utterance(`c-${index}`, index + 1, `Reply ${index}`),
    );
    const current = group({
      utterances: [
        utterance("q", 0, "Question?", { author: { kind: "person" } as Utterance["author"] }),
        ...shown,
      ],
      calls: [
        ...shown.map((item) => call(item.id, "published")),
        call("c-pass", "passed"),
        call("c-old", "discarded"),
      ],
    });
    expect(roundUsageText(round(), current)).toBe(
      "This round: 6 replies · 1 passed · 1 discarded · 1,200 tokens · cost unknown",
    );
    expect(roundUsageText(round(), group({ utterances: [utterance("c-1", 1, "Only one")] }))).toBe(
      "This round: 1 reply · 1,200 tokens · cost unknown",
    );
  });

  it("lists proposals apart from the tools a voice used", () => {
    expect(splitToolsUsed(["web_search friday", "Proposed: Send email"])).toEqual({
      used: ["web_search friday"],
      proposed: ["Send email"],
    });
  });

  it("reads Markdown as plain words for previews and quotes", () => {
    expect(
      markdownPlainText("## Plan\n\n**4 weeks**, then\n\n| a | b |\n|---|---|\n| 1 | 2 |"),
    ).toBe("Plan 4 weeks, then a b 1 2");
  });
});

describe("GroupPane", () => {
  const frames: FrameRequestCallback[] = [];
  beforeEach(() => {
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    Object.assign(window, {
      openbot: {
        ...(window as unknown as { openbot?: object }).openbot,
        groups: {
          preview: vi.fn(async () => null),
          checkActions: vi.fn(async () => ({})),
        },
      },
    });
  });
  afterEach(() => {
    frames.length = 0;
    vi.restoreAllMocks();
  });
  const flushFrames = () => {
    for (const callback of frames.splice(0)) callback(0);
  };

  function renderPane(initial: Group) {
    const [current, setCurrent] = createSignal(initial);
    render(() => (
      <GroupPane
        groupId="g-1"
        group={current()}
        error={null}
        agents={[]}
        modelOptions={[]}
        reviewParticipationId={null}
        leftSidebarCollapsed={false}
        onToggleLeftSidebar={() => undefined}
        onReview={() => undefined}
        onGroupChanged={() => undefined}
        onRename={async () => undefined}
        onDelete={async () => undefined}
        onInvite={async () => ({ groupId: "g-1", participationId: "p-1" }) as never}
      />
    ));
    const body = document.querySelector(".group-body") as HTMLDivElement;
    let height = 1_000;
    Object.defineProperty(body, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(body, "clientHeight", { configurable: true, get: () => 400 });
    return {
      body,
      setCurrent,
      grow: (next: number) => {
        height = next;
      },
    };
  }

  it("renders a voice's Markdown like an agent reply and the person's message as written", () => {
    renderPane(
      group({
        utterances: [
          utterance("q", 1, "**as is**", { author: { kind: "person" } as Utterance["author"] }),
          utterance(
            "c-1",
            2,
            "## Plan\n\n**4 weeks** for the pilot\n\n| Week | Goal |\n|---|---|\n| 1 | Setup |",
            {
              toolsUsed: ["web_search friday", "Proposed: Send email"],
            },
          ),
        ],
      }),
    );
    const conversation = screen.getByRole("region", { name: "Group conversation" });
    expect(within(conversation).getByRole("heading", { name: "Plan" })).toBeInTheDocument();
    expect(within(conversation).getByText("4 weeks").tagName).toBe("STRONG");
    expect(within(conversation).getByRole("table")).toBeInTheDocument();
    expect(within(conversation).getByText("**as is**")).toBeInTheDocument();
    expect(within(conversation).getByText("Used: web_search friday")).toBeInTheDocument();
    expect(within(conversation).getByText("Proposed: Send email")).toBeInTheDocument();
  });

  it("opens at the latest message, follows new ones at the bottom and stays put when scrolled up", async () => {
    const first = group({ utterances: [utterance("c-1", 1, "One")] });
    const { body, setCurrent, grow } = renderPane(first);
    flushFrames();
    expect(body.scrollTop).toBe(1_000);

    grow(1_400);
    setCurrent({
      ...first,
      revision: 2,
      utterances: [...first.utterances, utterance("c-2", 2, "Two")],
    });
    await waitFor(() => expect(frames.length).toBeGreaterThan(0));
    flushFrames();
    expect(body.scrollTop).toBe(1_400);

    // The person scrolls up to read: a new message does not move the stream.
    body.scrollTop = 200;
    body.dispatchEvent(new Event("scroll"));
    grow(1_800);
    setCurrent({
      ...first,
      revision: 3,
      utterances: [...first.utterances, utterance("c-2", 2, "Two"), utterance("c-3", 3, "Three")],
    });
    flushFrames();
    expect(body.scrollTop).toBe(200);
  });
});
