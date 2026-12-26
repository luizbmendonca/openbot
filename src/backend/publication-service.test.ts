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
  envelopeRecipients,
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
  GMAIL_INDEX_GRACE_MS,
  groupSendKey,
  matchingReceipt,
  normalizeGmailAddress,
  PublicationService,
  type PublicationServiceOptions,
  rfcMessageIdFor,
  routineSendKey,
  textDigest,
  workflowSendKey,
} from "./publication-service";
import {
  PUBLICATION_STATE_VERSION,
  PublicationStore,
  SEND_RESTART_DETAIL,
} from "./publication-store";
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
  const clock = { now: Date.parse("2026-12-14T08:00:00.000Z") };
  const service = new PublicationService(store, {
    vault: fakeVault(),
    smtp,
    sentMailbox: mailbox.factory,
    replies,
    clock: () => clock.now++,
    log: () => undefined,
    ...options,
  });
  /** Lets Gmail's index catch up: a lookup now may say "not found". */
  const later = () => {
    clock.now += GMAIL_INDEX_GRACE_MS;
  };
  return { store, smtp, mailbox, service, clock, later };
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
    await expect(
      service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT),
    ).rejects.toThrow(/Connect a Gmail account/);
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
    const sent = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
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
    const again = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    expect(again.id).toBe(sent.id);
    expect(smtp.sends).toHaveLength(1);
    expect((await service.previewConversationSend("bot-1", "msg-1")).existing?.id).toBe(sent.id);
    expectNoSecret(await disk(), JSON.stringify(service.board()));
  });

  it("refuses a text that changed since the review", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await expect(
      service.sendConversation("bot-1", "msg-1", textDigest("old"), ACCOUNT),
    ).rejects.toThrow(/changed/);
    expect(smtp.sends).toHaveLength(0);
    expect(service.board().sends).toHaveLength(0);
  });

  it("marks an explicit refusal as not sent and lets the person retry", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["not-sent"];
    const failed = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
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
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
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
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    const id = uncertain.rfcMessageId as string;
    mailbox.matches = [match("1790000000000000100", id), match("1790000000000000099", id)];
    const found = await service.reconcile(uncertain.id);
    expect(found.receipt?.gmailId).toBe("1790000000000000099");
    expect(smtp.sends).toHaveLength(1);
  });

  it("allows sending again only after a lookup found nothing, with the same Message-ID", async () => {
    const { service, smtp, mailbox, later } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["uncertain"];
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    // A message with the same id but another sender is not this send.
    mailbox.matches = [match("1", uncertain.rfcMessageId as string, { from: [OTHER] })];
    // Right after the attempt Gmail may not have indexed it yet: not found does not count.
    const tooSoon = await service.reconcile(uncertain.id);
    expect(tooSoon).toMatchObject({ state: "uncertain", notFoundAt: null });
    expect(tooSoon.detail).toBe(
      "Not found yet; Gmail may still be indexing. Check again in a couple of minutes.",
    );
    await expect(service.declareNotSent(uncertain.id)).rejects.toThrow(/Check Gmail first/);
    later();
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
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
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
    const uncertain = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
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
    const failed = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    expect(failed).toMatchObject({ state: "failed", attempts: 0 });
    expect(smtp.sends).toHaveLength(0);
  });
});

