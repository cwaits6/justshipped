// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import type { Ctx, ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_ORIGIN, createAppStoreTarget } from "./index";
import { testKeyPair } from "./test-key";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8"));

const TEXT = "Streak reminders nudge you before a streak ends.";
const VERSION_ID = "4b1c5e2a-7f3d-4a8e-9c61-2d0f8e7b3a10";
const EN_US = "0f6a1b2c-8d4e-4c3b-a9f7-5e1d2c3b4a55";
const KEY_ID = "PEBBLEKEY1";
const ISSUER = "57246542-96fe-1a63-e053-0824d011072a";
const target = createAppStoreTarget({ now: () => 1_800_000_000 });
const settings = (extra: Record<string, unknown> = {}) =>
  target.settings.parse({ app_id: "1234567890", ...extra });

interface Sent {
  method: string;
  url: URL;
  headers: Headers;
  redirect: RequestInit["redirect"];
  body: unknown;
}

type Answer = unknown | { status: number; body: unknown };

/** A fetch that records each request and answers from a route table keyed `METHOD /path`. */
function recorder(routes: Record<string, Answer>) {
  const requests: Sent[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const raw = init?.body;
    requests.push({
      method: init?.method ?? "GET",
      url,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      body: typeof raw === "string" ? JSON.parse(raw) : undefined,
    });
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    if (!Object.hasOwn(routes, key)) throw new Error(`unexpected request ${key}`);
    const answer = routes[key];
    if (typeof answer === "object" && answer !== null && "status" in answer) {
      const { status, body } = answer as { status: number; body: unknown };
      return Response.json(body, { status });
    }
    return Response.json(answer);
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let dir: string;
let pem: string;
let publicKey: CryptoKey;

function context(fetch: typeof globalThis.fetch, env: Record<string, string | undefined> = {}) {
  const lines: string[] = [];
  const log = (message: string) => void lines.push(message);
  const vars: Record<string, string | undefined> = {
    ASC_KEY_ID: KEY_ID,
    ASC_ISSUER_ID: ISSUER,
    ASC_PRIVATE_KEY: pem,
    ...env,
  };
  const ctx: Ctx = {
    cwd: dir,
    fetch,
    env: (name) => vars[name],
    signal: new AbortController().signal,
    logger: { debug: log, info: log, warn: log, error: log },
  };
  return { ctx, lines };
}

async function bundle(text: string | null = TEXT, version = "1.2.0"): Promise<void> {
  const release: ReleaseBundle = {
    schemaVersion: 1,
    app: "Pebble",
    version,
    prerelease: false,
    languages: ["en"],
    range: { from: "v1.1.0", to: `v${version}` },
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
      ...(text === null ? {} : { store: { appStore: { path: "store/app-store.txt" } } }),
    },
    fileHashes: {},
    overrides: [],
  };
  const files: Record<string, string> = { "changelog.md": "## New\n\n- Streak reminders\n" };
  if (text !== null) files["store/app-store.txt"] = `${text}\n`;
  await writeBundle(dir, release, files);
}

const VERSIONS = `GET /v1/apps/1234567890/appStoreVersions`;
const LOCALIZATIONS = `GET /v1/appStoreVersions/${VERSION_ID}/appStoreVersionLocalizations`;
const PATCH = `PATCH /v1/appStoreVersionLocalizations/${EN_US}`;
const editable = {
  [VERSIONS]: fixture("versions-editable"),
  [LOCALIZATIONS]: fixture("localizations"),
  [PATCH]: fixture("localization-patched"),
};
const calls = (requests: Sent[]) => requests.map((r) => `${r.method} ${r.url.pathname}`);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "justshipped-app-store-"));
  ({ pem, publicKey } = await testKeyPair());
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

