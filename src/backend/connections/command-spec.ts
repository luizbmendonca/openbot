import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";
import type { DirectCommandView } from "../../shared/ipc";
import { looksSecret, maskSecretPath } from "./direct-url";
import { redactText, SECRET_MASK } from "./redact";

export type CommandRunner = NonNullable<DirectCommandView["runner"]>;

/** A local MCP server command as Bastion runs it: no shell, the values of envNames from the vault. */
export interface CommandSpec extends DirectCommandView {}

/** Raised when Bastion refuses a command before running anything; the message is for the person. */
export class CommandSpecError extends Error {
  /** The command with any secret value masked, safe to show back. */
  readonly display: string;

  constructor(message: string, display: string) {
    super(message);
    this.name = "CommandSpecError";
    this.display = display;
  }
}

export const INLINE_SECRET_MESSAGE =
  "The command carries a secret value. Remove it and declare only the variable's name (for example GITHUB_TOKEN= npx …); Bastion asks for its value in a secure field.";

const MAX_COMMAND = 2_000;
const MAX_ARGS = 100;
export const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** Names that steer how the command runs, not what it reads: never taken from the person. */
export const RESERVED_ENV =
  /^(?:PATH|HOME|USER|LOGNAME|SHELL|TERM|PWD|TMPDIR|NODE_OPTIONS|NODE_PATH|PYTHONPATH|PYTHONHOME|LD_\w+|DYLD_\w+)$/;
/** A value that only names a variable, or leaves it to fill in: not a secret. */
const PLACEHOLDER = /^(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^<>]*>|\.\.\.|…)$/;
/** A value that only names a variable, or wraps references to variables ("Bearer ${TOKEN}"). */
function placeholder(value: string): boolean {
  return (
    PLACEHOLDER.test(value) || (variableReferences(value).length > 0 && !secretArgument(value))
  );
}

/** Options whose value is a credential. */
const SECRET_FLAG =
  /^--?(?:token|access[-_]?token|auth[-_]?token|api[-_]?key|apikey|key|secret|client[-_]?secret|password|passwd|pwd|auth|authorization|bearer|credentials?|pat|private[-_]?key)$/i;
/** Options that set an environment variable of a child (docker -e NAME=value and the like). */
const ENV_FLAG = /^(?:-e|--env)$/;

const SHELL_SYNTAX = /^(?:\||\|\||&&|;|&|>|>>|<|<<|2>|2>&1)$/;

/** Splits a command line like a POSIX shell would, without expanding anything. */
export function tokenize(text: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
      continue;
    }
    if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && /["\\$`]/.test(text[index + 1] ?? "")) {
        current += text[index + 1];
        index += 1;
      } else current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      started = true;
      continue;
    }
    if (char === "\\" && index + 1 < text.length) {
      const next = text[index + 1] as string;
      index += 1;
      if (next === "\n") continue;
      current += next;
      started = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (started) tokens.push(current);
      current = "";
      started = false;
      continue;
    }
    current += char;
    started = true;
  }
  if (quote) throw new Error("unclosed quote");
  if (started) tokens.push(current);
  return tokens;
}

/** One argument as a shell would need it written; plain words stay bare. */
export function quoteArg(arg: string): string {
  if (arg && /^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, `'"'"'`)}'`;
}

/** The canonical command line: what the person confirms and the duplicate key. */
export function commandLine(command: string, args: readonly string[]): string {
  return [command, ...args].map(quoteArg).join(" ");
}

/** An argument holds a credential: a known secret shape, or something redactText would mask. */
function secretArgument(text: string): boolean {
  if (PLACEHOLDER.test(text)) return false;
  // A reference to a declared variable ($NAME, ${NAME}) is filled in from the vault at run time.
  const arg = text.replace(VARIABLE_REFERENCE, "");
  if (arg !== text && !arg.trim()) return false;
  // A container image pinned by digest (name@sha256:…) is public, not a key.
  if (/^[\w./:-]+@sha256:[0-9a-f]{64}$/i.test(arg)) return false;
  const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
  if (looksSecret(arg) || (value !== arg && looksSecret(value))) return true;
  // An address argument (npx mcp-remote https://…/s/<secret>/mcp) may carry a key in its path.
  const address = /https?:\/\/\S+/i.exec(arg)?.[0];
  if (address && maskSecretPath(address).secrets.length) return true;
  // A file path (--token-file=/path) names where a secret is, not the secret.
  if (/^(?:\/|~|\.{1,2}\/|[A-Za-z]:\\)/.test(value)) return false;
  return redactText(arg) !== arg;
}

