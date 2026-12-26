import type { EmailSend } from "../shared/email";
import {
  GROUP_ACTION_KINDS,
  GROUP_ACTION_LABELS,
  type GroupActionKind,
  type GroupActionRequest,
} from "../shared/groups";
import type { McpConnection } from "../shared/ipc";
import type { Occurrence, Routine } from "../shared/routines";
import type { Workflow } from "../shared/workflows";
import { BASTION_CONNECTIONS_NAMESPACE } from "./connections/connections-service";
import { UNCERTAIN_RESULT } from "./connections/direct-errors";
import { GROUP_ACTION_TOOL, GROUP_TOOLS_NAMESPACE } from "./group-voice-prompt";
import type { DynamicToolCallParams, DynamicToolResult } from "./protocol";
import type { GroupSendInput } from "./publication-service";

/**
 * Actions with effects a group voice can propose. A voice only proposes: request_action stores a
 * card and answers at once. The action runs in Bastion, never in the voice, and only when the
 * person confirms the card over IPC. Nothing a voice, a colleague or an excerpt writes confirms it.
 */

const MAX_RECIPIENTS = 20;
const MAX_SUBJECT = 200;
const MAX_BODY = 50_000;
const MAX_ARGS_CHARS = 20_000;
const MAX_ID = 200;
/** local@label.label…: domain labels never start or end with a hyphen. */
const ADDRESS =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;

/** The group's own dynamic tool namespace, offered to every voice (Codex, Claude, Copilot). */
export const GROUP_DYNAMIC_TOOLS = {
  type: "namespace",
  name: GROUP_TOOLS_NAMESPACE,
  description:
    "Propose to the person an action with effects. You never run it: the person sees a card in the group and decides.",
  tools: [
    {
      type: "function",
      name: GROUP_ACTION_TOOL,
      description:
        'Propose one action with effects to the person: send_email {to: [addresses], subject, body}, connection_write {connectionId, tool, args}, run_workflow {workflowId} or run_routine {routineId}. It returns at once with "Proposed": the person decides on a card, so never say or assume it happened. You cannot confirm or refuse anything.',
      inputSchema: {
        type: "object",
        properties: {
          kind: { type: "string", enum: [...GROUP_ACTION_KINDS] },
          to: { type: "array", items: { type: "string" } },
          subject: { type: "string" },
          body: { type: "string" },
          connectionId: { type: "string" },
          tool: { type: "string" },
          args: { type: "object" },
          workflowId: { type: "string" },
          routineId: { type: "string" },
        },
        required: ["kind"],
        additionalProperties: false,
      },
    },
  ],
} as const;

/** Reads a request_action payload; throws with a reason the voice can act on. */
export function parseActionRequest(value: unknown): GroupActionRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("request_action needs an object with a kind.");
  }
  const input = value as Record<string, unknown>;
  const kind = input.kind;
  if (!(GROUP_ACTION_KINDS as readonly unknown[]).includes(kind)) {
    throw new Error(
      `Unknown kind. Use one of ${GROUP_ACTION_KINDS.join(", ")}. Only the person confirms or refuses a proposal.`,
    );
  }
  switch (kind as GroupActionKind) {
    case "send_email": {
      const to = Array.isArray(input.to)
        ? input.to
        : typeof input.to === "string"
          ? [input.to]
          : [];
      const recipients = [
        ...new Set(to.map((item) => (typeof item === "string" ? item.trim().toLowerCase() : ""))),
      ];
      if (recipients.length === 0 || recipients.length > MAX_RECIPIENTS) {
        throw new Error(`send_email needs 1 to ${MAX_RECIPIENTS} recipients in "to".`);
      }
      const invalid = recipients.find((item) => !ADDRESS.test(item));
      if (invalid !== undefined) {
        throw new Error(`"${invalid.slice(0, 80)}" is not an email address.`);
      }
      const subject = typeof input.subject === "string" ? input.subject.trim() : "";
      if (!subject || subject.length > MAX_SUBJECT || /[\r\n]/.test(subject)) {
        throw new Error(
          `send_email needs a one-line subject of at most ${MAX_SUBJECT} characters.`,
        );
      }
      const body = typeof input.body === "string" ? input.body : "";
      if (!body.trim() || body.length > MAX_BODY) {
        throw new Error(`send_email needs a body of at most ${MAX_BODY} characters.`);
      }
      return { kind: "send_email", to: recipients, subject, body };
    }
    case "connection_write": {
      const connectionId = requireId(input.connectionId, "connectionId");
      const tool = requireId(input.tool, "tool");
      const args = input.args ?? {};
      if (typeof args !== "object" || args === null || Array.isArray(args)) {
        throw new Error("connection_write needs args as an object.");
      }
      if (JSON.stringify(args).length > MAX_ARGS_CHARS) {
        throw new Error("connection_write args are too long.");
      }
      return {
        kind: "connection_write",
        connectionId,
        tool,
        args: structuredClone(args as Record<string, unknown>),
      };
    }
    case "run_workflow":
      return { kind: "run_workflow", workflowId: requireId(input.workflowId, "workflowId") };
    case "run_routine":
      return { kind: "run_routine", routineId: requireId(input.routineId, "routineId") };
  }
}

