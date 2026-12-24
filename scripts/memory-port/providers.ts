import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentClient } from "../../src/backend/agent-client";
import type { AgentServiceOptions } from "../../src/backend/agent-service";
import { CodexAppServerClient } from "../../src/backend/app-server-client";
import { CodexCliError, type CodexCliInfo, resolveCodexCli } from "../../src/backend/cli";
import { BASTION_MEMORY_NAMESPACE } from "../../src/backend/memory/memory-tools";
import {
  type AppServerNotification,
  getRecord,
  getString,
  type ThreadResponse,
  type TurnResponse,
} from "../../src/backend/protocol";
import { createFakeCodex } from "../../src/backend/testing/codex-fake";
import { lateMemoryNamespace, memoryProvider } from "../../src/backend/testing/memory-providers";
import { AGENT_PROVIDER_IDS } from "../../src/shared/providers";
import type { PortConfig } from "./options";
import { type FakeStep, PortUsageError, type ProviderId } from "./script";

export interface PortProviders {
  runtimes: NonNullable<AgentServiceOptions["providers"]>;
  /** The providers a fake stands for; null when they are the real ones. */
  fakes: ProviderId[] | null;
  /**
   * What the fakes do in the next turn; does nothing with real providers. `late`: the session was
   * started without the memory tools, so Codex names them otherwise.
   */
  play: (step: FakeStep | undefined, late?: boolean) => Promise<void>;
  /** Puts the environment back as it was. */
  release: () => void;
}

/** The providers there is a fake for: `--fake` never starts another. */
export const FAKE_PROVIDERS: readonly ProviderId[] = ["codex", "claude"];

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
): Promise<PortProviders> {
  const runtimes: PortProviders["runtimes"] = {};
  for (const provider of AGENT_PROVIDER_IDS) if (!used.has(provider)) runtimes[provider] = unused;
  if (!fake) {
    if (used.has("codex")) runtimes.codex = codexWith(config.codex, root);
    return { runtimes, fakes: null, play: async () => {}, release: () => {} };
  }

  const folder = join(root, "fakes");
  await mkdir(folder, { recursive: true });
  const script = join(folder, "codex-script.json");
  const variables: Record<string, string> = {
    OPENBOT_FAKE_CODEX_LOG: join(folder, "codex.jsonl"),
    OPENBOT_FAKE_TURN_SCRIPT: script,
    OPENBOT_FAKE_TOKEN_USAGE: "1",
  };
  const before = Object.keys(variables).map((name) => [name, process.env[name]] as const);
  Object.assign(process.env, variables);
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
    const codex = codexWith(config.codex, root, async () => ({ executable, version: "fake" }));
    runtimes.codex = {
      ...codex,
      createClient: (...given) => failing(codex.createClient(...given), takeFailure),
    };
  }
  const claudeRuntime = claude.options.providers?.claude;
  if (used.has("claude") && claudeRuntime) {
    runtimes.claude = {
      ...claudeRuntime,
      createClient: (...given) => failing(claudeRuntime.createClient(...given), takeFailure),
    };
  }
  return {
    runtimes,
    fakes: FAKE_PROVIDERS.filter((provider) => used.has(provider)),
    async play(step, late = false) {
      const { calls, answer = "Ok.", fail } = step ?? {};
      failure = fail ?? null;
      // A turn that is to fail is held until it is made to.
      const hold = step?.hold === true || fail !== undefined;
      const memory = late ? lateMemoryNamespace("codex") : BASTION_MEMORY_NAMESPACE;
      // Whatever the turn's text is, this is what happens in it.
      await writeFile(
        script,
        JSON.stringify([
          {
            when: "",
            answer,
            hold,
            calls: calls?.map((call) => ({
              ...call,
              namespace:
                (call.namespace ?? BASTION_MEMORY_NAMESPACE) === BASTION_MEMORY_NAMESPACE
                  ? memory
                  : call.namespace,
            })),
          },
        ]),
      );
      await claude.script({ when: "", answer, calls, hold });
    },
    release() {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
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

/** The person's Codex, started with these settings over the person's own. */
function codexWith(
  settings: PortConfig["codex"],
  root: string,
  resolveCli: () => Promise<CodexCliInfo> = resolveCodexCli,
): NonNullable<PortProviders["runtimes"]["codex"]> {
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
}
