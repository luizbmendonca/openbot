import { posix, win32 } from "node:path";
import {
  commandPackage,
  containerImage,
  ENV_NAME,
  RESERVED_ENV,
  variableReferences,
} from "../command-spec";
import { looksSecret, maskSecretPath } from "../direct-url";
import { redactText, SECRET_MASK } from "../redact";

/**
 * How another program's command or address leaves the origins layer. Two forms, and neither
 * depends on recognising a secret by its name:
 *
 * - the masked display (what the assistant, the screen's lists, the stored link and the logs
 *   see): the executable, the package or image, flag names, environment and header names, and
 *   an address's origin and path. Every other value is ••••;
 * - the direct target (what "Set up directly" opens the add dialog with): every value Bastion
 *   cannot vouch for becomes a ${NAME} the person fills in the secure field.
 *
 * Only the command review, on the person's own screen, shows the exact command.
 */

/** Runners whose -p names a package (npx -p @scope/pkg), not a password. */
export const PACKAGE_RUNNERS = /^(?:npx|npm|pnpm|pnpx|bunx|yarn)(?:\.cmd|\.exe)?$/i;
/** An address that carries user info (https://key@host, postgres://user:pass@host). */
export const USERINFO_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@/i;
/** A value that only refers to variables (${NAME}), filled in from the secure field. */
export const REFERENCE_ONLY = /^(?:\$\{[A-Za-z_][A-Za-z0-9_]*\})+$/;
/** Options whose value is a header line ("Name: value"): always a possible credential. */
export const HEADER_FLAG = /^(?:--headers?|-H)$/;
const ENV_FLAG = /^(?:-e|--env)$/;
const CONTAINER = /^(?:docker|podman)(?:\.exe)?$/i;
const PYTHON = /^(?:python[\d.]*|py)(?:\.exe)?$/i;
/** Subcommands and words that only steer a runner, never a credential. */
const STRUCTURAL = new Set([
  "run",
  "start",
  "serve",
  "server",
  "stdio",
  "mcp",
  "container",
  "tool",
  "exec",
  "x",
  "dlx",
]);
const DIGEST = /@sha256:[0-9a-f]{64}$/i;
const HEADER_LINE = /^([A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}):\s*([\s\S]*)$/;
const ANY_REFERENCE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*/g;
/** key=value pairs of a connection string whose key is a password (…;Pwd=…). */
const PASSWORD_PAIR = /(?:^|[;&?\s])(?:pwd|pw|pass|passwd|password|passphrase)\s*=/i;
/** user:password (a colon with a non-numeric right side: not host:port). */
const USER_PASSWORD = /^[^\s:/\\@=]+:(?!\d+$)[^\s/\\@]+$/;
/** Short base64 with padding (Basic credentials: QWxhZGRpbjpvcGVu==). */
const PADDED_BASE64 = /^[A-Za-z0-9+/_-]{8,}={1,2}$/;
/** Payment-provider style keys (sk_live_…, pk_test_…) whatever their length. */
const KEY_PREFIX = /^(?:sk|pk|rk)_(?:live|test)_/i;

/** Whether a value looks like a credential (detection only: exposure never relies on it). */
export function valueIsSecret(value: string): boolean {
  const after = value.includes("=") ? value.slice(value.indexOf("=") + 1) : value;
  return (
    looksSecret(value) ||
    redactText(value) !== value ||
    /\bBearer\s+\S/i.test(value) ||
    USERINFO_URL.test(value) ||
    PASSWORD_PAIR.test(value) ||
    [value, after].some(
      (part) => USER_PASSWORD.test(part) || PADDED_BASE64.test(part) || KEY_PREFIX.test(part),
    )
  );
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** A path segment that looks like a key, long (a token) or short (sk_live_…). */
function secretSegment(segment: string): boolean {
  const text = decoded(segment);
  return text !== "" && (looksSecret(text) || valueIsSecret(text));
}

/** Whether an address's path has a segment that looks like a key (/mcp/sk_live_…). */
export function pathHasSecret(url: URL): boolean {
  return url.pathname.split("/").some((segment) => secretSegment(segment.split(";")[0] ?? ""));
}

/**
 * Whether an address's path carries matrix parameters (/mcp;jsessionid=…): values such as a
 * session a server may read as a sign-in.
 */
export function pathHasParameters(url: URL): boolean {
  return url.pathname.includes(";");
}

/** The address's origin and path without matrix parameters (/mcp;jsessionid=… → /mcp). */
export function withoutPathParameters(url: URL): string {
  return `${url.origin}${url.pathname.replace(/;[^/]*/g, "")}`;
}

/** An address whose query, user info or path may hold a credential. */
export function urlCarriesValues(value: string): boolean {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(
      url.search ||
        url.username ||
        url.password ||
        url.hash ||
        pathHasParameters(url) ||
        pathHasSecret(url),
    );
  } catch {
    return USERINFO_URL.test(value);
  }
}

