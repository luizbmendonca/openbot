import { ImapFlow, type ImapFlowOptions } from "imapflow";
import MailComposer from "nodemailer/lib/mail-composer";
import SMTPConnection from "nodemailer/lib/smtp-connection";
import { isRecord } from "./protocol";

/** One mail server. `insecure` (plain, unverified) exists only for local fakes set through env. */
export interface MailEndpoint {
  host: string;
  port: number;
  secure: boolean;
  insecure: boolean;
}

export interface GmailEndpoints {
  smtp: MailEndpoint;
  imap: MailEndpoint;
}

/**
 * smtp.gmail.com:465 and imap.gmail.com:993 over TLS. Only when allowOverrides (development and
 * end-to-end runs, never an installed build) do OPENBOT_GMAIL_SMTP / OPENBOT_GMAIL_IMAP
 * ("host:port") point them at local fakes and OPENBOT_GMAIL_INSECURE=1 drop TLS for those.
 */
export function gmailEndpoints(
  env: NodeJS.ProcessEnv = process.env,
  allowOverrides = false,
): GmailEndpoints {
  const insecure = allowOverrides && env.OPENBOT_GMAIL_INSECURE === "1";
  return {
    smtp: endpoint(
      allowOverrides ? env.OPENBOT_GMAIL_SMTP : undefined,
      "smtp.gmail.com",
      465,
      insecure,
    ),
    imap: endpoint(
      allowOverrides ? env.OPENBOT_GMAIL_IMAP : undefined,
      "imap.gmail.com",
      993,
      insecure,
    ),
  };
}

function endpoint(
  override: string | undefined,
  host: string,
  port: number,
  insecure: boolean,
): MailEndpoint {
  if (!override) return { host, port, secure: true, insecure: false };
  const match = /^(.+):(\d{1,5})$/.exec(override.trim());
  if (!match) throw new Error(`Invalid mail endpoint override: ${override}`);
  return { host: match[1], port: Number(match[2]), secure: !insecure, insecure };
}

/**
 * Removes the credential from text that may reach the person, a log or a file: the exact value,
 * its spaced and unspaced forms (Google shows app passwords in groups of four) and its base64
 * forms as sent by AUTH PLAIN/LOGIN.
 */
export function scrubSecret(text: string, secret: string, account = ""): string {
  if (!secret) return text;
  const unspaced = secret.replace(/\s+/g, "");
  const forms = new Set<string>([secret, unspaced]);
  if (unspaced.length > 4) forms.add(unspaced.replace(/(.{4})(?=.)/g, "$1 "));
  forms.add(Buffer.from(unspaced).toString("base64"));
  if (account) forms.add(Buffer.from(`\u0000${account}\u0000${unspaced}`).toString("base64"));
  let result = text;
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    if (form.length >= 4) result = result.split(form).join("••••");
  }
  return result;
}

export type SmtpStage = "connect" | "auth" | "send";
export type SmtpOutcome = "not-sent" | "uncertain";

/**
 * not-sent: the failure happened before the message could be handed over (connect, TLS, AUTH) or
 * the server answered with an explicit 4xx/5xx reply. Anything else after the send started — a
 * reset, a close, a timeout without a reply — may have been accepted: uncertain.
 */
export function classifySmtpError(stage: SmtpStage, error: unknown): SmtpOutcome {
  if (stage === "connect" || stage === "auth") return "not-sent";
  const code = responseCodeOf(error);
  if (code !== null && code >= 400 && code < 600) return "not-sent";
  return "uncertain";
}

function responseCodeOf(error: unknown): number | null {
  if (!isRecord(error)) return null;
  const code = error.responseCode;
  return typeof code === "number" && Number.isInteger(code) ? code : null;
}

export class SmtpSendError extends Error {
  readonly outcome: SmtpOutcome;
  readonly stage: SmtpStage;
  readonly responseCode: number | null;

  constructor(
    outcome: SmtpOutcome,
    stage: SmtpStage,
    message: string,
    responseCode: number | null,
  ) {
    super(message);
    this.name = "SmtpSendError";
    this.outcome = outcome;
    this.stage = stage;
    this.responseCode = responseCode;
  }
}

export interface SmtpSendInput {
  account: string;
  secret: string;
  to: string;
  messageId: string;
  subject: string;
  text: string;
  date: Date;
}

export interface SmtpAccepted {
  acceptedAt: string;
  response: string;
}

