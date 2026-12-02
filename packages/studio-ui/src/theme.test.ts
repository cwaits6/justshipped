// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");
const MINT = /#3ee08f/i;

test("Mint is the dark theme's accent and never appears in the light theme", () => {
  const theme = read("./theme.css");
  const [dark, light] = theme.split('[data-theme="light"]');
  expect(dark).toMatch(/--accent: #3ee08f/);
  expect(light).toBeDefined();
  expect(light).not.toMatch(MINT);
  expect(light).toMatch(/--accent: #0a7f4a/);
});

test("the accent is used only for the main action and focus rings", () => {
  const css = read("./app.css");
  expect(css).not.toMatch(MINT);
  const rules = css.split("}").filter((rule) => rule.includes("var(--accent)"));
  expect(rules.map((rule) => rule.split("{")[0]?.trim())).toEqual([
    ":focus-visible",
    "button.primary",
  ]);
  expect(css).not.toMatch(/(^|[^-])color: var\(--accent\)/);
});