/**
 * A value made of references to variables and nothing else Bastion could leak: ${A}${B},
 * "Authorization: Bearer ${TOKEN}", ${HOME_DIR}/path.
 */
export function namesOnly(value: string): boolean {
  if (!variableReferences(value).length) return false;
  const rest = value.replace(ANY_REFERENCE, "").trim();
  return (
    /^(?:[A-Za-z0-9-]+:\s*)?(?:(?:Bearer|Basic|Token)\s*)?$/i.test(rest) ||
    /^[\s/:._-]*$/.test(rest)
  );
}

/** A path on this computer: absolute, ~/…, ./… or a script file name. */
function pathLike(value: string): boolean {
  return (
    /^(?:\/|~\/|~$|\.{1,2}[\\/]|\.{1,2}$|[A-Za-z]:[\\/])/.test(value) ||
    /^[\w.-]+\.(?:js|mjs|cjs|ts|py|jar|json|ya?ml|toml)$/i.test(value)
  );
}

export function executableName(command: string): string {
  return posix.basename(win32.basename(command));
}

/** A parameter name as it may be shown (a query key, a path parameter's name). */
function shownKey(key: string): string {
  return valueIsSecret(key) ? SECRET_MASK : encodeURIComponent(redactText(key)).slice(0, 60);
}

/** A path segment as it may be shown: masked when it looks like a key, parameter values ••••. */
function maskedSegment(segment: string): string {
  const [name = "", ...parameters] = segment.split(";");
  const shown = secretSegment(name) ? SECRET_MASK : name;
  const masked = parameters.map((parameter) => {
    const equals = parameter.indexOf("=");
    if (equals < 0) return SECRET_MASK;
    return `${shownKey(decoded(parameter.slice(0, equals)))}=${SECRET_MASK}`;
  });
  return [shown, ...masked].join(";");
}

/**
 * An address as it may be shown: origin and path (secret-looking segments masked, path
 * parameter values ••••), query keys.
 */
export function maskedUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return SECRET_MASK;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return `${redactText(url.protocol)}//${SECRET_MASK}`;
  }
  const base = `${url.origin}${url.pathname.split("/").map(maskedSegment).join("/")}`;
  const keys = [...new Set(url.searchParams.keys())].map(
    (key) => `${shownKey(key)}=${SECRET_MASK}`,
  );
  return redactText(keys.length ? `${base}?${keys.join("&")}` : base);
}

/** A variable name Bastion can declare for a reference (input ids may hold dashes). */
export function variableName(id: string): string {
  const name = id
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  if (!name) return "SECRET";
  return /^[0-9]/.test(name) ? `_${name}` : name.slice(0, 120);
}

/** References and the rest of a word, in order: odd indexes are references. */
const REFERENCE_SPLIT = /(\$\{[A-Za-z_][A-Za-z0-9_]*\}|\$[A-Za-z_][A-Za-z0-9_]*)/;

/**
 * A path built on references (${HOME_DIR}/servers/x.js): the direct target keeps it whole and
 * asks only for the references; the display keeps the references and the separators.
 */
function withReferences(raw: string): { target: string; display: string } | null {
  if (!variableReferences(raw).length || !/[\\/]/.test(raw)) return null;
  const parts = raw.split(REFERENCE_SPLIT);
  const literals = parts.filter((_, index) => index % 2 === 0);
  const plainPath = (part: string) =>
    part === "" || (/^[\w./\\~-]+$/.test(part) && !valueIsSecret(part) && !looksSecret(part));
  if (!literals.every(plainPath)) return null;
  const display = parts
    .map((part, index) => (index % 2 ? part : part.replace(/[^\\/]+/g, SECRET_MASK)))
    .join("");
  return { target: raw, display };
}

/**
 * Single-dash words that are options, not a letter with an attached value (-jar, -it): only
 * these keep their letters; -Uadmin shows as -U••••.
 */
const SINGLE_DASH_WORDS = new Set([
  "jar",
  "cp",
  "classpath",
  "server",
  "client",
  "version",
  "help",
  "verbose",
  "rm",
]);

export interface CommandWalk {
  /** The arguments for the direct flow: values as ${NAME}, flags, paths and the package kept. */
  target: string[];
  /** The arguments as shown: flags, package or image, names; every other value ••••. */
  display: string[];
  /** The variables the target declares (the person fills them in the secure field). */
  variables: string[];
}

/**
 * Walks a command's arguments once, building its masked display and its direct target. A value
 * after a flag is named after it (--api-key x → ${API_KEY}); other values are ${VALUE}.
 */
