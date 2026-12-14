// @vitest-environment node
import { once } from "node:events";
import { createServer, type Server, type Socket } from "node:net";
import { SMTPServer, type SMTPServerOptions } from "smtp-server";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMessage,
  classifySmtpError,
  GmailSmtp,
  gmailEndpoints,
  IMAP_TIMEOUTS,
  ImapSentMailbox,
  type MailEndpoint,
  SmtpSendError,
  scrubSecret,
} from "./gmail-transport";

const ACCOUNT = "owner@gmail.com";
const SECRET = "abcdefghijklmnop";

interface Received {
  from: string | null;
  to: string[];
  raw: string;
}

const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

/** A real SMTP server on loopback, plain text, with scripted behavior. */
async function startSmtp(options: Partial<SMTPServerOptions> = {}) {
  const received: Received[] = [];
  const server = new SMTPServer({
    secure: false,
    authOptional: false,
    allowInsecureAuth: true,
    disabledCommands: ["STARTTLS"],
    logger: false,
    onAuth(auth, _session, callback) {
      if (auth.username === ACCOUNT && auth.password === SECRET) {
        callback(null, { user: auth.username });
      } else callback(new Error("Invalid login"));
    },
    onData(stream, session, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        received.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : null,
          to: session.envelope.rcptTo.map((rcpt) => rcpt.address),
          raw: Buffer.concat(chunks).toString("utf8"),
        });
        callback();
      });
    },
    ...options,
  });
  server.listen(0, "127.0.0.1");
  await once(server.server, "listening");
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("No port.");
  servers.push({ close: () => new Promise<void>((resolve) => server.close(() => resolve())) });
  const endpoint: MailEndpoint = {
    host: "127.0.0.1",
    port: address.port,
    secure: false,
    insecure: true,
  };
  return { server, endpoint, received };
}

function input(overrides: Partial<Parameters<GmailSmtp["send"]>[0]> = {}) {
  return {
    account: ACCOUNT,
    secret: SECRET,
    to: ACCOUNT,
    messageId: "<bastion.abc@gmail.com>",
    subject: "Bastion: reply from Ada",
    text: "Olá — resultado\n\n-- \nSent by Bastion.",
    date: new Date("2026-12-14T08:00:00Z"),
    ...overrides,
  };
}

async function sendError(promise: Promise<unknown>): Promise<SmtpSendError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(SmtpSendError);
    return error as SmtpSendError;
  }
  throw new Error("Expected the send to fail.");
}

describe("GmailSmtp against a local SMTP server", () => {
  it("sends plain UTF-8 text with the fixed Message-ID, from and to the account", async () => {
    const { endpoint, received } = await startSmtp();
    const accepted = await new GmailSmtp(endpoint).send(input());
    expect(accepted.response).toMatch(/^250/);
    expect(received).toHaveLength(1);
    expect(received[0].from).toBe(ACCOUNT);
    expect(received[0].to).toEqual([ACCOUNT]);
    expect(received[0].raw).toMatch(/^Message-ID: <bastion\.abc@gmail\.com>\r?$/m);
    expect(received[0].raw).toMatch(/^Content-Type: text\/plain; charset=utf-8\r?$/m);
    expect(received[0].raw).not.toContain(SECRET);
  });

  it("classifies a socket destroyed after DATA as uncertain", async () => {
    const smtp = await startSmtp({
      onData(stream, _session, _callback) {
        stream.on("data", () => undefined);
        stream.on("end", () => {
          for (const connection of (
            smtp.server as unknown as { connections: Set<{ _socket: Socket }> }
          ).connections) {
            connection._socket.destroy();
          }
        });
      },
    });
    const error = await sendError(new GmailSmtp(smtp.endpoint).send(input()));
    expect(error.outcome).toBe("uncertain");
    expect(error.stage).toBe("send");
  });

  it("classifies a rejected recipient as not sent", async () => {
    const { endpoint } = await startSmtp({
      onRcptTo(_address, _session, callback) {
        callback(Object.assign(new Error("No such user"), { responseCode: 550 }));
      },
    });
    const error = await sendError(new GmailSmtp(endpoint).send(input()));
    expect(error.outcome).toBe("not-sent");
    expect(error.responseCode).toBe(550);
  });

  it("classifies a refused login as not sent, without the secret", async () => {
    const { endpoint } = await startSmtp({
      onAuth(_auth, _session, callback) {
        callback(new Error(`Invalid login for ${SECRET}`));
      },
    });
    const error = await sendError(new GmailSmtp(endpoint).send(input()));
    expect(error.outcome).toBe("not-sent");
    expect(error.stage).toBe("auth");
    expect(error.message).not.toContain(SECRET);
    await expect(new GmailSmtp(endpoint).verify(ACCOUNT, SECRET)).rejects.toThrow(
      /refused the sign-in/,
    );
  });

  it("classifies a refused connection as not sent", async () => {
    const { endpoint, server } = await startSmtp();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const error = await sendError(new GmailSmtp(endpoint).send(input()));
    expect(error.outcome).toBe("not-sent");
    expect(error.stage).toBe("connect");
  });

  it("verifies a good login", async () => {
    const { endpoint, received } = await startSmtp();
    await new GmailSmtp(endpoint).verify(ACCOUNT, SECRET);
    expect(received).toHaveLength(0);
  });
});

