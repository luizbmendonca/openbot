import { isPartialResult, PARTIAL_RESULT_EMAIL_LINE, type WorkflowRun } from "../shared/workflows";
import type { PublicationService } from "./publication-service";
import type { WorkflowService } from "./workflow-service";

export interface WorkflowEmailPorts {
  publication: Pick<PublicationService, "sendByKey" | "createWorkflowSend">;
  workflows: Pick<WorkflowService, "completedRuns" | "emailHandedOver">;
  log?: (message: string) => void;
  /** First wait before a send that could not be created is tried again; it doubles each time. */
  retryBaseMs?: number;
  /** The longest wait between two tries. */
  retryMaxMs?: number;
  /** Timed tries in a row before waiting for the next run completion or restart. */
  maxRetries?: number;
}

export const EMAIL_RETRY_BASE_MS = 5_000;
export const EMAIL_RETRY_MAX_MS = 5 * 60_000;
export const EMAIL_MAX_RETRIES = 10;

/**
 * Emails a workflow run's result: a run that completed on a version with "Send the result by
 * email" gets one send, keyed by the run. The send is created when the run completes, or by
 * sweep() when the app closed between the result being saved and the send being created. A send
 * that could not be created is tried again when the next run completes and on a timer that backs
 * off and gives up after a bounded number of tries (the next completion or start tries again).
 * PublicationService keeps one send per key and never dispatches one twice, so a repeated
 * completion or a restart sends nothing again. A run without a result (failed, interrupted or
 * needing review) sends nothing; the routine's own e-mail is another send and is not touched.
 */
export class WorkflowEmailBridge {
  readonly #ports: WorkflowEmailPorts;
  readonly #log: (message: string) => void;
  readonly #inFlight = new Set<Promise<unknown>>();
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** Timed tries made since the last time nothing was left to send. */
  #retries = 0;
  #stopped = false;

  constructor(ports: WorkflowEmailPorts) {
    this.#ports = ports;
    this.#log = ports.log ?? ((message) => console.error(message));
  }

  /**
   * WorkflowService.onRunCompleted: creates the send of a run that has its result, and those an
   * earlier completion could not create.
   */
  async handleRunCompleted(run: WorkflowRun): Promise<void> {
    await this.#run(() => this.#ensureAll(run));
  }

  /** After a restart: creates the sends missing for the runs that completed. */
  async sweep(): Promise<void> {
    await this.#run(() => this.#ensureAll(null));
  }

  /** True while a timed retry is waiting (tests and diagnostics). */
  get retryScheduled(): boolean {
    return this.#retryTimer !== null;
  }

  /** On quit: no further timed retry. */
  stop(): void {
    this.#stopped = true;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  /**
   * Creates the send of `first` (the run just completed, as told) and of every stored run still
   * missing one. Any that fails is tried again later; a new completion restarts the backoff.
   */
  async #ensureAll(first: WorkflowRun | null): Promise<void> {
    let failed = false;
    const attempt = async (run: WorkflowRun) => {
      if (!(await this.#guard(() => this.#ensureSend(run)))) failed = true;
    };
    if (first) {
      this.#retries = 0;
      await attempt(first);
    }
    let pending: WorkflowRun[] = [];
    try {
      pending = this.#ports.workflows.completedRuns();
    } catch (error) {
      failed = true;
      this.#log(`Workflow email send failed: ${errorText(error)}`);
    }
    for (const run of pending) {
      if (run.id !== first?.id && needsSend(run)) await attempt(run);
    }
    if (failed) this.#scheduleRetry();
    else {
      this.#retries = 0;
      if (this.#retryTimer) clearTimeout(this.#retryTimer);
      this.#retryTimer = null;
    }
  }

  #scheduleRetry(): void {
    if (this.#stopped || this.#retryTimer) return;
    const max = this.#ports.maxRetries ?? EMAIL_MAX_RETRIES;
    // Given up for now: the next run completion, or the next start, tries again.
    if (this.#retries >= max) return;
    const base = this.#ports.retryBaseMs ?? EMAIL_RETRY_BASE_MS;
    const cap = this.#ports.retryMaxMs ?? EMAIL_RETRY_MAX_MS;
    const delay = Math.min(cap, base * 2 ** this.#retries);
    this.#retries += 1;
    const timer = setTimeout(() => {
      this.#retryTimer = null;
      void this.#run(() => this.#ensureAll(null));
    }, delay);
    timer.unref?.();
    this.#retryTimer = timer;
  }

  /** Settles every task started so far (tests and shutdown). */
  async idle(): Promise<void> {
    while (this.#inFlight.size) await Promise.allSettled([...this.#inFlight]);
  }

  async #ensureSend(run: WorkflowRun): Promise<void> {
    // The version the run started on decides, not what the workflow says now.
    if (!run.result || !run.version.emailResult || !run.emailKey) return;
    if (run.step.state !== "completed") return;
    // Already told: the send may have left the e-mail history since; it is never made again.
    if (run.emailHandedAt) return;
    if (!this.#ports.publication.sendByKey(run.emailKey)) {
      await this.#ports.publication.createWorkflowSend({
        workflowId: run.workflowId,
        workflowName: run.workflowName,
        runId: run.id,
        botId: run.step.botId,
        text: isPartialResult(run)
          ? `${PARTIAL_RESULT_EMAIL_LINE}\n\n${run.result.text}`
          : run.result.text,
      });
    }
    // Only now may the run leave the history: its e-mail no longer depends on it.
    await this.#ports.workflows.emailHandedOver(run.id);
  }

  /** One failing send never stops the others. False when the task failed. */
  async #guard(task: () => Promise<unknown>): Promise<boolean> {
    try {
      await task();
      return true;
    } catch (error) {
      this.#log(`Workflow email send failed: ${errorText(error)}`);
      return false;
    }
  }

  async #run(task: () => Promise<void>): Promise<void> {
    const run = this.#guard(task);
    this.#inFlight.add(run);
    try {
      await run;
    } finally {
      this.#inFlight.delete(run);
    }
  }
}

/** True for a completed run whose result's send is not known to exist yet. */
function needsSend(run: WorkflowRun): boolean {
  return Boolean(
    run.result &&
      run.version.emailResult &&
      run.emailKey &&
      run.step.state === "completed" &&
      !run.emailHandedAt,
  );
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