/** The SMTP side of the connector. send() rejects only with SmtpSendError. */
export interface SmtpPort {
  /** Logs in and out. Rejects with a scrubbed message when the server refuses. */
  verify(account: string, secret: string): Promise<void>;
  send(input: SmtpSendInput): Promise<SmtpAccepted>;
}

/** Builds the RFC 5322 message: plain UTF-8 text, fixed Message-ID, from and to the account. */
export async function buildMessage(input: Omit<SmtpSendInput, "secret">): Promise<Buffer> {
  const composer = new MailComposer({
    from: input.account,
    to: input.to,
    subject: input.subject,
    text: input.text,
    messageId: input.messageId,
    date: input.date,
    textEncoding: "quoted-printable",
  });
  return await new Promise<Buffer>((resolve, reject) => {
    composer.compile().build((error, message) => {
      if (error) reject(error);
      else resolve(message);
    });
  });
}

const SMTP_TIMEOUTS = { connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000 };

export class GmailSmtp implements SmtpPort {
  readonly #endpoint: MailEndpoint;

  constructor(endpoint: MailEndpoint) {
    this.#endpoint = endpoint;
  }

  async verify(account: string, secret: string): Promise<void> {
    try {
      await this.#session(account, secret, async () => undefined);
    } catch (error) {
      if (error instanceof SmtpSendError) throw new Error(describeLoginFailure(error));
      throw error;
    }
  }

  async send(input: SmtpSendInput): Promise<SmtpAccepted> {
    let raw: Buffer;
    try {
      raw = await buildMessage(input);
    } catch (error) {
      throw new SmtpSendError(
        "not-sent",
        "connect",
        scrubSecret(messageOf(error), input.secret, input.account),
        null,
      );
    }
    return await this.#session(
      input.account,
      input.secret,
      (connection) =>
        new Promise<SmtpAccepted>((resolve, reject) => {
          connection.send(
            { from: input.account, to: envelopeRecipients(input.to) },
            raw,
            (error, info) => {
              if (error) reject(error);
              else
                resolve({ acceptedAt: new Date().toISOString(), response: info?.response ?? "" });
            },
          );
        }),
    );
  }

  async #session<T>(
    account: string,
    secret: string,
    work: (connection: SMTPConnection) => Promise<T>,
  ): Promise<T> {
    const endpoint = this.#endpoint;
    const connection = new SMTPConnection({
      host: endpoint.host,
      port: endpoint.port,
      secure: endpoint.secure,
      ignoreTLS: endpoint.insecure,
      tls: endpoint.insecure ? { rejectUnauthorized: false } : { servername: endpoint.host },
      logger: false,
      debug: false,
      ...SMTP_TIMEOUTS,
    });
    let stage: SmtpStage = "connect";
    // An 'error' or a silent close can come instead of a callback: both settle the current step.
    const broken = new Promise<never>((_resolve, reject) => {
      connection.on("error", reject);
      connection.on("end", () => reject(new Error("Connection closed unexpectedly.")));
    });
    broken.catch(() => undefined);
    try {
      await Promise.race([
        new Promise<void>((resolve, reject) =>
          connection.connect((error) => (error ? reject(error) : resolve())),
        ),
        broken,
      ]);
      stage = "auth";
      await Promise.race([
        new Promise<void>((resolve, reject) =>
          connection.login({ user: account, pass: secret }, (error) =>
            error ? reject(error) : resolve(),
          ),
        ),
        broken,
      ]);
      stage = "send";
      const result = await Promise.race([work(connection), broken]);
      connection.quit();
      return result;
    } catch (error) {
      connection.close();
      throw new SmtpSendError(
        classifySmtpError(stage, error),
        stage,
        scrubSecret(messageOf(error), secret, account),
        responseCodeOf(error),
      );
    }
  }
}

