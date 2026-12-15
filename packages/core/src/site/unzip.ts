// SPDX-License-Identifier: Apache-2.0
// Reads a bundle zip downloaded from a forge's Release. The zip is untrusted input: anyone who
// can attach a file to a release wrote it. Everything is decided from the zip's central
// directory before a byte is inflated, and a zip that breaks any rule is refused whole.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, extname } from "node:path";
import { Inflate } from "fflate";
import { safeJoin } from "../bundle/paths";

/** The largest zip that is downloaded or read. */
export const MAX_ZIP_BYTES = 64 * 1024 * 1024;
/** The most entries a zip may list, folders included. */
export const MAX_ZIP_ENTRIES = 2000;
/** The most the extracted files may hold together, as the zip declares them. */
export const MAX_UNZIPPED_BYTES = 64 * 1024 * 1024;
/** The most one extracted file may hold. */
export const MAX_UNZIPPED_FILE_BYTES = 16 * 1024 * 1024;

/** What the site reads from a bundle: its text files and the blog post's picture. */
const EXTRACTED = new Set([
  ".json",
  ".md",
  ".txt",
  ".xml",
  ".html",
  ".yaml",
  ".yml",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
]);

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_HEADER = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;
const FILE_TYPE = 0o170000;
const REGULAR_FILE = 0o100000;
const DIRECTORY = 0o040000;
/**
 * How much compressed data is handed to the inflater at a time. Deflate grows data at most
 * about 1,032 times, so one piece can give no more than some 17 MiB before the count is checked.
 */
const INFLATE_STEP = 16 * 1024;

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

interface Entry {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
}

/**
 * Writes the files of a bundle zip the site reads into `dir`, which must be a new, empty
 * folder, and returns their names. Refused, before anything is written: data that is not a
 * zip, a zip over a size or entry cap, an encrypted or multi-part one, a name that is
 * absolute, has a `.` or `..` part, a backslash, a drive letter or a control character, or is
 * listed twice, any entry that is not a regular file or folder (a symlink, a device), files
 * that share data, and a file that holds more or less than the zip declares.
 * Every file is written as a regular file; an entry of another type than the site reads is
 * skipped.
 */
export async function extractBundleZip(bytes: Uint8Array, dir: string): Promise<string[]> {
  const entries = readDirectory(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map<string, Uint8Array>();
  // Every file's bytes must be its own: entries that share data would have one stream
  // inflated once for each of them, work no size cap counts.
  const ranges = entries
    .map((entry) => dataRange(bytes, view, entry))
    .sort((a, b) => a.start - b.start);
  for (const [index, range] of ranges.entries()) {
    const before = ranges[index - 1];
    if (before !== undefined && range.header < before.stop) {
      throw new ZipError("two of its files share the same data");
    }
  }
  for (const entry of entries) {
    if (!EXTRACTED.has(extname(entry.name).toLowerCase())) continue;
    // Checked here too: a name that passes the rules above must still land inside the folder.
    safeJoin(dir, entry.name);
    files.set(entry.name, contentOf(bytes, view, entry));
  }
  for (const [name, content] of files) {
    const path = safeJoin(dir, name);
    await mkdir(dirname(path), { recursive: true });
    // Exclusive: nothing already there, a link included, is ever written through.
    await writeFile(path, content, { flag: "wx" });
  }
  return [...files.keys()];
}

/** The zip's entries that are files, each checked; folders are dropped. */
function readDirectory(bytes: Uint8Array): Entry[] {
  if (bytes.byteLength > MAX_ZIP_BYTES) {
    throw new ZipError(`it is larger than ${MAX_ZIP_BYTES / 1024 / 1024} MiB`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 22 || view.getUint32(0, true) !== LOCAL_HEADER) {
    // An empty zip starts with its end record; a bundle zip is never empty.
    throw new ZipError("it is not a zip file");
  }
  const end = endOfDirectory(view);
  const count = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  let at = view.getUint32(end + 16, true);
  if (
    view.getUint16(end + 4, true) !== 0 ||
    view.getUint16(end + 6, true) !== 0 ||
    view.getUint16(end + 8, true) !== count ||
    count === 0xffff ||
    at === 0xffffffff
  ) {
    throw new ZipError("it is a multi-part or zip64 archive, which a bundle zip never is");
  }
  if (count > MAX_ZIP_ENTRIES) {
    throw new ZipError(`it lists more than ${MAX_ZIP_ENTRIES} entries`);
  }
  if (at + directorySize > end) throw new ZipError("its directory is damaged");

  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: Entry[] = [];
  const names = new Set<string>();
  let total = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || view.getUint32(at, true) !== DIRECTORY_ENTRY) {
      throw new ZipError("its directory is damaged");
    }
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const crc = view.getUint32(at + 16, true);
    const compressed = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const mode = view.getUint32(at + 38, true) >>> 16;
    const offset = view.getUint32(at + 42, true);
    const next = at + 46 + nameLength + extraLength + commentLength;
    if (next > end) throw new ZipError("its directory is damaged");
    let name: string;
    try {
      name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    } catch {
      throw new ZipError("it has a file name that is not UTF-8");
    }
    at = next;

    // Whatever system wrote the zip: a type other than a file or a folder is never a bundle's.
    const type = mode & FILE_TYPE;
    if (type !== 0 && type !== REGULAR_FILE && type !== DIRECTORY) {
      throw new ZipError("it holds a symlink or another special file");
    }
    if ((flags & 0x1) !== 0) throw new ZipError("it is encrypted");
    const folder = name.endsWith("/");
    refuseName(folder ? name.slice(0, -1) : name);
    const key = name.toLowerCase();
    if (names.has(key)) throw new ZipError("it lists the same file twice");
    names.add(key);
    if (folder || type === DIRECTORY) {
      if (size !== 0) throw new ZipError("its directory is damaged");
      continue;
    }
    if (method !== STORED && method !== DEFLATED) {
      throw new ZipError("it uses a compression a bundle zip never does");
    }
    // The caps bound what is inflated and written: a file the site never reads costs neither.
    if (EXTRACTED.has(extname(name).toLowerCase())) {
      if (size > MAX_UNZIPPED_FILE_BYTES) {
        throw new ZipError(
          `it holds a file larger than ${MAX_UNZIPPED_FILE_BYTES / 1024 / 1024} MiB`,
        );
      }
      total += size;
      if (total > MAX_UNZIPPED_BYTES) {
        throw new ZipError(`it unpacks to more than ${MAX_UNZIPPED_BYTES / 1024 / 1024} MiB`);
      }
    }
    entries.push({ name, method, crc, compressed, size, offset });
  }
  return entries;
}

