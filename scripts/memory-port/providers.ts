import { randomUUID } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentClient } from "../../src/backend/agent-client";
import type { AgentServiceOptions } from "../../src/backend/agent-service";
import type { OneShotRequest } from "../../src/backend/agent-setup-drafter";
import { CodexAppServerClient } from "../../src/backend/app-server-client";
import { ClaudeAgentClient } from "../../src/backend/claude-client";
import {
  type ClaudeCliInfo,
  CodexCliError,
  type CodexCliInfo,
  resolveClaudeCli,
  resolveCodexCli,
} from "../../src/backend/cli";
import type { MemoryWorkModel } from "../../src/backend/memory/consolidator";
import { BASTION_MEMORY_NAMESPACE } from "../../src/backend/memory/memory-tools";
import { BASTION_NOTEBOOK_NAMESPACE } from "../../src/backend/memory/notebook-tools";
import {
  type AppServerNotification,
  getRecord,
  getString,
  type ThreadResponse,
  type TurnResponse,
} from "../../src/backend/protocol";
import { createFakeCodex } from "../../src/backend/testing/codex-fake";
import {
  lateMemoryNamespace,
  memoryProvider,
  type ScriptedTurn,
} from "../../src/backend/testing/memory-providers";
import { AGENT_PROVIDER_IDS } from "../../src/shared/providers";
import type { PortConfig } from "./options";
import { type FakeStep, type FakeWork, PortUsageError, type ProviderId } from "./script";
import { isMemoryWork } from "./traffic";

export interface PortProviders {
  runtimes: NonNullable<AgentServiceOptions["providers"]>;
  /** The providers a fake stands for; null when they are the real ones. */
  fakes: ProviderId[] | null;
  /**
   * What the fakes do in the next turn; does nothing with real providers. `late`: the session was
   * started without Bastion's memory tools, so Codex names them otherwise. `told`: Bastion gives
   * the agent a text after a compaction in the turn, and Codex is to go on once it has it.
   */
  play: (step: FakeStep | undefined, late?: boolean, told?: boolean) => Promise<void>;
  /** The next turn is Claude Code's own `/compact`: the fake says that it compacted. */
  playCompact: () => Promise<void>;
  /** What the fakes answer memory upkeep from now on: no operations, no labels when it is absent. */
  playWork: (work: PlayedWork | undefined) => Promise<void>;
  /** Puts the environment back as it was. */
  release: () => void;
}

/** The answers of the small model as it gives them: to a request for notes, and to one for labels. */
export interface PlayedWork extends Omit<FakeWork, "answer"> {
  answer?: string;
  labels?: string;
}

type ScriptedStep = NonNullable<ScriptedTurn["calls"]>[number];

/** The providers there is a fake for: `--fake` never starts another. */
export const FAKE_PROVIDERS: readonly ProviderId[] = ["codex", "claude"];

/** A Codex that memory upkeep can ask. */
const FAKE_CODEX_VERSION = "0.180.0";

/** How many times in a turn Bastion tells Codex of a compaction: MID_TURN_STEERS in the service. */
const CODEX_MID_TURN_TEXTS = 3;

/** A provider the script does not use: nothing of it is looked for or started. */
const unused = {
  resolveCli: async () => {
    throw new CodexCliError("The test script does not use this provider.", "missing");
  },
  createClient: () => {
    throw new Error("The test script does not use this provider.");
  },
};

