// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertSafeAppId, mergeOverride } from "./apps";
import { ConfigError } from "./errors";
import { configApps, loadConfig } from "./load";

let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "pebble-apps-"));
  execFileSync("git", ["init", "--quiet"], { cwd, stdio: "ignore" });
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
});

const TOP = `app:
  name: Pebble
  site: https://pebble.example.com
voice:
  tone: warm and plain
release:
  paths: [shared]
  docs_paths: [docs]
  untagged:
    mode: bundle
apps:
  - id: pebble-web
    app:
      name: Pebble for the web
    release:
      tag_pattern: pebble-web@*
      paths: [apps/web]
  - id: pebble-mobile
    app:
      site: https://pebble.example.com/mobile
    release:
      tag_pattern: pebble-mobile@*
      paths: [apps/mobile]
    outputs:
      bundle_dir: mobile-releases
    model:
      max_estimated_cost: 0.25
`;

async function write(text: string): Promise<void> {
  await writeFile(join(cwd, "justshipped.config.yaml"), text);
}

async function problems(options: Parameters<typeof loadConfig>[0]): Promise<readonly string[]> {
  const error = await loadConfig(options).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ConfigError);
  return (error as ConfigError).problems;
}

describe("loading one app of an apps: list", () => {
  it("merges the app's overrides into the top level and inherits the rest", async () => {
    await write(TOP);
    const web = await loadConfig({ cwd, app: "pebble-web" });
    expect(web.app).toBe("pebble-web");
    expect(web.apps).toEqual(["pebble-web", "pebble-mobile"]);
    expect(web.config.app.name).toBe("Pebble for the web");
    expect(web.config.app.site).toBe("https://pebble.example.com");
    expect(web.config.voice.tone).toBe("warm and plain");
    // A list replaces; a nested setting merges.
    expect(web.config.release.paths).toEqual(["apps/web"]);
    expect(web.config.release.docs_paths).toEqual(["docs"]);
    expect(web.config.release.untagged.mode).toBe("bundle");
    expect(web.config.release.tag_pattern).toBe("pebble-web@*");
    expect(web.config.outputs.bundle_dir).toBe("releases/pebble-web");
    expect(web.config.model.max_estimated_cost).toBeUndefined();
    expect("apps" in web.config).toBe(false);

    const mobile = await loadConfig({ cwd, app: "pebble-mobile" });
    expect(mobile.config.app.name).toBe("Pebble");
    expect(mobile.config.app.site).toBe("https://pebble.example.com/mobile");
    expect(mobile.config.outputs.bundle_dir).toBe("mobile-releases");
    expect(mobile.config.model.max_estimated_cost).toBe(0.25);
  });

  it("puts the app's id in the marker ref, so apps never share a marker", async () => {
    await write(TOP);
    expect((await loadConfig({ cwd, app: "pebble-web" })).config.release.untagged.marker_ref).toBe(
      "justshipped/pebble-web/last",
    );
    await write(
      TOP.replace("    mode: bundle\n", "    mode: bundle\n    marker_ref: notes/{app}/{app}\n"),
    );
    expect(
      (await loadConfig({ cwd, app: "pebble-mobile" })).config.release.untagged.marker_ref,
    ).toBe("notes/pebble-mobile/pebble-mobile");
  });

  it("puts each app's bundles under <bundle_dir>/<id> by default", async () => {
    await write(`outputs:\n  bundle_dir: notes/\n${TOP.slice(TOP.indexOf("apps:"))}`);
    expect((await loadConfig({ cwd, app: "pebble-web" })).config.outputs.bundle_dir).toBe(
      "notes/pebble-web",
    );
  });

  it("refuses bundle folders that are the same, nested, or the top-level one", async () => {
    const base = "apps:\n  - id: pebble-web\n  - id: pebble-mobile\n";
    await write(`${base}    outputs: { bundle_dir: releases/pebble-web }\n`);
    expect((await problems({ cwd, app: "pebble-web" }))[0]).toMatch(
      /^apps\[1\]\.outputs\.bundle_dir: the same folder as app pebble-web's, or inside it, so one app's files could overwrite the other's \(line 3/,
    );
    await write(`${base}    outputs: { bundle_dir: releases/pebble-web/beta }\n`);
    expect(await problems({ cwd, app: "pebble-web" })).toHaveLength(1);
    await write(`${base}    outputs: { bundle_dir: releases }\n`);
    expect((await problems({ cwd, app: "pebble-web" })).join("\n")).toContain(
      "apps[1].outputs.bundle_dir: an app's bundles need their own folder, not the top-level outputs.bundle_dir",
    );
  });

  it("refuses folders that differ only in case, one folder on a case-insensitive disk", async () => {
    const base = "apps:\n  - id: pebble-web\n  - id: pebble-mobile\n";
    await write(`${base}    outputs: { bundle_dir: Releases/Pebble-Web }\n`);
    expect((await problems({ cwd, app: "pebble-web" }))[0]).toContain(
      "apps[1].outputs.bundle_dir: the same folder as app pebble-web's",
    );
    await write(`${base}    outputs: { bundle_dir: RELEASES }\n`);
    expect((await problems({ cwd, app: "pebble-web" })).join("\n")).toContain(
      "not the top-level outputs.bundle_dir",
    );
  });

  it("refuses a config with apps when no app is picked, naming the apps", async () => {
    await write(TOP);
    expect(await problems({ cwd })).toEqual([
      "apps: this config lists 2 apps (pebble-web, pebble-mobile), and this command runs on one config for one app. generate and check take --app <id>; for the others, use a config for one app with --config.",
    ]);
  });

  it("refuses an unknown app, listing the apps", async () => {
    await write(TOP);
    expect(await problems({ cwd, app: "pebble-tablet" })).toEqual([
      'apps: no app "pebble-tablet" in this config; its apps are pebble-web, pebble-mobile',
    ]);
  });

  it("loads the top level alone when asked to", async () => {
    await write(TOP);
    const top = await loadConfig({ cwd, apps: "top" });
    expect(top.apps).toEqual(["pebble-web", "pebble-mobile"]);
    expect(top.app).toBeUndefined();
    expect(top.config.app.name).toBe("Pebble");
    expect(top.config.release.paths).toEqual(["shared"]);
    expect("apps" in top.config).toBe(false);
    expect(await configApps({ cwd })).toEqual(["pebble-web", "pebble-mobile"]);
  });

  it("checks every app, whichever is picked, and shows a problem at the entry", async () => {
    await write(TOP.replace("      bundle_dir: mobile-releases", "      bundle_dir: ''"));
    expect((await problems({ cwd, app: "pebble-web" }))[0]).toMatch(
      /^apps\[1\]\.outputs\.bundle_dir: .* \(line 25, column \d+\)$/,
    );
  });
});

