import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename } from "node:path";

const MAX_BYTES = 64 * 1024;
export class ProviderFiles {
  #grants = new Map<string, { file: FileHandle; name: string }>();
  async grant(botId: string, path: string) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > MAX_BYTES)
        throw new Error("Choose a text file of at most 64 KiB.");
    } catch (error) {
      await file.close();
      throw error;
    }
    const previous = this.#grants.get(botId);
    this.#grants.set(botId, { file, name: basename(path) });
    await previous?.file.close();
    return basename(path);
  }
  available(botId: string) {
    return this.#grants.has(botId);
  }
  async read(botId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const grant = this.#grants.get(botId);
    if (!grant) throw new Error("File access was revoked.");
    const buffer = Buffer.alloc(MAX_BYTES + 1);
    const { bytesRead } = await grant.file.read(buffer, 0, buffer.length, 0);
    signal.throwIfAborted();
    if (grant !== this.#grants.get(botId)) throw new Error("File access was revoked.");
    if (bytesRead > MAX_BYTES) throw new Error("The selected file exceeds 64 KiB.");
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, bytesRead));
  }
  async revoke(botId: string) {
    const grant = this.#grants.get(botId);
    this.#grants.delete(botId);
    await grant?.file.close();
  }
  async clear() {
    await Promise.all([...this.#grants.keys()].map((id) => this.revoke(id)));
  }
}
