import { createHash } from "node:crypto";
import { posix, win32 } from "node:path";
import type { OriginEntry } from "../../../shared/ipc";
import {
  CommandSpecError,
  commandLine,
  commandPackage,
  containerImage,
  ENV_NAME,
  hasShellSyntax,
  INLINE_SECRET_MESSAGE,
  parseCommand,
  RESERVED_ENV,
  variableReferences,
} from "../command-spec";
import { itemRisk } from "../connection-proposals";
import { targetCarriesSecret } from "../direct-flow";
import { maskSecretPath } from "../direct-url";
import { redactText } from "../redact";
import {
  executableName,
  HEADER_FLAG,
  maskedCommand,
  maskedUrl,
  namesOnly,
  opaqueShell,
  PACKAGE_RUNNERS,
  pathHasParameters,
  pathHasSecret,
  REFERENCE_ONLY,
  urlCarriesValues,
  valueIsSecret,
  variableName,
  walkCommand,
  withoutPathParameters,
} from "./masking";
import { isUnsafeName, type RawEntry } from "./readers";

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
  /** The file the entry comes from when it is not the origin's own (a plugin's .mcp.json). */
  source: string | null;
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
      /**
       * The folder it runs in: a project's folder for a project entry, a plugin's folder, or the
       * folder the program declares. Null: the home folder (only for entries without relative
       * paths).
       */
      cwd: string | null;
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
          // Only when set, so links made before folders were read keep their fingerprint.
          ...(definition.cwd ? { cwd: definition.cwd } : {}),
        }
      : { transport: definition.transport, url: definition.url };
  return createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * The full command line (plain environment values first) or the address, exactly as it runs: the
 * person reviews it before anything runs. classify() links only a definition whose text has
 * nothing masking would hide, so nothing here is masked.
 */
export function definitionText(definition: OriginDefinition): string {
  if (definition.transport !== "stdio") return definition.url;
  const env = Object.entries(definition.env).map(([name, value]) => `${name}=${value}`);
  return [...env, commandLine(definition.command, definition.args)].join(" ");
}

/** What the person reviews besides the command: the folder it runs in. */
export function definitionReview(definition: OriginDefinition): string {
  return definition.transport === "stdio" && definition.cwd ? definition.cwd : "";
}

/**
 * The definition as a link stores it and the assistant sees it: names only (LOG_LEVEL= npx -y
 * pkg ••••), never an argument, environment or query value. The fingerprint recognises a change.
 */
export function definitionDisplay(definition: OriginDefinition): string {
  if (definition.transport !== "stdio") return maskedUrl(definition.url);
  return maskedCommand(definition.command, definition.args, Object.keys(definition.env));
}

export interface ClassifyContext {
  /** The program's name for the person, e.g. "Claude Desktop". */
  programLabel: string;
  /** The home folder, for a declared folder written with ~/. */
  home?: string;
}

/**
 * Environment keys whose value is a credential whatever it looks like (DB_PASS, MY_PASSPHRASE,
 * SENTRY_DSN, GITHUB_PAT…). Errs on the side of hiding: a plain value under such a key is asked
 * again in the secure field.
 */
const SECRET_ENV_KEY =
  /pass|pw|pwd|key|token|secret|auth|cred|dsn|private|session|cookie|bearer|signature|salt|(?:^|_)pat$/i;

/** Option names whose value is a credential (--pass=…, --db-password …, --api-key …). */
const SECRET_OPTION = /pass|pw|pwd|key|token|secret|auth|cred|dsn|private|session|cookie|bearer/i;
/** Options that name where a secret is kept (--key-file); their value is still checked. */
const PATH_OPTION = /(?:file|path|dir|folder)$/i;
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

/**
 * Whether the arguments carry a credential: a secret option's value (--pass=…, --token …, -p …
 * or -p<value> outside package runners, any --header/-H value), a value that looks like a key
 * (connection-string passwords, user:password, short base64, sk_live_…), or an address with user
 * info or a query. Errs on the side of hiding. This only decides link or set up directly: what
 * is shown or stored never depends on it (see masking.ts).
 */
