import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import {
  type ChatProvider,
  DEFAULT_ENDPOINTS,
  isChatProvider,
  isLocalProvider,
  type ProviderSettings,
  type ProviderSettingsView,
} from "../shared/providers";
import { isRecord } from "./protocol";

export interface ProviderConnection extends ProviderSettings {
  apiKey?: string;
}
interface SecretStorage {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}
interface StoredConnection extends ProviderSettings {
  encryptedKey?: string;
}

export function validateConnection(input: unknown): ProviderSettings {
  if (!isRecord(input) || !isChatProvider(input.provider)) throw new Error("Unknown provider.");
  const { provider, model } = input;
  if (typeof model !== "string" || !/^[\w.:-][\w./:-]{0,199}$/.test(model))
    throw new Error("Enter the installed or authorized model ID.");
  let endpoint: string = DEFAULT_ENDPOINTS[provider];
  if (isLocalProvider(provider)) {
    const url = new URL(String(input.endpoint));
    if (
      !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      !["http:", "https:"].includes(url.protocol) ||
      url.password ||
      url.username ||
      url.search ||
      url.hash ||
      !["/", "/v1", "/v1/"].includes(url.pathname)
    )
      throw new Error("Choose a local loopback server, for example http://127.0.0.1:11434/v1.");
    endpoint = `${url.origin}/v1`;
    if (provider === "ollama" && /(?:-|:)cloud(?:$|:)/i.test(model))
      throw new Error("Choose a locally installed Ollama model.");
  }
  const window = input.contextWindow;
  if (
    window !== undefined &&
    (typeof window !== "number" ||
      !Number.isSafeInteger(window) ||
      window < 512 ||
      window > 4_194_304)
  )
    throw new Error("Enter the context window in tokens (512–4194304).");
  return {
    ...(typeof window === "number" ? { contextWindow: window } : {}),
    provider,
    endpoint,
    model,
    allowFileTool: isLocalProvider(provider) && input.allowFileTool === true,
  };
}

export class ProviderSettingsStore {
  #records = new Map<ChatProvider, StoredConnection>();
  #mutation = Promise.resolve();
  constructor(
    private readonly path: string,
    private readonly secrets: SecretStorage,
  ) {}
  async load() {
    let raw: string;
    try {
      raw = await readFile(this.path, "utf8");
    } catch (error) {
      if (isRecord(error) && error.code === "ENOENT") return;
      throw error;
    }
    const entries: unknown = JSON.parse(raw);
    if (!Array.isArray(entries)) throw new Error("Invalid provider settings.");
    for (const record of entries) {
      const settings = validateConnection(record);
      this.#records.set(settings.provider, {
        ...settings,
        encryptedKey: typeof record.encryptedKey === "string" ? record.encryptedKey : undefined,
      });
    }
  }
  list(): ProviderSettingsView[] {
    return [...this.#records.values()].map(({ encryptedKey, ...rest }) => ({
      ...rest,
      hasKey: Boolean(encryptedKey),
    }));
  }
  connection(provider: ChatProvider): ProviderConnection | null {
    const record = this.#records.get(provider);
    if (!record) return null;
    const { encryptedKey, ...settings } = record;
    return {
      ...settings,
      apiKey: encryptedKey ? this.secrets.decrypt(Buffer.from(encryptedKey, "base64")) : undefined,
    };
  }
  async save(input: unknown, verify?: (candidate: ProviderConnection) => Promise<void>) {
    const settings = validateConnection(input);
    const apiKey = isRecord(input) ? input.apiKey : undefined;
    if (
      apiKey !== undefined &&
      (typeof apiKey !== "string" || apiKey.length > 8192 || /[\r\n]/.test(apiKey))
    )
      throw new Error("Invalid API credential.");
    return this.#change(async (records) => {
      const existing = records.get(settings.provider);
      const savedKey = existing?.endpoint === settings.endpoint ? existing.encryptedKey : undefined;
      const encryptedKey = apiKey ? this.secrets.encrypt(apiKey).toString("base64") : savedKey;
      if (!isLocalProvider(settings.provider) && !encryptedKey)
        throw new Error("Enter the credential authorized for this provider.");
      if (verify) {
        const key = encryptedKey
          ? this.secrets.decrypt(Buffer.from(encryptedKey, "base64"))
          : undefined;
        await verify({ ...settings, apiKey: key });
      }
      records.set(settings.provider, { ...settings, encryptedKey });
    });
  }
  remove(provider: ChatProvider) {
    return this.#change((records) => {
      records.delete(provider);
    });
  }
  #change(apply: (records: Map<ChatProvider, StoredConnection>) => void) {
    const result = this.#mutation.then(async () => {
      const records = new Map(this.#records);
      await apply(records);
      const tmp = `${this.path}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify([...records.values()]), { mode: 0o600 });
        await rename(tmp, this.path);
      } finally {
        await rm(tmp, { force: true }).catch(() => undefined);
      }
      this.#records = records;
    });
    this.#mutation = result.catch(() => undefined);
    return result;
  }
}
