// @vitest-environment node
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMTPServer } from "smtp-server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { EmailSend, VaultKind } from "../shared/email";
import {
  GmailSmtp,
  type SentMailbox,
  type SentMatch,
  type SmtpAccepted,
  type SmtpPort,
  SmtpSendError,
  type SmtpSendInput,
} from "./gmail-transport";
import {
  type ConversationReplyPort,
  conversationSendKey,
  matchingReceipt,
  PublicationService,
  type PublicationServiceOptions,
  rfcMessageIdFor,
  routineSendKey,
  textDigest,
} from "./publication-service";
import { PublicationStore, SEND_RESTART_DETAIL } from "./publication-store";
import type { SecretVault } from "./secret-vault";

const ACCOUNT = "owner@gmail.com";
const OTHER = "second@gmail.com";
const SECRET = "abcdefghijklmnop";
const SPACED = "abcd efgh ijkl mnop";
const REPLY = "Resumo do dia: tudo certo.\nSegunda linha ✓";

let directory: string;
let statePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "openbot-publication-"));
  statePath = join(directory, "publication.json");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function fakeVault(kind: VaultKind = "os"): SecretVault {
  return {
    kind: () => kind,
    encrypt: (plain) => Buffer.from(`sealed:${[...plain].reverse().join("")}`).toString("base64"),
    decrypt: (cipher) => {
      const opened = Buffer.from(cipher, "base64").toString("utf8");
      if (!opened.startsWith("sealed:")) throw new Error("cannot decrypt");
      return [...opened.slice(7)].reverse().join("");
    },
  };
}

type Outcome = "ok" | "not-sent" | "uncertain" | "leak";

/** Records each dispatch and checks that publication.json already said `sending` for it. */
class FakeSmtp implements SmtpPort {
  outcomes: Outcome[] = [];
  sends: SmtpSendInput[] = [];
  persistedBeforeDispatch: boolean[] = [];
  verifyError: Error | null = null;

  async verify(): Promise<void> {
    if (this.verifyError) throw this.verifyError;
  }

  async send(input: SmtpSendInput): Promise<SmtpAccepted> {
    this.sends.push(input);
    const onDisk = JSON.parse(readFileSync(statePath, "utf8")) as { sends: EmailSend[] };
    this.persistedBeforeDispatch.push(
      onDisk.sends.some(
        (send) => send.rfcMessageId === input.messageId && send.state === "sending",
      ),
    );
    const outcome = this.outcomes.shift() ?? "ok";
    if (outcome === "not-sent") {
      throw new SmtpSendError("not-sent", "send", "550 mailbox unavailable", 550);
    }
    if (outcome === "uncertain") {
      throw new SmtpSendError("uncertain", "send", "Connection closed unexpectedly.", null);
    }
    if (outcome === "leak") throw new Error(`socket hang up near ${SECRET} / ${SPACED}`);
    return { acceptedAt: "2026-12-14T08:00:01.000Z", response: "250 OK" };
  }
}

class FakeMailbox {
  matches: SentMatch[] = [];
  error: Error | null = null;
  lookups: Array<{ account: string; secret: string; messageId: string }> = [];
  verifyError: Error | null = null;

  factory = (account: string, secret: string): SentMailbox => ({
    verify: async () => {
      if (this.verifyError) throw this.verifyError;
    },
    findByMessageId: async (messageId: string) => {
      this.lookups.push({ account, secret, messageId });
      if (this.error) throw this.error;
      return structuredClone(this.matches);
    },
  });
}

function match(gmailId: string, messageId: string, overrides: Partial<SentMatch> = {}): SentMatch {
  return {
    gmailId,
    internalDate: "2026-12-14T08:00:02.000Z",
    messageId,
    from: [ACCOUNT],
    to: [ACCOUNT],
    ...overrides,
  };
}

const replies: ConversationReplyPort & { texts: Map<string, string> } = {
  texts: new Map([["bot-1/msg-1", REPLY]]),
  async assistantReply(botId, messageId) {
    const text = this.texts.get(`${botId}/${messageId}`);
    return text === undefined ? null : { text, turnId: "turn-1" };
  },
  botName: (botId) => (botId === "bot-1" ? "Ada" : null),
};

