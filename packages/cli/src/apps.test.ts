// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { KEY_ENV } from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "@justshipped/core/testing";
import type { ModelRequest } from "@justshipped/sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appsSummaryLine, stepSummaryTable } from "./generate";
import { type RunEnv, run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");

const APPS = `app:
  name: Pebble
  site: https://pebble.example.com
apps:
  - id: pebble-web
    app:
      name: Pebble for the web
    release:
      tag_pattern: pebble-web@*
      paths: [apps/web]
  - id: pebble-mobile
    app:
      name: Pebble mobile
    release:
      tag_pattern: pebble-mobile@*
      paths: [apps/mobile]
`;

const made: FixtureRepo[] = [];

async function repo(config = APPS): Promise<string> {
  const built = await buildFixtureRepo("monorepo-apps");
  made.push(built);
  await writeFile(join(built.dir, "justshipped.config.yaml"), config);
  return built.dir;
}

afterAll(async () => {
  for (const built of made) await built.cleanup();
});

function cli(cwd: string, args: readonly string[], env: RunEnv = {}) {
  return run(args, {
    cwd,
    now: () => NOW,
    fetch: () => Promise.reject(new Error("tests must not use the network")),
    getEnv: () => undefined,
    ...env,
  });
}

async function releaseJson(cwd: string, folder: string) {
  return JSON.parse(await readFile(join(cwd, folder, "release.json"), "utf8")) as {
    app: string;
    version: string;
    range: { from: string | null; to: string };
    changes: { title: string }[];
  };
}

const titles = (bundle: { changes: { title: string }[] }) =>
  bundle.changes.map((change) => change.title).sort();

describe("generate with an apps: list", () => {
  let cwd: string;
  let first: Awaited<ReturnType<typeof cli>>;
  beforeAll(async () => {
    cwd = await repo();
    first = await cli(cwd, ["generate", "--no-ai"]);
  }, 60_000);

  it("runs every app in one run, each into its own folder", async () => {
    expect(first.code).toBe(0);
    expect(first.stdout).toContain("── pebble-web ──");
    expect(first.stdout).toContain("── pebble-mobile ──");
    expect(first.stdout).toContain("2 apps: pebble-web ok, pebble-mobile ok");
    expect(await readdir(join(cwd, "releases"))).toEqual(
      expect.arrayContaining(["pebble-web", "pebble-mobile"]),
    );
    expect(existsSync(join(cwd, "releases", "1.1.0"))).toBe(false);
  });

  it("finds each app's previous release by its own tag pattern, past the other's tags", async () => {
    const web = await releaseJson(cwd, "releases/pebble-web/1.1.0");
    const mobile = await releaseJson(cwd, "releases/pebble-mobile/2.1.0");
    expect(web.app).toBe("Pebble for the web");
    expect(web.range).toMatchObject({ from: "pebble-web@1.0.0", to: "pebble-web@1.1.0" });
    expect(mobile.app).toBe("Pebble mobile");
    expect(mobile.range).toMatchObject({ from: "pebble-mobile@2.0.0", to: "pebble-mobile@2.1.0" });
  });

  it("counts only changes under each app's paths; a change to both is in both", async () => {
    const web = await releaseJson(cwd, "releases/pebble-web/1.1.0");
    const mobile = await releaseJson(cwd, "releases/pebble-mobile/2.1.0");
    expect(titles(web)).toEqual([
      "feat(web): add a habit calendar view",
      "feat: sync habit edits between web and mobile",
    ]);
    expect(titles(mobile)).toEqual([
      "feat: sync habit edits between web and mobile",
      "fix(mobile): keep reminders after a restart",
      "perf(mobile): cache habit lookups",
    ]);
  });

  it("runs only the apps picked with --app, which can be given more than once", async () => {
    const dir = await repo();
    const one = await cli(dir, ["generate", "--no-ai", "--app", "pebble-mobile"]);
    expect(one.code).toBe(0);
    expect(one.stdout).toContain("1 app: pebble-mobile ok");
    expect(existsSync(join(dir, "releases", "pebble-mobile", "2.1.0", "release.json"))).toBe(true);
    expect(existsSync(join(dir, "releases", "pebble-web"))).toBe(false);

    const both = await cli(dir, [
      "generate",
      "--no-ai",
      "--app",
      "pebble-mobile",
      "--app",
      "pebble-web",
    ]);
    // Config order, whatever order the flags came in.
    expect(both.stdout.indexOf("── pebble-web ──")).toBeLessThan(
      both.stdout.indexOf("── pebble-mobile ──"),
    );
    expect(both.code).toBe(0);
  });

  it("takes a range or --version for one picked app only", async () => {
    const dir = await repo();
    for (const args of [
      ["--version", "1.1.0"],
      ["--to", "pebble-web@1.1.0"],
      ["pebble-web@1.0.0..pebble-web@1.1.0"],
    ]) {
      const refused = await cli(dir, ["generate", "--no-ai", ...args]);
      expect(refused.code).toBe(1);
      expect(refused.stderr).toContain("pick that app with one --app <id>");
    }
    const one = await cli(dir, [
      "generate",
      "--no-ai",
      "--app",
      "pebble-web",
      "--from",
      "pebble-web@1.0.0",
      "--to",
      "pebble-web@1.1.0",
    ]);
    expect(one.code).toBe(0);
    expect(existsSync(join(dir, "releases", "pebble-web", "1.1.0", "release.json"))).toBe(true);
  });

  it("refuses an unknown --app, and --app on a config with no apps: list", async () => {
    const dir = await repo();
    const unknown = await cli(dir, ["generate", "--no-ai", "--app", "pebble-tablet"]);
    expect(unknown.code).toBe(2);
    expect(unknown.stderr).toContain(
      'no app "pebble-tablet" in the config; its apps are pebble-web, pebble-mobile',
    );
    expect(existsSync(join(dir, "releases"))).toBe(false);

    const single = await repo("app:\n  name: Pebble\nrelease:\n  tag_pattern: pebble-web@*\n");
    const refused = await cli(single, ["generate", "--no-ai", "--app", "pebble-web"]);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("--app needs a config with an apps: list");
  });

  it("reports why a config with apps: did not load, not that --app needs one", async () => {
    // Both apps in one folder: the config does not load.
    const broken = APPS.replace(
      "      name: Pebble mobile\n",
      "      name: Pebble mobile\n    outputs:\n      bundle_dir: releases/pebble-web\n",
    );
    const dir = await repo(broken);
    for (const name of ["generate", "check"]) {
      const result = await cli(
        dir,
        [name, "--no-ai", "--app", "pebble-web"].filter(
          (arg) => name === "generate" || arg !== "--no-ai",
        ),
      );
      expect(result.code).toBe(2);
      expect(result.stderr).not.toContain("--app needs");
      expect(result.stderr).toContain("one app's files could overwrite the other's");
    }
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });

  it("goes on past an app that fails, and says which one failed", async () => {
    const dir = await repo(
      APPS.replace(
        "tag_pattern: pebble-web@*",
        "tag_pattern: pebble-tablet@*\n      untagged: { mode: explicit }",
      ),
    );
    const result = await cli(dir, ["generate", "--no-ai"]);
    expect(result.code).toBe(4);
    expect(result.stdout).toContain("2 apps: pebble-web failed (exit 4), pebble-mobile ok");
    expect(result.stderr).toContain("[pebble-web]\njustshipped generate:");
    expect(existsSync(join(dir, "releases", "pebble-mobile", "2.1.0", "release.json"))).toBe(true);

    const json = JSON.parse((await cli(dir, ["generate", "--no-ai", "--json"])).stdout);
    expect(json.failed).toEqual(["pebble-web"]);
    expect(
      json.apps.map((app: { id: string; ok: boolean; code: number }) => [app.id, app.ok, app.code]),
    ).toEqual([
      ["pebble-web", false, 4],
      ["pebble-mobile", true, 0],
    ]);
    expect(json.apps[0].error).toContain("release.untagged.mode is explicit");
    expect(json.apps[1].result).toMatchObject({ app: "Pebble mobile", version: "2.1.0" });
  });

  it("adds a table to the GitHub step summary with apps, and writes none without", async () => {
    const dir = await repo();
    const summary = join(dir, "summary.md");
    const getEnv = (name: string) => (name === "GITHUB_STEP_SUMMARY" ? summary : undefined);
    expect((await cli(dir, ["generate", "--no-ai"], { getEnv })).code).toBe(0);
    expect(await readFile(summary, "utf8")).toBe(
      [
        "### justshipped generate",
        "",
        "| App | Version | Bundle | Result |",
        "| --- | --- | --- | --- |",
        "| pebble-web | 1.1.0 | releases/pebble-web/1.1.0 | ok |",
        "| pebble-mobile | 2.1.0 | releases/pebble-mobile/2.1.0 | ok |",
        "",
        "",
      ].join("\n"),
    );

    const single = await repo(
      "app:\n  name: Pebble\nrelease:\n  tag_pattern: pebble-web@*\n  paths: [apps/web]\n",
    );
    const none = join(single, "summary.md");
    const result = await cli(single, ["generate", "--no-ai"], {
      getEnv: (name) => (name === "GITHUB_STEP_SUMMARY" ? none : undefined),
    });
    expect(result.code).toBe(0);
    expect(result.stdout).not.toContain("──");
    expect(existsSync(none)).toBe(false);
  });

  it("writes each app's bundles where its outputs.bundle_dir says", async () => {
    const dir = await repo(
      APPS.replace(
        "      name: Pebble mobile\n",
        "      name: Pebble mobile\n    outputs:\n      bundle_dir: mobile-releases\n",
      ),
    );
    expect((await cli(dir, ["generate", "--no-ai"])).code).toBe(0);
    expect(existsSync(join(dir, "mobile-releases", "2.1.0", "release.json"))).toBe(true);
    expect(existsSync(join(dir, "releases", "pebble-web", "1.1.0", "release.json"))).toBe(true);
  });
});

describe("the cost of a run over apps", () => {
  const isFirstHalf = (req: ModelRequest<unknown>) =>
    req.prompt.startsWith("Classify each change") || req.prompt.startsWith("Group the changes");

  /** Sorts every change as a public fix in one group; anything else fails. */
  function respond(req: ModelRequest<unknown>): FakeReply {
    const ids = [...req.prompt.matchAll(/"id":\s*"([^"]+)"/g)].map((match) => match[1] as string);
    if (req.prompt.startsWith("Classify each change")) {
      return {
        object: {
          classifications: ids.map((id) => ({
            id,
            audience: "public",
            kind: "fixed",
            importance: 3,
            reason: "People who use Pebble can notice this change.",
          })),
        },
      };
    }
    if (req.prompt.startsWith("Group the changes")) {
      return { object: { groups: [{ changeIds: ids, kind: "fixed", importance: 3 }] } };
    }
    throw new Error("this stand-in only sorts and groups");
  }

  function modelEnv() {
    const model = fakeModel(respond);
    const env: RunEnv = {
      renderer: null,
      getEnv: (name) => (name === KEY_ENV.anthropic ? "placeholder" : undefined),
      models: [{ ...model, id: "ai-sdk" }],
    };
    return { model, env };
  }

  // A tiny limit on one app only; the other has none and writes by rules after its write
  // call fails.
  const CONFIG = `${APPS}model:
  provider: anthropic
  allow_rules_fallback: true
`.replace(
    "      paths: [apps/web]\n",
    "      paths: [apps/web]\n    model:\n      max_estimated_cost: 0.000001\n",
  );

  it("holds each app to its own limit: the app over it is refused, the other is written", async () => {
    const dir = await repo(CONFIG);
    const { env } = modelEnv();
    const result = await cli(dir, ["generate"], env);
    expect(result.code).toBe(5);
    expect(result.stdout).toContain("2 apps: pebble-web failed (exit 5), pebble-mobile ok");
    expect(result.stderr).toContain("over the limit of $0.000001 (model.max_estimated_cost)");
    expect(existsSync(join(dir, "releases", "pebble-web"))).toBe(false);
    expect(existsSync(join(dir, "releases", "pebble-mobile", "2.1.0", "release.json"))).toBe(true);
  });

  it("prints each app's estimate and the total for every app on a dry run", async () => {
    const dir = await repo(CONFIG);
    const { model, env } = modelEnv();
    const result = await cli(dir, ["generate", "--dry-run"], env);
    expect(result.code).toBe(0);
    expect(model.calls.every(isFirstHalf)).toBe(true);
    const sections = result.stdout.split("── pebble-mobile ──");
    expect(sections[0]).toContain(
      "A real run would be refused: the high end is over model.max_estimated_cost",
    );
    expect(sections[1]).not.toContain("A real run would be refused");
    expect(result.stdout).toMatch(
      /Estimated cost of the rest, for 2 apps: \$?[^\n]+ \(each app is held to its own cost limit\)\n2 apps: pebble-web ok, pebble-mobile ok\n$/,
    );
    expect(existsSync(join(dir, "releases"))).toBe(false);
  });

  it("holds every app to --max-estimated-cost on its own", async () => {
    const dir = await repo(CONFIG);
    const result = await cli(dir, ["generate", "--max-estimated-cost", "0.000001"], modelEnv().env);
    expect(result.code).toBe(5);
    expect(result.stdout).toContain(
      "2 apps: pebble-web failed (exit 5), pebble-mobile failed (exit 5)",
    );
  });
});

describe("check with an apps: list", () => {
  it("checks each app's newest bundle and names an app with none", async () => {
    const dir = await repo();
    expect((await cli(dir, ["generate", "--no-ai", "--app", "pebble-mobile"])).code).toBe(0);
    const result = await cli(dir, ["check"]);
    expect(result.code).toBe(1);
    expect(result.stdout).toContain("── pebble-mobile ──\nreleases/pebble-mobile/2.1.0:");
    expect(result.stdout).toContain("2 apps: pebble-web failed (exit 1), pebble-mobile ok");
    expect(result.stderr).toContain(
      "[pebble-web]\njustshipped check: No bundle under releases/pebble-web.",
    );

    const picked = await cli(dir, ["check", "--app", "pebble-mobile", "--json"]);
    expect(picked.code).toBe(0);
    const json = JSON.parse(picked.stdout);
    expect(json.failed).toEqual([]);
    expect(json.apps[0]).toMatchObject({ id: "pebble-mobile", ok: true });
    expect(json.apps[0].result.bundle).toBe(join("releases", "pebble-mobile", "2.1.0"));
  });

  it("refuses --from-branch, and a bundle argument without one --app", async () => {
    const dir = await repo();
    const branch = await cli(dir, ["check", "--from-branch", "1.1.0"]);
    expect(branch.code).toBe(1);
    expect(branch.stderr).toContain("--from-branch reads the justshipped/<version> branch");
    const bundle = await cli(dir, ["check", "1.1.0"]);
    expect(bundle.code).toBe(1);
    expect(bundle.stderr).toContain("pick that app with one --app <id>");
  });
});

describe("commands that run one app per config", () => {
  it("preview and ship refuse a config with apps: and say what to do", async () => {
    const dir = await repo();
    for (const name of ["preview", "ship"]) {
      const result = await cli(dir, [name]);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        `justshipped ${name}: this config lists apps (pebble-web, pebble-mobile). ${name} runs one app per config for now: give each app a config of its own and pass it with --config.`,
      );
    }
  });

  it("publish, kit and the studio refuse it through the config", async () => {
    const dir = await repo();
    for (const args of [["publish"], ["kit"], ["studio", "--port", "0"]]) {
      const result = await cli(dir, args);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        "apps: this config lists 2 apps (pebble-web, pebble-mobile), and this command runs on one config for one app.",
      );
    }
  });
});

