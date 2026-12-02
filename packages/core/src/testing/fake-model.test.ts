// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fakeModel } from "./fake-model";

const noop = () => {};
const ctx: Ctx = {
  logger: { debug: noop, info: noop, warn: noop, error: noop },
  fetch: () => {
    throw new Error("no network in tests");
  },
  env: () => undefined,
  cwd: "/",
  signal: new AbortController().signal,
};

const Item = z.object({ title: z.string(), kind: z.enum(["feature", "fix"]) });

describe("fakeModel", () => {
  it("round-trips a structured request and records it", async () => {
    const canned = { title: "Streak freeze", kind: "feature" as const };
    const fake = fakeModel(() => ({ object: canned }));
    const req = {
      model: "pebble-small",
      system: "Classify.",
      prompt: "feat: add streak freeze",
      schema: Item,
    };
    const result = await fake.complete(ctx, req, {});

    expect(fake.id).toBe("fake");
    expect(result.object).toEqual(canned);
    expect(fake.calls).toEqual([req]);
    expect(result.usage).toEqual({
      input: Math.ceil(req.prompt.length / 4),
      output: Math.ceil(JSON.stringify(canned).length / 4),
    });
  });

  it("returns the canned object without applying the schema's transforms", async () => {
    const Shouted = z.object({ title: z.string().transform((title) => `${title}!`) });
    const fake = fakeModel(() => ({ object: { title: "Pebble" } }));
    const result = await fake.complete(
      ctx,
      { model: "m", system: "s", prompt: "p", schema: Shouted },
      {},
    );
    expect(result.object).toEqual({ title: "Pebble" });
  });

  it("rejects a canned object that does not match the schema", async () => {
    const fake = fakeModel(() => ({ object: { title: "Streak freeze", kind: "chore" } }));
    await expect(
      fake.complete(ctx, { model: "m", system: "s", prompt: "p", schema: Item }, {}),
    ).rejects.toThrow(/does not match the schema: kind/);
    expect(fake.calls).toHaveLength(1);
  });

  it("returns text with usage from its JSON length", async () => {
    const fake = fakeModel((req) => ({ text: `Echo: ${req.prompt}` }));
    const result = await fake.complete(ctx, { model: "m", system: "s", prompt: "hello" }, {});
    expect(result.text).toBe("Echo: hello");
    expect(result.usage).toEqual({ input: 2, output: Math.ceil('"Echo: hello"'.length / 4) });
  });
});
