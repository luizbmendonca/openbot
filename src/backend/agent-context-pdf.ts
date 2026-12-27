import { Worker, type WorkerOptions } from "node:worker_threads";
import { isRecord } from "./protocol";

/** The text of a PDF, or null when it has none or it could not be read. Never rejects. */
export type PdfTextReader = (path: string) => Promise<string | null>;

/** Longer than any document an agent would read; the text says when it was cut. */
const MAX_TEXT_LENGTH = 2_000_000;
const TIMEOUT_MS = 20_000;
const HEAP_MB = 512;
/** What a worker keeps outside its heap, as unpacked streams are, has no limit of its own. */
const GROWTH_BYTES = 1024 ** 3;
const MEMORY_CHECK_MS = 100;

/**
 * Reads PDFs in a worker thread each, stopped when it takes too long or too much memory: a PDF
 * comes from anywhere.
 */
export function pdfTextReader(
  worker: URL,
  options: {
    timeoutMs?: number;
    maxLength?: number;
    growthBytes?: number;
    execArgv?: WorkerOptions["execArgv"];
  } = {},
): PdfTextReader {
  const {
    timeoutMs = TIMEOUT_MS,
    maxLength = MAX_TEXT_LENGTH,
    growthBytes = GROWTH_BYTES,
    execArgv,
  } = options;
  return async (path) => {
    let thread: Worker | undefined;
    let timeout: NodeJS.Timeout | undefined;
    let memoryCheck: NodeJS.Timeout | undefined;
    try {
      const running = new Worker(worker, {
        workerData: { path, maxLength },
        env: {},
        resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
        ...(execArgv ? { execArgv } : {}),
      });
      thread = running;
      return await new Promise<string | null>((resolve, reject) => {
        running.once("message", (text) => resolve(typeof text === "string" ? text : null));
        running.once("error", reject);
        running.once("exit", () => reject(new Error("The reader stopped.")));
        timeout = setTimeout(() => reject(new Error("It took too long.")), timeoutMs);
        const before = process.memoryUsage.rss();
        memoryCheck = setInterval(() => {
          if (process.memoryUsage.rss() - before > growthBytes) {
            reject(new Error("It took too much memory."));
          }
        }, MEMORY_CHECK_MS);
      });
    } catch (error) {
      console.error(
        "Unable to read the text of a PDF:",
        // An error of pdf.js's own arrives here as a plain object.
        isRecord(error) ? error.message : error,
      );
      return null;
    } finally {
      clearTimeout(timeout);
      clearInterval(memoryCheck);
      await thread?.terminate().catch(() => undefined);
    }
  };
}