describe("PublicationService review findings", () => {
  it("binds a conversation send to the destination the person reviewed", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const preview = await service.previewConversationSend("bot-1", "msg-1");
    expect(preview.to).toBe(ACCOUNT);
    // The account changed after the review.
    await service.connect({ account: OTHER, appPassword: SECRET });
    await expect(
      service.sendConversation("bot-1", "msg-1", preview.sha256, ACCOUNT),
    ).rejects.toThrow(`Gmail is now connected as ${OTHER}, not ${ACCOUNT}`);
    expect(smtp.sends).toHaveLength(0);
    const sent = await service.sendConversation("bot-1", "msg-1", preview.sha256, OTHER);
    expect(sent).toMatchObject({ state: "sent", to: OTHER });
  });

  it("does not email by hand a reply a routine already emails", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineSend = await service.createRoutineSend({
      routineId: "r-1",
      routineName: "Resumo diário",
      occurrenceId: "o-1",
      trigger: "manual",
      identity: "manual.1",
      botId: "bot-1",
      mailboxMessageId: "mailbox-1",
    });
    await service.replyReady(routineSend.key, { replyMessageId: "msg-1", text: REPLY });
    await service.idle();
    expect(smtp.sends).toHaveLength(1);
    const preview = await service.previewConversationSend("bot-1", "msg-1");
    expect(preview.existing).toMatchObject({ id: routineSend.id, kind: "routine" });
    const again = await service.sendConversation("bot-1", "msg-1", preview.sha256, ACCOUNT);
    expect(again.id).toBe(routineSend.id);
    expect(smtp.sends).toHaveLength(1);
    expect(service.board().sends).toHaveLength(1);
  });

  it("returns from replyReady once the text is frozen, before SMTP finishes", async () => {
    let release: () => void = () => undefined;
    let dispatched = 0;
    const smtp: SmtpPort = {
      verify: async () => undefined,
      send: () => {
        dispatched += 1;
        return new Promise((resolve) => {
          release = () => resolve({ acceptedAt: "2026-12-14T08:00:01.000Z", response: "250" });
        });
      },
    };
    const { service } = await setup({ smtp });
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const waiting = await service.createRoutineSend({
      routineId: "r-1",
      routineName: "Resumo diário",
      occurrenceId: "o-1",
      trigger: "manual",
      identity: "manual.1",
      botId: "bot-1",
      mailboxMessageId: "mailbox-1",
    });
    const frozen = await service.replyReady(waiting.key, { replyMessageId: "m-9", text: REPLY });
    expect(frozen).toMatchObject({ text: REPLY, textSha256: textDigest(REPLY) });
    expect(JSON.parse(await disk()).sends[0]).toMatchObject({ text: REPLY });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(dispatched).toBe(1);
    expect(service.send(waiting.id)?.state).toBe("sending");
    release();
    await service.idle();
    expect(service.send(waiting.id)?.state).toBe("sent");
  });

  it("ignores a stale not-found lookup that started before a new attempt", async () => {
    const pending: Array<() => void> = [];
    const { service, smtp, later } = await setup({
      sentMailbox: () => ({
        verify: async () => undefined,
        findByMessageId: () =>
          new Promise<SentMatch[]>((resolve) => pending.push(() => resolve([]))),
      }),
    });
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["uncertain", "uncertain"];
    const first = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    later();
    const lookup = service.reconcile(first.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    pending.shift()?.();
    expect((await lookup).notFoundAt).not.toBeNull();
    later();
    // A slow lookup starts, then the person sends again and that attempt is ambiguous too.
    const slow = service.reconcile(first.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await service.declareNotSent(first.id);
    expect(second).toMatchObject({ state: "uncertain", attempts: 2, notFoundAt: null });
    later();
    pending.shift()?.();
    const after = await slow;
    expect(after).toMatchObject({ state: "uncertain", attempts: 2, notFoundAt: null });
    await expect(service.declareNotSent(first.id)).rejects.toThrow(/Check Gmail first/);
    expect(smtp.sends).toHaveLength(2);
  });

  it("fills the Gmail id of sent receipts at start and on connect, never changing their state", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    const sent = await first.service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    expect(sent.receipt?.gmailId).toBeNull();
    const second = await setup();
    second.mailbox.matches = [match("4242", sent.rfcMessageId as string)];
    await second.service.start();
    await second.service.idle();
    expect(second.service.send(sent.id)).toMatchObject({
      state: "sent",
      receipt: { gmailId: "4242" },
    });

    await second.store.update((state) => {
      if (state.sends[0].receipt) state.sends[0].receipt.gmailId = null;
    });
    second.mailbox.matches = [];
    // A receipt looked up within the last hour is not looked up again.
    second.clock.now += 60 * 60 * 1000;
    await second.service.disconnect();
    await second.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await second.service.idle();
    expect(second.service.send(sent.id)).toMatchObject({
      state: "sent",
      receipt: { gmailId: null },
    });
    second.mailbox.matches = [match("4243", sent.rfcMessageId as string)];
    second.clock.now += 60 * 60 * 1000;
    await second.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await second.service.idle();
    expect(second.service.send(sent.id)?.receipt?.gmailId).toBe("4243");
    expect(second.smtp.sends).toHaveLength(0);
  });

  it("looks up missing Gmail ids one at a time, at most 20 of the most recent per run", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    const sent = await first.service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    await first.store.update((state) => {
      const template = state.sends[0];
      state.sends = Array.from({ length: 25 }, (_, index) => {
        const copy = structuredClone(template);
        copy.id = `send-${index}`;
        copy.key = `conversation:bot-1:m-${index}`;
        copy.rfcMessageId = `<m-${index}@bastion>`;
        copy.receipt = {
          account: ACCOUNT,
          to: ACCOUNT,
          acceptedAt: `2026-12-14T08:00:${String(index).padStart(2, "0")}.000Z`,
          gmailId: null,
        };
        return copy;
      });
    });
    expect(sent.receipt?.gmailId).toBeNull();
    let open = 0;
    let most = 0;
    const looked: string[] = [];
    const second = await setup({
      sentMailbox: () => ({
        verify: async () => undefined,
        findByMessageId: async (messageId: string) => {
          open += 1;
          most = Math.max(most, open);
          looked.push(messageId);
          await new Promise((resolve) => setTimeout(resolve, 1));
          open -= 1;
          return [];
        },
      }),
    });
    await second.service.start();
    await second.service.idle();
    expect(most).toBe(1);
    expect(looked).toHaveLength(20);
    expect(looked[0]).toBe("<m-24@bastion>");
    expect(looked).not.toContain("<m-4@bastion>");
    expect(second.smtp.sends).toHaveLength(0);
  });

  it("does not starve older receipts: the next run looks up the ones not looked up yet", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await first.service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    await first.store.update((state) => {
      const template = state.sends[0];
      state.sends = Array.from({ length: 30 }, (_, index) => {
        const copy = structuredClone(template);
        copy.id = `send-${index}`;
        copy.key = `conversation:bot-1:m-${index}`;
        copy.rfcMessageId = `<m-${index}@bastion>`;
        copy.receipt = {
          account: ACCOUNT,
          to: ACCOUNT,
          acceptedAt: `2026-12-14T08:00:${String(index).padStart(2, "0")}.000Z`,
          gmailId: null,
        };
        return copy;
      });
    });
    const second = await setup();
    await second.service.start();
    await second.service.idle();
    expect(second.mailbox.lookups).toHaveLength(20);
    // A second run (a reconnect) looks up the 10 left, not the same 20 again.
    await second.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await second.service.idle();
    const looked = second.mailbox.lookups.map((lookup) => lookup.messageId);
    expect(looked).toHaveLength(30);
    expect(new Set(looked).size).toBe(30);
    expect(looked.slice(20)).toContain("<m-0@bastion>");
    // Within the hour, nothing is looked up again; after it, the least recently looked up first.
    await second.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await second.service.idle();
    expect(second.mailbox.lookups).toHaveLength(30);
    second.clock.now += 60 * 60 * 1000;
    await second.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await second.service.idle();
    expect(second.mailbox.lookups).toHaveLength(50);
    expect(second.mailbox.lookups[30].messageId).toBe("<m-29@bastion>");
    expect(second.smtp.sends).toHaveLength(0);
  });

  it("does not email again by its routine a reply already emailed by hand", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineSend = await service.createRoutineSend({
      routineId: "r-1",
      routineName: "Resumo diário",
      occurrenceId: "o-1",
      trigger: "manual",
      identity: "manual.1",
      botId: "bot-1",
      mailboxMessageId: "mailbox-1",
    });
    const preview = await service.previewConversationSend("bot-1", "msg-1");
    const byHand = await service.sendConversation("bot-1", "msg-1", preview.sha256, ACCOUNT);
    expect(byHand).toMatchObject({ kind: "conversation", state: "sent" });
    const routineResult = await service.replyReady(routineSend.key, {
      replyMessageId: "msg-1",
      text: REPLY,
    });
    await service.idle();
    expect(routineResult).toMatchObject({
      state: "cancelled",
      waitingFor: null,
      detail: "Already emailed by hand.",
    });
    expect(smtp.sends).toHaveLength(1);
  });
});