function argumentsCarrySecret(command: string, args: readonly string[]): boolean {
  const packageRunner = PACKAGE_RUNNERS.test(executableName(command));
  const pkg = commandPackage(command, args);
  const image = containerImage(command, args);
  const plainWord = (word: string) =>
    (pkg !== null && (word === pkg.name || word.startsWith(`${pkg.name}@`))) || word === image;
  const secretValue = (value: string) =>
    !plainWord(value) && (valueIsSecret(value) || urlCarriesValues(value));
  const filled = (value: string | undefined) =>
    value !== undefined && value !== "" && !REFERENCE_ONLY.test(value) && !namesOnly(value);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    const option = /^(--?)([A-Za-z][\w.-]*)(?:=([\s\S]*))?$/.exec(arg);
    if (!option) {
      if (filled(arg) && secretValue(arg)) return true;
      continue;
    }
    const [, dashes, flag, inline] = option as unknown as [string, string, string, string?];
    if (dashes === "-" && flag.length > 1 && flag.startsWith("p") && !packageRunner) return true;
    const next = args[index + 1];
    const value = inline ?? (next !== undefined && !next.startsWith("-") ? next : undefined);
    if (!filled(value)) continue;
    const named =
      (dashes === "-" && flag === "p" && !packageRunner) ||
      (SECRET_OPTION.test(flag) && !PATH_OPTION.test(flag)) ||
      HEADER_FLAG.test(`${dashes}${flag}`) ||
      (/^(?:-e|--env)$/.test(`${dashes}${flag}`) && /^[A-Za-z_]\w*=./s.test(value as string));
    if (named || secretValue(value as string)) return true;
  }
  return false;
}

/** A bare file name (.env, config.json, server.py): read from the folder the command runs in. */
const BARE_FILE =
  /^(?:\.[\w-][\w.-]*|[\w.-]+\.(?:env|json|jsonc|ya?ml|toml|ini|conf|cfg|properties|txt|pem|key|crt|js|mjs|cjs|ts|py|jar|sh|db|sqlite3?))$/i;

/** A path the command would read relative to the folder it runs in. */
function relativePath(word: string): boolean {
  const value = /^--?[A-Za-z][\w.-]*=([\s\S]*)$/.exec(word)?.[1] ?? word;
  if (!value || (value.startsWith("-") && value === word)) return false;
  if (value === "." || value === "..") return true;
  if (/^\.{1,2}[\\/]/.test(value)) return true;
  if (BARE_FILE.test(value)) return true;
  if (!/[\\/]/.test(value)) return false;
  // Absolute paths, ~/…, scoped packages (@scope/pkg), addresses and references are not.
  return !(
    posix.isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /^[~@$]/.test(value) ||
    /^[a-z][a-z0-9+.-]*:/i.test(value) ||
    /[=:]/.test(value)
  );
}