async function setup(options: Partial<PublicationServiceOptions> = {}) {
  const store = new PublicationStore(directory);
  await store.load();
  const smtp = new FakeSmtp();
  const mailbox = new FakeMailbox();
  let now = Date.parse("2026-12-14T08:00:00.000Z");
  const service = new PublicationService(store, {
    vault: fakeVault(),
    smtp,
    sentMailbox: mailbox.factory,
    replies,
    clock: () => now++,
    log: () => undefined,
    ...options,
  });
  return { store, smtp, mailbox, service };
}

async function disk(): Promise<string> {
  return await readFile(statePath, "utf8");
}

function expectNoSecret(...texts: string[]): void {
  for (const text of texts) {
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(SPACED);
  }
}

describe("PublicationService connector", () => {
  it("connects after verifying SMTP and IMAP, storing only the vault ciphertext", async () => {
    const { service } = await setup();
    const board = await service.connect({ account: " Owner@Gmail.com ", appPassword: SPACED });
    expect(board.connector).toEqual({
      account: ACCOUNT,
      vaultKind: "os",
      verifiedAt: expect.any(String),
    });
    const json = await disk();
    expectNoSecret(json, JSON.stringify(board));
    expect(JSON.parse(json).connector.secretCipher).toEqual(expect.any(String));
    expect((await stat(statePath)).mode & 0o777).toBe(0o600);
  });

  it("refuses a basic or missing vault unless basic secrets are allowed for tests", async () => {
    const basic = await setup({ vault: fakeVault("basic") });
    await expect(basic.service.connect({ account: ACCOUNT, appPassword: SECRET })).rejects.toThrow(
      /unencrypted storage/,
    );
    const none = await setup({ vault: fakeVault("none"), allowBasicSecret: true });
    await expect(none.service.connect({ account: ACCOUNT, appPassword: SECRET })).rejects.toThrow(
      /no secure storage/,
    );
    const allowed = await setup({ vault: fakeVault("basic"), allowBasicSecret: true });
    const board = await allowed.service.connect({ account: ACCOUNT, appPassword: SECRET });
    expect(board.connector?.vaultKind).toBe("basic");
  });

  it("does not save a connector Gmail refused, and keeps the secret out of the error", async () => {
    const { service, smtp } = await setup();
    smtp.verifyError = new Error(`535 bad credentials ${SECRET}`);
    const failure = service.connect({ account: ACCOUNT, appPassword: SPACED });
    await expect(failure).rejects.toThrow(/535 bad credentials/);
    await failure.catch((error: Error) => expectNoSecret(error.message));
    expect(service.board().connector).toBeNull();
  });

  it("requires a Sent or All Mail folder over IMAP", async () => {
    const { service, mailbox } = await setup();
    mailbox.verifyError = new Error("Gmail's All Mail or Sent folder is not visible over IMAP.");
    await expect(service.connect({ account: ACCOUNT, appPassword: SECRET })).rejects.toThrow(
      /not visible over IMAP/,
    );
  });

  it("disconnects by forgetting the credential; nothing is sent until a reconnect", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await service.disconnect();
    expect(JSON.parse(await disk()).connector).toBeNull();
    await expect(service.sendConversation("bot-1", "msg-1", textDigest(REPLY))).rejects.toThrow(
      /Connect a Gmail account/,
    );
    expect(smtp.sends).toHaveLength(0);
  });
});

