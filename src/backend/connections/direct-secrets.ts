import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { VaultKind } from "../../shared/email";
import { isRecord } from "../protocol";
import { type SecretVault, vaultAllowsSecrets } from "../secret-vault";

export const CONNECTION_SECRETS_FILE = "connection-secrets.json";
export const CONNECTION_SECRETS_VERSION = 1;

/** The access a direct connection needs. Only ever held in main, encrypted at rest. */
export type DirectSecret =
  | { kind: "key"; header: string; value: string }
  | {
      kind: "oauth";
      client: Record<string, unknown>;
      tokens: Record<string, unknown>;
      expiresAt: number | null;
      authorizationServer: string;
      resource: string;
      /** The authorization server's metadata, so a renewal needs no new discovery. */
      metadata?: Record<string, unknown>;
    }
  | { kind: "env"; values: Record<string, string> }
  /** Header values by name; kept under headersSecretId(id). */
  | { kind: "headers"; values: Record<string, string> }
  /** An address whose path carries a credential; kept under addressSecretId(id). */
  | { kind: "url"; url: string };

/** The vault entry that holds a connection's header values (see DirectReference.headers). */
export function headersSecretId(id: string): string {
  return `${id}#headers`;
}

/** The vault entry that holds a connection's secret address (see DirectReference.secretAddress). */
export function addressSecretId(id: string): string {
  return `${id}#address`;
}

interface StoredEntry {
  vaultKind: VaultKind;
  cipher: string;
}

interface StoredSecrets {
  version: typeof CONNECTION_SECRETS_VERSION;
  entries: Record<string, StoredEntry>;
}

/** Why a secret cannot be stored with this kind of vault, for the person. */
export function secretStorageRefusal(kind: VaultKind): string {
  return kind === "none"
    ? "This computer offers no secure storage for the key, so Bastion won't save it."
    : "Only unencrypted storage is available for the key on this computer, so Bastion won't save it.";
}

/**
 * Direct connections' access (keys, sign-in tokens, environment values) in
 * userData/connection-secrets.json, each entry encrypted with the OS vault and keyed by connection
 * id. connections.json never holds any of it. The file is not part of profile backups.
 */
export class DirectSecretStore {
  readonly #path: string;
  readonly #vault: SecretVault;
  readonly #allowBasic: boolean;
  #entries: Record<string, StoredEntry> | null = null;
  #writeQueue: Promise<void> = Promise.resolve();

  constructor(userDataPath: string, vault: SecretVault, allowBasic: boolean) {
    this.#path = join(userDataPath, CONNECTION_SECRETS_FILE);
    this.#vault = vault;
    this.#allowBasic = allowBasic;
  }

  get path(): string {
    return this.#path;
  }

  /** Whether this computer's vault may hold a secret (see vaultAllowsSecrets). */
  canStore(): boolean {
    return vaultAllowsSecrets(this.#vault.kind(), this.#allowBasic);
  }

  /** Why storing is refused; null when it is allowed. */
  refusal(): string | null {
    return this.canStore() ? null : secretStorageRefusal(this.#vault.kind());
  }

  async get(id: string): Promise<DirectSecret | null> {
    const entry = (await this.#load())[id];
    if (!entry) return null;
    try {
      const parsed: unknown = JSON.parse(this.#vault.decrypt(entry.cipher));
      return isDirectSecret(parsed) ? parsed : null;
    } catch {
      // A profile moved to another computer cannot decrypt: the person connects again.
      return null;
    }
  }

  async put(id: string, secret: DirectSecret): Promise<void> {
    const refusal = this.refusal();
    if (refusal) throw new Error(refusal);
    const entries = await this.#load();
    entries[id] = {
      vaultKind: this.#vault.kind(),
      cipher: this.#vault.encrypt(JSON.stringify(secret)),
    };
    await this.#persist();
  }

  async delete(id: string): Promise<void> {
    const entries = await this.#load();
    if (!(id in entries)) return;
    delete entries[id];
    await this.#persist();
  }

  async #load(): Promise<Record<string, StoredEntry>> {
    if (this.#entries) return this.#entries;
    try {
      const parsed: unknown = JSON.parse(await readFile(this.#path, "utf8"));
      if (
        !isRecord(parsed) ||
        parsed.version !== CONNECTION_SECRETS_VERSION ||
        !isRecord(parsed.entries)
      ) {
        throw new Error("Connection secrets are corrupt or from a newer version.");
      }
      const entries: Record<string, StoredEntry> = {};
      for (const [id, entry] of Object.entries(parsed.entries)) {
        if (isRecord(entry) && typeof entry.cipher === "string") {
          entries[id] = { vaultKind: entry.vaultKind as VaultKind, cipher: entry.cipher };
        }
      }
      this.#entries = entries;
    } catch (error) {
      if (!(isRecord(error) && error.code === "ENOENT")) throw error;
      this.#entries = {};
    }
    return this.#entries;
  }

  async #persist(): Promise<void> {
    const entries = this.#entries ?? {};
    const state: StoredSecrets = { version: CONNECTION_SECRETS_VERSION, entries };
    const serialized = `${JSON.stringify(state, null, 2)}\n`;
    this.#writeQueue = this.#writeQueue
      .catch(() => undefined)
      .then(async () => {
        if (!Object.keys(entries).length) {
          await rm(this.#path, { force: true });
          return;
        }
        await mkdir(dirname(this.#path), { recursive: true, mode: 0o700 });
        const temporaryPath = `${this.#path}.${process.pid}.${randomUUID()}.tmp`;
        await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
        await rename(temporaryPath, this.#path);
      });
    await this.#writeQueue;
  }
}

function isDirectSecret(value: unknown): value is DirectSecret {
  if (!isRecord(value)) return false;
  if (value.kind === "key")
    return typeof value.header === "string" && typeof value.value === "string";
  if (value.kind === "oauth") return isRecord(value.tokens) && isRecord(value.client);
  if (value.kind === "env" || value.kind === "headers") return isRecord(value.values);
  if (value.kind === "url") return typeof value.url === "string";
  return false;
}
