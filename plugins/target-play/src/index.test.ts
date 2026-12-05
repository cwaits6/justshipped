// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { API_ORIGIN, createPlayTarget, notesOnlyChange, SCOPE, TOKEN_URL } from "./index";
import { testServiceAccount } from "./test-key";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const TEXT = "Streak reminders nudge you before a streak ends.";
const EDIT = "06218874530716452551";
const ACCESS_TOKEN = "pebble-recorded-access-token";
const target = createPlayTarget({ now: () => 1_800_000_000 });
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ package_name: "com.example.pebble", ...extra });

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
  signal: AbortSignal | null | undefined;
  /** Parsed JSON, the raw string for a body that is not JSON, or `undefined` for none. */
  body: unknown;
}

const EMPTY = Symbol("empty");
type Answer = unknown | { status: number; body: unknown };

/** A fetch that records each request and answers from a route table keyed `METHOD /path`. */
function recorder(routes: Record<string, Answer>) {
  const requests: Sent[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const raw = init?.body;
    let body: unknown;
    if (typeof raw === "string") {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const method = init?.method ?? "GET";
    requests.push({
      method,
      url,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      signal: init?.signal,
      body,
    });
    const key = `${method} ${url.pathname}`;
    if (!Object.hasOwn(routes, key)) throw new Error(`unexpected request ${key}`);
    const answer = routes[key];
    if (answer === EMPTY) return new Response(null, { status: 204 });
    if (typeof answer === "object" && answer !== null && "status" in answer) {
      const { status, body: payload } = answer as { status: number; body: unknown };
      return Response.json(payload, { status });
    }
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let dir: string;
let json: string;
let pem: string;
let publicKey: CryptoKey;

function context(fetch: typeof globalThis.fetch, env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const vars: Record<string, string | undefined> = { PLAY_SERVICE_ACCOUNT_JSON: json, ...env };
  const ctx: Ctx = {
    cwd: dir,
    fetch,
    env: (name) => vars[name],
    signal: new AbortController().signal,
    logger: { debug: log, info: log, warn: log, error: log },
  };
  return { ctx, lines };
}

async function bundle(text: string | null = TEXT): Promise<void> {
  const release: ReleaseBundle = {
    schemaVersion: 1,
    app: "Pebble",
    version: "1.2.0",
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: "v1.2.0" },
    generatedAt: "2026-12-01T12:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [],
    items: [],
    genericLine: null,
    securityLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      social: [],
      images: [],
      ...(text === null ? {} : { store: { play: { path: "store/play.txt" } } }),
    },
    fileHashes: {},
    overrides: [],
  };
  const files: Record<string, string> = { "changelog.md": "## New\n\n- Streak reminders\n" };
  if (text !== null) files["store/play.txt"] = `${text}\n`;
  await writeBundle(dir, release, files);
}

const APP = "/androidpublisher/v3/applications/com.example.pebble";
const TOKEN = "POST /token";
const INSERT = `POST ${APP}/edits`;
const TRACK = `GET ${APP}/edits/${EDIT}/tracks/production`;
const UPDATE = `PUT ${APP}/edits/${EDIT}/tracks/production`;
const COMMIT = `POST ${APP}/edits/${EDIT}:commit`;
const DELETE = `DELETE ${APP}/edits/${EDIT}`;
const routes = (track = "track-draft") => ({
  [TOKEN]: fixture("token"),
  [INSERT]: fixture("edit"),
  [TRACK]: fixture(track),
  [UPDATE]: fixture("track-updated"),
  [COMMIT]: fixture("commit"),
  [DELETE]: EMPTY,
});
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);
const find = (requests: Sent[], key: string) =>
  requests.find((r) => `${r.method} ${r.url.pathname}` === key) as Sent;

beforeAll(async () => {
  // One throwaway RSA key for the file: generating one is slow on some runtimes.
  ({ json, pem, publicKey } = await testServiceAccount());
});
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-play-"));
  await bundle();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function decode(part: string): Uint8Array<ArrayBuffer> {
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (c) =>
    c.charCodeAt(0),
  );
}

