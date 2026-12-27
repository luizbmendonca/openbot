import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { Portal } from "solid-js/web";
import {
  EXCERPT_MAX_EXCHANGES,
  type Excerpt,
  type ExcerptEntry,
  excerptStatusLine,
  GROUP_VOICE_UNAVAILABLE_REASON,
  type Group,
  type GroupPreview,
  type GroupPreviewParticipant,
  type InviteResult,
  isVoiceProviderAvailable,
  leftOutLine,
  memberLabel,
  NO_RESPONSE_LABEL,
  type OriginKind,
  type OriginRef,
  type OriginReview,
  originLabel,
  type Participation,
  type PendingAction,
  type ReviewedExcerpt,
  type Round,
  revokedLine,
  speakerLabel,
  type Utterance,
} from "../../../shared/groups";
import type { AgentModelId, AgentModelOption } from "../../../shared/ipc";
import { AGENT_PROVIDERS, providerOfModel } from "../../../shared/providers";
import { accentForAvatarColor, type BotMessage, type BotProfile, formatTime } from "../data";
import { AgentAvatar } from "./AgentAvatar";
import { ComposerEditor } from "./ComposerEditor";
import { GroupActionCard } from "./GroupActionCard";
import { MessageList, safeBrowserUrl } from "./MessageList";
import { MessageMarkdown, markdownPlainText } from "./MessageMarkdown";
import { GroupMark, groupStateLabel, SidebarToggleIcon, ThreadMark } from "./Sidebar";

interface GroupPaneProps {
  groupId: string;
  group: Group | null;
  error: string | null;
  /** Agents only: each can join as itself or with its conversation. */
  agents: BotProfile[];
  /** Standalone threads, which join with their conversation. */
  threads: BotProfile[];
  /** Changes when a participant's origin does: the preview is read again. */
  originsVersion: number;
  modelOptions: AgentModelOption[];
  reviewParticipationId: string | null;
  leftSidebarCollapsed: boolean;
  onToggleLeftSidebar: () => void;
  onReview: (participationId: string | null) => void;
  onGroupChanged: (group: Group) => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onInvite: (origin: OriginRef) => Promise<InviteResult>;
  onOpenLink?: (url: string) => void;
}

/** "Research", "Workflow step", "Agent", "Conversation", "Thread", or "Thread · Bia" when it follows an agent. */
function kindLabel(participation: Pick<Participation, "origin" | "identity">): string {
  const { mark, byline } = participation.identity;
  const { kind } = participation.origin;
  if (kind === "research") return "Research";
  if (kind === "step") return "Workflow step";
  if (mark === "thread") return byline ? `Thread · ${byline}` : "Thread";
  return kind === "conversation" ? "Conversation" : "Agent";
}

/** A research or a step attempt: its label, not its executor's name, tells it apart. */
function isWork(participation: Pick<Participation, "origin">): boolean {
  return participation.origin.kind === "research" || participation.origin.kind === "step";
}

/** Like the Threads list: a thread's own mark, or the avatar of the agent it follows. */
function ParticipantAvatar(props: { participation: Pick<Participation, "origin" | "identity"> }) {
  const identity = () => props.participation.identity;
  return (
    <Show
      // A research's byline tells who asked and who ran it, not an agent its thread follows.
      when={identity().mark === "thread" && (isWork(props.participation) || !identity().byline)}
      fallback={<AgentAvatar shape={identity().avatarShape} color={identity().avatarColor} />}
    >
      <ThreadMark />
    </Show>
  );
}

function originGoneText(participation: Pick<Participation, "origin" | "identity">): string {
  const { kind } = participation.origin;
  if (kind === "research") return "This research is no longer in the history.";
  if (kind === "step") return "This step attempt is no longer in the history.";
  return participation.identity.mark === "thread"
    ? "This thread was deleted."
    : "This agent was deleted.";
}

const ENTRY_LABELS: Partial<Record<ExcerptEntry["author"], string>> = {
  question: "Question",
  finding: "Finding",
  contradiction: "Contradiction",
  page: "Page",
};

/** Who or what an entry comes from: "Question", "Finding", "Bia". */
function entryLabel(entry: ExcerptEntry, source: Pick<Participation, "origin" | "identity">) {
  if (entry.author === "gap") return source.origin.kind === "step" ? "Reason" : "Not settled";
  return ENTRY_LABELS[entry.author] ?? source.identity.name;
}

/** Why an excerpt has nothing in it. */
function emptyExcerptText(excerpt: ReviewedExcerpt): string {
  const { kind } = excerpt.source.origin;
  if (kind === "conversation" || kind === "agent") {
    return "No finished reply yet: nothing from this conversation is shared. A reply still being written never is.";
  }
  return kind === "research" ? "Nothing it found is shared." : "It has no result to share.";
}

/** "Bia · conversation v2, Agenda v1": what an utterance was produced with, empty ones left out. */
export function excerptVersions(
  group: Pick<Group, "excerpts" | "participations">,
  utterance: Pick<Utterance, "excerptIds">,
): string {
  return utterance.excerptIds
    .flatMap((id) => {
      const excerpt = group.excerpts.find((item) => item.id === id);
      const source = group.participations.find((item) => item.id === excerpt?.participationId);
      return excerpt && source && excerpt.entries.length > 0
        ? [`${memberLabel(source)} v${excerpt.version}`]
        : [];
    })
    .join(", ");
}

function readyReview(review: OriginReview) {
  return review.status === "ready" ? review : undefined;
}

/** The round still open (running or paused), if any. */
function openRoundOf(group: Group | null): Round | null {
  const round = group?.rounds.at(-1);
  return round && (round.state === "running" || round.state === "paused") ? round : null;
}