describe("mcp and init with an apps: list", () => {
  it("mcp refuses before it serves, and says what to do", async () => {
    const dir = await repo();
    const result = await cli(dir, ["mcp"]);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      "justshipped mcp: this config lists apps (pebble-web, pebble-mobile). The MCP server runs one app per config for now",
    );
  });

  it("init leaves a config with apps as it is, and writes the shared PR template", async () => {
    const dir = await repo();
    const before = await readFile(join(dir, "justshipped.config.yaml"), "utf8");
    const init = await cli(dir, ["init", "--yes", "--force"]);
    expect(init.code).toBe(2);
    expect(init.stderr).toContain("the config here lists apps (pebble-web, pebble-mobile)");
    const site = await cli(dir, ["init", "--site-workflow", "--yes"]);
    expect(site.code).toBe(2);
    expect(site.stderr).toContain("the changelog site takes one app per config for now");
    expect(await readFile(join(dir, "justshipped.config.yaml"), "utf8")).toBe(before);

    const template = await cli(dir, ["init", "--pr-template", "--yes"]);
    expect(template.stderr).not.toContain("lists apps");
    expect(template.stderr).not.toContain("lists 2 apps");
  });
});

describe("the summary of a run over apps", () => {
  it("escapes what would break a Markdown table", () => {
    expect(
      stepSummaryTable("generate", [
        { id: "pebble-web", code: 0, version: "1.1.0|x", folder: "releases/a\nb" },
        { id: "pebble-mobile", code: 4 },
      ]),
    ).toContain(
      "| pebble-web | 1.1.0\\|x | releases/a b | ok |\n| pebble-mobile | - | - | failed (exit 4) |",
    );
  });

  it("escapes Markdown and HTML, so a value cannot add a link, markup or emphasis", () => {
    const table = stepSummaryTable("generate", [
      {
        id: "pebble-web",
        code: 0,
        version: "1.1.0<img src=x onerror=alert(1)>",
        folder: "[x](https://example.com) *b* `c` _d_ ![i](j) &amp; \\",
      },
    ]);
    const row = table.split("\n").find((line) => line.startsWith("| pebble-web"));
    expect(row).toBe(
      "| pebble-web | 1.1.0\\<img src=x onerror=alert\\(1\\)\\> | \\[x\\]\\(https://example.com\\) \\*b\\* \\`c\\` \\_d\\_ \\!\\[i\\]\\(j\\) \\&amp; \\\\ | ok |",
    );
  });

  it("says one app or several", () => {
    const ok = { code: 0 as const, stdout: "", stderr: "" };
    expect(appsSummaryLine([{ id: "pebble-web", command: ok }])).toBe("1 app: pebble-web ok");
  });
});
