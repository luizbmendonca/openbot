import type { AgentProviderState } from "../../../shared/ipc";
import { BETA_PROVIDER_NOTE } from "../../../shared/providers";

/** The Beta label of a provider not yet tested with a real account. */
export function BetaBadge() {
  return (
    <small class="provider-beta-badge" title={BETA_PROVIDER_NOTE}>
      Beta
    </small>
  );
}

/** A provider state in a few words. */
export function providerStatusLabel(state: AgentProviderState): string {
  if (state === "available") return "Available";
  if (state === "sign-in-required") return "Sign in required";
  if (state === "not-installed") return "Not installed";
  if (state === "outdated") return "Update required";
  if (state === "error") return "Unavailable";
  if (state === "not-started") return "Connects when chosen";
  return "Checking";
}
