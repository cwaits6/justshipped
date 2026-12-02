// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { sha256sums } from "./checksums";

test("writes sha256sum-compatible lines sorted by file name", () => {
  const dir = mkdtempSync(join(tmpdir(), "justshipped-sums-"));
  try {
    writeFileSync(join(dir, "pebble-b"), "hello\n");
    writeFileSync(join(dir, "pebble-a"), "");
    expect(sha256sums([join(dir, "pebble-b"), join(dir, "pebble-a")])).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  pebble-a\n" +
        "5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03  pebble-b\n",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
