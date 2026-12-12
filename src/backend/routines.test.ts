// @vitest-environment node
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RoutineDraft } from "../shared/routines";
import type { RoutinePublication, RoutinePublisher } from "./routine-publisher";
import { RoutineService } from "./routines";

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
