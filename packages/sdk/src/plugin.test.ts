// SPDX-License-Identifier: Apache-2.0
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  defineSourcePlugin,
  defineTargetPlugin,
  PartlyPublishedError,
  partlyPublished,
} from "./plugin";

describe("define*Plugin", () => {
  it("types callback settings from the schema", async () => {
    const source = defineSourcePlugin({
      id: "example",
      kind: "source",
      version: "0.0.0",
      settings: z.object({ repo: z.string() }),
      async collect(_ctx, _range, settings) {
        expectTypeOf(settings).toEqualTypeOf<{ repo: string }>();
        // A typo here must fail typecheck: `settings.rpo` is not a property.
        return settings.repo === "example/pebble" ? [] : [];
      },
    });
    expect(source.kind).toBe("source");

    // Plugin-specific extras survive with their concrete types.
    const withExtras = defineSourcePlugin({
      id: "extras",
      kind: "source",
      version: "0.0.0",
      settings: z.object({}),
      homepage: "https://pebble.example.com/plugins/extras",
      async collect() {
        return [];
      },
    });
    expectTypeOf(withExtras.homepage).toEqualTypeOf<"https://pebble.example.com/plugins/extras">();

    const target = defineTargetPlugin({
      id: "folder",
      kind: "target",
      version: "0.0.0",
      settings: z.object({ dir: z.string() }),
      capabilities: { drafts: true, approval: false, media: "none", channels: [] },
      async plan(_ctx, _bundle, settings) {
        return { summary: `copy to ${settings.dir}`, actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
    });
    expect(target.capabilities.drafts).toBe(true);
  });
});

describe("partlyPublished", () => {
  const made = {
    links: [{ label: "Draft", url: "https://pebble.example.com/c1" }],
    ids: { campaign: "c1" },
  };

  it("reads what a PartlyPublishedError made, by its shape", () => {
    expect(partlyPublished(new PartlyPublishedError("failed", made))).toEqual(made);
    // From another copy of the SDK: the same name and shape.
    const copy = Object.assign(new Error("failed"), { name: "PartlyPublishedError", made });
    expect(partlyPublished(copy)).toEqual(made);
  });

  it("keeps only well-formed links and string ids, and ignores other errors", () => {
    const odd = Object.assign(new Error("x"), {
      name: "PartlyPublishedError",
      made: { links: [{ label: 1 }, { label: "a", url: "u" }], ids: { a: "1", b: 2 } },
    });
    expect(partlyPublished(odd)).toEqual({ links: [{ label: "a", url: "u" }], ids: { a: "1" } });
    expect(partlyPublished(new Error("x"))).toBeUndefined();
    expect(partlyPublished("x")).toBeUndefined();
    const none = Object.assign(new Error("x"), { name: "PartlyPublishedError" });
    expect(partlyPublished(none)).toBeUndefined();
  });
});
