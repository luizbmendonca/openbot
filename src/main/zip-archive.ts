import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { type FileHandle, mkdir, open } from "node:fs/promises";
import { isAbsolute, join, posix, resolve, sep } from "node:path";
import { Readable, Transform, type TransformCallback } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createDeflateRaw, createInflateRaw, inflateRawSync } from "node:zlib";

/**
 * A small ZIP reader and writer for profile backups: deflate or store, UTF-8 names, no ZIP64, no
 * encryption. Writing streams each file, so memory stays flat; reading checks every entry before
 * anything is extracted. Node's zlib does the compression, so no archive dependency ships.
 */

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const UTF8_FLAG = 0x0800;
const ENCRYPTED_FLAG = 0x0001;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** Without ZIP64 every size and offset must stay below 4 GiB. */
export const ZIP_MAX_BYTES = 0xffff_fff0;
/** Without ZIP64 the end record counts at most 65,534 entries (0xffff marks ZIP64). */
export const ZIP_MAX_ENTRIES = 0xfffe;
const UNIX_MADE_BY = (3 << 8) | 20;
const FILE_MODE = 0o100644;
const DIRECTORY_MODE = 0o040755;

export class ZipError extends Error {}

interface WrittenEntry {
  name: Buffer;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  offset: number;
  dosTime: number;
  dosDate: number;
  directory: boolean;
}

export interface AddedFile {
  size: number;
  sha256: string;
}

export class ZipWriter {
  readonly #handle: FileHandle;
  readonly #entries: WrittenEntry[] = [];
  readonly #names = new Set<string>();
  #position = 0;
  #closed = false;

  private constructor(handle: FileHandle) {
    this.#handle = handle;
  }

  /** Creates the archive file; fails when it already exists. */
  static async create(path: string): Promise<ZipWriter> {
    return new ZipWriter(await open(path, "wx", 0o600));
  }

  get bytesWritten(): number {
    return this.#position;
  }