/**
 * Reads a local MCP server command: leading NAME= words declare environment values (their values
 * come only from the secure field), the rest is the executable and its arguments. A command that
 * carries a secret value (NAME=value, --token value, a key-looking argument) is refused, and so is
 * shell syntax: Bastion runs exactly one program, without a shell.
 */
export function parseCommand(text: string): CommandSpec {
  const raw = typeof text === "string" ? text.trim() : "";
  if (!raw) throw new CommandSpecError("Enter the command that starts the server.", "");
  if (raw.length > MAX_COMMAND) {
    throw new CommandSpecError("The command is too long.", redactText(raw.slice(0, 200)));
  }
  let tokens: string[];
  try {
    tokens = tokenize(raw);
  } catch {
    throw new CommandSpecError("A quote in the command is not closed.", redactText(raw));
  }
  // Masks secret values so a refusal can show the command back.
  const masked: string[] = [];
  let inlineSecret = false;
  const envNames: string[] = [];
  let index = 0;
  if (tokens[0] === "env") {
    masked.push("env");
    index = 1;
  }
  for (; index < tokens.length; index += 1) {
    const token = tokens[index] as string;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(token);
    if (!match) break;
    const name = match[1] as string;
    const value = match[2] as string;
    if (value && !PLACEHOLDER.test(value)) {
      inlineSecret = true;
      masked.push(`${name}=${SECRET_MASK}`);
    } else masked.push(`${name}=`);
    if (!envNames.includes(name)) envNames.push(name);
  }
  const words = tokens.slice(index);
  let flagSecret = false;
  for (let position = 0; position < words.length; position += 1) {
    const word = words[position] as string;
    const flag = word.includes("=") ? word.slice(0, word.indexOf("=")) : word;
    if (SECRET_FLAG.test(flag)) {
      if (word.includes("=")) {
        const value = word.slice(word.indexOf("=") + 1);
        if (value && !placeholder(value)) {
          flagSecret = true;
          masked.push(`${flag}=${SECRET_MASK}`);
          continue;
        }
      } else {
        const next = words[position + 1];
        if (next !== undefined && !next.startsWith("-") && !placeholder(next)) {
          flagSecret = true;
          masked.push(word, SECRET_MASK);
          position += 1;
          continue;
        }
      }
      masked.push(word);
      continue;
    }
    if (ENV_FLAG.test(word)) {
      const next = words[position + 1];
      const value = next?.includes("=") ? next.slice(next.indexOf("=") + 1) : "";
      if (next && value && !placeholder(value)) {
        flagSecret = true;
        masked.push(word, `${next.slice(0, next.indexOf("="))}=${SECRET_MASK}`);
        position += 1;
        continue;
      }
      masked.push(word);
      continue;
    }
    if (secretArgument(word)) {
      flagSecret = true;
      masked.push(SECRET_MASK);
      continue;
    }
    masked.push(word);
  }
  const display = masked.map((word) => (word.includes(SECRET_MASK) ? word : quoteArg(word)));
  // A credential split across words (--header "Authorization: Bearer" <key>) shows only together.
  const spread = words.some((word, position) => {
    const next = words[position + 1];
    return /(?:^|\s|:)Bearer$/i.test(word) && next !== undefined && !placeholder(next);
  });
  if (inlineSecret || flagSecret || spread) {
    throw new CommandSpecError(INLINE_SECRET_MESSAGE, redactText(display.join(" ")));
  }
  const [command, ...args] = words;
  if (!command) {
    throw new CommandSpecError(
      "Enter the program to run after the variable names.",
      display.join(" "),
    );
  }
  if (hasShellSyntax(words)) {
    throw new CommandSpecError(
      "Bastion runs one program without a shell. Remove pipes, redirections, ; and && from the command.",
      display.join(" "),
    );
  }
  if (args.length > MAX_ARGS)
    throw new CommandSpecError("The command has too many arguments.", display.join(" "));
  const reserved = envNames.find((name) => RESERVED_ENV.test(name) || !ENV_NAME.test(name));
  if (reserved) {
    throw new CommandSpecError(
      `Bastion sets ${reserved} itself; declare only the variables the server reads.`,
      display.join(" "),
    );
  }
  if (variableReferences(command).length) {
    throw new CommandSpecError(
      "The program to run cannot come from a variable; enter its name or path.",
      display.join(" "),
    );
  }
  // No shell expands $NAME: Bastion fills declared names in from the vault when it runs the
  // command, so a reference must name a declared variable.
  const undeclared = args
    .flatMap((arg) => variableReferences(arg))
    .find((name) => !envNames.includes(name));
  if (undeclared) {
    throw new CommandSpecError(
      `The command uses $${undeclared}, which is not declared. Add ${undeclared}= before the program (for example ${undeclared}= ${command} …); Bastion asks for its value in a secure field.`,
      display.join(" "),
    );
  }
  const runner = runnerOf(command);
  const pkg = runner ? packageOf(runner, args) : null;
  const image = runner ? null : containerImage(command, args);
  return {
    commandLine: commandLine(command, args),
    command,
    args,
    runner,
    package: pkg,
    pinned: pkg ? isPinned(runner, pkg.version) : image === null || isPinnedImage(image),
    envNames,
  };
}

