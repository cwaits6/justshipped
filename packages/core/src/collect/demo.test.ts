// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { demoBlock } from "./demo";

const STEPS = [
  { goto: "/habits" },
  { click: "text=New habit" },
  { fill: { selector: 'input[name="name"]', value: "Drink water" } },
  { wait: 500 },
  { scroll: 400 },
];

const LINED = `Adds a quicker way to start a habit.

demo:
  - goto: /habits
  - click: text=New habit
  - fill: { selector: 'input[name="name"]', value: Drink water }
  - wait: 500
  - scroll: 400

screenshot: /habits`;

describe("demoBlock", () => {
  it("reads a demo: block of indented steps", () => {
    expect(demoBlock(LINED)).toEqual(STEPS);
    expect(demoBlock(LINED.replaceAll("\n", "\r\n"))).toEqual(STEPS);
  });

  it("reads a fenced demo block", () => {
    const body = [
      "Adds a quicker way to start a habit.",
      "",
      "```demo",
      "- goto: /habits",
      "- click: text=New habit",
      "- fill:",
      "    selector: 'input[name=\"name\"]'",
      "    value: Drink water",
      "- wait: 500",
      "- scroll: 400",
      "```",
    ].join("\n");
    expect(demoBlock(body)).toEqual(STEPS);
  });

  it("gives nothing for a body without a block, or with two", () => {
    expect(demoBlock(undefined)).toBeUndefined();
    expect(demoBlock("Adds a demo mode: try it.")).toBeUndefined();
    expect(demoBlock(`${LINED}\n\n${LINED}`)).toBeUndefined();
    // A `demo:` line inside another fenced block is an example, not a block.
    expect(demoBlock(`\`\`\`yaml\ndemo:\n  - goto: /habits\n\`\`\``)).toBeUndefined();
  });

  it("drops a block with any fault whole, never in part", () => {
    const one = (step: string) => demoBlock(`demo:\n  - goto: /habits\n  - ${step}`);
    for (const step of [
      // Unknown steps and keys.
      "press: Enter",
      "evaluate: document.cookie",
      "goto: /habits\n    extra: 1",
      "{ click: '#a', fill: { selector: '#b', value: x } }",
      // Paths off the preview.
      "goto: //evil.example.net/x",
      "goto: https://evil.example.net/",
      "goto: javascript:alert(1)",
      "goto: /a/../../admin",
      "goto: /%2e%2e/admin",
      "goto: /a%2Fb",
      "goto: '/a\\\\b'",
      // Selector engines other than CSS, text, role and test ids.
      "click: internal:text=x",
      "click: xpath=//a",
      "click: //a",
      "click: '_react=App'",
      "click: 'css=a >> internal:control=enter-frame'",
      // Values and numbers out of range.
      `fill: { selector: '#a', value: '\${process.env.SECRET}' }`,
      `fill: { selector: '#a', value: '${"x".repeat(201)}' }`,
      "wait: 60000",
      "wait: -1",
      "scroll: 1e9",
      "wait: '500'",
    ]) {
      expect(one(step), step).toBeUndefined();
    }
  });

  it("refuses YAML aliases, repeated keys, more than 12 steps and a block over 4 KB", () => {
    expect(demoBlock("demo:\n  - &a { goto: /habits }\n  - *a")).toBeUndefined();
    expect(
      demoBlock("demo:\n  - fill: { selector: '#a', selector: '#b', value: x }"),
    ).toBeUndefined();
    const many = Array.from({ length: 13 }, () => "  - wait: 1").join("\n");
    expect(demoBlock(`demo:\n${many}`)).toBeUndefined();
    const twelve = Array.from({ length: 12 }, () => "  - wait: 1").join("\n");
    expect(demoBlock(`demo:\n${twelve}`)).toHaveLength(12);
    const long = `demo:\n  - wait: 1\n  # ${"x".repeat(5000)}`;
    expect(demoBlock(long)).toBeUndefined();
  });

  it("refuses a block that is not a list of steps", () => {
    expect(demoBlock("demo:\n  goto: /habits")).toBeUndefined();
    expect(demoBlock("demo:")).toBeUndefined();
    expect(demoBlock("```demo\n- goto: /habits\nother: 1\n```")).toBeUndefined();
  });
});
