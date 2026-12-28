import { providerLabel } from "../../src/shared/providers";
import { PortClock, scriptTime } from "./clock";
import type { PortOptions } from "./options";
import { FAKE_PROVIDERS } from "./providers";
import { type FakeStep, PortUsageError, type ProviderId, type ScriptEvent } from "./script";

/*
 * What can be known of a run from its script alone, found before the first provider call: a mistake
 * in line 300 must not cost 299 turns.
 */

/** The instant a script's date stands for; a date that is none is a mistake in that line. */
export function timeOf(value: string | number, line: number, zone: string): number {
  const at = scriptTime(value, zone);
  if (at === null) mistake(line, "not a date this port can read.");
  return at as number;
}

function mistake(line: number, message: string): never {
  throw new PortUsageError(`script, line ${line}: ${message}`);
}

/** Why this provider cannot be kept from compacting, or null when it can. */
export function cannotKeepWhole(provider: ProviderId): string | null {
  return provider === "codex"
    ? null
    : `${providerLabel(provider)} compacts by itself and Bastion cannot stop it, so nothing here would be a full context.`;
}

/** Codex takes a request to compact; Claude Code takes `/compact` as a message. */
export function canCompact(provider: ProviderId): boolean {
  return provider === "codex" || provider === "claude";
}

/** Why a run cannot move to this provider, or null when it can. */
export function unsupportedSwitch(
  { fake, arm }: Pick<PortOptions, "fake" | "arm">,
  provider: ProviderId,
): string | null {
  if (fake && !FAKE_PROVIDERS.includes(provider)) {
    return `There is no fake for ${providerLabel(provider)}.`;
  }
  return arm === "contexto-cheio" ? cannotKeepWhole(provider) : null;
}

/** Whether the fake is told to use the provider's own shell. */
const usesShell = (fake: FakeStep | undefined): boolean =>
  Boolean(fake?.calls?.some((call) => "output" in call));

/** Plays the script's clock and sessions with nothing behind them, and refuses what cannot work. */
export function checkScenario(
  events: readonly ScriptEvent[],
  options: Pick<PortOptions, "fake" | "arm" | "provider" | "timeZone">,
): void {
  // Stands still between events: the run's own clock is never behind this one.
  const startedAt = Date.now();
  const clock = new PortClock(() => startedAt);
  let { provider } = options;
  /** Providers with a session of the agent, and those with none since a kill. */
  const open = new Set<ProviderId>();
  const lost = new Set<ProviderId>();
  let talked = false;
  let upgraded = false;

  for (const event of events) {
    const { line } = event;
    switch (event.event) {
      case "tool":
      case "later":
      // Leaves no trace: the clock can still be set to a past time after it.
      case "recall":
        continue;
      case "clock":
        if (event.set === null) clock.advance(event.advance ?? 0);
        else if (!clock.set(timeOf(event.set, line, options.timeZone))) {
          mistake(line, "the clock never goes back, and the scenario is already past that time.");
        }
        continue;
      case "seed":
        for (const seeded of event.events) {
          const at = timeOf(seeded.at, line, options.timeZone);
          if (at > clock.now()) {
            mistake(line, "a seeded event is later than the scenario's time at that line.");
          }
          clock.use(at);
        }
        continue;
      case "turn":
      case "action":
        if (options.fake && provider !== "codex" && usesShell(event.fake)) {
          mistake(line, 'only the fake Codex has a shell: a call with "output" needs it.');
        }
        talked = true;
        open.add(provider);
        lost.delete(provider);
        break;
      case "compact":
        // The others are never asked to compact: that is told as unsupported when it runs.
        if (canCompact(provider) && !open.has(provider)) {
          mistake(line, "there is no session to compact here: put a turn first.");
        }
        break;
      case "probe":
        if (provider === "codex" && lost.has(provider)) {
          mistake(line, "there is no session to copy since the kill: put a turn first.");
        }
        break;
      case "kill":
        open.delete(provider);
        lost.add(provider);
        break;
      case "switch":
        if (!unsupportedSwitch(options, event.provider)) provider = event.provider;
        break;
      case "upgrade":
        if (upgraded) mistake(line, "a script has one upgrade at most.");
        if (!talked)
          mistake(line, "an upgrade is of an agent that has a session: put a turn first.");
        upgraded = true;
        break;
      default:
        break;
    }
    clock.use();
  }
}
