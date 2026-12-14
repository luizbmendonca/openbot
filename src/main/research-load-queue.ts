/** Thrown when a load is cancelled (its run ended) before or while it loads. */
export const LOAD_CANCELLED = "The research ended before the page loaded.";
export const LOAD_TIMED_OUT = "The page took too long to load.";
const ABORT_GRACE_MS = 2_000;

export interface ResearchLoadQueue {
  /**
   * Runs `task` after the earlier loads of the same run. Its timeout starts when the task itself
   * starts, never while it waits its turn. `signal` cancels a queued load (it never starts) and an
   * in-flight one (the task's signal aborts and the caller gets the error at once). The next load
   * of the run still waits until the aborted task has cleaned up.
   */
  run<T>(
    runId: string,
    signal: AbortSignal | undefined,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T>;
}

/** One load at a time per run (the reader's session allows exactly one address at a time). */
export function createResearchLoadQueue(timeoutMs: number): ResearchLoadQueue {
  /** Per run: settles when the last queued task has itself settled. */
  const tails = new Map<string, Promise<void>>();
  return {
    run<T>(
      runId: string,
      signal: AbortSignal | undefined,
      task: (signal: AbortSignal) => Promise<T>,
    ): Promise<T> {
      const previous = tails.get(runId) ?? Promise.resolve();
      let taskSettled: Promise<unknown> = Promise.resolve();
      const result = previous.then(() => {
        const started = startWithDeadline(signal, timeoutMs, task);
        taskSettled = started.settled;
        return started.result;
      });
      const tail = result
        .catch(() => undefined)
        .then(() => taskSettled)
        .then(
          () => undefined,
          () => undefined,
        );
      tails.set(runId, tail);
      void tail.finally(() => {
        if (tails.get(runId) === tail) tails.delete(runId);
      });
      return result;
    },
  };
}

function startWithDeadline<T>(
  outer: AbortSignal | undefined,
  timeoutMs: number,
  task: (signal: AbortSignal) => Promise<T>,
): { result: Promise<T>; settled: Promise<unknown> } {
  if (outer?.aborted) {
    return { result: Promise.reject(new Error(LOAD_CANCELLED)), settled: Promise.resolve() };
  }
  const controller = new AbortController();
  let reason = "";
  let fail: (error: Error) => void = () => undefined;
  const stopped = new Promise<never>((_resolve, reject) => {
    fail = reject;
  });
  stopped.catch(() => undefined);
  const abort = (message: string) => {
    if (reason) return;
    reason = message;
    controller.abort(new Error(message));
    fail(new Error(message));
  };
  // The clock starts now, when this load really starts, not when it was queued.
  const timer = setTimeout(() => abort(LOAD_TIMED_OUT), timeoutMs);
  const onOuterAbort = () => abort(LOAD_CANCELLED);
  outer?.addEventListener("abort", onOuterAbort, { once: true });
  let running: Promise<T>;
  try {
    running = task(controller.signal);
  } catch (error) {
    running = Promise.reject(error);
  }
  // A task that ignores its abort cannot hold the run's queue for more than a short grace.
  const settled = Promise.race([
    running.then(
      () => undefined,
      () => undefined,
    ),
    stopped.catch(() => new Promise((resolve) => setTimeout(resolve, ABORT_GRACE_MS))),
  ]);
  const result = Promise.race([running, stopped])
    .catch((error: unknown) => {
      throw reason ? new Error(reason) : error;
    })
    .finally(() => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuterAbort);
    });
  return { result, settled };
}
