// SPDX-License-Identifier: Apache-2.0
// Shared by this package's tests only.
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import {
  type Change,
  Config,
  type ConfigInput,
  type Plugin,
  ReleaseBundle,
} from "@justshipped/sdk";
import { createStudioApp } from "./app";
import type { StudioOptions } from "./studio";

export const VERSION = "1.1.0";

export const CHANGELOG = [
  "## New",
  "",
  "- Weekly habit summary",
  "",
  "  See how the week went at a glance.",
  "",
  "Bug fixes and performance improvements.",
  "",
].join("\n");

export const FILES: Record<string, string> = {
  "changelog.md": CHANGELOG,
  "post.md": "# Pebble 1.1.0\n\nA weekly summary of your habits.\n",
  "email.md": "## Pebble 1.1.0\n\n- Weekly habit summary\n",
  "social/bluesky.md": "Pebble 1.1.0 adds a weekly habit summary.",
  "store/play.txt": "Weekly habit summary",
};

function change(id: string, title: string, patch: Partial<Change["classification"]> = {}): Change {
  return {
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    folded: false,
    classification: {
      audience: "public",
      kind: "new",
      importance: 4,
      decidedBy: "rule",
      rule: "public-type",
      reason: "A feature is public.",
      security: false,
      embargoed: false,
      excluded: false,
      ...patch,
    },
  };
}

export function pebbleBundle(version = VERSION, generatedAt = "2026-03-02T12:00:00.000Z") {
  return ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version,
    range: { from: "v1.0.0", to: "v1.1.0" },
    generatedAt,
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [
      { ...change("commit:aaa1", "feat: add a weekly habit summary"), itemId: "item-1" },
      { ...change("commit:bbb2", "perf: load habit history faster"), folded: true },
      change("commit:ccc3", "ci: run tests on every pull request", { audience: "internal" }),
      change("commit:ddd4", "fix: close a hole in sign-in", { security: true }),
    ],
    items: [
      {
        id: "item-1",
        title: "Weekly habit summary",
        summary: "See how the week went at a glance.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["commit:aaa1"],
      },
    ],
    genericLine: "Bug fixes and performance improvements.",
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      post: { path: "post.md" },
      social: [{ channel: "bluesky", path: "social/bluesky.md", images: [] }],
      store: { play: { path: "store/play.txt" } },
      email: { path: "email.md" },
    },
  });
}

/** The session token every test studio starts with. */
export const TEST_TOKEN = "pebble-test-session-token-0123456789abcdef";

type StudioApp = ReturnType<typeof createStudioApp>;

/**
 * The app with `request` sending the session token as a bearer token, unless the request
 * carries its own `Authorization`. `fetch` is left as it is, for tests of the guards.
 */
export function withSession(app: StudioApp, token = TEST_TOKEN): StudioApp {
  const request: StudioApp["request"] = (input, init, ...rest) => {
    const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
    if (!headers.has("authorization")) headers.set("authorization", `Bearer ${token}`);
    if (input instanceof Request)
      return app.request(new Request(input, { headers }), init, ...rest);
    return app.request(input, { ...init, headers }, ...rest);
  };
  return Object.assign(Object.create(app) as StudioApp, { request });
}

/** `createStudioApp` with the test session token, its `request` sending it. */
export function testApp(options: StudioOptions): StudioApp {
  return withSession(createStudioApp({ token: TEST_TOKEN, ...options }));
}

export interface TestStudio {
  cwd: string;
  /** The folder of the fixture bundle. */
  dir: string;
  /** Sends the session token on every `request`; see `withSession`. */
  app: StudioApp;
  /** The same app, sending only what each test gives it. */
  rawApp: StudioApp;
  cleanup(): Promise<void>;
}

export const noNetwork: typeof fetch = () => Promise.reject(new Error("no network in tests"));

/** A temp repo folder with one Pebble bundle in `releases/1.1.0`, and a studio app over it. */
export async function testStudio(
  options: Partial<StudioOptions> & { configInput?: ConfigInput; plugins?: readonly Plugin[] } = {},
): Promise<TestStudio> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "justshipped-studio-")));
  const dir = join(cwd, "releases", VERSION);
  await writeBundle(dir, pebbleBundle(), FILES);
  const { configInput, ...rest } = options;
  const rawApp = createStudioApp({
    token: TEST_TOKEN,
    cwd,
    config: Config.parse({
      app: { name: "Pebble", site: "https://pebble.example.com" },
      outputs: { social: { channels: ["bluesky"] }, store: { play: true }, email: true },
      ...configInput,
    }),
    plugins: [],
    assets: { "index.html": "<!doctype html><title>Studio</title>", "assets/app.js": "export {};" },
    env: () => undefined,
    fetch: noNetwork,
    now: () => new Date("2026-03-03T08:00:00.000Z"),
    ...rest,
  });
  return {
    cwd,
    dir,
    app: withSession(rawApp),
    rawApp,
    cleanup: () => rm(cwd, { recursive: true, force: true }),
  };
}

export function json(method: string, body: unknown): RequestInit {
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}