/** The providers of a run: the ones it uses, real or fake, and nothing in place of the others. */
export async function portProviders(
  used: ReadonlySet<ProviderId>,
  root: string,
  config: PortConfig,
  fake: boolean,
  /** What memory upkeep is to use instead of Bastion's choice; null leaves it. */
  workModel: (provider: ProviderId) => MemoryWorkModel | null = () => null,
): Promise<PortProviders> {
  const runtimes: PortProviders["runtimes"] = {};
  for (const provider of AGENT_PROVIDER_IDS) if (!used.has(provider)) runtimes[provider] = unused;
  const working = <Client extends AgentClient>(client: Client) =>
    withWorkModel(client, () => workModel(client.provider));
  if (!fake) {
    if (used.has("codex")) {
      const codex = codexWith(config.codex, root);
      runtimes.codex = {
        ...codex,
        createClient: (...given) => working(codex.createClient(...given)),
      };
    }
    if (used.has("claude")) {
      // Bastion's own runtime for it.
      runtimes.claude = {
        resolveCli: resolveClaudeCli,
        createClient: (cli) => working(new ClaudeAgentClient(cli as ClaudeCliInfo)),
      };
    }
    const nothing = async () => {};
    const putBack = setVariables(used.has("claude") ? claudeVariables(config.claude) : {});
    return {
      runtimes,
      fakes: null,
      play: nothing,
      playCompact: nothing,
      playWork: nothing,
      release: putBack,
    };
  }

  const folder = join(root, "fakes");
  await mkdir(folder, { recursive: true });
  const script = join(folder, "codex-script.json");
  const putBackFakes = setVariables({
    OPENBOT_FAKE_CODEX_VERSION: FAKE_CODEX_VERSION,
    OPENBOT_FAKE_CODEX_LOG: join(folder, "codex.jsonl"),
    OPENBOT_FAKE_TURN_SCRIPT: script,
    OPENBOT_FAKE_TOKEN_USAGE: "1",
  });
  await writeFile(script, "[]");
  const executable = await createFakeCodex(folder);
  const claude = await memoryProvider("claude", folder);
  let failure: string | null = null;
  const takeFailure = () => {
    const taken = failure;
    failure = null;
    return taken;
  };
  if (used.has("codex")) {
    const codex = codexWith(config.codex, root, async () => ({
      executable,
      version: FAKE_CODEX_VERSION,
    }));
    runtimes.codex = {
      ...codex,
      createClient: (...given) => failing(working(codex.createClient(...given)), takeFailure),
    };
  }
  const claudeRuntime = claude.options.providers?.claude;
  if (used.has("claude") && claudeRuntime) {
    runtimes.claude = {
      ...claudeRuntime,
      createClient: (...given) =>
        failing(working(claudeRuntime.createClient(...given)), takeFailure),
    };
  }
  // The fake reads none of these. They are set all the same: a run with it then goes the way of a
  // real one, and what its trace says of them is true.
  const putBackClaude = setVariables(used.has("claude") ? claudeVariables(config.claude) : {});
  return {
    runtimes,
    fakes: FAKE_PROVIDERS.filter((provider) => used.has(provider)),
    async play(step, late = false, told = false) {
      const { calls = [], answer = "Ok.", fail } = step ?? {};
      failure = fail ?? null;
      // A turn that is to fail is held until it is made to.
      const hold = step?.hold === true || fail !== undefined;
      const named = (namespace: string = BASTION_MEMORY_NAMESPACE) =>
        late && [BASTION_MEMORY_NAMESPACE, BASTION_NOTEBOOK_NAMESPACE].includes(namespace)
          ? lateMemoryNamespace("codex", namespace)
          : namespace;
      let compactions = 0;
      const codexCalls = calls.flatMap((call): ScriptedStep[] => {
        if (!("compacts" in call)) return [{ ...call, namespace: named(call.namespace) }];
        compactions += 1;
        const item = { type: "contextCompaction", id: randomUUID() };
        return [
          { told: { method: "item/completed", item } },
          ...(told && compactions <= CODEX_MID_TURN_TEXTS ? [{ steered: compactions }] : []),
        ];
      });
      // Whatever the turn's text is, this is what happens in it.
      await writeFile(script, JSON.stringify([{ when: "", answer, hold, calls: codexCalls }]));
      const claudeCalls = calls.flatMap((call): ScriptedStep[] =>
        "compacts" in call ? claude.compaction(randomUUID()) : [call],
      );
      await claude.script({ when: "", answer, calls: claudeCalls, hold });
    },
    async playCompact() {
      failure = null;
      // In the words of Bastion's Claude adapter: see #emitCompaction in claude-client.ts.
      const told = {
        type: "contextCompaction",
        id: randomUUID(),
        usedTokens: 40_000,
        postTokens: 4_000,
        trigger: "manual",
      };
      await claude.script({ when: "", answer: "Compacted.", calls: [{ told }] });
    },
    async playWork(work) {
      failure = null;
      const { answer, labels: labelled, usage, fail } = work ?? {};
      // What else is told holds for both.
      const labels = labelled === undefined ? undefined : { answer: labelled };
      const totalTokens = usage && { totalTokens: usage.inputTokens + usage.outputTokens };
      const told = { answer, fails: fail === true };
      await writeFile(
        `${script}.work`,
        JSON.stringify({
          ...told,
          ...(usage ? { usage: { ...usage, ...totalTokens } } : {}),
          labels,
        }),
      );
      await claude.work({ ...told, usage, labels });
    },
    release() {
      putBackClaude();
      putBackFakes();
    },
  };
}