describe("play target", () => {
  it("says it edits a draft release and sends no media", () => {
    expect(target.id).toBe("play");
    expect(target.capabilities).toMatchObject({ drafts: true, approval: false, media: "none" });
    expect(settings()).toMatchObject({
      track: "production",
      service_account_env: "PLAY_SERVICE_ACCOUNT_JSON",
    });
    // Unset, the first language goes to the locale the bundle records for it, else en-US.
    expect(settings().language).toBeUndefined();
    expect(settings().version_code).toBeUndefined();
    expect(settings({ version_code: 120 }).version_code).toBe("120");
    for (const bad of [
      { package_name: "../applications" },
      { package_name: "com.example.pebble", track: "../edits" },
      { package_name: "com.example.pebble", version_code: "12a" },
      { package_name: "com.example.pebble", service_account_env: '{"type":' },
    ]) {
      expect(target.settings.safeParse(bad).success).toBe(false);
    }
  });

  it("sets the notes on the draft release only, keeps everything else, and commits", async () => {
    const { requests, fetch } = recorder(routes());
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings());

    expect(calls(requests)).toEqual([TOKEN, INSERT, TRACK, UPDATE, COMMIT]);
    expect(requests[0]?.url.href).toBe(TOKEN_URL);
    expect(requests.slice(1).every((r) => r.url.origin === API_ORIGIN)).toBe(true);
    expect(requests.every((r) => r.redirect === "error")).toBe(true);

    // The PUT is the track as read, with the en-US note of the draft release changed.
    const expected = structuredClone(fixture("track-draft")) as {
      releases: { releaseNotes: { language: string; text: string }[] }[];
    };
    (expected.releases[0]?.releaseNotes[1] as { text: string }).text = TEXT;
    expect(find(requests, UPDATE).body).toEqual(expected);
    expect(find(requests, UPDATE).body).toEqual(fixture("track-updated"));

    // Nothing is sent for review, and only the Android Publisher calls carry the access token.
    const commit = find(requests, COMMIT);
    expect(Object.fromEntries(commit.url.searchParams)).toEqual({
      changesNotSentForReview: "true",
    });
    expect(commit.body).toBeUndefined();
    for (const request of requests.slice(1)) {
      expect(request.headers.get("authorization")).toBe(`Bearer ${ACCESS_TOKEN}`);
    }
    expect(requests[0]?.headers.get("authorization")).toBeNull();

    expect(result.ids).toEqual({ track: "production", versionCodes: "120" });
    const logged = lines.join("\n");
    expect(logged).toContain("set the release notes");
    expect(logged).not.toContain(ACCESS_TOKEN);
    expect(logged).not.toContain(pem.slice(40, 80));
  });

  it("trades an RS256 assertion signed by the service account key for the token", async () => {
    const { requests, fetch } = recorder(routes());
    await target.publish(context(fetch).ctx, { dir }, settings());
    const token = requests[0] as Sent;
    expect(token.headers.get("content-type")).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(token.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const [header, payload, signature] = (form.get("assertion") ?? "").split(".") as [
      string,
      string,
      string,
    ];
    const read = (part: string) => JSON.parse(new TextDecoder().decode(decode(part)));
    expect(read(header)).toEqual({
      alg: "RS256",
      typ: "JWT",
      kid: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(read(payload)).toMatchObject({
      iss: "publisher@pebble-releases.iam.gserviceaccount.com",
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: 1_800_000_000,
    });
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      publicKey,
      decode(signature),
      new TextEncoder().encode(`${header}.${payload}`),
    );
    expect(valid).toBe(true);
  });

  it("adds the language's note when the draft has none, keeping the others", async () => {
    const { requests, fetch } = recorder(routes());
    await target.publish(context(fetch).ctx, { dir }, settings({ language: "fr-FR" }));
    const body = find(requests, UPDATE).body as {
      releases: { releaseNotes: unknown[] }[];
    };
    expect(body.releases[0]?.releaseNotes).toEqual([
      { language: "de-DE", text: "Serien-Erinnerungen." },
      { language: "en-US", text: "Bug fixes." },
      { language: "fr-FR", text: TEXT },
    ]);
  });

  it("sets each language's notes on the one draft, in one track write", async () => {
    const german = "Serien-Erinnerungen melden sich, bevor eine Serie endet.";
    const release: ReleaseBundle = {
      schemaVersion: 1,
      app: "Pebble",
      version: "1.2.0",
      prerelease: false,
      languages: ["en", "de", "fr"],
      range: { from: "v1.1.0", to: "v1.2.0" },
      generatedAt: "2026-12-01T12:00:00.000Z",
      generator: { name: "justshipped", version: "0.0.0" },
      model: null,
      changes: [],
      items: [],
      genericLine: null,
      securityLine: null,
      outputs: {
        changelog: { path: "changelog.md" },
        social: [],
        images: [],
        store: { play: { path: "store/play.txt" } },
      },
      translations: {
        de: {
          items: [],
          outputs: {
            changelog: { path: "de/changelog.md" },
            social: [],
            images: [],
            store: { play: { path: "de/store/play.txt", locale: "de-DE" } },
          },
        },
        fr: {
          items: [],
          outputs: {
            changelog: { path: "fr/changelog.md" },
            social: [],
            images: [],
            store: { play: { path: "fr/store/play.txt" } },
          },
        },
      },
      fileHashes: {},
      overrides: [],
    };
    await writeBundle(dir, release, {
      "changelog.md": "## New\n",
      "store/play.txt": `${TEXT}\n`,
      "de/changelog.md": "## Neu\n",
      "de/store/play.txt": `${german}\n`,
      "fr/changelog.md": "## Nouveau\n",
      "fr/store/play.txt": "Des rappels de série.\n",
    });
    const { requests, fetch } = recorder(routes());
    const { ctx, lines } = context(fetch);
    await target.publish(ctx, { dir }, settings());
    expect(calls(requests)).toEqual([TOKEN, INSERT, TRACK, UPDATE, COMMIT]);
    const body = find(requests, UPDATE).body as { releases: { releaseNotes: unknown[] }[] };
    expect(body.releases[0]?.releaseNotes).toEqual([
      { language: "de-DE", text: german },
      { language: "en-US", text: TEXT },
    ]);
    // French has no Play language in the bundle: left out, with a note.
    expect(lines.join("\n")).toContain("outputs.store.locales.fr.play");
  });

  it("is idempotent: a re-run with the same text writes nothing and deletes the edit", async () => {
    const { requests, fetch } = recorder({ ...routes(), [TRACK]: fixture("track-updated") });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings());
    expect(calls(requests)).toEqual([TOKEN, INSERT, TRACK, DELETE]);
    expect(result.ids).toEqual({ track: "production", versionCodes: "120" });
    expect(lines.join("\n")).toContain("already match");

    const plan = await target.plan(
      context(recorder({ ...routes(), [TRACK]: fixture("track-updated") }).fetch).ctx,
      { dir },
      settings(),
    );
    expect(plan.actions.join("\n")).toContain("already match");
  });

  it("plans by reading the track in an edit it then deletes", async () => {
    const { requests, fetch } = recorder(routes());
    const plan = await target.plan(context(fetch).ctx, { dir }, settings());
    expect(calls(requests)).toEqual([TOKEN, INSERT, TRACK, DELETE]);
    expect(plan.summary).toBe(
      "Set the release notes (en-US) on the draft Google Play release on production",
    );
    expect(plan.actions).toEqual([
      `set the release notes (${TEXT.length} characters) of the draft release "1.2.0" (version code 120)`,
    ]);
  });

  it("picks the release by version_code, and the newest draft without one", async () => {
    const two = {
      track: "beta",
      releases: [
        { name: "1.2.0 (121)", versionCodes: ["121"], status: "draft" },
        { name: "1.2.0 (122)", versionCodes: ["122"], status: "draft" },
      ],
    };
    const beta = (key: string) => key.replace("/production", "/beta");
    const betaRoutes = {
      ...Object.fromEntries(Object.entries(routes()).map(([k, v]) => [beta(k), v])),
      [beta(TRACK)]: two,
      [beta(UPDATE)]: two,
    };
    const newest = recorder(betaRoutes);
    await target.publish(context(newest.fetch).ctx, { dir }, settings({ track: "beta" }));
    const sent = find(newest.requests, beta(UPDATE)).body as {
      releases: { releaseNotes?: unknown }[];
    };
    expect(sent.releases[0]?.releaseNotes).toBeUndefined();
    expect(sent.releases[1]?.releaseNotes).toEqual([{ language: "en-US", text: TEXT }]);

    const chosen = recorder(betaRoutes);
    await target.publish(
      context(chosen.fetch).ctx,
      { dir },
      settings({ track: "beta", version_code: "121" }),
    );
    const picked = find(chosen.requests, beta(UPDATE)).body as {
      releases: { releaseNotes?: unknown }[];
    };
    expect(picked.releases[0]?.releaseNotes).toEqual([{ language: "en-US", text: TEXT }]);
    expect(picked.releases[1]?.releaseNotes).toBeUndefined();
  });

  it.each([
    [
      "a release rolling out",
      "track-in-progress",
      {},
      /no draft release \(its releases are inProgress, completed\)/,
    ],
    ["an empty track", "track-empty", {}, /has no draft release\. .*never creates one/],
    [
      "a version code whose release is completed",
      "track-draft",
      { version_code: "110" },
      /version code 110 .* is completed, not a draft/,
    ],
    [
      "a version code with no release",
      "track-draft",
      { version_code: "999" },
      /no release with version code 999/,
    ],
  ])(
    "with %s: plan says so, publish stops, and the edit is deleted",
    async (_, track, extra, message) => {
      const planned = recorder(routes(track));
      const plan = await target.plan(context(planned.fetch).ctx, { dir }, settings(extra));
      expect(plan.summary).toMatch(/^Nothing to set: /);
      expect(plan.summary).toMatch(message);
      expect(plan.actions).toEqual([]);
      expect(calls(planned.requests)).toEqual([TOKEN, INSERT, TRACK, DELETE]);

      const published = recorder(routes(track));
      await expect(
        target.publish(context(published.fetch).ctx, { dir }, settings(extra)),
      ).rejects.toThrow(message);
      expect(calls(published.requests)).toEqual([TOKEN, INSERT, TRACK, DELETE]);
    },
  );

  it("deletes the edit when the update or the commit fails", async () => {
    for (const failing of [UPDATE, COMMIT]) {
      const { requests, fetch } = recorder({
        ...routes(),
        [failing]: { status: 400, body: fixture("error-unauthorized") },
      });
      await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
        /answered 400$/,
      );
      expect(calls(requests).at(-1)).toBe(DELETE);
      expect(calls(requests)).not.toContain(failing === UPDATE ? COMMIT : "none");
    }
  });

  it("names a missing variable, never a value, and sends nothing", async () => {
    const { requests, fetch } = recorder(routes());
    const { ctx } = context(fetch, { PLAY_SERVICE_ACCOUNT_JSON: undefined });
    const plan = await target.plan(ctx, { dir }, settings());
    expect(plan.actions).toEqual([
      "not checked against Google Play: set the PLAY_SERVICE_ACCOUNT_JSON environment variable",
    ]);
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(
      /set the PLAY_SERVICE_ACCOUNT_JSON environment variable/,
    );
    expect(requests).toEqual([]);
  });

  it("keeps the key, the assertion, the token and the response body out of its errors", async () => {
    const refused = recorder({ [TOKEN]: { status: 400, body: fixture("error-invalid-grant") } });
    const error = await target
      .publish(context(refused.fetch).ctx, { dir }, settings())
      .catch((caught: unknown) => caught as Error);
    const message = String((error as Error).message);
    expect(message).toBe(
      "Google OAuth POST /token answered 400: check the service account key, and that it has not been deleted",
    );
    const assertion = new URLSearchParams(String(refused.requests[0]?.body)).get("assertion") ?? "";
    for (const secret of [
      assertion,
      assertion.split(".")[2] ?? "",
      pem.slice(30, 90),
      "invalid_grant",
    ]) {
      expect(message).not.toContain(secret);
    }

    const unauthorized = recorder({
      ...routes(),
      [TRACK]: { status: 401, body: fixture("error-unauthorized") },
    });
    const second = await target
      .publish(context(unauthorized.fetch).ctx, { dir }, settings())
      .catch((caught: unknown) => caught as Error);
    const text = String((second as Error).message);
    expect(text).toBe(
      `Google Play GET ${APP}/edits/${EDIT}/tracks/production answered 401: check the service account key`,
    );
    expect(text).not.toContain(ACCESS_TOKEN);
    expect(text).not.toContain("UNAUTHENTICATED");
    expect(calls(unauthorized.requests).at(-1)).toBe(DELETE);

    for (const value of [
      "pebble-secret-value",
      '{"client_email":"a@b","private_key":"pebble-secret-value"}',
      `{"client_email":"a@b","private_key":"-----BEGIN PRIVATE KEY-----\\n${btoa("pebble-secret-value")}\\n-----END PRIVATE KEY-----"}`,
    ]) {
      const bad = await target
        .publish(
          context(refused.fetch, { PLAY_SERVICE_ACCOUNT_JSON: value }).ctx,
          { dir },
          settings(),
        )
        .catch((caught: unknown) => caught as Error);
      const said = String((bad as Error).message);
      expect(said).toMatch(/PLAY_SERVICE_ACCOUNT_JSON could not be read/);
      expect(said).not.toContain("pebble-secret-value");
      expect(said).not.toContain(btoa("pebble-secret-value"));
    }
  });

  it("refuses store text over Play's 500 characters before any request", async () => {
    await bundle("a".repeat(501));
    const { requests, fetch } = recorder(routes());
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /501 characters; release notes take at most 500/,
    );
    expect(requests).toEqual([]);
  });

  it("stops when the bundle has no Play text", async () => {
    await bundle(null);
    const { requests, fetch } = recorder(routes());
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no Google Play text/,
    );
    expect(requests).toEqual([]);
  });
});

