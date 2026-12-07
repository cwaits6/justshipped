// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { change, release } from "../testing/fixtures.js";
import {
  countGroups,
  groupOf,
  lockReason,
  patchForGroup,
  plainTitle,
  smallLine,
} from "./groups.js";

test("each change falls in one plain group", () => {
  expect(groupOf(change("a", "A", { classification: { importance: 5 } }))).toBe("highlights");
  expect(groupOf(change("a", "A", { classification: { importance: 3 } }))).toBe("more");
  expect(groupOf(change("a", "A", { folded: true }))).toBe("small");
  expect(groupOf(change("a", "A", { classification: { audience: "internal" } }))).toBe("unlisted");
  expect(groupOf(change("a", "A", { classification: { excluded: true } }))).toBe("unlisted");
  // An internal fix is what the generic line stands for, so it shows with the small fixes.
  const internalFix = { type: "fix", classification: { audience: "internal" } } as const;
  expect(groupOf(change("a", "A", internalFix))).toBe("small");
  expect(groupOf(change("a", "A", { ...internalFix, type: "chore" }))).toBe("unlisted");
  // Security changes are covered by the security line, never listed one by one.
  expect(groupOf(change("a", "A", { folded: true, classification: { security: true } }))).toBe(
    "security",
  );
  expect(countGroups(release())).toEqual({
    highlights: 0,
    more: 1,
    small: 1,
    security: 1,
    unlisted: 2,
  });
});

test("the generic line is quoted without its full stop", () => {
  expect(smallLine(release())).toBe("“Bug fixes and performance improvements”");
  expect(smallLine({ ...release(), genericLine: null })).toBe("small fixes");
  expect(smallLine({ ...release(), genericLine: "Small fixes.。." })).toBe("“Small fixes”");
});

test("a move to the highlights always writes an importance a later run keeps", () => {
  const top = change("t", "T", { classification: { importance: 5 }, folded: true });
  expect(patchForGroup(top, "highlights")).toEqual({
    add: [
      { kind: "classification", changeId: "t", audience: "public", folded: false, importance: 5 },
    ],
  });
  const low = change("l", "L", { classification: { importance: 2 } });
  expect(patchForGroup(low, "highlights").add?.[0]).toMatchObject({ importance: 4 });
});

test("moves keep the classification semantics of the earlier board", () => {
  const listed = change("a", "A", { classification: { importance: 5 } });
  expect(patchForGroup(listed, "more")).toEqual({
    add: [
      { kind: "classification", changeId: "a", audience: "public", folded: false, importance: 3 },
    ],
  });
  expect(patchForGroup(listed, "unlisted")).toEqual({
    add: [{ kind: "classification", changeId: "a", audience: "internal" }],
  });
  // Keeping a fix internal would leave it behind the generic line, so it is left out instead.
  expect(patchForGroup(change("f", "F", { type: "fix" }), "unlisted")).toEqual({
    add: [{ kind: "exclude", changeId: "f" }],
  });
  const excluded = change("b", "B", { classification: { excluded: true } });
  expect(patchForGroup(excluded, "small")).toEqual({
    add: [{ kind: "classification", changeId: "b", audience: "public", folded: true }],
    remove: [{ kind: "exclude", changeId: "b" }],
  });
});

test("security and embargoed changes are kept private; a rule's exclusion is locked", () => {
  expect(lockReason(change("a", "A", { classification: { security: true } }))).toBe(
    "Kept private on purpose",
  );
  expect(
    lockReason(change("a", "A", { classification: { embargoed: true, excluded: true } })),
  ).toBe("Kept private on purpose");
  const excluded = change("b", "B", { classification: { excluded: true } });
  expect(lockReason(excluded)).toBe("Left out by a label or a rule in your settings");
  expect(lockReason(excluded, [{ kind: "exclude", changeId: "b" }])).toBeUndefined();
});

test("a change is called by its item's plain title, or its own title without the commit prefix", () => {
  const bundle = release();
  const listed = change("commit:a1", "feat(streaks)!: add rest days", { itemId: "item-1" });
  expect(plainTitle(listed, bundle)).toBe("Rest days");
  expect(plainTitle(change("x", "fix(auth): patch invite link bypass"), bundle)).toBe(
    "Patch invite link bypass",
  );
  expect(plainTitle(change("y", "Bump the build tooling"), bundle)).toBe("Bump the build tooling");
});
