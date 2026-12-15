import type { WorkflowRun } from "../shared/workflows";
import type { PublicationService } from "./publication-service";
import type { WorkflowService } from "./workflow-service";

export interface WorkflowEmailPorts {
  publication: Pick<PublicationService, "sendByKey" | "createWorkflowSend">;
  workflows: Pick<WorkflowService, "completedRuns" | "emailHandedOver">;
  log?: (message: string) => void;
}

/**
 * Emails a workflow run's result: a run that completed on a version with "Send the result by
 * email" gets one send, keyed by the run. The send is created when the run completes, or by
 * sweep() when the app closed between the result being saved and the send being created.
 * PublicationService keeps one send per key and never dispatches one twice, so a repeated
 * completion or a restart sends nothing again. A run without a result (failed, interrupted or
 * needing review) sends nothing; the routine's own e-mail is another send and is not touched.
 */
export class WorkflowEmailBridge {
  readonly #ports: WorkflowEmailPorts;
  readonly #log: (message: string) => void;
  readonly #inFlight = new Set<Promise<unknown>>();

  constructor(ports: WorkflowEmailPorts) {
    this.#ports = ports;
    this.#log = ports.log ?? ((message) => console.error(message));
  }

  /** WorkflowService.onRunCompleted: creates the send of a run that has its result. */
  async handleRunCompleted(run: WorkflowRun): Promise<void> {
    await this.#run(() => this.#ensureSend(run));
  }

  /** After a restart: creates the sends missing for the runs that completed. */
  async sweep(): Promise<void> {
    await this.#run(async () => {
      for (const run of this.#ports.workflows.completedRuns()) {
        await this.#guard(() => this.#ensureSend(run));
      }
    });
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
        text: run.result.text,
      });
    }
    // Only now may the run leave the history: its e-mail no longer depends on it.
    await this.#ports.workflows.emailHandedOver(run.id);
  }

  /** One failing send never stops the others. */
  async #guard(task: () => Promise<unknown>): Promise<void> {
    try {
      await task();
    } catch (error) {
      this.#log(
        `Workflow email send failed: ${error instanceof Error ? error.message : String(error)}`,
      );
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