const VARIABLE_REFERENCE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

/** The variable names an argument refers to ($NAME or ${NAME}). */
export function variableReferences(arg: string): string[] {
  return [...arg.matchAll(VARIABLE_REFERENCE)].map((match) => (match[1] ?? match[2]) as string);
}

/**
 * The arguments as the command receives them, with no shell: each $NAME or ${NAME} of a declared
 * variable becomes its value (from the vault), and a leading ~/ the home folder. The stored and
 * shown command keeps the references and ~.
 */
export function expandArgs(
  args: readonly string[],
  values: Readonly<Record<string, string>>,
  home: string,
): string[] {
  return args.map((arg) =>
    expandHome(arg, home).replace(VARIABLE_REFERENCE, (whole, braced, bare) => {
      const name = (braced ?? bare) as string;
      return Object.hasOwn(values, name) ? (values[name] as string) : whole;
    }),
  );
}

/** A leading ~ or ~/ as the home folder; any other ~ stays as written. */
export function expandHome(arg: string, home: string): string {
  if (arg === "~") return home;
  if (arg.startsWith("~/")) return join(home, arg.slice(2));
  return arg;
}

/** docker run (or podman run) options that take no value. */
const CONTAINER_FLAGS = new Set([
  "--rm",
  "--init",
  "--privileged",
  "--read-only",
  "--interactive",
  "--tty",
  "--detach",
  "--publish-all",
  "--no-healthcheck",
  "--oom-kill-disable",
  "--sig-proxy",
  "--quiet",
]);

/** The image of a docker run or podman run command; null for anything else. */
export function containerImage(command: string, args: readonly string[]): string | null {
  const name = basename(command)
    .toLowerCase()
    .replace(/\.exe$/, "");
  if (name !== "docker" && name !== "podman") return null;
  let index = 0;
  if (args[0] === "container") index = 1;
  if (args[index] !== "run") return null;
  for (index += 1; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--") return args[index + 1] ?? null;
    if (!arg.startsWith("-") || arg === "-") return arg;
    if (arg.includes("=") || CONTAINER_FLAGS.has(arg)) continue;
    // Short flags combined from value-less letters (-it, -d, -P).
    if (/^-[itdPq]+$/.test(arg)) continue;
    index += 1;
  }
  return null;
}

/** Whether an image names a fixed version: a digest, or a tag other than latest. */
export function isPinnedImage(image: string): boolean {
  if (/@sha256:[0-9a-f]{64}$/i.test(image)) return true;
  const last = image.slice(image.lastIndexOf("/") + 1);
  const colon = last.lastIndexOf(":");
  if (colon < 0) return false;
  const tag = last.slice(colon + 1);
  return tag !== "" && tag.toLowerCase() !== "latest";
}

/** The package a runner (npx, uvx, bunx, pipx run) starts, and the option naming it if any. */
export function commandPackage(
  command: string,
  args: readonly string[],
): { name: string; version: string | null; explicit: boolean } | null {
  const runner = runnerOf(command);
  if (!runner) return null;
  const pkg = packageOf(runner, args);
  if (!pkg) return null;
  const explicit = args.some((arg) => PACKAGE_OPTIONS[runner].has(arg.split("=")[0] as string));
  return { ...pkg, explicit };
}