/**
 * "This round: 6 replies · 1 passed · 1 discarded · 2,560 tokens · cost unknown". Replies are the
 * ones shown in the conversation; the other turns are counted apart, and a zero is left out.
 */
export function roundUsageText(
  round: Round,
  group?: Pick<Group, "utterances" | "calls"> | null,
): string {
  const usage = round.usage;
  const parts: string[] = [];
  if (group) {
    const replies = group.utterances.filter(
      (item) =>
        item.roundId === round.id &&
        item.author.kind === "participant" &&
        item.state === "published",
    ).length;
    const calls = group.calls.filter((call) => call.roundId === round.id);
    const count = (state: (typeof calls)[number]["state"]) =>
      calls.filter((call) => call.state === state).length;
    const counted: Array<[number, string]> = [
      [replies, replies === 1 ? "reply" : "replies"],
      [count("passed"), "passed"],
      [count("discarded"), "discarded"],
      [count("failed"), "didn't respond"],
      [count("skipped"), "skipped"],
    ];
    for (const [value, label] of counted) if (value > 0) parts.push(`${value} ${label}`);
  } else if (usage.utterances > 0) {
    parts.push(`${usage.utterances} ${usage.utterances === 1 ? "turn" : "turns"}`);
  }
  const tokens = (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0);
  if (usage.inputTokens === null && usage.outputTokens === null) parts.push("tokens unknown");
  else {
    const unknown = usage.unreportedCalls > 0 ? ` (${usage.unreportedCalls} not reported)` : "";
    parts.push(`${tokens.toLocaleString("en-US")} tokens${unknown}`);
  }
  parts.push(usage.costUsd === null ? "cost unknown" : `$${usage.costUsd.toFixed(2)}`);
  return `This round: ${parts.join(" · ")}`;
}

/** A quoted message on one line (a voice's without Markdown marks), cut at 90 characters. */
function plainQuote(utterance: Utterance): string {
  const plain =
    utterance.author.kind === "person"
      ? utterance.text.replace(/\s+/g, " ").trim()
      : markdownPlainText(utterance.text);
  return plain.length > 90 ? `${plain.slice(0, 90)}…` : plain;
}

const PROPOSED_PREFIX = "Proposed: ";

/** Proposals listed apart from the tools a voice used: "Proposed: Send email". */
export function splitToolsUsed(toolsUsed: string[]): { used: string[]; proposed: string[] } {
  return {
    used: toolsUsed.filter((tool) => !tool.startsWith(PROPOSED_PREFIX)),
    proposed: toolsUsed
      .filter((tool) => tool.startsWith(PROPOSED_PREFIX))
      .map((tool) => tool.slice(PROPOSED_PREFIX.length)),
  };
}

/** "Didn't respond: took too long", with the reason when there is one. */
export function noResponseText(error: string | null): string {
  const reason = error?.trim().replace(/\.$/, "");
  if (!reason) return NO_RESPONSE_LABEL;
  // "The provider could not answer" reads as "Didn't respond: the provider could not answer".
  const lowered = /^(The|This|A|An) /.test(reason)
    ? `${reason[0]?.toLowerCase()}${reason.slice(1)}`
    : reason;
  return `${NO_RESPONSE_LABEL}: ${lowered}`;
}

/** A group's messages for the shared message list, in sequence order. */
function groupMessages(group: Group): BotMessage[] {
  return [...group.utterances]
    .filter((item) => item.state !== "discarded")
    .sort((left, right) => left.seq - right.seq)
    .map((item) => ({
      id: item.id,
      author: item.author.kind === "person" ? "you" : "bot",
      body: item.state === "no-response" ? noResponseText(item.error) : item.text,
      time: formatTime(item.createdAt),
      // Bastion's own notices (why a round could not open) read as notes, not as a speaker.
      kind: item.author.kind === "system" ? "notice" : "text",
      ...(item.state === "no-response" ? { itemType: "notice" } : {}),
    }));
}

/** Participations as mention candidates: by participation id, never by agent. */
function mentionCandidates(group: Group | null, agents: BotProfile[]): BotProfile[] {
  return (group?.participations ?? [])
    .filter((item) => item.removedAt === null)
    .map((item) => {
      const agent = agents.find((candidate) => candidate.id === item.botId);
      return {
        ...(agent ?? ({} as BotProfile)),
        id: item.id,
        name: memberLabel(item),
        role: item.identity.role,
        avatarShape: item.identity.avatarShape,
        avatarColor: item.identity.avatarColor,
        accent: accentForAvatarColor(item.identity.avatarColor),
        setup: null,
        kind: undefined,
      };
    });
}

function modelName(model: AgentModelId, options: AgentModelOption[]): string {
  return options.find((option) => option.id === model)?.name ?? model;
}

function providerName(model: AgentModelId): string {
  return AGENT_PROVIDERS[providerOfModel(model)].label;
}

