// SPDX-License-Identifier: Apache-2.0
import { expect, test } from "vitest";
import { change, release } from "../testing/fixtures.js";
import { countGroups, groupOf, lockReason, patchForGroup, smallLine } from "./groups.js";

test("each change falls in one plain group", () => {
  expect(groupOf(change("a", "A", { classification: { importance: 5 } }))).toBe("highlights");
  expect(groupOf(change("a", "A", { classification: { importance: 3 } }))).toBe("more");
  expect(groupOf(change("a", "A", { folded: true }))).toBe("small");
  expect(groupOf(change("a", "A", { classification: { audience: "internal" } }))).toBe("unlisted");
  expect(groupOf(change("a", "A", { classification: { excluded: true } }))).toBe("unlisted");
  // Security changes are covered by the security line, never listed one by one.
  expect(groupOf(change("a", "A", { folded: true, classification: { security: true } }))).toBe(
    "unlisted",
  );
  expect(countGroups(release())).toEqual({ highlights: 0, more: 1, small: 1, unlisted: 3 });
});

test("the generic line is quoted without its full stop", () => {
  expect(smallLine(release())).toBe("“Bug fixes and performance improvements”");
  expect(smallLine({ ...release(), genericLine: null })).toBe("small fixes");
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
