// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkReadiness, readBundle } from "@justshipped/core";
import { writeLaunchFixture } from "@justshipped/core/testing/launch";
import { Config, defineTargetPlugin } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { noNetwork, testApp } from "./test-helpers";

/** Stands in for the Typefully plugin: the same id and key setting, and no network. */
const typefully = defineTargetPlugin({
  id: "typefully",
  kind: "target",
  version: "0.0.0",
  settings: z.object({
    social_set_id: z.string(),
    api_key_env: z.string().default("TYPEFULLY_API_KEY"),
  }),
  capabilities: { drafts: true, approval: false, media: "none", channels: [] },
  async plan() {
    return { summary: "Make drafts", actions: [] };
  },
  async publish() {
    return { links: [], ids: {} };
  },
});

let cwd: string;
beforeEach(async () => {
  cwd = await realpath(await mkdtemp(join(tmpdir(), "justshipped-studio-check-")));
});
afterEach(() => rm(cwd, { recursive: true, force: true }));

async function studioFor(ready: boolean) {
  const fixture = await writeLaunchFixture(cwd, { ready });
  const config = Config.parse(
    JSON.parse(await readFile(join(cwd, "justshipped.config.json"), "utf8")),
  );
  const env = (name: string) => fixture.env[name];
  const app = testApp({
    cwd,
    config,
    plugins: [typefully],
    assets: { "index.html": "<!doctype html><title>Studio</title>" },
    env,
    fetch: noNetwork,
  });
  return { app, fixture, config, env };
}

describe("GET /api/bundles/:version/check", () => {
  it("answers the same list as justshipped check, and changes nothing", async () => {
    const { app, fixture, config, env } = await studioFor(false);
    const before = await readFile(join(fixture.dir, "release.json"), "utf8");
    const response = await app.request(`/api/bundles/${fixture.version}/check`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { findings } = (await response.json()) as { findings: { id: string }[] };
    const expected = await checkReadiness({
      dir: fixture.dir,
      bundle: await readBundle(fixture.dir),
      config,
      plugins: [typefully],
      env,
    });
    expect(findings).toEqual(expected);
    expect(findings.map((finding) => finding.id)).toContain("destination-credentials");
    expect(await readFile(join(fixture.dir, "release.json"), "utf8")).toBe(before);
  });

  it("answers an empty list for a launch that is ready", async () => {
    const { app, fixture } = await studioFor(true);
    const response = await app.request(`/api/bundles/${fixture.version}/check`);
    expect(await response.json()).toEqual({ findings: [] });
  });
});

describe("GET /api/bundles/:version/check, with a secret in release.json", () => {
  it("refuses to send it to the browser", async () => {
    const { app, fixture } = await studioFor(false);
    const path = join(fixture.dir, "release.json");
    const text = await readFile(path, "utf8");
    await writeFile(
      path,
      text.replace(
        '"title": "Streak levels"',
        '"title": "ghp_abcdefghijklmnopqrstuvwxyz0123456789"',
      ),
    );
    const response = await app.request(`/api/bundles/${fixture.version}/check`);
    expect(response.status).toBe(409);
    expect(await response.text()).not.toContain("ghp_");
  });
});
