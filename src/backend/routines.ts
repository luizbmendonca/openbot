import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Routine, RoutineBoard, RoutineDraft, RoutineRun } from "../shared/routines";
import { PilotInbox, type RoutinePublisher } from "./routine-publisher";
import { lastDailyOccurrence } from "./routine-schedule";

const MAX_BYTES = 100_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const destinationPattern = /^(?:local:inbox|connector:[a-f0-9-]{36})$/i;
const digest = (version: number, destination: string, content: string) =>
  createHash("sha256")
    .update(JSON.stringify([version, destination, content]))
    .digest("hex");
function parsed<T>(value: unknown): T {
  return JSON.parse(String(value)) as T;
}
function required(value: unknown, max: number, name: string) {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error(`Invalid ${name}.`);
  return value;
}
function validate(draft: RoutineDraft) {
  if (!draft || typeof draft !== "object") throw new Error("Invalid workflow.");
  required(draft.name, 120, "workflow name");
  if (!destinationPattern.test(draft.destination))
    throw new Error("Select an authorized destination.");
  if (
    typeof draft.content !== "string" ||
    Buffer.byteLength(draft.content) > MAX_BYTES ||
    (!draft.content.trim() && !draft.fileId && !draft.steps?.length)
  )
    throw new Error("Supply text or a selected file (maximum 100 KB).");
  if (draft.steps !== undefined) {
    if (!Array.isArray(draft.steps) || draft.steps.length > 32)
      throw new Error("A workflow supports up to 32 content steps.");
    for (const step of draft.steps) {
      if (step?.kind === "append-text") required(step.text, MAX_BYTES, "step text");
      else if (step?.kind === "append-file" && uuid.test(step.fileId))
        required(step.name, 500, "file name");
      else throw new Error("Unknown content step.");
    }
  }
  if (draft.fileId !== null && !uuid.test(draft.fileId)) throw new Error("Invalid file selection.");
  if (draft.schedule !== null) {
    const { time, zone, missed } = draft.schedule;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !["skip", "latest"].includes(missed))
      throw new Error("Invalid daily schedule.");
    required(zone, 100, "time zone");
    new Intl.DateTimeFormat("en", { timeZone: zone });
  }
}

export class RoutineService {
  readonly #db: DatabaseSync;
  readonly #local: PilotInbox;
  readonly #external?: RoutinePublisher;
  readonly #clock: () => number;
  #server: Server | null = null;
  #origin: string | null = null;
  #startError: string | null = null;
  #timer: NodeJS.Timeout | null = null;
  #opening: Promise<void> | null = null;
  #closed = false;
  readonly #inFlight = new Set<Promise<RoutineRun>>();

