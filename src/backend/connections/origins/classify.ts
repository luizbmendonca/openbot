import { createHash } from "node:crypto";
import type { OriginEntry } from "../../../shared/ipc";
import {
  CommandSpecError,
  commandLine,
  ENV_NAME,
  INLINE_SECRET_MESSAGE,
  parseCommand,
  RESERVED_ENV,
  tokenize,
  variableReferences,
} from "../command-spec";
import { itemRisk } from "../connection-proposals";
import { targetCarriesSecret } from "../direct-flow";
import { looksSecret, maskSecretPath } from "../direct-url";
import { redactText, SECRET_MASK } from "../redact";
import type { RawEntry } from "./readers";

/**
 * What Bastion may do with one entry of another program's configuration. Only `entry` (masked:
 * names, never values) and `direct` (a target without any secret) ever leave the origins layer;
 * the raw definition stays in memory here.
 */
export interface ClassifiedEntry {
  entry: OriginEntry;
  /**
   * What Bastion runs or contacts when the entry is linked by reference: only for an entry with no
   * secret (a command with plain environment values, or an address without headers). It stays in
   * memory in the main process; only its fingerprint and masked form are stored.
   */
  definition: OriginDefinition | null;
  /** What the add dialog opens with: a command naming its variables, or an address. */
  direct: { target: string; headerNames: string[] } | null;
  /** An address without headers: a link candidate once a probe finds its server open. */
  openCandidate: string | null;
}

/** A secret-free definition another program declares, as Bastion runs it. */
export type OriginDefinition =
  | {
      transport: "stdio";
      command: string;
      args: string[];
      /** Plain environment values (LOG_LEVEL=info); never a secret. */
      env: Record<string, string>;
      package: { name: string; version: string | null } | null;
    }
  | { transport: "streamable-http" | "sse"; url: string };

/** The one-way fingerprint of a definition: changes whenever what runs or is contacted changes. */
export function definitionFingerprint(definition: OriginDefinition): string {
  const normalized =
    definition.transport === "stdio"
      ? {
          transport: "stdio",
          command: definition.command,
          args: definition.args,
          env: Object.entries(definition.env).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        }
      : { transport: definition.transport, url: definition.url };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * The full command line (plain environment values first) or the address, as the person reviews
 * it before anything runs. Masking applies only to what looks like a secret.
 */
export function definitionText(definition: OriginDefinition): string {
  if (definition.transport !== "stdio") return redactText(definition.url);
  const env = Object.entries(definition.env).map(([name, value]) => `${name}=${value}`);
  return redactText([...env, commandLine(definition.command, definition.args)].join(" "));
}

/**
 * The definition as a link stores it: plain environment values are named, never copied
 * (LOG_LEVEL= npx …). The fingerprint is what recognises a change.
 */
export function definitionDisplay(definition: OriginDefinition): string {
  if (definition.transport !== "stdio") return redactText(definition.url);
  const env = Object.keys(definition.env).map((name) => `${name}=`);
  return redactText([...env, commandLine(definition.command, definition.args)].join(" "));
}

export interface ClassifyContext {
  /** The program's name for the person, e.g. "Claude Desktop". */
  programLabel: string;
}

/** Environment keys whose value is a credential whatever it looks like. */
const SECRET_ENV_KEY =
  /token|secret|passw|pwd|auth|api[-_]?key|apikey|cookie|credential|bearer|private[-_]?key|session|(?:^|_)pat$|(?:^|_)key$/i;

/** References other programs expand: ${input:id}, ${env:NAME}, ${NAME}, ${NAME:-default}, $NAME. */
const REFERENCE =
  /\$\{(input|env):([^}]+)\}|\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-[^}]*)?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

/** A program's own variables (paths it fills in), which Bastion cannot fill the same way. */
const PROGRAM_VARIABLES = new Set([
  "workspaceFolder",
  "workspaceFolderBasename",
  "workspaceRoot",
  "userHome",
  "cwd",
  "file",
  "fileDirname",
  "pathSeparator",
  "CLAUDE_PLUGIN_ROOT",
  "CLAUDE_PROJECT_DIR",
]);

