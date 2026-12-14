import { createServer, type IncomingMessage, type Server } from "node:http";

export const WEBHOOK_MAX_BYTES = 16_384;
/** Why an event over WEBHOOK_MAX_BYTES is refused; the limit counts the body as sent. */
export const WEBHOOK_TOO_LARGE_MESSAGE =
  "The event body exceeds 16 KB, counting its JSON escaping; send less text.";
export const WEBHOOK_SIGNATURE_HEADER = "x-openbot-signature";
/** How long a client may take to send a whole event. */
export const WEBHOOK_READ_TIMEOUT_MS = 10_000;
const PATH = /^\/routines\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;

/** A refusal with the HTTP status the webhook answers. */
export class WebhookError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type WebhookHandler = (
  routineId: string,
  body: Buffer,
  signature: string,
) => Promise<unknown>;

/**
 * The routine webhook: POST /routines/<routineId> on 127.0.0.1 only. The handler verifies the
 * signature and answers with the occurrence; this class only moves bytes.
 */
export class RoutineWebhookServer {
  readonly #handler: WebhookHandler;
  readonly #readTimeoutMs: number;
  #server: Server | null = null;
  #port: number | null = null;

  constructor(handler: WebhookHandler, readTimeoutMs = WEBHOOK_READ_TIMEOUT_MS) {
    this.#handler = handler;
    this.#readTimeoutMs = readTimeoutMs;
  }

  get origin(): string | null {
    return this.#port === null ? null : `http://127.0.0.1:${this.#port}`;
  }

  get listening(): boolean {
    return this.#server !== null;
  }

  /** Listens on the given port (0 picks a free one) and returns the bound port. */
  async listen(port: number): Promise<number> {
    if (this.#server && this.#port !== null) return this.#port;
    const server = createServer((request, response) => {
      void this.#handle(request).then(
        (result) => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify(result));
        },
        (error: unknown) => {
          const status = error instanceof WebhookError ? error.status : 500;
          response.writeHead(status, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              error: error instanceof WebhookError ? error.message : "Internal error.",
            }),
          );
        },
      );
    });
    const bound = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        const address = server.address();
        if (!address || typeof address === "string") {
          reject(new Error("The webhook did not bind to a TCP port."));
          return;
        }
        resolve(address.port);
      });
    });
    this.#server = server;
    this.#port = bound;
    return bound;
  }

  async close(): Promise<void> {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    if (!server) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  async #handle(request: IncomingMessage): Promise<unknown> {
    const match = PATH.exec(request.url ?? "");
    if (!match) throw new WebhookError(404, "Not found.");
    if (request.method !== "POST") throw new WebhookError(405, "Use POST.");
    const chunks: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    // A slow or stalled client never holds the connection open for long.
    const timer = setTimeout(() => {
      timedOut = true;
      request.destroy();
    }, this.#readTimeoutMs);
    try {
      for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;
        if (size > WEBHOOK_MAX_BYTES) throw new WebhookError(413, WEBHOOK_TOO_LARGE_MESSAGE);
        chunks.push(buffer);
      }
    } catch (error) {
      if (timedOut) throw new WebhookError(408, "The event took too long to arrive.");
      throw error;
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) throw new WebhookError(408, "The event took too long to arrive.");
    const header = request.headers[WEBHOOK_SIGNATURE_HEADER];
    const signature = typeof header === "string" ? header : "";
    return this.#handler(match[1].toLowerCase(), Buffer.concat(chunks), signature);
  }
}
