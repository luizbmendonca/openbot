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
  type Participation,
  type ParticipationKind,
} from "../../../shared/groups";
import type { AgentModelId, AgentModelOption } from "../../../shared/ipc";
import { AGENT_PROVIDERS, providerOfModel } from "../../../shared/providers";
import type { BotProfile } from "../data";
import { AgentAvatar } from "./AgentAvatar";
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
}

function kindLabel(kind: ParticipationKind): string {
  return kind === "agent-conversation" ? "Conversation" : "Agent";
}

function participantLabel(participation: Pick<Participation, "kind" | "identity">): string {
  return participation.kind === "agent-conversation"
    ? `${participation.identity.name} · conversation`
    : participation.identity.name;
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

  const active = createMemo(
    () => props.group?.participations.filter((item) => item.removedAt === null) ?? [],
  );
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
            {(group) => <span class="group-state">{groupStateLabel(group().state)}</span>}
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

      <div class="group-body">
        <Show when={props.error ?? actionError()}>
          {(message) => (
            <p class="group-error" role="alert">
              {message()}
            </p>
          )}
        </Show>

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
                      "group-participant-active": props.reviewParticipationId === participation.id,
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
                            No finished reply yet: nothing from this conversation is shared. A reply
                            still being written never is.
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
                                <p>{entry.text}</p>
                              </li>
                            )}
                          </For>
                        </ol>
                      </Show>
                    </div>
                  )}
                </Show>
              </Show>
              <button type="button" class="group-review-close" onClick={() => props.onReview(null)}>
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
                    />
                  )}
                </For>
              </ul>
              <button
                type="button"
                class="group-start"
                disabled
                title="Starting a group is not available yet."
              >
                Start
              </button>
            </section>
          )}
        </Show>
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
                <span class="group-preview-excerpt">{excerpt().text}</span>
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
