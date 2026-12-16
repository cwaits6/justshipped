// SPDX-License-Identifier: Apache-2.0
// Docs updates, end to end: a Pebble repository with a docs folder gets one draft pull request,
// through the real `pull-request` target, whose diff touches only the affected pages. An edit
// that does not apply cleanly is dropped with a warning; a security change finds no page.

import { Buffer } from "node:buffer";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "@justshipped/core";
import {
  buildFixtureRepo,
  type FakeReply,
  type FixtureRepo,
  fakeModel,
} from "@justshipped/core/testing";
import { type ModelRequest, ReleaseBundle } from "@justshipped/sdk";
import { createStudioApp } from "@justshipped/studio-server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ALL_PLUGINS } from "./registry";
import { run } from "./run";

const NOW = new Date("2026-05-04T12:00:00.000Z");
const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
model:
  provider: anthropic
release:
  docs_paths: ["src/checkins.ts"]
outputs:
  images: { enabled: false }
  docs:
    enabled: true
    paths: [docs]
    target: docs-pr
targets:
  - plugin: pull-request
    id: docs-pr
    host: github
    repo: example/pebble
`;
const CHECK_INS = `# Check-ins

Tap a habit to check in for the day.

You can undo a check-in until midnight.

\`\`\`sh
pebble checkin --habit water
\`\`\`
`;
const CHECK_INS_EDITED = CHECK_INS.replace(
  "You can undo a check-in until midnight.",
  "You can undo a check-in until midnight, and add a short note to it.",
);
const STREAKS = `---
title: Streaks
---

# Streaks

Each check-in earns habit points.
`;
const INVITES =
  "# Invites\n\nShare an invite link with a friend. Invite links expire after a week.\n";
const ACCOUNT = "# Your account\n\nSign in with your email address.\n";
const PAGES: Record<string, string> = {
  "docs/guide/check-ins.md": CHECK_INS,
  "docs/guide/streaks.mdx": STREAKS,
  "docs/guide/invites.md": INVITES,
  "docs/account.md": ACCOUNT,
};
/** The security change of the noise fixture: none of it may reach any prompt or file. */
const SECRET_WORDS = ["invite link bypass", "CVE-2026-1234", "Invite links kept working"];

function block<T>(prompt: string, name: string): T | undefined {
  const open = `<data name="${name}">\n`;
  const start = prompt.indexOf(open);
  if (start < 0) return undefined;
  const end = prompt.indexOf("\n</data>", start + open.length - 1);
  return JSON.parse(prompt.slice(start + open.length, end)) as T;
}

