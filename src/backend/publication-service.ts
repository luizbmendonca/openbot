import { createHash, randomUUID } from "node:crypto";
import type {
  ConversationSendPreview,
  EmailBoard,
  EmailConnectInput,
  EmailSend,
  EmailSendSource,
  EmailSendTrigger,
  EmailWaitingFor,
} from "../shared/email";
import { groupEmailFooter } from "../shared/groups";
import { workflowEmailKey } from "../shared/workflows";
import {
  type SentMailboxFactory,
  type SentMatch,
  type SmtpPort,
  SmtpSendError,
  scrubSecret,
} from "./gmail-transport";
import type { PublicationState, PublicationStore, StoredConnector } from "./publication-store";
import { type SecretVault, vaultAllowsSecrets } from "./secret-vault";

/** Reads replies from the agents' conversations. Implemented in main over the agent service. */
export interface ConversationReplyPort {
  /** The text of a completed, non-commentary assistant message; null for anything else. */
  assistantReply(
    botId: string,
    messageId: string,
  ): Promise<{ text: string; turnId: string | null } | null>;
  botName(botId: string): string | null;
}

export interface PublicationServiceOptions {
  vault: SecretVault;
  smtp: SmtpPort;
  sentMailbox: SentMailboxFactory;
  replies: ConversationReplyPort;
  clock?: () => number;
  /** OPENBOT_ALLOW_BASIC_SECRET=1: accept a basic (unencrypted) vault. End-to-end runs only. */
  allowBasicSecret?: boolean;
  log?: (message: string) => void;
}

/** What a routine send is created from (spec 3b): one occurrence delivered to the agent. */
export interface RoutineSendInput {
  routineId: string;
  routineName: string;
  occurrenceId: string;
  trigger: EmailSendTrigger;
  identity: string;
  botId: string;
  /** The request delivered to the agent's mailbox, if known. */
  mailboxMessageId: string | null;
}

/** What a workflow result send is created from: one completed run and its result. */
export interface WorkflowSendInput {
  workflowId: string;
  workflowName: string;
  runId: string;
  /** The step's agent. */
  botId: string;
  /** The run's result, sent as it is. */
  text: string;
}

/** What a group's confirmed email send is created from: the card the person confirmed. */
export interface GroupSendInput {
  groupId: string;
  groupTitle: string;
  actionId: string;
  proposedBy: string;
  recipients: string[];
  subject: string;
  body: string;
}

/** local@label.label…: domain labels never start or end with a hyphen. */
const ACCOUNT =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const MAX_TEXT = 200_000;
const NO_CONNECTOR = "Connect a Gmail account first.";
const WAITING_CONNECTOR = "Waiting for a connected Gmail account.";
/** Receipts whose Gmail id is looked up per run, least recently looked up first. */
const MAX_RECEIPT_LOOKUPS = 20;
/** A receipt whose Gmail id was looked up this recently is not looked up again by a run. */
const RECEIPT_LOOKUP_INTERVAL_MS = 60 * 60 * 1000;
const NOT_A_REPLY = "Only a completed reply from the agent can be sent by email.";
const UNREADABLE_SECRET =
  "Not sent: Bastion can't read the saved app password. Disconnect and connect Gmail again.";
const NOT_FOUND = "Not found in Gmail. If the email did not arrive, you can send it again.";
const NOT_FOUND_YET =
  "Not found yet; Gmail may still be indexing. Check again in a couple of minutes.";
/** Gmail's search can lag behind a send: only a lookup this long after it counts as not found. */
export const GMAIL_INDEX_GRACE_MS = 2 * 60_000;

export function conversationSendKey(botId: string, messageId: string): string {
  return `conversation.${botId}.${messageId}`;
}

/** The same key as the routine's mailbox delivery: one occurrence, one email. */
export function routineSendKey(routineId: string, occurrenceId: string): string {
  return `routine.${routineId}.${occurrenceId}`;
}

/** One confirmed group action, one email. */
export function groupSendKey(groupId: string, actionId: string): string {
  return `group.${groupId}.${actionId}`;
}

/** Where a send goes: the account itself, or a group send's confirmed recipients. */
export function sendDestination(send: Pick<EmailSend, "source">, account: string): string {
  return send.source.kind === "group" ? send.source.recipients.join(", ") : account;
}

/** One run of a workflow, one email; the same key the run carries as emailKey. */
export const workflowSendKey = workflowEmailKey;

export function textDigest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Fixed per key, so Gmail can be searched for exactly this send. */
export function rfcMessageIdFor(key: string, account: string): string {
  const domain = account.slice(account.lastIndexOf("@") + 1).toLowerCase();
  return `<bastion.${textDigest(key).slice(0, 40)}@${domain}>`;
}

const TRIGGER_NAMES: Record<EmailSendTrigger, string> = {
  manual: "manual run",
  schedule: "daily schedule",
  webhook: "webhook",
};

