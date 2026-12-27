// @vitest-environment node

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SMTPServer } from "smtp-server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Occurrence, RoutineDraft } from "../shared/routines";
import type { TurnResult } from "./agent-service";
import { GmailSmtp, type SentMailbox } from "./gmail-transport";
import { MailboxStore } from "./mailbox-store";
import { PublicationService, routineSendKey } from "./publication-service";
import { PublicationStore } from "./publication-store";
import { RoutineEmailBridge } from "./routine-email";
import { RoutineService } from "./routine-service";
import { RoutineStore } from "./routine-store";
import type { SecretVault } from "./secret-vault";

const ACCOUNT = "owner@gmail.com";
const SECRET = "abcdefghijklmnop";
const REPLY = "Daily summary ROUTINE-SYNTH-41: all suppliers answered.\nSecond line ✓";

/** A local SMTP server standing in for Gmail: every accepted message is recorded. */
let server: SMTPServer;
let port = 0;
let received: string[] = [];

beforeAll(async () => {
  server = new SMTPServer({
    secure: false,
    allowInsecureAuth: true,
    disabledCommands: ["STARTTLS"],
    logger: false,
    onAuth: (auth, _session, callback) =>
      auth.password === SECRET
        ? callback(null, { user: auth.username })
        : callback(new Error("no")),
    onData(stream, _session, callback) {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        received.push(Buffer.concat(chunks).toString("utf8"));
        callback();
      });
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server.server, "listening");
  const address = server.server.address();
  if (!address || typeof address === "string") throw new Error("No port.");
  port = address.port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

let root: string;
let app: App | null = null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-routine-email-"));
  received = [];
});

afterEach(async () => {
  await app?.close();
  app = null;
  await rm(root, { recursive: true, force: true });
});

const vault: SecretVault = {
  kind: () => "os",
  encrypt: (plain) => Buffer.from(`sealed:${plain}`).toString("base64"),
  decrypt: (cipher) => Buffer.from(cipher, "base64").toString("utf8").slice(7),
};

const noSentCopy = (): SentMailbox => ({
  verify: async () => undefined,
  findByMessageId: async () => [],
});

interface Turn {
  messageId: string;
  text: string;
}

/**
 * One app run over the data in `root`: real routine, mailbox and publication stores and services,
 * a real SMTP client, and a fake agent whose turns the test completes by hand.
 */
class App {
  readonly bots = new Set(["chief"]);
  readonly turns = new Map<string, Turn>();
  readonly mailbox = new MailboxStore(join(root, "user-data"), join(root, "shared"));
  routines!: RoutineService;
  publication!: PublicationService;
  bridge!: RoutineEmailBridge;
  /** Set to end a turn inside enqueue, before the routine records the delivery. */
  completeOnEnqueue: string | null = null;
  /** Unset to lose onDelivered (a crash between the delivery and the listener). */
  notifyDelivered = true;

  async open(): Promise<this> {
    await this.mailbox.initialize();
    const routineStore = new RoutineStore(join(root, "user-data"));
    await routineStore.load();
    const publicationStore = new PublicationStore(join(root, "user-data"));
    await publicationStore.load();
    this.routines = new RoutineService(routineStore, {
      botExists: (botId) => this.bots.has(botId),
      enqueue: async (input) => {
        const receipt = await this.mailbox.enqueue({
          sender: { kind: "user" },
          recipientBotIds: [input.botId],
          text: input.text,
          idempotencyKey: input.idempotencyKey,
        });
        if (this.completeOnEnqueue !== null) {
          await this.finishTurn(receipt.messageId, "completed", this.completeOnEnqueue);
        }
        return { messageId: receipt.messageId };
      },
      findDelivered: (key) => this.mailbox.findByIdempotencyKey(key),
      onDelivered: (occurrence) =>
        this.notifyDelivered ? this.bridge.handleDelivered(occurrence) : undefined,
    });
    this.publication = new PublicationService(publicationStore, {
      vault,
      smtp: new GmailSmtp({ host: "127.0.0.1", port, secure: false, insecure: true }),
      sentMailbox: noSentCopy,
      replies: { assistantReply: async () => null, botName: () => "Chief" },
      log: () => undefined,
    });
    this.bridge = new RoutineEmailBridge({
      publication: this.publication,
      routines: this.routines,
      mailbox: this.mailbox,
      agents: {
        botExists: (botId) => this.bots.has(botId),
        turnReply: async (_botId, turnId) => this.turns.get(turnId) ?? null,
      },
      log: () => undefined,
    });
    this.routines.onChanged(() => this.bridge.ownersChanged());
    await this.routines.start();
    await this.publication.start();
    return this;
  }

