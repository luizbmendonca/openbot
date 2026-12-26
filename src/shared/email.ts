/** Where the connector's app password is kept: the OS keychain, a plain-text fallback, or nowhere. */
export type VaultKind = "os" | "basic" | "none";

/** The connected Gmail account as the renderer sees it. The credential never leaves main. */
export interface GmailConnectorSummary {
  account: string;
  vaultKind: VaultKind;
  verifiedAt: string;
}

export type EmailSendState = "waiting" | "sending" | "sent" | "failed" | "uncertain" | "cancelled";

/**
 * What a waiting send needs: the agent's reply (routine sends), a connected Gmail account, or the
 * person's confirmation because the connected account is not the one the send was bound to.
 */
export type EmailWaitingFor = "reply" | "connector" | "confirmation";

export type EmailSendTrigger = "manual" | "schedule" | "webhook";

export type EmailSendSource =
  | {
      kind: "routine";
      routineId: string;
      routineName: string;
      occurrenceId: string;
      trigger: EmailSendTrigger;
      identity: string;
    }
  | { kind: "conversation"; botId: string; botName: string }
  /** The result of one run of a workflow, approved by activating the version the run is on. */
  | { kind: "workflow"; workflowId: string; workflowName: string; runId: string }
  /**
   * An email a group voice proposed and the person confirmed on its card: to the recipients the
   * card showed, with the subject and body it showed.
   */
  | {
      kind: "group";
      groupId: string;
      groupTitle: string;
      actionId: string;
      proposedBy: string;
      subject: string;
      recipients: string[];
    };

/** What Gmail accepted: shown to the person as the send's receipt. */
export interface EmailReceipt {
  account: string;
  to: string;
  acceptedAt: string;
  /** Gmail's message id (X-GM-MSGID), once the Sent lookup found it. */
  gmailId: string | null;
}

/** One send of one result: unique per key, never dispatched twice unless proven not sent. */
export interface EmailSend {
  id: string;
  /**
   * routine.<routineId>.<occurrenceId>, conversation.<botId>.<messageId>,
   * workflow.<workflowId>.<runId> or group.<groupId>.<actionId>.
   */
  key: string;
  kind: EmailSendSource["kind"];
  source: EmailSendSource;
  botId: string;
  /** The routine request delivered to the agent's mailbox; null for conversation sends. */
  mailboxMessageId: string | null;
  /**
   * The assistant message whose text is sent; null while waiting for the reply, and for a
   * workflow result (its text comes from a step session, not from a conversation).
   */
  replyMessageId: string | null;
  /** The reply, frozen before the first dispatch. */
  text: string | null;
  textSha256: string | null;
  /**
   * The Gmail account the send is bound to; the destination is the same address, except for a
   * group send, which goes to the recipients the person confirmed (comma-separated in `to`).
   */
  account: string | null;
  to: string | null;
  /**
   * While waiting for a confirmation: where the send would go once the person confirms. That is
   * the connected account, except for a group send: its confirmed recipients (comma-separated,
   * as in `to`). Null otherwise.
   */
  proposedTo: string | null;
  /**
   * While waiting for a confirmation: the connected account the send would go from. Null
   * otherwise. Stored sends without it: null (proposedTo was the account).
   */
  proposedFrom?: string | null;
  /** Fixed once bound to an account, so Gmail can be searched for it. */
  rfcMessageId: string | null;
  state: EmailSendState;
  waitingFor: EmailWaitingFor | null;
  detail: string | null;
  /** SMTP dispatches started. */
  attempts: number;
  /** When the latest dispatch started; a Gmail lookup right after it may not see the message yet. */
  lastAttemptAt: string | null;
  /** Set when the latest Gmail lookup found nothing: only then can the person declare it not sent. */
  notFoundAt: string | null;
  receipt: EmailReceipt | null;
  createdAt: string;
  updatedAt: string;
}

export interface EmailBoard {
  connector: GmailConnectorSummary | null;
  /** Newest first. */
  sends: EmailSend[];
}

export interface EmailConnectInput {
  account: string;
  appPassword: string;
}

export interface ConversationSendPreview {
  /** Null when no Gmail account is connected. */
  to: string | null;
  subject: string;
  text: string;
  /** sha256 of the text; sending binds to it. */
  sha256: string;
  /** A send of this reply that already exists, by hand or by a routine. */
  existing: EmailSend | null;
}

export interface ConversationSendInput {
  botId: string;
  messageId: string;
  sha256: string;
  /** The destination the person reviewed; it must still be the connected account. */
  to: string;
}

export interface EmailDesktopApi {
  board: () => Promise<EmailBoard>;
  connect: (input: EmailConnectInput) => Promise<EmailBoard>;
  disconnect: () => Promise<EmailBoard>;
  previewConversationSend: (botId: string, messageId: string) => Promise<ConversationSendPreview>;
  sendConversation: (input: ConversationSendInput) => Promise<EmailSend>;
  /**
   * Binds a waiting send to the connected account after the person reviewed its text and its
   * destination `to` (the proposedTo shown); refused if that is no longer where it goes, or if
   * another account than the one proposed is connected now.
   */
  confirm: (sendId: string, sha256: string, to: string) => Promise<EmailSend>;
  retry: (sendId: string) => Promise<EmailSend>;
  reconcile: (sendId: string) => Promise<EmailSend>;
  /** Only after a Gmail lookup found nothing: the person says it did not arrive, send again. */
  declareNotSent: (sendId: string) => Promise<EmailSend>;
}

/** Where a send came from, in a few words, for lists. */
export function emailSourceLabel(source: EmailSendSource): string {
  switch (source.kind) {
    case "routine":
      return `Routine ${source.routineName}`;
    case "workflow":
      return `Workflow ${source.workflowName}`;
    case "group":
      return `Group ${source.groupTitle}`;
    default:
      return `Conversation with ${source.botName}`;
  }
}

export const EMAIL_STATE_LABELS: Record<EmailSendState, string> = {
  waiting: "Waiting",
  sending: "Sending…",
  sent: "Sent",
  failed: "Not sent",
  uncertain: "Uncertain",
  cancelled: "Cancelled",
};
