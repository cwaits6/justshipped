// SPDX-License-Identifier: Apache-2.0
import { UNSURE_SENTENCES as SDK_SENTENCES } from "@justshipped/sdk";
import { expect, test } from "vitest";
import { release } from "../testing/fixtures.js";
import { leftOutRows, UNSURE_SENTENCES, unsureRows } from "./lists.js";

test("the studio's unsure sentences are the sdk's, word for word", () => {
  expect(UNSURE_SENTENCES).toEqual(SDK_SENTENCES);
});

test("an old bundle has no lists; a recorded one has rows with plain titles", () => {
  const bundle = release();
  expect(leftOutRows(bundle)).toBeUndefined();
  expect(unsureRows(bundle)).toBeUndefined();
  bundle.leftOut = [
    { changeId: "commit:c3", kind: "internal", reason: "Chore commits are internal." },
  ];
  bundle.unsure = [{ changeId: "commit:b2", reason: "short-subject", by: "rule" }];
  expect(leftOutRows(bundle)).toEqual([
    {
      changeId: "commit:c3",
      title: "Bump the build tooling",
      reason: "Chore commits are internal.",
    },
  ]);
  expect(unsureRows(bundle)).toEqual([
    {
      changeId: "commit:b2",
      title: "Fix a typo in the settings screen",
      reason: UNSURE_SENTENCES["short-subject"],
    },
  ]);
});

test("never unsure: a security, excluded or label-decided change, even in a hand-edited record", () => {
  const bundle = release();
  bundle.unsure = [
    { changeId: "commit:d4", reason: "unclear", by: "model" },
    { changeId: "commit:e5", reason: "unclear", by: "model" },
  ];
  expect(unsureRows(bundle)).toEqual([]);
});

test("a no-item entry stays only while its change has no item", () => {
  const bundle = release();
  const [first] = bundle.changes;
  if (first === undefined) throw new Error("the fixture has no changes");
  bundle.leftOut = [
    { changeId: first.id, kind: "no-item", reason: "No item in the notes was made from it." },
  ];
  delete first.itemId;
  expect(leftOutRows(bundle)?.map((row) => row.changeId)).toEqual([first.id]);
  first.itemId = "item-1";
  expect(leftOutRows(bundle)).toEqual([]);
});