describe("notesOnlyChange", () => {
  const before = fixture("track-draft") as {
    track: string;
    releases: Record<string, unknown>[];
  };
  const edit = (change: (track: typeof before) => void) => {
    const after = structuredClone(before);
    change(after);
    return notesOnlyChange(before, after);
  };

  it("lets through a notes change on the draft release", () => {
    expect(notesOnlyChange(before, fixture("track-updated"))).toBeUndefined();
  });

  it.each([
    [
      "a status change",
      (t: typeof before) => {
        (t.releases[0] as Record<string, unknown>).status = "completed";
      },
    ],
    [
      "a rollout",
      (t: typeof before) => {
        (t.releases[0] as Record<string, unknown>).userFraction = 0.1;
      },
    ],
    [
      "a version code",
      (t: typeof before) => {
        (t.releases[0] as Record<string, unknown>).versionCodes = ["121"];
      },
    ],
    ["a new release", (t: typeof before) => void t.releases.push({ status: "draft" })],
    ["a dropped release", (t: typeof before) => void t.releases.pop()],
    [
      "another track",
      (t: typeof before) => {
        t.track = "beta";
      },
    ],
    [
      "notes on a completed release",
      (t: typeof before) => {
        (t.releases[1] as Record<string, unknown>).releaseNotes = [];
      },
    ],
  ])("refuses %s", (_, change) => {
    expect(edit(change)).toBeTypeOf("string");
  });
});