/** The folder an entry runs in at its origin, when Bastion can know it. */
function entryFolder(
  raw: RawEntry,
  context: ClassifyContext,
): { cwd: string | null; unknown: boolean } {
  const absolute = (path: string) => posix.isAbsolute(path) || win32.isAbsolute(path);
  if (raw.cwd !== undefined) {
    let cwd = raw.cwd.trim();
    if (context.home && (cwd === "~" || cwd.startsWith("~/")))
      cwd = `${context.home}${cwd.slice(1)}`;
    return absolute(cwd) && !cwd.includes("${")
      ? { cwd, unknown: false }
      : { cwd: null, unknown: true };
  }
  if (raw.scope && !raw.plugin && absolute(raw.scope)) return { cwd: raw.scope, unknown: false };
  return { cwd: null, unknown: false };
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
    if (!ENV_NAME.test(name) || isUnsafeName(name)) {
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
    } else {
      literalNames.push(name);
      literalEnv[name] = text;
    }
    // Names only: no value of another program's environment is shown, not even a plain one.
    envDisplay.push(`${name}=`);
  }
  if (reserved.length) {
    return explain(
      `It sets ${reserved.join(", ")}, which Bastion sets itself for the programs it runs, so it cannot run from Bastion as ${program} declares it.`,
      extra,
    );
  }
  const refNames: string[] = [];
  const unknownVariables: string[] = [];
  const referenced = ((raw.args ?? []) as string[]).map((arg) => {
    const converted = convertReferences(arg);
    refNames.push(...converted.names);
    unknownVariables.push(...converted.unknown);
    return converted.text;
  });
  // Names only: no value of another program's command or environment is shown or stored.
  const envNames = envDisplay.map((word) => word.slice(0, -1));
  const display = maskedCommand(command, referenced, envNames);
  const fields: Partial<OriginEntry> = { ...extra, display, secretNames: [] };
  if (unknownVariables.length) {
    return explain(
      `It uses ${redactText(unique(unknownVariables).join(", "))}, which only ${program} fills in.`,
      fields,
    );
  }
  if (opaqueShell(command, referenced)) {
    return explain(
      `It hands a script to a shell (${redactText(executableName(command))} …), which Bastion cannot check or run without a shell. Add the command the script runs yourself with "Add by address or command".`,
      fields,
    );
  }
  if (hasShellSyntax(referenced)) {
    return explain(
      "Bastion runs one program without a shell, and its command uses pipes, redirections, ; or &&.",
      fields,
    );
  }
  const declared = unique([...secretNames, ...literalNames, ...refNames]);
  const lineOf = (names: readonly string[], words: readonly string[]) =>
    [...names.map((name) => `${name}=`), commandLine(command, words)].join(" ");
  // The exact command: what a link runs, checked as the add dialog checks a typed one.
  let spec: ReturnType<typeof parseCommand> | null = null;
  let inline = false;
  try {
    spec = parseCommand(lineOf(declared, referenced));
  } catch (error) {
    if (!(error instanceof CommandSpecError)) {
      return explain("Bastion could not read its command.", fields);
    }
    if (error.message !== INLINE_SECRET_MESSAGE) return explain(error.message, fields);
    inline = true;
  }
  // What "Set up directly" opens: every value Bastion cannot vouch for is a ${NAME}.
  const walk = walkCommand(command, referenced, new Set(declared));
  const target = lineOf(unique([...declared, ...walk.variables]), walk.target);
  let direct: ClassifiedEntry["direct"] = { target, headerNames: [] };
  try {
    parseCommand(target);
    if (targetCarriesSecret(target)) direct = null;
  } catch {
    direct = null;
  }
  const secret =
    inline ||
    secretNames.length > 0 ||
    refNames.length > 0 ||
    argumentsCarrySecret(command, referenced);
  if (secret || !spec) {
    if (!direct) {
      return explain("Its command carries a secret Bastion cannot separate from it.", fields);
    }
    const names = unique([...secretNames, ...refNames, ...walk.variables]);
    return {
      action: "direct",
      reason: `${program} keeps secrets for it. Bastion never copies them, nor the other values of its command: set it up directly and enter ${names.join(", ")} in the secure field.`,
      direct,
      openCandidate: null,
      definition: null,
      extra: { ...fields, secretNames: names },
    };
  }
  const folder = entryFolder(raw, context);
  const definition: OriginDefinition = {
    transport: "stdio",
    command: spec.command,
    args: [...spec.args],
    env: literalEnv,
    package: spec.package ? { name: spec.package.name, version: spec.package.version } : null,
    cwd: folder.cwd,
  };
  // The person reviews the exact command: one that masking would change is not linked.
  const text = definitionText(definition);
  if (redactText(text) !== text || (folder.cwd && redactText(folder.cwd) !== folder.cwd)) {
    return explain(
      `Part of its command looks like a key, so Bastion cannot show it to you exactly for review. Add it yourself with "Add by address or command".`,
      fields,
    );
  }
  // The package's own name (chart.js@1) is not a file, whatever it ends with.
  const packageWord = (word: string) =>
    spec?.package !== null &&
    spec?.package !== undefined &&
    (word === spec.package.name || word.startsWith(`${spec.package.name}@`));
  const relative = [spec.command, ...spec.args].some(
    (word) => !packageWord(word) && relativePath(word),
  );
  if (folder.unknown || (!folder.cwd && relative)) {
    const reason = folder.unknown
      ? `${program} runs it in a folder Bastion cannot know. Set it up directly with full paths.`
      : `It uses a path relative to the folder ${program} runs it in, which Bastion cannot know. Set it up directly with full paths.`;
    if (!direct) return explain(reason, fields);
    return {
      action: "direct",
      reason,
      direct,
      openCandidate: null,
      definition: null,
      extra: fields,
    };
  }
  return {
    action: "link",
    reason: null,
    direct,
    openCandidate: null,
    definition,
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
    pathHasSecret(parsed) ||
    targetCarriesSecret(url) ||
    redactText(url) !== url
  ) {
    return explain(
      `Its address carries a key. Bastion never copies secrets: copy the full address from ${program} into "Add by address or command" yourself.`,
      { ...extra, display: maskedUrl(url) },
    );
  }
  if (raw.headers !== undefined && (typeof raw.headers !== "object" || raw.headers === null)) {
    return explain("Its headers are not a list of names and values.", extra);
  }
  const headerNames = Object.keys((raw.headers ?? {}) as Record<string, unknown>);
  if (headerNames.some((name) => !HEADER_NAME.test(name) || isUnsafeName(name))) {
    return explain("It sends a header Bastion cannot send.", extra);
  }
  // Origin and path only: query values are never shown, stored nor copied (any may be a key).
  const shown = maskedUrl(url);
  const display = headerNames.length ? `${shown} (headers: ${headerNames.join(", ")})` : shown;
  const queryKeys = [...new Set(parsed.searchParams.keys())].map((key) => redactText(key));
  // Path parameters (/mcp;jsessionid=…) may hold a session: never copied, like a query.
  const parameters = pathHasParameters(parsed);
  const base = withoutPathParameters(parsed);
  const target = queryKeys.length || parsed.hash || parameters ? base : url;
  const queryNote = `${
    queryKeys.length
      ? ` Bastion does not copy the values of its address's query (${queryKeys.join(", ")}): add them in the dialog if the server needs them.`
      : ""
  }${parameters ? " Bastion does not copy the parameters of its address's path (;…): add them in the dialog if the server needs them." : ""}`;
  if (headerNames.length) {
    return {
      action: "direct",
      reason: `${program} sends ${headerNames.join(", ")} to it. Bastion never copies secrets: set it up directly and enter ${headerNames.length > 1 ? "them" : "it"} again in the secure field.${queryNote}`,
      direct: { target, headerNames },
      openCandidate: null,
      definition: null,
      extra: { ...extra, display, secretNames: headerNames },
    };
  }
  if (queryKeys.length || parsed.hash || parameters) {
    return {
      action: "direct",
      reason: `Its address carries values Bastion does not copy. Set it up directly.${queryNote}`,
      direct: { target, headerNames: [] },
      openCandidate: null,
      definition: null,
      extra: { ...extra, display, secretNames: [] },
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
    raw.explain !== undefined
      ? explain(raw.explain)
      : isAddress || raw.command === undefined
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
    plugin: raw.plugin ? { id: raw.plugin.id, name: raw.plugin.name } : null,
    action: outcome.action,
    reason: outcome.reason,
    canSetUpDirectly: outcome.direct !== null,
    secretNames: [],
    scope: raw.scope === null ? null : redactText(raw.scope),
    ...outcome.extra,
    ...(risk ? { risk } : {}),
    ...(raw.plugin?.disabled ? { pluginDisabled: true } : {}),
    tools: 0,
  };
  return {
    entry,
    direct: outcome.direct,
    openCandidate: outcome.openCandidate,
    definition: outcome.definition,
    source: raw.source ?? null,
  };
}

/** Marks an address entry linkable once its server answered as open (no sign-in needed). */
export function markOpen(classified: ClassifiedEntry): ClassifiedEntry {
  return { ...classified, entry: { ...classified.entry, action: "link", reason: null } };
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}
