import { fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Call,
  Excerpt,
  Group,
  GroupPreviewParticipant,
  OriginState,
  Participation,
  Round,
  Utterance,
} from "../../../shared/groups";
import { GroupPane, roundUsageText, splitToolsUsed } from "./GroupPane";
import { markdownPlainText } from "./MessageMarkdown";

const AT = "2026-12-19T12:00:00.000Z";

function participation(id: string, name: string): Participation {
  return {
    id,
    origin: { kind: "agent", id },
    botId: id,
    inviteKey: id,
    identity: {
      name,
      label: name,
      byline: null,
      mark: "agent",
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

  function renderPane(initial: Group, reviewed: string | null = null) {
    const [reviewParticipationId, setReview] = createSignal(reviewed);
    const onGroupChanged = vi.fn();
    const [current, setCurrent] = createSignal(initial);
    const [originsVersion, setOriginsVersion] = createSignal(0);
    render(() => (
      <GroupPane
        groupId="g-1"
        group={current()}
        error={null}
        agents={[]}
        threads={[]}
        originsVersion={originsVersion()}
        modelOptions={[]}
        reviewParticipationId={reviewParticipationId()}
        leftSidebarCollapsed={false}
        onToggleLeftSidebar={() => undefined}
        onReview={setReview}
        onGroupChanged={onGroupChanged}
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
      onGroupChanged,
      setCurrent,
      setOriginsVersion,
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

  it("says a thread is still working, then that it was deleted, keeping what it shared", async () => {
    const thread = participation("p-1", "Agenda");
    thread.origin = { kind: "conversation", id: "t-1" };
    thread.identity = { ...thread.identity, mark: "thread", byline: "Bia" };
    thread.excerptId = "e-1";
    const excerpt: Excerpt = {
      id: "e-1",
      participationId: "p-1",
      version: 1,
      prev: null,
      source: { origin: thread.origin, threadId: null, cutoffTurnId: "t1" },
      fingerprint: "t1",
      originState: "working",
      selection: { exchanges: 1, includeQuestion: true },
      availableExchanges: 1,
      entries: [{ id: "a", turnId: "t1", author: "reply", text: "Free on Friday.", createdAt: AT }],
      text: "Agenda: Free on Friday.",
      createdAt: AT,
    };
    const entry = (originState: OriginState | null, reason: string | null) =>
      ({
        participationId: "p-1",
        origin: thread.origin,
        botId: "t-1",
        originState,
        identity: thread.identity,
        excerpt,
        hasNews: false,
        revokedUrls: [],
        sees: { members: ["Agenda"], groupHistory: 0, sharedExcerpts: [] },
        provider: "codex",
        model: "gpt-5.6-luna",
        modelOverridden: false,
        available: reason === null,
        unavailableReason: reason,
      }) satisfies GroupPreviewParticipant;
    const answers = [
      entry(null, "Agents are still loading."),
      entry("working", null),
      entry("gone", "This thread was deleted."),
    ];
    const preview = vi.mocked(window.openbot.groups.preview);
    preview.mockImplementation(async () => ({
      groupId: "g-1",
      revision: 1,
      participants: [answers.shift() as GroupPreviewParticipant],
    }));
    const { setOriginsVersion } = renderPane(
      group({ participations: [thread], excerpts: [excerpt], rounds: [] }),
      "p-1",
    );
    const setup = await screen.findByRole("region", { name: "Before you start" });
    expect(within(setup).getByText("Agents are still loading.")).toBeInTheDocument();
    expect(screen.queryByText(/deleted/)).toBeNull();
    expect(screen.getByRole("button", { name: "Start" })).toBeDisabled();

    // The group did not change: its revision is the same, only an origin did.
    setOriginsVersion(1);
    expect(await screen.findByText(/start now with what is shared above, or wait/)).toBeVisible();
    expect(screen.getByText("Thread · Bia · Still working")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();

    setOriginsVersion(2);
    expect(await screen.findByText(/This thread was deleted. What it shared stays/)).toBeVisible();
    expect(screen.getByText("Unavailable as a voice: This thread was deleted.")).toBeVisible();
    expect(screen.getAllByText("Free on Friday.").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Exchanges shared")).toBeDisabled();
  });

  it("shows what a research shares, what lost its source and what was left out", async () => {
    const PAGE = "https://a.example/prices";
    const research = participation("p-1", "Bia");
    research.origin = { kind: "research", id: "run-1" };
    research.identity = {
      ...research.identity,
      label: "Bia · Research: Support capacity",
      byline: "Asked by Caio · run by Bia",
    };
    research.excerptId = "e-1";
    const entry = { turnId: null, createdAt: AT };
    const excerpt: Excerpt = {
      id: "e-1",
      participationId: "p-1",
      version: 1,
      prev: null,
      source: { origin: research.origin, threadId: null, cutoffTurnId: null, askedBy: "caio" },
      fingerprint: "completed:1",
      originState: "completed",
      selection: { exchanges: 1, includeQuestion: true },
      availableExchanges: 0,
      entries: [
        { ...entry, id: "f", author: "finding", text: "40 per week", sourceUrls: [PAGE] },
        { ...entry, id: "g", author: "gap", text: "No data for July" },
      ],
      leftOut: 3,
      text: "",
      createdAt: AT,
    };
    vi.mocked(window.openbot.groups.preview).mockImplementation(async () => ({
      groupId: "g-1",
      revision: 1,
      participants: [
        {
          participationId: "p-1",
          origin: research.origin,
          botId: "bia",
          originState: "gone",
          identity: research.identity,
          excerpt,
          hasNews: false,
          revokedUrls: [PAGE],
          sees: { members: [research.identity.label], groupHistory: 0, sharedExcerpts: [] },
          provider: "codex",
          model: "gpt-5.6-luna",
          modelOverridden: false,
          available: true,
          unavailableReason: null,
        },
      ],
    }));
    renderPane(group({ participations: [research], excerpts: [excerpt], rounds: [] }), "p-1");
    expect(screen.getByText("Research · Asked by Caio · run by Bia")).toBeInTheDocument();
    const review = screen.getByRole("region", { name: "Participant review" });
    expect(await within(review).findByText("Source revoked, not supported")).toBeInTheDocument();
    expect(within(review).getByText("Finding")).toBeInTheDocument();
    expect(within(review).getByText("Not settled")).toBeInTheDocument();
    expect(within(review).getByText("3 more items left out.")).toBeInTheDocument();
    expect(within(review).queryByLabelText("Exchanges shared")).toBeNull();
    expect(
      within(review).getByText(/This research is no longer in the history. What it shared stays/),
    ).toBeInTheDocument();
    const setup = screen.getByRole("region", { name: "Before you start" });
    expect(within(setup).getByText("Source revoked, not supported")).toBeInTheDocument();
    expect(within(setup).getByText("Result of the research.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start" })).toBeEnabled();
  });

  /** Bia's conversation in the group, with news, after a round whose one message used v1. */
  function newsFixture() {
    const bia = participation("p-1", "Bia");
    bia.origin = { kind: "conversation", id: "bia" };
    bia.identity = { ...bia.identity, label: "Bia · conversation" };
    bia.excerptId = "e-1";
    const shared = (id: string, participationId: string, text: string | null): Excerpt => ({
      id,
      participationId,
      version: 1,
      prev: null,
      source: { origin: bia.origin, threadId: null, cutoffTurnId: "t1" },
      fingerprint: "t1",
      originState: "completed",
      selection: { exchanges: 1, includeQuestion: true },
      availableExchanges: 1,
      entries: text ? [{ id, turnId: "t1", author: "reply", text, createdAt: AT }] : [],
      text: text ?? "",
      createdAt: AT,
    });
    const excerpt = shared("e-1", "p-1", "Four weeks.");
    vi.mocked(window.openbot.groups.preview).mockImplementation(async () => ({
      groupId: "g-1",
      revision: 1,
      participants: [
        {
          participationId: "p-1",
          origin: bia.origin,
          botId: "bia",
          originState: "completed",
          identity: bia.identity,
          excerpt,
          hasNews: true,
          revokedUrls: [],
          sees: { members: ["Bia · conversation"], groupHistory: 0, sharedExcerpts: [] },
          provider: "codex",
          model: "gpt-5.6-luna",
          modelOverridden: false,
          available: true,
          unavailableReason: null,
        },
      ],
    }));
    const reviewed = (fingerprint: string, text: string) => ({
      status: "ready" as const,
      digest: `seen-${fingerprint}`,
      excerpt: { ...shared("new", "p-1", text), fingerprint },
    });
    const current = group({
      participations: [bia, participation("p-2", "Caio")],
      excerpts: [excerpt, shared("e-2", "p-2", null)],
      utterances: [utterance("c-1", 1, "I said four.", { excerptIds: ["e-1", "e-2", "e-gone"] })],
    });
    return { current, reviewed };
  }

  it("tells about a new result over the conversation, reviews it beside the current one and takes it", async () => {
    const { current, reviewed } = newsFixture();
    const reviewOrigin = vi.fn(async () => reviewed("t2", "Six weeks."));
    const acceptOrigin = vi
      .fn()
      .mockResolvedValueOnce({ status: "changed", review: reviewed("t3", "Seven weeks.") })
      .mockResolvedValueOnce({ status: "accepted", group: current });
    Object.assign(window.openbot.groups, { reviewOrigin, acceptOrigin });
    const { onGroupChanged } = renderPane(current);
    // The participants are folded: the notice is over the conversation.
    const notice = await screen.findByRole("list", { name: "New results" });
    const button = within(notice).getByRole("button", {
      name: "There's a new result from Bia · conversation · Review",
    });
    await fireEvent.click(button);
    expect(reviewOrigin).toHaveBeenCalledWith("g-1", "p-1");
    const offer = await screen.findByRole("region", { name: "New result" });
    expect(within(offer).getByText("Six weeks.")).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "Shared excerpt" })).getByText("Four weeks."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "New results" })).toBeNull();

    await fireEvent.click(within(offer).getByRole("button", { name: "Use this result" }));
    expect(acceptOrigin).toHaveBeenLastCalledWith("g-1", "p-1", "seen-t2");
    expect(await screen.findByText("Seven weeks.")).toBeInTheDocument();
    expect(screen.getByText(/It changed while you were reviewing/)).toBeInTheDocument();
    expect(onGroupChanged).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Use this result" })).toBeEnabled(),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Use this result" }));
    expect(acceptOrigin).toHaveBeenLastCalledWith("g-1", "p-1", "seen-t3");
    await waitFor(() => expect(onGroupChanged).toHaveBeenCalledWith(current));
    expect(screen.queryByRole("region", { name: "New result" })).toBeNull();
  });

  it("shows the new result again when the exchanges shared change under review", async () => {
    const { current, reviewed } = newsFixture();
    const reviewOrigin = vi
      .fn()
      .mockResolvedValueOnce(reviewed("t2", "Six weeks."))
      .mockResolvedValueOnce(reviewed("t2-wider", "Five weeks, then six."));
    const acceptOrigin = vi.fn(async () => ({ status: "accepted", group: current }));
    const setExcerpt = vi.fn(async () => current);
    Object.assign(window.openbot.groups, { reviewOrigin, acceptOrigin, setExcerpt });
    renderPane(current);
    const notice = await screen.findByRole("list", { name: "New results" });
    await fireEvent.click(within(notice).getByRole("button"));
    await screen.findByText("Six weeks.");
    await fireEvent.click(screen.getByRole("checkbox", { name: "Include the question" }));
    expect(await screen.findByText("Five weeks, then six.")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Use this result" })).toBeEnabled(),
    );
    await fireEvent.click(screen.getByRole("button", { name: "Use this result" }));
    expect(acceptOrigin).toHaveBeenCalledWith("g-1", "p-1", "seen-t2-wider");
  });

  it("keeps the notice after Not now, and says when there was nothing to use", async () => {
    const { current, reviewed } = newsFixture();
    const reviewOrigin = vi
      .fn()
      .mockResolvedValueOnce(reviewed("t2", "Six weeks."))
      .mockResolvedValueOnce({ status: "nothing-new" });
    Object.assign(window.openbot.groups, { reviewOrigin, acceptOrigin: vi.fn() });
    renderPane(current);
    const open = async () => {
      const notice = await screen.findByRole("list", { name: "New results" });
      await fireEvent.click(within(notice).getByRole("button"));
      return screen.findByRole("region", { name: "New result" });
    };
    const offer = await open();
    await waitFor(() =>
      expect(within(offer).getByRole("button", { name: "Not now" })).toBeEnabled(),
    );
    await fireEvent.click(within(offer).getByRole("button", { name: "Not now" }));
    expect(window.openbot.groups.acceptOrigin).not.toHaveBeenCalled();
    expect(within(await open()).getByText(/There is nothing new to use/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Use this result" })).toBeNull();
  });

  it("shows which version each message used, leaving out empty excerpts", async () => {
    const { current } = newsFixture();
    renderPane(current);
    expect(screen.getByText("Excerpts: Bia · conversation v1")).toBeInTheDocument();
  });
});
