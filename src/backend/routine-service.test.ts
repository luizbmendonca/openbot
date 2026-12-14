// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoutineDraft } from "../shared/routines";
import {
  type RoutinePort,
  RoutineService,
  routineDigest,
  routineIdempotencyKey,
} from "./routine-service";
import { RoutineStore } from "./routine-store";

let root: string;
let now: number;
let service: RoutineService;
let mailbox: FakeMailbox;

const DRAFT: RoutineDraft = {
  name: "Supplier summary",
  botId: "chief",
  text: "Summarize ROUTINE-SYNTH-27",
  schedule: null,
  requiresApproval: false,
};

/** An idempotent mailbox like MailboxStore: one message per key. */
class FakeMailbox implements RoutinePort {
  readonly bots = new Set(["chief", "sales"]);
  readonly messages = new Map<string, { id: string; botId: string; text: string }>();
  enqueues = 0;
  /** When set, the next enqueue waits for this before committing. */
  gate: Promise<void> | null = null;
  failNext: string | null = null;

  botExists = (botId: string) => this.bots.has(botId);

  enqueue = async (input: { botId: string; text: string; idempotencyKey: string }) => {
    this.enqueues += 1;
    if (this.gate) await this.gate;
    if (this.failNext) {
      const message = this.failNext;
      this.failNext = null;
      throw new Error(message);
    }
    if (!this.bots.has(input.botId)) throw new Error("The routine's agent no longer exists.");
    const existing = this.messages.get(input.idempotencyKey);
    if (existing) return { messageId: existing.id };
    const message = { id: randomUUID(), botId: input.botId, text: input.text };
    this.messages.set(input.idempotencyKey, message);
    return { messageId: message.id };
  };

  findDelivered = (key: string) => this.messages.get(key)?.id ?? null;
}

async function open(): Promise<RoutineService> {
  const store = new RoutineStore(root);
  await store.load();
  return new RoutineService(store, mailbox, { clock: () => now });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-routines-"));
  now = Date.parse("2026-12-14T12:00:00Z");
  mailbox = new FakeMailbox();
  service = await open();
});

afterEach(async () => {
  await service.stop();
  await rm(root, { recursive: true, force: true });
});

describe("RoutineService manual fire", () => {
  it("delivers a manual fire once with a deterministic mailbox key", async () => {
    const routine = await service.save(null, 0, DRAFT);
    const requestId = randomUUID();
    const occurrence = await service.fire(routine.id, requestId);

    expect(occurrence).toMatchObject({
      routineId: routine.id,
      identity: `manual.${requestId}`,
      trigger: "manual",
      state: "delivered",
      botId: "chief",
      text: DRAFT.text,
    });
    const key = routineIdempotencyKey(routine.id, occurrence.id);
    expect(key).not.toContain(":");
    expect(mailbox.messages.get(key)).toMatchObject({ botId: "chief", text: DRAFT.text });
    expect(occurrence.messageId).toBe(mailbox.messages.get(key)?.id);
    expect(mailbox.enqueues).toBe(1);
  });

  it("returns the existing occurrence for the same request id", async () => {
    const routine = await service.save(null, 0, DRAFT);
    const requestId = randomUUID();
    const first = await service.fire(routine.id, requestId);
    const again = await service.fire(routine.id, requestId);
    const concurrent = await Promise.all([
      service.fire(routine.id, requestId),
      service.fire(routine.id, requestId),
    ]);

    expect(again.id).toBe(first.id);
    expect(concurrent.map((item) => item.id)).toEqual([first.id, first.id]);
    expect(mailbox.enqueues).toBe(1);
    expect(service.board().occurrences).toHaveLength(1);
  });

  it("snapshots the version, text and agent on the occurrence", async () => {
    const routine = await service.save(null, 0, DRAFT);
    const first = await service.fire(routine.id, randomUUID());
    const edited = await service.save(routine.id, 1, { ...DRAFT, botId: "sales", text: "New" });
    const second = await service.fire(routine.id, randomUUID());

    expect(edited.version).toBe(2);
    expect(first).toMatchObject({
      version: 1,
      botId: "chief",
      text: DRAFT.text,
      sha256: routineDigest(1, "chief", DRAFT.text),
    });
    expect(second).toMatchObject({ version: 2, botId: "sales", text: "New" });
    expect(service.board().occurrences.find((item) => item.id === first.id)).toMatchObject({
      version: 1,
      text: DRAFT.text,
    });
  });

  it("rejects a save from a stale version", async () => {
    const routine = await service.save(null, 0, DRAFT);
    await service.save(routine.id, 1, { ...DRAFT, name: "Renamed" });
    await expect(service.save(routine.id, 1, DRAFT)).rejects.toThrow("newer version");
    expect(service.board().routines[0]).toMatchObject({ version: 2, name: "Renamed" });
  });

  it("rejects an unknown agent and invalid input", async () => {
    await expect(service.save(null, 0, { ...DRAFT, botId: "ghost" })).rejects.toThrow(
      "Unknown agent",
    );
    await expect(service.save(null, 0, { ...DRAFT, text: "  " })).rejects.toThrow("required");
    await expect(
      service.save(null, 0, {
        ...DRAFT,
        schedule: { time: "25:00", zone: "UTC", missed: "latest" },
      }),
    ).rejects.toThrow("Invalid daily schedule");
    await expect(
      service.save(null, 0, {
        ...DRAFT,
        schedule: { time: "09:00", zone: "Mars/Olympus", missed: "latest" },
      }),
    ).rejects.toThrow("time zone");
    expect(service.board().routines).toEqual([]);
  });

  it("marks a refused enqueue as failed with the reason", async () => {
    const routine = await service.save(null, 0, DRAFT);
    mailbox.failNext = "Mailbox is full.";
    const occurrence = await service.fire(routine.id, randomUUID());
    expect(occurrence).toMatchObject({ state: "failed", detail: "Mailbox is full." });
  });

  it("notifies listeners with the board", async () => {
    const boards: number[] = [];
    service.onChanged((board) => boards.push(board.occurrences.length));
    const routine = await service.save(null, 0, DRAFT);
    await service.fire(routine.id, randomUUID());
    expect(boards.at(-1)).toBe(1);
  });
});