describe("transport helpers", () => {
  it("classifies by stage and reply code", () => {
    expect(classifySmtpError("connect", new Error("ETIMEDOUT"))).toBe("not-sent");
    expect(classifySmtpError("auth", { responseCode: 535 })).toBe("not-sent");
    expect(classifySmtpError("send", { responseCode: 451 })).toBe("not-sent");
    expect(classifySmtpError("send", { code: "ECONNRESET" })).toBe("uncertain");
    expect(classifySmtpError("send", new Error("timeout"))).toBe("uncertain");
  });

  it("scrubs the exact, spaced, unspaced and base64 forms of the secret", () => {
    const plain = Buffer.from(`\u0000${ACCOUNT}\u0000${SECRET}`).toString("base64");
    const text = `a ${SECRET} b abcd efgh ijkl mnop c ${plain} d ${Buffer.from(SECRET).toString("base64")}`;
    const scrubbed = scrubSecret(text, "abcd efgh ijkl mnop", ACCOUNT);
    expect(scrubbed).not.toContain(SECRET);
    expect(scrubbed).not.toContain("abcd efgh ijkl mnop");
    expect(scrubbed).not.toContain(plain);
    expect(scrubbed).toContain("a •••• b");
  });

  it("uses Gmail over TLS unless overrides are allowed and point at a fake", () => {
    const gmail = {
      smtp: { host: "smtp.gmail.com", port: 465, secure: true, insecure: false },
      imap: { host: "imap.gmail.com", port: 993, secure: true, insecure: false },
    };
    const fakes = {
      OPENBOT_GMAIL_SMTP: "127.0.0.1:2525",
      OPENBOT_GMAIL_IMAP: "127.0.0.1:1143",
      OPENBOT_GMAIL_INSECURE: "1",
    };
    expect(gmailEndpoints({}, true)).toEqual(gmail);
    expect(gmailEndpoints(fakes, true)).toEqual({
      smtp: { host: "127.0.0.1", port: 2525, secure: false, insecure: true },
      imap: { host: "127.0.0.1", port: 1143, secure: false, insecure: true },
    });
    // An installed build ignores the environment.
    expect(gmailEndpoints(fakes, false)).toEqual(gmail);
    expect(gmailEndpoints(fakes)).toEqual(gmail);
  });

  it("builds a message whose body is the text verbatim", async () => {
    const raw = (await buildMessage(input({ text: "linha 1\nlinha 2 ✓" }))).toString("utf8");
    expect(raw).toContain("Subject: Bastion: reply from Ada");
    expect(raw).toMatch(/linha 1\r?\nlinha 2 =E2=9C=93/);
  });
});

/** A scripted IMAP server: just enough of Gmail's dialect for ImapSentMailbox. */
async function startImap(options: { messages: string[]; password?: string }) {
  const commands: string[] = [];
  const server: Server = createServer((socket) => {
    socket.write("* OK [CAPABILITY IMAP4rev1 SPECIAL-USE X-GM-EXT-1] fake ready\r\n");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let index = buffer.indexOf("\r\n");
      while (index >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        respond(socket, line);
        index = buffer.indexOf("\r\n");
      }
    });
  });
  function respond(socket: Socket, line: string): void {
    commands.push(line);
    const [tag, rawCommand, ...rest] = line.split(" ");
    const { untagged, status } = reply(rawCommand?.toUpperCase() ?? "", rest);
    socket.write([...untagged, `${tag} ${status}`].map((item) => `${item}\r\n`).join(""));
    if (rawCommand?.toUpperCase() === "LOGOUT") socket.end();
  }
  function reply(command: string, rest: string[]): { untagged: string[]; status: string } {
    const args = rest.join(" ");
    const count = options.messages.length;
    switch (command) {
      case "CAPABILITY":
        return { untagged: ["* CAPABILITY IMAP4rev1 SPECIAL-USE X-GM-EXT-1"], status: "OK done" };
      case "LOGIN":
        return args.includes(options.password ?? SECRET)
          ? { untagged: [], status: "OK [CAPABILITY IMAP4rev1 SPECIAL-USE X-GM-EXT-1] in" }
          : { untagged: [], status: "NO [AUTHENTICATIONFAILED] Invalid credentials" };
      case "LIST":
        if (args === '"" ""')
          return { untagged: ['* LIST (\\Noselect) "/" ""'], status: "OK done" };
        return {
          untagged: [
            '* LIST (\\HasNoChildren) "/" "INBOX"',
            '* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"',
            '* LIST (\\HasNoChildren \\Sent) "/" "[Gmail]/Sent Mail"',
          ],
          status: "OK done",
        };
      case "SELECT":
      case "EXAMINE":
        return {
          untagged: [
            `* ${count} EXISTS`,
            "* OK [UIDVALIDITY 7] ok",
            `* OK [UIDNEXT ${count + 1}] ok`,
          ],
          status: "OK [READ-ONLY] selected",
        };
      case "UID":
        if (rest[0]?.toUpperCase() === "SEARCH") {
          const uids = options.messages.map((_message, index) => ` ${index + 1}`).join("");
          return { untagged: [`* SEARCH${uids}`], status: "OK done" };
        }
        if (rest[0]?.toUpperCase() === "FETCH") {
          return {
            untagged: options.messages.map(
              (message, index) => `* ${index + 1} FETCH (UID ${index + 1} ${message})`,
            ),
            status: "OK done",
          };
        }
        return { untagged: [], status: "OK done" };
      case "LOGOUT":
        return { untagged: ["* BYE bye"], status: "OK done" };
      default:
        return { untagged: [], status: "OK done" };
    }
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port.");
  servers.push({ close: () => new Promise<void>((resolve) => server.close(() => resolve())) });
  const endpoint: MailEndpoint = {
    host: "127.0.0.1",
    port: address.port,
    secure: false,
    insecure: true,
  };
  return { endpoint, commands };
}

