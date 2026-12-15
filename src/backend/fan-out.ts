/**
 * One listener out of several: each consumer gets the event, in order, and a consumer that throws
 * or rejects is logged and never keeps the event from the others or reaches the emitter.
 */
export function fanOut<T>(
  label: string,
  consumers: ReadonlyArray<(event: T) => void | Promise<void>>,
  log: (message: string, error: unknown) => void = (message, error) =>
    console.error(message, error),
): (event: T) => Promise<void> {
  return async (event) => {
    const pending: Promise<void>[] = [];
    for (const consumer of consumers) {
      try {
        // Every consumer is called before any is awaited: a slow one delays no other.
        pending.push(
          Promise.resolve(consumer(event)).catch((error) =>
            log(`${label} listener failed:`, error),
          ),
        );
      } catch (error) {
        log(`${label} listener failed:`, error);
      }
    }
    await Promise.all(pending);
  };
}