function respond(req: ModelRequest<unknown>): FakeReply {
  const first = req.prompt.slice(0, req.prompt.indexOf("\n"));
  if (first.startsWith("Classify each change")) {
    const changes = block<{ id: string; type?: string }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        classifications: changes.map((change) => ({
          id: change.id,
          audience: "public",
          kind: change.type === "feat" ? "new" : "fixed",
          importance: change.type === "feat" ? 4 : 1,
          reason: "People who use Pebble can notice this change.",
        })),
      },
    };
  }
  if (first.startsWith("Group the changes")) {
    const changes =
      block<{ id: string; kind?: string; importance?: number }[]>(req.prompt, "changes") ?? [];
    return {
      object: {
        groups: changes.map((change) => ({
          changeIds: [change.id],
          kind: change.kind === "other" ? "improved" : (change.kind ?? "improved"),
          importance: change.importance ?? 1,
        })),
      },
    };
  }
  if (first === "Output: item titles and summaries") {
    const items = block<{ id: string; changes: { title: string }[] }[]>(req.prompt, "items") ?? [];
    return {
      object: {
        items: items.map((item) => {
          const from = item.changes.map((change) => change.title).join(" ");
          const title = /notes/.test(from)
            ? "Notes on check-ins"
            : /streak/.test(from)
              ? "Streak levels"
              : "Dates show correctly";
          return { id: item.id, title, summary: "Something got better." };
        }),
      },
    };
  }
  if (first.startsWith("Check each sentence")) {
    const sentences = block<{ id: string }[]>(req.prompt, "sentences") ?? [];
    return {
      object: {
        sentences: sentences.map(({ id }) => ({ id, supported: true, changes: [], reason: "" })),
      },
    };
  }
  if (first === "The documentation page:") {
    const page = block<{ path: string; text: string }>(req.prompt, "page");
    if (page?.path === "docs/guide/check-ins.md") {
      const diff = [
        "--- a/docs/guide/check-ins.md",
        "+++ b/docs/guide/check-ins.md",
        "@@ -3,3 +3,3 @@",
        " Tap a habit to check in for the day.",
        " ",
        "-You can undo a check-in until midnight.",
        "+You can undo a check-in until midnight, and add a short note to it.",
      ].join("\n");
      return { object: { edit: true, diff } };
    }
    if (page?.path === "docs/guide/streaks.mdx") {
      // Context the page does not have: dropped.
      const diff = [
        "@@ -6,2 +6,2 @@",
        " ",
        "-Each check-in earns habit points (and badges).",
        "+Each check-in grows your streak level.",
      ].join("\n");
      return { object: { edit: true, diff } };
    }
    return { object: { edit: false, diff: "" } };
  }
  const titles = (block<{ title: string }[]>(req.prompt, "items") ?? []).map((item) => item.title);
  const lines = block<string[]>(req.prompt, "fixed_lines") ?? [];
  return { text: [`Pebble 2.0.0: ${titles.join("; ")}.`, ...lines].join("\n") };
}

interface Recorded {
  method: string;
  url: string;
  body: unknown;
}