function fetched(gmailId: string, messageId: string, from: string, to: string): string {
  const [fromUser, fromHost] = from.split("@");
  const [toUser, toHost] = to.split("@");
  return `X-GM-MSGID ${gmailId} INTERNALDATE "14-Dec-2026 08:00:05 +0000" ENVELOPE ("Mon, 14 Dec 2026 08:00:00 +0000" "subject" ((NIL NIL "${fromUser}" "${fromHost}")) NIL NIL ((NIL NIL "${toUser}" "${toHost}")) NIL NIL NIL "${messageId}")`;
}

describe("ImapSentMailbox against a scripted IMAP server", () => {
  it("verifies the sent folder and finds a message by Message-ID with Gmail's raw search", async () => {
    const { endpoint, commands } = await startImap({
      messages: [fetched("1790000000000000001", "<bastion.abc@gmail.com>", ACCOUNT, ACCOUNT)],
    });
    const mailbox = new ImapSentMailbox(endpoint, ACCOUNT, SECRET);
    await mailbox.verify();
    const matches = await mailbox.findByMessageId("<bastion.abc@gmail.com>");
    expect(matches).toEqual([
      {
        gmailId: "1790000000000000001",
        internalDate: "2026-12-14T08:00:05.000Z",
        messageId: "<bastion.abc@gmail.com>",
        from: [ACCOUNT],
        to: [ACCOUNT],
      },
    ]);
    expect(commands.some((line) => /EXAMINE "\[Gmail\]\/All Mail"/i.test(line))).toBe(true);
    expect(
      commands.some(
        (line) => line.includes("X-GM-RAW") && line.includes("rfc822msgid:bastion.abc@gmail.com"),
      ),
    ).toBe(true);
  });

  it("returns nothing when Gmail has no such message", async () => {
    const { endpoint } = await startImap({ messages: [] });
    expect(
      await new ImapSentMailbox(endpoint, ACCOUNT, SECRET).findByMessageId("<x@gmail.com>"),
    ).toEqual([]);
  });

  it("bounds every IMAP lookup with modest timeouts", async () => {
    let seen: Record<string, unknown> | null = null;
    const mailbox = new ImapSentMailbox(
      { host: "imap.example.test", port: 993, secure: true, insecure: false },
      ACCOUNT,
      SECRET,
      (options) => {
        seen = options as unknown as Record<string, unknown>;
        throw new Error("connect timed out");
      },
    );
    await expect(mailbox.findByMessageId("<x@gmail.com>")).rejects.toThrow("connect timed out");
    expect(seen).toMatchObject(IMAP_TIMEOUTS);
    expect(IMAP_TIMEOUTS.connectionTimeout).toBeLessThanOrEqual(30_000);
    expect(IMAP_TIMEOUTS.greetingTimeout).toBeLessThanOrEqual(30_000);
    expect(IMAP_TIMEOUTS.socketTimeout).toBeLessThanOrEqual(120_000);
  });

  it("fails a refused login without exposing the secret", async () => {
    const { endpoint } = await startImap({ messages: [], password: "other-password" });
    const failure = new ImapSentMailbox(endpoint, ACCOUNT, SECRET).verify();
    await expect(failure).rejects.toThrow();
    await failure.catch((error: Error) => expect(error.message).not.toContain(SECRET));
  });
});
