import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { SECRET_MASK } from "./redact";

/**
 * What the person typed: an HTTP address, or a local command. An address whose path carries a
 * credential (for example https://mcp.zapier.com/api/mcp/s/<secret>/mcp) has a masked form that
 * is the only one shown or written outside the vault, and the secret path segments to scrub.
 */
export type DirectTarget =
  | {
      kind: "http";
      url: string;
      local: boolean;
      /** Plain http off this computer (LAN, VPN): traffic is not encrypted, so no secret goes. */
      insecure: boolean;
      /** The address with secret path segments masked; equal to url when there are none. */
      display: string;
      /** The secret path segments (empty when the address carries none). */
      secrets: string[];
    }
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
  url.hash = "";
  const { display, secrets } = maskSecretPath(url.href);
  const insecure = isInsecureUrl(url);
  // A secret in the path would cross the network readable: refused before anything is sent.
  if (insecure && secrets.length) throw new DirectTargetError(INSECURE_SECRET_ADDRESS);
  return {
    kind: "http",
    url: url.href,
    local: isLocalTarget(url.hostname),
    insecure,
    display,
    secrets,
  };
}

/** Shown while the address is plain http off this computer. */
export const INSECURE_WARNING = "Traffic to this address is not encrypted.";

/**
 * Why Bastion sends no header value, key or sign-in to plain http off this computer: they would
 * cross the network unencrypted, readable by anyone on the way.
 */
export const INSECURE_SECRET_REFUSED =
  "This address uses plain http on another computer, so traffic to it is not encrypted. Bastion connects to it only as an open server: header values, keys and sign-ins would travel readable on the network, so it won't send them. Use the server's https:// address for those.";

/** Why a plain http address off this computer that carries a key in its path is refused. */
export const INSECURE_SECRET_ADDRESS =
  "This address uses plain http on another computer and carries what looks like a key in its path. Bastion won't send it, because it would travel unencrypted on the network. Use the server's https:// address.";

/** The same refusal where an agent uses a saved connection (nothing is being added). */
export const INSECURE_SECRET_BLOCKED =
  "Bastion won't send credentials to this address: it uses plain http on another computer, so they would travel unencrypted.";

/** Whether an address is plain http on another computer (its traffic is not encrypted). */
export function isInsecureUrl(url: string | URL): boolean {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  return parsed.protocol === "http:" && !isLocalHost(parsed.hostname);
}

/**
 * Whether an address the person typed is on this computer or their local network: loopback, a
 * private or link-local IP literal, or a .local (mDNS) name. Discovery from such an address may
 * then follow addresses on the same kind of network.
 */
export function isLocalTarget(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return isPrivateAddress(host) || host === "local" || host.endsWith(".local");
}

/** Prefixes of well-known credentials (API keys, personal access tokens, webhooks). */
const SECRET_PREFIX =
  /^(?:sk|pk|rk|ak|whsec|sec|key|tok|token|api|ghp|gho|ghs|ghu|ghr|github_pat|glpat|xox[abeoprs]|xapp|shpat|shpss|npm|pypi|hf|dop_v1|AKIA|AIza|ya29)[_.-]?[A-Za-z0-9_-]{8,}$/;

/** Bits of entropy per character of a text. */
function entropy(text: string): number {
  const counts = new Map<string, number>();
  for (const char of text) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / text.length;
    bits -= p * Math.log2(p);
  }
  return bits;
}

/**
 * Whether a path segment or argument looks like a credential: a known key prefix (sk_, ghp_,
 * xoxb-…), a JWT, or a long token that mixes letters and digits with high entropy.
 */
export function looksSecret(value: string): boolean {
  const text = value.trim();
  if (text.length < 12) return false;
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\./.test(text)) return true;
  if (/^[A-Za-z0-9._-]+$/.test(text) && SECRET_PREFIX.test(text) && /\d/.test(text)) return true;
  if (!/^[A-Za-z0-9_\-+=.~]+$/.test(text)) return false;
  // One unbroken run that mixes letters and digits; words joined by - or . (package names,
  // versions, UUIDs) are not keys.
  return text.split(/[-_.=~+]/).some((part) => {
    if (part.length < 20) return false;
    const digits = (part.match(/\d/g) ?? []).length;
    const letters = (part.match(/[A-Za-z]/g) ?? []).length;
    return digits >= 3 && letters >= 3 && entropy(part) >= 3.5;
  });
}