export function walkCommand(
  command: string,
  args: readonly string[],
  taken: ReadonlySet<string>,
): CommandWalk {
  const base = executableName(command);
  const packageRunner = PACKAGE_RUNNERS.test(base);
  const container = CONTAINER.test(base);
  const python = PYTHON.test(base);
  const pkg = commandPackage(command, args);
  const image = containerImage(command, args);
  const used = new Set(taken);
  const variables: string[] = [];
  const fresh = (name: string): string => {
    let candidate = variableName(name);
    if (candidate.length < 2 || RESERVED_ENV.test(candidate)) candidate = `${candidate}_SECRET`;
    let unique = candidate;
    for (let counter = 2; used.has(unique); counter += 1) unique = `${candidate}_${counter}`;
    used.add(unique);
    variables.push(unique);
    return unique;
  };
  const declare = (name: string): void => {
    used.add(name);
    if (!variables.includes(name)) variables.push(name);
  };
  const flagBase = (flag: string): string => {
    const name = flag.replace(/^-+/, "");
    return name === "p" && !packageRunner ? "PASSWORD" : name;
  };
  let packageSeen = false;
  let binSeen = false;
  const isPackage = (word: string): boolean =>
    pkg !== null &&
    !packageSeen &&
    (word === pkg.name ||
      (word.startsWith(pkg.name) && /^[@=<>~!]/.test(word.slice(pkg.name.length))));

  const value = (raw: string, flag: string | null): { target: string; display: string } => {
    if (REFERENCE_ONLY.test(raw) || namesOnly(raw)) return { target: raw, display: raw };
    const referencedPath = withReferences(raw);
    if (referencedPath) return referencedPath;
    if (STRUCTURAL.has(raw)) return { target: raw, display: raw };
    // A container image pinned by digest (name@sha256:…) is public, not a key.
    if (image !== null && raw === image && !valueIsSecret(raw.replace(DIGEST, ""))) {
      return { target: raw, display: redactText(raw) };
    }
    if (!valueIsSecret(raw)) {
      if (isPackage(raw)) {
        packageSeen = true;
        return { target: raw, display: redactText(pkg?.name ?? SECRET_MASK) };
      }
      if (python && flag === "-m" && /^[A-Za-z_][\w.]*$/.test(raw)) {
        return { target: raw, display: raw };
      }
      if (pkg?.explicit && packageSeen && !binSeen && flag === null && /^[\w@.-]+$/.test(raw)) {
        binSeen = true;
        return { target: raw, display: raw };
      }
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return urlValue(raw);
    if (flag && HEADER_FLAG.test(flag)) {
      const header = HEADER_LINE.exec(raw);
      if (header) {
        const name = header[1] as string;
        return { target: `${name}: \${${fresh(name)}}`, display: `${name}: ${SECRET_MASK}` };
      }
    }
    if (pathLike(raw) && !valueIsSecret(raw)) return { target: raw, display: SECRET_MASK };
    // NAME=value (not base64 padding): the name is shown, the value asked again.
    const assignment = /^([A-Za-z_][\w.-]*)=(?!=)([\s\S]+)$/.exec(raw);
    if (assignment && flag === null && !valueIsSecret(assignment[1] as string)) {
      const name = assignment[1] as string;
      return { target: `${name}=\${${fresh(name)}}`, display: `${name}=${SECRET_MASK}` };
    }
    return {
      target: `\${${fresh(flag ? flagBase(flag) : "VALUE")}}`,
      display: SECRET_MASK,
    };
  };

  const urlValue = (raw: string): { target: string; display: string } => {
    const display = maskedUrl(raw);
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { target: `\${${fresh("SECRET_URL")}}`, display };
    }
    if (
      url.username ||
      url.password ||
      url.hash ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      maskSecretPath(`${url.origin}${url.pathname}`).secrets.length ||
      pathHasSecret(url) ||
      pathHasParameters(url) ||
      redactText(`${url.origin}${url.pathname}`) !== `${url.origin}${url.pathname}`
    ) {
      return { target: `\${${fresh("SECRET_URL")}}`, display };
    }
    if (!url.search) return { target: raw, display };
    const keys = [...new Set(url.searchParams.keys())];
    if (keys.some((key) => !key || valueIsSecret(key))) {
      return { target: `\${${fresh("SECRET_URL")}}`, display };
    }
    const pairs = keys.map((key) => `${encodeURIComponent(key)}=\${${fresh(key)}}`);
    return { target: `${url.origin}${url.pathname}?${pairs.join("&")}`, display };
  };

  const target: string[] = [];
  const display: string[] = [];
  let pending: string | null = null;
  for (const arg of args) {
    if (arg === "--") {
      target.push(arg);
      display.push(arg);
      pending = null;
      continue;
    }
    const long = /^--([A-Za-z][\w.-]*)(?:=([\s\S]*))?$/.exec(arg);
    if (long) {
      const name = long[1] as string;
      pending = null;
      if (valueIsSecret(name)) {
        target.push(`\${${fresh("VALUE")}}`);
        display.push(SECRET_MASK);
        continue;
      }
      if (long[2] === undefined) {
        target.push(arg);
        display.push(arg);
        pending = `--${name}`;
        continue;
      }
      const shown = long[2] === "" ? { target: "", display: "" } : value(long[2], `--${name}`);
      target.push(`--${name}=${shown.target}`);
      display.push(`--${name}=${shown.display}`);
      continue;
    }
    const short = /^-([A-Za-z])([\s\S]*)$/.exec(arg);
    if (short) {
      const letter = short[1] as string;
      const rest = short[2] as string;
      pending = null;
      if (!rest) {
        target.push(arg);
        display.push(arg);
        pending = arg;
        continue;
      }
      if (rest.startsWith("=")) {
        const shown = value(rest.slice(1), `-${letter}`);
        target.push(`-${letter}=${shown.target}`);
        display.push(`-${letter}=${shown.display}`);
        continue;
      }
      // -it, -jar: a known option or a short cluster of flags. Any other attached letters
      // (-Uadmin), -p<value> outside package runners and anything with digits or symbols
      // carry a value.
      const cluster = SINGLE_DASH_WORDS.has(`${letter}${rest}`) || /^[a-z]{1,2}$/.test(`${rest}`);
      if (/^[A-Za-z]+$/.test(rest) && cluster && !(letter === "p" && !packageRunner)) {
        target.push(arg);
        display.push(arg);
        continue;
      }
      const shown = value(rest, `-${letter}`);
      target.push(`-${letter}${shown.target}`);
      display.push(`-${letter}${shown.display}`);
      continue;
    }
    const flag = pending;
    pending = null;
    if (flag && ENV_FLAG.test(flag)) {
      const env = /^([A-Za-z_][A-Za-z0-9_]*)(?:=([\s\S]*))?$/.exec(arg);
      if (env && ENV_NAME.test(env[1] as string) && !RESERVED_ENV.test(env[1] as string)) {
        const name = env[1] as string;
        const assigned = env[2];
        if (assigned === undefined || assigned === "" || REFERENCE_ONLY.test(assigned)) {
          target.push(arg);
          display.push(arg);
          continue;
        }
        if (container) {
          // docker run -e NAME passes NAME from Bastion's environment for the command.
          declare(name);
          target.push(name);
        } else {
          target.push(`${name}=\${${fresh(name)}}`);
        }
        display.push(`${name}=${SECRET_MASK}`);
        continue;
      }
    }
    const shown = value(arg, flag);
    target.push(shown.target);
    display.push(shown.display);
  }
  return { target, display, variables };
}

