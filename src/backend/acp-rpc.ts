import { type ChildProcess, spawn } from "node:child_process";
import { homedir } from "node:os";
import { extname } from "node:path";
import { Readable, Writable } from "node:stream";
import { type AcpCliInfo, nodeCliSpawnEnv } from "./cli";
import { loopbackDirectEnv } from "./loopback-env";
import { isRecord, type RequestId } from "./protocol";

/**
 * The byte streams of one ACP agent connection: newline-delimited JSON-RPC 2.0 over the agent's
 * stdin and stdout. Tests connect a fake agent through in-memory streams.
 */
export interface AcpTransport {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  /** Reports, once, that the agent process exited. */
  onExit(handler: (error: Error) => void): void;
  close(): Promise<void>;
}

/** `env` adds the agent's own variables to the person's environment. */
export type AcpTransportFactory = (cli: AcpCliInfo, env?: Record<string, string>) => AcpTransport;

/** A JSON-RPC error the agent answered with. */
export class AcpRequestError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "AcpRequestError";
  }
}

/** The connection to the agent is gone: its process exited or its stream closed. */
export class AcpConnectionClosedError extends Error {
  constructor(message = "The ACP agent connection closed.") {
    super(message);
    this.name = "AcpConnectionClosedError";
  }
}

/** JSON-RPC: the method does not exist. */
export const METHOD_NOT_FOUND = -32601;
/** ACP: the agent needs the person to sign in first. */
export const AUTH_REQUIRED = -32000;
/** ACP: the resource (such as a session id) does not exist. */
export const RESOURCE_NOT_FOUND = -32002;

interface PeerHandlers {
  request(method: string, params: unknown): Promise<unknown>;
  notification(method: string, params: unknown): void;
  closed(error: Error): void;
  /** A line that is not JSON-RPC; its content is never passed on. */
  invalid?(): void;
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * A small, tolerant JSON-RPC peer for ACP. It does not validate payloads against the ACP schema,
 * so an agent on a slightly older or newer protocol revision still works; the adapter reads only
 * the fields it needs.
 */
export class AcpRpcPeer {
  readonly #transport: AcpTransport;
  readonly #handlers: PeerHandlers;
  readonly #pending = new Map<RequestId, Pending>();
  readonly #writer: WritableStreamDefaultWriter<Uint8Array>;
  readonly #encoder = new TextEncoder();
  #nextId = 1;
  #closed = false;
  #writes: Promise<void> = Promise.resolve();

  constructor(transport: AcpTransport, handlers: PeerHandlers) {
    this.#transport = transport;
    this.#handlers = handlers;
    this.#writer = transport.writable.getWriter();
    void this.#readLoop();
  }

  get closed(): boolean {
    return this.#closed;
  }

  request(method: string, params: unknown): Promise<unknown> {
    if (this.#closed) return Promise.reject(new AcpConnectionClosedError());
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.#closed) return;
    this.#send({ jsonrpc: "2.0", method, params });
  }

  close(error: Error = new AcpConnectionClosedError()): void {
    if (this.#closed) return;
    this.#closed = true;
    const closed =
      error instanceof AcpConnectionClosedError
        ? error
        : new AcpConnectionClosedError(error.message);
    for (const pending of this.#pending.values()) pending.reject(closed);
    this.#pending.clear();
    void this.#writer.close().catch(() => undefined);
    this.#handlers.closed(closed);
  }

  #send(message: unknown): void {
    const bytes = this.#encoder.encode(`${JSON.stringify(message)}\n`);
    this.#writes = this.#writes
      .then(() => this.#writer.write(bytes))
      .catch(() => this.close(new AcpConnectionClosedError()));
  }

  async #readLoop(): Promise<void> {
    const reader = this.#transport.readable.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) this.#receive(line);
          newline = buffer.indexOf("\n");
        }
      }
      const rest = (buffer + decoder.decode()).trim();
      if (rest) this.#receive(rest);
    } catch {
      // The stream failed: the connection is closed below.
    }
    this.close(new AcpConnectionClosedError());
  }