/** The address with each secret-looking path segment masked, and those segments. */
export function maskSecretPath(href: string): { display: string; secrets: string[] } {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { display: href, secrets: [] };
  }
  const secrets: string[] = [];
  const segments = url.pathname.split("/").map((segment) => {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      decoded = segment;
    }
    if (!looksSecret(decoded)) return segment;
    secrets.push(segment);
    if (decoded !== segment) secrets.push(decoded);
    return SECRET_MASK;
  });
  if (!secrets.length) return { display: url.href, secrets };
  return { display: `${url.origin}${segments.join("/")}${url.search}`, secrets };
}

/**
 * A short, one-way fingerprint of a secret address, so the same address is recognised again
 * without keeping it outside the vault.
 */
export function addressFingerprint(href: string): string {
  let normalized = href;
  try {
    const url = new URL(href);
    url.hash = "";
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, "");
    normalized = url.href;
  } catch {
    normalized = href.trim();
  }
  return createHash("sha256")
    .update(`bastion-direct-address\u0000${normalized}`)
    .digest("hex")
    .slice(0, 16);
}

/** localhost, 127.0.0.0/8 or ::1. */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (isIP(host) === 4) return host.startsWith("127.");
  return isIP(host) === 6 && (/^[0:]+1$/.test(host) || isLoopbackLiteral(host));
}

/** localhost, 127.0.0.0/8, ::1 or an IPv4-mapped loopback. */
function isLoopbackLiteral(host: string): boolean {
  const mapped = mappedIpv4(host);
  if (mapped) return mapped.startsWith("127.");
  return false;
}

/** The IPv4 address inside an IPv4-mapped IPv6 literal (::ffff:a.b.c.d or ::ffff:XXXX:XXXX). */
function mappedIpv4(host: string): string | null {
  if (isIP(host) !== 6) return null;
  const dotted = /^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host);
  if (dotted?.[1] && isIP(dotted[1]) === 4) return dotted[1];
  const hex = /^(?:0{0,4}:){0,4}:?(?:0{0,4}:)?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return null;
}

function isPrivateIpv4(host: string): boolean {
  const [a = 0, b = 0] = host.split(".").map(Number);
  return (
    a === 127 ||
    a === 10 ||
    a === 0 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/**
 * A private, link-local, loopback or unspecified IP literal, IPv4-mapped IPv6 included (DNS names
 * are not resolved).
 */
export function isPrivateAddress(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isLocalHost(host)) return true;
  if (isIP(host) === 4) return isPrivateIpv4(host);
  if (isIP(host) === 6) {
    const mapped = mappedIpv4(host);
    if (mapped) return isPrivateIpv4(mapped);
    const first = Number.parseInt(host.startsWith("::") ? "0" : (host.split(":")[0] ?? "0"), 16);
    return (
      /^[0:]+$/.test(host) || // :: (unspecified)
      /^[0:]+1$/.test(host) || // ::1
      (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
      (first & 0xffc0) === 0xfe80 // fe80::/10 link-local
    );
  }
  return false;
}

/**
 * Whether Bastion may follow a URL it did not get from the person (metadata, a sign-in server):
 * https and not a private address, unless the person's own address was local. Plain http only
 * ever on this computer (loopback), never on the local network, where it would travel unencrypted.
 */
export function isAllowedDiscoveredUrl(url: URL, allowLocal: boolean): boolean {
  if (url.protocol === "http:") return allowLocal && isLocalHost(url.hostname);
  if (url.protocol !== "https:") return false;
  return allowLocal || !isPrivateAddress(url.hostname);
}

/**
 * fetch that follows at most three redirects itself, each to the same origin (so as allowed as
 * the address first asked for), so a key header never leaves the server the person named. A
 * 307/308 keeps the method and body; 301/302/303 turn a POST into a GET. Without `fetch` it uses
 * the global fetch, which only tests rely on: the app always passes Electron's net (see
 * main/index.ts), so the system's proxy and certificate store apply and verification stays on.
 * `allowLocal` is kept for callers; the origin check covers what it used to.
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
      // The same origin as an address already allowed (the person's own, or one checked).
      if (next.origin !== url.origin) {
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