/** Subject and body: the reply verbatim, then a signature naming where it came from. */
export function composeEmail(
  source: EmailSendSource,
  text: string,
  createdAt: string,
): { subject: string; body: string } {
  if (source.kind === "conversation") {
    return {
      subject: `Bastion: reply from ${source.botName}`,
      body: `${text}\n\n-- \nSent by Bastion from your conversation with ${source.botName} (sent by hand, ${stamp(createdAt)}).\n`,
    };
  }
  if (source.kind === "group") {
    return {
      subject: source.subject,
      body: `${text}\n\n${groupEmailFooter(source.groupTitle, source.proposedBy, stamp(createdAt))}\n`,
    };
  }
  if (source.kind === "workflow") {
    return {
      subject: `Bastion: ${source.workflowName} (workflow result, ${stamp(createdAt)})`,
      body: `${text}\n\n-- \nSent by Bastion: result of a run of the workflow "${source.workflowName}" (run ${source.runId}).\n`,
    };
  }
  const trigger = TRIGGER_NAMES[source.trigger];
  return {
    subject: `Bastion: ${source.routineName} (${trigger}, ${stamp(createdAt)})`,
    body: `${text}\n\n-- \nSent by Bastion: result of the routine "${source.routineName}", ${trigger} ${source.identity}.\n`,
  };
}

function stamp(iso: string): string {
  return `${iso.slice(0, 16).replace("T", " ")} UTC`;
}

/**
 * Sends results to the person's own Gmail, at most once each. The app holds the credential; the
 * agent never sees it. A send is persisted as `sending` before SMTP starts; an ambiguous outcome
 * stays `uncertain` until Gmail is checked, and only a send Gmail does not have can go again.
 */
export class PublicationService {
  readonly #store: PublicationStore;
  readonly #vault: SecretVault;
  readonly #smtp: SmtpPort;
  readonly #sentMailbox: SentMailboxFactory;
  readonly #replies: ConversationReplyPort;
  readonly #clock: () => number;
  readonly #allowBasic: boolean;
  readonly #log: (message: string) => void;
  readonly #listeners = new Set<(board: EmailBoard) => void>();
  readonly #inFlight = new Set<Promise<unknown>>();
  #stopped = false;
  #fillingReceipts = false;
  #refillReceipts = false;
  /** When each receipt's Gmail id was last looked up by #fillReceipts (clock ms, this session). */
  readonly #receiptLookedUpAt = new Map<string, number>();

  constructor(store: PublicationStore, options: PublicationServiceOptions) {
    this.#store = store;
    this.#vault = options.vault;
    this.#smtp = options.smtp;
    this.#sentMailbox = options.sentMailbox;
    this.#replies = options.replies;
    this.#clock = options.clock ?? Date.now;
    this.#allowBasic = options.allowBasicSecret ?? false;
    this.#log = options.log ?? ((message) => console.error(message));
  }