describe("PublicationService conversation sends", () => {
  it("previews the destination, subject and exact text", async () => {
    const { service } = await setup();
    const before = await service.previewConversationSend("bot-1", "msg-1");
    expect(before).toMatchObject({
      to: null,
      text: REPLY,
      sha256: textDigest(REPLY),
      existing: null,
    });
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const preview = await service.previewConversationSend("bot-1", "msg-1");
    expect(preview.to).toBe(ACCOUNT);
    expect(preview.subject).toBe("Bastion: reply from Ada");
    await expect(service.previewConversationSend("bot-1", "missing")).rejects.toThrow(
      /completed reply/,
    );
  });

  it("sends once with a receipt, persisting `sending` first; a second request returns it", async () => {
    const { service, smtp, mailbox } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const key = conversationSendKey("bot-1", "msg-1");
    mailbox.matches = [match("1790000000000000042", rfcMessageIdFor(key, ACCOUNT))];
    const sent = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    expect(sent).toMatchObject({
      key,
      state: "sent",
      account: ACCOUNT,
      to: ACCOUNT,
      attempts: 1,
      text: REPLY,
      receipt: {
        account: ACCOUNT,
        to: ACCOUNT,
        acceptedAt: "2026-12-14T08:00:01.000Z",
        gmailId: "1790000000000000042",
      },
    });
    expect(smtp.persistedBeforeDispatch).toEqual([true]);
    expect(smtp.sends[0]).toMatchObject({
      account: ACCOUNT,
      to: ACCOUNT,
      secret: SECRET,
      messageId: rfcMessageIdFor(key, ACCOUNT),
      subject: "Bastion: reply from Ada",
    });
    expect(smtp.sends[0].text.startsWith(`${REPLY}\n\n-- \nSent by Bastion`)).toBe(true);
    const again = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    expect(again.id).toBe(sent.id);
    expect(smtp.sends).toHaveLength(1);
    expect((await service.previewConversationSend("bot-1", "msg-1")).existing?.id).toBe(sent.id);
    expectNoSecret(await disk(), JSON.stringify(service.board()));
  });

  it("refuses a text that changed since the review", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await expect(service.sendConversation("bot-1", "msg-1", textDigest("old"))).rejects.toThrow(
      /changed/,
    );
    expect(smtp.sends).toHaveLength(0);
    expect(service.board().sends).toHaveLength(0);
  });

  it("marks an explicit refusal as not sent and lets the person retry", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["not-sent"];
    const failed = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    expect(failed).toMatchObject({ state: "failed", attempts: 1 });
    expect(failed.detail).toMatch(/^Not sent: 550/);
    await expect(service.declareNotSent(failed.id)).rejects.toThrow(/Check Gmail first/);
    const retried = await service.retry(failed.id);
    expect(retried).toMatchObject({ state: "sent", attempts: 2 });
    expect(smtp.sends.map((send) => send.messageId)).toEqual([
      failed.rfcMessageId,
      failed.rfcMessageId,
    ]);
    expect(smtp.persistedBeforeDispatch).toEqual([true, true]);
    await expect(service.retry(failed.id)).rejects.toThrow(/Only a send that failed/);
  });

  it("keeps an ambiguous send uncertain and never resends it on its own", async () => {
    const { service, smtp, mailbox } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["uncertain"];
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    expect(uncertain.state).toBe("uncertain");
    expect(uncertain.detail).toMatch(/Check Gmail before sending again/);
    await expect(service.retry(uncertain.id)).rejects.toThrow(/Only a send that failed/);
    await expect(service.declareNotSent(uncertain.id)).rejects.toThrow(/Check Gmail first/);
    // One copy in Gmail: sent with that receipt, no new dispatch.
    mailbox.matches = [match("900", uncertain.rfcMessageId as string)];
    const found = await service.reconcile(uncertain.id);
    expect(found).toMatchObject({
      state: "sent",
      receipt: { gmailId: "900", acceptedAt: "2026-12-14T08:00:02.000Z" },
    });
    expect(smtp.sends).toHaveLength(1);
    await expect(service.declareNotSent(uncertain.id)).rejects.toThrow(/Check Gmail first/);
  });

  it("takes the lowest Gmail id when two copies match", async () => {
    const { service, smtp, mailbox } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["uncertain"];
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    const id = uncertain.rfcMessageId as string;
    mailbox.matches = [match("1790000000000000100", id), match("1790000000000000099", id)];
    const found = await service.reconcile(uncertain.id);
    expect(found.receipt?.gmailId).toBe("1790000000000000099");
    expect(smtp.sends).toHaveLength(1);
  });

  it("allows sending again only after a lookup found nothing, with the same Message-ID", async () => {
    const { service, smtp, mailbox } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["uncertain"];
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    // A message with the same id but another sender is not this send.
    mailbox.matches = [match("1", uncertain.rfcMessageId as string, { from: [OTHER] })];
    const missing = await service.reconcile(uncertain.id);
    expect(missing).toMatchObject({ state: "uncertain", notFoundAt: expect.any(String) });
    expect(missing.detail).toMatch(/Not found in Gmail/);
    const resent = await service.declareNotSent(uncertain.id);
    expect(resent).toMatchObject({ state: "sent", attempts: 2, notFoundAt: null });
    expect(smtp.sends.map((send) => send.messageId)).toEqual([
      uncertain.rfcMessageId,
      uncertain.rfcMessageId,
    ]);
    expect(smtp.persistedBeforeDispatch).toEqual([true, true]);
  });

  it("stays uncertain when Gmail can't be checked, without the secret in the detail", async () => {
    const { service, smtp, mailbox } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["leak"];
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    expect(uncertain.state).toBe("uncertain");
    mailbox.error = new Error(`IMAP login ${SPACED} timed out`);
    const checked = await service.reconcile(uncertain.id);
    expect(checked).toMatchObject({ state: "uncertain", notFoundAt: null });
    expect(checked.detail).toMatch(/Could not check Gmail/);
    await expect(service.declareNotSent(uncertain.id)).rejects.toThrow(/Check Gmail first/);
    expectNoSecret(JSON.stringify(uncertain), JSON.stringify(checked), await disk());
  });

  it("does not check another account's mail", async () => {
    const { service, smtp, mailbox } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["uncertain"];
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    await service.connect({ account: OTHER, appPassword: SECRET });
    await service.idle();
    const checked = await service.reconcile(uncertain.id);
    expect(checked).toMatchObject({
      state: "uncertain",
      detail: `Reconnect ${ACCOUNT} to check Gmail.`,
    });
    expect(mailbox.lookups.filter((lookup) => lookup.account === OTHER)).toHaveLength(0);
  });

  it("fails without dispatch when the vault can't open the credential", async () => {
    const vault = fakeVault();
    const { service, smtp, store } = await setup({ vault });
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await store.update((state) => {
      if (state.connector) state.connector.secretCipher = "garbage";
    });
    const failed = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    expect(failed).toMatchObject({ state: "failed", attempts: 0 });
    expect(smtp.sends).toHaveLength(0);
  });
});