  async createRoutine(patch: Partial<RoutineDraft> = {}): Promise<string> {
    const routine = await this.routines.save(null, 0, {
      name: "Supplier summary",
      botId: "chief",
      text: "Summarize ROUTINE-SYNTH-41",
      schedule: null,
      requiresApproval: false,
      emailResult: true,
      ...patch,
    });
    return routine.id;
  }

  async fire(routineId: string): Promise<Occurrence> {
    const occurrence = await this.routines.fire(routineId, randomUUID());
    await this.settle();
    return occurrence;
  }

  /** Runs the routine message's turn to its end in the mailbox; returns the turn result. */
  async finishTurn(
    mailboxMessageId: string,
    terminal: "completed" | "failed" | "interrupted",
    text: string | null = null,
    report = true,
  ): Promise<TurnResult> {
    const delivery = this.mailbox.deliveryForMessage(mailboxMessageId);
    if (!delivery) throw new Error("No delivery.");
    const turnId = `turn-${delivery.id}`;
    await this.mailbox.markStarting(delivery.id);
    await this.mailbox.markRunning(delivery.id, turnId);
    const reply =
      terminal === "completed" && text ? { messageId: `message-${turnId}`, text } : null;
    if (reply) this.turns.set(turnId, reply);
    await this.mailbox.markTerminal(delivery.id, terminal);
    const result: TurnResult = {
      botId: delivery.recipientBotId,
      turnId,
      mailboxMessageId,
      idempotencyKey: this.mailbox.idempotencyKeyFor(mailboxMessageId),
      terminal,
      text: reply?.text ?? null,
      replyMessageId: reply?.messageId ?? null,
    };
    if (report) await this.bridge.handleTurnResult(result);
    return result;
  }

  sendOf(occurrence: Occurrence) {
    return this.publication.sendByKey(routineSendKey(occurrence.routineId, occurrence.id));
  }

  messageOf(occurrence: Occurrence): string {
    const stored = this.routines.board().occurrences.find((item) => item.id === occurrence.id);
    if (!stored?.messageId) throw new Error("The occurrence was not delivered.");
    return stored.messageId;
  }

  async settle(): Promise<void> {
    await this.bridge.idle();
    await this.publication.idle();
  }

  async close(): Promise<void> {
    await this.routines.stop();
    await this.settle();
    await this.publication.stop();
  }
}

async function open(): Promise<App> {
  app = await new App().open();
  return app;
}

async function restart(current: App): Promise<App> {
  await current.close();
  app = null;
  return await open();
}

function bodyOf(raw: string): string {
  return raw.slice(raw.indexOf("\r\n\r\n") + 4);
}