function requireId(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > MAX_ID) {
    throw new Error(`${field} is required.`);
  }
  return value.trim();
}

/** What the card says will happen, in one line (lists and the Threads preview). */
export function actionSummary(request: GroupActionRequest, target: string | null): string {
  const label = GROUP_ACTION_LABELS[request.kind];
  switch (request.kind) {
    case "send_email":
      return `${label} to ${request.to.join(", ")}: ${request.subject}`;
    case "connection_write":
      return `${label}: ${request.tool} on ${target ?? request.connectionId}`;
    case "run_workflow":
      return `${label}: ${target ?? request.workflowId}`;
    case "run_routine":
      return `${label}: ${target ?? request.routineId}`;
  }
}

/** How a confirmed action ended, or how it stands now. */
export interface GroupActionOutcome {
  state: "running" | "done" | "failed" | "uncertain";
  detail: string | null;
  resultRef: string | null;
}

export interface GroupActionExecution {
  groupId: string;
  groupTitle: string;
  actionId: string;
  proposedBy: string;
  request: GroupActionRequest;
}

/** What the group service needs to resolve, check and run actions. */
export interface GroupActionPort {
  /**
   * Resolves a voice's request before it is stored: the target's name, and the request as the
   * card will hold it (a workflow's routine pinned). Throws when the target doesn't exist (the
   * voice is told why).
   */
  prepare(request: GroupActionRequest): { target: string | null; request: GroupActionRequest };
  /** Why confirming can't run now; null when it can. Reads local state only. */
  blockedReason(request: GroupActionRequest): string | null;
  /** Runs it once. Called only after the person confirmed, and once per action. */
  execute(input: GroupActionExecution): Promise<GroupActionOutcome>;
  /** The effect's current state when it lives elsewhere (an email send); null: unknown. */
  status(input: GroupActionExecution & { resultRef: string | null }): GroupActionOutcome | null;
}

export interface GroupActionDependencies {
  publication: {
    board(): { connector: { account: string } | null };
    createGroupSend(input: GroupSendInput): Promise<EmailSend>;
    sendByKey(key: string): EmailSend | null;
  };
  connections: {
    get(connectionId: string): McpConnection | null;
    handleTool(params: DynamicToolCallParams): Promise<DynamicToolResult>;
  };
  workflows: { get(id: string): Workflow | null };
  routines: {
    board(): { routines: Routine[]; occurrences: Occurrence[]; started: boolean };
    fire(id: string, requestId: string): Promise<{ id: string; state: string }>;
  };
}

const NO_GMAIL = "Connect Gmail in Settings to send email.";
const ROUTINE_STARTED = "Started.";
const WORKFLOW_STARTED = "Started: the workflow runs after its routine.";
const RESULT_CHARS = 300;

