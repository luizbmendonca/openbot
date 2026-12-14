import type {
  AgentProviderCapabilities,
  AgentProviderState,
  AgentProviderStatus,
  AgentStatus,
} from "../../shared/ipc";

/** What a provider can do, in a few words. */
export function capabilitySummary(capabilities: AgentProviderCapabilities): string {
  return [
    capabilities.workspaceTools ? "Files & commands" : null,
    capabilities.bastionTools ? "Bastion tools" : null,
    capabilities.askUser ? "Asks you" : null,
    capabilities.usage === "reported" ? "Usage reported" : "Usage not reported",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The account that authorized a provider: GitHub accounts are a login, not an email. */
export function providerAccountLabel(status: AgentProviderStatus | undefined): string | null {
  if (status?.account && status.account !== status.email) return `Authorized by ${status.account}`;
  return status?.email ?? null;
}

/** The state of a provider the status does not list yet: checking while the agent starts. */
export function fallbackProviderState(status: AgentStatus): AgentProviderState {
  return status.phase === "starting" || status.phase === "restarting" ? "checking" : "error";
}