describe("PublicationService restart", () => {
  it("turns a send cut by a restart into uncertain and checks Gmail at start", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    const sent = await first.service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
    await first.store.update((state) => {
      state.sends[0].state = "sending";
      state.sends[0].receipt = null;
    });
    const second = await setup();
    expect(second.service.send(sent.id)).toMatchObject({
      state: "uncertain",
      detail: SEND_RESTART_DETAIL,
    });
    second.mailbox.matches = [match("77", sent.rfcMessageId as string)];
    await second.service.start();
    await second.service.idle();
    expect(second.service.send(sent.id)).toMatchObject({
      state: "sent",
      receipt: { gmailId: "77" },
    });
    expect(second.smtp.sends).toHaveLength(0);
  });

  it("refuses to overwrite an unreadable state file", async () => {
    await writeFile(statePath, '{"version": 9}', "utf8");
    await expect(new PublicationStore(directory).load()).rejects.toThrow(/refusing to overwrite/);
    expect(await disk()).toBe('{"version": 9}');
  });
});

describe("PublicationService routine sends", () => {
  const routine = {
    routineId: "r-1",
    routineName: "Resumo diário",
    occurrenceId: "o-1",
    trigger: "schedule" as const,
    identity: "daily.America/Sao_Paulo.2026-12-14 08:00",
    botId: "bot-1",
    mailboxMessageId: "mailbox-1",
  };

  it("waits for the reply, then for a connector, then sends once", async () => {
    const { service, smtp } = await setup();
    const waiting = await service.createRoutineSend(routine);
    expect(waiting).toMatchObject({
      key: routineSendKey("r-1", "o-1"),
      state: "waiting",
      waitingFor: "reply",
      account: null,
    });
    expect((await service.createRoutineSend(routine)).id).toBe(waiting.id);
    const noConnector = await service.replyReady(waiting.key, {
      replyMessageId: "m-9",
      text: REPLY,
    });
    expect(noConnector).toMatchObject({ state: "waiting", waitingFor: "connector", text: REPLY });
    expect(smtp.sends).toHaveLength(0);
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await service.idle();
    expect(service.send(waiting.id)).toMatchObject({
      state: "sent",
      account: ACCOUNT,
      attempts: 1,
    });
    expect(smtp.sends).toHaveLength(1);
    expect(smtp.sends[0].subject).toBe(
      "Bastion: Resumo diário (daily schedule, 2026-12-14 08:00 UTC)",
    );
    expect(smtp.sends[0].text).toContain(
      `${REPLY}\n\n-- \nSent by Bastion: result of the routine "Resumo diário", daily schedule ${routine.identity}.`,
    );
    expect(smtp.persistedBeforeDispatch).toEqual([true]);
    // A late duplicate of the reply changes nothing.
    await service.replyReady(waiting.key, { replyMessageId: "m-9", text: REPLY });
    expect(smtp.sends).toHaveLength(1);
  });

  it("asks for a confirmation when another account is connected", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const waiting = await service.createRoutineSend(routine);
    expect(waiting.account).toBe(ACCOUNT);
    await service.disconnect();
    await service.replyReady(waiting.key, { replyMessageId: "m-9", text: REPLY });
    await service.connect({ account: OTHER, appPassword: SECRET });
    await service.idle();
    const pending = service.send(waiting.id);
    expect(pending).toMatchObject({ state: "waiting", waitingFor: "confirmation" });
    expect(smtp.sends).toHaveLength(0);
    await expect(service.confirm(waiting.id, textDigest("other"))).rejects.toThrow(/changed/);
    const confirmed = await service.confirm(waiting.id, textDigest(REPLY));
    expect(confirmed).toMatchObject({ state: "sent", account: OTHER, to: OTHER });
    expect(smtp.sends[0]).toMatchObject({ account: OTHER, to: OTHER });
  });

  it("cancels a send whose reply has no text, or whose turn failed", async () => {
    const { service } = await setup();
    const empty = await service.createRoutineSend(routine);
    expect(await service.replyReady(empty.key, { replyMessageId: "m", text: "  " })).toMatchObject({
      state: "cancelled",
    });
    const failed = await service.createRoutineSend({ ...routine, occurrenceId: "o-2" });
    expect(await service.cancel(failed.key, "The agent's turn failed.")).toMatchObject({
      state: "cancelled",
      detail: "The agent's turn failed.",
    });
  });

  it("sends a waiting send left by a restart once a connector exists", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    const waiting = await first.service.createRoutineSend(routine);
    await first.store.update((state) => {
      Object.assign(state.sends[0], {
        waitingFor: "connector",
        text: REPLY,
        textSha256: textDigest(REPLY),
      });
    });
    const second = await setup();
    await second.service.start();
    await second.service.idle();
    expect(second.service.send(waiting.id)?.state).toBe("sent");
    expect(second.smtp.sends).toHaveLength(1);
  });
});

