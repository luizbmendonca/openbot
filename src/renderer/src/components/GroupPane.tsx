import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js";
import { Portal } from "solid-js/web";
import {
  EXCERPT_MAX_EXCHANGES,
  type Excerpt,
  type Group,
  type GroupPreview,
  type GroupPreviewParticipant,
  type InviteResult,
  isVoiceProviderAvailable,
  memberLabel,
  NO_RESPONSE_LABEL,
  originLabel,
  type Participation,
  type ParticipationKind,
  type PendingAction,
  type Round,
  type Utterance,
} from "../../../shared/groups";
import type { AgentModelId, AgentModelOption } from "../../../shared/ipc";
import { AGENT_PROVIDERS, providerOfModel } from "../../../shared/providers";
import { accentForAvatarColor, type BotMessage, type BotProfile, formatTime } from "../data";
import { AgentAvatar } from "./AgentAvatar";
import { ComposerEditor } from "./ComposerEditor";
import { GroupActionCard } from "./GroupActionCard";
import { MessageList } from "./MessageList";
import { MessageMarkdown, markdownPlainText } from "./MessageMarkdown";
import { GroupMark, groupStateLabel, SidebarToggleIcon } from "./Sidebar";

interface GroupPaneProps {
  groupId: string;
  group: Group | null;
  error: string | null;
  /** Agents only: a group never lists threads or other groups as participants. */
  agents: BotProfile[];
  modelOptions: AgentModelOption[];
  reviewParticipationId: string | null;
  leftSidebarCollapsed: boolean;
  onToggleLeftSidebar: () => void;
  onReview: (participationId: string | null) => void;
  onGroupChanged: (group: Group) => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
  onInvite: (kind: ParticipationKind, botId: string) => Promise<InviteResult>;
  onOpenLink?: (url: string) => void;
}

function kindLabel(kind: ParticipationKind): string {
  return kind === "agent-conversation" ? "Conversation" : "Agent";
}