  onChanged(listener: (board: EmailBoard) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  board(): EmailBoard {
    const { connector, sends } = this.#store.state;
    return structuredClone({
      connector: connector
        ? {
            account: connector.account,
            vaultKind: connector.vaultKind,
            verifiedAt: connector.verifiedAt,
          }
        : null,
      sends: [...sends].reverse(),
    });
  }

  send(sendId: string): EmailSend | null {
    const send = this.#store.state.sends.find((item) => item.id === sendId);
    return send ? structuredClone(send) : null;
  }

  sendByKey(key: string): EmailSend | null {
    const send = this.#store.state.sends.find((item) => item.key === key);
    return send ? structuredClone(send) : null;
  }

  /**
   * Resumes what a restart left: waiting sends with a connector, then uncertain sends, then the
   * Gmail id of sent receipts that never got one.
   */
  async start(): Promise<void> {
    const sends = this.#store.state.sends;
    for (const send of sends.filter(isWaitingConnector)) {
      this.#background(this.#resumeWaiting(send.id));
    }
    for (const send of sends.filter((item) => item.state === "uncertain")) {
      this.#background(this.reconcile(send.id));
    }
    this.#fillReceipts();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await this.idle();
  }

  /** Settles every background send and lookup started so far. */
  async idle(): Promise<void> {
    while (this.#inFlight.size) await Promise.allSettled([...this.#inFlight]);
  }

  async connect(input: EmailConnectInput): Promise<EmailBoard> {
    const account = typeof input?.account === "string" ? input.account.trim().toLowerCase() : "";
    const secret =
      typeof input?.appPassword === "string" ? input.appPassword.replace(/\s+/g, "") : "";
    if (!ACCOUNT.test(account) || account.length > 254) {
      throw new Error("Enter the Gmail address of the account.");
    }
    if (!secret || secret.length > 256) throw new Error("Enter the app password.");
    const kind = this.#vault.kind();
    if (!vaultAllowsSecrets(kind, this.#allowBasic)) {
      throw new Error(
        kind === "none"
          ? "This computer offers no secure storage for the app password, so Bastion won't save it."
          : "Only unencrypted storage is available for the app password on this computer, so Bastion won't save it.",
      );
    }
    try {
      await this.#smtp.verify(account, secret);
      await this.#sentMailbox(account, secret).verify();
    } catch (error) {
      throw new Error(scrubSecret(messageOf(error), secret, account));
    }
    const secretCipher = this.#vault.encrypt(secret);
    const verifiedAt = this.#now();
    await this.#store.update((state) => {
      state.connector = { account, secretCipher, vaultKind: kind, verifiedAt };
      // A confirmation proposed another account: the account it was for goes as approved; any
      // other account is proposed instead, so the review matches what is connected now.
      for (const send of state.sends) {
        if (send.state !== "waiting" || send.waitingFor !== "confirmation") continue;
        if (send.account === null || send.account === account) {
          send.waitingFor = "connector";
          send.proposedTo = null;
          send.proposedFrom = null;
          send.detail = WAITING_CONNECTOR;
        } else {
          send.proposedTo = sendDestination(send, account);
          send.proposedFrom = account;
          send.detail = confirmationDetail(send, account);
        }
        send.updatedAt = this.#now();
      }
    });
    this.#emit();
    // What was waiting for an account goes now; what was uncertain is checked.
    for (const send of this.#store.state.sends) {
      if (isWaitingConnector(send)) this.#background(this.#resumeWaiting(send.id));
      else if (send.state === "uncertain" && send.account === account) {
        this.#background(this.reconcile(send.id));
      }
    }
    this.#fillReceipts();
    return this.board();
  }

  /**
   * Looks up the Gmail id of sent receipts of the connected account that have none (fill-in
   * only): one IMAP lookup at a time, at most MAX_RECEIPT_LOOKUPS per run. Receipts looked up
   * within RECEIPT_LOOKUP_INTERVAL_MS are skipped; never looked up first, then least recently, then
   * the most recent send, so older receipts are not starved by the same unfound ones.
   */
  #fillReceipts(): void {
    if (this.#fillingReceipts) {
      this.#refillReceipts = true;
      return;
    }
    this.#fillingReceipts = true;
    this.#background(
      (async () => {
        try {
          do {
            this.#refillReceipts = false;
            const account = this.#store.state.connector?.account;
            if (!account || this.#stopped) return;
            const now = this.#clock();
            const lookedUpAt = (id: string): number => this.#receiptLookedUpAt.get(id) ?? -Infinity;
            const ids = this.#store.state.sends
              .filter(
                (send) =>
                  send.state === "sent" &&
                  send.receipt?.gmailId === null &&
                  send.account === account &&
                  now - lookedUpAt(send.id) >= RECEIPT_LOOKUP_INTERVAL_MS,
              )
              .sort(
                (left, right) =>
                  lookedUpAt(left.id) - lookedUpAt(right.id) ||
                  (right.receipt?.acceptedAt ?? "").localeCompare(left.receipt?.acceptedAt ?? ""),
              )
              .slice(0, MAX_RECEIPT_LOOKUPS)
              .map((send) => send.id);
            for (const id of ids) {
              if (this.#stopped || this.#store.state.connector?.account !== account) break;
              this.#receiptLookedUpAt.set(id, this.#clock());
              try {
                await this.reconcile(id);
              } catch (error) {
                this.#log(`Unable to look up a sent email in Gmail: ${messageOf(error)}`);
              }
            }
          } while (this.#refillReceipts);
        } finally {
          this.#fillingReceipts = false;
        }
      })(),
    );
  }

  /** Forgets the credential. Sends stay as they are; nothing is dispatched until a reconnect. */
  async disconnect(): Promise<EmailBoard> {
    await this.#store.update((state) => {
      state.connector = null;
    });
    this.#emit();
    return this.board();
  }

