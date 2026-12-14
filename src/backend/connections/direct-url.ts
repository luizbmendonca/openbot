import { isIP } from "node:net";

/** What the person typed: an HTTP address, or a local command (S3). */
export type DirectTarget =
  | { kind: "http"; url: string; local: boolean }
  | { kind: "command"; text: string };

export type FetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>;

/** Raised when Bastion refuses an address before reaching it; the message is for the person. */
export class DirectTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DirectTargetError";
  }
}

const MAX_TARGET = 2_000;
const MAX_REDIRECTS = 3;

/** Query parameter names that carry a credential: those belong in the secure field. */
const SECRET_PARAM =
  /^(?:access[-_]?token|token|auth|authorization|api[-_]?key|apikey|key|secret|client[-_]?secret|password|passwd|pwd|sig|signature)$/i;

/**
 * Reads what the person typed. An address must be https, or http on this computer (localhost);
 * an address with a user name, password or a credential in its query is refused, because a key
 * goes only in the secure field. Anything that is not an http(s) URL is a command.
 */
export function normalizeTarget(text: string): DirectTarget {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) throw new DirectTargetError("Enter the server's address.");
  if (trimmed.length > MAX_TARGET) throw new DirectTargetError("The address is too long.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return { kind: "command", text: trimmed };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new DirectTargetError("Bastion could not read this address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new DirectTargetError("Use an https:// address.");
  }
  if (url.username || url.password) {
    throw new DirectTargetError(
      "The address carries a user name or password. Remove it; Bastion asks for a key in a secure field.",
    );
  }
  for (const name of url.searchParams.keys()) {
    if (SECRET_PARAM.test(name)) {
      throw new DirectTargetError(
        `The address carries "${name}", which looks like a credential. Remove it; Bastion asks for a key in a secure field.`,
      );
    }
  }
  const local = isLocalHost(url.hostname);
  if (url.protocol === "http:" && !local) {
    throw new DirectTargetError(
      "Use an https:// address; plain http is accepted only on this computer.",
    );
  }
  url.hash = "";
  return { kind: "http", url: url.href, local };
}

/** localhost, 127.0.0.0/8 or ::1. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  return host === "::1";
}

/** A private, link-local or loopback IP literal (DNS names are not resolved). */
export function isPrivateAddress(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLocalHost(host)) return true;
  if (isIP(host) === 4) {
    const [a = 0, b = 0] = host.split(".").map(Number);
    return (
      a === 10 ||
      a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (isIP(host) === 6) {
    return host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80");
  }
  return false;
}

/**
 * Whether Bastion may follow a URL it did not get from the person (a redirect or metadata):
 * https and not a private address, unless the person's own address was on this computer.
 */
export function isAllowedDiscoveredUrl(url: URL, allowLocal: boolean): boolean {
  if (allowLocal && (url.protocol === "http:" || url.protocol === "https:")) return true;
  return url.protocol === "https:" && !isPrivateAddress(url.hostname);
}

/**
 * fetch that follows at most three redirects itself, each to the same origin and to an allowed
 * address, so a key header never leaves the server the person named. A 307/308 keeps the method
 * and body; 301/302/303 turn a POST into a GET.
 */
export function guardedFetch(options: { allowLocal: boolean; fetch?: FetchFn }): FetchFn {
  const base: FetchFn = options.fetch ?? ((input, init) => fetch(input, init));
  return async (input, init) => {
    let url = new URL(String(input instanceof URL ? input.href : input));
    let request: RequestInit = { ...init, redirect: "manual" };
    for (let hop = 0; ; hop += 1) {
      const response = await base(url.href, request);
      if (response.status < 300 || response.status >= 400 || response.status === 304) {
        return response;
      }
      const location = response.headers.get("location");
      if (!location) return response;
      if (hop >= MAX_REDIRECTS)
        throw new DirectTargetError("The server redirected too many times.");
      const next = new URL(location, url);
      if (next.origin !== url.origin || !isAllowedDiscoveredUrl(next, options.allowLocal)) {
        throw new DirectTargetError(
          "The server redirected to another address; Bastion did not follow it.",
        );
      }
      await response.body?.cancel().catch(() => undefined);
      if (
        response.status === 303 ||
        ((response.status === 301 || response.status === 302) && request.method === "POST")
      ) {
        const { body: _body, ...rest } = request;
        request = { ...rest, method: "GET" };
      }
      url = next;
    }
  };
}