describe("app-store target", () => {
  it("says it edits an unsubmitted version and sends no media", () => {
    expect(target.id).toBe("app-store");
    expect(target.capabilities).toMatchObject({ drafts: true, approval: false, media: "none" });
    expect(settings()).toMatchObject({
      platform: "IOS",
      key_id_env: "ASC_KEY_ID",
      issuer_id_env: "ASC_ISSUER_ID",
      private_key_env: "ASC_PRIVATE_KEY",
    });
    // Unset, the first language goes to the locale the bundle records for it, else en-US.
    expect(settings().locale).toBeUndefined();
    expect(target.settings.safeParse({ app_id: "../apps" }).success).toBe(false);
    expect(target.settings.safeParse({ app_id: "1", key_id_env: "-----BEGIN" }).success).toBe(
      false,
    );
  });

  it("finds the editable version and sets What's New on its locale, and nothing else", async () => {
    const { requests, fetch } = recorder(editable);
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings());

    expect(calls(requests)).toEqual([VERSIONS, LOCALIZATIONS, PATCH]);
    expect(requests.every((r) => r.url.origin === API_ORIGIN)).toBe(true);
    expect(requests.every((r) => r.redirect === "error")).toBe(true);
    const query = Object.fromEntries((requests[0] as Sent).url.searchParams);
    expect(query).toMatchObject({
      "filter[platform]": "IOS",
      "filter[versionString]": "1.2.0",
    });
    expect((requests[2] as Sent).body).toEqual({
      data: { type: "appStoreVersionLocalizations", id: EN_US, attributes: { whatsNew: TEXT } },
    });
    expect(result.ids).toEqual({ version: VERSION_ID, "en-US": EN_US });
    expect(result.links).toEqual([
      { label: "App Store Connect", url: "https://appstoreconnect.apple.com/apps/1234567890" },
    ]);

    // Every request carries an ES256 token signed by the key.
    for (const request of requests) {
      const auth = request.headers.get("authorization") ?? "";
      expect(auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
      const [header, payload, signature] = auth.slice(7).split(".") as [string, string, string];
      const ok = await crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        publicKey,
        decode(signature),
        new TextEncoder().encode(`${header}.${payload}`),
      );
      expect(ok).toBe(true);
    }
    const logged = lines.join("\n");
    expect(logged).not.toContain(pem.slice(40, 80));
    expect(logged).not.toContain("Bearer");
  });

  it("is idempotent: a re-run with the same text sends no write", async () => {
    const matching = structuredClone(fixture("localizations")) as {
      data: { attributes: { whatsNew: string | null } }[];
    };
    (matching.data[1] as { attributes: { whatsNew: string | null } }).attributes.whatsNew =
      `${TEXT}\n`;
    const { requests, fetch } = recorder({ ...editable, [LOCALIZATIONS]: matching });
    const { ctx, lines } = context(fetch);
    const result = await target.publish(ctx, { dir }, settings());
    expect(calls(requests)).toEqual([VERSIONS, LOCALIZATIONS]);
    expect(result.ids).toEqual({ version: VERSION_ID, "en-US": EN_US });
    expect(lines.join("\n")).toContain("already matches");

    const plan = await target.plan(
      context(recorder({ ...editable, [LOCALIZATIONS]: matching }).fetch).ctx,
      { dir },
      settings(),
    );
    expect(plan.actions.join("\n")).toContain("already matches");
  });

  it("asks for the mapped store version when it differs from the bundle's", async () => {
    await bundle(TEXT, "1.2.0-build.7");
    const { requests, fetch } = recorder(editable);
    await target.publish(
      context(fetch).ctx,
      { dir },
      settings({ version_map: { "1.2.0-build.7": "1.2.0" } }),
    );
    expect((requests[0] as Sent).url.searchParams.get("filter[versionString]")).toBe("1.2.0");
  });

  it("plans the write with reads only", async () => {
    const { requests, fetch } = recorder(editable);
    const plan = await target.plan(context(fetch).ctx, { dir }, settings());
    expect(calls(requests)).toEqual([VERSIONS, LOCALIZATIONS]);
    expect(plan.summary).toBe("Set What's New (en-US) on the App Store IOS version 1.2.0");
    expect(plan.actions).toEqual([
      `set What's New (${TEXT.length} characters) on the version in PREPARE_FOR_SUBMISSION`,
    ]);
  });

  it.each([
    ["no version", "versions-none", /has no IOS version 1\.2\.0.*never creates one/],
    ["a version in review", "versions-in-review", /WAITING_FOR_REVIEW, which cannot be edited/],
  ])("with %s: plan says so and publish fails without writing", async (_, name, message) => {
    const routes = { ...editable, [VERSIONS]: fixture(name) };
    const planned = recorder(routes);
    const plan = await target.plan(context(planned.fetch).ctx, { dir }, settings());
    expect(plan.summary).toMatch(/^Nothing to set: /);
    expect(plan.summary).toMatch(message);
    expect(plan.actions).toEqual([]);
    expect(planned.requests.every((r) => r.method === "GET")).toBe(true);

    const published = recorder(routes);
    await expect(target.publish(context(published.fetch).ctx, { dir }, settings())).rejects.toThrow(
      message,
    );
    expect(calls(published.requests)).toEqual([VERSIONS]);
  });

  it("fails without writing when the version lacks the locale", async () => {
    const { requests, fetch } = recorder(editable);
    await expect(
      target.publish(context(fetch).ctx, { dir }, settings({ locale: "fr-FR" })),
    ).rejects.toThrow(/no fr-FR localization/);
    expect(requests.every((r) => r.method === "GET")).toBe(true);
  });

  it("names a missing variable, never a value, and sends nothing", async () => {
    const { requests, fetch } = recorder(editable);
    const { ctx } = context(fetch, { ASC_PRIVATE_KEY: undefined });
    const plan = await target.plan(ctx, { dir }, settings());
    expect(plan.actions).toEqual([
      "not checked against App Store Connect: set the ASC_PRIVATE_KEY environment variable(s)",
    ]);
    await expect(target.publish(ctx, { dir }, settings())).rejects.toThrow(
      /set the ASC_PRIVATE_KEY environment variable/,
    );
    expect(requests).toEqual([]);
  });

  it("keeps the key, the token and the response body out of its errors", async () => {
    const { requests, fetch } = recorder({
      [VERSIONS]: { status: 401, body: fixture("error-unauthorized") },
    });
    const error = await target
      .publish(context(fetch).ctx, { dir }, settings())
      .catch((caught: unknown) => caught as Error);
    const message = String((error as Error).message);
    expect(message).toBe(
      "App Store Connect GET /v1/apps/1234567890/appStoreVersions answered 401: check the key id, issuer id and private key",
    );
    const token = (requests[0] as Sent).headers.get("authorization")?.slice(7) ?? "";
    for (const secret of [
      token,
      token.split(".")[2] ?? "",
      pem.slice(30, 90),
      "NOT_AUTHORIZED",
      "bearer token",
    ]) {
      expect(message).not.toContain(secret);
    }

    const bad = await target
      .publish(context(fetch, { ASC_PRIVATE_KEY: "pebble-secret-value" }).ctx, { dir }, settings())
      .catch((caught: unknown) => caught as Error);
    expect(String((bad as Error).message)).toMatch(/private key could not be read/);
    expect(String((bad as Error).message)).not.toContain("pebble-secret-value");
  });

  it("refuses store text over the App Store's 4000 characters before any request", async () => {
    await bundle("a".repeat(4001));
    const { requests, fetch } = recorder(editable);
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /4001 characters; What's New takes at most 4000/,
    );
    expect(requests).toEqual([]);
  });

  it("stops when the bundle has no App Store text", async () => {
    await bundle(null);
    const { requests, fetch } = recorder(editable);
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no App Store text/,
    );
    expect(requests).toEqual([]);
  });

  it("does not follow a next-page link to another origin", async () => {
    const page = structuredClone(fixture("localizations")) as {
      data: unknown[];
      links: Record<string, string>;
    };
    page.data = [];
    page.links.next = "https://pebble.example.com/v1/appStoreVersionLocalizations?cursor=x";
    const { requests, fetch } = recorder({ ...editable, [LOCALIZATIONS]: page });
    await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
      /no en-US localization/,
    );
    expect(requests.every((r) => r.url.origin === API_ORIGIN)).toBe(true);
  });

  describe("with a bundle in more than one language", () => {
    const DE_DE = "9e2d7c41-3b5a-4f60-8d1e-6a7c2b9f0e33";
    const GERMAN = "Serien-Erinnerungen melden sich, bevor eine Serie endet.";

    async function localized(locales: { en?: string; de?: string }): Promise<void> {
      const store = (path: string, locale: string | undefined) => ({
        appStore: { path, ...(locale === undefined ? {} : { locale }) },
      });
      const release: ReleaseBundle = {
        schemaVersion: 1,
        app: "Pebble",
        version: "1.2.0",
        prerelease: false,
        languages: ["en", "de"],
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
          store: store("store/app-store.txt", locales.en),
        },
        translations: {
          de: {
            items: [],
            outputs: {
              changelog: { path: "de/changelog.md" },
              social: [],
              images: [],
              store: store("de/store/app-store.txt", locales.de),
            },
          },
        },
        fileHashes: {},
        overrides: [],
      };
      await writeBundle(dir, release, {
        "changelog.md": "## New\n\n- Streak reminders\n",
        "store/app-store.txt": `${TEXT}\n`,
        "de/changelog.md": "## Neu\n\n- Serien-Erinnerungen\n",
        "de/store/app-store.txt": `${GERMAN}\n`,
      });
    }

    it("sets What's New on each language's locale, after finding every one", async () => {
      await localized({ de: "de-DE" });
      const routes = { ...editable, [`PATCH /v1/appStoreVersionLocalizations/${DE_DE}`]: {} };
      const { requests, fetch } = recorder(routes);
      const result = await target.publish(context(fetch).ctx, { dir }, settings());
      expect(calls(requests)).toEqual([
        VERSIONS,
        LOCALIZATIONS,
        PATCH,
        `PATCH /v1/appStoreVersionLocalizations/${DE_DE}`,
      ]);
      expect((requests[3] as Sent).body).toEqual({
        data: { type: "appStoreVersionLocalizations", id: DE_DE, attributes: { whatsNew: GERMAN } },
      });
      expect(result.ids).toEqual({ version: VERSION_ID, "en-US": EN_US, "de-DE": DE_DE });

      const plan = await target.plan(context(recorder(routes).fetch).ctx, { dir }, settings());
      expect(plan.summary).toBe("Set What's New (en-US, de-DE) on the App Store IOS version 1.2.0");
    });

    it("uses the first language's recorded locale when locale is unset", async () => {
      await localized({ en: "en-US", de: "de-DE" });
      const { requests, fetch } = recorder({
        ...editable,
        [`PATCH /v1/appStoreVersionLocalizations/${DE_DE}`]: {},
      });
      await target.publish(context(fetch).ctx, { dir }, settings());
      expect(calls(requests)).toContain(PATCH);
    });

    it("skips a language with no locale, with a note", async () => {
      await localized({});
      const { requests, fetch } = recorder(editable);
      const { ctx, lines } = context(fetch);
      await target.publish(ctx, { dir }, settings());
      expect(calls(requests)).toEqual([VERSIONS, LOCALIZATIONS, PATCH]);
      expect(lines.join("\n")).toContain("outputs.store.locales.de.app_store");
    });

    it("writes nothing when one language's localization is missing", async () => {
      await localized({ de: "fr-FR" });
      const { requests, fetch } = recorder(editable);
      await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
        /no fr-FR localization/,
      );
      expect(requests.every((r) => r.method === "GET")).toBe(true);
    });

    it("refuses two languages set to the same locale", async () => {
      await localized({ de: "en-US" });
      const { requests, fetch } = recorder(editable);
      await expect(target.publish(context(fetch).ctx, { dir }, settings())).rejects.toThrow(
        /locale en-US/,
      );
      expect(requests).toEqual([]);
    });
  });
});