describe("RoutineService restart and reconcile", () => {
  /** Fires with an enqueue that never returns, then reopens the store as after a crash. */
  async function interruptedFire(commitInMailbox: boolean) {
    const routine = await service.save(null, 0, DRAFT);
    mailbox.gate = new Promise<void>(() => undefined);
    const pending = service.fire(routine.id, randomUUID());
    void pending;
    await vi.waitFor(() => expect(mailbox.enqueues).toBe(1));
    const [occurrence] = service.board().occurrences;
    expect(occurrence.state).toBe("delivering");
    if (commitInMailbox) {
      mailbox.messages.set(routineIdempotencyKey(routine.id, occurrence.id), {
        id: "message-committed",
        botId: "chief",
        text: DRAFT.text,
      });
    }
    mailbox.gate = null;
    service = await open();
    return { routine, occurrence };
  }

  it("shows an interrupted delivery as uncertain and never redelivers it on its own", async () => {
    const { occurrence } = await interruptedFire(false);
    expect(service.board().occurrences[0]).toMatchObject({
      id: occurrence.id,
      state: "uncertain",
      detail: "App restarted during delivery; reconcile.",
    });
    await service.start();
    await service.tick();
    expect(mailbox.enqueues).toBe(1);
    expect(service.board().occurrences[0].state).toBe("uncertain");
  });

  it("reconciles to delivered without enqueueing when the mailbox already has it", async () => {
    const { occurrence } = await interruptedFire(true);
    const reconciled = await service.reconcile(occurrence.id);
    expect(reconciled).toMatchObject({ state: "delivered", messageId: "message-committed" });
    expect(mailbox.enqueues).toBe(1);
  });

  it("delivers once under the same key when the mailbox does not have it", async () => {
    const { routine, occurrence } = await interruptedFire(false);
    const reconciled = await service.reconcile(occurrence.id);
    expect(reconciled.state).toBe("delivered");
    expect(mailbox.enqueues).toBe(2);
    expect(mailbox.messages.size).toBe(1);
    expect(reconciled.messageId).toBe(
      mailbox.messages.get(routineIdempotencyKey(routine.id, occurrence.id))?.id,
    );
    await expect(service.reconcile(occurrence.id)).rejects.toThrow("Only an uncertain");
    expect(mailbox.enqueues).toBe(2);
  });

  it("reconciles only uncertain occurrences", async () => {
    const routine = await service.save(null, 0, DRAFT);
    const delivered = await service.fire(routine.id, randomUUID());
    await expect(service.reconcile(delivered.id)).rejects.toThrow("Only an uncertain");
    const held = await service.save(null, 0, { ...DRAFT, requiresApproval: true });
    const waiting = await service.fire(held.id, randomUUID());
    await expect(service.reconcile(waiting.id)).rejects.toThrow("Only an uncertain");
    expect(mailbox.enqueues).toBe(1);
  });
});
