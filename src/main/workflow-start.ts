/**
 * Starts the workflows only once the agents are known to be loaded. Before that the agent list is
 * empty, and reviewing the workflows against it would mark every one of them, and every run
 * waiting for a reply, as if its agent had been deleted. When loading the agents fails nothing
 * starts and nothing is reviewed; a later successful load (a retry) starts them then.
 */
export class WorkflowStartGate {
  readonly #start: () => Promise<void>;
  readonly #ownersChanged: () => Promise<void>;
  #started = false;

  constructor(options: {
    /** Reviews what was deleted while the app was closed, runs queued steps and catches up. */
    start: () => Promise<void>;
    /** Applies what exists now; only ever called after start. */
    ownersChanged: () => Promise<void>;
  }) {
    this.#start = options.start;
    this.#ownersChanged = options.ownersChanged;
  }

  get started(): boolean {
    return this.#started;
  }

  /** The agents finished loading, successfully. Starts the workflows the first time only. */
  agentsLoaded(): Promise<void> {
    if (this.#started) return Promise.resolve();
    this.#started = true;
    return this.#start().catch((error) => console.error("Unable to start workflows:", error));
  }

  /** Routines or agents changed. Ignored until the agents are loaded: the list is not known. */
  ownersChanged(): Promise<void> {
    if (!this.#started) return Promise.resolve();
    return this.#ownersChanged().catch((error) =>
      console.error("Unable to review workflows:", error),
    );
  }
}
