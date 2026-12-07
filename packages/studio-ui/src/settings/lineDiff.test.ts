// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { lineDiff } from "./lineDiff.js";

describe("lineDiff", () => {
  it("ignores trailing newlines and marks each line kept, added or removed", () => {
    expect(lineDiff("Warm.\nShort.\n\n", "Warm.\nPlain.\n")).toEqual([
      { kind: "same", text: "Warm." },
      { kind: "removed", text: "Short." },
      { kind: "added", text: "Plain." },
    ]);
    expect(lineDiff("", "Warm.")).toEqual([{ kind: "added", text: "Warm." }]);
  });
});
