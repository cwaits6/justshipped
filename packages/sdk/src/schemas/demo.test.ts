// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { Config } from "./config";
import { DemoFlow, DemoStep, isDemoSelector } from "./demo";
import { Item, Override } from "./release";

describe("recorded demos in the config", () => {
  it("are off by default, and so is the voice-over", () => {
    const config = Config.parse({});
    expect(config.outputs.demos).toEqual({
      flows: [],
      from_pull_requests: false,
      max_per_run: 3,
      max_seconds: 8,
    });
    expect(config.outputs.video.voice_over).toBeUndefined();
  });

  it("takes flows with unique ids, and a voice-over plugin with its key by env var name", () => {
    const config = Config.parse({
      outputs: {
        demos: {
          flows: [
            {
              id: "new-habit",
              description: "Add a habit from the list",
              steps: [{ goto: "/habits" }, { click: "text=New habit" }],
            },
          ],
        },
        video: { voice_over: { plugin: "pebble-voice", settings: { api_key_env: "VOICE_KEY" } } },
      },
    });
    expect(config.outputs.demos.flows[0]?.id).toBe("new-habit");
    expect(config.outputs.video.voice_over?.plugin).toBe("pebble-voice");
    const twice = { id: "a", steps: [{ wait: 1 }] };
    expect(() => Config.parse({ outputs: { demos: { flows: [twice, twice] } } })).toThrow(
      /flow id twice/,
    );
  });

  it("refuses a flow over the limits or with an id a model could not name plainly", () => {
    const steps = Array.from({ length: 13 }, () => ({ wait: 1 }));
    expect(DemoFlow.safeParse({ id: "a", steps }).success).toBe(false);
    expect(DemoFlow.safeParse({ id: "a", steps: [] }).success).toBe(false);
    expect(DemoFlow.safeParse({ id: "New Habit", steps: [{ wait: 1 }] }).success).toBe(false);
    expect(DemoFlow.safeParse({ id: "a", steps: [{ wait: 1 }], run: "x" }).success).toBe(false);
  });
});

describe("DemoStep", () => {
  it("takes exactly one known key per step", () => {
    expect(DemoStep.safeParse({ goto: "/habits?tab=week#top" }).success).toBe(true);
    expect(DemoStep.safeParse({ fill: { selector: "#name", value: "Drink water" } }).success).toBe(
      true,
    );
    expect(DemoStep.safeParse({ goto: "/a", click: "#b" }).success).toBe(false);
    expect(DemoStep.safeParse({ press: "Enter" }).success).toBe(false);
    expect(DemoStep.safeParse({ fill: { selector: "#a", value: "x", delay: 1 } }).success).toBe(
      false,
    );
  });

  it("allows CSS and the css, text, role and data-testid engines only", () => {
    for (const ok of [
      'input[name="email"]',
      "button.primary:has-text('Add')",
      "text=New habit",
      "role=button[name='Add habit']",
      "data-testid=add-habit",
      "css=main >> text=Add",
      '[data-label=">> >>"]',
      "text='a >> b' >> css=button",
      "*css=li >> text=Water",
    ]) {
      expect(isDemoSelector(ok), ok).toBe(true);
    }
    for (const bad of [
      "internal:text=x",
      "xpath=//a",
      "//a",
      "../a",
      "_react=App",
      "_vue=App",
      "nth=0",
      "css=a >> internal:control=enter-frame",
      "",
      "a\nb",
      "*xpath=//button",
      "*//a",
      "(//button)[1]",
      "css=main >> *xpath=//a",
      "css=main >> (//a)",
    ]) {
      expect(isDemoSelector(bad), bad).toBe(false);
    }
  });
});

describe("the bundle's demo records", () => {
  it("an item names a flow or a change, never steps", () => {
    const base = {
      id: "item:pr:github:12",
      title: "Add a habit",
      summary: "",
      kind: "new",
      importance: 4,
      audience: "public",
      changeIds: ["pr:github:12"],
    };
    expect(Item.safeParse({ ...base, demo: { flow: "new-habit" } }).success).toBe(true);
    expect(Item.safeParse({ ...base, demo: { changeId: "pr:github:12" } }).success).toBe(true);
    expect(
      Item.safeParse({ ...base, demo: { flow: "new-habit", steps: [{ goto: "/" }] } }).success,
    ).toBe(false);
    expect(Override.parse({ kind: "drop-demo", itemId: "item:pr:github:12" })).toEqual({
      kind: "drop-demo",
      itemId: "item:pr:github:12",
    });
  });
});
