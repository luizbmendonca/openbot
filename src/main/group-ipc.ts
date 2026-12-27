import type { GroupService } from "../backend/group-service";
import {
  EXCERPT_MAX_EXCHANGES,
  type ExcerptSelection,
  GROUP_TITLE_MAX,
  type InviteInput,
  ORIGIN_KINDS,
  type OriginKind,
  type OriginRef,
} from "../shared/groups";
import { type AgentModelId, IPC_CHANNELS, isAgentModel } from "../shared/ipc";

type Handler = (...arguments_: unknown[]) => unknown;

export interface GroupIpcDependencies {
  /** Registers a renderer-trusted handler (handleTrusted in the app). */
  handle: (channel: string, handler: Handler) => void;
  service: Pick<
    GroupService,
    | "list"
    | "get"
    | "create"
    | "rename"
    | "remove"
    | "invite"
    | "setExcerpt"
    | "reviewOrigin"
    | "acceptOrigin"
    | "setParticipantModel"
    | "removeParticipant"
    | "preview"
    | "status"
    | "start"
    | "say"
    | "pause"
    | "resume"
    | "skip"
    | "retry"
    | "decideAction"
    | "checkActions"
  >;
}

const MAX_ID = 200;

/** The renderer sends ids and selections only: the main process reads and builds every text. */
export function registerGroupHandlers(deps: GroupIpcDependencies): void {
  const { handle, service } = deps;
  handle(IPC_CHANNELS.groupsList, () => service.list());
  handle(IPC_CHANNELS.groupsGet, (groupId) => service.get(requireId(groupId, "groupId")));
  handle(IPC_CHANNELS.groupsCreate, (title) =>
    service.create(title === null || title === undefined ? undefined : requireTitle(title)),
  );
  handle(IPC_CHANNELS.groupsRename, (groupId, title) =>
    service.rename(requireId(groupId, "groupId"), requireTitle(title)),
  );
  handle(IPC_CHANNELS.groupsRemove, (groupId) => service.remove(requireId(groupId, "groupId")));
  handle(IPC_CHANNELS.groupsInvite, (input) => service.invite(requireInvite(input)));
  handle(IPC_CHANNELS.groupsSetExcerpt, (groupId, participationId, selection) =>
    service.setExcerpt(
      requireId(groupId, "groupId"),
      requireId(participationId, "participationId"),
      requireSelection(selection),
    ),
  );
  handle(IPC_CHANNELS.groupsReviewOrigin, (groupId, participationId) =>
    service.reviewOrigin(
      requireId(groupId, "groupId"),
      requireId(participationId, "participationId"),
    ),
  );
  handle(IPC_CHANNELS.groupsAcceptOrigin, (groupId, participationId, fingerprint) =>
    service.acceptOrigin(
      requireId(groupId, "groupId"),
      requireId(participationId, "participationId"),
      requireId(fingerprint, "fingerprint"),
    ),
  );
  handle(IPC_CHANNELS.groupsSetParticipantModel, (groupId, participationId, model) =>
    service.setParticipantModel(
      requireId(groupId, "groupId"),
      requireId(participationId, "participationId"),
      requireModel(model),
    ),
  );
  handle(IPC_CHANNELS.groupsRemoveParticipant, (groupId, participationId) =>
    service.removeParticipant(
      requireId(groupId, "groupId"),
      requireId(participationId, "participationId"),
    ),
  );
  handle(IPC_CHANNELS.groupsPreview, (groupId) => service.preview(requireId(groupId, "groupId")));
  handle(IPC_CHANNELS.groupsStatus, () => service.status());
  handle(IPC_CHANNELS.groupsStart, (input) => {
    const fields = requireRecord(input, "Invalid start.");
    return service.start({
      groupId: requireId(fields.groupId, "groupId"),
      startKey: requireId(fields.startKey, "startKey"),
    });
  });
  handle(IPC_CHANNELS.groupsSay, (input) => {
    const fields = requireRecord(input, "Invalid message.");
    if (typeof fields.text !== "string" || !fields.text.trim() || fields.text.length > MAX_SAY) {
      throw new Error("Write a message first.");
    }
    return service.say({
      groupId: requireId(fields.groupId, "groupId"),
      text: fields.text,
      clientId: requireId(fields.clientId, "clientId"),
    });
  });
  handle(IPC_CHANNELS.groupsPause, (groupId) => service.pause(requireId(groupId, "groupId")));
  handle(IPC_CHANNELS.groupsResume, (groupId) => service.resume(requireId(groupId, "groupId")));
  handle(IPC_CHANNELS.groupsSkip, (groupId) => service.skip(requireId(groupId, "groupId")));
  handle(IPC_CHANNELS.groupsRetry, (groupId, callId) =>
    service.retry(requireId(groupId, "groupId"), requireId(callId, "callId")),
  );
  // The only way a proposed action runs: the person's own Confirm, from the window.
  handle(IPC_CHANNELS.groupsDecideAction, (input) => {
    const fields = requireRecord(input, "Invalid decision.");
    if (fields.decision !== "confirm" && fields.decision !== "refuse") {
      throw new Error("Invalid decision.");
    }
    return service.decideAction({
      groupId: requireId(fields.groupId, "groupId"),
      actionId: requireId(fields.actionId, "actionId"),
      decision: fields.decision,
    });
  });
  handle(IPC_CHANNELS.groupsCheckActions, (groupId) =>
    service.checkActions(requireId(groupId, "groupId")),
  );
}

const MAX_SAY = 40_000;

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(message);
  }
  return value as Record<string, unknown>;
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID) {
    throw new Error(`${field} is required.`);
  }
  return value;
}

function requireTitle(value: unknown): string {
  if (typeof value !== "string" || value.length > GROUP_TITLE_MAX * 4) {
    throw new Error("Invalid group title.");
  }
  return value;
}

function requireOrigin(value: unknown): OriginRef {
  const input = requireRecord(value, "Invalid participant origin.");
  if (!(ORIGIN_KINDS as readonly unknown[]).includes(input.kind)) {
    throw new Error("Invalid participant kind.");
  }
  return { kind: input.kind as OriginKind, id: requireId(input.id, "origin.id") };
}

function requireInvite(value: unknown): InviteInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid invite.");
  }
  const input = value as Record<string, unknown>;
  const target = input.target;
  if (typeof target !== "object" || target === null || Array.isArray(target)) {
    throw new Error("Invalid invite.");
  }
  const fields = target as Record<string, unknown>;
  const origin = requireOrigin(input.origin);
  if (fields.groupId !== undefined) {
    return { target: { groupId: requireId(fields.groupId, "groupId") }, origin };
  }
  return { target: { newGroupTitle: requireTitle(fields.newGroupTitle) }, origin };
}

function requireSelection(value: unknown): ExcerptSelection {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid excerpt selection.");
  }
  const input = value as Record<string, unknown>;
  const exchanges = input.exchanges;
  if (
    typeof exchanges !== "number" ||
    !Number.isInteger(exchanges) ||
    exchanges < 1 ||
    exchanges > EXCERPT_MAX_EXCHANGES
  ) {
    throw new Error(`Share between 1 and ${EXCERPT_MAX_EXCHANGES} exchanges.`);
  }
  if (typeof input.includeQuestion !== "boolean") {
    throw new Error("includeQuestion must be true or false.");
  }
  return { exchanges, includeQuestion: input.includeQuestion };
}

function requireModel(value: unknown): AgentModelId | null {
  if (value === null) return null;
  if (!isAgentModel(value)) throw new Error("Unknown model.");
  return value;
}