describe.sequential("routine results by email", () => {
  it("emails the routine's final reply once, even when the turn result repeats", async () => {
    const current = await open();
    await current.publication.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineId = await current.createRoutine();
    const occurrence = await current.fire(routineId);

    expect(current.sendOf(occurrence)).toMatchObject({
      state: "waiting",
      waitingFor: "reply",
      mailboxMessageId: current.messageOf(occurrence),
      source: { kind: "routine", routineName: "Supplier summary", trigger: "manual" },
    });
    expect(received).toHaveLength(0);

    const result = await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);
    await current.settle();
    const send = current.sendOf(occurrence);
    expect(send).toMatchObject({ state: "sent", text: REPLY, attempts: 1, to: ACCOUNT });
    expect(send?.replyMessageId).toBe(result.replyMessageId);
    expect(received).toHaveLength(1);
    expect(received[0]).toContain("Subject: Bastion: Supplier summary (manual run,");
    expect(bodyOf(received[0])).toContain("Daily summary ROUTINE-SYNTH-41");

    // The same result again, a late onDelivered and a sweep change nothing.
    await current.bridge.handleTurnResult(result);
    await current.bridge.handleDelivered(
      current.routines.board().occurrences.find((item) => item.id === occurrence.id) as Occurrence,
    );
    await current.bridge.sweep();
    await current.settle();
    expect(received).toHaveLength(1);
    expect(current.sendOf(occurrence)?.attempts).toBe(1);
  });

  it("cancels the send when the turn fails, and sends nothing", async () => {
    const current = await open();
    await current.publication.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineId = await current.createRoutine();
    const failed = await current.fire(routineId);
    await current.finishTurn(current.messageOf(failed), "failed");
    const interrupted = await current.fire(routineId);
    await current.finishTurn(current.messageOf(interrupted), "interrupted");
    const silent = await current.fire(routineId);
    await current.finishTurn(current.messageOf(silent), "completed", null);
    await current.settle();

    expect(current.sendOf(failed)).toMatchObject({
      state: "cancelled",
      detail: "The agent's turn failed; nothing was sent.",
    });
    expect(current.sendOf(interrupted)).toMatchObject({
      state: "cancelled",
      detail: "The agent's turn was interrupted; nothing was sent.",
    });
    expect(current.sendOf(silent)).toMatchObject({
      state: "cancelled",
      detail: "The agent finished without a reply to send; nothing was sent.",
    });
    expect(received).toHaveLength(0);
  });

  it("sends nothing for a routine without emailResult", async () => {
    const current = await open();
    await current.publication.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineId = await current.createRoutine({ emailResult: false });
    const occurrence = await current.fire(routineId);
    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);
    await current.bridge.sweep();
    await current.settle();
    expect(current.publication.board().sends).toEqual([]);
    expect(received).toHaveLength(0);
  });

  it("handles a turn that ends before the occurrence is recorded as delivered", async () => {
    const current = await open();
    await current.publication.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineId = await current.createRoutine();
    current.completeOnEnqueue = REPLY;
    const occurrence = await current.fire(routineId);
    await current.settle();

    expect(current.sendOf(occurrence)).toMatchObject({
      state: "sent",
      text: REPLY,
      attempts: 1,
      mailboxMessageId: current.messageOf(occurrence),
    });
    expect(received).toHaveLength(1);

    // Even when onDelivered never comes, the turn result alone creates and sends it.
    current.notifyDelivered = false;
    const alone = await current.fire(routineId);
    await current.settle();
    expect(current.sendOf(alone)).toMatchObject({ state: "sent", text: REPLY, attempts: 1 });
    expect(received).toHaveLength(2);
  });

  it("sends once after a restart between the delivery and the end of the turn", async () => {
    let current = await open();
    await current.publication.connect({ account: ACCOUNT, appPassword: SECRET });
    const routineId = await current.createRoutine();
    // Recorded as waiting for the reply before the app closed.
    const waiting = await current.fire(routineId);
    expect(current.sendOf(waiting)?.waitingFor).toBe("reply");
    // Closed before onDelivered created the send.
    current.notifyDelivered = false;
    const unseen = await current.fire(routineId);
    expect(current.sendOf(unseen)).toBeNull();
    // Both turns end while nobody listens (the agent's recovery after the restart).
    await current.finishTurn(current.messageOf(waiting), "completed", REPLY, false);
    await current.finishTurn(current.messageOf(unseen), "completed", `${REPLY} (2)`, false);
    const turns = new Map(current.turns);

    current = await restart(current);
    for (const [turnId, turn] of turns) current.turns.set(turnId, turn);
    expect(received).toHaveLength(0);
    await current.bridge.sweep();
    await current.settle();

    expect(current.sendOf(waiting)).toMatchObject({ state: "sent", text: REPLY, attempts: 1 });
    expect(current.sendOf(unseen)).toMatchObject({
      state: "sent",
      text: `${REPLY} (2)`,
      attempts: 1,
      mailboxMessageId: current.messageOf(unseen),
    });
    expect(received).toHaveLength(2);

    // Another restart and sweep sends nothing again.
    current = await restart(current);
    await current.bridge.sweep();
    await current.settle();
    expect(received).toHaveLength(2);
  });

  it("cancels a send waiting for the reply when the routine or its agent is deleted", async () => {
    const current = await open();
    const deletedRoutine = await current.createRoutine();
    const first = await current.fire(deletedRoutine);
    const orphaned = await current.createRoutine({ name: "Orphaned summary" });
    const second = await current.fire(orphaned);
    await current.routines.delete(deletedRoutine);
    await current.settle();
    expect(current.sendOf(first)).toMatchObject({
      state: "cancelled",
      detail: "The routine was deleted before the agent replied; nothing was sent.",
    });
    expect(current.sendOf(second)?.state).toBe("waiting");

    current.bots.delete("chief");
    await current.routines.handleBotsChanged([]);
    await current.settle();
    expect(current.sendOf(second)).toMatchObject({
      state: "cancelled",
      detail: "The routine's agent or thread was deleted before it replied; nothing was sent.",
    });
    expect(received).toHaveLength(0);
  });

  it("waits for Gmail when no account is connected, then sends once on connect", async () => {
    const current = await open();
    const routineId = await current.createRoutine();
    const occurrence = await current.fire(routineId);
    await current.finishTurn(current.messageOf(occurrence), "completed", REPLY);
    await current.settle();
    expect(current.sendOf(occurrence)).toMatchObject({ state: "waiting", waitingFor: "connector" });
    expect(received).toHaveLength(0);

    await current.publication.connect({ account: ACCOUNT, appPassword: SECRET });
    await current.settle();
    expect(current.sendOf(occurrence)).toMatchObject({ state: "sent", text: REPLY, attempts: 1 });
    expect(received).toHaveLength(1);
  });
});

