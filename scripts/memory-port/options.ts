import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isTimeZone, systemTimeZone } from "../../src/backend/memory/clock";
import {
  isMemoryWorkLimit,
  MEMORY_WORK_DAILY_LIMIT,
  MEMORY_WORK_DAILY_LIMITS,
} from "../../src/backend/memory/work-store";
import { DEVELOPMENT_USER_DATA_FOLDER, USER_DATA_FOLDER } from "../../src/shared/branding";
import {
  type AgentModelId,
  type AgentReasoningEffort,
  isAgentModel,
  isReasoningEffort,
} from "../../src/shared/ipc";
import { providerOfModel } from "../../src/shared/providers";
import { ARMS, type Arm, LATER_ARMS, PortUsageError, type ProviderId, readModel } from "./script";

export const USAGE = `bun run memory:port -- --script <jsonl> --arm <arm> --provider <id> --model <id> --trace <jsonl>
  [--config <json file>] [--timezone <zone>] [--fake] [--keep]
See scripts/memory-port/README.md.`;

/** The `--config` file. */
export interface PortConfig {
  /** Settings given to Codex as \`-c key=value\`; nested objects become dotted keys. */
  codex: Record<string, string | number | boolean | unknown[]>;
  claude: {
    /** Leaves the connectors of the person's account as they are; otherwise the run has them off. */
    connectors: boolean;
  };
  agent: { name?: string; role?: string; instructions?: string };
  reasoningEffort: AgentReasoningEffort | null;
  turnTimeoutMs: number;
  /** The run stops after this many calls in a row that did not complete; 0 is never. */
  maxConsecutiveFailures: number;
  /** For the arms with memory upkeep; the others ignore it. */
  upkeep: {
    /** One of the app's own choices, for a day of the scenario's clock. */
    dailyLimitTokens: number;
    /** Used while the agent is on this model's provider; null, and elsewhere, Bastion chooses. */
    model: AgentModelId | null;
  };
}

/** The providers whose upkeep model the port can set: see `withWorkModel` in providers.ts. */
export const UPKEEP_MODEL_PROVIDERS: readonly ProviderId[] = ["codex", "claude"];

export interface PortOptions {
  script: string;
  /** One of ARMS, or of LATER_ARMS: that one ends before any provider call. */
  arm: Arm | string;
  provider: ProviderId;
  model: AgentModelId;
  trace: string;
  config: PortConfig;
  timeZone: string;
  fake: boolean;
  keep: boolean;
}

const DEFAULT_TURN_TIMEOUT_MS = 15 * 60_000;
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 5;

const usageError = {
  fail(message: string): never {
    throw new PortUsageError(message);
  },
};