/** Whether the words hold shell syntax (pipes, redirections, ;, &&, `…`, $(…)). */
export function hasShellSyntax(words: readonly string[]): boolean {
  return words.some((word) => SHELL_SYNTAX.test(word)) || /[`]|\$\(/.test(words.join(" "));
}

function runnerOf(command: string): CommandRunner | null {
  const name = basename(command)
    .toLowerCase()
    .replace(/\.(?:cmd|exe|bat)$/, "");
  return name === "npx" || name === "uvx" || name === "bunx" || name === "pipx" ? name : null;
}

/** Options of each runner that take a value, so their value is not taken for the package. */
const VALUE_OPTIONS: Record<CommandRunner, Set<string>> = {
  npx: new Set([
    "-p",
    "--package",
    "-c",
    "--call",
    "--cache",
    "--registry",
    "--userconfig",
    "-w",
    "--workspace",
  ]),
  bunx: new Set(["-p", "--package"]),
  uvx: new Set([
    "--from",
    "--with",
    "--with-editable",
    "--with-requirements",
    "--python",
    "-p",
    "--index",
    "--index-url",
    "--extra-index-url",
    "--default-index",
    "--find-links",
    "-f",
    "--constraints",
    "--overrides",
    "--directory",
    "--project",
    "--config-file",
    "--cache-dir",
  ]),
  pipx: new Set(["--spec", "--python", "--pip-args", "--index-url", "--backend"]),
};

/** Options naming the package explicitly; the first positional is then the program it provides. */
const PACKAGE_OPTIONS: Record<CommandRunner, Set<string>> = {
  npx: new Set(["-p", "--package"]),
  bunx: new Set(["-p", "--package"]),
  uvx: new Set(["--from"]),
  pipx: new Set(["--spec"]),
};

function packageOf(
  runner: CommandRunner,
  args: readonly string[],
): { name: string; version: string | null } | null {
  let rest = [...args];
  if (runner === "pipx") {
    if (rest[0] !== "run") return null;
    rest = rest.slice(1);
  }
  let explicit: string | null = null;
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] as string;
    if (arg === "--") {
      const next = rest[index + 1];
      return next || explicit ? splitSpec(runner, explicit ?? (next as string)) : null;
    }
    if (arg.startsWith("-")) {
      const [flag, inline] = arg.includes("=")
        ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)]
        : [arg, null];
      if (VALUE_OPTIONS[runner].has(flag)) {
        const value = inline ?? rest[index + 1] ?? "";
        if (inline === null) index += 1;
        if (PACKAGE_OPTIONS[runner].has(flag) && !explicit) explicit = value;
      }
      continue;
    }
    return splitSpec(runner, explicit ?? arg);
  }
  return explicit ? splitSpec(runner, explicit) : null;
}

/** name@version (npm, uv) or name==version (Python); a range or tag is kept as written. */
function splitSpec(runner: CommandRunner, spec: string): { name: string; version: string | null } {
  if (runner === "npx" || runner === "bunx") {
    const at = spec.lastIndexOf("@");
    if (at > 0) return { name: spec.slice(0, at), version: spec.slice(at + 1) || null };
    return { name: spec, version: null };
  }
  const pinned =
    /^([A-Za-z0-9][A-Za-z0-9._-]*(?:\[[^\]]*\])?)\s*(==|===|@|~=|>=|<=|>|<|!=)\s*(.+)$/.exec(spec);
  if (pinned) {
    const name = pinned[1] as string;
    const operator = pinned[2] as string;
    const version = pinned[3] as string;
    return {
      name,
      version:
        operator === "==" || operator === "===" || operator === "@"
          ? version
          : `${operator}${version}`,
    };
  }
  return { name: spec, version: null };
}

/** Whether a package version is an exact release (not a tag such as latest, nor a range). */
export function isPinned(runner: CommandRunner | null, version: string | null): boolean {
  if (!version) return false;
  if (runner === "npx" || runner === "bunx") {
    return /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version);
  }
  return /^v?\d+(?:\.\d+)*(?:(?:a|b|rc|\.post|\.dev)\d+)*$/i.test(version);
}

/**
 * Directories where command-line runners usually live. A packaged macOS app starts with the
 * system PATH only, without Homebrew or per-user installs; Bastion adds those that exist.
 */
export function commandSearchPath(
  current: string | undefined = process.env.PATH,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  const entries = (current ?? "").split(delimiter).filter(Boolean);
  if (platform === "win32") return entries.join(delimiter);
  const extra = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    join(home, ".bun", "bin"),
    join(home, ".local", "bin"),
    join(home, ".cargo", "bin"),
    join(home, ".volta", "bin"),
    ...nvmBins(home),
    "/usr/bin",
    "/bin",
  ];
  for (const dir of extra) {
    if (!entries.includes(dir) && existsSync(dir)) entries.push(dir);
  }
  return entries.join(delimiter);
}

/** The bin folder of the newest Node.js that nvm installed, if any. */
function nvmBins(home: string): string[] {
  const root = join(home, ".nvm", "versions", "node");
  try {
    const versions = readdirSync(root)
      .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => {
        const pa = a.slice(1).split(".").map(Number);
        const pb = b.slice(1).split(".").map(Number);
        for (let i = 0; i < 3; i += 1) {
          const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
          if (diff) return diff;
        }
        return 0;
      });
    return versions[0] ? [join(root, versions[0], "bin")] : [];
  } catch {
    return [];
  }
}