const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/;

/** Opaque and stable: a hash of where the entry is and its name, never its definition. */
export function programEntryKey(scope: string | null, server: string): string {
  return createHash("sha256")
    .update(`${scope ?? ""}\u0000${server}`)
    .digest("hex")
    .slice(0, 24);
}

/** A variable name Bastion can declare for a reference (input ids may hold dashes). */
function variableName(id: string): string {
  const name = id
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
  if (!name) return "SECRET";
  return /^[0-9]/.test(name) ? `_${name}` : name.slice(0, 120);
}

function valueIsSecret(value: string): boolean {
  return looksSecret(value) || redactText(value) !== value || /\bBearer\s+\S/i.test(value);
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Rewrites another program's references in an argument as the $NAME references Bastion fills in,
 * and returns the names. A program's own path variables cannot be filled: they are reported.
 */
function convertReferences(text: string): { text: string; names: string[]; unknown: string[] } {
  const names: string[] = [];
  const unknown: string[] = [];
  const converted = text.replace(REFERENCE, (whole, kind, id, braced, bare) => {
    const raw = (kind ? id : (braced ?? bare)) as string;
    if (!kind && PROGRAM_VARIABLES.has(raw)) {
      if (raw === "userHome" && text.startsWith(whole)) return "~";
      unknown.push(whole);
      return whole;
    }
    const name = variableName(raw);
    names.push(name);
    return `\${${name}}`;
  });
  return { text: converted, names, unknown };
}

/**
 * Turns the masked words of a refused command (•••• where a secret was) into references to
 * variables the person fills in the secure field: --api-key •••• becomes --api-key ${API_KEY}.
 */
function secretsAsVariables(display: string): { words: string[]; names: string[] } | null {
  let tokens: string[];
  try {
    tokens = tokenize(display);
  } catch {
    return null;
  }
  const names: string[] = [];
  let counter = 0;
  const fresh = (base: string | null): string => {
    const name = base ? variableName(base) : `SECRET_${++counter}`;
    names.push(name);
    return name;
  };
  const words = tokens.map((token, index) => {
    if (!token.includes(SECRET_MASK)) return token;
    if (token === SECRET_MASK) {
      const previous = tokens[index - 1] ?? "";
      const flag = /^--?([A-Za-z][\w-]*)$/.exec(previous)?.[1] ?? null;
      return `\${${fresh(flag)}}`;
    }
    const assignment = /^(-{0,2})([A-Za-z_][\w-]*)=/.exec(token);
    if (assignment && token.slice(assignment[0].length) === SECRET_MASK) {
      const name = fresh(assignment[2] as string);
      return assignment[1] ? `${assignment[0]}\${${name}}` : `${assignment[2]}=`;
    }
    return `\${${fresh(null)}}`;
  });
  return { words, names };
}

function explain(
  reason: string,
  extra: Partial<OriginEntry> = {},
): Pick<ClassifiedEntry, "direct" | "openCandidate" | "definition"> & {
  action: OriginEntry["action"];
  reason: string | null;
  extra: Partial<OriginEntry>;
} {
  return { action: "explain", reason, direct: null, openCandidate: null, definition: null, extra };
}

type Outcome = ReturnType<typeof explain>;

function classifyCommand(raw: RawEntry, context: ClassifyContext): Outcome {
  const program = context.programLabel;
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (!command) return explain(`${program} declares no command for it.`);
  const extra: Partial<OriginEntry> = { transport: "stdio" };
  if (raw.args !== undefined && !(Array.isArray(raw.args) && raw.args.every(isText))) {
    return explain("Its arguments are not plain text, so Bastion cannot read them.", extra);
  }
  if (raw.env !== undefined && (typeof raw.env !== "object" || raw.env === null)) {
    return explain("Its environment is not a list of names and values.", extra);
  }
  const reserved: string[] = [];
  const secretNames: string[] = [];
  const literalNames: string[] = [];
  const literalEnv: Record<string, string> = {};
  const envDisplay: string[] = [];
  for (const [name, value] of Object.entries((raw.env ?? {}) as Record<string, unknown>)) {
    if (!ENV_NAME.test(name)) {
      return explain("It sets an environment variable Bastion cannot pass.", extra);
    }
    if (RESERVED_ENV.test(name)) {
      reserved.push(name);
      continue;
    }
    const text =
      typeof value === "string"
        ? value
        : typeof value === "number" || typeof value === "boolean"
          ? String(value)
          : null;
    if (text === null) {
      return explain(`Its value for ${name} is not plain text.`, extra);
    }
    if (
      !text ||
      variableReferences(text).length ||
      SECRET_ENV_KEY.test(name) ||
      valueIsSecret(text)
    ) {
      secretNames.push(name);
      envDisplay.push(`${name}=${SECRET_MASK}`);
    } else {
      literalNames.push(name);
      literalEnv[name] = text;
      envDisplay.push(`${name}=${text}`);
    }
  }
  if (reserved.length) {
    return explain(
      `It sets ${reserved.join(", ")}, which Bastion sets itself for the programs it runs, so it cannot run from Bastion as ${program} declares it.`,
      extra,
    );
  }
  const argNames: string[] = [];
  const unknownVariables: string[] = [];
  const args = ((raw.args ?? []) as string[]).map((arg) => {
    const converted = convertReferences(arg);
    argNames.push(...converted.names);
    unknownVariables.push(...converted.unknown);
    return converted.text;
  });
  if (unknownVariables.length) {
    return explain(
      `It uses ${redactText(unique(unknownVariables).join(", "))}, which only ${program} fills in.`,
      extra,
    );
  }
  let declared = unique([...secretNames, ...literalNames, ...argNames]);
  const lineOf = (names: readonly string[], words: readonly string[]) =>
    [...names.map((name) => `${name}=`), commandLine(command, words)].join(" ");
  let spec: ReturnType<typeof parseCommand>;
  try {
    spec = parseCommand(lineOf(declared, args));
  } catch (error) {
    if (!(error instanceof CommandSpecError)) {
      return explain("Bastion could not read its command.", extra);
    }
    if (error.message !== INLINE_SECRET_MESSAGE) {
      return explain(error.message, { ...extra, display: redactText(error.display) });
    }
    // The command line itself carries a secret: each masked word becomes a variable.
    const rewritten = secretsAsVariables(error.display);
    if (!rewritten) return explain("Bastion could not read its command.", extra);
    const commandStart = rewritten.words.findIndex((word) => !/^[A-Za-z_]\w*=$/.test(word));
    const words = rewritten.words.slice(commandStart + 1);
    argNames.push(...rewritten.names);
    declared = unique([...declared, ...rewritten.names]);
    try {
      spec = parseCommand(lineOf(declared, words));
    } catch (again) {
      return explain(
        again instanceof CommandSpecError ? again.message : "Bastion could not read its command.",
        { ...extra, display: redactText(error.display) },
      );
    }
  }
  const names = unique([...secretNames, ...argNames]);
  const display = redactText([...envDisplay, spec.commandLine].join(" "));
  const target = [...spec.envNames.map((name) => `${name}=`), spec.commandLine].join(" ");
  if (targetCarriesSecret(target)) {
    return explain("Its command carries a secret Bastion cannot separate from it.", extra);
  }
  const fields = { ...extra, display, secretNames: names };
  if (names.length) {
    return {
      action: "direct",
      reason: `${program} keeps ${names.join(", ")} for it. Bastion never copies secrets: set it up directly and enter ${names.length > 1 ? "them" : "it"} again in the secure field.`,
      direct: { target, headerNames: [] },
      openCandidate: null,
      definition: null,
      extra: fields,
    };
  }
  return {
    action: "link",
    reason: null,
    direct: { target, headerNames: [] },
    openCandidate: null,
    definition: {
      transport: "stdio",
      command: spec.command,
      args: [...spec.args],
      env: literalEnv,
      package: spec.package ? { name: spec.package.name, version: spec.package.version } : null,
    },
    extra: fields,
  };
}

function classifyAddress(raw: RawEntry, context: ClassifyContext): Outcome {
  const program = context.programLabel;
  const transport = raw.type === "sse" ? "sse" : "streamable-http";
  const extra: Partial<OriginEntry> = { transport };
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  let parsed: URL | null = null;
  try {
    parsed = new URL(url);
  } catch {
    parsed = null;
  }
  if (!parsed || (parsed.protocol !== "https:" && parsed.protocol !== "http:")) {
    return explain(`${program} declares an address Bastion cannot read.`, extra);
  }
  if (url.includes("${")) {
    return explain(
      `Its address uses a variable that only ${program} fills in. Add it by its address yourself.`,
      extra,
    );
  }
  if (
    parsed.username ||
    parsed.password ||
    maskSecretPath(parsed.href).secrets.length ||
    targetCarriesSecret(url)
  ) {
    return explain(
      `Its address carries a key. Bastion never copies secrets: copy the full address from ${program} into "Add by address or command" yourself.`,
      extra,
    );
  }
  if (raw.headers !== undefined && (typeof raw.headers !== "object" || raw.headers === null)) {
    return explain("Its headers are not a list of names and values.", extra);
  }
  const headerNames = Object.keys((raw.headers ?? {}) as Record<string, unknown>);
  if (headerNames.some((name) => !HEADER_NAME.test(name))) {
    return explain("It sends a header Bastion cannot send.", extra);
  }
  const display = redactText(
    headerNames.length ? `${url} (headers: ${headerNames.join(", ")})` : url,
  );
  if (headerNames.length) {
    return {
      action: "direct",
      reason: `${program} sends ${headerNames.join(", ")} to it. Bastion never copies secrets: set it up directly and enter ${headerNames.length > 1 ? "them" : "it"} again in the secure field.`,
      direct: { target: url, headerNames },
      openCandidate: null,
      definition: null,
      extra: { ...extra, display, secretNames: headerNames },
    };
  }
  return {
    action: "direct",
    reason: `${program} may keep its sign-in where Bastion cannot reach it. Set it up directly: Bastion checks what the server needs and asks for any sign-in.`,
    direct: { target: url, headerNames: [] },
    openCandidate: url,
    // Linkable only once a probe finds the server open; checked again at every use.
    definition: { transport, url },
    extra: { ...extra, display, secretNames: [] },
  };
}

/** Classifies one raw entry. Nothing it returns besides `direct` comes from a value unmasked. */
export function classify(raw: RawEntry, context: ClassifyContext): ClassifiedEntry {
  const isAddress =
    raw.type === "http" ||
    raw.type === "sse" ||
    raw.type === "streamable-http" ||
    (raw.command === undefined && raw.url !== undefined);
  const outcome =
    isAddress || raw.command === undefined
      ? raw.url === undefined
        ? explain(`${context.programLabel} declares neither a command nor an address for it.`)
        : classifyAddress(raw, context)
      : classifyCommand(raw, context);
  const server = redactText(raw.server).slice(0, 120);
  const risk = itemRisk({ name: raw.server, title: null }, null);
  const entry: OriginEntry = {
    key: programEntryKey(raw.scope, raw.server),
    name: server,
    server,
    app: null,
    plugin: null,
    action: outcome.action,
    reason: outcome.reason,
    canSetUpDirectly: outcome.direct !== null,
    secretNames: [],
    scope: raw.scope === null ? null : redactText(raw.scope),
    ...outcome.extra,
    ...(risk ? { risk } : {}),
    tools: 0,
  };
  return {
    entry,
    direct: outcome.direct,
    openCandidate: outcome.openCandidate,
    definition: outcome.definition,
  };
}

/** Marks an address entry linkable once its server answered as open (no sign-in needed). */
export function markOpen(classified: ClassifiedEntry): ClassifiedEntry {
  return { ...classified, entry: { ...classified.entry, action: "link", reason: null } };
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}
