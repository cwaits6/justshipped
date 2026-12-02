// SPDX-License-Identifier: Apache-2.0
import { describe, expect, test } from "vitest";
import { change } from "../testing/fixtures.js";
import { columnOf, lockReason, neighbour, patchForImportance, patchForMove } from "./columns.js";

describe("columnOf", () => {
  test("sorts changes into the four columns", () => {
    expect(columnOf(change("commit:a1", "Add rest days"))).toBe("public");
    expect(columnOf(change("commit:b2", "Fix a typo", { folded: true }))).toBe("folded");
    expect(
      columnOf(change("commit:c3", "Bump tooling", { classification: { audience: "admins" } })),
    ).toBe("internal");
    expect(
      columnOf(change("commit:d4", "Draft", { folded: true, classification: { excluded: true } })),
    ).toBe("excluded");
  });
});

describe("patchForMove", () => {
  const a = change("commit:a1", "Add rest days");

  test("folding keeps the change public", () => {
    expect(patchForMove(a, "folded")).toEqual({
      add: [{ kind: "classification", changeId: "commit:a1", audience: "public", folded: true }],
    });
  });

  test("moving to internal changes the audience", () => {
    expect(patchForMove(a, "internal")).toEqual({
      add: [{ kind: "classification", changeId: "commit:a1", audience: "internal" }],
    });
  });

  test("excluding adds an exclude override", () => {
    expect(patchForMove(a, "excluded")).toEqual({
      add: [{ kind: "exclude", changeId: "commit:a1" }],
    });
  });

  test("leaving Excluded removes the exclude override", () => {
    const excluded = change("commit:d4", "Draft", { classification: { excluded: true } });
    expect(patchForMove(excluded, "public")).toEqual({
      add: [{ kind: "classification", changeId: "commit:d4", audience: "public", folded: false }],
      remove: [{ kind: "exclude", changeId: "commit:d4" }],
    });
  });
});

test("importance becomes a classification override", () => {
  expect(patchForImportance(change("commit:a1", "Add rest days"), 5)).toEqual({
    add: [{ kind: "classification", changeId: "commit:a1", importance: 5 }],
  });
});

test("security and embargoed changes are locked", () => {
  expect(lockReason(change("commit:a1", "Add rest days"))).toBeUndefined();
  expect(lockReason(change("commit:e5", "Fix", { classification: { security: true } }))).toMatch(
    /security line/,
  );
  expect(
    lockReason(
      change("commit:f6", "Soon", { classification: { embargoed: true, excluded: true } }),
    ),
  ).toMatch(/Embargoed/);
});

test("an exclusion can be undone only when a person made it", () => {
  const excluded = change("commit:d4", "Draft", { classification: { excluded: true } });
  expect(lockReason(excluded)).toMatch(/labels or a rule/);
  expect(lockReason(excluded, [{ kind: "exclude", changeId: "commit:d9" }])).toMatch(
    /labels or a rule/,
  );
  expect(lockReason(excluded, [{ kind: "exclude", changeId: "commit:d4" }])).toBeUndefined();
});

test("neighbour stops at the first and last column", () => {
  expect(neighbour("public", -1)).toBeUndefined();
  expect(neighbour("public", 1)).toBe("folded");
  expect(neighbour("excluded", 1)).toBeUndefined();
});