  async previewConversationSend(
    botId: string,
    messageId: string,
  ): Promise<ConversationSendPreview> {
    const reply = await this.#conversationReply(botId, messageId);
    const source = this.#conversationSource(botId);
    const existing = this.#existingForReply(botId, messageId);
    return {
      to: this.#store.state.connector?.account ?? null,
      subject: composeEmail(source, reply.text, this.#now()).subject,
      text: reply.text,
      sha256: textDigest(reply.text),
      existing,
    };
  }

  /**
   * Sends one reply of a conversation to the connected account. sha256 is the digest of the text
   * and `to` the destination the person reviewed. A second request for the same reply, or for a
   * reply a routine already emails, returns the existing send.
   */
  async sendConversation(
    botId: string,
    messageId: string,
    sha256: string,
    to: string,
  ): Promise<EmailSend> {
    const key = conversationSendKey(botId, messageId);
    const existing = this.#existingForReply(botId, messageId);
    if (existing) return existing;
    const connector = this.#store.state.connector;
    if (!connector) throw new Error(NO_CONNECTOR);
    if (to.trim().toLowerCase() !== connector.account) {
      throw new Error(
        `Gmail is now connected as ${connector.account}, not ${to}. Review the send again.`,
      );
    }
    const reply = await this.#conversationReply(botId, messageId);
    if (textDigest(reply.text) !== sha256) {
      throw new Error("The reply changed since you reviewed it. Review it again.");
    }
    const source = this.#conversationSource(botId);
    const sent = await this.#dispatch((state, bound) => {
      if (bound.account !== connector.account) {
        throw new Error("The connected account changed. Review the send again.");
      }
      if (findExistingForReply(state, botId, messageId)) return null;
      const send = newSend(key, source, botId, this.#now());
      send.replyMessageId = messageId;
      send.text = reply.text;
      send.textSha256 = sha256;
      state.sends.push(send);
      return send;
    });
    return sent ?? (this.#existingForReply(botId, messageId) as EmailSend);
  }

  /** The send of this reply, by hand or by a routine; a cancelled routine send sent nothing. */
  #existingForReply(botId: string, messageId: string): EmailSend | null {
    const send = findExistingForReply(this.#store.state, botId, messageId);
    return send ? structuredClone(send) : null;
  }

  /** Creates the send of a routine occurrence, waiting for the agent's reply. Idempotent per key. */
  async createRoutineSend(input: RoutineSendInput): Promise<EmailSend> {
    const key = routineSendKey(input.routineId, input.occurrenceId);
    const created = await this.#store.update((state) => {
      const existing = state.sends.find((item) => item.key === key);
      if (existing) return structuredClone(existing);
      const send = newSend(
        key,
        {
          kind: "routine",
          routineId: input.routineId,
          routineName: input.routineName,
          occurrenceId: input.occurrenceId,
          trigger: input.trigger,
          identity: input.identity,
        },
        input.botId,
        this.#now(),
      );
      send.mailboxMessageId = input.mailboxMessageId;
      // Bound to the account connected when the routine produced it.
      send.account = state.connector?.account ?? null;
      send.to = send.account;
      send.waitingFor = "reply";
      send.detail = "Waiting for the agent's reply.";
      state.sends.push(send);
      return structuredClone(send);
    });
    this.#emit();
    return created;
  }

  /**
   * Creates the send of a workflow run's result, with the text frozen, and sends it to the
   * connected account, or leaves it waiting for one. Idempotent per key: a second call for the
   * same run returns the send that exists, whatever its state, and dispatches nothing. Activating
   * the workflow version approved the send, so nobody is asked again.
   */
  async createWorkflowSend(input: WorkflowSendInput): Promise<EmailSend> {
    const key = workflowSendKey(input.workflowId, input.runId);
    const { send: created, isNew } = await this.#store.update((state) => {
      const existing = state.sends.find((item) => item.key === key);
      if (existing) return { send: structuredClone(existing), isNew: false };
      const send = newSend(
        key,
        {
          kind: "workflow",
          workflowId: input.workflowId,
          workflowName: input.workflowName,
          runId: input.runId,
        },
        input.botId,
        this.#now(),
      );
      // Bound to the account connected when the run produced it, like a routine send.
      send.account = state.connector?.account ?? null;
      send.to = send.account;
      if (!input.text.trim()) {
        send.state = "cancelled";
        send.detail = "The result had no text to send.";
      } else if (input.text.length > MAX_TEXT) {
        send.state = "cancelled";
        send.detail = "The result is too long to send by email.";
      } else {
        send.text = input.text;
        send.textSha256 = textDigest(input.text);
        send.waitingFor = "connector";
        send.detail = WAITING_CONNECTOR;
      }
      state.sends.push(send);
      return { send: structuredClone(send), isNew: true };
    });
    if (!isNew) return created;
    this.#emit();
    // Persisted first; SMTP and the Gmail lookup run in the background (idle() waits for them).
    if (isWaitingConnector(created)) this.#background(this.#resumeWaiting(created.id));
    return created;
  }

  /**
   * Sends the email a group voice proposed, once the person confirmed its card: to the confirmed
   * recipients, from the connected account. Idempotent per action: a second call returns the send
   * that exists, whatever its state, and dispatches nothing. A send cut by a restart is reconciled
   * like any other (uncertain until Gmail is checked).
   */
  async createGroupSend(input: GroupSendInput): Promise<EmailSend> {
    const key = groupSendKey(input.groupId, input.actionId);
    const existing = this.sendByKey(key);
    if (existing) return existing;
    if (!this.#store.state.connector) throw new Error(NO_CONNECTOR);
    if (!input.body.trim()) throw new Error("The email has no text to send.");
    if (input.body.length > MAX_TEXT) throw new Error("This email is too long to send.");
    if (input.recipients.length === 0 || !input.recipients.every((item) => ACCOUNT.test(item))) {
      throw new Error("The email needs valid recipients.");
    }
    const sent = await this.#dispatch((state) => {
      if (state.sends.some((item) => item.key === key)) return null;
      const send = newSend(
        key,
        {
          kind: "group",
          groupId: input.groupId,
          groupTitle: input.groupTitle,
          actionId: input.actionId,
          proposedBy: input.proposedBy,
          subject: input.subject,
          recipients: [...input.recipients],
        },
        "",
        this.#now(),
      );
      send.text = input.body;
      send.textSha256 = textDigest(input.body);
      state.sends.push(send);
      return send;
    });
    return sent ?? (this.sendByKey(key) as EmailSend);
  }

  /**
   * The agent answered a send waiting for its reply: the text is frozen and the send goes, or
   * waits for a connector or a confirmation. An empty reply cancels it.
   */
  async replyReady(
    key: string,
    reply: { replyMessageId: string; text: string },
  ): Promise<EmailSend> {
    const current = this.sendByKey(key);
    if (!current) throw new Error("Email send not found.");
    if (current.state !== "waiting" || current.waitingFor !== "reply") return current;
    if (!reply.text.trim()) {
      return (await this.cancel(key, "The agent's reply had no text to send.")) ?? current;
    }
    if (reply.text.length > MAX_TEXT) {
      return (await this.cancel(key, "The agent's reply is too long to send by email.")) ?? current;
    }
    const frozen = await this.#store.update((state) => {
      const send = requireSend(state, current.id);
      if (send.state !== "waiting" || send.waitingFor !== "reply") return false;
      send.replyMessageId = reply.replyMessageId;
      send.updatedAt = this.#now();
      // The person already emailed this reply by hand: the routine doesn't email it again.
      const byHand = state.sends.some(
        (item) =>
          item.kind === "conversation" &&
          item.botId === send.botId &&
          item.replyMessageId === reply.replyMessageId &&
          item.state !== "cancelled",
      );
      if (byHand) {
        send.state = "cancelled";
        send.waitingFor = null;
        send.detail = "Already emailed by hand.";
        return false;
      }
      send.text = reply.text;
      send.textSha256 = textDigest(reply.text);
      send.waitingFor = "connector";
      send.detail = WAITING_CONNECTOR;
      return true;
    });
    this.#emit();
    // The text is frozen and persisted; SMTP and the Gmail lookup run in the background (idle()
    // waits for them), so the agent's turn never waits for the network.
    if (frozen) this.#background(this.#resumeWaiting(current.id));
    return this.send(current.id) as EmailSend;
  }

  /**
   * Cancels a send that is still waiting (failed turn, deleted routine or agent). With waitingFor,
   * only a send still waiting for that.
   */
  async cancel(
    key: string,
    reason: string,
    waitingFor?: EmailWaitingFor,
  ): Promise<EmailSend | null> {
    const result = await this.#store.update((state) => {
      const send = state.sends.find((item) => item.key === key);
      if (send?.state !== "waiting" || (waitingFor && send.waitingFor !== waitingFor)) {
        return send ? structuredClone(send) : null;
      }
      send.state = "cancelled";
      send.waitingFor = null;
      send.detail = reason;
      send.updatedAt = this.#now();
      return structuredClone(send);
    });
    this.#emit();
    return result;
  }

  /**
   * The person reviewed the text and the destination `to` and accepts sending from the connected
   * account. Two separate checks: the account connected now must be the one proposed (it changed
   * since the review: nothing is sent), and the reviewed `to` must be where the send goes, the
   * account itself or, for a group send, its confirmed recipients.
   */
  async confirm(sendId: string, sha256: string, to: string): Promise<EmailSend> {
    const reviewed =
      typeof to === "string"
        ? to
            .split(",")
            .map((item) => item.trim().toLowerCase())
            .filter(Boolean)
            .join(", ")
        : "";
    const sent = await this.#dispatch((state, connector) => {
      const send = requireSend(state, sendId);
      if (send.state !== "waiting" || send.waitingFor !== "confirmation") {
        throw new Error("This send is not waiting for a confirmation.");
      }
      if (send.textSha256 !== sha256) {
        throw new Error("The text changed since you reviewed it. Review it again.");
      }
      // Stored before proposedFrom existed: a non-group send's proposedTo was the account.
      const proposedFrom =
        send.proposedFrom ?? (send.source.kind === "group" ? null : send.proposedTo);
      if (proposedFrom !== null && proposedFrom !== connector.account) {
        throw new Error(
          `Gmail is now connected as ${connector.account}, not ${proposedFrom}. Review it again.`,
        );
      }
      const destination = sendDestination(send, connector.account);
      if (reviewed !== send.proposedTo || reviewed !== destination) {
        throw new Error(
          `This send now goes to ${send.proposedTo ?? destination}, not ${reviewed || "the address you reviewed"}. Review it again.`,
        );
      }
      send.account = connector.account;
      send.to = sendDestination(send, connector.account);
      return send;
    });
    return sent as EmailSend;
  }

  /** Sends again a send that failed without being sent. */
  async retry(sendId: string): Promise<EmailSend> {
    const connector = this.#store.state.connector;
    if (!connector) throw new Error(NO_CONNECTOR);
    const current = requireSend(this.#store.state, sendId);
    if (current.state !== "failed") throw new Error("Only a send that failed can be retried.");
    if (current.account !== null && current.account !== connector.account) {
      return await this.#needConfirmation(sendId, connector.account, ["failed"]);
    }
    const sent = await this.#dispatch((state, bound) => {
      const send = requireSend(state, sendId);
      if (send.state !== "failed") throw new Error("Only a send that failed can be retried.");
      if (send.account !== null && send.account !== bound.account) {
        throw new Error("The connected account changed. Try again.");
      }
      return send;
    });
    return sent as EmailSend;
  }

  /** After Gmail had no trace of an uncertain send, the person says it did not arrive. */
  async declareNotSent(sendId: string): Promise<EmailSend> {
    const sent = await this.#dispatch((state, connector) => {
      const send = requireSend(state, sendId);
      if (send.state !== "uncertain" || send.notFoundAt === null) {
        throw new Error("Check Gmail first: only a send Gmail doesn't have can be sent again.");
      }
      if (send.account !== connector.account) {
        throw new Error(`Reconnect ${send.account} to send this again.`);
      }
      return send;
    });
    return sent as EmailSend;
  }

  /**
   * Looks for an uncertain send in the account's mail by its Message-ID: found means sent (never
   * resent); not found allows declareNotSent. Also fills the Gmail id of a sent receipt.
   */
  async reconcile(sendId: string): Promise<EmailSend> {
    const send = requireSend(this.#store.state, sendId);
    const fillsReceipt = send.state === "sent" && send.receipt?.gmailId === null;
    if (send.state !== "uncertain" && !fillsReceipt) {
      throw new Error("Only an uncertain send can be checked in Gmail.");
    }
    const connector = this.#store.state.connector;
    if (!connector || connector.account !== send.account || !send.rfcMessageId) {
      if (send.state !== "uncertain") return structuredClone(send);
      return await this.#annotate(sendId, `Reconnect ${send.account} to check Gmail.`);
    }
    const secret = this.#decrypt(connector);
    if (secret === null) {
      if (send.state !== "uncertain") return structuredClone(send);
      return await this.#annotate(sendId, UNREADABLE_SECRET.replace("Not sent: ", ""));
    }
    // A lookup that started before a new attempt says nothing about that attempt.
    const attemptsBefore = send.attempts;
    const lookupStartedAt = this.#clock();
    let matches: SentMatch[];
    try {
      matches = await this.#sentMailbox(connector.account, secret).findByMessageId(
        send.rfcMessageId,
      );
    } catch (error) {
      if (send.state !== "uncertain") return structuredClone(send);
      return await this.#annotate(
        sendId,
        `Could not check Gmail: ${scrubSecret(messageOf(error), secret, connector.account)}`,
      );
    }
    const found = matchingReceipt(matches, send.rfcMessageId, connector.account, send.to ?? "");
    const updated = await this.#store.update((state) => {
      const current = requireSend(state, sendId);
      if (found && current.state === "uncertain") {
        current.state = "sent";
        current.detail = "Found in Gmail; not sent again.";
        current.notFoundAt = null;
        current.receipt = {
          account: connector.account,
          to: current.to ?? connector.account,
          acceptedAt: found.internalDate ?? this.#now(),
          gmailId: found.gmailId,
        };
      } else if (found && current.state === "sent" && current.receipt) {
        current.receipt.gmailId = found.gmailId;
      } else if (!found && current.state === "uncertain" && current.attempts === attemptsBefore) {
        const lastAttempt = current.lastAttemptAt ? Date.parse(current.lastAttemptAt) : Number.NaN;
        const settled =
          Number.isNaN(lastAttempt) || lookupStartedAt - lastAttempt >= GMAIL_INDEX_GRACE_MS;
        current.detail = settled ? NOT_FOUND : NOT_FOUND_YET;
        current.notFoundAt = settled ? this.#now() : null;
      } else {
        return structuredClone(current);
      }
      current.updatedAt = this.#now();
      return structuredClone(current);
    });
    this.#emit();
    return updated;
  }

  async #resumeWaiting(sendId: string): Promise<EmailSend> {
    const connector = this.#store.state.connector;
    const send = requireSend(this.#store.state, sendId);
    if (!isWaitingConnector(send) || !connector) return structuredClone(send);
    if (send.account !== null && send.account !== connector.account) {
      return await this.#needConfirmation(sendId, connector.account, ["waiting"]);
    }
    const sent = await this.#dispatch((state, bound) => {
      const current = requireSend(state, sendId);
      if (!isWaitingConnector(current)) return null;
      if (current.account !== null && current.account !== bound.account) return null;
      return current;
    });
    return sent ?? (this.send(sendId) as EmailSend);
  }

  async #needConfirmation(
    sendId: string,
    connected: string,
    from: EmailSend["state"][],
  ): Promise<EmailSend> {
    const updated = await this.#store.update((state) => {
      const send = requireSend(state, sendId);
      if (!from.includes(send.state)) return structuredClone(send);
      send.state = "waiting";
      send.waitingFor = "confirmation";
      send.proposedTo = sendDestination(send, connected);
      send.proposedFrom = connected;
      send.detail = confirmationDetail(send, connected);
      send.updatedAt = this.#now();
      return structuredClone(send);
    });
    this.#emit();
    return updated;
  }

  /**
   * Moves the send chosen by `select` to `sending`, persists it, and only then talks to SMTP.
   * select runs inside the store update: it validates the state and may create the send; null
   * means there is nothing to send.
   */
  async #dispatch(
    select: (state: PublicationState, connector: StoredConnector) => EmailSend | null,
  ): Promise<EmailSend | null> {
    if (this.#stopped) throw new Error("Bastion is closing. Try again after it restarts.");
    const connector = this.#store.state.connector;
    if (!connector) throw new Error(NO_CONNECTOR);
    const secret = this.#decrypt(connector);
    const started = await this.#store.update((state) => {
      if (state.connector?.account !== connector.account) {
        throw new Error("The connected account changed. Try again.");
      }
      const send = select(state, connector);
      if (!send) return null;
      const now = this.#now();
      send.updatedAt = now;
      send.waitingFor = null;
      send.proposedTo = null;
      send.proposedFrom = null;
      send.notFoundAt = null;
      if (secret === null) {
        send.state = "failed";
        send.detail = UNREADABLE_SECRET;
        return { send: structuredClone(send), transmit: false };
      }
      send.account ??= connector.account;
      send.to = sendDestination(send, send.account);
      send.rfcMessageId ??= rfcMessageIdFor(send.key, send.account);
      send.state = "sending";
      send.detail = null;
      send.attempts += 1;
      send.lastAttemptAt = now;
      return { send: structuredClone(send), transmit: true };
    });
    if (!started) return null;
    this.#emit();
    if (!started.transmit || secret === null) return started.send;
    const run = this.#transmit(started.send, secret);
    this.#track(run);
    return await run;
  }

  async #transmit(send: EmailSend, secret: string): Promise<EmailSend> {
    const account = send.account as string;
    const to = send.to as string;
    const { subject, body } = composeEmail(send.source, send.text ?? "", send.createdAt);
    let acceptedAt: string;
    try {
      ({ acceptedAt } = await this.#smtp.send({
        account,
        secret,
        to,
        messageId: send.rfcMessageId as string,
        subject,
        text: body,
        date: new Date(this.#clock()),
      }));
    } catch (error) {
      const outcome = error instanceof SmtpSendError ? error.outcome : "uncertain";
      const reason = scrubSecret(messageOf(error), secret, account);
      const failed = await this.#store.update((state) => {
        const current = requireSend(state, send.id);
        current.state = outcome === "not-sent" ? "failed" : "uncertain";
        current.detail =
          outcome === "not-sent"
            ? `Not sent: ${reason}`
            : `Gmail may have received it (${reason}). Check Gmail before sending again.`;
        current.updatedAt = this.#now();
        return structuredClone(current);
      });
      this.#emit();
      return failed;
    }
    await this.#store.update((state) => {
      const current = requireSend(state, send.id);
      current.state = "sent";
      current.detail = null;
      current.receipt = { account, to, acceptedAt, gmailId: null };
      current.updatedAt = this.#now();
    });
    this.#emit();
    // The receipt is already stored; the Gmail id is a best-effort lookup (indexing can lag).
    try {
      return await this.reconcile(send.id);
    } catch (error) {
      this.#log(
        `Unable to look up a sent email in Gmail: ${scrubSecret(messageOf(error), secret)}`,
      );
      return this.send(send.id) as EmailSend;
    }
  }

  async #annotate(sendId: string, detail: string): Promise<EmailSend> {
    const updated = await this.#store.update((state) => {
      const send = requireSend(state, sendId);
      if (send.state !== "uncertain") return structuredClone(send);
      send.detail = detail;
      send.notFoundAt = null;
      send.updatedAt = this.#now();
      return structuredClone(send);
    });
    this.#emit();
    return updated;
  }

  async #conversationReply(botId: string, messageId: string): Promise<{ text: string }> {
    const reply = await this.#replies.assistantReply(botId, messageId);
    if (!reply?.text.trim()) throw new Error(NOT_A_REPLY);
    if (reply.text.length > MAX_TEXT) throw new Error("This reply is too long to send by email.");
    return reply;
  }

  #conversationSource(botId: string): EmailSendSource {
    return { kind: "conversation", botId, botName: this.#replies.botName(botId) ?? "an agent" };
  }

  #decrypt(connector: StoredConnector): string | null {
    try {
      const secret = this.#vault.decrypt(connector.secretCipher);
      return secret ? secret : null;
    } catch {
      return null;
    }
  }

  #background(run: Promise<unknown>): void {
    this.#track(
      run.catch((error) => this.#log(`Email publication task failed: ${messageOf(error)}`)),
    );
  }

  #track(run: Promise<unknown>): void {
    const tracked = run.then(
      () => undefined,
      () => undefined,
    );
    this.#inFlight.add(tracked);
    void tracked.finally(() => this.#inFlight.delete(tracked));
  }

  #now(): string {
    return new Date(this.#clock()).toISOString();
  }

  #emit(): void {
    const board = this.board();
    for (const listener of this.#listeners) listener(board);
  }
}

