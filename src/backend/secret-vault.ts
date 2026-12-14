import type { VaultKind } from "../shared/email";

/**
 * Encrypts the connector credential at rest. Main implements it with Electron's safeStorage; tests
 * use a fake. Ciphertexts are base64 strings so they fit in JSON.
 */
export interface SecretVault {
  kind(): VaultKind;
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}

/** The part of Electron's safeStorage the vault uses. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(cipher: Buffer): string;
  getSelectedStorageBackend?: () => string;
}

/**
 * On Linux safeStorage can fall back to a hard-coded key ("basic_text"): the credential would then
 * be readable by anyone who can read the file, so it counts as basic.
 */
export function safeStorageVault(storage: SafeStorageLike, platform: NodeJS.Platform): SecretVault {
  return {
    kind() {
      if (!storage.isEncryptionAvailable()) return "none";
      if (platform === "linux") {
        const backend = storage.getSelectedStorageBackend?.() ?? "unknown";
        if (backend === "basic_text" || backend === "unknown") return "basic";
      }
      return "os";
    },
    encrypt(plain) {
      return storage.encryptString(plain).toString("base64");
    },
    decrypt(cipher) {
      return storage.decryptString(Buffer.from(cipher, "base64"));
    },
  };
}

/** Whether a credential may be stored with this vault. basic/none only for local end-to-end runs. */
export function vaultAllowsSecrets(kind: VaultKind, allowBasic: boolean): boolean {
  if (kind === "os") return true;
  return allowBasic && kind === "basic";
}
