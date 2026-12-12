// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { zipBundle } from "../bundle";
import { writeTestBundle } from "../testing/bundle";
import {
  extractBundleZip,
  MAX_UNZIPPED_FILE_BYTES,
  MAX_ZIP_BYTES,
  MAX_ZIP_ENTRIES,
  ZipError,
} from "./unzip";

let root: string;
let dir: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-unzip-"));
  dir = join(root, "out");
  await mkdir(dir);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const u16 = (value: number) => [value & 0xff, (value >>> 8) & 0xff];
const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)];

interface RawEntry {
  name: string;
  data?: Uint8Array;
  /** The size the directory declares; defaults to the data's. */
  size?: number;
  /** Unix mode bits, such as 0o120777 for a symlink. */
  mode?: number;
  flags?: number;
  method?: number;
  /** The checksum the zip declares; defaults to the data's. */
  crc?: number;
}

/** A zip written by hand, stored entries, so a test can state any name, mode or size. */
function rawZip(entries: RawEntry[], declaredCount = entries.length): Uint8Array {
  const local: number[] = [];
  const central: number[] = [];
  for (const entry of entries) {
    const name = [...strToU8(entry.name)];
    const data = [...(entry.data ?? new Uint8Array())];
    const size = entry.size ?? data.length;
    const crc = entry.crc ?? crc32(Uint8Array.from(data));
    const offset = local.length;
    const fields = [
      ...u16(entry.flags ?? 0x800),
      ...u16(entry.method ?? 0),
      ...u16(0),
      ...u16(0x21),
      ...u32(crc),
      ...u32(data.length),
      ...u32(size),
      ...u16(name.length),
      ...u16(0),
    ];
    local.push(...u32(0x04034b50), ...u16(20), ...fields, ...name, ...data);
    central.push(
      ...u32(0x02014b50),
      ...u16(0x031e),
      ...u16(20),
      ...fields,
      ...u16(0),
      ...u16(0),
      ...u16(0),
      ...u32(((entry.mode ?? 0o100644) << 16) >>> 0),
      ...u32(offset),
      ...name,
    );
  }
  const end = [
    ...u32(0x06054b50),
    ...u16(0),
    ...u16(0),
    ...u16(declaredCount),
    ...u16(declaredCount),
    ...u32(central.length),
    ...u32(local.length),
    ...u16(0),
  ];
  return Uint8Array.from([...local, ...central, ...end]);
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const text = (value: string) => strToU8(value);
const refused = async (bytes: Uint8Array, message: RegExp) => {
  await expect(extractBundleZip(bytes, dir)).rejects.toThrow(message);
  await expect(extractBundleZip(bytes, dir)).rejects.toBeInstanceOf(ZipError);
  // Refused whole: nothing of it reached the folder, or anywhere beside it.
  expect(await readdir(dir)).toEqual([]);
  expect(await readdir(root)).toEqual(["out"]);
};

describe("extractBundleZip", () => {
  it("writes the text files and pictures of a bundle zip, and nothing else", async () => {
    const bundle = join(root, "bundle");
    await writeTestBundle(bundle, {
      version: "1.2.0",
      files: {
        "social/x.md": "Streak levels are here.\n",
        "images/post.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]),
        "video/clip.mp4": new Uint8Array([0, 1, 2, 3]),
      },
    });
    const names = await extractBundleZip(await zipBundle(bundle), dir);
    await rm(bundle, { recursive: true });

    expect(names.sort()).toEqual([
      "changelog.md",
      "images/post.png",
      "release.json",
      "social/x.md",
    ]);
    expect(await readFile(join(dir, "social/x.md"), "utf8")).toBe("Streak levels are here.\n");
    expect([...(await readFile(join(dir, "images/post.png")))]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 1, 2, 3,
    ]);
    expect(existsSync(join(dir, "video"))).toBe(false);
  });

  it("reads a zip written by hand, folders included", async () => {
    const bytes = rawZip([
      { name: "social/", mode: 0o040755 },
      { name: "social/x.md", data: text("Hello.\n") },
    ]);
    expect(await extractBundleZip(bytes, dir)).toEqual(["social/x.md"]);
  });

  it.each([
    ["a parent folder", "../outside.md"],
    ["a parent folder further in", "social/../../outside.md"],
    ["an absolute path", "/tmp/outside.md"],
    ["a backslash", "..\\outside.md"],
    ["a drive letter", "C:outside.md"],
    ["a dot segment", "./changelog.md"],
    ["an empty segment", "social//x.md"],
    ["a NUL", "change\0log.md"],
    ["__proto__", "__proto__/x.md"],
  ])("refuses a name with %s", async (_what, name) => {
    await refused(
      rawZip([
        { name: "changelog.md", data: text("Fine.\n") },
        { name, data: text("Not fine.\n") },
      ]),
      /could land outside its folder/,
    );
  });

  it("refuses a file listed twice, whatever its case", async () => {
    const twice = (second: string) =>
      rawZip([
        { name: "changelog.md", data: text("One.\n") },
        { name: second, data: text("Two.\n") },
      ]);
    await refused(twice("changelog.md"), /same file twice/);
    await refused(twice("CHANGELOG.md"), /same file twice/);
  });

  it("refuses a symlink and any other special file, whatever its name", async () => {
    await refused(
      rawZip([{ name: "changelog.md", data: text("/etc/hosts"), mode: 0o120777 }]),
      /symlink or another special file/,
    );
    await refused(
      rawZip([{ name: "notes.bin", data: text("x"), mode: 0o060644 }]),
      /symlink or another special file/,
    );
  });

  it("refuses more entries than a bundle has", async () => {
    const many = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, index) => ({
      name: `f${index}.md`,
    }));
    await refused(rawZip(many), /more than 2000 entries/);
  });

  it("refuses a file that declares more than the cap, before reading it", async () => {
    await refused(
      rawZip([{ name: "changelog.md", data: text("small"), size: MAX_UNZIPPED_FILE_BYTES + 1 }]),
      /a file larger than 16 MiB/,
    );
  });

  it("takes a zip whose file over the cap is one it never extracts", async () => {
    const written = await extractBundleZip(
      rawZip([
        { name: "changelog.md", data: text("small") },
        { name: "video/clip.mp4", data: text("clip"), size: MAX_UNZIPPED_FILE_BYTES + 1 },
      ]),
      dir,
    );
    expect(written).toEqual(["changelog.md"]);
    expect(await readdir(dir)).toEqual(["changelog.md"]);
  });

  it("refuses files that declare more than the cap together", async () => {
    const entries = Array.from({ length: 5 }, (_, index) => ({
      name: `f${index}.md`,
      size: MAX_UNZIPPED_FILE_BYTES,
    }));
    await refused(rawZip(entries), /unpacks to more than 64 MiB/);
  });

  it("refuses a file that holds more, or less, than it declares", async () => {
    // A real deflated zip, with the declared size of its one file lowered in the directory.
    const honest = zipSync({ "changelog.md": text("A".repeat(50_000)) }, { level: 6 });
    const lying = honest.slice();
    const view = new DataView(lying.buffer);
    let at = lying.length - 22;
    while (view.getUint32(at, true) !== 0x06054b50) at--;
    const directory = view.getUint32(at + 16, true);
    view.setUint32(directory + 24, 100, true);
    await refused(lying, /not what its directory declares/);

    await refused(
      rawZip([{ name: "changelog.md", data: text("short"), size: 500 }]),
      /not what its directory declares/,
    );
  });

  it("stops inflating a file that holds more than it declares, even when the checksum agrees", async () => {
    // 8 MiB of zeros behind a directory that declares 10 bytes and gives their checksum:
    // read to the end, the first 10 bytes would pass for the file.
    const real = new Uint8Array(8 * 1024 * 1024);
    const zip = rawZip([
      {
        name: "changelog.md",
        data: deflateSync(real, { level: 9 }),
        method: 8,
        size: 10,
        crc: crc32(real.subarray(0, 10)),
      },
    ]);
    await refused(zip, /not what its directory declares/);
  });

  it("refuses files that share one stretch of data", async () => {
    const zip = rawZip([
      { name: "changelog.md", data: text("Streaks.") },
      { name: "blog.md", data: text("Streaks.") },
    ]);
    // The second directory entry is pointed at the first file's data.
    const view = new DataView(zip.buffer);
    let at = zip.length - 22;
    while (view.getUint32(at, true) !== 0x06054b50) at--;
    const second = view.getUint32(at + 16, true) + 46 + "changelog.md".length;
    expect(view.getUint32(second, true)).toBe(0x02014b50);
    view.setUint32(second + 42, 0, true);
    await refused(zip, /share the same data/);
  });

  it("refuses a zip over the size cap without reading it", async () => {
    await refused(new Uint8Array(MAX_ZIP_BYTES + 1), /larger than 64 MiB/);
  });

  it("refuses what is not a zip, an encrypted one and an unknown compression", async () => {
    await refused(text("<html>Not found</html>".repeat(4)), /not a zip file/);
    await refused(new Uint8Array(0), /not a zip file/);
    await refused(rawZip([{ name: "changelog.md", data: text("x"), flags: 0x801 }]), /encrypted/);
    await refused(
      rawZip([{ name: "changelog.md", data: text("x"), method: 14 }]),
      /a compression a bundle zip never does/,
    );
    await refused(rawZip([{ name: "changelog.md", data: text("x") }], 3), /damaged/);
  });

  it("never writes over a file that is already there", async () => {
    const bytes = rawZip([{ name: "changelog.md", data: text("New.\n") }]);
    await extractBundleZip(bytes, dir);
    await expect(extractBundleZip(bytes, dir)).rejects.toThrow(/EEXIST/);
  });
});