/** A `fetch` that answers GitHub's API from `routes` and records every request. */
function recorder(routes: Record<string, { status?: number; body?: unknown }>) {
  const requests: Recorded[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const url = String(input);
    requests.push({
      method,
      url,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const route = routes[`${method} ${url}`];
    if (route === undefined) throw new Error(`Unexpected request: ${method} ${url}`);
    return new Response(JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

const repos: FixtureRepo[] = [];
afterAll(async () => {
  for (const repo of repos) await repo.cleanup();
});

async function fixture(): Promise<string> {
  const repo = await buildFixtureRepo("noise");
  repos.push(repo);
  await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  for (const [path, text] of Object.entries(PAGES)) {
    await mkdir(dirname(join(repo.dir, path)), { recursive: true });
    await writeFile(join(repo.dir, path), text);
  }
  return repo.dir;
}

function cli(
  cwd: string,
  args: string[],
  options: { model?: ReturnType<typeof fakeModel>; fetch?: typeof globalThis.fetch } = {},
) {
  return run(args, {
    cwd,
    now: () => NOW,
    fetch:
      options.fetch ??
      ((() => Promise.reject(new Error("no network expected"))) as unknown as typeof fetch),
    getEnv: (name) =>
      name === "ANTHROPIC_API_KEY"
        ? "placeholder"
        : name === "GITHUB_TOKEN"
          ? "pebble-test-token"
          : undefined,
    models: [{ ...(options.model ?? fakeModel(respond)), id: "ai-sdk" }],
  });
}

async function bundleDir(cwd: string): Promise<string> {
  const [version] = await readdir(join(cwd, "releases"));
  return join(cwd, "releases", version as string);
}

async function github(): Promise<Record<string, unknown>> {
  const here = dirname(fileURLToPath(import.meta.url));
  const path = join(here, "../../../plugins/target-pull-request/src/__fixtures__/github.json");
  return JSON.parse(await readFile(path, "utf8"));
}

describe("docs updates", () => {
  let cwd: string;
  let dir: string;
  let bundle: ReleaseBundle;
  let stderr: string;
  const model = fakeModel(respond);

  beforeAll(async () => {
    cwd = await fixture();
    const result = await cli(cwd, ["generate"], { model });
    expect(result.code).toBe(0);
    stderr = result.stderr;
    dir = await bundleDir(cwd);
    bundle = ReleaseBundle.parse(JSON.parse(await readFile(join(dir, "release.json"), "utf8")));
  }, 60_000);

  it("writes the edit that applies, and records the items it came from", async () => {
    expect(bundle.outputs.docs?.pages).toEqual([
      {
        path: "docs/guide/check-ins.md",
        file: "docs-updates/docs/guide/check-ins.md",
        itemIds: [expect.any(String)],
        base: expect.stringMatching(/^[0-9a-f]{64}$/),
      },
    ]);
    const itemId = bundle.outputs.docs?.pages[0]?.itemIds[0];
    expect(bundle.items.find((item) => item.id === itemId)?.title).toBe("Notes on check-ins");
    expect(await readFile(join(dir, "docs-updates/docs/guide/check-ins.md"), "utf8")).toBe(
      CHECK_INS_EDITED,
    );
    expect(bundle.fileHashes["docs-updates/docs/guide/check-ins.md"]).toMatch(/^[0-9a-f]{64}$/);
    // The page in the repository is not touched.
    expect(await readFile(join(cwd, "docs/guide/check-ins.md"), "utf8")).toBe(CHECK_INS);
  });

  it("drops an edit that does not apply cleanly, with a warning", async () => {
    expect(stderr).toContain(
      "The docs edit for docs/guide/streaks.mdx was dropped: a hunk does not match the page.",
    );
    await expect(readFile(join(dir, "docs-updates/docs/guide/streaks.mdx"))).rejects.toThrow();
  });

  it("never sends a security change or its page to the model", () => {
    const docsCalls = model.calls.filter((call) =>
      call.prompt.startsWith("The documentation page:"),
    );
    expect(docsCalls.length).toBeGreaterThan(0);
    const asked = docsCalls.map((call) => block<{ path: string }>(call.prompt, "page")?.path);
    expect(asked).not.toContain("docs/guide/invites.md");
    expect(asked).not.toContain("docs/account.md");
    for (const call of docsCalls) {
      for (const words of SECRET_WORDS) expect(call.prompt).not.toContain(words);
    }
  });

  it("opens one draft pull request on its own branch with only the edited page", async () => {
    const data = await github();
    const api = "https://api.github.com/repos/example/pebble";
    const branch = `justshipped/docs/${bundle.version}`;
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/git/ref/heads/${branch}`]: { status: 404, body: {} },
      // The page on the base branch is still the one the edit was made from.
      [`GET ${api}/contents/docs/guide/check-ins.md?ref=main`]: {
        body: {
          type: "file",
          encoding: "base64",
          content: Buffer.from(CHECK_INS).toString("base64"),
        },
      },
      [`GET ${api}/git/ref/heads/main`]: { body: data.baseRef },
      [`GET ${api}/git/commits/1111111111111111111111111111111111111111`]: {
        body: data.baseCommit,
      },
      [`POST ${api}/git/blobs`]: { status: 201, body: data.blob },
      [`POST ${api}/git/trees`]: { status: 201, body: data.tree },
      [`POST ${api}/git/commits`]: { status: 201, body: data.commit },
      [`POST ${api}/git/refs`]: { status: 201, body: data.headRef },
      [`GET ${api}/pulls?state=open&head=example%3A${encodeURIComponent(branch)}&base=main`]: {
        body: [],
      },
      [`POST ${api}/pulls`]: { status: 201, body: data.pull },
    });
    const result = await cli(cwd, ["publish", "--to", "docs-pr"], { fetch: host.fetch });
    expect(result).toMatchObject({ code: 0 });

    const blobs = host.requests.filter((request) => request.url === `${api}/git/blobs`);
    expect(blobs).toHaveLength(1);
    const content = (blobs[0]?.body as { content: string } | undefined)?.content ?? "";
    expect(Buffer.from(content, "base64").toString()).toBe(CHECK_INS_EDITED);
    const tree = host.requests.find((request) => request.url === `${api}/git/trees`);
    const entries = (tree?.body as { tree: { path: string }[] } | undefined)?.tree ?? [];
    const paths = entries.map((entry) => entry.path);
    expect(paths).toEqual(["docs/guide/check-ins.md"]);
    const ref = host.requests.find((request) => request.url === `${api}/git/refs`);
    expect((ref?.body as { ref: string } | undefined)?.ref).toBe(`refs/heads/${branch}`);
    const pull = host.requests.find(
      (request) => request.method === "POST" && request.url === `${api}/pulls`,
    )?.body as { draft: boolean; head: string; base: string; title: string; body: string };
    expect(pull.draft).toBe(true);
    expect(pull.head).toBe(branch);
    expect(pull.base).toBe("main");
    expect(pull.title).toBe(`docs: update the docs for Pebble ${bundle.version}`);
    expect(pull.body).toContain("| docs/guide/check-ins.md | Notes on check-ins |");
    const sent = JSON.stringify(host.requests.map((request) => request.body));
    for (const words of SECRET_WORDS) expect(sent).not.toContain(words);
    expect(sent).not.toContain("changelog");
  });

  it("never writes over a page that changed on the base branch since its edit was made", async () => {
    const data = await github();
    const api = "https://api.github.com/repos/example/pebble";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/contents/docs/guide/check-ins.md?ref=main`]: {
        body: {
          type: "file",
          encoding: "base64",
          content: Buffer.from(`${CHECK_INS}\nA line a person added.\n`).toString("base64"),
        },
      },
    });
    const result = await cli(cwd, ["publish", "--to", "docs-pr"], { fetch: host.fetch });
    expect(result).toMatchObject({ code: 0 });
    expect(result.stderr).toContain(
      'Docs page "docs/guide/check-ins.md" changed on main since its edit was made, so the edit was left out.',
    );
    expect(host.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });

  it("tells the studio which docs pages publishing left out", async () => {
    const data = await github();
    const api = "https://api.github.com/repos/example/pebble";
    const host = recorder({
      [`GET ${api}`]: { body: data.repo },
      [`GET ${api}/contents/docs/guide/check-ins.md?ref=main`]: {
        body: {
          type: "file",
          encoding: "base64",
          content: Buffer.from(`${CHECK_INS}\nA line a person added.\n`).toString("base64"),
        },
      },
    });
    const token = "pebble-test-session-token-0123456789abcdef";
    const app = createStudioApp({
      cwd,
      config: (await loadConfig({ cwd })).config,
      plugins: ALL_PLUGINS,
      assets: {},
      token,
      env: (name) => (name === "GITHUB_TOKEN" ? "pebble-test-token" : undefined),
      fetch: host.fetch,
    });
    const response = await app.request(`/api/bundles/${bundle.version}/targets/docs-pr/publish`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
    // Nothing was left to send, so the share is not shown as done: it says why, with the warnings.
    expect(response.status).toBe(409);
    const body = (await response.json()) as { error: string; warnings: string[] };
    expect(body.error).toBe("No pull request was opened or updated: no docs page is left to send.");
    expect(body.warnings).toEqual([
      'Docs page "docs/guide/check-ins.md" changed on main since its edit was made, so the edit was left out. Generate the bundle again to make a new one.',
      `No docs page is left to send, so no pull request was opened or updated on justshipped/docs/${bundle.version}.`,
    ]);
    expect(JSON.stringify(body)).not.toContain("pebble-test-token");
    expect(host.requests.filter((request) => request.method !== "GET")).toEqual([]);
  });

  it("keeps a person's edit tied to the page it was made from", async () => {
    const own = await fixture();
    expect((await cli(own, ["generate"])).code).toBe(0);
    const out = await bundleDir(own);
    const read = async () =>
      ReleaseBundle.parse(JSON.parse(await readFile(join(out, "release.json"), "utf8")));
    const first = await read();
    const base = first.outputs.docs?.pages[0]?.base;
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    const edited = `${CHECK_INS_EDITED}\nEdited by hand.\n`;
    await writeFile(join(out, "docs-updates/docs/guide/check-ins.md"), edited);
    // The page changes in the repository; the model's diff still applies to it.
    await writeFile(
      join(own, "docs/guide/check-ins.md"),
      CHECK_INS.replace("# Check-ins", "# Checking in"),
    );
    expect((await cli(own, ["generate"])).code).toBe(0);
    const second = await read();
    expect(await readFile(join(out, "docs-updates/docs/guide/check-ins.md"), "utf8")).toBe(edited);
    expect(second.outputs.docs?.pages[0]?.base).toBe(base);
  }, 60_000);

  it("keeps a person's edit when the next run proposes none for its page", async () => {
    const own = await fixture();
    expect((await cli(own, ["generate"])).code).toBe(0);
    const out = await bundleDir(own);
    const read = async () =>
      ReleaseBundle.parse(JSON.parse(await readFile(join(out, "release.json"), "utf8")));
    const first = (await read()).outputs.docs?.pages[0];
    const edited = `${CHECK_INS_EDITED}\nEdited by hand.\n`;
    await writeFile(join(out, "docs-updates/docs/guide/check-ins.md"), edited);
    const quiet = fakeModel((req) =>
      req.prompt.startsWith("The documentation page:\n")
        ? { object: { edit: false, diff: "" } }
        : respond(req),
    );
    expect((await cli(own, ["generate"], { model: quiet })).code).toBe(0);
    expect(await readFile(join(out, "docs-updates/docs/guide/check-ins.md"), "utf8")).toBe(edited);
    expect((await read()).outputs.docs?.pages).toEqual([first]);
  }, 60_000);

  it("does not carry a person's edit over once its item is no longer shown", async () => {
    const own = await fixture();
    expect((await cli(own, ["generate"])).code).toBe(0);
    const out = await bundleDir(own);
    await writeFile(
      join(out, "docs-updates/docs/guide/check-ins.md"),
      `${CHECK_INS_EDITED}\nEdited by hand.\n`,
    );
    // The next run keeps every change from the public: no item is shown.
    const hidden = fakeModel((req) => {
      if (!req.prompt.startsWith("Classify each change")) return respond(req);
      const changes = block<{ id: string }[]>(req.prompt, "changes") ?? [];
      return {
        object: {
          classifications: changes.map((change) => ({
            id: change.id,
            audience: "internal",
            kind: "other",
            importance: 1,
            reason: "Only the team notices this change.",
          })),
        },
      };
    });
    expect((await cli(own, ["generate"], { model: hidden })).code).toBe(0);
    const made = ReleaseBundle.parse(JSON.parse(await readFile(join(out, "release.json"), "utf8")));
    expect(made.outputs.docs).toBeUndefined();
  }, 60_000);

  it("makes no docs edit without AI", async () => {
    const plain = await fixture();
    const silent = fakeModel(() => {
      throw new Error("no model call expected");
    });
    const result = await cli(plain, ["generate", "--no-ai"], { model: silent });
    expect(result.code).toBe(0);
    const out = await bundleDir(plain);
    const made = ReleaseBundle.parse(JSON.parse(await readFile(join(out, "release.json"), "utf8")));
    expect(made.outputs.docs).toBeUndefined();
    await expect(readdir(join(out, "docs-updates"))).rejects.toThrow();
    const plan = await cli(plain, ["publish", "--to", "docs-pr", "--plan"]);
    expect(plan).toMatchObject({ code: 0 });
    expect(plan.stdout).toContain("no docs updates to send");
  }, 60_000);
});
