import type { DirectAddSnapshot } from "../../shared/ipc";
import type { SecretVault } from "../secret-vault";
import type { DirectConnectionsDeps } from "./connections-service";
import { DirectClientPool } from "./direct-client";
import { DirectSecretStore } from "./direct-secrets";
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
    // A renewed sign-in replaces the saved one, unless the connection was removed meanwhile.
    saveSecret: async (id, secret) => {
      if (await secrets.get(id)) await secrets.put(id, secret);
    },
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
