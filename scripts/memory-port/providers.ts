import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentServiceOptions } from "../../src/backend/agent-service";
import { CodexAppServerClient } from "../../src/backend/app-server-client";
import { CodexCliError, type CodexCliInfo, resolveCodexCli } from "../../src/backend/cli";
import { createFakeCodex } from "../../src/backend/testing/codex-fake";
import { memoryProvider } from "../../src/backend/testing/memory-providers";
import { AGENT_PROVIDER_IDS } from "../../src/shared/providers";
import type { PortConfig } from "./options";
import { type FakeStep, PortUsageError, type ProviderId } from "./script";

export interface PortProviders {
  runtimes: NonNullable<AgentServiceOptions["providers"]>;
  /** The providers a fake stands for; null when they are the real ones. */
  fakes: ProviderId[] | null;
  /** What the fakes do in the next turn; does nothing with real providers. */
  play: (step: FakeStep | undefined) => Promise<void>;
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
  if (used.has("codex")) {
    runtimes.codex = codexWith(config.codex, root, async () => ({
      executable,
      version: "fake",
    }));
  }
  if (used.has("claude")) runtimes.claude = claude.options.providers?.claude;
  return {
    runtimes,
    fakes: FAKE_PROVIDERS.filter((provider) => used.has(provider)),
    async play(step) {
      const { calls, answer = "Ok." } = step ?? {};
      // Whatever the turn's text is, this is what happens in it.
      await writeFile(
        script,
        JSON.stringify([
          {
            when: "",
            answer,
            calls: calls?.map((call) => ({ namespace: "bastion_memory", ...call })),
          },
        ]),
      );
      await claude.script({ when: "", answer, calls });
    },
    release() {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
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
