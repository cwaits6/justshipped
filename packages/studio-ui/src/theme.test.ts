// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { contrastRatio } from "./settings/contrast.js";

const read = (name: string) => readFileSync(new URL(name, import.meta.url), "utf8");

function tokens(block: string): Record<string, string> {
  return Object.fromEntries(
    [...block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((match) => [
      match[1] as string,
      (match[2] as string).trim(),
    ]),
  );
}

const theme = read("./theme.css");
const [lightBlock, darkBlock] = theme.split('[data-theme="dark"]');
const light = tokens(lightBlock ?? "");
// The dark theme changes some tokens and keeps the rest.
const dark = { ...light, ...tokens(darkBlock ?? "") };

/** Text and the backgrounds it sits on: each pair must reach WCAG AA (4.5:1). */
const TEXT_PAIRS: [string, string][] = [
  ["text", "canvas"],
  ["text", "surface"],
  ["text", "surface-2"],
  ["text", "selection"],
  ["muted", "canvas"],
  ["muted", "surface"],
  ["muted", "surface-2"],
  ["muted", "sunken"],
  ["faint", "surface"],
  ["on-accent", "accent"],
  ["on-accent", "accent-hover"],
  ["accent-text", "surface"],
  ["accent-text", "canvas"],
  ["rail-text", "rail"],
  ["rail-text", "rail-on"],
  ["rail-muted", "rail"],
  ["rail-strong", "rail-on"],
  ["rail-mint", "rail"],
  ["ok-text", "ok-bg"],
  ["edited-text", "edited-bg"],
  ["look-text", "look-bg"],
  ["look-text", "surface"],
  ["error", "surface"],
  ["pv-text", "pv-bg"],
  ["pv-muted", "pv-bg"],
  ["pv-muted", "pv-soft"],
];

test.each([
  ["light", light],
  ["dark", dark],
])("every text color in the %s theme reaches WCAG AA on its background", (_, values) => {
  const failing: string[] = [];
  for (const [fg, bg] of TEXT_PAIRS) {
    const ratio = contrastRatio(values[fg] ?? "", values[bg] ?? "");
    expect(ratio, `--${fg} on --${bg}`).toBeDefined();
    if ((ratio ?? 0) < 4.5) failing.push(`--${fg} on --${bg}: ${ratio?.toFixed(2)}`);
  }
  expect(failing).toEqual([]);
});

test.each([
  ["light", light],
  ["dark", dark],
])("form borders and the focus ring are visible in the %s theme (3:1)", (_, values) => {
  for (const [fg, bg] of [
    ["control-line", "surface"],
    ["focus", "canvas"],
    ["focus", "surface"],
  ] as const) {
    expect(contrastRatio(values[fg] ?? "", values[bg] ?? ""), `--${fg} on --${bg}`).toBeGreaterThan(
      3,
    );
  }
});

test("deep mint is the light accent; mint the dark one and the rail's", () => {
  expect(light.accent).toBe("#0a7f4a");
  expect(dark.accent).toBe("#3ee08f");
  expect(light["rail-mint"]).toBe("#3ee08f");
});

test("every color in the components comes from a token", () => {
  const css = read("./app.css");
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i);
});

test("the accent is used only for the main action, selection and focus", () => {
  const css = read("./app.css");
  const selectors = css
    .split("}")
    .filter((rule) => /var\(--(accent|focus)\)/.test(rule))
    .map((rule) => (rule.split("{")[0] ?? "").replace(/\/\*[\s\S]*?\*\//g, "").trim());
  expect(selectors).toEqual([
    ":focus-visible",
    "button.primary",
    'input[type="checkbox"]',
    '.seg button[aria-pressed="true"]',
    ".rewrite-bar.pending",
    // The chosen image design (selection) and the one the keyboard is on (focus).
    ".design input:checked + .design-thumb",
    ".design input:focus-visible + .design-thumb",
    // The template editor's chosen run of words and brand color (selection), and focus.
    ".slot-list li.on",
    ".swatch:has(input:checked)",
    ".swatch:has(input:focus-visible)",
  ]);
});