  async addDirectory(name: string, modified: Date = new Date()): Promise<void> {
    const entryName = name.endsWith("/") ? name : `${name}/`;
    this.#reserve(entryName);
    await this.#writeEntry(entryName, modified, true, async () => ({
      crc: 0,
      compressedSize: 0,
      size: 0,
      sha256: "",
      method: METHOD_STORE,
    }));
  }

  async addBuffer(name: string, data: Buffer, modified: Date = new Date()): Promise<AddedFile> {
    this.#reserve(name);
    return await this.#writeEntry(name, modified, false, async (start) => {
      const compressed = await deflate(data);
      await this.#handle.write(compressed, 0, compressed.length, start);
      return {
        crc: crc32(data),
        compressedSize: compressed.length,
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        method: METHOD_DEFLATE,
      };
    });
  }

  /** Streams a file from disk through deflate. */
  async addFile(name: string, sourcePath: string, modified: Date): Promise<AddedFile> {
    this.#reserve(name);
    return await this.#writeEntry(name, modified, false, async (start) => {
      let crc = 0;
      let size = 0;
      let compressedSize = 0;
      const hash = createHash("sha256");
      const handle = this.#handle;
      const measure = new Transform({
        transform(chunk: Buffer, _encoding, callback: TransformCallback) {
          crc = crc32(chunk, crc);
          size += chunk.length;
          hash.update(chunk);
          if (size > ZIP_MAX_BYTES) callback(new ZipError("A file is too large for a backup."));
          else callback(null, chunk);
        },
      });
      let position = start;
      const sink = new Transform({
        transform(chunk: Buffer, _encoding, callback: TransformCallback) {
          compressedSize += chunk.length;
          handle.write(chunk, 0, chunk.length, position).then(
            () => {
              position += chunk.length;
              callback();
            },
            (error: Error) => callback(error),
          );
        },
      });
      await pipeline(createReadStream(sourcePath), measure, createDeflateRaw(), sink);
      return { crc, compressedSize, size, sha256: hash.digest("hex"), method: METHOD_DEFLATE };
    });
  }

  /** Writes the central directory and closes the file. */
  async close(): Promise<void> {
    if (this.#closed) return;
    const centralStart = this.#position;
    const parts: Buffer[] = [];
    for (const entry of this.#entries) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(CENTRAL_HEADER, 0);
      header.writeUInt16LE(UNIX_MADE_BY, 4);
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(UTF8_FLAG, 8);
      header.writeUInt16LE(entry.method, 10);
      header.writeUInt16LE(entry.dosTime, 12);
      header.writeUInt16LE(entry.dosDate, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.compressedSize, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(0, 30);
      header.writeUInt16LE(0, 32);
      header.writeUInt16LE(0, 34);
      header.writeUInt16LE(0, 36);
      const mode = entry.directory ? DIRECTORY_MODE : FILE_MODE;
      header.writeUInt32LE(((mode << 16) | (entry.directory ? 0x10 : 0)) >>> 0, 38);
      header.writeUInt32LE(entry.offset, 42);
      parts.push(header, entry.name);
    }
    const central = Buffer.concat(parts);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
    end.writeUInt16LE(this.#entries.length, 8);
    end.writeUInt16LE(this.#entries.length, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(centralStart, 16);
    if (centralStart + central.length > ZIP_MAX_BYTES) {
      throw new ZipError("The backup is larger than 4 GB.");
    }
    const tail = Buffer.concat([central, end]);
    await this.#handle.write(tail, 0, tail.length, centralStart);
    this.#position += tail.length;
    // A file that failed while streaming may have left bytes past the end.
    await this.#handle.truncate(this.#position);
    this.#closed = true;
    await this.#handle.close();
  }

  /** Closes the file without finishing it; the caller removes it. */
  async abort(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.#handle.close().catch(() => undefined);
  }

  #reserve(name: string): void {
    const problem = unsafeEntryName(name);
    if (problem) throw new ZipError(`Invalid archive path "${name}": ${problem}.`);
    if (this.#names.has(name)) throw new ZipError(`Duplicate archive path "${name}".`);
    if (this.#entries.length >= ZIP_MAX_ENTRIES) {
      throw new ZipError(`A backup can hold at most ${ZIP_MAX_ENTRIES} files.`);
    }
    this.#names.add(name);
  }

  async #writeEntry(
    name: string,
    modified: Date,
    directory: boolean,
    writeData: (start: number) => Promise<{
      crc: number;
      compressedSize: number;
      size: number;
      sha256: string;
      method: number;
    }>,
  ): Promise<AddedFile> {
    if (this.#closed) throw new ZipError("The archive is closed.");
    const encodedName = Buffer.from(name, "utf8");
    const { time, date } = dosDateTime(modified);
    const offset = this.#position;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(LOCAL_HEADER, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(UTF8_FLAG, 6);
    header.writeUInt16LE(time, 10);
    header.writeUInt16LE(date, 12);
    header.writeUInt16LE(encodedName.length, 26);
    const local = Buffer.concat([header, encodedName]);
    await this.#handle.write(local, 0, local.length, offset);
    const result = await writeData(offset + local.length);
    if (offset + local.length + result.compressedSize > ZIP_MAX_BYTES) {
      throw new ZipError("The backup is larger than 4 GB.");
    }
    // Patch method, CRC and sizes now that the data is written.
    const patch = Buffer.alloc(18);
    patch.writeUInt16LE(result.method, 0);
    patch.writeUInt16LE(time, 2);
    patch.writeUInt16LE(date, 4);
    patch.writeUInt32LE(result.crc >>> 0, 6);
    patch.writeUInt32LE(result.compressedSize, 10);
    patch.writeUInt32LE(result.size, 14);
    await this.#handle.write(patch, 0, patch.length, offset + 8);
    this.#position = offset + local.length + result.compressedSize;
    this.#entries.push({
      name: encodedName,
      method: result.method,
      crc: result.crc >>> 0,
      compressedSize: result.compressedSize,
      size: result.size,
      offset,
      dosTime: time,
      dosDate: date,
      directory,
    });
    return { size: result.size, sha256: result.sha256 };
  }
}

export interface ZipEntry {
  name: string;
  directory: boolean;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localHeaderOffset: number;
}

export interface ReadZipOptions {
  maxEntries?: number;
  /** Largest total of uncompressed sizes accepted. */
  maxTotalBytes?: number;
}

/**
 * Reads and checks the central directory. Refuses encryption, ZIP64, unknown methods, links and
 * other special files, absolute or parent paths, and duplicate names, before any byte is extracted.
 */
export async function readZipEntries(
  zipPath: string,
  options: ReadZipOptions = {},
): Promise<ZipEntry[]> {
  const handle = await open(zipPath, "r");
  try {
    const { size: fileSize } = await handle.stat();
    const tailLength = Math.min(fileSize, 22 + 0xffff);
    const tail = Buffer.alloc(tailLength);
    await handle.read(tail, 0, tailLength, fileSize - tailLength);
    let endOffset = -1;
    for (let index = tailLength - 22; index >= 0; index -= 1) {
      if (tail.readUInt32LE(index) === END_OF_CENTRAL_DIRECTORY) {
        endOffset = index;
        break;
      }
    }
    if (endOffset < 0) throw new ZipError("This file is not a ZIP archive.");
    const count = tail.readUInt16LE(endOffset + 10);
    const centralSize = tail.readUInt32LE(endOffset + 12);
    const centralOffset = tail.readUInt32LE(endOffset + 16);
    if (count === 0xffff || centralOffset === 0xffffffff || centralSize === 0xffffffff) {
      throw new ZipError("Archives larger than 4 GB are not supported.");
    }
    if (tail.readUInt16LE(endOffset + 4) !== 0 || tail.readUInt16LE(endOffset + 8) !== count) {
      throw new ZipError("Split archives are not supported.");
    }
    if (count > (options.maxEntries ?? ZIP_MAX_ENTRIES)) {
      throw new ZipError("The archive holds too many files.");
    }
    if (centralOffset + centralSize > fileSize) throw new ZipError("The archive is damaged.");
    const central = Buffer.alloc(centralSize);
    await handle.read(central, 0, centralSize, centralOffset);

    const entries: ZipEntry[] = [];
    const seen = new Set<string>();
    let total = 0;
    let cursor = 0;
    for (let index = 0; index < count; index += 1) {
      if (cursor + 46 > central.length || central.readUInt32LE(cursor) !== CENTRAL_HEADER) {
        throw new ZipError("The archive is damaged.");
      }
      const madeBy = central.readUInt16LE(cursor + 4);
      const flags = central.readUInt16LE(cursor + 8);
      const method = central.readUInt16LE(cursor + 10);
      const crc = central.readUInt32LE(cursor + 16);
      const compressedSize = central.readUInt32LE(cursor + 20);
      const size = central.readUInt32LE(cursor + 24);
      const nameLength = central.readUInt16LE(cursor + 28);
      const extraLength = central.readUInt16LE(cursor + 30);
      const commentLength = central.readUInt16LE(cursor + 32);
      const externalAttributes = central.readUInt32LE(cursor + 38);
      const localHeaderOffset = central.readUInt32LE(cursor + 42);
      const nameEnd = cursor + 46 + nameLength;
      if (nameEnd > central.length) throw new ZipError("The archive is damaged.");
      const rawName = central.subarray(cursor + 46, nameEnd).toString("utf8");
      cursor = nameEnd + extraLength + commentLength;

      if (flags & ENCRYPTED_FLAG) throw new ZipError("Encrypted archives are not supported.");
      if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
        throw new ZipError(`"${rawName}" uses an unsupported compression method.`);
      }
      if (size === 0xffffffff || compressedSize === 0xffffffff) {
        throw new ZipError("Archives larger than 4 GB are not supported.");
      }
      const directory = rawName.endsWith("/");
      const name = directory ? rawName.slice(0, -1) : rawName;
      const problem = unsafeEntryName(name);
      if (problem) throw new ZipError(`Refused unsafe path "${rawName}": ${problem}.`);
      if (madeBy >> 8 === 3) {
        const type = (externalAttributes >>> 16) & 0o170000;
        if (type === 0o120000) throw new ZipError(`Refused link "${rawName}".`);
        if (type !== 0 && type !== 0o100000 && type !== 0o040000) {
          throw new ZipError(`Refused special file "${rawName}".`);
        }
        if (type === 0o040000 && !directory) throw new ZipError("The archive is damaged.");
      }
      const key = name.normalize("NFC").toLowerCase();
      if (seen.has(key)) throw new ZipError(`Duplicate path "${rawName}" in the archive.`);
      seen.add(key);
      total += size;
      if (total > (options.maxTotalBytes ?? Number.MAX_SAFE_INTEGER)) {
        throw new ZipError("The archive expands beyond the size limit.");
      }
      entries.push({
        name,
        directory,
        method,
        crc,
        compressedSize,
        size,
        localHeaderOffset,
      });
    }
    return entries;
  } finally {
    await handle.close();
  }
}