const participantLabel = memberLabel;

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
      () => setSetupOpen(null),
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
  createEffect(
    on(
      () => `${props.groupId}:${props.group?.revision ?? ""}`,
      () => {
        const groupId = props.groupId;
        if (props.group?.revision === undefined) {
          setPreview(null);
          return;
        }
        void Promise.resolve()
          .then(() => window.openbot.groups.preview(groupId))
          .then((next) => {
            if (props.groupId === groupId) setPreview(next);
          })
          .catch(() => setPreview(null));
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
    if (props.reviewParticipationId) props.onReview(null);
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
        <Show when={participation}>
          {(item) => (
            <AgentAvatar shape={item().identity.avatarShape} color={item().identity.avatarColor} />
          )}
        </Show>
        <strong class="group-speaker-name">
          {participation ? originLabel(participation) : utterance.author.name}
        </strong>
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
    const [kind, botId] = addChoice().split("|") as [ParticipationKind, string];
    if (!botId) return;
    void run(async () => {
      const result = await props.onInvite(kind, botId);
      setAddChoice("");
      props.onReview(result.participationId);
    });
  }

  function excerptOf(participation: Participation): Excerpt | null {
    return props.group?.excerpts.find((excerpt) => excerpt.id === participation.excerptId) ?? null;
  }

  function changeExcerpt(
    participation: Participation,
    exchanges: number,
    includeQuestion: boolean,
  ) {
    void run(async () => {
      props.onGroupChanged(
        await window.openbot.groups.setExcerpt(props.groupId, participation.id, {
          exchanges,
          includeQuestion,
        }),
      );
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
      if (props.reviewParticipationId === participationId) props.onReview(null);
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

        <div class="group-setup" id={`group-setup-${props.groupId}`} hidden={!setupShown()}>
          <section class="group-section" aria-label="Participants">
            <h2>Participants</h2>
            <Show
              when={active().length > 0}
              fallback={
                <p class="group-empty">
                  No participants yet. Add agents, or their conversations, to start talking as a
                  group.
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
                      <AgentAvatar
                        shape={participation.identity.avatarShape}
                        color={participation.identity.avatarColor}
                      />
                      <span class="group-participant-copy">
                        <strong>{participation.identity.name}</strong>
                        <small>{kindLabel(participation.kind)}</small>
                      </span>
                      <button
                        type="button"
                        aria-label={`Review ${participantLabel(participation)}`}
                        onClick={() => props.onReview(participation.id)}
                      >
                        Review
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${participantLabel(participation)}`}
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
                      <option value={`agent-conversation|${agent.id}`}>
                        {agent.name} · conversation
                      </option>
                    </>
                  )}
                </For>
              </select>
              <button type="button" disabled={!addChoice() || busy()} onClick={addParticipant}>
                Add
              </button>
            </div>
          </section>

          <Show when={reviewed()}>
            {(participation) => (
              <section class="group-section group-review" aria-label="Participant review">
                <h2>Review {participantLabel(participation())}</h2>
                <Show
                  when={participation().kind === "agent-conversation"}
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
                  <Show
                    when={excerptOf(participation())}
                    fallback={<p class="group-muted">No excerpt yet.</p>}
                  >
                    {(excerpt) => (
                      <div class="group-excerpt">
                        <div class="group-excerpt-controls">
                          <label>
                            <span>Exchanges</span>
                            <select
                              aria-label="Exchanges shared"
                              value={String(excerpt().selection.exchanges)}
                              disabled={busy() || excerpt().availableExchanges === 0}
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
                                      Math.min(EXCERPT_MAX_EXCHANGES, excerpt().availableExchanges),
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
                              disabled={busy() || excerpt().availableExchanges === 0}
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
                          <span class="group-muted">Version {excerpt().version}</span>
                        </div>
                        <Show
                          when={excerpt().entries.length > 0}
                          fallback={
                            <p class="group-muted">
                              No finished reply yet: nothing from this conversation is shared. A
                              reply still being written never is.
                            </p>
                          }
                        >
                          <ol class="group-excerpt-entries" aria-label="Shared excerpt">
                            <For each={excerpt().entries}>
                              {(entry) => (
                                <li class={`group-excerpt-${entry.author}`}>
                                  <small>
                                    {entry.author === "question"
                                      ? "Question"
                                      : participation().identity.name}
                                  </small>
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
                      </div>
                    )}
                  </Show>
                </Show>
                <button
                  type="button"
                  class="group-review-close"
                  onClick={() => props.onReview(null)}
                >
                  Done
                </button>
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
            return participation ? kindLabel(participation.kind) : "Agent";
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
                This removes the group and what was said in it. The agents and their conversations
                stay as they are.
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
  const label = () =>
    props.entry.kind === "agent-conversation"
      ? `${props.entry.identity.name} · conversation`
      : props.entry.identity.name;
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
                fallback={<>Its identity; no finished reply from the conversation yet.</>}
              >
                <div class="group-preview-excerpt">
                  <For each={excerpt().entries}>
                    {(entry) => (
                      <div class="group-preview-excerpt-entry">
                        <small>
                          {entry.author === "question" ? "Question" : props.entry.identity.name}
                        </small>
                        <ExcerptEntryText
                          author={entry.author}
                          text={entry.text}
                          onOpenLink={props.onOpenLink}
                        />
                      </div>
                    )}
                  </For>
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
      <Show when={!props.entry.available}>
        <p class="group-preview-unavailable" role="note">
          Unavailable as a voice: {props.entry.unavailableReason}
        </p>
      </Show>
      <Show when={!props.entry.available || props.entry.modelOverridden}>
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
            <option value="">Agent's model</option>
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

function safeLink(href: string): string | null {
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * One entry of a shared excerpt: the person's question as plain text, the agent's reply rendered
 * from Markdown like in its conversation (tokenized, never inserted as HTML).
 */
function ExcerptEntryText(props: {
  author: "question" | "reply";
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
            const url = safeLink(href);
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