export function parseArguments(argv: readonly string[], repository: string): PortOptions {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const name = argv[index];
    if (name === "--fake" || name === "--keep") {
      flags.add(name);
      continue;
    }
    if (
      !["--script", "--arm", "--provider", "--model", "--trace", "--config", "--timezone"].includes(
        name,
      )
    ) {
      usageError.fail(`Unknown argument "${name}".\n${USAGE}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) usageError.fail(`${name} needs a value.\n${USAGE}`);
    values.set(name, value);
    index += 1;
  }
  const needed = (name: string): string =>
    values.get(name) ?? usageError.fail(`${name} is missing.\n${USAGE}`);
  const arm = values.get("--arm") ?? "busca";
  if (!(ARMS as readonly string[]).includes(arm) && !Object.hasOwn(LATER_ARMS, arm)) {
    usageError.fail(`Unknown arm "${arm}". The arms are ${ARMS.join(", ")}.`);
  }
  const timeZone = values.get("--timezone") ?? systemTimeZone();
  if (!isTimeZone(timeZone)) usageError.fail("Unknown time zone.");
  const script = resolve(needed("--script"));
  const trace = resolve(needed("--trace"));
  refuseTracePath(trace, repository);
  const config = values.get("--config");
  return {
    script,
    arm,
    ...readModel(usageError, needed("--provider"), needed("--model")),
    trace,
    config: readConfig(config === undefined ? null : resolve(config)),
    timeZone,
    fake: flags.has("--fake"),
    keep: flags.has("--keep"),
  };
}

export function readConfig(file: string | null): PortConfig {
  let given: unknown = {};
  if (file) {
    try {
      given = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      usageError.fail("The configuration cannot be read as JSON.");
    }
  }
  const fields = asObject(given, "The configuration");
  const known = [
    "codex",
    "claude",
    "agent",
    "reasoningEffort",
    "turnTimeoutMs",
    "maxConsecutiveFailures",
    "upkeep",
  ];
  const unknown = Object.keys(fields).find((name) => !known.includes(name));
  if (unknown) usageError.fail(`Unknown setting "${unknown}" in the configuration.`);
  const {
    reasoningEffort = null,
    turnTimeoutMs = DEFAULT_TURN_TIMEOUT_MS,
    maxConsecutiveFailures = DEFAULT_MAX_CONSECUTIVE_FAILURES,
  } = fields;
  if (reasoningEffort !== null && !isReasoningEffort(reasoningEffort)) {
    usageError.fail('Unknown "reasoningEffort" in the configuration.');
  }
  if (typeof turnTimeoutMs !== "number" || !(turnTimeoutMs > 0)) {
    usageError.fail('"turnTimeoutMs" must be a number of milliseconds.');
  }
  if (!Number.isSafeInteger(maxConsecutiveFailures) || (maxConsecutiveFailures as number) < 0) {
    usageError.fail('"maxConsecutiveFailures" must be a whole number, 0 for never.');
  }
  const agent = asObject(fields.agent ?? {}, '"agent"');
  for (const [name, value] of Object.entries(agent)) {
    if (!["name", "role", "instructions"].includes(name) || typeof value !== "string") {
      usageError.fail('"agent" takes the texts "name", "role" and "instructions".');
    }
  }
  return {
    codex: flatten(asObject(fields.codex ?? {}, '"codex"')),
    claude: readClaude(asObject(fields.claude ?? {}, '"claude"')),
    agent,
    reasoningEffort: reasoningEffort as AgentReasoningEffort | null,
    turnTimeoutMs: turnTimeoutMs as number,
    maxConsecutiveFailures: maxConsecutiveFailures as number,
    upkeep: readUpkeep(asObject(fields.upkeep ?? {}, '"upkeep"')),
  };
}

function readClaude(fields: Record<string, unknown>): PortConfig["claude"] {
  const unknown = Object.keys(fields).find((name) => name !== "connectors");
  if (unknown) usageError.fail(`Unknown setting "${unknown}" in "claude".`);
  const { connectors = false } = fields;
  if (typeof connectors !== "boolean") {
    return usageError.fail('The Claude setting "connectors" must be true or false.');
  }
  return { connectors };
}

function readUpkeep(fields: Record<string, unknown>): PortConfig["upkeep"] {
  const unknown = Object.keys(fields).find((name) => !["dailyLimitTokens", "model"].includes(name));
  if (unknown) usageError.fail(`Unknown setting "${unknown}" in "upkeep".`);
  const { dailyLimitTokens = MEMORY_WORK_DAILY_LIMIT, model = null } = fields;
  if (!isMemoryWorkLimit(dailyLimitTokens)) {
    return usageError.fail(
      `"dailyLimitTokens" must be one of ${MEMORY_WORK_DAILY_LIMITS.join(", ")}, as in the app.`,
    );
  }
  if (model === null) return { dailyLimitTokens, model };
  if (!isAgentModel(model)) return usageError.fail('Bastion does not know the "upkeep" model.');
  if (!UPKEEP_MODEL_PROVIDERS.includes(providerOfModel(model))) {
    usageError.fail(
      `The "upkeep" model can be chosen for ${UPKEEP_MODEL_PROVIDERS.join(" and ")} only.`,
    );
  }
  return { dailyLimitTokens, model };
}

function asObject(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    usageError.fail(`${name} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function flatten(value: Record<string, unknown>, prefix = ""): PortConfig["codex"] {
  const flat: PortConfig["codex"] = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(key)) {
      usageError.fail(`Codex setting "${key}" is not a plain name.`);
    }
    const name = `${prefix}${key}`;
    if (typeof entry === "object" && entry !== null && !Array.isArray(entry)) {
      Object.assign(flat, flatten(entry as Record<string, unknown>, `${name}.`));
    } else if (entry === null) usageError.fail(`Codex setting "${name}" has no value.`);
    else flat[name] = entry as string | number | boolean | unknown[];
  }
  return flat;
}

/** The path with its links followed, also when its last parts do not exist yet. */
function realPath(path: string): string {
  let existing = path;
  const missing: string[] = [];
  while (!existsSync(existing) && dirname(existing) !== existing) {
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  return join(realpathSync.native(existing), ...missing);
}

function isInside(path: string, folder: string): boolean {
  const fold = (value: string) =>
    // These systems do not tell a path by the case of its letters.
    process.platform === "darwin" || process.platform === "win32" ? value.toLowerCase() : value;
  const between = relative(fold(realPath(folder)), fold(realPath(path)));
  return (
    between === "" ||
    (between !== ".." && !between.startsWith(`..${sep}`) && !/^[A-Za-z]:/.test(between))
  );
}

/** Where the app keeps a person's conversations and files on this system. */
export function realProfilePaths(home: string = homedir()): string[] {
  const appData =
    process.platform === "darwin"
      ? join(home, "Library", "Application Support")
      : process.platform === "win32"
        ? process.env.APPDATA?.trim() || join(home, "AppData", "Roaming")
        : process.env.XDG_CONFIG_HOME?.trim() || join(home, ".config");
  const chosen = process.env.OPENBOT_USER_DATA_DIR?.trim();
  return [
    join(appData, USER_DATA_FOLDER),
    join(appData, DEVELOPMENT_USER_DATA_FOLDER),
    ...(chosen ? [resolve(chosen)] : []),
    join(home, "OpenBot"),
  ];
}

/** Refuses a folder the port would write in that belongs to the person's own Bastion. */
export function refuseRealProfile(path: string): void {
  if (realProfilePaths().some((profile) => isInside(path, profile))) {
    usageError.fail("That path is inside the real Bastion profile. The port never writes there.");
  }
}

function refuseTracePath(path: string, repository: string): void {
  refuseRealProfile(path);
  if (isInside(path, repository) && !isInside(path, join(repository, "out"))) {
    usageError.fail("A trace may hold private text: write it outside the repository, or in out/.");
  }
  if (existsSync(path)) usageError.fail("The trace file already exists. Choose another name.");
}
