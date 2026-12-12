// SPDX-License-Identifier: Apache-2.0
import { describe, expect, expectTypeOf, it } from "vitest";
import { z } from "zod";
import {
  type ChannelListing,
  type Ctx,
  defineSourcePlugin,
  defineTargetPlugin,
  defineVoicePlugin,
  PartlyPublishedError,
  partlyPublished,
  type TargetPlugin,
} from "./plugin";

describe("defineVoicePlugin", () => {
  it("types the settings and answers audio", async () => {
    const voice = defineVoicePlugin({
      id: "pebble-voice",
      kind: "voice",
      version: "0.0.0",
      settings: z.object({ api_key_env: z.string() }),
      async speak(_ctx, req, settings) {
        expectTypeOf(settings).toEqualTypeOf<{ api_key_env: string }>();
        return {
          audio: new TextEncoder().encode(req.text),
          mime: "audio/mpeg",
          durationMs: 1000,
          model: "pebble-tts",
        };
      },
    });
    expect(voice.kind).toBe("voice");
  });
});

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
    // A target that lists nothing is still a target.
    expectTypeOf(target.listChannels).toEqualTypeOf<TargetPlugin["listChannels"]>();
    expect(target.listChannels).toBeUndefined();
  });

  it("lets a scheduler target list the channels its key can see", async () => {
    const scheduler = defineTargetPlugin({
      id: "pebble-scheduler",
      kind: "target",
      version: "0.0.0",
      settings: z.object({ workspace_id: z.string() }),
      capabilities: { drafts: true, approval: false, media: "none", channels: ["x"] },
      async plan() {
        return { summary: "", actions: [] };
      },
      async publish() {
        return { links: [], ids: {} };
      },
      // The entry as written: the ids being looked up may be missing, so it is not `settings`.
      async listChannels(_ctx, settings) {
        expectTypeOf(settings).toEqualTypeOf<Readonly<Record<string, unknown>>>();
        return {
          groups: [
            {
              label: "Pebble",
              settings: { workspace_id: "ws1" },
              channels: [{ id: "acc-x", name: "Pebble", network: "twitter", channel: "x" }],
            },
          ],
        };
      },
    });
    const listing = await scheduler.listChannels({} as Ctx, {});
    expectTypeOf(listing).toEqualTypeOf<ChannelListing>();
    expect(listing.groups[0]?.channels[0]?.id).toBe("acc-x");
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