/**
 * Extracts every entry under `destination`, which must be a new, empty folder this process made.
 * Each file is created exclusively, its size is capped at the declared size and its CRC checked.
 */
export async function extractZip(
  zipPath: string,
  destination: string,
  entries: readonly ZipEntry[],
): Promise<void> {
  const root = resolve(destination);
  const handle = await open(zipPath, "r");
  try {
    for (const entry of entries) {
      const target = resolve(root, ...entry.name.split("/"));
      if (!target.startsWith(`${root}${sep}`)) {
        throw new ZipError(`Refused unsafe path "${entry.name}".`);
      }
      if (entry.directory) {
        await mkdir(target, { recursive: true, mode: 0o700 });
        continue;
      }
      await mkdir(resolve(target, ".."), { recursive: true, mode: 0o700 });
      const local = Buffer.alloc(30);
      await handle.read(local, 0, 30, entry.localHeaderOffset);
      if (local.readUInt32LE(0) !== LOCAL_HEADER) throw new ZipError("The archive is damaged.");
      const dataStart =
        entry.localHeaderOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      let crc = 0;
      let written = 0;
      const check = new Transform({
        transform(chunk: Buffer, _encoding, callback: TransformCallback) {
          written += chunk.length;
          if (written > entry.size) {
            callback(new ZipError(`"${entry.name}" is larger than the archive says.`));
            return;
          }
          crc = crc32(chunk, crc);
          callback(null, chunk);
        },
      });
      const output = createWriteStream(target, { flags: "wx", mode: 0o600 });
      if (entry.compressedSize === 0) {
        await pipeline(Readable.from([]), check, output);
      } else {
        const source = createReadStream(zipPath, {
          start: dataStart,
          end: dataStart + entry.compressedSize - 1,
        });
        if (entry.method === METHOD_DEFLATE) {
          await pipeline(source, createInflateRaw(), check, output);
        } else {
          await pipeline(source, check, output);
        }
      }
      if (written !== entry.size || crc >>> 0 !== entry.crc >>> 0) {
        throw new ZipError(`"${entry.name}" is damaged in the archive.`);
      }
    }
  } finally {
    await handle.close();
  }
}

