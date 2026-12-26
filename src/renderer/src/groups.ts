import { createSignal, onCleanup } from "solid-js";
import {
  type Group,
  type GroupSummary,
  type InviteResult,
  type InviteTarget,
  type ParticipationKind,
  summarizeGroup,
} from "../../shared/groups";

/** An "Add to group…" request: which agent, and which participation the person started from. */
export interface AddToGroupRequest {
  botId: string;
  kind: ParticipationKind;
}

/**
 * The renderer's group list and open group. Groups live in their own store in main: they are
 * never bots, so they never enter the agent list, pickers or mentions.
 */
export function createGroupsState() {
  const [groups, setGroups] = createSignal<GroupSummary[]>([]);
  const [activeGroupId, setActiveGroupId] = createSignal<string | null>(null);
  const [activeGroup, setActiveGroup] = createSignal<Group | null>(null);
  /** The participant whose review opens with the group (after an invite). */
  const [reviewParticipationId, setReviewParticipationId] = createSignal<string | null>(null);
  const [addRequest, setAddRequest] = createSignal<AddToGroupRequest | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  /** What the list says about the groups file (set aside, unreadable); null when it is fine. */
  const [notice, setNotice] = createSignal<string | null>(null);

  const api = () => window.openbot.groups;

  void Promise.resolve()
    .then(() => api().list())
    .then((list) => setGroups(list ?? []))
    .catch(() => undefined);
  void Promise.resolve()
    .then(() => api().status?.())
    .then((status) => setNotice(status?.notice ?? null))
    .catch(() => undefined);
  let unsubscribe: (() => void) | undefined;
  try {
    unsubscribe = api()?.onChanged?.((change) => {
      setGroups(change.groups);
      if (change.groupId !== activeGroupId()) return;
      if (change.group) setActiveGroup(change.group);
      else close();
    });
  } catch {
    unsubscribe = undefined;
  }
  onCleanup(() => unsubscribe?.());

  function applyGroup(group: Group) {
    // A late answer never replaces a newer version of the open group.
    const shown = activeGroup();
    if (
      group.id === activeGroupId() &&
      (shown?.id !== group.id || shown.revision <= group.revision)
    ) {
      setActiveGroup(group);
    }
    setGroups((current) => {
      const others = current.filter((item) => item.id !== group.id);
      const summary: GroupSummary = summarizeGroup(group);
      return [summary, ...others];
    });
  }

  async function open(groupId: string, reviewId: string | null = null) {
    setError(null);
    setActiveGroupId(groupId);
    setReviewParticipationId(reviewId);
    const current = activeGroup();
    if (current?.id !== groupId) setActiveGroup(null);
    try {
      const group = await api().get(groupId);
      if (activeGroupId() === groupId) setActiveGroup(group);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  function close() {
    setActiveGroupId(null);
    setActiveGroup(null);
    setReviewParticipationId(null);
  }

  async function create(title?: string): Promise<Group> {
    const group = await api().create(title);
    applyGroup(group);
    await open(group.id);
    return group;
  }

  async function rename(groupId: string, title: string) {
    applyGroup(await api().rename(groupId, title));
  }

  async function remove(groupId: string) {
    const list = await api().remove(groupId);
    setGroups(list);
    if (activeGroupId() === groupId) close();
  }

  async function invite(
    target: InviteTarget,
    kind: ParticipationKind,
    botId: string,
  ): Promise<InviteResult> {
    const result = await api().invite({ target, kind, botId });
    applyGroup(result.group);
    await open(result.group.id, result.participationId);
    return result;
  }

  /** Round controls: each returns the changed group, applied at once. */
  async function control(action: () => Promise<Group>) {
    applyGroup(await action());
  }

  return {
    groups,
    notice,
    control,
    activeGroupId,
    activeGroup,
    reviewParticipationId,
    setReviewParticipationId,
    addRequest,
    setAddRequest,
    error,
    applyGroup,
    open,
    close,
    create,
    rename,
    remove,
    invite,
  };
}

export type GroupsState = ReturnType<typeof createGroupsState>;