describe("RoutineEmailBridge and a slow Gmail", () => {
  it("settles a turn result once the text is frozen, without waiting for SMTP", async () => {
    const store = new PublicationStore(join(root, "user-data"));
    await store.load();
    let release: () => void = () => undefined;
    let smtpCalls = 0;
    const publication = new PublicationService(store, {
      vault,
      smtp: {
        verify: async () => undefined,
        send: () => {
          smtpCalls += 1;
          return new Promise((resolve) => {
            release = () => resolve({ acceptedAt: "2026-12-14T08:00:01.000Z", response: "250 OK" });
          });
        },
      },
      sentMailbox: noSentCopy,
      replies: { assistantReply: async () => null, botName: () => "Chief" },
      log: () => undefined,
    });
    await publication.connect({ account: ACCOUNT, appPassword: SECRET });
    const occurrence = {
      id: "o1",
      routineId: "r1",
      botId: "chief",
      trigger: "manual",
      identity: "manual.1",
      emailResult: true,
      state: "delivered",
      messageId: "m1",
    } as unknown as Occurrence;
    const bridge = new RoutineEmailBridge({
      publication,
      routines: {
        board: () =>
          ({ routines: [{ id: "r1", name: "Daily" }], occurrences: [occurrence] }) as never,
      },
      mailbox: { findByIdempotencyKey: () => "m1", deliveryForMessage: () => null },
      agents: { botExists: () => true, turnReply: async () => null },
    });
    await bridge.handleTurnResult({
      botId: "chief",
      turnId: "t1",
      mailboxMessageId: "m1",
      idempotencyKey: routineSendKey("r1", "o1"),
      terminal: "completed",
      text: REPLY,
      replyMessageId: "a1",
    });
    // The listener returned with the text frozen; SMTP then starts and hangs in the background.
    const send = publication.sendByKey(routineSendKey("r1", "o1"));
    expect(send).toMatchObject({ text: REPLY, textSha256: expect.any(String) });
    for (let tries = 0; smtpCalls === 0 && tries < 100; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect(smtpCalls).toBe(1);
    expect(publication.sendByKey(routineSendKey("r1", "o1"))?.state).toBe("sending");
    release();
    await publication.idle();
    expect(publication.sendByKey(routineSendKey("r1", "o1"))?.state).toBe("sent");
  });
});