/** A group: its participants, the review of what each brings, and the preview before Start. */
export function GroupPane(props: GroupPaneProps) {
  const [renaming, setRenaming] = createSignal(false);
  const [titleDraft, setTitleDraft] = createSignal("");
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [preview, setPreview] = createSignal<GroupPreview | null>(null);
  const [addChoice, setAddChoice] = createSignal("");
  const [draft, setDraft] = createSignal("");
  /** A new result under review, beside what the group has. */
  const [offer, setOffer] = createSignal<{
    participationId: string;
    review: OriginReview;
    /** The origin moved on while the person was reviewing. */
    changed: boolean;
  } | null>(null);
  const api = () => window.openbot.groups;

  const round = createMemo(() => openRoundOf(props.group));
  /**
   * The participants and the preview: open before the first round, then folded away so the
   * conversation stays in view (the person can unfold them). null follows that default.
   */
  const [setupOpen, setSetupOpen] = createSignal<boolean | null>(null);
  createEffect(
    on(
      () => props.groupId,
      () => {
        setSetupOpen(null);
        setOffer(null);
      },
    ),
  );
  const lastRound = createMemo(() => props.group?.rounds.at(-1) ?? null);
  // An unchanged message keeps its object, so the list keeps its row (and its open cards).
  let shownMessages = new Map<string, { key: string; message: BotMessage }>();
  const messages = createMemo(() => {
    const next = new Map<string, { key: string; message: BotMessage }>();
    const list = (props.group ? groupMessages(props.group) : []).map((message) => {
      const key = JSON.stringify(message);
      const previous = shownMessages.get(message.id);
      const kept = previous?.key === key ? previous.message : message;
      next.set(message.id, { key, message: kept });
      return kept;
    });
    shownMessages = next;
    return list;
  });
  const candidates = createMemo(() => mentionCandidates(props.group, props.agents));
  const canStart = createMemo(
    () => !round() && Boolean(preview()?.participants.some((entry) => entry.available)),
  );
  /** Who is answering now, if anyone. */
  const speaking = createMemo(() => {
    const current = round();
    const call = current?.callId
      ? props.group?.calls.find((item) => item.id === current.callId)
      : undefined;
    return call
      ? props.group?.participations.find((item) => item.id === call.participationId)
      : undefined;
  });

  const active = createMemo(
    () => props.group?.participations.filter((item) => item.removedAt === null) ?? [],
  );
  const hadRounds = createMemo(() => (props.group?.rounds.length ?? 0) > 0);
  const setupShown = createMemo(
    () => setupOpen() ?? (!hadRounds() || Boolean(props.reviewParticipationId)),
  );
  /** Why each open proposal can't be confirmed now; read from main on every group change. */
  const [blocked, setBlocked] = createSignal<Record<string, string | null>>({});
  /** Proposals whose message is not shown (it failed or was withdrawn): listed after the stream. */
  const looseActions = createMemo(() => {
    const shown = new Set(messages().map((message) => message.id));
    return (props.group?.actions ?? []).filter((action) => !shown.has(action.callId ?? ""));
  });
  const reviewed = createMemo(() =>
    active().find((item) => item.id === props.reviewParticipationId),
  );
  const voiceModels = createMemo(() =>
    props.modelOptions.filter((option) => isVoiceProviderAvailable(providerOfModel(option.id))),
  );

  // The preview is built in main from the stored group: it reads nothing and calls no model.
  let previewRequest = 0;
  createEffect(
    on(
      () => `${props.groupId}:${props.group?.revision ?? ""}:${props.originsVersion}`,
      () => {
        const groupId = props.groupId;
        // Only the last answer counts: an earlier one may tell how an origin stood before.
        previewRequest += 1;
        const request = previewRequest;
        if (props.group?.revision === undefined) {
          setPreview(null);
          return;
        }
        void Promise.resolve()
          .then(() => window.openbot.groups.preview(groupId))
          .then((next) => {
            if (previewRequest === request) setPreview(next);
          })
          .catch(() => {
            if (previewRequest === request) setPreview(null);
          });
      },
    ),
  );

  createEffect(
    on(
      () => `${props.groupId}:${props.group?.revision ?? ""}`,
      () => {
        const groupId = props.groupId;
        if (!props.group?.actions.some((action) => action.state === "proposed")) {
          setBlocked({});
          return;
        }
        void Promise.resolve()
          .then(() => api().checkActions(groupId))
          .then((next) => {
            if (props.groupId === groupId) setBlocked(next ?? {});
          })
          .catch(() => setBlocked({}));
      },
    ),
  );

  /**
   * Like an agent's conversation: the group opens at its latest message and follows new ones while
   * the person is at the bottom; once they scroll up, nothing moves under them.
   */
  let body: HTMLDivElement | undefined;
  let stickToLatest = true;
  const scrollToLatest = () => {
    requestAnimationFrame(() => {
      if (body && stickToLatest) body.scrollTop = body.scrollHeight;
    });
  };
  createEffect(
    on(
      () => props.groupId,
      () => {
        stickToLatest = true;
      },
    ),
  );
  createEffect(
    on(
      () =>
        `${props.groupId}:${messages().length}:${props.group?.revision ?? ""}:${speaking()?.id ?? ""}`,
      () => {
        if (messages().length > 0) scrollToLatest();
      },
    ),
  );

  function actionById(actionId: string): PendingAction | undefined {
    return props.group?.actions.find((action) => action.id === actionId);
  }

  /** A card that follows its action by id: a group change updates it in place. */
  function actionCard(actionId: string) {
    return (
      <Show when={actionById(actionId)}>
        {(action) => (
          <GroupActionCard
            action={action()}
            groupTitle={props.group?.title ?? ""}
            blockedReason={blocked()[actionId] ?? null}
            onDecide={async (decision) => {
              props.onGroupChanged(
                await api().decideAction({ groupId: props.groupId, actionId, decision }),
              );
            }}
          />
        )}
      </Show>
    );
  }

  function actionIdsOf(messageId: string): string[] {
    return (props.group?.actions ?? [])
      .filter((action) => action.callId === messageId)
      .map((action) => action.id);
  }

  /** The cards a message proposed, below it. Reads the group only inside JSX (stays reactive). */
  function footerOf(message: BotMessage) {
    return (
      <Show when={actionIdsOf(message.id).length > 0}>
        <div class="group-action-list">
          <For each={actionIdsOf(message.id)}>{(actionId) => actionCard(actionId)}</For>
        </div>
      </Show>
    );
  }

  async function run(action: () => Promise<void>) {
    if (busy()) return;
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  function control(action: () => Promise<Group>) {
    void run(async () => props.onGroupChanged(await action()));
  }

  function start() {
    // The conversation takes the space: the participants, the review and the preview fold away.
    setSetupOpen(null);
    if (props.reviewParticipationId) closeReview();
    control(() => api().start({ groupId: props.groupId, startKey: crypto.randomUUID() }));
  }

  function send() {
    const text = draft().trim();
    if (!text) return;
    void run(async () => {
      props.onGroupChanged(
        await api().say({ groupId: props.groupId, text, clientId: crypto.randomUUID() }),
      );
      setDraft("");
    });
  }

  function utteranceOf(messageId: string): Utterance | undefined {
    return props.group?.utterances.find((item) => item.id === messageId);
  }

  function speakerOf(message: BotMessage) {
    const utterance = utteranceOf(message.id);
    if (utterance?.author.kind !== "participant") return null;
    const { participationId } = utterance.author;
    const participation = props.group?.participations.find((item) => item.id === participationId);
    const quoted = utterance.quoteUtteranceId ? utteranceOf(utterance.quoteUtteranceId) : undefined;
    const quotedName =
      quoted?.author.kind === "participant"
        ? quoted.author.name
        : quoted?.author.kind === "person"
          ? "You"
          : "";
    const failed = utterance.state === "no-response";
    const tools = splitToolsUsed(utterance.toolsUsed);
    const retryable = failed && round()?.failedCallId === utterance.id;
    return (
      <div class="group-speaker">
        <Show when={participation}>{(item) => <ParticipantAvatar participation={item()} />}</Show>
        <strong class="group-speaker-name">{speakerLabel(utterance.author, participation)}</strong>
        <Show when={quoted}>
          {(item) => (
            <span class="group-speaker-quote">
              Replying to {quotedName}: “{plainQuote(item())}”
            </span>
          )}
        </Show>
        <Show when={tools.used.length > 0}>
          <span class="group-speaker-tools">Used: {tools.used.join(", ")}</span>
        </Show>
        <Show when={tools.proposed.length > 0}>
          <span class="group-speaker-tools">Proposed: {tools.proposed.join(", ")}</span>
        </Show>
        <Show when={!failed && props.group && excerptVersions(props.group, utterance)}>
          {(versions) => <span class="group-speaker-tools">Excerpts: {versions()}</span>}
        </Show>
        <Show when={retryable}>
          <span class="group-speaker-actions">
            <button
              type="button"
              disabled={busy()}
              onClick={() => control(() => api().retry(props.groupId, utterance.id))}
            >
              Retry
            </button>
            <button
              type="button"
              disabled={busy()}
              onClick={() => control(() => api().skip(props.groupId))}
            >
              Skip
            </button>
          </span>
        </Show>
      </div>
    );
  }

  function startRename() {
    setTitleDraft(props.group?.title ?? "");
    setRenaming(true);
  }

  function addParticipant() {
    const [kind, id] = addChoice().split("|") as [OriginKind, string];
    if (!id) return;
    void run(async () => {
      const result = await props.onInvite({ kind, id });
      setAddChoice("");
      props.onReview(result.participationId);
    });
  }

  function previewOf(participationId: string) {
    return preview()?.participants.find((entry) => entry.participationId === participationId);
  }

  /** Participants whose origin finished something the group has not taken. */
  const withNews = createMemo(() => active().filter((item) => previewOf(item.id)?.hasNews));

  function newsButton(participation: Participation) {
    return (
      <button
        type="button"
        class="group-news"
        aria-label={`There's a new result from ${memberLabel(participation)} · Review`}
        disabled={busy()}
        onClick={() => reviewNews(participation.id)}
      >
        There's a new result · Review
      </button>
    );
  }

  function offerOf(participationId: string) {
    const current = offer();
    return current?.participationId === participationId ? current : undefined;
  }

  /** Reads what the origin has now and shows it below what the group has. Nothing is taken. */
  function reviewNews(participationId: string) {
    const { groupId } = props;
    void run(async () => {
      const review = await api().reviewOrigin(groupId, participationId);
      if (props.groupId !== groupId) return;
      setOffer({ participationId, review, changed: false });
      // Open while it is reviewed, then back to how it was; the review comes into view.
      if (!setupShown()) setSetupOpen(null);
      stickToLatest = false;
      props.onReview(participationId);
      requestAnimationFrame(() =>
        body?.querySelector(".group-review")?.scrollIntoView?.({ block: "start" }),
      );
    });
  }

  function acceptNews(participationId: string, digest: string) {
    const { groupId } = props;
    void run(async () => {
      const result = await api().acceptOrigin(groupId, participationId, digest);
      if (result.status === "accepted") {
        props.onGroupChanged(result.group);
        if (props.groupId === groupId) closeReview();
      } else if (props.groupId === groupId) {
        setOffer({ participationId, review: result.review, changed: true });
      }
    });
  }

  function closeReview() {
    setOffer(null);
    props.onReview(null);
  }

  function originStateOf(participationId: string) {
    return previewOf(participationId)?.originState;
  }

  /** A deleted origin keeps what it shared: it can't be picked again. */
  function selectionLocked(excerpt: Excerpt): boolean {
    return (
      busy() ||
      excerpt.availableExchanges === 0 ||
      originStateOf(excerpt.participationId) === "gone"
    );
  }

  function excerptOf(participation: Participation): Excerpt | null {
    return props.group?.excerpts.find((excerpt) => excerpt.id === participation.excerptId) ?? null;
  }

  function changeExcerpt(
    participation: Participation,
    exchanges: number,
    includeQuestion: boolean,
  ) {
    const { groupId } = props;
    void run(async () => {
      const selection = { exchanges, includeQuestion };
      props.onGroupChanged(await api().setExcerpt(groupId, participation.id, selection));
      // The new result under review follows the same selection: shown again as it would come.
      if (props.groupId !== groupId || !offerOf(participation.id)) return;
      const review = await api().reviewOrigin(groupId, participation.id);
      if (props.groupId === groupId && offerOf(participation.id)) {
        setOffer({ participationId: participation.id, review, changed: false });
      }
    });
  }

  function changeModel(participationId: string, model: AgentModelId | null) {
    void run(async () => {
      props.onGroupChanged(
        await window.openbot.groups.setParticipantModel(props.groupId, participationId, model),
      );
    });
  }

  function removeParticipant(participationId: string) {
    void run(async () => {
      props.onGroupChanged(
        await window.openbot.groups.removeParticipant(props.groupId, participationId),
      );
      if (props.reviewParticipationId === participationId) closeReview();
    });
  }

  return (
    <section class="conversation-panel group-pane" aria-label="Group">
      <header class="window-drag conversation-header">
        <Show when={props.leftSidebarCollapsed}>
          <button
            type="button"
            class="sidebar-icon-button sidebar-restore-button no-drag"
            aria-label="Show sidebar"
            aria-controls="bot-sidebar"
            aria-expanded="false"
            title="Show sidebar"
            onClick={props.onToggleLeftSidebar}
          >
            <SidebarToggleIcon />
          </button>
        </Show>
        <Show
          when={renaming()}
          fallback={
            <div class="conversation-title no-drag">
              <GroupMark />
              <h1>{props.group?.title ?? ""}</h1>
            </div>
          }
        >
          <form
            class="group-rename no-drag"
            onSubmit={(event) => {
              event.preventDefault();
              void run(async () => {
                await props.onRename(titleDraft());
                setRenaming(false);
              });
            }}
          >
            <input
              type="text"
              aria-label="Group title"
              value={titleDraft()}
              maxLength={120}
              onInput={(event) => setTitleDraft(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setRenaming(false);
              }}
            />
            <button type="submit" disabled={busy()}>
              Save
            </button>
          </form>
        </Show>
        <div class="conversation-header-actions no-drag">
          <Show when={props.group}>
            {(group) => (
              <span class="group-state">
                {groupStateLabel(group().state, group().rounds.length)}
              </span>
            )}
          </Show>
          <Show when={round()?.state === "running"}>
            <button
              type="button"
              class="group-header-button"
              disabled={busy()}
              onClick={() => control(() => api().pause(props.groupId))}
            >
              Pause
            </button>
          </Show>
          <Show when={round()?.state === "paused"}>
            <button
              type="button"
              class="group-header-button"
              disabled={busy()}
              onClick={() => control(() => api().resume(props.groupId))}
            >
              Resume
            </button>
          </Show>
          <button type="button" class="group-header-button" onClick={startRename}>
            Rename
          </button>
          <button
            type="button"
            class="group-header-button group-header-danger"
            onClick={() => setConfirmDelete(true)}
          >
            Delete group
          </button>
        </div>
      </header>

      <div
        class="group-body"
        ref={(element) => (body = element)}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToLatest = element.scrollHeight - element.scrollTop - element.clientHeight <= 80;
        }}
      >
        <Show when={props.error ?? actionError()}>
          {(message) => (
            <p class="group-error" role="alert">
              {message()}
            </p>
          )}
        </Show>

        <Show when={hadRounds()}>
          <div class="group-setup-bar">
            <button
              type="button"
              class="group-setup-toggle"
              aria-expanded={setupShown()}
              aria-controls={`group-setup-${props.groupId}`}
              onClick={() => setSetupOpen(!setupShown())}
            >
              {setupShown() ? "Hide participants" : `Participants (${active().length})`}
            </button>
            <Show when={!setupShown() && !round()}>
              <button
                type="button"
                class="group-start"
                disabled={!canStart() || busy()}
                title={
                  canStart()
                    ? "Start a round: each participant may speak, one at a time."
                    : "No participant can speak yet."
                }
                onClick={start}
              >
                Start
              </button>
            </Show>
          </div>
        </Show>

        <Show when={!setupShown() && withNews().length > 0}>
          <ul class="group-news-list" aria-label="New results">
            <For each={withNews()}>
              {(participation) => (
                <li>
                  <strong>{memberLabel(participation)}</strong>
                  {newsButton(participation)}
                </li>
              )}
            </For>
          </ul>
        </Show>

        <div class="group-setup" id={`group-setup-${props.groupId}`} hidden={!setupShown()}>
          <section class="group-section" aria-label="Participants">
            <h2>Participants</h2>
            <Show
              when={active().length > 0}
              fallback={
                <p class="group-empty">
                  No participants yet. Add agents, their conversations or threads to start talking
                  as a group.
                </p>
              }
            >
              <ul class="group-participants">
                <For each={active()}>
                  {(participation) => (
                    <li
                      class="group-participant"
                      classList={{
                        "group-participant-active":
                          props.reviewParticipationId === participation.id,
                      }}
                    >
                      <ParticipantAvatar participation={participation} />
                      <span class="group-participant-copy">
                        <strong>{memberLabel(participation)}</strong>
                        <small>
                          {kindLabel(participation)}
                          {participation.origin.kind === "research" && participation.identity.byline
                            ? ` · ${participation.identity.byline}`
                            : ""}
                          {originStateOf(participation.id) === "working" ? " · Still working" : ""}
                        </small>
                      </span>
                      <Show when={previewOf(participation.id)?.hasNews}>
                        {newsButton(participation)}
                      </Show>
                      <button
                        type="button"
                        aria-label={`Review ${memberLabel(participation)}`}
                        onClick={() => {
                          setOffer(null);
                          props.onReview(participation.id);
                        }}
                      >
                        Review
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${memberLabel(participation)}`}
                        disabled={busy()}
                        onClick={() => removeParticipant(participation.id)}
                      >
                        Remove
                      </button>
                    </li>
                  )}
                </For>
              </ul>
            </Show>
            <div class="group-add">
              <select
                aria-label="Add participant"
                value={addChoice()}
                onChange={(event) => setAddChoice(event.currentTarget.value)}
              >
                <option value="">Add participant…</option>
                <For each={props.agents}>
                  {(agent) => (
                    <>
                      <option value={`agent|${agent.id}`}>{agent.name}</option>
                      <option value={`conversation|${agent.id}`}>
                        {agent.name} · conversation
                      </option>
                    </>
                  )}
                </For>
                <Show when={props.threads.length > 0}>
                  <optgroup label="Threads">
                    <For each={props.threads}>
                      {(thread) => (
                        <option value={`conversation|${thread.id}`}>{thread.name}</option>
                      )}
                    </For>
                  </optgroup>
                </Show>
              </select>
              <button type="button" disabled={!addChoice() || busy()} onClick={addParticipant}>
                Add
              </button>
            </div>
          </section>

          <Show when={reviewed()}>
            {(participation) => (
              <section class="group-section group-review" aria-label="Participant review">
                <h2>Review {memberLabel(participation())}</h2>
                <Show
                  when={participation().origin.kind !== "agent"}
                  fallback={
                    <div class="group-identity">
                      <p>
                        <strong>{participation().identity.name}</strong>
                        <Show when={participation().identity.role}>
                          {(role) => <span> · {role()}</span>}
                        </Show>
                      </p>
                      <p class="group-muted">
                        Joins with its name, avatar, role, instructions and model. Its private
                        conversation is not shared.
                      </p>
                    </div>
                  }
                >
                  <Show when={originStateOf(participation().id) === "gone"}>
                    <p class="group-muted" role="note">
                      {originGoneText(participation())} What it shared stays here.
                    </p>
                  </Show>
                  <Show
                    when={excerptOf(participation())}
                    fallback={<p class="group-muted">No excerpt yet.</p>}
                  >
                    {(excerpt) => (
                      <div class="group-excerpt">
                        <div class="group-excerpt-controls">
                          <Show when={participation().origin.kind === "conversation"}>
                            <label>
                              <span>Exchanges</span>
                              <select
                                aria-label="Exchanges shared"
                                value={String(excerpt().selection.exchanges)}
                                disabled={selectionLocked(excerpt())}
                                onChange={(event) =>
                                  changeExcerpt(
                                    participation(),
                                    Number(event.currentTarget.value),
                                    excerpt().selection.includeQuestion,
                                  )
                                }
                              >
                                <For
                                  each={Array.from(
                                    {
                                      length: Math.max(
                                        1,
                                        Math.min(
                                          EXCERPT_MAX_EXCHANGES,
                                          excerpt().availableExchanges,
                                        ),
                                      ),
                                    },
                                    (_, index) => index + 1,
                                  )}
                                >
                                  {(count) => <option value={String(count)}>Last {count}</option>}
                                </For>
                              </select>
                            </label>
                            <label class="group-checkbox">
                              <input
                                type="checkbox"
                                checked={excerpt().selection.includeQuestion}
                                disabled={selectionLocked(excerpt())}
                                onChange={(event) =>
                                  changeExcerpt(
                                    participation(),
                                    excerpt().selection.exchanges,
                                    event.currentTarget.checked,
                                  )
                                }
                              />
                              <span>Include the question</span>
                            </label>
                          </Show>
                          <span class="group-muted">Version {excerpt().version}</span>
                        </div>
                        <ExcerptBody
                          label="Shared excerpt"
                          excerpt={excerpt()}
                          source={participation()}
                          revokedUrls={previewOf(participation().id)?.revokedUrls}
                          onOpenLink={props.onOpenLink}
                        />
                      </div>
                    )}
                  </Show>
                </Show>
                <Show
                  when={offerOf(participation().id)}
                  fallback={
                    <>
                      <Show when={previewOf(participation().id)?.hasNews}>
                        {newsButton(participation())}
                      </Show>
                      <button type="button" class="group-review-close" onClick={closeReview}>
                        Done
                      </button>
                    </>
                  }
                >
                  {(offer) => (
                    <section class="group-offer" aria-label="New result">
                      <h3>New result</h3>
                      <Show when={offer().changed}>
                        <p class="group-muted" role="status">
                          It changed while you were reviewing. Nothing was used yet; this is what it
                          has now.
                        </p>
                      </Show>
                      <Show
                        when={readyReview(offer().review)}
                        fallback={
                          <>
                            <p class="group-muted">
                              There is nothing new to use. The group keeps what it has.
                            </p>
                            <button type="button" class="group-review-close" onClick={closeReview}>
                              Done
                            </button>
                          </>
                        }
                      >
                        {(review) => (
                          <>
                            <ExcerptBody
                              label="New result to review"
                              excerpt={review().excerpt}
                              source={participation()}
                              onOpenLink={props.onOpenLink}
                            />
                            <div class="group-offer-actions">
                              <button
                                type="button"
                                class="group-start"
                                disabled={busy()}
                                onClick={() => acceptNews(participation().id, review().digest)}
                              >
                                Use this result
                              </button>
                              <button
                                type="button"
                                class="group-review-close"
                                disabled={busy()}
                                onClick={closeReview}
                              >
                                Not now
                              </button>
                            </div>
                          </>
                        )}
                      </Show>
                    </section>
                  )}
                </Show>
              </section>
            )}
          </Show>

          <Show when={active().length > 0 && preview()}>
            {(current) => (
              <section class="group-section group-preview" aria-label="Before you start">
                <h2>Before you start</h2>
                <p class="group-muted">
                  Nothing is sent to any model until you start. Each participant gets:
                </p>
                <ul class="group-preview-list">
                  <For each={current().participants}>
                    {(entry) => (
                      <PreviewRow
                        entry={entry}
                        modelOptions={props.modelOptions}
                        voiceModels={voiceModels()}
                        busy={busy()}
                        onChangeModel={(model) => changeModel(entry.participationId, model)}
                        onOpenLink={props.onOpenLink}
                      />
                    )}
                  </For>
                </ul>
                <button
                  type="button"
                  class="group-start"
                  disabled={!canStart() || busy()}
                  title={
                    round()
                      ? "A round is open: pause or resume it."
                      : canStart()
                        ? "Start a round: each participant may speak, one at a time."
                        : "No participant can speak yet."
                  }
                  onClick={start}
                >
                  Start
                </button>
              </section>
            )}
          </Show>
        </div>

        <Show when={messages().length > 0}>
          <section class="group-section group-conversation" aria-label="Group conversation">
            <div class="group-messages">
              <MessageList
                messages={messages()}
                bots={candidates()}
                onSelectAgent={() => undefined}
                onOpenLink={(url) => props.onOpenLink?.(url)}
                onPreview={() => undefined}
                onAttachmentAction={() => undefined}
                speaker={speakerOf}
                footer={footerOf}
              />
              <Show when={looseActions().length > 0}>
                <div class="group-action-list">
                  <For each={looseActions().map((action) => action.id)}>
                    {(actionId) => actionCard(actionId)}
                  </For>
                </div>
              </Show>
            </div>
          </section>
        </Show>
        <Show when={speaking()}>
          {(participation) => (
            <p class="group-speaking" role="status">
              <span>{originLabel(participation())} is answering…</span>
              <button
                type="button"
                disabled={busy()}
                onClick={() => control(() => api().skip(props.groupId))}
              >
                Skip
              </button>
            </p>
          )}
        </Show>
        <Show when={lastRound()}>
          {(current) => (
            <p class="group-usage group-muted" role="note">
              {roundUsageText(current(), props.group)}
            </p>
          )}
        </Show>
      </div>

      <div class="group-composer composer">
        <ComposerEditor
          botId={props.groupId}
          bots={candidates()}
          value={draft()}
          placeholder="Message the group. Type @ to ask someone."
          mentionTag={(bot) => {
            const participation = props.group?.participations.find((item) => item.id === bot.id);
            return participation ? kindLabel(participation) : "Agent";
          }}
          ariaLabel="Message the group"
          disabled={busy() || active().length === 0}
          onValueChange={setDraft}
          onSubmit={send}
        />
        <button
          type="button"
          class="group-send"
          disabled={busy() || !draft().trim()}
          onClick={send}
        >
          Send
        </button>
      </div>

      <Show when={confirmDelete()}>
        <Portal>
          <div class="bot-delete-backdrop" role="presentation">
            <section
              class="bot-delete-dialog"
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="group-delete-title"
            >
              <GroupMark class="thread-mark-large" />
              <h2 id="group-delete-title">Delete {props.group?.title ?? "this group"}?</h2>
              <p>
                This removes the group and what was said in it. The agents, their conversations and
                the threads stay as they are.
              </p>
              <div class="bot-delete-actions">
                <button type="button" disabled={busy()} onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
                <button
                  type="button"
                  class="bot-delete-confirm"
                  disabled={busy()}
                  onClick={() =>
                    void run(async () => {
                      await props.onDelete();
                      setConfirmDelete(false);
                    })
                  }
                >
                  Delete
                </button>
              </div>
            </section>
          </div>
        </Portal>
      </Show>
    </section>
  );
}

function PreviewRow(props: {
  entry: GroupPreviewParticipant;
  modelOptions: AgentModelOption[];
  voiceModels: AgentModelOption[];
  busy: boolean;
  onChangeModel: (model: AgentModelId | null) => void;
  onOpenLink?: (url: string) => void;
}) {
  const label = () => memberLabel(props.entry);
  return (
    <li class="group-preview-row" aria-label={`Preview of ${label()}`}>
      <div class="group-preview-head">
        <strong>{label()}</strong>
        <span class="group-preview-provider">
          {providerName(props.entry.model)} · {modelName(props.entry.model, props.modelOptions)}
        </span>
      </div>
      <dl class="group-preview-facts">
        <dt>Brings</dt>
        <dd>
          <Show
            when={props.entry.excerpt}
            fallback={
              <>
                Its identity: name, role and instructions
                <Show when={props.entry.identity.role}>{(role) => <> ({role()})</>}</Show>. No
                private conversation.
              </>
            }
          >
            {(excerpt) => (
              <Show
                when={excerpt().entries.length > 0}
                fallback={
                  isWork(props.entry) ? (
                    <>
                      Its identity. {excerptStatusLine(excerpt())} {emptyExcerptText(excerpt())}
                    </>
                  ) : (
                    <>Its identity; no finished reply from the conversation yet.</>
                  )
                }
              >
                <div class="group-preview-excerpt">
                  <Show when={excerptStatusLine(excerpt())}>
                    {(status) => <p class="group-excerpt-plain">{status()}</p>}
                  </Show>
                  <For each={excerpt().entries}>
                    {(entry) => (
                      <div class="group-preview-excerpt-entry">
                        <small>{entryLabel(entry, props.entry)}</small>
                        <RevokedMark entry={entry} revokedUrls={props.entry.revokedUrls} />
                        <ExcerptEntryText
                          author={entry.author}
                          text={entry.text}
                          onOpenLink={props.onOpenLink}
                        />
                      </div>
                    )}
                  </For>
                  <Show when={excerpt().leftOut}>
                    {(count) => <p class="group-excerpt-plain">{leftOutLine(count())}</p>}
                  </Show>
                </div>
              </Show>
            )}
          </Show>
        </dd>
        <dt>Sees</dt>
        <dd>
          Members: {props.entry.sees.members.join(", ")}. Group history:{" "}
          {props.entry.sees.groupHistory === 0
            ? "no messages yet"
            : `${props.entry.sees.groupHistory} messages`}
          .
          <Show when={props.entry.sees.sharedExcerpts.length > 0}>
            {" "}
            Shared excerpts:{" "}
            {props.entry.sees.sharedExcerpts
              .map((shared) => `${shared.name} (v${shared.version})`)
              .join(", ")}
            .
          </Show>
        </dd>
      </dl>
      <Show when={props.entry.originState === "working"}>
        <p class="group-muted" role="note">
          Still working. You can start now with what is shared above, or wait for it to finish.
        </p>
      </Show>
      <Show when={!props.entry.available}>
        <p class="group-preview-unavailable" role="note">
          <Show when={props.entry.originState !== null} fallback={<>Agents are still loading.</>}>
            Unavailable as a voice: {props.entry.unavailableReason}
          </Show>
        </p>
      </Show>
      <Show
        when={
          props.entry.modelOverridden ||
          // Another model only helps when the voice is there and its provider can't be one.
          props.entry.unavailableReason === GROUP_VOICE_UNAVAILABLE_REASON
        }
      >
        <label class="group-preview-model">
          <span>Model in this group</span>
          <select
            aria-label={`Model for ${label()}`}
            disabled={props.busy}
            value={props.entry.modelOverridden ? props.entry.model : ""}
            onChange={(event) => {
              const value = event.currentTarget.value;
              props.onChangeModel(value ? (value as AgentModelId) : null);
            }}
          >
            <option value="">
              {props.entry.origin.kind === "research"
                ? "Research's model"
                : props.entry.identity.mark === "thread"
                  ? "Thread's model"
                  : "Agent's model"}
            </option>
            <For each={props.voiceModels}>
              {(option) => (
                <option value={option.id}>
                  {providerName(option.id)} · {option.name}
                </option>
              )}
            </For>
          </select>
        </label>
      </Show>
    </li>
  );
}

/** What an excerpt brings, whole: how its origin stood, each entry and what did not fit. */
function ExcerptBody(props: {
  label: string;
  excerpt: ReviewedExcerpt;
  source: Pick<Participation, "origin" | "identity">;
  revokedUrls?: string[];
  onOpenLink?: (url: string) => void;
}) {
  return (
    <>
      <Show when={excerptStatusLine(props.excerpt)}>
        {(status) => <p class="group-muted">{status()}</p>}
      </Show>
      <Show
        when={props.excerpt.entries.length > 0}
        fallback={<p class="group-muted">{emptyExcerptText(props.excerpt)}</p>}
      >
        <ol class="group-excerpt-entries" aria-label={props.label}>
          <For each={props.excerpt.entries}>
            {(entry) => (
              <li class={`group-excerpt-${entry.author}`}>
                <small>{entryLabel(entry, props.source)}</small>
                <RevokedMark entry={entry} revokedUrls={props.revokedUrls} />
                <ExcerptEntryText
                  author={entry.author}
                  text={entry.text}
                  onOpenLink={props.onOpenLink}
                />
              </li>
            )}
          </For>
        </ol>
      </Show>
      <Show when={props.excerpt.leftOut}>
        {(count) => <p class="group-muted">{leftOutLine(count())}</p>}
      </Show>
    </>
  );
}

/** What an entry lost since it was shared: the person revoked a page it came from. */
function RevokedMark(props: { entry: ExcerptEntry; revokedUrls: string[] | undefined }) {
  return (
    <Show when={revokedLine(props.entry, props.revokedUrls ?? [])}>
      {(line) => <span class="group-excerpt-revoked">{line()}</span>}
    </Show>
  );
}

/**
 * One entry of a shared excerpt: the person's question as plain text, the agent's reply rendered
 * from Markdown like in its conversation (tokenized, never inserted as HTML).
 */
function ExcerptEntryText(props: {
  author: ExcerptEntry["author"];
  text: string;
  onOpenLink?: (url: string) => void;
}) {
  return (
    <Show
      when={props.author === "reply"}
      fallback={<p class="group-excerpt-plain">{props.text}</p>}
    >
      <div class="message-markdown group-excerpt-markdown">
        <MessageMarkdown
          body={props.text}
          renderText={(text) => text}
          renderLink={(href, label, plainLabel) => {
            const url = safeBrowserUrl(href);
            if (!url) return plainLabel;
            return (
              <a
                class="message-link"
                href={url}
                title={url}
                onClick={(event) => {
                  event.preventDefault();
                  props.onOpenLink?.(url);
                }}
              >
                {label}
              </a>
            );
          }}
        />
      </div>
    </Show>
  );
}