/** Reads one small entry into memory; never inflates more than its declared size (plus a byte). */
export async function readZipEntry(zipPath: string, entry: ZipEntry): Promise<Buffer> {
  const handle = await open(zipPath, "r");
  try {
    const local = Buffer.alloc(30);
    await handle.read(local, 0, 30, entry.localHeaderOffset);
    if (local.readUInt32LE(0) !== LOCAL_HEADER) throw new ZipError("The archive is damaged.");
    const start = entry.localHeaderOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    if (start + entry.compressedSize > (await handle.stat()).size) {
      throw new ZipError("The archive is damaged.");
    }
    const raw = Buffer.alloc(entry.compressedSize);
    await handle.read(raw, 0, raw.length, start);
    const data =
      entry.method === METHOD_DEFLATE && raw.length > 0 ? inflateBounded(raw, entry) : raw;
    if (data.length !== entry.size || crc32(data) >>> 0 !== entry.crc >>> 0) {
      throw new ZipError(`"${entry.name}" is damaged in the archive.`);
    }
    return data;
  } finally {
    await handle.close();
  }
}

/** Why an archive path is unsafe, or null. Paths use "/" and stay relative. */
export function unsafeEntryName(name: string): string | null {
  if (name.length === 0) return "empty name";
  if (name.includes("\0")) return "contains a null character";
  if (name.includes("\\")) return "contains a backslash";
  if (name.startsWith("/") || isAbsolute(name) || /^[A-Za-z]:/.test(name)) {
    return "absolute path";
  }
  const normalized = posix.normalize(name.endsWith("/") ? name.slice(0, -1) : name);
  if (normalized !== (name.endsWith("/") ? name.slice(0, -1) : name)) return "not normalized";
  if (normalized.split("/").some((part) => part === ".." || part === "." || part === "")) {
    return "leaves its folder";
  }
  return null;
}

function dosDateTime(date: Date): { time: number; date: number } {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

async function deflate(data: Buffer): Promise<Buffer> {
  return await collect(createDeflateRaw(), data);
}

/**
 * Inflates at most `entry.size + 1` bytes, so an entry that declares a small size but expands to
 * much more (a zip bomb) fails with a damaged-archive error instead of exhausting memory.
 */
function inflateBounded(data: Buffer, entry: ZipEntry): Buffer {
  try {
    return inflateRawSync(data, { maxOutputLength: entry.size + 1 });
  } catch (error) {
    if (
      error instanceof RangeError ||
      (error as { code?: string }).code === "ERR_BUFFER_TOO_LARGE"
    ) {
      throw new ZipError(`"${entry.name}" is larger than the archive says.`);
    }
    throw new ZipError(`"${entry.name}" is damaged in the archive.`);
  }
}

async function collect(stream: Transform, data: Buffer): Promise<Buffer> {
  const chunks: Buffer[] = [];
  stream.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolveDone, reject) => {
    stream.on("end", resolveDone);
    stream.on("error", reject);
  });
  stream.end(data);
  await done;
  return Buffer.concat(chunks);
}

export function zipEntryPath(...parts: string[]): string {
  return parts.join("/");
}

/** Joins archive parts onto a folder on disk. */
export function diskPathOf(root: string, archivePath: string): string {
  return join(root, ...archivePath.split("/"));
}