/** Sets variables of this process, which the programs it starts get; returns what undoes it. */
function setVariables(variables: Record<string, string>): () => void {
  const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
  return () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

/**
 * Makes a turn of a fake end as a real provider's does when it refuses the request: the fake is
 * told to stop, and what it says of that is told as a failure with the provider's own message.
 * As a real Codex does, the usage of the request before it is told again first.
 */
function failing<Client extends AgentClient>(client: Client, take: () => string | null): Client {
  const emitter = client as Client & { emit(event: string, ...told: unknown[]): boolean };
  const failures = new Map<string, string>();
  const usages = new Map<string, unknown>();
  const emit = emitter.emit.bind(emitter);
  emitter.emit = (event, ...told) => {
    const { method, params } = (event === "notification" ? told[0] : {}) as AppServerNotification;
    const threadId = getString(params, "threadId") ?? "";
    if (method === "thread/tokenUsage/updated") {
      usages.set(threadId, getRecord(params, "tokenUsage"));
    }
    const turnId = getString(getRecord(params, "turn"), "id") ?? "";
    const message = method === "turn/completed" ? failures.get(turnId) : undefined;
    if (message === undefined) return emit(event, ...told);
    failures.delete(turnId);
    const tell = (name: string, fields: object) =>
      emit("notification", { method: name, params: { threadId, ...fields } });
    const tokenUsage = usages.get(threadId);
    if (tokenUsage) tell("thread/tokenUsage/updated", { turnId, tokenUsage });
    tell("error", { turnId, willRetry: false, error: { message } });
    return tell("turn/completed", { turn: { id: turnId, status: "failed", error: { message } } });
  };
  const request = client.request.bind(client);
  client.request = async <T>(method: string, params: unknown, timeoutMs?: number) => {
    const message = method === "turn/start" ? take() : null;
    const result = await request<T>(method, params, timeoutMs);
    const threadId = getString(params, "threadId") ?? "";
    if (method === "thread/fork") {
      usages.set((result as ThreadResponse).thread.id, usages.get(threadId));
    }
    if (message !== null) {
      const turnId = (result as TurnResponse).turn.id;
      failures.set(turnId, message);
      void request("turn/interrupt", { threadId, turnId }).catch(() => undefined);
    }
    return result;
  };
  return client;
}

/**
 * Makes the requests of memory upkeep, and nothing else, use the model `pick` gives. The service
 * has no option for it, so it is changed on the way to the provider: Codex gets such a request as
 * a thread of its own, the other adapters as one call.
 */
function withWorkModel<Client extends AgentClient>(
  client: Client,
  pick: () => MemoryWorkModel | null,
): Client {
  const threads = new Map<string, MemoryWorkModel>();
  const request = client.request.bind(client);
  client.request = async <T>(method: string, params: unknown, timeoutMs?: number) => {
    const instructions = getString(params, "developerInstructions");
    const chosen = method === "thread/start" && isMemoryWork(instructions) ? pick() : null;
    if (chosen) {
      const asked = { ...(params as object), model: chosen.model };
      const started = await request<T>(method, asked, timeoutMs);
      threads.set((started as ThreadResponse).thread.id, chosen);
      return started;
    }
    const known = method === "turn/start" && threads.get(getString(params, "threadId") ?? "");
    if (!known) return request<T>(method, params, timeoutMs);
    // Its own lowest effort, or none: the one asked for was the other model's.
    return request<T>(
      method,
      { ...(params as object), model: known.model, effort: known.effort },
      timeoutMs,
    );
  };
  const oneShots = client as { generateOnce?: (request: OneShotRequest) => Promise<string> };
  const generate = oneShots.generateOnce?.bind(client);
  if (generate) {
    oneShots.generateOnce = (asked) => {
      const chosen = isMemoryWork(asked.system) ? pick() : null;
      return generate(chosen ? { ...asked, model: chosen.model, effort: chosen.effort } : asked);
    };
  }
  return client;
}

/**
 * What a run has off unless its `--config` says otherwise: the tools of the person's own account,
 * and the memory Codex keeps of them. Each with its older name, which Codex still reads: one in the
 * person's own file wins over the newer name given here, with real 0.144.1, 0.177.4 and 0.180.0.
 */
const OFF_BY_DEFAULT = {
  "features.apps": "features.connectors",
  "features.memories": "features.memory_tool",
} as const;

/**
 * The same for Claude: the connectors of the person's claude.ai account. Claude Code reads this
 * variable, and Bastion's client gives it a copy of this process's environment for each session.
 */
function claudeVariables(given: PortConfig["claude"]): Record<string, string> {
  return given.connectors ? {} : { ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
}

/** What the trace says of it. */
export function claudeSettings(given: PortConfig["claude"]): {
  connectors: "off" | "as the person has them";
} {
  return { connectors: given.connectors ? "as the person has them" : "off" };
}

/** The settings Codex is started with. None are added where they cannot be given: on Windows. */
export function codexSettings(
  given: PortConfig["codex"],
  platform = process.platform,
): PortConfig["codex"] {
  if (platform === "win32") return given;
  const settings = { ...given };
  for (const [name, older] of Object.entries(OFF_BY_DEFAULT)) {
    settings[name] = given[name] ?? given[older] ?? false;
    delete settings[older];
  }
  return settings;
}

/** The person's Codex, started with these settings over the person's own. */
function codexWith(
  given: PortConfig["codex"],
  root: string,
  resolveCli: () => Promise<CodexCliInfo> = resolveCodexCli,
): NonNullable<PortProviders["runtimes"]["codex"]> {
  const settings = codexSettings(given);
  // Under the older name as well: one in the person's own file would win.
  for (const [name, older] of Object.entries(OFF_BY_DEFAULT)) {
    if (settings[name] !== undefined) settings[older] = settings[name];
  }
  const overrides = Object.entries(settings).flatMap(([name, value]) => [
    "-c",
    `${name}=${JSON.stringify(value)}`,
  ]);
  return {
    resolveCli: async () => {
      const cli = await resolveCli();
      if (!overrides.length) return cli;
      // Bastion's client takes a program and no arguments: this one adds them.
      const wrapper = join(root, "codex-with-settings");
      const command = ["exec", ...[cli.executable, ...overrides].map(shellQuoted), '"$@"'];
      await writeFile(wrapper, `#!/bin/sh\n${command.join(" ")}\n`);
      await chmod(wrapper, 0o700);
      return { ...cli, executable: wrapper };
    },
    createClient: (cli, timeoutMs) => new CodexAppServerClient(cli.executable, timeoutMs),
  };
}

function shellQuoted(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** Settings for Codex need a shell script, which Windows cannot run as a program. */
export function checkSettings(config: PortConfig, platform = process.platform): void {
  if (platform === "win32" && Object.keys(config.codex).length) {
    throw new PortUsageError('"codex" settings are not supported on Windows.');
  }
  for (const name of Object.entries(OFF_BY_DEFAULT).flat()) {
    const wrong = Object.entries(config.codex).some(
      ([key, value]) => key.startsWith(`${name}.`) || (key === name && typeof value !== "boolean"),
    );
    if (wrong) throw new PortUsageError(`The Codex setting "${name}" must be true or false.`);
  }
}