describe("PublicationService restart", () => {
  it("turns a send cut by a restart into uncertain and checks Gmail at start", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    const sent = await first.service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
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

  it("reads sends stored before lastAttemptAt and proposedTo existed", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await first.service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    const legacy = JSON.parse(await disk());
    delete legacy.sends[0].lastAttemptAt;
    delete legacy.sends[0].proposedTo;
    await writeFile(statePath, JSON.stringify(legacy), "utf8");
    const second = await setup();
    expect(second.service.board().sends[0]).toMatchObject({
      state: "sent",
      lastAttemptAt: null,
      proposedTo: null,
    });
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
    expect(pending).toMatchObject({
      state: "waiting",
      waitingFor: "confirmation",
      to: ACCOUNT,
      proposedTo: OTHER,
    });
    expect(smtp.sends).toHaveLength(0);
    await expect(service.confirm(waiting.id, textDigest("other"), OTHER)).rejects.toThrow(
      /changed/,
    );
    const confirmed = await service.confirm(waiting.id, textDigest(REPLY), OTHER);
    expect(confirmed).toMatchObject({ state: "sent", account: OTHER, to: OTHER, proposedTo: null });
    expect(smtp.sends[0]).toMatchObject({ account: OTHER, to: OTHER });
  });

  it("follows a reconnect while a confirmation is pending", async () => {
    const THIRD = "third@gmail.com";
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const waiting = await service.createRoutineSend(routine);
    await service.disconnect();
    await service.replyReady(waiting.key, { replyMessageId: "m-9", text: REPLY });
    await service.connect({ account: OTHER, appPassword: SECRET });
    await service.idle();
    expect(service.send(waiting.id)).toMatchObject({
      waitingFor: "confirmation",
      proposedTo: OTHER,
    });

    // Another account: the proposal and its detail follow what is connected now.
    await service.connect({ account: THIRD, appPassword: SECRET });
    await service.idle();
    const proposed = service.send(waiting.id);
    expect(proposed).toMatchObject({
      state: "waiting",
      waitingFor: "confirmation",
      account: ACCOUNT,
      proposedTo: THIRD,
    });
    expect(proposed?.detail).toContain(`connected as ${THIRD}`);
    expect(smtp.sends).toHaveLength(0);
    // The card the person reviewed said "To: second": it can't send to third.
    await expect(service.confirm(waiting.id, textDigest(REPLY), OTHER)).rejects.toThrow(
      /goes to third@gmail\.com.*Review it again/,
    );
    expect(service.send(waiting.id)).toMatchObject({
      state: "waiting",
      waitingFor: "confirmation",
      proposedTo: THIRD,
    });
    expect(smtp.sends).toHaveLength(0);
    const confirmed = await service.confirm(waiting.id, textDigest(REPLY), THIRD);
    expect(confirmed).toMatchObject({ state: "sent", account: THIRD, to: THIRD });
    expect(smtp.sends).toEqual([expect.objectContaining({ account: THIRD, to: THIRD })]);
  });

  it("resumes a failed send retried under another account once its own account is back", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["not-sent"];
    const failed = await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    expect(failed).toMatchObject({ state: "failed", account: ACCOUNT, attempts: 1 });
    await service.disconnect();
    await service.connect({ account: OTHER, appPassword: SECRET });
    // Retrying under another account asks for a confirmation and sends nothing.
    expect(await service.retry(failed.id)).toMatchObject({
      state: "waiting",
      waitingFor: "confirmation",
      proposedTo: OTHER,
    });
    expect(smtp.sends).toHaveLength(1);
    // Accepted behavior: reconnecting its original account sends it there without asking again.
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await service.idle();
    expect(service.send(failed.id)).toMatchObject({
      state: "sent",
      account: ACCOUNT,
      to: ACCOUNT,
      proposedTo: null,
      attempts: 2,
    });
    expect(smtp.sends.map((send) => send.account)).toEqual([ACCOUNT, ACCOUNT]);
  });

  it("sends a pending confirmation without asking once its own account is back", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const waiting = await service.createRoutineSend(routine);
    await service.disconnect();
    await service.replyReady(waiting.key, { replyMessageId: "m-9", text: REPLY });
    await service.connect({ account: OTHER, appPassword: SECRET });
    await service.idle();
    expect(service.send(waiting.id)?.waitingFor).toBe("confirmation");
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await service.idle();
    expect(service.send(waiting.id)).toMatchObject({
      state: "sent",
      account: ACCOUNT,
      to: ACCOUNT,
      proposedTo: null,
      attempts: 1,
    });
    expect(smtp.sends).toEqual([expect.objectContaining({ account: ACCOUNT, to: ACCOUNT })]);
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

describe("PublicationService workflow sends", () => {
  const input = {
    workflowId: "w1",
    workflowName: "After the survey",
    runId: "run-1",
    botId: "bot-2",
    text: REPLY,
  };
  const key = workflowSendKey("w1", "run-1");

  it("creates the send with the text frozen and sends it once, whoever asks again", async () => {
    const { service, smtp, mailbox, store } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    mailbox.matches = [match("55", rfcMessageIdFor(key, ACCOUNT))];
    const [first, second] = await Promise.all([
      service.createWorkflowSend(input),
      service.createWorkflowSend({ ...input, text: "Another text." }),
    ]);
    await service.idle();
    const third = await service.createWorkflowSend({ ...input, text: "A third text." });
    await service.idle();

    expect(second.id).toBe(first.id);
    expect(third).toMatchObject({ id: first.id, state: "sent", text: REPLY });
    expect(store.state.sends).toHaveLength(1);
    expect(smtp.sends).toHaveLength(1);
    expect(smtp.persistedBeforeDispatch).toEqual([true]);
    expect(smtp.sends[0]).toMatchObject({
      account: ACCOUNT,
      to: ACCOUNT,
      messageId: rfcMessageIdFor(key, ACCOUNT),
      subject: "Bastion: After the survey (workflow result, 2026-12-14 08:00 UTC)",
    });
    expect(smtp.sends[0].text).toBe(
      `${REPLY}\n\n-- \nSent by Bastion: result of a run of the workflow "After the survey" (run run-1).\n`,
    );
    expect(service.sendByKey(key)).toMatchObject({
      key,
      kind: "workflow",
      source: { kind: "workflow", workflowId: "w1", workflowName: "After the survey" },
      botId: "bot-2",
      mailboxMessageId: null,
      replyMessageId: null,
      textSha256: textDigest(REPLY),
      state: "sent",
      attempts: 1,
      receipt: { account: ACCOUNT, to: ACCOUNT, gmailId: "55" },
    });
  });

  it("waits for a connector, and survives a restart while it waits", async () => {
    const first = await setup();
    const created = await first.service.createWorkflowSend(input);
    await first.service.idle();
    expect(created).toMatchObject({ state: "waiting", waitingFor: "connector", account: null });
    expect(first.smtp.sends).toHaveLength(0);

    const second = await setup();
    await second.service.start();
    await second.service.connect({ account: ACCOUNT, appPassword: SECRET });
    await second.service.idle();
    expect(second.smtp.sends).toHaveLength(1);
    expect(second.service.sendByKey(key)).toMatchObject({ state: "sent", account: ACCOUNT });
  });

  it("created with no account connected, goes to the account connected next", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await service.disconnect();
    const created = await service.createWorkflowSend(input);
    expect(created).toMatchObject({ state: "waiting", waitingFor: "connector", account: null });
    await service.connect({ account: OTHER, appPassword: SECRET });
    await service.idle();
    // Created without an account, the send goes to whichever account is connected first.
    expect(smtp.sends).toHaveLength(1);
    expect(smtp.sends[0].to).toBe(OTHER);
  });

  it("turns a send cut by a restart into uncertain, then sent, without sending again", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    const sent = await first.service.createWorkflowSend(input);
    await first.service.idle();
    await first.store.update((state) => {
      state.sends[0].state = "sending";
      state.sends[0].receipt = null;
    });

    const second = await setup();
    expect(second.service.sendByKey(key)).toMatchObject({
      state: "uncertain",
      detail: SEND_RESTART_DETAIL,
    });
    // Asked again before Gmail was checked: nothing new is sent.
    expect(await second.service.createWorkflowSend(input)).toMatchObject({
      id: sent.id,
      state: "uncertain",
    });
    second.mailbox.matches = [match("78", rfcMessageIdFor(key, ACCOUNT))];
    await second.service.start();
    await second.service.idle();
    expect(second.service.sendByKey(key)).toMatchObject({
      state: "sent",
      attempts: 1,
      receipt: { gmailId: "78" },
    });
    expect(second.smtp.sends).toHaveLength(0);
  });

  it("does not send a result that is empty or too long, and says why", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const long = await service.createWorkflowSend({ ...input, text: "x".repeat(200_001) });
    const empty = await service.createWorkflowSend({ ...input, runId: "run-2", text: "  " });
    await service.idle();
    expect(long).toMatchObject({ state: "cancelled", text: null, detail: /too long/ });
    expect(empty).toMatchObject({ state: "cancelled", detail: /no text/ });
    expect(smtp.sends).toHaveLength(0);
  });

  it("is not taken for the send of a conversation reply of the same agent", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    await service.createWorkflowSend({ ...input, botId: "bot-1" });
    await service.idle();
    const preview = await service.previewConversationSend("bot-1", "msg-1");
    expect(preview.existing).toBeNull();
    await service.sendConversation("bot-1", "msg-1", textDigest(REPLY), ACCOUNT);
    expect(smtp.sends).toHaveLength(2);
  });
});

