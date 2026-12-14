import type { DirectAddSnapshot } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { DirectConnectionsDeps } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { type DirectSecret, DirectSecretStore } from "./direct-secrets";
import type { FetchFn } from "./direct-url";

/** What the app gives AgentService for MCP servers configured directly in Bastion. */
export interface DirectConnectionsOptions {
  /** Encrypts their keys and tokens at rest (the OS vault in the app). */
  vault: SecretVault;
  /** basic/none vaults only for local end-to-end runs (see vaultAllowsSecrets). */
  allowBasicSecret: boolean;
  /** Opens a sign-in page in the default browser (browser sign-in). */
  openExternal?: (url: string) => Promise<void>;
  /** The fetch for direct servers; the app passes Electron's net.fetch so proxies apply. */
  fetch?: FetchFn;
  /** Bastion's version, sent to servers as the MCP client version. */
  version?: string;
}

/** Builds the direct-connection dependencies of ConnectionsService; null without options. */
export function directConnectionsDeps(
  userDataPath: string,
  options: DirectConnectionsOptions | undefined,
  onFlowChanged: (flow: DirectAddSnapshot | null) => void,
): DirectConnectionsDeps | null {
  if (!options) return null;
  const secrets = new DirectSecretStore(userDataPath, options.vault, options.allowBasicSecret);
  const pool = new DirectClientPool({
    secretFor: (id) => secrets.get(id),
    fetch: options.fetch,
    version: options.version,
    saveSecret: (id, secret, previous) => saveRenewedSecret(secrets, id, secret, previous),
  });
  return {
    pool,
    secrets,
    fetch: options.fetch,
    openExternal: options.openExternal,
    loginOptions: options.version ? { version: options.version } : undefined,
    onFlowChanged,
  };
}

/**
 * Keeps a renewed sign-in only while the vault still holds the sign-in that was renewed: never
 * after a remove, and never over an access a reconnect saved meanwhile.
 */
export async function saveRenewedSecret(
  secrets: DirectSecretStore,
  id: string,
  secret: DirectSecret,
  previous: DirectSecret,
): Promise<void> {
  const stored = await secrets.get(id);
  if (stored?.kind !== "oauth" || previous.kind !== "oauth") return;
  if (
    stored.tokens.access_token !== previous.tokens.access_token ||
    stored.tokens.refresh_token !== previous.tokens.refresh_token
  ) {
    return;
  }
  await secrets.put(id, secret);
}