describe("matchingReceipt", () => {
  it("requires Message-ID, From and To to match", () => {
    const id = "<bastion.1@gmail.com>";
    expect(matchingReceipt([match("1", id, { to: [OTHER] })], id, ACCOUNT, ACCOUNT)).toBeNull();
    expect(matchingReceipt([match("1", "<other@gmail.com>")], id, ACCOUNT, ACCOUNT)).toBeNull();
    expect(
      matchingReceipt([match("1", "bastion.1@gmail.com")], id, ACCOUNT, ACCOUNT)?.gmailId,
    ).toBe("1");
  });
});

describe("PublicationService with a real SMTP server", () => {
  it("records uncertain when the socket dies after DATA, then reconciles without resending", async () => {
    let datas = 0;
    const server: SMTPServer = new SMTPServer({
      secure: false,
      allowInsecureAuth: true,
      disabledCommands: ["STARTTLS"],
      logger: false,
      onAuth: (auth, _session, callback) =>
        auth.password === SECRET
          ? callback(null, { user: auth.username })
          : callback(new Error("no")),
      onData(stream) {
        datas += 1;
        stream.on("data", () => undefined);
        stream.on("end", () => {
          for (const connection of (server as unknown as { connections: Set<{ _socket: Socket }> })
            .connections) {
            connection._socket.destroy();
          }
        });
      },
    });
    server.listen(0, "127.0.0.1");
    await once(server.server, "listening");
    const address = server.server.address();
    if (!address || typeof address === "string") throw new Error("No port.");
    try {
      const smtp = new GmailSmtp({
        host: "127.0.0.1",
        port: address.port,
        secure: false,
        insecure: true,
      });
      const { service, mailbox } = await setup({ smtp });
      await service.connect({ account: ACCOUNT, appPassword: SECRET });
      const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY));
      expect(uncertain.state).toBe("uncertain");
      expect(datas).toBe(1);
      mailbox.matches = [match("5", uncertain.rfcMessageId as string)];
      expect((await service.reconcile(uncertain.id)).state).toBe("sent");
      expect(datas).toBe(1);
      expectNoSecret(await disk());
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