/** Where the end record starts: it sits last, before a comment of at most 65,535 bytes. */
function endOfDirectory(view: DataView): number {
  const lowest = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let at = view.byteLength - 22; at >= lowest; at--) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) return at;
  }
  throw new ZipError("it is not a zip file");
}

function refuseName(name: string): void {
  const parts = name.split("/");
  if (
    name === "" ||
    name.length > 1024 ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
    /[\u0000-\u001f\u007f\\]/.test(name) ||
    /^[A-Za-z]:/.test(name) ||
    parts.some((part) => part === "" || part === "." || part === ".." || part === "__proto__")
  ) {
    // The name itself is not repeated: it is whatever the zip's author chose.
    throw new ZipError("it has a file name that could land outside its folder");
  }
}

/** One file's bytes, exactly as long as the directory declares and matching its checksum. */
function contentOf(bytes: Uint8Array, view: DataView, entry: Entry): Uint8Array {
  const { start, stop } = dataRange(bytes, view, entry);
  const data = bytes.subarray(start, stop);
  const content = entry.method === STORED ? data.slice() : inflate(data, entry.size);
  if (content.byteLength !== entry.size || crc32(content) !== entry.crc) {
    throw new ZipError(UNDECLARED);
  }
  return content;
}

const UNDECLARED = "a file in it is not what its directory declares";

/** Where an entry sits in the zip: from its local header to the end of its data. */
function dataRange(
  bytes: Uint8Array,
  view: DataView,
  entry: Entry,
): { header: number; start: number; stop: number } {
  const { offset } = entry;
  if (offset + 30 > bytes.byteLength || view.getUint32(offset, true) !== LOCAL_HEADER) {
    throw new ZipError("it is damaged");
  }
  const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true);
  const stop = start + entry.compressed;
  if (stop > bytes.byteLength) throw new ZipError("it is damaged");
  return { header: offset, start, stop };
}

/**
 * Inflates `data`, which must give exactly `size` bytes. The work stops as soon as more comes
 * out: a stream that holds more than its entry declares is never inflated to its end, so the
 * declared sizes, which are capped, bound the work as well as the memory.
 */
function inflate(data: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let length = 0;
  let over = false;
  const stream = new Inflate((chunk) => {
    if (length + chunk.byteLength > size) {
      over = true;
      throw new ZipError(UNDECLARED);
    }
    out.set(chunk, length);
    length += chunk.byteLength;
  });
  try {
    for (let at = 0; at < data.byteLength || at === 0; at += INFLATE_STEP) {
      const end = Math.min(at + INFLATE_STEP, data.byteLength);
      stream.push(data.subarray(at, end), end === data.byteLength);
    }
  } catch {
    throw new ZipError(over ? UNDECLARED : "it is damaged");
  }
  return out.subarray(0, length);
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
