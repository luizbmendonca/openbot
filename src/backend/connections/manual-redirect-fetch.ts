import type { FetchFn } from "./direct-url";

/** The part of Electron's net.request ClientRequest this adapter uses. */
export interface ManualRequestLike {
  on(event: string, listener: (...args: never[]) => void): unknown;
  setHeader(name: string, value: string): void;
  write(chunk: Buffer): void;
  end(): void;
  abort(): void;
}

/** The part of Electron's IncomingMessage this adapter uses. */
export interface ManualResponseLike {
  statusCode: number;
  statusMessage?: string;
  headers: Record<string, string | string[]>;
  on(event: string, listener: (...args: never[]) => void): unknown;
}

export interface ManualRequestOptions {
  url: string;
  method: string;
  redirect: "manual";
  credentials: "omit";
}

/** Headers the network stack sets itself; setting them on a request is refused. */
const STACK_HEADERS = new Set(["content-length", "host", "connection", "transfer-encoding"]);

/**
 * fetch whose redirect: "manual" returns the 3xx response with its Location, as WHATWG fetch does
 * outside browsers. Electron's net.fetch instead fails such a request ("Redirect was cancelled"),
 * so guardedFetch could never follow a same-origin redirect in the app. Requests with
 * redirect: "manual" go through net.request (same session, proxy and system certificates as
 * net.fetch): on a redirect the request is aborted and a body-less 3xx with the Location is
 * returned, so the caller decides whether to follow. Other requests use `fetch` unchanged.
 * Session cookies are never sent.
 */
export function manualRedirectFetch(deps: {
  request: (options: ManualRequestOptions) => ManualRequestLike;
  fetch: FetchFn;
}): FetchFn {
  return async (input, init) => {
    if (init?.redirect !== "manual") return deps.fetch(input, init);
    const url = String(input instanceof URL ? input.href : input);
    const { redirect: _redirect, signal, ...rest } = init;
    // Request normalises every body kind (string, URLSearchParams, bytes) and its content type.
    const prepared = new Request(url, rest);
    const body = prepared.body ? Buffer.from(await prepared.arrayBuffer()) : null;
    if (signal?.aborted) throw abortError(signal);
    return new Promise<Response>((resolve, reject) => {
      const request = deps.request({
        url,
        method: prepared.method,
        redirect: "manual",
        credentials: "omit",
      });
      let settled = false;
      const onAbort = () => {
        request.abort();
        fail(abortError(signal));
      };
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      };
      const succeed = (response: Response) => {
        if (settled) return;
        settled = true;
        resolve(response);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      request.on(
        "redirect",
        (
          statusCode: number,
          _method: string,
          redirectUrl: string,
          responseHeaders: Record<string, string | string[]>,
        ) => {
          const headers = toHeaders(responseHeaders);
          if (!headers.has("location")) headers.set("location", redirectUrl);
          request.abort();
          signal?.removeEventListener("abort", onAbort);
          succeed(new Response(null, { status: statusCode, headers }));
        },
      );
      request.on("response", (incoming: ManualResponseLike) => {
        const status = incoming.statusCode;
        const empty =
          status === 204 || status === 205 || status === 304 || prepared.method === "HEAD";
        let stream: ReadableStream<Uint8Array> | null = null;
        if (!empty) {
          stream = new ReadableStream<Uint8Array>({
            start(controller) {
              incoming.on("data", (chunk: Buffer | string) => {
                controller.enqueue(
                  typeof chunk === "string"
                    ? new TextEncoder().encode(chunk)
                    : new Uint8Array(chunk),
                );
              });
              incoming.on("end", () => {
                signal?.removeEventListener("abort", onAbort);
                controller.close();
              });
              incoming.on("error", (error: Error) => controller.error(error));
              signal?.addEventListener(
                "abort",
                () => {
                  try {
                    controller.error(abortError(signal));
                  } catch {
                    // already closed
                  }
                },
                { once: true },
              );
            },
            cancel() {
              request.abort();
            },
          });
        } else {
          incoming.on("data", () => undefined);
        }
        succeed(
          new Response(stream, {
            status,
            statusText: incoming.statusMessage ?? "",
            headers: toHeaders(incoming.headers),
          }),
        );
      });
      request.on("error", (error: Error) => fail(error));
      try {
        prepared.headers.forEach((value, name) => {
          if (!STACK_HEADERS.has(name.toLowerCase())) request.setHeader(name, value);
        });
        if (body) request.write(body);
        request.end();
      } catch (error) {
        request.abort();
        fail(error);
      }
    });
  };
}

function toHeaders(raw: Record<string, string | string[]>): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      try {
        headers.append(name, item);
      } catch {
        // A header the Fetch API refuses is dropped.
      }
    }
  }
  return headers;
}

function abortError(signal: AbortSignal | null | undefined): unknown {
  return signal?.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
