import { createSignal, onCleanup } from "solid-js";
import {
  type Group,
  type GroupSummary,
  type InviteResult,
  type InviteTarget,
  type OriginRef,
  shortLine,
  summarizeGroup,
} from "../../shared/groups";
import type { ResearchRun } from "../../shared/research";
import { stepSessionId, type WorkflowStepSession } from "../../shared/workflows";

/** An "Add to group…" request: what the person started from. */
export interface AddToGroupRequest {
  origin: OriginRef;
  /** What a research or step is called; the others go by their record's name. */
  name?: string;
}

/** The request for one delegated research, named by the start of its question. */
export function addResearchRequest(run: Pick<ResearchRun, "id" | "question">): AddToGroupRequest {
  return { origin: { kind: "research", id: run.id }, name: shortLine(run.question, 80) };
}

/** The request for one attempt of a workflow step: the same one from any of its sessions. */
export function addStepRequest(
  session: Pick<WorkflowStepSession, "id" | "runId" | "title" | "attempt" | "kind">,
): AddToGroupRequest {
  const id = session.kind === "answer" ? stepSessionId(session.runId, session.attempt) : session.id;
  return {
    origin: { kind: "step", id },
    name: `${shortLine(session.title, 80)} · attempt ${session.attempt}`,
  };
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

  /** Counts changes in where the open group's participants come from: its preview is read again. */
  const [originsVersion, setOriginsVersion] = createSignal(0);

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
  let unsubscribeOrigins: (() => void) | undefined;
  try {
    unsubscribe = api()?.onChanged?.((change) => {
      setGroups(change.groups);
      if (change.groupId !== activeGroupId()) return;
      if (change.group) setActiveGroup(change.group);
      else close();
    });
    unsubscribeOrigins = api()?.onOriginsChanged?.((change) => {
      const groupId = activeGroupId();
      if (!groupId || !change.groupIds.includes(groupId)) return;
      setOriginsVersion((version) => version + 1);
      // Its participants may have changed (a rename, another agent): the group itself did not, so
      // it keeps its place in the list.
      void Promise.resolve()
        .then(() => api().get(groupId))
        .then((group) => showGroup(group))
        .catch(() => undefined);
    });
  } catch {
    // Without the groups API (tests, an older preload) nothing changes on its own.
  }
  onCleanup(() => {
    unsubscribe?.();
    unsubscribeOrigins?.();
  });

  /** A late answer never replaces a newer version of the open group. */
  function showGroup(group: Group) {
    const shown = activeGroup();
    if (
      group.id === activeGroupId() &&
      (shown?.id !== group.id || shown.revision <= group.revision)
    ) {
      setActiveGroup(group);
    }
  }

  function applyGroup(group: Group) {
    showGroup(group);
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

  async function invite(target: InviteTarget, origin: OriginRef): Promise<InviteResult> {
    const result = await api().invite({ target, origin });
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
    originsVersion,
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
