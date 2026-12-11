import { access } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// The packaged app creates these files inside the requested profile before loading its UI.
export async function waitForPackageProfile(profile: string, signal: AbortSignal) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    try {
      await Promise.all(
        ["bots.json", "research.sqlite"].map((name) => access(join(profile, name))),
      );
      return;
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    await delay(125, undefined, { signal });
  }
  throw new Error("The desktop did not initialize the requested test profile.");
}