  #receive(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.#handlers.invalid?.();
      return;
    }
    if (!isRecord(message)) {
      this.#handlers.invalid?.();
      return;
    }
    const id = message.id as RequestId | undefined | null;
    if (typeof message.method === "string") {
      if (id === undefined || id === null) {
        try {
          this.#handlers.notification(message.method, message.params);
        } catch {
          // A notification handler's failure never reaches the agent.
        }
        return;
      }
      void this.#answer(id, message.method, message.params);
      return;
    }
    if (id === undefined || id === null) return;
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    if (isRecord(message.error)) {
      const error = message.error;
      pending.reject(
        new AcpRequestError(
          typeof error.message === "string" ? error.message : "The agent reported an error.",
          typeof error.code === "number" ? error.code : -32603,
          error.data,
        ),
      );
    } else {
      pending.resolve(message.result ?? null);
    }
  }

  async #answer(id: RequestId, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.#handlers.request(method, params);
      this.#send({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (error) {
      const code = error instanceof AcpRequestError ? error.code : -32603;
      const message = error instanceof Error ? error.message : String(error);
      this.#send({ jsonrpc: "2.0", id, error: { code, message } });
    }
  }
}

/**
 * Starts the agent CLI in ACP mode. A CLI npm installs is a Node script (a `.cmd` shim on
 * Windows), so a Windows shim runs through cmd.exe. Its stderr carries logs only and is drained,
 * never recorded.
 */
export const defaultAcpTransportFactory: AcpTransportFactory = (cli, extraEnv = {}) => {
  const env = loopbackDirectEnv({ ...nodeCliSpawnEnv(cli.executable), ...extraEnv });
  const shim =
    process.platform === "win32" &&
    [".cmd", ".bat"].includes(extname(cli.executable).toLowerCase());
  const child: ChildProcess = shim
    ? spawn(
        process.env.ComSpec?.trim() || "cmd.exe",
        [
          "/d",
          "/s",
          "/c",
          `""${cli.executable.replaceAll("%", "%%")}" ${cli.args.map(shimArgument).join(" ")}"`,
        ],
        { env, cwd: homedir(), windowsHide: true, windowsVerbatimArguments: true },
      )
    : spawn(cli.executable, cli.args, {
        env,
        cwd: homedir(),
        windowsHide: process.platform === "win32",
      });
  child.stderr?.resume();
  let exitHandler: ((error: Error) => void) | null = null;
  let exitError: Error | null = null;
  const reportExit = (error: Error) => {
    if (exitError) return;
    exitError = error;
    exitHandler?.(error);
  };
  child.once("error", (error) =>
    reportExit(new AcpConnectionClosedError(`The agent CLI could not start: ${error.message}`)),
  );
  child.once("exit", (code, signal) =>
    reportExit(
      new AcpConnectionClosedError(
        `The agent CLI exited unexpectedly (${signal ? `signal ${signal}` : `code ${code}`}).`,
      ),
    ),
  );
  if (!child.stdout || !child.stdin) throw new Error("The agent CLI has no stdio.");
  // A write after the agent exited must not crash the app.
  child.stdin.on("error", () => undefined);
  return {
    readable: Readable.toWeb(child.stdout) as unknown as ReadableStream<Uint8Array>,
    writable: Writable.toWeb(child.stdin) as unknown as WritableStream<Uint8Array>,
    onExit: (handler) => {
      exitHandler = handler;
      if (exitError) handler(exitError);
    },
    close: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
      child.stdin?.end();
      child.kill("SIGTERM");
      const timer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      timer.unref?.();
      await exited;
      clearTimeout(timer);
    },
  };
};

/** An argument for the cmd.exe shim: quoted when it holds a space (a folder path). */
function shimArgument(argument: string): string {
  const escaped = argument.replaceAll("%", "%%");
  return /\s/.test(escaped) ? `"${escaped}"` : escaped;
}