function describeLoginFailure(error: SmtpSendError): string {
  if (error.stage === "auth" || error.responseCode === 535) {
    return `Gmail refused the sign-in. Check the address and the app password (it needs 2-Step Verification). ${error.message}`;
  }
  return `Could not reach Gmail's SMTP server: ${error.message}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A message found in the account's mail, as the reconciliation compares it. */
export interface SentMatch {
  gmailId: string | null;
  internalDate: string | null;
  messageId: string;
  from: string[];
  to: string[];
}

/** The IMAP side of the connector: read-only lookups in the account's sent mail. */
export interface SentMailbox {
  /** Logs in and confirms a Sent or All Mail folder exists. */
  verify(): Promise<void>;
  findByMessageId(messageId: string): Promise<SentMatch[]>;
}

export type SentMailboxFactory = (account: string, secret: string) => SentMailbox;

export type ImapClient = Pick<
  ImapFlow,
  | "connect"
  | "logout"
  | "close"
  | "list"
  | "getMailboxLock"
  | "search"
  | "fetchAll"
  | "capabilities"
>;

/** A lookup must fail in seconds, not minutes: an unreachable server leaves the send uncertain. */
export const IMAP_TIMEOUTS = {
  connectionTimeout: 20_000,
  greetingTimeout: 15_000,
  socketTimeout: 60_000,
} as const;

export class ImapSentMailbox implements SentMailbox {
  readonly #endpoint: MailEndpoint;
  readonly #account: string;
  readonly #secret: string;
  readonly #createClient: (options: ImapFlowOptions) => ImapClient;

  constructor(
    endpoint: MailEndpoint,
    account: string,
    secret: string,
    createClient: (options: ImapFlowOptions) => ImapClient = (options) => new ImapFlow(options),
  ) {
    this.#endpoint = endpoint;
    this.#account = account;
    this.#secret = secret;
    this.#createClient = createClient;
  }

  async verify(): Promise<void> {
    await this.#session(async (client) => {
      await this.#sentFolder(client);
    });
  }

  async findByMessageId(messageId: string): Promise<SentMatch[]> {
    return await this.#session(async (client) => {
      const folder = await this.#sentFolder(client);
      const lock = await client.getMailboxLock(folder, { readOnly: true });
      try {
        const bare = messageId.replace(/^<|>$/g, "");
        const query = client.capabilities.has("X-GM-EXT-1")
          ? { gmailraw: `rfc822msgid:${bare}` }
          : { header: { "message-id": bare } };
        const uids = await client.search(query, { uid: true });
        if (!uids || uids.length === 0) return [];
        const messages = await client.fetchAll(
          uids,
          { uid: true, envelope: true, internalDate: true, emailId: true },
          { uid: true },
        );
        return messages.map((message) => ({
          gmailId: message.emailId ?? null,
          internalDate:
            message.internalDate instanceof Date
              ? message.internalDate.toISOString()
              : (message.internalDate ?? null),
          messageId: message.envelope?.messageId ?? "",
          from: (message.envelope?.from ?? []).map((address) => address.address ?? ""),
          to: (message.envelope?.to ?? []).map((address) => address.address ?? ""),
        }));
      } finally {
        lock.release();
      }
    });
  }

  async #sentFolder(client: ImapClient): Promise<string> {
    const folders = await client.list();
    const all = folders.find((folder) => folder.specialUse === "\\All");
    const sent = folders.find((folder) => folder.specialUse === "\\Sent");
    const chosen = all ?? sent;
    if (!chosen) {
      throw new Error(
        "Gmail's All Mail or Sent folder is not visible over IMAP. Show it in Gmail's IMAP settings.",
      );
    }
    return chosen.path;
  }

  async #session<T>(work: (client: ImapClient) => Promise<T>): Promise<T> {
    const endpoint = this.#endpoint;
    const client = this.#createClient({
      host: endpoint.host,
      port: endpoint.port,
      secure: endpoint.secure,
      auth: { user: this.#account, pass: this.#secret },
      tls: endpoint.insecure ? { rejectUnauthorized: false } : { servername: endpoint.host },
      logger: false,
      ...IMAP_TIMEOUTS,
      disableAutoIdle: true,
      verifyOnly: false,
    });
    try {
      await client.connect();
      const result = await work(client);
      await client.logout().catch(() => client.close());
      return result;
    } catch (error) {
      try {
        client.close();
      } catch {
        // already closed
      }
      throw new Error(scrubSecret(imapMessage(error), this.#secret, this.#account));
    }
  }
}

function imapMessage(error: unknown): string {
  if (isRecord(error) && error.authenticationFailed === true) {
    return "Gmail refused the IMAP sign-in. Check the app password and that IMAP is on.";
  }
  const base = messageOf(error);
  const response =
    isRecord(error) && typeof error.responseText === "string" ? error.responseText : "";
  return response && !base.includes(response) ? `${base} (${response})` : base;
}

/** `to` holds one address, or a group send's comma-separated recipients. */
export function envelopeRecipients(to: string): string[] {
  return to
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}
