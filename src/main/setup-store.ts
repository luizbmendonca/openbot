import { readFile, writeFile } from "node:fs/promises";
import type { AgentProviderId, AppSetupState } from "../shared/ipc";
import { isAgentProviderId } from "../shared/providers";
import { isNewerStateVersion } from "../shared/state-version";

/** Highest setup file version this build reads and writes; listed in profile-compat.ts. */
export const SETUP_STATE_VERSION = 2;

interface StoredSetup {
  version: typeof SETUP_STATE_VERSION;
  preferredProvider: AgentProviderId;
  completedAt: string;
}

const EMPTY_SETUP: AppSetupState = { completed: false, preferredProvider: null };

export async function readSetupState(path: string): Promise<AppSetupState> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<StoredSetup>;
    if (
      parsed.version !== SETUP_STATE_VERSION ||
      !isAgentProviderId(parsed.preferredProvider) ||
      typeof parsed.completedAt !== "string"
    ) {
      return { ...EMPTY_SETUP };
    }
    return { completed: true, preferredProvider: parsed.preferredProvider };
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return { ...EMPTY_SETUP };
    throw error;
  }
}

export async function writeSetupState(
  path: string,
  preferredProvider: AgentProviderId,
): Promise<AppSetupState> {
  // A setup file from a newer Bastion reads as incomplete here; never replace it.
  if (await isFromNewerVersion(path)) {
    throw new Error("Setup was saved by a newer Bastion version; refusing to overwrite it.");
  }
  const stored: StoredSetup = {
    version: SETUP_STATE_VERSION,
    preferredProvider,
    completedAt: new Date().toISOString(),
  };
  await writeFile(path, `${JSON.stringify(stored)}\n`, { encoding: "utf8", mode: 0o600 });
  return { completed: true, preferredProvider };
}

async function isFromNewerVersion(path: string): Promise<boolean> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      isNewerStateVersion(Reflect.get(parsed, "version"), SETUP_STATE_VERSION)
    );
  } catch (error) {
    if (isMissing(error) || error instanceof SyntaxError) return false;
    throw error;
  }
}

function isMissing(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}