function newSend(key: string, source: EmailSendSource, botId: string, stamp: string): EmailSend {
  return {
    id: randomUUID(),
    key,
    kind: source.kind,
    source,
    botId,
    mailboxMessageId: null,
    replyMessageId: null,
    text: null,
    textSha256: null,
    account: null,
    to: null,
    proposedTo: null,
    proposedFrom: null,
    rfcMessageId: null,
    state: "waiting",
    waitingFor: null,
    detail: null,
    attempts: 0,
    lastAttemptAt: null,
    notFoundAt: null,
    receipt: null,
    createdAt: stamp,
    updatedAt: stamp,
  };
}

function confirmationDetail(
  send: Pick<EmailSend, "account" | "source">,
  connected: string,
): string {
  if (send.source.kind === "group") {
    return `This send was from ${send.account}; Gmail is now connected as ${connected}. Review it to send from ${connected} to ${sendDestination(send, connected)}.`;
  }
  return `This send was for ${send.account}; Gmail is now connected as ${connected}. Review it to send to ${connected}.`;
}

function isWaitingConnector(send: EmailSend): boolean {
  return send.state === "waiting" && send.waitingFor === "connector";
}

function requireSend(state: Readonly<PublicationState>, sendId: string): EmailSend {
  const send = state.sends.find((item) => item.id === sendId);
  if (!send) throw new Error("Email send not found.");
  return send;
}