  constructor(profile: string, external?: RoutinePublisher, clock = Date.now) {
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(join(profile, "routines.sqlite"));
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS routines(id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL, checked INTEGER NOT NULL, pubkey TEXT);
      CREATE TABLE IF NOT EXISTS flow_versions(routine TEXT NOT NULL,version INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(routine,version));
      CREATE TABLE IF NOT EXISTS run_log(id TEXT PRIMARY KEY,routine TEXT NOT NULL,owner TEXT NOT NULL,occurrence TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(routine,occurrence));
      CREATE TABLE IF NOT EXISTS inputs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS webhook_events(routine TEXT NOT NULL,event TEXT NOT NULL,bodyHash TEXT NOT NULL,run TEXT NOT NULL,PRIMARY KEY(routine,event));
      CREATE TABLE IF NOT EXISTS routine_settings(name TEXT PRIMARY KEY,value INTEGER);
    `);
    const inputColumns = this.#db.prepare("PRAGMA table_info(inputs)").all();
    if (!inputColumns.some((column) => column.name === "device"))
      this.#db.exec(
        "ALTER TABLE inputs ADD COLUMN device TEXT; ALTER TABLE inputs ADD COLUMN inode TEXT",
      );
    this.#external = external;
    this.#local = new PilotInbox(this.#db);
    this.#clock = clock;
    const sending = this.#db
      .prepare("SELECT body FROM run_log WHERE json_extract(body,'$.state')='sending'")
      .all();
    for (const row of sending)
      this.#write({
        ...parsed<RoutineRun>(row.body),
        state: "uncertain",
        detail: "The app restarted during delivery. Reconcile the destination receipt.",
      });
  }

  #tx<T>(operation: () => T) {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
  #routine(owner: string, id: string): Routine {
    const row = this.#db
      .prepare(
        "SELECT r.id,r.owner,r.version,r.pubkey,v.body FROM routines r JOIN flow_versions v ON v.routine=r.id AND v.version=r.version WHERE r.owner=? AND r.id=?",
      )
      .get(owner, id);
    if (!row) throw new Error("Unknown workflow.");
    return {
      ...parsed<RoutineDraft>(row.body),
      id: String(row.id),
      owner: String(row.owner),
      version: Number(row.version),
      webhookEnabled: !!row.pubkey,
    };
  }
  #run(owner: string, id: string) {
    const row = this.#db.prepare("SELECT body FROM run_log WHERE owner=? AND id=?").get(owner, id);
    if (!row) throw new Error("Unknown run.");
    return parsed<RoutineRun>(row.body);
  }
  #write(run: RoutineRun) {
    this.#db.prepare("UPDATE run_log SET body=? WHERE id=?").run(JSON.stringify(run), run.id);
    return run;
  }
  list(owner: string): RoutineBoard {
    return {
      routines: this.#db
        .prepare("SELECT id FROM routines WHERE owner=? ORDER BY rowid DESC")
        .all(owner)
        .map((r) => this.#routine(owner, String(r.id))),
      runs: this.#db
        .prepare("SELECT body FROM run_log WHERE owner=? ORDER BY rowid DESC")
        .all(owner)
        .map((r) => parsed<RoutineRun>(r.body)),
      webhookOrigin: this.#origin,
      webhookError: this.#startError,
    };
  }
  #openFile(path: string) {
    return openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  }
  selectFile(owner: string, path: string) {
    const fd = this.#openFile(path);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.size > BigInt(MAX_BYTES))
        throw new Error("Select a regular text file under 100 KB.");
      const id = randomUUID();
      this.#db
        .prepare("INSERT INTO inputs(id,owner,path,device,inode) VALUES(?,?,?,?,?)")
        .run(id, owner, path, String(stat.dev), String(stat.ino));
      return { id, name: basename(path) };
    } finally {
      closeSync(fd);
    }
  }
  revokeFile(owner: string, id: string) {
    this.#db.prepare("DELETE FROM inputs WHERE owner=? AND id=?").run(owner, id);
  }
  #fileText(owner: string, fileId: string) {
    const grant = this.#db
      .prepare("SELECT path,device,inode FROM inputs WHERE owner=? AND id=?")
      .get(owner, fileId);
    if (!grant) throw new Error("File access is unavailable for this owner.");
    const fd = this.#openFile(String(grant.path));
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (
        !stat.isFile() ||
        String(stat.dev) !== grant.device ||
        String(stat.ino) !== grant.inode ||
        stat.size > BigInt(MAX_BYTES)
      )
        throw new Error("The selected file was replaced or exceeds 100 KB. Select it again.");
      const buffer = Buffer.alloc(MAX_BYTES + 1);
      let size = 0;
      while (size < buffer.length) {
        const read = readSync(fd, buffer, size, buffer.length - size, null);
        if (!read) break;
        size += read;
      }
      const final = fstatSync(fd, { bigint: true });
      if (
        size > MAX_BYTES ||
        final.size !== stat.size ||
        final.mtimeNs !== stat.mtimeNs ||
        BigInt(size) !== final.size
      )
        throw new Error("The file changed while reading. Review it again.");
      return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size));
    } finally {
      closeSync(fd);
    }
  }
  #content(owner: string, draft: RoutineDraft) {
    const sections = [draft.content];
    if (draft.fileId) sections.push(this.#fileText(owner, draft.fileId));
    for (const step of draft.steps ?? [])
      sections.push(step.kind === "append-text" ? step.text : this.#fileText(owner, step.fileId));
    const content = sections.filter(Boolean).join("\n\n");
    if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("The publication exceeds 100 KB.");
    return content;
  }
  save(owner: string, id: string | null, version: number, draft: RoutineDraft) {
    required(owner, 64, "owner");
    validate(draft);
    this.#content(owner, draft);
    return this.#tx(() => {
      const routineId = id ?? randomUUID();
      if (id) {
        if (this.#routine(owner, id).version !== version)
          throw new Error("This workflow has a newer version. Reload before saving.");
        this.#db
          .prepare("UPDATE routines SET version=?, checked=? WHERE id=?")
          .run(version + 1, this.#clock(), id);
      } else {
        if (version !== 0) throw new Error("Invalid initial version.");
        this.#db
          .prepare("INSERT INTO routines(id,owner,version,checked) VALUES(?,?,1,?)")
          .run(routineId, owner, this.#clock());
      }
      this.#db
        .prepare("INSERT INTO flow_versions VALUES(?,?,?)")
        .run(routineId, version + 1, JSON.stringify(draft));
      return this.#routine(owner, routineId);
    });
  }
  #materialize(flow: Routine, trigger: RoutineRun["trigger"], occurrence: string) {
    const existing = this.#db
      .prepare("SELECT body FROM run_log WHERE routine=? AND occurrence=?")
      .get(flow.id, occurrence);
    if (existing) return parsed<RoutineRun>(existing.body);
    let content = "",
      detail = null,
      state: RoutineRun["state"] = "awaiting-approval";
    try {
      content = this.#content(flow.owner, flow);
    } catch {
      state = "blocked";
      detail = "The selected source is unavailable or exceeds the size limit.";
    }
    const run: RoutineRun = {
      id: randomUUID(),
      routineId: flow.id,
      owner: flow.owner,
      name: flow.name,
      version: flow.version,
      occurrence,
      trigger,
      createdAt: this.#clock(),
      content,
      destination: flow.destination,
      sha256: digest(flow.version, flow.destination, content),
      state,
      receipt: null,
      detail,
    };
    this.#db
      .prepare("INSERT INTO run_log VALUES(?,?,?,?,?)")
      .run(run.id, flow.id, flow.owner, occurrence, JSON.stringify(run));
    return run;
  }
  trigger(owner: string, id: string, requestId: string) {
    if (!uuid.test(requestId)) throw new Error("Invalid invocation ID.");
    return this.#tx(() =>
      this.#materialize(this.#routine(owner, id), "manual", `manual:${requestId}`),
    );
  }
  tick() {
    const now = this.#clock();
    this.#tx(() => {
      for (const row of this.#db.prepare("SELECT id,owner,checked FROM routines").all()) {
        const flow = this.#routine(String(row.owner), String(row.id));
        if (!flow.schedule || now <= Number(row.checked)) continue;
        const due = lastDailyOccurrence(flow.schedule, Number(row.checked), now);
        if (due) this.#materialize(flow, "schedule", `daily:${flow.schedule.zone}:${due.identity}`);
        this.#db.prepare("UPDATE routines SET checked=? WHERE id=?").run(now, flow.id);
      }
    });
  }
  #snapshot(run: RoutineRun, latest: boolean) {
    const flow = this.#routine(run.owner, run.routineId);
    const row = this.#db
      .prepare("SELECT body FROM flow_versions WHERE routine=? AND version=?")
      .get(run.routineId, run.version);
    if (!row) throw new Error("Workflow version unavailable.");
    const draft = latest ? flow : parsed<RoutineDraft>(row.body);
    const version = latest ? flow.version : run.version;
    try {
      const content = this.#content(run.owner, draft);
      const sha256 = digest(version, draft.destination, content);
      if (run.sha256 !== sha256 || run.state === "blocked")
        return this.#write({
          ...run,
          version,
          name: draft.name,
          destination: draft.destination,
          content,
          sha256,
          state: "awaiting-approval",
          detail: "Review the updated content and destination.",
        });
    } catch {
      return this.#write({
        ...run,
        state: "blocked",
        detail: "The selected source is unavailable.",
      });
    }
    return run;
  }
  revise(owner: string, id: string) {
    const run = this.#run(owner, id);
    if (!["approved", "awaiting-approval", "blocked"].includes(run.state))
      throw new Error("This publication already reached the destination boundary.");
    return this.#snapshot(run, true);
  }
  approve(owner: string, id: string, seen: string) {
    const run = this.#run(owner, id);
    if (!["awaiting-approval", "approved"].includes(run.state))
      throw new Error("Run is not awaiting approval.");
    const checked = this.#snapshot(run, false);
    if (checked.state === "blocked" || checked.sha256 !== seen)
      throw new Error("Source or destination changed. Review the current publication.");
    return this.#write({ ...checked, state: "approved", detail: null });
  }
  #publication(run: RoutineRun) {
    return { ...run, sha256: createHash("sha256").update(run.content).digest("hex") };
  }
  #publisher(destination: string) {
    const publisher = destination === "local:inbox" ? this.#local : this.#external;
    if (!publisher) throw new Error("Destination unavailable.");
    return publisher;
  }
  async #track(operation: () => Promise<RoutineRun>) {
    if (this.#closed) throw new Error("Workflow executor is closing.");
    const request = operation();
    this.#inFlight.add(request);
    try {
      return await request;
    } finally {
      this.#inFlight.delete(request);
    }
  }
  publish(owner: string, id: string) {
    return this.#track(() => this.#publish(owner, id));
  }
  async #publish(owner: string, id: string) {
    const run = this.#run(owner, id);
    if (run.state === "delivered") return run;
    if (run.state === "uncertain") return this.reconcile(owner, id);
    if (run.state !== "approved")
      throw new Error("An approval for this exact version is required.");
    const refreshed = this.#snapshot(run, false);
    if (refreshed.state !== "approved") return refreshed;
    const publisher = this.#publisher(run.destination);
    this.#write({ ...run, state: "sending", detail: null });
    try {
      const { receipt } = await publisher.publish(this.#publication(run));
      return this.#write({ ...run, state: "delivered", receipt, detail: null });
    } catch {
      return this.#write({
        ...run,
        state: "uncertain",
        detail: "Delivery could not be confirmed. Check the receipt before another publication.",
      });
    }
  }
  reconcile(owner: string, id: string) {
    return this.#track(() => this.#reconcile(owner, id));
  }
  async #reconcile(owner: string, id: string) {
    const run = this.#run(owner, id);
    if (run.state === "delivered") return run;
    if (run.state !== "uncertain")
      throw new Error("Only an uncertain publication can be reconciled.");
    const receipt = await this.#publisher(run.destination).reconcile(this.#publication(run));
    return receipt
      ? this.#write({ ...run, state: "delivered", receipt: receipt.receipt, detail: null })
      : this.#run(owner, id);
  }
  recordReceipt(owner: string, id: string, receipt: string) {
    const run = this.#run(owner, id);
    if (run.state !== "uncertain") throw new Error("This publication already has a known state.");
    return this.#write({
      ...run,
      state: "delivered",
      receipt: required(receipt, 500, "destination receipt").trim(),
      detail: "The operator confirmed this receipt at the destination.",
    });
  }
  async configureWebhook(owner: string, id: string, pem: string | null) {
    this.#routine(owner, id);
    let key: string | null = null;
    if (pem !== null) {
      required(pem, 4096, "public key");
      if (!pem.trim().startsWith("-----BEGIN PUBLIC KEY-----"))
        throw new Error("Paste an Ed25519 public key in SPKI PEM format.");
      const publicKey = createPublicKey(pem);
      if (publicKey.asymmetricKeyType !== "ed25519")
        throw new Error("An Ed25519 public key is required.");
      key = publicKey.export({ type: "spki", format: "pem" }).toString();
    }
    this.#db.prepare("UPDATE routines SET pubkey=? WHERE owner=? AND id=?").run(key, owner, id);
    if (pem) await this.#listen();
  }
  acceptWebhook(id: string, body: Buffer, signature: string) {
    const row = this.#db.prepare("SELECT owner,pubkey FROM routines WHERE id=?").get(id);
    if (
      !row?.pubkey ||
      body.length > 16_384 ||
      !/^[\da-f]{128}$/i.test(signature) ||
      !verify(null, body, String(row.pubkey), Buffer.from(signature, "hex"))
    )
      throw new Error("Invalid signature.");
    const event = JSON.parse(body.toString("utf8"));
    if (!event || !uuid.test(event.id) || event.routineId !== id) throw new Error("Invalid event.");
    const run = this.#tx(() => {
      const bodyHash = createHash("sha256").update(body).digest("hex");
      const receipt = this.#db
        .prepare("SELECT bodyHash,run FROM webhook_events WHERE routine=? AND event=?")
        .get(id, event.id);
      if (receipt) {
        if (receipt.bodyHash !== bodyHash)
          throw new Error("Event identity already used for different content.");
        return this.#run(String(row.owner), String(receipt.run));
      }
      const flow = this.#routine(String(row.owner), id);
      if (flow.destination !== event.destination) throw new Error("Invalid destination.");
      const result = this.#materialize(flow, "webhook", `webhook:${event.id}`);
      this.#db
        .prepare("INSERT INTO webhook_events VALUES(?,?,?,?)")
        .run(id, event.id, bodyHash, result.id);
      return result;
    });
    return { runId: run.id, occurrence: run.occurrence };
  }
  async #listen() {
    if (this.#origin || this.#closed) return;
    if (this.#opening) return this.#opening;
    const server = createServer(async (req, res) => {
      try {
        const path = /^\/routines\/([a-f0-9-]{36})$/.exec(req.url ?? "");
        if (req.method !== "POST" || !path) {
          res.writeHead(404).end();
          return;
        }
        let bytes = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 16_384) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        const receipt = this.acceptWebhook(
          path[1],
          Buffer.concat(chunks),
          String(req.headers["x-openbot-signature"] ?? ""),
        );
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(receipt));
      } catch {
        res.writeHead(403).end();
      }
    });
    this.#server = server;
    this.#opening = new Promise<void>((resolve) => {
      server.once("error", () => {
        this.#startError = "Could not bind the workflow webhook port.";
        this.#server = null;
        resolve();
      });
      const port = Number(
        this.#db.prepare("SELECT value FROM routine_settings WHERE name='port'").get()?.value ?? 0,
      );
      server.listen(port, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address !== "string") {
          this.#origin = `http://127.0.0.1:${address.port}`;
          this.#startError = null;
          this.#db
            .prepare("INSERT OR REPLACE INTO routine_settings VALUES('port',?)")
            .run(address.port);
        }
        resolve();
      });
    }).finally(() => {
      this.#opening = null;
    });
    return this.#opening;
  }
  start() {
    if (this.#timer) return;
    this.tick();
    this.#timer = setInterval(() => this.tick(), 15_000);
    this.#timer.unref();
    if (this.#db.prepare("SELECT 1 FROM routines WHERE pubkey IS NOT NULL LIMIT 1").get())
      void this.#listen();
  }
  async close() {
    this.#closed = true;
    if (this.#timer) clearInterval(this.#timer);
    await Promise.allSettled(this.#inFlight);
    await this.#opening;
    if (this.#server?.listening)
      await new Promise<void>((resolve) => this.#server?.close(() => resolve()));
    this.#db.close();
  }
}
