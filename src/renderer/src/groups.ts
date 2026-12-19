import { createSignal, onCleanup } from "solid-js";
import type {
  Group,
  GroupSummary,
  InviteResult,
  InviteTarget,
  ParticipationKind,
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

  const api = () => window.openbot.groups;

  void Promise.resolve()
    .then(() => api().list())
    .then((list) => setGroups(list ?? []))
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
    if (group.id === activeGroupId()) setActiveGroup(group);
    setGroups((current) => {
      const others = current.filter((item) => item.id !== group.id);
      const existing = current.find((item) => item.id === group.id);
      const summary: GroupSummary = {
        id: group.id,
        title: group.title,
        state: group.state,
        preview: existing?.preview ?? "No messages yet",
        participantCount: group.participations.filter((item) => item.removedAt === null).length,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
      };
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

  return {
    groups,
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
