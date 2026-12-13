import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  type ConnectorService,
  connectorServices,
  type OperatorConnection,
} from "../shared/operator-tools";
import { isRecord } from "./protocol";
import { PublicationFailure } from "./routine-publisher";

interface Publication {
  id: string;
  destination: string;
  content: string;
  sha256: string;
}
type Transport = (url: URL, options: RequestInit) => Promise<Response>;
const settings = z.object({
  service: z.enum(connectorServices),
  target: z.string().trim().min(1).max(254),
  token: z.string().min(1).max(8192).regex(/^\S+$/),
  phoneId: z
    .string()
    .regex(/^\d{1,32}$/)
    .optional(),
});
type Config = z.infer<typeof settings>;
const targets: Record<ConnectorService, RegExp> = {
  slack: /^[CGD][A-Z0-9]+$/,
  discord: /^\d{1,24}$/,
  telegram: /^-?\d{1,24}$/,
  whatsapp: /^\+?\d{7,15}$/,
  gmail: /^[A-Za-z0-9.!#$%&'*+/=^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/,
};
const graph = "https://graph.facebook.com/v24.0";

async function call(
  transport: Transport,
  config: Config,
  url: string,
  body?: unknown,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.service !== "telegram")
    headers.Authorization = (config.service === "discord" ? "Bot " : "Bearer ") + config.token;
  let response: Response;
  try {
    response = await transport(new URL(url), {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("Connection interrupted. Check the destination receipt.");
  }
  // RFC 9110 describes these responses as refusing or being unable to process this request.
  if (body !== undefined && [400, 401, 403, 405, 413, 415, 422].includes(response.status))
    throw new PublicationFailure(
      "rejected",
      `${config.service} denied delivery (HTTP ${response.status}).`,
    );
  if (!response.ok) throw new Error(`${config.service} returned HTTP ${response.status}.`);
  const result: unknown = await response.json().catch(() => null);
  if (
    body !== undefined &&
    config.service === "slack" &&
    isRecord(result) &&
    result.ok === false &&
    ["invalid_auth", "channel_not_found", "not_in_channel", "missing_scope"].includes(
      String(result.error),
    )
  )
    throw new PublicationFailure("rejected", `slack denied delivery (${result.error}).`);
  if (!isRecord(result) || result.ok === false)
    throw new Error(`${config.service} did not confirm the request.`);
  return result;
}
async function accountFor(c: Config, fetcher: Transport): Promise<string> {
  let id: unknown;
  switch (c.service) {
    case "slack": {
      const r = await call(fetcher, c, "https://slack.com/api/auth.test", {});
      if (typeof r.team_id === "string" && typeof r.user_id === "string")
        id = `${r.team_id}/${r.user_id}`;
      break;
    }
    case "discord":
      id = (await call(fetcher, c, "https://discord.com/api/v10/users/@me")).id;
      break;
    case "telegram": {
      if (!/^\d+:[\w-]+$/.test(c.token)) throw new Error("Invalid Telegram bot credential.");
      const r = await call(fetcher, c, `https://api.telegram.org/bot${c.token}/getMe`);
      if (isRecord(r.result)) id = r.result.id;
      break;
    }
    case "whatsapp": {
      if (!c.phoneId) throw new Error("A WhatsApp business phone number ID is required.");
      id = (await call(fetcher, c, `${graph}/${c.phoneId}?fields=id`)).id;
      if (id !== c.phoneId) throw new Error("WhatsApp account identity could not be verified.");
      break;
    }
    case "gmail":
      id = (await call(fetcher, c, "https://gmail.googleapis.com/gmail/v1/users/me/profile"))
        .emailAddress;
      break;
  }
  if ((typeof id !== "string" && typeof id !== "number") || !String(id))
    throw new Error("Connector did not identify the account.");
  return String(id);
}
function mailIdentity(id: string) {
  const digest = createHash("sha256").update(id).digest("hex");
  return {
    messageId: digest + "@openbot.invalid",
    subject: "OpenBot delivery " + digest.slice(0, 24),
  };
}
const gmailSentMessage = z.object({
  id: z.string().min(1),
  labelIds: z.array(z.string()),
  payload: z.object({
    mimeType: z.literal("text/plain"),
    parts: z.array(z.unknown()).max(0).optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })),
    body: z.object({ data: z.string().regex(/^[A-Za-z0-9_-]*={0,2}$/) }),
  }),
});
function matchesSentMail(
  result: Record<string, unknown>,
  candidateId: string,
  target: string,
  identity: ReturnType<typeof mailIdentity>,
  hash: string,
) {
  const parsed = gmailSentMessage.safeParse(result);
  if (!parsed.success) return false;
  const { id, labelIds, payload } = parsed.data;
  if (id !== candidateId || !labelIds.includes("SENT")) return false;
  const headers = (name: string) =>
    payload.headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value.trim());
  const to = headers("to");
  if (to.length !== 1 || to[0] !== target || headers("cc").length || headers("bcc").length)
    return false;
  const subject = headers("subject");
  const rfcId = headers("message-id");
  if (subject.length !== 1 || rfcId.length !== 1) return false;
  if (!/^<[^<>@\s]+@[^<>@\s]+>$/.test(rfcId[0])) return false;
  const exactId = rfcId[0] === `<${identity.messageId}>`;
  if (!exactId && /@openbot\.invalid>$/i.test(rfcId[0])) return false;
  const expectedSubject = subject[0] === identity.subject;
  const legacyMail = subject[0] === "OpenBot delivery" && exactId;
  return (
    (expectedSubject || legacyMail) &&
    createHash("sha256").update(Buffer.from(payload.body.data, "base64url")).digest("hex") === hash
  );
}
async function send(fetcher: Transport, c: Config, p: Publication): Promise<string> {
  let receipt: unknown;
  switch (c.service) {
    case "slack":
      receipt = (
        await call(fetcher, c, "https://slack.com/api/chat.postMessage", {
          channel: c.target,
          text: p.content,
          unfurl_links: false,
          unfurl_media: false,
        })
      ).ts;
      break;
    case "discord":
      receipt = (
        await call(fetcher, c, `https://discord.com/api/v10/channels/${c.target}/messages`, {
          content: p.content,
          allowed_mentions: { parse: [] },
          nonce: createHash("sha256").update(p.id).digest("hex").slice(0, 24),
          enforce_nonce: true,
        })
      ).id;
      break;
    case "telegram": {
      const r = await call(fetcher, c, `https://api.telegram.org/bot${c.token}/sendMessage`, {
        chat_id: c.target,
        text: p.content,
      });
      if (isRecord(r.result)) receipt = r.result.message_id;
      break;
    }
    case "whatsapp": {
      const r = await call(fetcher, c, `${graph}/${c.phoneId}/messages`, {
        messaging_product: "whatsapp",
        to: c.target,
        type: "text",
        text: { body: p.content },
      });
      if (Array.isArray(r.messages) && isRecord(r.messages[0])) receipt = r.messages[0].id;
      break;
    }
    case "gmail": {
      const identity = mailIdentity(p.id);
      const mime = [
        "To: " + c.target,
        `Subject: ${identity.subject}`,
        `Message-ID: <${identity.messageId}>`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from(p.content)
          .toString("base64")
          .match(/.{1,76}/g)
          ?.join("\r\n") ?? "",
      ].join("\r\n");
      receipt = (
        await call(fetcher, c, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
          raw: Buffer.from(mime).toString("base64url"),
        })
      ).id;
      break;
    }
  }
  if ((typeof receipt !== "string" && typeof receipt !== "number") || !String(receipt))
    throw new Error("Destination receipt unavailable.");
  return String(receipt);
}
export class ConnectorStore {
  readonly #db: DatabaseSync;
  // Only the operator process holds credentials. Reconnection after restart verifies the same account.
  readonly #sessions = new Map<string, Config>();
  constructor(
    root: string,
    private readonly transport: Transport = fetch,
  ) {
    this.#db = new DatabaseSync(join(root, "operator-connections.sqlite"));
    this.#db.exec(
      "CREATE TABLE IF NOT EXISTS connections (id TEXT PRIMARY KEY,service TEXT NOT NULL,account TEXT NOT NULL,target TEXT NOT NULL,UNIQUE(service,account,target)); CREATE TABLE IF NOT EXISTS sends (id TEXT PRIMARY KEY,dest TEXT NOT NULL,hash TEXT NOT NULL,receipt TEXT)",
    );
    if (
      !this.#db
        .prepare("PRAGMA table_info(sends)")
        .all()
        .some((col) => col.name === "outcome")
    )
      this.#db.exec(
        "BEGIN IMMEDIATE; ALTER TABLE sends ADD COLUMN outcome TEXT; ALTER TABLE sends ADD COLUMN reason TEXT; COMMIT",
      );
  }
  list(): OperatorConnection[] {
    return this.#db
      .prepare("SELECT id,service,account,target FROM connections ORDER BY rowid")
      .all()
      .map((r) => ({
        id: String(r.id),
        service: r.service as ConnectorService,
        account: String(r.account),
        target: String(r.target),
        connected: this.#sessions.has(String(r.id)),
      }));
  }
  async connect(input: unknown) {
    const c = settings.parse(input);
    if (!targets[c.service].test(c.target))
      throw new Error("Invalid destination identifier for this service.");
    const account = await accountFor(c, this.transport);
    this.#db
      .prepare("INSERT OR IGNORE INTO connections VALUES(?,?,?,?)")
      .run("connector:" + randomUUID(), c.service, account, c.target);
    const connection = this.list().find(
      (k) => k.service === c.service && k.account === account && k.target === c.target,
    );
    if (!connection) throw new Error("Connection could not be saved.");
    this.#sessions.set(connection.id, c);
    return { ...connection, connected: true };
  }
  disconnect(id: string) {
    this.#sessions.delete(id);
  }
  async publish(input: Publication) {
    const hash = createHash("sha256").update(input.content).digest("hex");
    if (hash !== input.sha256) throw new Error("Approved content changed.");
    const previous = this.#db.prepare("SELECT * FROM sends WHERE id=?").get(input.id);
    if (
      previous &&
      previous.outcome !== "not-sent" &&
      (previous.dest !== input.destination || previous.hash !== hash)
    )
      throw new Error("Publication identity already belongs to another version or destination.");
    if (previous && previous.outcome !== "not-sent") {
      const result = await this.reconcile(input);
      if (result) return result;
      throw new Error("Publication outcome is uncertain. Check the destination.");
    }
    const session = this.#sessions.get(input.destination);
    const reason = "Reconnect the authorized account and destination.";
    if (!session) {
      this.#db
        .prepare(
          `INSERT INTO sends(id,dest,hash,outcome,reason) VALUES(?,?,?,'not-sent',?)
             ON CONFLICT(id) DO UPDATE SET dest=excluded.dest,hash=excluded.hash WHERE sends.outcome='not-sent'`,
        )
        .run(input.id, input.destination, hash, reason);
      throw new PublicationFailure("not-sent", reason);
    }
    // Commit the boundary before dispatch. A missing response or crash is never evidence of zero sends.
    const claimed = this.#db
      .prepare(`INSERT INTO sends(id,dest,hash,outcome) VALUES(?,?,?,'sending')
      ON CONFLICT(id) DO UPDATE SET outcome='sending', dest=excluded.dest, hash=excluded.hash, reason=NULL
      WHERE sends.outcome='not-sent'`)
      .run(input.id, input.destination, hash);
    if (!claimed.changes) throw new Error("Publication is already in progress.");
    let receipt: string;
    try {
      receipt = await send(this.transport, session, input);
    } catch (error) {
      if (error instanceof PublicationFailure && error.outcome === "rejected")
        this.#db
          .prepare("UPDATE sends SET outcome='rejected',reason=? WHERE id=?")
          .run(error.message, input.id);
      throw error;
    }
    this.#db
      .prepare("UPDATE sends SET receipt=?,outcome='delivered' WHERE id=?")
      .run(receipt, input.id);
    return { receipt };
  }
  async reconcile(input: Publication) {
    if (createHash("sha256").update(input.content).digest("hex") !== input.sha256)
      throw new Error("Approved content changed.");
    const row = this.#db
      .prepare("SELECT receipt,outcome,reason FROM sends WHERE id=? AND dest=? AND hash=?")
      .get(input.id, input.destination, input.sha256);
    if (!row) return null;
    if (typeof row.receipt === "string") return { receipt: row.receipt };
    if (row.outcome === "not-sent" || row.outcome === "rejected")
      throw new PublicationFailure(row.outcome, String(row.reason));
    const c = this.#sessions.get(input.destination);
    if (c?.service !== "gmail") return null;
    const identity = mailIdentity(input.id);
    const url = new URL("https://gmail.googleapis.com/gmail/v1/users/me/messages");
    url.searchParams.set(
      "q",
      `in:sent {rfc822msgid:${identity.messageId} subject:"${identity.subject}"}`,
    );
    url.searchParams.set("maxResults", "2");
    url.searchParams.set("includeSpamTrash", "true");
    const res = await call(this.transport, c, url.toString());
    if (res.nextPageToken || !Array.isArray(res.messages) || res.messages.length !== 1) return null;
    if (this.#sessions.get(input.destination) !== c) return null;
    const message = res.messages[0];
    if (!isRecord(message) || typeof message.id !== "string" || !message.id) return null;
    url.search = "?format=full";
    url.pathname += "/" + encodeURIComponent(message.id);
    const full = await call(this.transport, c, url.toString());
    if (!matchesSentMail(full, message.id, c.target, identity, input.sha256)) return null;
    this.#db.prepare("UPDATE sends SET receipt=? WHERE id=?").run(message.id, input.id);
    return { receipt: message.id };
  }
  close() {
    this.#sessions.clear();
    this.#db.close();
  }
}
