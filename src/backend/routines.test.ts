// @vitest-environment node
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readSync } from "node:fs";
import { mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RoutineDraft } from "../shared/routines";
import { BotStore } from "./bot-store";
import { ConnectorStore } from "./operator-connectors";
import type { RoutinePublication, RoutinePublisher } from "./routine-publisher";
import { RoutineService } from "./routines";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readSync: vi.fn(fs.readSync) };
});
let root: string;
let service: RoutineService;
let now: number;
const owner = "pilot";
const draft: RoutineDraft = {
  name: "Supplier summary",
  destination: "local:inbox",
  content: "IPÊ-27",
  fileId: null,
  schedule: null,
};
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-routines-"));
  now = Date.parse("2026-10-31T00:00:00Z");
  service = new RoutineService(root, undefined, () => now);
});
afterEach(async () => {
  await service.close();
  await rm(root, { recursive: true, force: true });
});

describe("individual workflows", () => {
  it("R01 runs the same version manually or daily, recovers the latest missed occurrence, and deduplicates a repeated DST minute after restart", async () => {
    const flow = service.save(owner, null, 0, {
      ...draft,
      schedule: { time: "01:30", zone: "America/New_York", missed: "latest" },
    });
    const id = randomUUID();
    expect(service.trigger(owner, flow.id, id)).toEqual(service.trigger(owner, flow.id, id));
    now = Date.parse("2026-11-01T05:30:10Z");
    service.tick();
    await service.close();
    service = new RoutineService(root, undefined, () => now);
    now = Date.parse("2026-11-01T06:30:30Z");
    service.tick();
    const runs = service.list(owner).runs;
    expect(runs).toHaveLength(2);
    expect(runs.map((r) => r.trigger).sort()).toEqual(["manual", "schedule"]);
    expect(
      runs.every(
        (r) =>
          r.content === draft.content &&
          r.state === "awaiting-approval" &&
          r.owner === owner &&
          r.version === 1,
      ),
    ).toBe(true);
    const skip = service.save(owner, null, 0, {
      ...draft,
      schedule: { time: "02:30", zone: "America/New_York", missed: "skip" },
    });
    now = Date.parse("2027-03-14T08:15:00Z");
    service.tick();
    expect(service.list(owner).runs.filter((r) => r.routineId === skip.id)).toHaveLength(0);
    expect(service.list(owner).runs.filter((r) => r.routineId === flow.id)).toHaveLength(3);
    expect(service.list("other").runs).toEqual([]);
  });
  it("R01 commits an already due v1 occurrence with an edit, then schedules only v2", async () => {
    now = Date.parse("2026-12-10T08:59:40Z");
    const before = { ...draft, schedule: { time: "09:00", zone: "UTC", missed: "skip" as const } };
    const flow = service.save(owner, null, 0, before);
    now += 30_000;
    service.save(owner, flow.id, 1, { ...before, name: "New name" });
    service.tick();
    await service.close();
    service = new RoutineService(root, undefined, () => now);
    now += 86_400_000;
    service.tick();
    service.tick();
    expect(service.list(owner).runs.map((r) => [r.occurrence, r.name, r.version])).toEqual([
      ["daily:UTC:2026-12-11 09:00", "New name", 2],
      ["daily:UTC:2026-12-10 09:00", draft.name, 1],
    ]);
  });
  it.each(["skip", "latest"] as const)(
    "R01 persists the %s policy across both a short and a long shutdown",
    async (missed) => {
      now = Date.parse("2026-12-10T08:59:00Z");
      service.save(owner, null, 0, { ...draft, schedule: { time: "09:00", zone: "UTC", missed } });
      for (const instant of ["2026-12-10T09:00:13Z", "2026-12-15T09:05:00Z"]) {
        await service.close();
        now = Date.parse(instant);
        service = new RoutineService(root, undefined, () => now);
        service.tick();
      }
      expect(service.list(owner).runs.map((r) => r.occurrence)).toEqual(
        missed === "latest" ? ["daily:UTC:2026-12-15 09:00", "daily:UTC:2026-12-10 09:00"] : [],
      );
    },
  );
  it("R01/R02 blocks file reads, signed events and scheduled runs as soon as the owner disappears, including legacy grants on restart", async () => {
    await service.close();
    let active = true;
    const options = { ownerExists: () => active };
    service = new RoutineService(root, undefined, () => now, options);
    const source = join(root, "source");
    await writeFile(source, "Document");
    const grant = service.selectFile(owner, source);
    const flow = service.save(owner, null, 0, {
      ...draft,
      fileId: grant.id,
      schedule: { time: "09:00", zone: "UTC", missed: "latest" },
    });
    const keys = generateKeyPairSync("ed25519");
    await service.configureWebhook(
      owner,
      flow.id,
      keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
    );
    const body = Buffer.from(
      JSON.stringify({ routineId: flow.id, id: randomUUID(), destination: flow.destination }),
    );
    const signature = sign(null, body, keys.privateKey).toString("hex");
    active = false;
    vi.mocked(readSync).mockClear();
    now += 86_400_000;
    service.tick();
    expect(() => service.acceptWebhook(flow.id, body, signature)).toThrow();
    await service.close();
    service = new RoutineService(root, undefined, () => now, options);
    service.tick();
    expect(() => service.acceptWebhook(flow.id, body, signature)).toThrow();
    expect(readSync).toHaveBeenCalledTimes(0);
    const db = new DatabaseSync(join(root, "routines.sqlite"));
    try {
      for (const table of ["inputs", "run_log", "webhook_events"])
        expect(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
      expect(db.prepare("SELECT pubkey FROM routines").get()?.pubkey).toBeNull();
    } finally {
      db.close();
    }
  });
  it("R02 accepts the real loopback HTTP callback once, checks signatures and destination, and rejects revoked keys", async () => {
    const flow = service.save(owner, null, 0, draft);
    const keys = generateKeyPairSync("ed25519");
    await service.configureWebhook(
      owner,
      flow.id,
      keys.publicKey.export({ format: "pem", type: "spki" }).toString(),
    );
    const uri = service.list(owner).webhookOrigin + `/routines/${flow.id}`;
    const payload = { id: randomUUID(), routineId: flow.id, destination: flow.destination };
    const post = (data: typeof payload, signature?: string) => {
      const body = JSON.stringify(data);
      return fetch(uri, {
        method: "POST",
        body,
        headers: {
          "x-openbot-signature":
            signature ?? sign(null, Buffer.from(body), keys.privateKey).toString("hex"),
        },
      });
    };
    const receipt = await (await post(payload)).json();
    expect(await (await post(payload)).json()).toEqual(receipt);
    expect((await post({ ...payload, destination: "other" })).status).toBe(403);
    expect((await post(payload, "0".repeat(128))).status).toBe(403);
    await service.configureWebhook(owner, flow.id, null);
    expect((await post(payload)).status).toBe(403);
    expect(service.list(owner).runs).toHaveLength(1);
  });
  it("R03 binds publication to the approved file bytes and destination, while E02 pins running versions", async () => {
    const file = join(root, "proposal.txt");
    await writeFile(file, "ORIGINAL");
    const picked = service.selectFile(owner, file);
    const flow = service.save(owner, null, 0, { ...draft, fileId: picked.id });
    const run = service.trigger(owner, flow.id, randomUUID());
    await expect(service.publish(owner, run.id)).rejects.toThrow("approval");
    service.approve(owner, run.id, run.sha256);
    const changed = service.save(owner, flow.id, 1, {
      ...draft,
      destination: "connector:" + randomUUID(),
    });
    expect(changed.version).toBe(2);
    expect(service.list(owner).runs[0]).toMatchObject({
      version: 1,
      state: "approved",
      destination: "local:inbox",
    });
    await writeFile(file, "CHANGED");
    const refresh = await service.publish(owner, run.id);
    expect(refresh).toMatchObject({
      state: "awaiting-approval",
      version: 1,
      receipt: null,
      content: "IPÊ-27\n\nCHANGED",
    });
    expect(() => service.approve(owner, run.id, run.sha256)).toThrow("changed");
    service.approve(owner, run.id, refresh.sha256);
    const revised = service.revise(owner, run.id);
    expect(revised).toMatchObject({
      version: 2,
      state: "awaiting-approval",
      destination: changed.destination,
    });
    await expect(service.publish(owner, run.id)).rejects.toThrow("approval");
    expect(() => service.save(owner, flow.id, 1, draft)).toThrow("newer version");
  });
  it("refuses replacement, links, oversize and revoked input before any approved delivery", async () => {
    const path = join(root, "source"),
      other = join(root, "another");
    await writeFile(path, "ORIGINAL");
    await writeFile(other, "UNAUTHORIZED");
    const grant = service.selectFile(owner, path);
    const flow = service.save(owner, null, 0, { ...draft, fileId: grant.id });
    const run = service.trigger(owner, flow.id, randomUUID());
    service.approve(owner, run.id, run.sha256);
    await rename(path, path + "-old");
    await symlink(other, path);
    expect((await service.publish(owner, run.id)).state).toBe("blocked");
    await rm(path);
    await writeFile(path, "ORIGINAL");
    expect(service.revise(owner, run.id).state).toBe("blocked");
    await rm(path);
    await rename(path + "-old", path);
    await writeFile(path, "x".repeat(100001));
    expect(service.revise(owner, run.id).state).toBe("blocked");
    await writeFile(path, "ORIGINAL");
    expect(service.revise(owner, run.id).state).toBe("awaiting-approval");
    service.revokeFile(owner, grant.id);
    expect(service.revise(owner, run.id).state).toBe("blocked");
  });

  it("R03 reconciles one accepted POST and uncertain outcome across restart, never replaying the write", async () => {
    await service.close();
    let writes = 0,
      lookups = 0,
      received: RoutinePublication | undefined;
    const publisher: RoutinePublisher = {
      async publish(input) {
        writes++;
        received = input;
        throw new Error("Lost response");
      },
      async reconcile(input) {
        lookups++;
        return input.id === received?.id ? { receipt: "record-27" } : null;
      },
    };
    service = new RoutineService(root, publisher, () => now);
    const flow = service.save(owner, null, 0, {
      ...draft,
      destination: "connector:" + randomUUID(),
    });
    const run = service.trigger(owner, flow.id, randomUUID());
    service.approve(owner, run.id, run.sha256);
    expect((await service.publish(owner, run.id)).state).toBe("uncertain");
    expect(received?.sha256).toBe(createHash("sha256").update(draft.content).digest("hex"));
    await service.close();
    service = new RoutineService(root, publisher, () => now);
    expect(await service.publish(owner, run.id)).toMatchObject({
      state: "delivered",
      receipt: "record-27",
    });
    expect(await service.publish(owner, run.id)).toMatchObject({ state: "delivered" });
    expect({ writes, lookups }).toEqual({ writes: 1, lookups: 1 });
  });
  it("D01/R03 keeps the last committed selection and a single publication after a failed switch and lost response", async () => {
    await service.close();
    const sent: string[] = [];
    const received: string[] = [];
    let accepted!: () => void, loseResponse!: () => void;
    const atDestination = new Promise<void>((resolve) => {
      accepted = resolve;
    });
    const release = new Promise<void>((resolve) => {
      loseResponse = resolve;
    });
    const publisher: RoutinePublisher = {
      async publish(input) {
        sent.push(input.id);
        accepted();
        await release;
        throw Error("Connection closed after commit");
      },
      async reconcile(input) {
        received.push(input.id);
        return sent.includes(input.id) ? { receipt: "ledger-42" } : null;
      },
    };
    service = new RoutineService(root, publisher, () => now);
    const flow = service.save(owner, null, 0, {
      ...draft,
      destination: "connector:" + randomUUID(),
    });
    const run = service.trigger(owner, flow.id, randomUUID());
    service.approve(owner, run.id, run.sha256);
    const publishing = service.publish(owner, run.id);
    const memory = new BotStore(root, root).taskMemory;
    try {
      await atDestination;
      expect(memory.setStrategy(owner, "siesta", null).selected).toBe("siesta");
      const db = new DatabaseSync(join(root, "task-memory", owner + ".sqlite"));
      try {
        db.exec(
          "CREATE TRIGGER fail_selection BEFORE INSERT ON settings WHEN NEW.key='strategyRevision' BEGIN SELECT RAISE(ABORT,'interrupted save'); END",
        );
        expect(() => memory.setStrategy(owner, "native", null)).toThrow("interrupted save");
        db.exec("DROP TRIGGER fail_selection");
      } finally {
        db.close();
      }
    } finally {
      loseResponse();
      memory.close();
    }
    expect((await publishing).state).toBe("uncertain");
    await service.close();
    service = new RoutineService(root, publisher, () => now);
    const reopened = new BotStore(root, root).taskMemory;
    try {
      expect(reopened.readStrategy(owner).selected).toBe("siesta");
      expect(await service.publish(owner, run.id)).toMatchObject({
        id: run.id,
        state: "delivered",
        receipt: "ledger-42",
      });
      expect(await service.publish(owner, run.id)).toMatchObject({
        id: run.id,
        receipt: "ledger-42",
      });
      expect(sent).toHaveLength(1);
      expect(received).toEqual(sent);
    } finally {
      reopened.close();
    }
  });

  it("R03 persists proof across restart and binds retry to a fresh exact approval after a file change", async () => {
    await service.close();
    const cfg = { service: "discord", target: "1234", token: "synthetic" };
    let attempts = 0,
      effects = 0;
    let outcome: "success" | "reject" | "ambiguous" = "success";
    const store = new ConnectorStore(root, async (_url, opts) => {
      if (opts.method === "GET") return Response.json({ id: "fake-account" });
      attempts++;
      if (outcome === "reject") return new Response("private server details", { status: 403 });
      if (outcome === "ambiguous") return new Response("private server details", { status: 503 });
      effects++;
      return Response.json({ id: "delivery-" + effects });
    });
    try {
      service = new RoutineService(root, store, () => now);
      const target = await store.connect(cfg);
      const path = join(root, "publication.txt");
      await writeFile(path, "Before");
      const file = service.selectFile(owner, path);
      const flow = service.save(owner, null, 0, {
        ...draft,
        fileId: file.id,
        destination: target.id,
      });
      const approve = () => {
        const run = service.trigger(owner, flow.id, randomUUID());
        return service.approve(owner, run.id, run.sha256);
      };
      const first = approve();
      store.disconnect(target.id);
      expect(await service.publish(owner, first.id)).toMatchObject({
        state: "approved",
        approval: { actor: "operator", sha256: first.sha256, version: 1, destination: target.id },
      });
      expect({ attempts, effects }).toEqual({ attempts: 0, effects: 0 });
      await service.close();
      service = new RoutineService(root, store, () => now);
      await store.connect(cfg);
      await writeFile(path, "Changed");
      const changed = await service.publish(owner, first.id);
      expect(changed.state).toBe("awaiting-approval");
      expect(attempts).toBe(0);
      service.approve(owner, first.id, changed.sha256);
      expect(await service.publish(owner, first.id)).toMatchObject({
        id: first.id,
        occurrence: first.occurrence,
        state: "delivered",
        receipt: "delivery-1",
      });
      outcome = "reject";
      const rejected = approve();
      expect(await service.publish(owner, rejected.id)).toMatchObject({
        state: "rejected",
        detail: "discord denied delivery (HTTP 403).",
      });
      outcome = "ambiguous";
      const ambiguous = approve();
      expect((await service.publish(owner, ambiguous.id)).state).toBe("uncertain");
      await service.close();
      service = new RoutineService(root, store, () => now);
      expect(await service.publish(owner, ambiguous.id)).toMatchObject({
        id: ambiguous.id,
        state: "uncertain",
        receipt: null,
      });
      expect(service.list(owner).runs.find((r) => r.id === rejected.id)?.detail).toBe(
        "discord denied delivery (HTTP 403).",
      );
      expect({ attempts, effects }).toEqual({ attempts: 3, effects: 1 });
    } finally {
      store.close();
    }
  });
  it("R03 reopens an old uncertain occurrence only with durable zero-send evidence", async () => {
    await service.close();
    // Null receipts in the original four-column table do not distinguish dispatch from a crash.
    const db = new DatabaseSync(join(root, "operator-connections.sqlite"));
    db.exec(
      "CREATE TABLE sends(id TEXT PRIMARY KEY,dest TEXT NOT NULL,hash TEXT NOT NULL,receipt TEXT)",
    );
    const store = new ConnectorStore(root, async () => {
      throw new Error("No destination call expected");
    });
    const runsDb = new DatabaseSync(join(root, "routines.sqlite"));
    try {
      service = new RoutineService(root, store, () => now);
      const dest = "connector:" + randomUUID();
      const flow = service.save(owner, null, 0, { ...draft, destination: dest });
      for (const evidence of ["legacy", "absent", "not-sent"]) {
        const run = service.trigger(owner, flow.id, randomUUID());
        const hash = createHash("sha256").update(run.content).digest("hex");
        if (evidence === "legacy")
          db.prepare("INSERT INTO sends(id,dest,hash) VALUES(?,?,?)").run(run.id, dest, hash);
        if (evidence === "not-sent")
          await expect(store.publish({ ...run, sha256: hash })).rejects.toMatchObject({
            outcome: "not-sent",
          });
        runsDb
          .prepare("UPDATE run_log SET body=? WHERE id=?")
          .run(JSON.stringify({ ...run, state: "uncertain" }), run.id);
        const resumed = await service.reconcile(owner, run.id);
        expect(resumed.state).toBe(evidence === "not-sent" ? "awaiting-approval" : "uncertain");
        expect(resumed.id).toBe(run.id);
      }
    } finally {
      runsDb.close();
      store.close();
      db.close();
    }
  });
  it("E02 executes the pinned order of visual content steps while the operator edits a newer version", () => {
    const flow = service.save(owner, null, 0, {
      ...draft,
      steps: [
        { kind: "append-text", text: "First" },
        { kind: "append-text", text: "Second" },
      ],
    });
    const old = service.trigger(owner, flow.id, randomUUID());
    const update = service.save(owner, flow.id, flow.version, {
      ...draft,
      steps: [
        { kind: "append-text", text: "Second" },
        { kind: "append-text", text: "First" },
      ],
    });
    const current = service.trigger(owner, update.id, randomUUID());
    expect(old.content).toBe("IPÊ-27\n\nFirst\n\nSecond");
    expect(current.content).toBe("IPÊ-27\n\nSecond\n\nFirst");
    expect(service.approve(owner, old.id, old.sha256).version).toBe(1);
  });

  it("delivers to the persistent local inbox and prevents one agent from approving another agent's run", async () => {
    const flow = service.save(owner, null, 0, draft);
    const run = service.trigger(owner, flow.id, randomUUID());
    expect(() => service.approve("other", run.id, run.sha256)).toThrow("Unknown run");
    service.approve(owner, run.id, run.sha256);
    const result = await service.publish(owner, run.id);
    expect(result.state).toBe("delivered");
    expect((await service.publish(owner, run.id)).receipt).toBe(result.receipt);
  });
});

it.each(["deadline", "withdrawal", "one-use"])(
  "M02/R03 checks %s at dispatch for unchanged queued publications",
  async (scenario) => {
    await service.close();
    const effects: string[] = [];
    const publisher: RoutinePublisher = {
      publish: vi.fn(async (input) => {
        effects.push(input.id);
        return { receipt: "receipt-" + input.id };
      }),
      reconcile: vi.fn(),
    };
    service = new RoutineService(root, publisher, () => now);
    const flow = service.save(owner, null, 0, {
      ...draft,
      destination: "connector:" + randomUUID(),
    });
    const first = service.trigger(owner, flow.id, randomUUID());
    const second = service.trigger(owner, flow.id, randomUUID());
    const expiresAt = now + 1000;
    service.approve(owner, first.id, first.sha256, { expiresAt, alternativeRunId: second.id });
    await service.close();
    service = new RoutineService(root, publisher, () => now);
    if (scenario === "deadline") now = expiresAt;
    if (scenario === "withdrawal") service.revokeApproval(owner, first.id);
    const dispatch = await Promise.allSettled([
      service.publish(owner, first.id),
      service.publish(owner, second.id),
    ]);
    if (scenario === "one-use") {
      expect(dispatch.every((item) => item.status === "fulfilled")).toBe(true);
      expect(publisher.publish).toHaveBeenCalledTimes(1);
      expect(effects).toHaveLength(1);
      const runs = service.list(owner).runs;
      expect(runs.find((run) => run.id === effects[0])).toMatchObject({
        state: "delivered",
        receipt: "receipt-" + effects[0],
      });
      expect(runs.find((run) => run.id !== effects[0])?.detail).toMatch(/already used/);
    } else {
      expect(publisher.publish).toHaveBeenCalledTimes(0);
      expect(effects).toHaveLength(0);
      const runs = service.list(owner).runs;
      expect(
        runs.every((run) => run.sha256 === first.sha256 && run.state === "awaiting-approval"),
      ).toBe(true);
      expect(
        runs.every((run) => run.detail?.includes(scenario === "deadline" ? "expired" : "revoked")),
      ).toBe(true);
    }
  },
);
