// SPDX-License-Identifier: Apache-2.0
import { Config, type Ctx, defineSourcePlugin } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../config";
import type { ResolvedRange } from "../range";
import { SourceError } from "./errors";
import { collect } from "./pipeline";

const range: ResolvedRange = {
  from: null,
  to: "HEAD",
  version: "1.0.0",
  prerelease: false,
  mode: "untagged",
  paths: [],
};
const ctx: Ctx = {
  cwd: "/repo",
  fetch: () => Promise.reject(new Error("no network in tests")),
  env: () => undefined,
  signal: new AbortController().signal,
  logger: { debug() {}, info() {}, warn() {}, error() {} },
};
const failing = defineSourcePlugin({
  id: "pebble-tickets",
  kind: "source",
  version: "0.0.0",
  settings: z.object({ project: z.string() }),
  async collect() {
    throw new Error("tracker unavailable");
  },
});

function run(sources: unknown[]) {
  const config = Config.parse({ app: { name: "Pebble" }, sources });
  return collect([failing], config, range, ctx, "justshipped.config.yaml");
}

describe("collect", () => {
  it("rejects a source naming a plugin that is not available as a config error", async () => {
    await expect(run([{ plugin: "git" }])).rejects.toThrow(ConfigError);
  });

  it("rejects settings the plugin does not accept as a config error", async () => {
    await expect(run([{ plugin: "pebble-tickets" }])).rejects.toThrow(ConfigError);
  });

  it("reports a plugin that fails to collect as a source error", async () => {
    const error = run([{ plugin: "pebble-tickets", project: "PEB" }]);
    await expect(error).rejects.toThrow(SourceError);
    await expect(error).rejects.toThrow(/pebble-tickets.*tracker unavailable/);
  });
});