describe("a config with no apps: list", () => {
  it("loads exactly as before, with no app keys and whatever app is given", async () => {
    const text = TOP.slice(0, TOP.indexOf("apps:"));
    await write(text);
    const plain = await loadConfig({ cwd });
    expect("apps" in plain).toBe(false);
    expect("app" in plain).toBe(false);
    expect("apps" in plain.config).toBe(false);
    expect(await loadConfig({ cwd, app: "pebble-web" })).toEqual(plain);
    expect(await loadConfig({ cwd, apps: "top" })).toEqual(plain);
    expect(await configApps({ cwd })).toBeUndefined();
  });
});

describe("mergeOverride", () => {
  it("merges objects key by key and replaces lists and values", () => {
    expect(
      mergeOverride(
        { a: { b: 1, c: [1, 2] }, d: "x" },
        { a: { c: [3] }, d: undefined, e: { f: true } },
      ),
    ).toEqual({ a: { b: 1, c: [3] }, d: "x", e: { f: true } });
  });
});

describe("assertSafeAppId", () => {
  it.each(["../x", "a/b", ".hidden", "a..b", "", "Web", "a\\b"])(
    "refuses %j where it would become a path",
    (id) => {
      expect(() => assertSafeAppId(id)).toThrow("an app id must be lowercase letters");
    },
  );

  it("takes a plain id", () => {
    expect(() => assertSafeAppId("pebble-web")).not.toThrow();
  });
});