/** Joins displayed words: a word with spaces is quoted, a mask is never quoted. */
export function displayLine(words: readonly string[]): string {
  return words
    .filter((word) => word !== "")
    .map((word) => (/\s/.test(word) ? `'${word.replace(/'/g, "")}'` : word))
    .join(" ");
}

/**
 * A command as it may leave the origins layer: environment names, the executable's name and the
 * masked arguments.
 */
export function maskedCommand(
  command: string,
  args: readonly string[],
  envNames: readonly string[],
): string {
  const name = executableName(command);
  const shownName = valueIsSecret(name) ? SECRET_MASK : name;
  const walk = walkCommand(command, args, new Set(envNames));
  // The command part is masked on its own, then the names are put before it: masking the whole
  // line would take "GH_TOKEN= srv" for a value.
  const line = redactText(displayLine([shownName, ...walk.display]));
  return [...envNames.map((env) => `${env}=`), line].join(" ");
}

/**
 * Whether the command hands a script to a shell (sh -c '…', cmd /c, powershell -Command): what
 * it runs is one opaque string Bastion cannot check or separate secrets from.
 */
export function opaqueShell(command: string, args: readonly string[]): boolean {
  const name = executableName(command)
    .toLowerCase()
    .replace(/\.exe$/, "");
  if (/^(?:sh|bash|zsh|dash|ksh|fish|ash)$/.test(name)) {
    return args.some((arg) => /^-[A-Za-z]*c[A-Za-z]*$/.test(arg));
  }
  if (name === "cmd") return args.some((arg) => /^\/[ck]$/i.test(arg));
  if (name === "powershell" || name === "pwsh") {
    return args.some((arg) =>
      /^-(?:c|command|commandwithargs|cwa|encodedcommand|e|ec|enc)$/i.test(arg),
    );
  }
  return false;
}
