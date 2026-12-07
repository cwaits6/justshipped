// SPDX-License-Identifier: Apache-2.0
// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { Learned } from "../api.js";
import { postsText, usedText, WhatWorked } from "./WhatWorked.js";

afterEach(() => cleanup());

const learned = (on: boolean, file: Learned["learned"]): Learned => ({
  path: "justshipped.learned.json",
  on,
  learned: file,
  names: { streaks: "Streaks" },
  notes: [],
});

test("lists each area and kind with its verdict and numbers", () => {
  render(
    <WhatWorked
      learned={learned(true, {
        updatedAt: "2026-11-30T12:00:00.000Z",
        releases: 3,
        areas: {
          streaks: { use: { ratio: 1.35, releases: 3 }, verdict: "up" },
          billing: { posts: { ratio: 0.6, releases: 2 }, verdict: "down" },
        },
        kinds: { fixed: { verdict: "none" } },
      })}
    />,
  );
  const panel = screen.getByRole("region", { name: "What worked" });
  expect(panel.textContent).toContain("From 3 earlier releases");
  expect(panel.textContent).toContain("Ranking moves an item at most one step from this.");
  const rows = [...panel.querySelectorAll("li")].map((li) => li.textContent);
  expect(rows).toEqual([
    "Streaks: Did well · +35% use over 3 releases",
    "billing: Did poorly · posts 0.6× the average when it led (2)",
    "Fixes: No clear signal",
  ]);
});

test("says ranking does not use it when learning is off, and hides with no file", () => {
  const { rerender } = render(
    <WhatWorked
      learned={learned(false, {
        updatedAt: "2026-11-30T12:00:00.000Z",
        releases: 1,
        areas: {},
        kinds: {},
      })}
    />,
  );
  expect(screen.getByRole("region", { name: "What worked" }).textContent).toContain(
    "turn on outputs.learn_from_engagement",
  );
  rerender(<WhatWorked learned={learned(false, null)} />);
  expect(screen.queryByRole("region", { name: "What worked" })).toBeNull();
});

test("words the numbers plainly", () => {
  expect(usedText({ ratio: 0.8, releases: 1 })).toBe("-20% use over 1 release");
  expect(postsText({ ratio: 1.4, releases: 2 })).toBe("posts 1.4× the average when it led (2)");
});

test("labels an unnamed area by its id, even one named like an Object property", () => {
  render(
    <WhatWorked
      learned={learned(true, {
        updatedAt: "2026-11-30T12:00:00.000Z",
        releases: 1,
        areas: { constructor: { use: { ratio: 1.2, releases: 1 }, verdict: "up" as const } },
        kinds: {},
      })}
    />,
  );
  const rows = [...screen.getByRole("region", { name: "What worked" }).querySelectorAll("li")];
  expect(rows.map((li) => li.textContent)).toEqual([
    "constructor: Did well · +20% use over 1 release",
  ]);
});
