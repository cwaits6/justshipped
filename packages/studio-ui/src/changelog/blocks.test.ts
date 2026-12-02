// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { CHANGELOG } from "../testing/fixtures.js";
import { replaceBlock, splitBlocks } from "./blocks.js";

test("splits a changelog into its top-level blocks", () => {
  const blocks = splitBlocks(CHANGELOG);
  expect(blocks.map((block) => block.node.type)).toEqual([
    "heading",
    "paragraph",
    "list",
    "paragraph",
  ]);
  expect(blocks[1]?.text).toBe("Streaks now survive a missed day when you use a rest day.");
  expect(blocks[2]?.text).toBe("- Weekly summary on the home screen\n- Faster sync");
});

test("replaces one block and keeps the rest of the file byte for byte", () => {
  const next = replaceBlock(CHANGELOG, 1, "Rest days keep your streak.\n");
  expect(next).toBe(
    CHANGELOG.replace(
      "Streaks now survive a missed day when you use a rest day.",
      "Rest days keep your streak.",
    ),
  );
});

test("rejects a block that does not exist", () => {
  expect(() => replaceBlock(CHANGELOG, 9, "x")).toThrow(RangeError);
});
