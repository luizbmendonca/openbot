import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { basename, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ApprovalOptions,
  Routine,
  RoutineBoard,
  RoutineDraft,
  RoutineRun,
} from "../shared/routines";
import type { BrowserHost } from "./browser-host";
import { PilotInbox, PublicationFailure, type RoutinePublisher } from "./routine-publisher";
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
      else if (step?.kind === "browser-click") {
        const url = new URL(required(step.url, 2048, "browser URL"));
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
          throw new Error("Select an HTTP or HTTPS page without credentials.");
        required(step.button, 500, "browser button");
      } else throw new Error("Unknown content step.");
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
  readonly #openedAt: number;
  #server: Server | null = null;
  #origin: string | null = null;
  #startError: string | null = null;
  #timer: NodeJS.Timeout | null = null;
  #opening: Promise<void> | null = null;
  #closed = false;
  readonly #inFlight = new Set<Promise<RoutineRun>>();

  readonly #browserBusy = new Set<string>();
  constructor(
    profile: string,
    external?: RoutinePublisher,
    clock = Date.now,
    private readonly options: {
      ownerExists?: (owner: string) => boolean;
      browser?: Pick<
        BrowserHost,
        | "open"
        | "listTabs"
        | "activeTabId"
        | "getControlState"
        | "withWorkflowControl"
        | "snapshot"
        | "act"
      >;
    } = {},
  ) {
    mkdirSync(profile, { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(join(profile, "routines.sqlite"));
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS routines(id TEXT PRIMARY KEY, owner TEXT NOT NULL, version INTEGER NOT NULL, checked INTEGER NOT NULL, pubkey TEXT);
      CREATE TABLE IF NOT EXISTS flow_versions(routine TEXT NOT NULL,version INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(routine,version));
      CREATE TABLE IF NOT EXISTS run_log(id TEXT PRIMARY KEY,routine TEXT NOT NULL,owner TEXT NOT NULL,occurrence TEXT NOT NULL,body TEXT NOT NULL,UNIQUE(routine,occurrence));
      CREATE TABLE IF NOT EXISTS inputs(id TEXT PRIMARY KEY,owner TEXT NOT NULL,path TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS webhook_events(routine TEXT NOT NULL,event TEXT NOT NULL,bodyHash TEXT NOT NULL,run TEXT NOT NULL,PRIMARY KEY(routine,event));
      CREATE TABLE IF NOT EXISTS publication_grants(id TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER, revoked INTEGER, claimed TEXT);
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
    this.#openedAt = clock();
    const sending = this.#db
      .prepare("SELECT body FROM run_log WHERE json_extract(body,'$.state')='sending'")
      .all();
    for (const row of sending)
      this.#write({
        ...parsed<RoutineRun>(row.body),
        state: "uncertain",
        detail: "The app restarted during delivery. Reconcile the destination receipt.",
      });
    for (const row of this.#db
      .prepare("SELECT owner FROM routines UNION SELECT owner FROM inputs")
      .all())
      if (!this.#active(String(row.owner))) this.revokeOwner(String(row.owner));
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
  #active(owner: string) {
    return this.options.ownerExists?.(owner) ?? true;
  }
  #requireOwner(owner: string) {
    if (!this.#active(owner)) throw new Error("Unknown workflow owner.");
  }
  revokeOwner(owner: string) {
    this.#tx(() => {
      this.#db.prepare("DELETE FROM inputs WHERE owner=?").run(owner);
      this.#db.prepare("UPDATE routines SET pubkey=NULL WHERE owner=?").run(owner);
    });
  }
  #routine(owner: string, id: string): Routine {
    this.#requireOwner(owner);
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
    this.#requireOwner(owner);
    const row = this.#db.prepare("SELECT body FROM run_log WHERE owner=? AND id=?").get(owner, id);
    if (!row) throw new Error("Unknown run.");
    return parsed<RoutineRun>(row.body);
  }
  #write(run: RoutineRun) {
    this.#db.prepare("UPDATE run_log SET body=? WHERE id=?").run(JSON.stringify(run), run.id);
    return run;
  }
  list(owner: string): RoutineBoard {
    this.#requireOwner(owner);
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
    this.#requireOwner(owner);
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
    this.#requireOwner(owner);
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
    for (const step of draft.steps ?? []) {
      if (step.kind === "append-text") sections.push(step.text);
      if (step.kind === "append-file") sections.push(this.#fileText(owner, step.fileId));
    }
    const content = sections.filter(Boolean).join("\n\n");
    if (Buffer.byteLength(content) > MAX_BYTES) throw new Error("The publication exceeds 100 KB.");
    return content;
  }
  save(owner: string, id: string | null, version: number, draft: RoutineDraft) {
    this.#requireOwner(owner);
    required(owner, 64, "owner");
    validate(draft);
    this.#content(owner, draft);
    return this.#tx(() => {
      const routineId = id ?? randomUUID();
      if (id) {
        const previous = this.#routine(owner, id);
        if (previous.version !== version)
          throw new Error("This workflow has a newer version. Reload before saving.");
        const now = this.#clock();
        const row = this.#db.prepare("SELECT checked FROM routines WHERE id=?").get(id);
        if (!row) throw new Error("Unknown workflow.");
        this.#collectDue(previous, Number(row.checked), now);
        this.#db
          .prepare("UPDATE routines SET version=?, checked=? WHERE id=?")
          .run(version + 1, now, id);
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
      state: RoutineRun["state"] = flow.steps?.some((step) => step.kind === "browser-click")
        ? "browser"
        : "awaiting-approval";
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
  #collectDue(flow: Routine, checked: number, now: number) {
    if (!flow.schedule || now <= checked) return;
    const from = flow.schedule.missed === "skip" ? Math.max(checked, this.#openedAt - 1) : checked;
    const due = lastDailyOccurrence(flow.schedule, from, now);
    if (due) this.#materialize(flow, "schedule", `daily:${flow.schedule.zone}:${due.identity}`);
  }
  tick() {
    const now = this.#clock();
    this.#tx(() => {
      for (const row of this.#db.prepare("SELECT id,owner,checked FROM routines").all()) {
        if (!this.#active(String(row.owner))) continue;
        const flow = this.#routine(String(row.owner), String(row.id));
        if (!flow.schedule || now <= Number(row.checked)) continue;
        this.#collectDue(flow, Number(row.checked), now);
        this.#db.prepare("UPDATE routines SET checked=? WHERE id=?").run(now, flow.id);
      }
    });
  }
  recordBrowserHold() {
    if (this.#closed) return;
    const rows = this.#db
      .prepare("SELECT body FROM run_log WHERE json_extract(body,'$.state')='browser'")
      .all();
    for (const row of rows) {
      const run = parsed<RoutineRun>(row.body);
      const last = run.browserEvents?.at(-1);
      if (!this.#active(run.owner) || !last || last.kind === "clicked" || last.kind === "paused")
        continue;
      this.#write({
        ...run,
        browserEvents: [
          ...(run.browserEvents ?? []),
          { kind: "paused", at: this.#clock(), step: last.step, tabId: last.tabId },
        ],
        detail: "Operator controls the browser. Return control to continue.",
      });
    }
  }
  advanceBrowser(owner: string, id: string) {
    return this.#track(() => this.#advanceBrowser(owner, id));
  }
  async #advanceBrowser(owner: string, id: string) {
    const run = this.#run(owner, id);
    if (run.state !== "browser" || this.#browserBusy.has(id))
      throw new Error("Browser step is not ready.");
    const browser = this.options.browser;
    if (!browser) throw new Error("Desktop browser unavailable.");
    const row = this.#db
      .prepare("SELECT body FROM flow_versions WHERE routine=? AND version=?")
      .get(run.routineId, run.version);
    if (!row) throw new Error("Workflow version unavailable.");
    const steps = parsed<RoutineDraft>(row.body).steps ?? [];
    const stepIndex = steps.findIndex(
      (step, index) =>
        step.kind === "browser-click" &&
        !run.browserEvents?.some((e) => e.step === index && e.kind === "clicked"),
    );
    const step = steps[stepIndex];
    if (step?.kind !== "browser-click") throw new Error("Unknown browser step.");
    const started = run.browserEvents?.find((e) => e.step === stepIndex && e.kind === "opened");
    this.#browserBusy.add(id);
    try {
      return await browser.withWorkflowControl(async () => {
        const tabId = started?.tabId ?? (await browser.open(step.url, run.id, owner)).id;
        this.#requireOwner(owner);
        const tab = browser.listTabs().find((t) => t.id === tabId);
        if (tab?.ownerThreadId !== id || tab.ownerBotId !== owner || browser.activeTabId !== tabId)
          throw new Error("Select the original workflow tab before continuing.");
        const snapshot = await browser.snapshot(tabId);
        this.#requireOwner(owner);
        const append = (
          kind: NonNullable<RoutineRun["browserEvents"]>[number]["kind"],
          snapshot?: { revision: number; text: string },
        ) => {
          const current = this.#run(owner, id);
          const event = {
            kind,
            step: stepIndex,
            tabId,
            at: this.#clock(),
            ...(snapshot && {
              revision: snapshot.revision,
              pageHash: createHash("sha256").update(snapshot.text).digest("hex"),
            }),
          };
          return { ...current, browserEvents: [...(current.browserEvents ?? []), event] };
        };
        if (!started) {
          const opened = this.#write({
            ...append("opened", snapshot),
            detail: `Review the page before clicking “${step.button}”.`,
          });
          if (browser.getControlState().operatorControl) this.recordBrowserHold();
          return this.#run(owner, opened.id);
        }
        if (browser.getControlState().operatorControl)
          throw new Error("Return control to continue the workflow.");
        if (snapshot.url !== new URL(step.url).href || browser.activeTabId !== tabId)
          throw new Error("Return to the configured workflow page before continuing.");
        const buttons = snapshot.elements.filter(
          (e) =>
            (e.tag === "button" || e.role === "button") && !e.disabled && e.name === step.button,
        );
        if (buttons.length !== 1)
          throw new Error("The page needs one enabled button matching the configured name.");
        // Once dispatch starts, an interrupted browser click must never be replayed implicitly.
        this.#write({
          ...append("reread", snapshot),
          state: "browser-action-pending",
          detail: "Browser action dispatched. If interrupted, verify its result on the page.",
        });
        const after = await browser.act(tabId, snapshot.revision, {
          type: "click",
          ref: buttons[0].ref,
        });
        const more = steps.slice(stepIndex + 1).some((s) => s.kind === "browser-click");
        return this.#write({
          ...append("clicked", after),
          state: more ? "browser" : "awaiting-approval",
          detail: null,
        });
      });
    } finally {
      this.#browserBusy.delete(id);
    }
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
          approval: undefined,
          browserEvents: latest && version !== run.version ? undefined : run.browserEvents,
          state: draft.steps?.some(
            (step, index) =>
              step.kind === "browser-click" &&
              (version !== run.version ||
                !run.browserEvents?.some((evt) => evt.step === index && evt.kind === "clicked")),
          )
            ? "browser"
            : "awaiting-approval",
          detail: "Review the updated content and destination.",
        });
    } catch {
      return this.#write({
        ...run,
        approval: undefined,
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
  approve(owner: string, id: string, seen: string, options: ApprovalOptions = {}) {
    return this.#tx(() => {
      const now = this.#clock();
      const { expiresAt, alternativeRunId } = options;
      if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt <= now))
        throw new Error("Select a future approval deadline.");
      const first = this.#run(owner, id);
      const runs = [first];
      if (alternativeRunId && alternativeRunId !== id)
        runs.push(this.#run(owner, alternativeRunId));
      for (const run of runs) {
        if (!["awaiting-approval", "approved"].includes(run.state))
          throw new Error("Run is not awaiting approval.");
        const checked = this.#snapshot(run, false);
        if (
          checked.state === "blocked" ||
          checked.sha256 !== seen ||
          checked.sha256 !== run.sha256 ||
          checked.routineId !== first.routineId ||
          checked.version !== first.version ||
          checked.destination !== first.destination
        )
          throw new Error("Source or destination changed. Review the current publication.");
      }
      const grantId = randomUUID();
      this.#db
        .prepare("INSERT INTO publication_grants(id,owner,expires) VALUES(?,?,?)")
        .run(grantId, owner, expiresAt ?? null);
      for (const run of runs)
        this.#write({
          ...run,
          state: "approved",
          approval: {
            actor: "operator",
            at: now,
            version: run.version,
            destination: run.destination,
            sha256: seen,
            grantId,
            expiresAt,
          },
          detail: null,
        });
      return this.#run(owner, id);
    });
  }
  revokeApproval(owner: string, id: string) {
    return this.#tx(() => {
      const run = this.#run(owner, id);
      if (run.state !== "approved") throw new Error("There is no pending approval to revoke.");
      const grant = run.approval?.grantId;
      if (grant)
        this.#db
          .prepare("UPDATE publication_grants SET revoked=? WHERE id=? AND owner=?")
          .run(this.#clock(), grant, owner);
      return this.#write({
        ...run,
        approval: undefined,
        state: "awaiting-approval",
        detail: "The operator revoked this approval.",
      });
    });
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
    const run = this.#tx(() => {
      const current = this.#run(owner, id);
      if (current.state === "delivered" || current.state === "uncertain") return current;
      if (current.state !== "approved")
        throw new Error("An approval for this exact version is required.");
      const refreshed = this.#snapshot(current, false);
      if (refreshed.state !== "approved") return refreshed;
      const approval = refreshed.approval;
      let detail: string | null = null;
      if (
        approval?.actor !== "operator" ||
        approval.sha256 !== refreshed.sha256 ||
        approval.destination !== refreshed.destination ||
        approval.version !== refreshed.version
      )
        detail = "The approved publication no longer matches this occurrence.";
      if (!detail && approval?.grantId) {
        const grant = this.#db
          .prepare("SELECT expires,revoked,claimed FROM publication_grants WHERE id=? AND owner=?")
          .get(approval.grantId, owner);
        if (!grant || grant.revoked !== null) detail = "The operator revoked this approval.";
        else if (grant.expires !== null && this.#clock() >= Number(grant.expires))
          detail = "This approval expired before dispatch.";
        else if (grant.claimed !== null)
          detail = "Another occurrence already used this one-time approval.";
        else
          this.#db
            .prepare("UPDATE publication_grants SET claimed=? WHERE id=?")
            .run(id, approval.grantId);
      }
      if (detail)
        return this.#write({
          ...refreshed,
          approval: undefined,
          state: "awaiting-approval",
          detail,
        });
      return this.#write({ ...refreshed, state: "sending", detail: null });
    });
    if (run.state === "uncertain") return this.reconcile(owner, id);
    if (run.state !== "sending") return run;
    try {
      const { receipt } = await this.#publisher(run.destination).publish(this.#publication(run));
      return this.#write({ ...run, state: "delivered", receipt, detail: null });
    } catch (error) {
      if (error instanceof PublicationFailure) return this.#failure(run, error);
      return this.#write({
        ...run,
        state: "uncertain",
        detail: "Delivery could not be confirmed. Check the receipt before another publication.",
      });
    }
  }
  #failure(run: RoutineRun, failure: PublicationFailure) {
    return this.#tx(() => {
      // Only a definitive zero-effect outcome releases the grant for another attempt.
      if (run.approval?.grantId)
        this.#db
          .prepare("UPDATE publication_grants SET claimed=NULL WHERE id=? AND claimed=?")
          .run(run.approval.grantId, run.id);
      if (failure.outcome === "rejected")
        return this.#write({ ...run, state: "rejected", detail: failure.message });
      const approval = run.approval;
      const stillApproved =
        approval?.version === run.version &&
        approval.destination === run.destination &&
        approval.sha256 === run.sha256;
      return this.#write({
        ...run,
        state: stillApproved ? "approved" : "awaiting-approval",
        detail: failure.message,
      });
    });
  }
  reconcile(owner: string, id: string) {
    return this.#track(() => this.#reconcile(owner, id));
  }
  async #reconcile(owner: string, id: string) {
    const run = this.#run(owner, id);
    if (run.state === "delivered") return run;
    if (run.state !== "uncertain")
      throw new Error("Only an uncertain publication can be reconciled.");
    let receipt: { receipt: string } | null;
    try {
      receipt = await this.#publisher(run.destination).reconcile(this.#publication(run));
    } catch (error) {
      if (error instanceof PublicationFailure && this.#run(owner, id).state === "uncertain")
        return this.#failure(run, error);
      throw error;
    }
    const current = this.#run(owner, id);
    if (current.state !== "uncertain") return current;
    return receipt
      ? this.#write({ ...run, state: "delivered", receipt: receipt.receipt, detail: null })
      : current;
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
      !this.#active(String(row.owner)) ||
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
