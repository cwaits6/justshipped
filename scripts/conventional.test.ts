// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { isConventional } from "./conventional";

describe("isConventional", () => {
  it.each([
    "feat: add rules engine",
    "fix(source-git): handle squash merges",
    "feat(sdk)!: rename plugin kind",
    "chore(deps): update vitest",
    "chore: release 0.1.0",
  ])("accepts %s", (s) => expect(isConventional(s)).toBe(true));

  it.each([
    "Add rules engine",
    "feat:missing space",
    "feature: nope",
    "feat(Scope): caps",
    "fix: ",
    "Merge arbitrary changes",
  ])("rejects %s", (s) => expect(isConventional(s)).toBe(false));
});