describe("PublicationStore versions", () => {
  it("reads a version 1 file as it is and writes it as the current version", async () => {
    const legacySend = {
      id: "send-1",
      key: conversationSendKey("bot-1", "msg-1"),
      kind: "conversation",
      source: { kind: "conversation", botId: "bot-1", botName: "Ada" },
      botId: "bot-1",
      mailboxMessageId: null,
      replyMessageId: "msg-1",
      text: REPLY,
      textSha256: textDigest(REPLY),
      account: ACCOUNT,
      to: ACCOUNT,
      rfcMessageId: "<bastion.x@gmail.com>",
      state: "sent",
      waitingFor: null,
      detail: null,
      attempts: 1,
      notFoundAt: null,
      receipt: {
        account: ACCOUNT,
        to: ACCOUNT,
        acceptedAt: "2026-12-01T08:00:00.000Z",
        gmailId: "9",
      },
      createdAt: "2026-12-01T08:00:00.000Z",
      updatedAt: "2026-12-01T08:00:00.000Z",
    };
    const legacy = JSON.stringify({ version: 1, connector: null, sends: [legacySend] });
    await writeFile(statePath, legacy, "utf8");

    const { service, store } = await setup();
    expect(PUBLICATION_STATE_VERSION).toBe(3);
    // Loading alone leaves the file as the older build wrote it.
    expect(await disk()).toBe(legacy);
    expect(store.state.version).toBe(PUBLICATION_STATE_VERSION);
    expect(service.board().sends).toMatchObject([
      { id: "send-1", state: "sent", proposedTo: null },
    ]);

    await service.createWorkflowSend({
      workflowId: "w1",
      workflowName: "After the survey",
      runId: "run-1",
      botId: "bot-2",
      text: REPLY,
    });
    await service.idle();
    const written = JSON.parse(await disk());
    expect(written.version).toBe(PUBLICATION_STATE_VERSION);
    expect(written.sends.map((send: EmailSend) => send.kind)).toEqual(["conversation", "workflow"]);

    const reopened = new PublicationStore(directory);
    await reopened.load();
    expect(reopened.state.sends).toHaveLength(2);
  });

  it("refuses a workflow send with a broken source, and a newer version", async () => {
    const { service } = await setup();
    await service.createWorkflowSend({
      workflowId: "w1",
      workflowName: "After the survey",
      runId: "run-1",
      botId: "bot-2",
      text: REPLY,
    });
    const good = JSON.parse(await disk());
    delete good.sends[0].source.runId;
    await writeFile(statePath, JSON.stringify(good), "utf8");
    await expect(new PublicationStore(directory).load()).rejects.toThrow(/refusing to overwrite/);

    await writeFile(statePath, JSON.stringify({ version: 4, connector: null, sends: [] }), "utf8");
    await expect(new PublicationStore(directory).load()).rejects.toThrow(/refusing to overwrite/);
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

  it("compares Gmail addresses as Gmail does: dots, +tags and googlemail.com", () => {
    const id = "<bastion.1@gmail.com>";
    const rewritten = match("1", id, {
      from: ["O.W.N.E.R@googlemail.com"],
      to: ["owner+bastion@gmail.com"],
    });
    expect(matchingReceipt([rewritten], id, ACCOUNT, ACCOUNT)?.gmailId).toBe("1");
    expect(normalizeGmailAddress("Ow.ner+x@GoogleMail.com")).toBe("owner@gmail.com");
    // Other domains keep dots and tags.
    expect(normalizeGmailAddress("o.wner+x@example.com")).toBe("o.wner+x@example.com");
    expect(
      matchingReceipt([match("1", id, { to: ["owner@example.com"] })], id, ACCOUNT, ACCOUNT),
    ).toBeNull();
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
      const uncertain = await service.sendConversation(
        "bot-1",
        "msg-1",
        textDigest(REPLY),
        ACCOUNT,
      );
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

describe("PublicationService group sends", () => {
  const input = {
    groupId: "g1",
    groupTitle: "Pilot",
    actionId: "a1",
    proposedBy: "Bia",
    recipients: ["ana@example.com", "rui@example.com"],
    subject: "Pilot plan",
    body: "The plan, as discussed.",
  };

  it("sends a confirmed group email once, to its recipients, with its subject", async () => {
    const { service, smtp, mailbox, later } = await setup();
    await expect(service.createGroupSend(input)).rejects.toThrow("Connect a Gmail account");
    expect(smtp.sends).toHaveLength(0);
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    const send = await service.createGroupSend(input);
    const again = await service.createGroupSend(input);
    expect(again.id).toBe(send.id);
    expect(smtp.sends).toHaveLength(1);
    expect(smtp.persistedBeforeDispatch).toEqual([true]);
    const [sent] = smtp.sends;
    expect(sent?.to).toBe("ana@example.com, rui@example.com");
    expect(sent?.subject).toBe("Pilot plan");
    expect(sent?.text).toContain("The plan, as discussed.");
    expect(sent?.text).toContain('the group "Pilot": proposed by Bia, confirmed by you');
    expect(envelopeRecipients(sent?.to ?? "")).toEqual(["ana@example.com", "rui@example.com"]);
    expect(service.sendByKey(groupSendKey("g1", "a1"))).toMatchObject({
      state: "sent",
      kind: "group",
      to: "ana@example.com, rui@example.com",
    });
    // An uncertain group send is reconciled like any other: found in Gmail by its Message-ID.
    smtp.outcomes.push("uncertain");
    const uncertain = await service.createGroupSend({ ...input, actionId: "a2" });
    expect(uncertain.state).toBe("uncertain");
    later();
    mailbox.matches = [
      match("77", uncertain.rfcMessageId as string, {
        to: ["ana@example.com", "rui@example.com"],
      }),
    ];
    expect((await service.reconcile(uncertain.id)).state).toBe("sent");
    expect(smtp.sends).toHaveLength(2);
  });

  it("retried under another account, reviews the group's recipients and the new account apart", async () => {
    const { service, smtp } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["not-sent"];
    const failed = await service.createGroupSend(input);
    expect(failed).toMatchObject({ state: "failed", account: ACCOUNT });
    await service.disconnect();
    await service.connect({ account: OTHER, appPassword: SECRET });
    const waiting = await service.retry(failed.id);
    // Where it goes is the group's recipients, never the account; the account is shown apart.
    expect(waiting).toMatchObject({
      state: "waiting",
      waitingFor: "confirmation",
      proposedTo: "ana@example.com, rui@example.com",
      proposedFrom: OTHER,
    });
    expect(waiting.detail).toContain(`from ${OTHER} to ana@example.com, rui@example.com`);
    expect(waiting.detail).not.toContain(`send to ${OTHER}`);
    expect(smtp.sends).toHaveLength(1);
    const sha = waiting.textSha256 as string;
    // A review of the account as the destination sends nothing.
    await expect(service.confirm(failed.id, sha, OTHER)).rejects.toThrow("Review it again");
    // The account changed again after the review: nothing is sent either.
    await service.disconnect();
    await service.connect({ account: "third@gmail.com", appPassword: SECRET });
    expect(service.send(failed.id)).toMatchObject({
      proposedTo: "ana@example.com, rui@example.com",
      proposedFrom: "third@gmail.com",
    });
    await service.disconnect();
    await service.connect({ account: OTHER, appPassword: SECRET });
    expect(service.send(failed.id)?.proposedFrom).toBe(OTHER);
    const sent = await service.confirm(failed.id, sha, "ana@example.com, rui@example.com");
    expect(sent).toMatchObject({
      state: "sent",
      account: OTHER,
      to: "ana@example.com, rui@example.com",
      proposedTo: null,
      proposedFrom: null,
    });
    expect(smtp.sends.map((item) => [item.account, item.to])).toEqual([
      [ACCOUNT, "ana@example.com, rui@example.com"],
      [OTHER, "ana@example.com, rui@example.com"],
    ]);
  });

  it("refuses a confirmation when another account than the one proposed is connected", async () => {
    const { service, smtp, store } = await setup();
    await service.connect({ account: ACCOUNT, appPassword: SECRET });
    smtp.outcomes = ["not-sent"];
    const failed = await service.createGroupSend(input);
    await service.disconnect();
    await service.connect({ account: OTHER, appPassword: SECRET });
    const waiting = await service.retry(failed.id);
    // Stale proposal: another account got connected without the proposal following it.
    await store.update((state) => {
      const send = state.sends.find((item) => item.id === failed.id);
      if (send) send.proposedFrom = "third@gmail.com";
    });
    await expect(
      service.confirm(failed.id, waiting.textSha256 as string, "ana@example.com, rui@example.com"),
    ).rejects.toThrow(`Gmail is now connected as ${OTHER}, not third@gmail.com`);
    expect(smtp.sends).toHaveLength(1);
  });

  it("reads a group confirmation stored before proposedFrom, even one addressed to the account", async () => {
    const first = await setup();
    await first.service.connect({ account: ACCOUNT, appPassword: SECRET });
    first.smtp.outcomes = ["not-sent", "not-sent"];
    // One to other people, one the group addressed to the sending account itself.
    const others = await first.service.createGroupSend(input);
    const self = await first.service.createGroupSend({
      ...input,
      actionId: "a-self",
      recipients: [OTHER],
    });
    await first.service.disconnect();
    await first.service.connect({ account: OTHER, appPassword: SECRET });
    await first.service.retry(others.id);
    await first.service.retry(self.id);
    // As stored before proposedFrom existed: proposedTo named the account.
    const legacy = JSON.parse(await disk());
    for (const send of legacy.sends) {
      expect(send.proposedFrom).toBe(OTHER);
      send.proposedTo = OTHER;
      delete send.proposedFrom;
    }
    await writeFile(statePath, JSON.stringify(legacy), "utf8");
    const second = await setup();
    expect(second.service.send(others.id)).toMatchObject({
      proposedTo: "ana@example.com, rui@example.com",
      proposedFrom: OTHER,
    });
    expect(second.service.send(self.id)).toMatchObject({ proposedTo: OTHER, proposedFrom: OTHER });
  });

  it("matches a receipt only when every recipient is on it", () => {
    const id = "<x@gmail.com>";
    const both = match("1", id, { to: ["a@example.com", "b@example.com"] });
    expect(matchingReceipt([both], id, ACCOUNT, "a@example.com, b@example.com")).toBe(both);
    const one = match("2", id, { to: ["a@example.com"] });
    expect(matchingReceipt([one], id, ACCOUNT, "a@example.com, b@example.com")).toBeNull();
  });
});
