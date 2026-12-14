/**
 * Masks secret-looking values before they reach the setup assistant's model, its transcript, the
 * connection preview, the connection store or any reason string. Origins own credentials; Bastion
 * never needs to see them, so masking errs on the side of hiding too much.
 */
export const SECRET_MASK = "••••";

const SECRET_KEY =
  /token|secret|password|passwd|authorization|api[-_]?key|cookie|credential|bearer|headers|env/i;

const TEXT_PATTERNS: Array<[RegExp, string]> = [
  // URL user info: https://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${SECRET_MASK}@`],
  // key=value / key: value pairs whose key looks secret.
  [
    /\b([\w.-]*(?:token|secret|password|passwd|api[-_]?key|authorization|cookie|credential)[\w.-]*)(["']?\s*[:=]\s*["']?)(?!Bearer\b)[^\s"',;&]+/gi,
    `$1$2${SECRET_MASK}`,
  ],
  [/\bBearer\s+[^\s"',;]+/gi, `Bearer ${SECRET_MASK}`],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, SECRET_MASK],
  [/\bgh[pousr]_[A-Za-z0-9_]{16,}/g, SECRET_MASK],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, SECRET_MASK],
  [/\b[a-f0-9]{32,}\b/gi, SECRET_MASK],
];

// Long base64/base64url runs that mix letters and digits look like key material.
const OPAQUE_RUN = /[A-Za-z0-9+_-]{40,}={0,2}/g;

export function redactText(value: string): string {
  let result = value;
  for (const [pattern, replacement] of TEXT_PATTERNS) result = result.replace(pattern, replacement);
  return result.replace(OPAQUE_RUN, (match) =>
    /[0-9]/.test(match) && /[A-Za-z]/.test(match) ? SECRET_MASK : match,
  );
}

export function redactSecrets<T>(value: T): T {
  return redactValue(value, 0) as T;
}

function redactValue(value: unknown, depth: number): unknown {
  if (typeof value === "string") return redactText(value);
  if (depth > 32 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY.test(key) && item !== null && item !== undefined && item !== ""
        ? SECRET_MASK
        : redactValue(item, depth + 1),
    ]),
  );
}

export function redactError(error: unknown): string {
  return redactText(error instanceof Error ? error.message : String(error));
}

// Keys that name a credential outright. Matched against the whole key (case, "-" and "_" ignored)
// so functional keys such as maxTokens, tokenizer or environment are left alone.
const CREDENTIAL_KEY =
  /^x?(?:(?:access|refresh|id|auth|bearer|session|api|private|client)?token|password|passwd|passphrase|authorization|(?:set)?cookie|api(?:key|secret)|(?:client)?secret|bearer|privatekey|credentials?)$/;

// Values that are unmistakably credentials. Plain hex or long alphanumeric runs are deliberately
// absent: they are usually ids (Notion page ids, for example).
const CREDENTIAL_VALUE = [
  /\bBearer\s+\S+/i,
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bgh[pousr]_[A-Za-z0-9_]{16,}/,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
];

/**
 * Finds a credential in tool arguments, returning its path: a credential-named key, or a string
 * value that clearly is a credential (bearer header, API key, GitHub token, JWT). Argument values
 * are functional (ids, queries, limits), so they are never pattern-masked; a credential is
 * rejected instead, because Bastion must never store credentials.
 */
export function findCredentialArgument(value: unknown, path = "", depth = 0): string | null {
  if (typeof value === "string") {
    return CREDENTIAL_VALUE.some((pattern) => pattern.test(value)) ? path || "(value)" : null;
  }
  if (depth > 32 || value === null || typeof value !== "object") return null;
  const entries = Array.isArray(value)
    ? value.map((item, index) => [String(index), item] as const)
    : Object.entries(value);
  for (const [key, item] of entries) {
    const itemPath = path ? `${path}.${key}` : key;
    if (!Array.isArray(value) && CREDENTIAL_KEY.test(key.replace(/[-_\s]/g, "").toLowerCase())) {
      return itemPath;
    }
    const nested = findCredentialArgument(item, itemPath, depth + 1);
    if (nested) return nested;
  }
  return null;
}