function findExistingForReply(
  state: Readonly<PublicationState>,
  botId: string,
  messageId: string,
): EmailSend | null {
  const key = conversationSendKey(botId, messageId);
  return (
    state.sends.find((item) => item.key === key) ??
    state.sends.find(
      (item) =>
        item.botId === botId && item.replyMessageId === messageId && item.state !== "cancelled",
    ) ??
    null
  );
}

/**
 * For comparison only: Gmail ignores dots and a +tag in the local part, and googlemail.com is
 * gmail.com, so a header Gmail rewrote still matches the account.
 */
export function normalizeGmailAddress(address: string): string {
  const value = address.trim().toLowerCase();
  const at = value.lastIndexOf("@");
  if (at < 0) return value;
  let local = value.slice(0, at);
  let domain = value.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "gmail.com") {
    local = local.split("+")[0].replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

function sameAddress(left: string, right: string): boolean {
  return normalizeGmailAddress(left) === normalizeGmailAddress(right);
}

function bareMessageId(value: string): string {
  return value.trim().replace(/^<|>$/g, "").toLowerCase();
}

/** Message-ID, From and To must all match; of several copies the lowest Gmail id wins. */
export function matchingReceipt(
  matches: SentMatch[],
  rfcMessageId: string,
  account: string,
  to: string,
): SentMatch | null {
  const exact = matches.filter(
    (match) =>
      bareMessageId(match.messageId) === bareMessageId(rfcMessageId) &&
      match.from.some((address) => sameAddress(address, account)) &&
      to
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
        .every((wanted) => match.to.some((address) => sameAddress(address, wanted))),
  );
  exact.sort((left, right) => compareGmailIds(left.gmailId, right.gmailId));
  return exact[0] ?? null;
}

function compareGmailIds(left: string | null, right: string | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    const difference = BigInt(left) - BigInt(right);
    return difference < 0n ? -1 : difference > 0n ? 1 : 0;
  }
  return left.localeCompare(right);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