/** The production port: email through the publication service, connections, routines. */
export function createGroupActionPort(deps: GroupActionDependencies): GroupActionPort {
  const routineOf = (id: string) => deps.routines.board().routines.find((item) => item.id === id);
  const workflowRoutine = (workflowId: string): { workflow: Workflow; routineId: string } => {
    const workflow = deps.workflows.get(workflowId);
    if (!workflow) throw new Error(`Unknown workflow: ${workflowId}.`);
    if (!workflow.active) throw new Error(`The workflow ${workflow.name} was never activated.`);
    const [only, ...others] = workflow.active.inputs;
    if (!only || others.length) {
      throw new Error(
        `The workflow ${workflow.name} waits for several routines; run them from Workflows.`,
      );
    }
    return { workflow, routineId: only.routineId };
  };
  /** Why a workflow card can't run: its routine changed since it was proposed. */
  const changedRoutine = (
    request: Extract<GroupActionRequest, { kind: "run_workflow" }>,
    workflow: Workflow,
    routineId: string,
  ): string | null =>
    request.routineId !== undefined && request.routineId !== routineId
      ? `The workflow ${workflow.name} now starts from another routine than when it was proposed. Refuse this card and ask again.`
      : null;
  const describe = (request: GroupActionRequest): string | null => {
    switch (request.kind) {
      case "send_email":
        return null;
      case "connection_write": {
        const connection = deps.connections.get(request.connectionId);
        if (!connection) throw new Error(`Unknown connection: ${request.connectionId}.`);
        if (!connection.tools.some((tool) => tool.name === request.tool)) {
          throw new Error(`Connection ${connection.name} has no tool named ${request.tool}.`);
        }
        return connection.name;
      }
      case "run_workflow":
        return workflowRoutine(request.workflowId).workflow.name;
      case "run_routine": {
        const routine = routineOf(request.routineId);
        if (!routine) throw new Error(`Unknown routine: ${request.routineId}.`);
        return routine.name;
      }
    }
  };
  return {
    prepare(request) {
      const target = describe(request);
      if (request.kind !== "run_workflow") return { target, request };
      // The routine the workflow runs from now is pinned: Confirm runs exactly that one.
      const { routineId } = workflowRoutine(request.workflowId);
      return {
        target,
        request: { kind: "run_workflow", workflowId: request.workflowId, routineId },
      };
    },
    blockedReason(request) {
      try {
        switch (request.kind) {
          case "send_email":
            return deps.publication.board().connector ? null : NO_GMAIL;
          case "connection_write":
            describe(request);
            return null;
          case "run_workflow": {
            const { workflow, routineId } = workflowRoutine(request.workflowId);
            const changed = changedRoutine(request, workflow, routineId);
            if (changed) return changed;
            if (workflow.paused) return `The workflow ${workflow.name} is paused.`;
            if (workflow.review) return `The workflow ${workflow.name} needs review first.`;
            if (!routineOf(routineId)) return `The workflow ${workflow.name} has no routine.`;
            return deps.routines.board().started ? null : "Routines are still starting.";
          }
          case "run_routine":
            describe(request);
            return deps.routines.board().started ? null : "Routines are still starting.";
        }
      } catch (error) {
        return messageOf(error);
      }
    },
    async execute(input) {
      const request = input.request;
      switch (request.kind) {
        case "send_email": {
          const send = await deps.publication.createGroupSend({
            groupId: input.groupId,
            groupTitle: input.groupTitle,
            actionId: input.actionId,
            proposedBy: input.proposedBy,
            recipients: request.to,
            subject: request.subject,
            body: request.body,
          });
          return emailOutcome(send);
        }
        case "connection_write": {
          let result: DynamicToolResult;
          try {
            result = await deps.connections.handleTool({
              threadId: `group-action-${input.actionId}`,
              turnId: "",
              callId: input.actionId,
              namespace: BASTION_CONNECTIONS_NAMESPACE,
              tool: "call_connection_tool",
              arguments: {
                connectionId: request.connectionId,
                tool: request.tool,
                arguments: request.args,
              },
            });
          } catch (error) {
            return {
              state: "uncertain",
              detail: `The connection may have run it (${messageOf(error)}). Check before trying again.`,
              resultRef: null,
            };
          }
          const text = result.contentItems
            .map((item) => (item.type === "inputText" ? item.text : ""))
            .join(" ")
            .replace(/\s+/g, " ")
            .trim();
          if (result.success) {
            return {
              state: "done",
              detail: text.slice(0, RESULT_CHARS) || "Done.",
              resultRef: null,
            };
          }
          // The connection dropped or timed out mid-call: it may have run. Only an explicit
          // refusal (the tool's error, rejected arguments, sign-in, not called) is "not done".
          if (text.startsWith(UNCERTAIN_RESULT)) {
            return {
              state: "uncertain",
              detail: `${text.slice(0, RESULT_CHARS)} Check before trying again.`,
              resultRef: null,
            };
          }
          return {
            state: "failed",
            detail: text.slice(0, RESULT_CHARS) || "The connection refused it.",
            resultRef: null,
          };
        }
        case "run_workflow":
        case "run_routine": {
          let routineId: string;
          if (request.kind === "run_routine") routineId = request.routineId;
          else {
            const current = workflowRoutine(request.workflowId);
            const changed = changedRoutine(request, current.workflow, current.routineId);
            if (changed) return { state: "failed", detail: changed, resultRef: null };
            routineId = current.routineId;
          }
          // The action id is the request id: firing twice returns the same occurrence.
          const occurrence = await deps.routines.fire(routineId, input.actionId);
          return {
            state: "done",
            detail: request.kind === "run_workflow" ? WORKFLOW_STARTED : ROUTINE_STARTED,
            resultRef: occurrence.id,
          };
        }
      }
    },
    status(input) {
      const request = input.request;
      switch (request.kind) {
        case "send_email": {
          const send = deps.publication.sendByKey(`group.${input.groupId}.${input.actionId}`);
          return send ? emailOutcome(send) : null;
        }
        case "run_routine":
        case "run_workflow": {
          // A fire is recorded as the occurrence manual.<actionId> of its routine: found means it
          // started (never fired again); not found leaves the action as it stands.
          const routineId =
            request.kind === "run_routine"
              ? request.routineId
              : (request.routineId ??
                deps.workflows.get(request.workflowId)?.active?.inputs[0]?.routineId);
          const identity = `manual.${input.actionId.toLowerCase()}`;
          const occurrence = deps.routines
            .board()
            .occurrences.find(
              (item) =>
                item.identity === identity &&
                (routineId === undefined || item.routineId === routineId),
            );
          if (!occurrence) return null;
          return {
            state: "done",
            detail: request.kind === "run_workflow" ? WORKFLOW_STARTED : ROUTINE_STARTED,
            resultRef: occurrence.id,
          };
        }
        default:
          return null;
      }
    },
  };
}

function emailOutcome(send: EmailSend): GroupActionOutcome {
  switch (send.state) {
    case "sent":
      return { state: "done", detail: `Sent to ${send.to ?? ""}.`, resultRef: send.id };
    case "failed":
    case "cancelled":
      return { state: "failed", detail: send.detail ?? "Not sent.", resultRef: send.id };
    case "uncertain":
      return {
        state: "uncertain",
        detail: send.detail ?? "Gmail may have received it. Check Gmail before sending again.",
        resultRef: send.id,
      };
    default:
      return send.state === "waiting" && send.waitingFor === "confirmation"
        ? {
            state: "running",
            detail: send.detail ?? "Waiting for your confirmation in Email.",
            resultRef: send.id,
          }
        : { state: "running", detail: "Sending…", resultRef: send.id };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
