import { createHash } from "node:crypto";
import { type BigIntStats, constants, lstatSync, readSync } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { basename, resolve } from "node:path";
import type { FileAccess } from "./provider-chat";

const MAX_BYTES = 64 * 1024;
type Grant = { file: FileHandle; path: string; identity: BigIntStats };

function sameFile(a: BigIntStats, b: BigIntStats) {
  return b.isFile() && a.dev === b.dev && a.ino === b.ino;
}

function sameVersion(a: BigIntStats, b: BigIntStats) {
  return sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

export class ProviderFiles {
  #grants = new Map<string, Grant>();
  #pending = new Map<string, symbol>();

  async grant(botId: string, path: string) {
    const attempt = Symbol();
    this.#pending.set(botId, attempt);
    const selected = resolve(path);
    let opened: FileHandle | undefined;
    try {
      opened = await open(
        selected,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
      const identity = await opened.stat({ bigint: true });
      if (
        !identity.isFile() ||
        identity.size > BigInt(MAX_BYTES) ||
        !sameFile(identity, lstatSync(selected, { bigint: true }))
      )
        throw new Error("Choose a text file of at most 64 KiB.");
      if (this.#pending.get(botId) !== attempt) throw new Error("File selection was superseded.");
      const previous = this.#grants.get(botId);
      const grant = { file: opened, path: selected, identity };
      this.#grants.set(botId, grant);
      opened = undefined; // Ownership transferred to the active grant.
      this.#pending.delete(botId);
      await previous?.file.close();
      if (this.#grants.get(botId) !== grant) throw new Error("File selection was superseded.");
      return basename(selected);
    } finally {
      if (this.#pending.get(botId) === attempt) this.#pending.delete(botId);
      await opened?.close();
    }
  }

  available(botId: string) {
    return this.#grants.has(botId);
  }

  access(botId: string): FileAccess & { current(): boolean } {
    // A later selection, including the same pathname, belongs to a different turn capability.
    const grant = this.#grants.get(botId);
    let version: { stat: BigIntStats; hash: string; signal: AbortSignal } | undefined;
    const liveStat = () => {
      if (!grant || grant !== this.#grants.get(botId) || this.#pending.has(botId)) return;
      try {
        const stat = lstatSync(grant.path, { bigint: true });
        return sameFile(grant.identity, stat) ? stat : undefined;
      } catch {
        return undefined;
      }
    };
    return {
      available: () => Boolean(liveStat()),
      read: async (signal: AbortSignal) => {
        version = undefined;
        signal.throwIfAborted();
        const before = liveStat();
        if (!grant || !before) throw new Error("File access was revoked or replaced.");
        if (before.size > BigInt(MAX_BYTES)) throw new Error("The selected file exceeds 64 KiB.");
        const buffer = Buffer.alloc(Number(before.size));
        let offset = 0;
        while (offset < buffer.length) {
          signal.throwIfAborted();
          const { bytesRead } = await grant.file.read(
            buffer,
            offset,
            buffer.length - offset,
            offset,
          );
          if (!bytesRead) break;
          offset += bytesRead;
        }
        signal.throwIfAborted();
        const after = liveStat();
        if (!after || offset !== buffer.length || !sameVersion(before, after))
          throw new Error("File access was revoked or the selected file changed.");
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
        version = { stat: before, hash: digest(buffer), signal };
        return text;
      },
      current: () => {
        const before = liveStat();
        if (
          !grant ||
          !version ||
          version.signal.aborted ||
          !before ||
          !sameVersion(version.stat, before)
        )
          return false;
        try {
          // Filesystems differ in timestamp precision. Verify the bounded contents read by this
          // turn using its original descriptor, immediately before its synchronous publication.
          const bytes = Buffer.alloc(Number(version.stat.size));
          let offset = 0;
          while (offset < bytes.length) {
            const count = readSync(grant.file.fd, bytes, offset, bytes.length - offset, offset);
            if (!count) return false;
            offset += count;
          }
          const after = liveStat();
          return Boolean(
            after && sameVersion(version.stat, after) && digest(bytes) === version.hash,
          );
        } catch {
          return false;
        }
      },
    };
  }

  read(botId: string, signal: AbortSignal) {
    return this.access(botId).read(signal);
  }

  async revoke(botId: string) {
    this.#pending.delete(botId);
    const grant = this.#grants.get(botId);
    this.#grants.delete(botId);
    await grant?.file.close();
  }

  async clear() {
    this.#pending.clear();
    await Promise.all([...this.#grants.keys()].map((id) => this.revoke(id)));
  }
}
