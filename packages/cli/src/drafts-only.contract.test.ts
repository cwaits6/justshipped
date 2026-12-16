// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { publishTargets, writeBundle } from "@justshipped/core";
import { readZip } from "@justshipped/core/testing";
import {
  Config,
  type Ctx,
  defineTargetPlugin,
  type ReleaseBundle,
  type TargetPlugin,
} from "@justshipped/sdk";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

/**
 * The drafts-only contract. Scheduler targets are found by reading `plugins/`, so a new one
 * is held to it without being listed here: every target is a scheduler unless it is named
 * below, and a scheduler with no recorded service fails the suite. A store target, which
 * edits a store version a person then submits, is held to its own recorded service instead.
 */
const PLUGINS = fileURLToPath(new URL("../../../plugins/", import.meta.url));
const NOT_SCHEDULERS = new Set([
  "folder",
  "zip",
  "changelog-file",
  "fastlane",
  "webhook",
  "pull-request",
  "github-release",
  "gitlab-release",
  "gitea-release",
]);
const KEY = "pebble-test-key-value";
const CHANNELS = ["x", "bluesky"];

interface Sent {
  method: string;
  url: URL;
  /** The parsed JSON body, or `undefined` for none or one that is not JSON. */
  body: unknown;
  /** The raw body, when the recorder keeps it (a store target's form-encoded token request). */
  text?: string;
  /** What the recorded service answered, when the recorder keeps it. */
  answer?: unknown;
  /** A multipart body, when the recorder keeps it (a blog target's image upload). */
  form?: FormData;
}

interface Service {
  settings: Record<string, unknown>;
  keyEnv: string;
  /** The only origin a request may go to. */
  origin: string;
  /** Every write the service may be sent, as `METHOD /path`. Anything else fails. */
  writes: RegExp[];
  /**
   * Every key a request body (or a write's query) may hold, compared without `_`, `-` or case.
   * Any other key fails, so a field the service adds is looked at before it is let through.
   */
  allowed: string[];
  /** Body keys that publish or schedule on this service, besides the common ones. */
  forbidden?: string[];
  /** What a write must carry to be saved as a draft; services with no such field need none. */
  isDraft?: (sent: Sent) => boolean;
  respond: (sent: Sent, next: () => number) => unknown;
}

/** Keys that publish, schedule or queue a post on some service, compared without `_`, `-` or case. */
const FORBIDDEN = [
  "schedule",
  "scheduled",
  "schedulenow",
  "scheduledat",
  "scheduleat",
  "publishat",
  "publishnow",
  "publishedat",
  "planat",
  "dueat",
  "queue",
  "now",
  "sharenow",
  "autopublish",
];

const at = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (current, key) =>
      typeof current === "object" && current !== null
        ? (current as Record<string, unknown>)[key]
        : undefined,
    value,
  );

function isBufferStatusRead(sent: Sent): boolean {
  const input = at(sent.body, "variables", "input");
  return (
    /^query \w+\(\$input: PostInput!\) \{\s*post\(input: \$input\) \{\s*id\s+status\s*\}\s*\}$/.test(
      String(at(sent.body, "query")),
    ) && Object.keys((input as object) ?? {}).join() === "id"
  );
}

/** The post ids the recorded Postiz service has handed out. */
const postizMade = new Set<string>();

const SERVICES: Record<string, Service> = {
  buffer: {
    allowed: [
      "query",
      "variables",
      "input",
      "id",
      "text",
      "channelId",
      "schedulingType",
      "mode",
      "saveToDraft",
      "assets",
      "image",
      "url",
      // A thread rides in one draft: `metadata.<network>.thread[].text`.
      "metadata",
      "twitter",
      "bluesky",
      "thread",
    ],
    settings: { channels: { x: "buffer-x", bluesky: "buffer-bluesky" } },
    keyEnv: "BUFFER_API_KEY",
    origin: "https://api.buffer.com",
    writes: [/^POST \/$/],
    // A re-run's status read is a POST too: one `post` query for `id status`, by id only.
    isDraft: (sent) =>
      isBufferStatusRead(sent) ||
      (at(sent.body, "variables", "input", "saveToDraft") === true &&
        /^mutation \w+\(\$input: \w+!\) \{\s*(createPost|editPost)\(input: \$input\)/.test(
          String(at(sent.body, "query")),
        )),
    respond(sent, next) {
      if (isBufferStatusRead(sent)) {
        const id = at(sent.body, "variables", "input", "id");
        return { data: { post: { id, status: "draft" } } };
      }
      const field = String(at(sent.body, "query")).includes("editPost") ? "editPost" : "createPost";
      const id = at(sent.body, "variables", "input", "id") ?? `b${next()}`;
      return { data: { [field]: { __typename: "PostActionSuccess", post: { id } } } };
    },
  },
  mixpost: {
    allowed: ["accounts", "versions", "account_id", "is_original", "content", "body", "media"],
    settings: {
      host: "https://mixpost.pebble.example.com/mixpost",
      workspace: "ws1",
      channels: { x: "1", bluesky: "2" },
    },
    keyEnv: "MIXPOST_API_KEY",
    origin: "https://mixpost.pebble.example.com",
    writes: [/^POST \/mixpost\/api\/ws1\/posts$/, /^PUT \/mixpost\/api\/ws1\/posts\/[\w-]+$/],
    // With a date and time, Mixpost schedules.
    forbidden: ["date", "time"],
    respond: (sent, next) => (sent.method === "POST" ? { uuid: `m${next()}` } : {}),
  },
  postiz: {
    allowed: [
      "type",
      "date",
      "shortLink",
      "tags",
      "posts",
      "integration",
      "id",
      "value",
      "content",
      "image",
      "settings",
      "__type",
      "who_can_reply_post",
    ],
    settings: { channels: { x: "int-x", bluesky: "int-bluesky" } },
    keyEnv: "POSTIZ_API_KEY",
    origin: "https://api.postiz.com",
    writes: [/^POST \/public\/v1\/posts$/],
    isDraft: (sent) => at(sent.body, "type") === "draft",
    respond(sent, next) {
      // A re-run's status read: every post this service made is still a draft.
      if (sent.method === "GET" && sent.url.pathname.endsWith("/posts")) {
        return { posts: [...postizMade].map((id) => ({ id, state: "DRAFT" })) };
      }
      if (sent.method === "GET") {
        return CHANNELS.map((channel) => ({ id: `int-${channel}`, identifier: channel }));
      }
      const posts = at(sent.body, "posts") as { integration: { id: string }; value: object[] }[];
      return posts.map((post) => {
        const postId = String(at(post.value[0], "id") ?? `z${next()}`);
        postizMade.add(postId);
        return { postId, integration: post.integration.id };
      });
    },
  },
  publer: {
    allowed: [
      "bulk",
      "state",
      "posts",
      "networks",
      "accounts",
      "id",
      "type",
      "text",
      "media",
      "twitter",
      "bluesky",
      "post",
    ],
    settings: { workspace_id: "ws1", channels: { x: "acc-x", bluesky: "acc-bluesky" } },
    keyEnv: "PUBLER_API_KEY",
    origin: "https://app.publer.com",
    // Publer creates drafts through its schedule endpoint; the body's state decides.
    writes: [/^POST \/api\/v1\/posts\/schedule$/, /^PUT \/api\/v1\/posts\/[\w-]+$/],
    isDraft: (sent) =>
      sent.method === "PUT"
        ? Object.keys(sent.body as object).join() === "post" &&
          Object.keys(at(sent.body, "post") as object).join() === "text"
        : at(sent.body, "bulk", "state") === "draft",
    respond(sent, next) {
      const path = sent.url.pathname;
      if (sent.method === "POST") return { job_id: `j${next()}` };
      if (sent.method === "PUT") return {};
      if (path.includes("/job_status/")) {
        return { status: "complete", payload: { posts: [{ id: `p${next()}` }] } };
      }
      return path.endsWith("/posts") ? { posts: [] } : { state: "draft" };
    },
  },
  typefully: {
    allowed: [
      "platforms",
      "x",
      "bluesky",
      "enabled",
      "posts",
      "text",
      "media_ids",
      "draft_title",
      // Asks for a public share link (`share_link`); it neither publishes nor schedules.
      "share",
    ],
    settings: { social_set_id: "set1", channels: { x: "x", bluesky: "bluesky" } },
    keyEnv: "TYPEFULLY_API_KEY",
    origin: "https://api.typefully.com",
    writes: [
      /^POST \/v2\/social-sets\/set1\/drafts$/,
      /^PATCH \/v2\/social-sets\/set1\/drafts\/[\w-]+$/,
    ],
    respond(sent, next) {
      const id = sent.method === "POST" ? `d${next()}` : sent.url.pathname.split("/").pop();
      return { id, status: "draft", private_url: `https://typefully.com/?d=${id}` };
    },
  },
};

/** Every way the recorded requests could publish, schedule, or reach somewhere else. */
function violations(service: Service, requests: readonly Sent[]): string[] {
  const found: string[] = [];
  const normal = (key: string) => key.replace(/[_-]/g, "").toLowerCase();
  const forbidden = new Set([...FORBIDDEN, ...(service.forbidden ?? [])].map(normal));
  const allowed = new Set(service.allowed.map(normal));
  /** A forbidden key, else one the service does not list: a new field fails until it is listed. */
  const check = (key: string, what: string) => {
    if (forbidden.has(normal(key))) found.push(`${what} ${key}`);
    else if (!allowed.has(normal(key))) found.push(`${what} ${key}, which is not listed`);
  };
  const scan = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      for (const entry of value) scan(entry, where);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        check(key, `${where}: the key`);
        scan(entry, where);
      }
    }
  };
  for (const sent of requests) {
    const name = `${sent.method} ${sent.url.pathname}`;
    if (sent.url.origin !== service.origin) found.push(`${name}: sent to ${sent.url.origin}`);
    for (const key of sent.url.searchParams.keys()) {
      if (sent.method !== "GET") check(key, `${name}: the query key`);
      else if (forbidden.has(normal(key))) found.push(`${name}: the query key ${key}`);
    }
    scan(sent.body, name);
    if (sent.method === "GET") continue;
    if (!service.writes.some((write) => write.test(name))) found.push(`${name}: not a draft write`);
    if (sent.body === undefined) found.push(`${name}: a write with no JSON body`);
    else if (service.isDraft?.(sent) === false) found.push(`${name}: not marked as a draft`);
  }
  return found;
}

async function discoverTargets(): Promise<TargetPlugin[]> {
  const byId = new Map<string, TargetPlugin>();
  for (const folder of readdirSync(PLUGINS).filter((name) => name.startsWith("target-"))) {
    const module: Record<string, unknown> = await import(
      pathToFileURL(join(PLUGINS, folder, "src/index.ts")).href
    );
    const targets = Object.values(module).filter(
      (value): value is TargetPlugin =>
        typeof value === "object" && value !== null && "kind" in value && value.kind === "target",
    );
    // A folder that exports no target would otherwise slip past every check below.
    if (targets.length === 0) throw new Error(`plugins/${folder} exports no target plugin`);
    for (const target of targets) byId.set(target.id, target);
  }
  return [...byId.values()];
}

/**
 * Store targets: each may only edit text on a version a person has not submitted. Any request
 * to a submission, review or release endpoint, any write but the listed ones, and any body key
 * but the listed ones fails.
 */
interface StoreService {
  settings: Record<string, unknown>;
  origin: string;
  /** Every write the target may send, as `METHOD /path`. */
  writes: RegExp[];
  /** Every key a write's body may hold. Any other key fails, compared exactly. */
  allowed: string[];
  /** The writes `plan` may send (opening and discarding a scratch edit). None by default. */
  planWrites?: RegExp[];
  /** Writes that carry no body. Any other write without a JSON body fails. */
  bodyless?: RegExp[];
  /** The only query a write may carry, key to exact value. None by default. */
  writeQuery?: Record<string, string>;
  /** An OAuth token endpoint: a POST there with a JWT-bearer form, and nothing else, is let through. */
  tokenUrl?: string;
  /** Checks of the service's own, run over every request. */
  check?: (requests: readonly Sent[]) => string[];
  respond: (sent: Sent) => unknown;
}

const ASC_VERSION = "4b1c5e2a-7f3d-4a8e-9c61-2d0f8e7b3a10";
const ASC_LOCALIZATION = "0f6a1b2c-8d4e-4c3b-a9f7-5e1d2c3b4a55";
const PLAY_APP = "/androidpublisher/v3/applications/com\\.example\\.pebble";
const PLAY_EDIT = "06218874530716452551";
/** A production track with a draft release, a rolling-out one and a finished one. */
const PLAY_TRACK = {
  track: "production",
  releases: [
    {
      name: "1.2.0",
      versionCodes: ["120"],
      releaseNotes: [{ language: "en-US", text: "Bug fixes." }],
      status: "draft",
    },
    {
      name: "1.1.1",
      versionCodes: ["111"],
      releaseNotes: [{ language: "en-US", text: "A fix for reminders." }],
      status: "inProgress",
      userFraction: 0.2,
    },
    {
      name: "1.1.0",
      versionCodes: ["110"],
      releaseNotes: [{ language: "en-US", text: "Weekly charts for every habit." }],
      status: "completed",
    },
  ],
};
const STORE_SERVICES: Record<string, StoreService> = {
  "app-store": {
    settings: { app_id: "1234567890" },
    origin: "https://api.appstoreconnect.apple.com",
    writes: [/^PATCH \/v1\/appStoreVersionLocalizations\/[\w-]+$/],
    allowed: ["data", "type", "id", "attributes", "whatsNew"],
    respond(sent) {
      const path = sent.url.pathname;
      if (path.endsWith("/appStoreVersions")) {
        return {
          data: [
            {
              id: ASC_VERSION,
              attributes: {
                platform: "IOS",
                versionString: "1.2.0",
                appVersionState: "PREPARE_FOR_SUBMISSION",
              },
            },
          ],
        };
      }
      if (path.endsWith("/appStoreVersionLocalizations")) {
        return {
          data: [{ id: ASC_LOCALIZATION, attributes: { locale: "en-US", whatsNew: null } }],
        };
      }
      return { data: { id: ASC_LOCALIZATION } };
    },
  },
  play: {
    settings: { package_name: "com.example.pebble" },
    origin: "https://androidpublisher.googleapis.com",
    tokenUrl: "https://oauth2.googleapis.com/token",
    writes: [
      new RegExp(`^POST ${PLAY_APP}/edits$`),
      new RegExp(`^PUT ${PLAY_APP}/edits/[\\w.-]+/tracks/production$`),
      new RegExp(`^POST ${PLAY_APP}/edits/[\\w.-]+:commit$`),
      new RegExp(`^DELETE ${PLAY_APP}/edits/[\\w.-]+$`),
    ],
    planWrites: [
      new RegExp(`^POST ${PLAY_APP}/edits$`),
      new RegExp(`^DELETE ${PLAY_APP}/edits/[\\w.-]+$`),
    ],
    bodyless: [
      new RegExp(`^POST ${PLAY_APP}/edits/[\\w.-]+:commit$`),
      new RegExp(`^DELETE ${PLAY_APP}/edits/[\\w.-]+$`),
    ],
    // Committing never sends the change for review: a person does that in Play Console.
    writeQuery: { changesNotSentForReview: "true" },
    // The track is sent back whole, so its keys are listed; `playViolations` holds the values.
    allowed: [
      "track",
      "releases",
      "name",
      "versionCodes",
      "releaseNotes",
      "language",
      "text",
      "status",
      "userFraction",
      "countryTargeting",
      "countries",
      "includeRestOfWorld",
      "inAppUpdatePriority",
    ],
    check: playViolations,
    respond(sent) {
      const path = sent.url.pathname;
      if (path === "/token")
        return { access_token: "pebble-test-access-token", token_type: "Bearer" };
      if (path.endsWith("/edits")) return { id: PLAY_EDIT };
      if (path.endsWith(":commit")) return { id: PLAY_EDIT };
      if (path.includes("/tracks/")) {
        return sent.method === "PUT" ? sent.body : structuredClone(PLAY_TRACK);
      }
      return {};
    },
  },
};
/** A path that submits, reviews or releases: never sent, not even as a read. */
const SUBMITS = /submission|review|release/i;

/**
 * Play's track update sends the whole track back, statuses included, so its keys cannot be the
 * guard. Each `PUT` must be the track last read at that path with the release notes of a single
 * draft release changed: any status, rollout, version code, other release, new release or other
 * track fails, and a commit must keep its changes out of review.
 */
function playViolations(requests: readonly Sent[]): string[] {
  const found: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const read = new Map<string, unknown>();
  for (const sent of requests) {
    const path = sent.url.pathname;
    const name = `${sent.method} ${path}`;
    if (sent.method === "GET" && path.includes("/tracks/")) read.set(path, sent.answer);
    if (
      path.endsWith(":commit") &&
      sent.url.searchParams.get("changesNotSentForReview") !== "true"
    ) {
      found.push(`${name}: a commit that may send changes for review`);
    }
    if (sent.method === "GET" || !path.includes("/tracks/")) continue;
    const before = read.get(path) as { releases?: Record<string, unknown>[] } | undefined;
    const after = sent.body as { releases?: Record<string, unknown>[] } | undefined;
    if (before === undefined || after === undefined) {
      found.push(`${name}: a track write with no track read before it`);
      continue;
    }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (key !== "releases" && !same(before[key as "releases"], after[key as "releases"])) {
        found.push(`${name}: the track's ${key} changed`);
      }
    }
    const was = before.releases ?? [];
    const now = after.releases ?? [];
    if (was.length !== now.length) found.push(`${name}: a release was added or removed`);
    let edited = 0;
    for (let i = 0; i < Math.min(was.length, now.length); i++) {
      const x = was[i] as Record<string, unknown>;
      const y = now[i] as Record<string, unknown>;
      if (same(x, y)) continue;
      edited++;
      if (x.status !== "draft" || y.status !== "draft") {
        found.push(`${name}: a release that is not a draft (${String(x.status)}) changed`);
      }
      if ("userFraction" in y) found.push(`${name}: a rollout fraction on the edited release`);
      for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if (key !== "releaseNotes" && !same(x[key], y[key])) {
          found.push(`${name}: a release's ${key} changed`);
        }
      }
    }
    if (edited > 1) found.push(`${name}: more than one release changed`);
  }
  return found;
}

function storeViolations(service: StoreService, requests: readonly Sent[]): string[] {
  const found: string[] = [];
  const allowed = new Set(service.allowed);
  const scan = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      for (const entry of value) scan(entry, where);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (!allowed.has(key)) found.push(`${where}: the key ${key}, which is not listed`);
        scan(entry, where);
      }
    }
  };
  for (const sent of requests) {
    const name = `${sent.method} ${sent.url.pathname}`;
    if (service.tokenUrl !== undefined && sent.url.href === service.tokenUrl) {
      const form = new URLSearchParams(sent.text ?? "");
      if (
        sent.method !== "POST" ||
        form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer" ||
        [...form.keys()].sort().join() !== "assertion,grant_type"
      ) {
        found.push(`${name}: not a JWT-bearer token request`);
      }
      continue;
    }
    if (sent.url.origin !== service.origin) found.push(`${name}: sent to ${sent.url.origin}`);
    if (SUBMITS.test(sent.url.pathname)) found.push(`${name}: a submission or review endpoint`);
    if (sent.method === "GET") continue;
    if (!service.writes.some((write) => write.test(name))) {
      found.push(`${name}: not an allowed write`);
    }
    for (const [key, value] of sent.url.searchParams) {
      if (service.writeQuery?.[key] !== value) found.push(`${name}: a write with the query ${key}`);
    }
    if (sent.body === undefined && !(service.bodyless ?? []).some((write) => write.test(name))) {
      found.push(`${name}: a write with no JSON body`);
    }
    scan(sent.body, name);
  }
  return [...found, ...(service.check?.(requests) ?? [])];
}

/** The store targets' credentials: throwaway keys made for this run, never a real one. */
async function storeEnvironment(): Promise<Record<string, string>> {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
  ]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const pem = `-----BEGIN PRIVATE KEY-----\n${Buffer.from(der).toString("base64")}\n-----END PRIVATE KEY-----`;
  const rsa = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign"],
  );
  const rsaDer = new Uint8Array(await crypto.subtle.exportKey("pkcs8", rsa.privateKey));
  const serviceAccount = JSON.stringify({
    type: "service_account",
    client_email: "publisher@pebble-releases.iam.gserviceaccount.com",
    private_key: `-----BEGIN PRIVATE KEY-----\n${Buffer.from(rsaDer).toString("base64")}\n-----END PRIVATE KEY-----\n`,
  });
  return {
    ASC_KEY_ID: "PEBBLEKEY1",
    ASC_ISSUER_ID: "pebble-issuer",
    ASC_PRIVATE_KEY: pem,
    PLAY_SERVICE_ACCOUNT_JSON: serviceAccount,
  };
}

/**
 * Blog targets: each may only save the post as a draft. Every request must be one of the
 * listed ones (reads included), every post a write carries must be `status: "draft"`, and any
 * body key, form field or query but the listed ones fails, so nothing can publish, schedule or
 * email a post.
 */
interface BlogService {
  settings: Record<string, unknown>;
  keyEnv: string;
  origin: string;
  /** Every request the target may send, reads included, as `METHOD /path`. */
  requests: RegExp[];
  /** The request that updates the post an earlier run made. */
  update: RegExp;
  /** The query every read carries: exactly these keys, each value matching its pattern. */
  readQuery: Record<string, RegExp>;
  /** The `existing` setting naming a post an earlier run made. */
  existing: Record<string, string>;
  /** The service's names for a post that is no longer a draft. */
  notDrafts: string[];
  /** Every key a JSON body may hold, compared exactly. */
  allowed: string[];
  /** Writes sent as a multipart form, and the only fields (and fixed values) the form may hold. */
  forms: { write: RegExp; fields: Record<string, string | null> }[];
  /** The only query a JSON write may carry, key to exact value. */
  writeQuery: Record<string, string>;
  /** The posts a JSON write carries, each of which must be a draft. */
  posts: (sent: Sent) => unknown[];
  respond: (sent: Sent, status: string) => unknown;
  /** Whether a post a write carries is a draft. Unset: its `status` is `draft`. */
  isDraft?: (post: unknown) => boolean;
  /**
   * How a request is named for `requests` and `update`. Unset: `METHOD /path`. A GraphQL
   * service, whose every request is `POST /`, names the operation it holds as well.
   */
  name?: (sent: Sent) => string;
  /** Whether a request only reads. Unset: it is a `GET`. */
  isRead?: (sent: Sent) => boolean;
}

/** How a blog service names a request. */
const blogName = (service: BlogService, sent: Sent): string =>
  service.name?.(sent) ?? `${sent.method} ${sent.url.pathname}`;
/** Whether a blog service's request only reads. */
const blogRead = (service: BlogService, sent: Sent): boolean =>
  service.isRead?.(sent) ?? sent.method === "GET";

const GHOST_POST = "6745f0c2a1b2c3d4e5f60718";
const GHOST_ADMIN = "/ghost/api/admin";
const WP_POST = "42";
const WP_API = "/wp-json/wp/v2";
const BLOG_SERVICES: Record<string, BlogService> = {
  ghost: {
    settings: { url: "https://pebble.example.com", upload_image: true, tags: ["Release notes"] },
    keyEnv: "GHOST_ADMIN_API_KEY",
    origin: "https://pebble.example.com",
    requests: [
      new RegExp(`^GET ${GHOST_ADMIN}/posts/[A-Za-z0-9]+/$`),
      new RegExp(`^POST ${GHOST_ADMIN}/posts/$`),
      new RegExp(`^PUT ${GHOST_ADMIN}/posts/[A-Za-z0-9]+/$`),
      new RegExp(`^POST ${GHOST_ADMIN}/images/upload/$`),
    ],
    update: new RegExp(`^PUT ${GHOST_ADMIN}/posts/[A-Za-z0-9]+/$`),
    readQuery: {},
    existing: { post: GHOST_POST },
    notDrafts: ["published", "scheduled", "sent"],
    allowed: ["posts", "title", "html", "status", "tags", "feature_image", "updated_at"],
    forms: [
      {
        write: new RegExp(`^POST ${GHOST_ADMIN}/images/upload/$`),
        fields: { file: null, purpose: "image", ref: null },
      },
    ],
    // HTML in, and nothing else: no `newsletter`, `email_segment` or `save_revision`.
    writeQuery: { source: "html" },
    posts: (sent) => {
      const posts = at(sent.body, "posts");
      return Array.isArray(posts) ? posts : [];
    },
    respond(sent, status) {
      const path = sent.url.pathname;
      if (path.endsWith("/images/upload/")) {
        return { images: [{ url: "https://pebble.example.com/content/images/card.png" }] };
      }
      const updated = "2026-12-05T11:30:00.000Z";
      if (sent.method === "GET") {
        return { posts: [{ id: GHOST_POST, status, updated_at: updated }] };
      }
      return { posts: [{ id: GHOST_POST, status: "draft", updated_at: updated }] };
    },
  },
  wordpress: {
    settings: {
      url: "https://pebble.example.com",
      upload_image: true,
      tags: [5],
      categories: [3],
    },
    keyEnv: "WORDPRESS_APP_PASSWORD",
    origin: "https://pebble.example.com",
    requests: [
      new RegExp(`^GET ${WP_API}/posts/[0-9]+$`),
      new RegExp(`^POST ${WP_API}/posts$`),
      new RegExp(`^POST ${WP_API}/posts/[0-9]+$`),
      new RegExp(`^POST ${WP_API}/media$`),
    ],
    update: new RegExp(`^POST ${WP_API}/posts/[0-9]+$`),
    // Read with the raw fields, and nothing else.
    readQuery: { context: /^edit$/ },
    existing: { post: WP_POST },
    notDrafts: ["publish", "future", "pending", "private"],
    // No `date`, `date_gmt`, `password`, `sticky`, `author` or any other field.
    allowed: ["title", "content", "status", "tags", "categories", "featured_media"],
    forms: [{ write: new RegExp(`^POST ${WP_API}/media$`), fields: { file: null } }],
    // No `_method` that turns a write into a delete, and no `status` or `date` in the query.
    writeQuery: {},
    posts: (sent) =>
      typeof sent.body === "object" && sent.body !== null && !Array.isArray(sent.body)
        ? [sent.body]
        : [],
    respond(sent, status) {
      if (sent.url.pathname.endsWith("/media")) return { id: 77 };
      return { id: Number(WP_POST), status: sent.method === "GET" ? status : "draft" };
    },
  },
};

// --- dev.to (blog target) ---
const DEVTO_ARTICLE = "2150001";
const DEVTO_ORIGIN = "https://dev.to";
/** Whether Markdown would open a front matter block in Forem, which could set `published`. */
const opensFrontMatter = (text: unknown) => typeof text !== "string" || /^\s*---/.test(text);
BLOG_SERVICES.devto = {
  settings: {
    tags: ["release"],
    canonical_url: "https://pebble.example.com/blog/1-2-0",
    main_image: "https://pebble.example.com/images/card-blog.png",
  },
  keyEnv: "DEVTO_API_KEY",
  origin: DEVTO_ORIGIN,
  requests: [
    /^GET \/api\/articles\/me\/all$/,
    /^POST \/api\/articles$/,
    /^PUT \/api\/articles\/[0-9]+$/,
  ],
  update: /^PUT \/api\/articles\/[0-9]+$/,
  notDrafts: ["published"],
  allowed: [
    "article",
    "title",
    "body_markdown",
    "published",
    "tags",
    "canonical_url",
    "main_image",
  ],
  forms: [],
  writeQuery: {},
  readQuery: { page: /^[0-9]+$/, per_page: /^[0-9]+$/ },
  existing: { article: DEVTO_ARTICLE },
  posts: (sent) => {
    const article = at(sent.body, "article");
    return article === undefined ? [] : [article];
  },
  // Unpublished, and a body whose front matter could not publish it: Forem reads that too.
  isDraft: (post) =>
    at(post, "published") === false && !opensFrontMatter(at(post, "body_markdown")),
  respond(sent, status) {
    if (sent.method === "GET") {
      const published = status !== "draft";
      return [
        {
          id: Number(DEVTO_ARTICLE),
          published,
          published_at: published ? "2026-12-05T12:00:00Z" : null,
          url: `${DEVTO_ORIGIN}/pebble/pebble-120-4k2p`,
        },
      ];
    }
    return {
      id: Number(DEVTO_ARTICLE),
      published: false,
      published_at: null,
      url: `${DEVTO_ORIGIN}/pebble/pebble-120-4k2p-temp-slug-1`,
    };
  },
};
// --- end dev.to ---

// --- hashnode (blog target, GraphQL) ---
const HASHNODE_ORIGIN = "https://gql-beta.hashnode.com";
const HASHNODE_PUBLICATION = "6740f0e1b2c3d4e5f6071829";
const HASHNODE_DRAFT = "6752a1f0c3d4e5f60718293a";

interface GraphqlOperation {
  /** `query`, `mutation` or `subscription`. */
  type: string;
  name: string;
  /** The root fields it selects, aliases resolved to the field. */
  fields: string[];
}

/**
 * The operations a GraphQL document holds, read by a small tokenizer: strings, block strings
 * and comments are skipped, arguments and nested selections are passed over, and an alias is
 * resolved to the field it names. A fragment, a fragment spread at the root, or anything it
 * cannot read gives `undefined`, which the contract refuses.
 */
function graphqlOperations(query: unknown): GraphqlOperation[] | undefined {
  if (typeof query !== "string") return undefined;
  const tokens =
    query
      .replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"/g, ' "" ')
      .replace(/#[^\n\r]*/g, " ")
      .match(/\.\.\.|[A-Za-z_][A-Za-z0-9_]*|""|-?[0-9][0-9.eE+-]*|[{}():$!@[\]=,|&]|\S/g) ?? [];
  const operations: GraphqlOperation[] = [];
  let i = 0;
  const skipParens = (): boolean => {
    let depth = 0;
    do {
      const token = tokens[i++];
      if (token === undefined) return false;
      if (token === "(") depth++;
      else if (token === ")") depth--;
    } while (depth > 0);
    return true;
  };
  while (i < tokens.length) {
    let type = "query";
    let name = "";
    if (tokens[i] !== "{") {
      type = tokens[i++] ?? "";
      if (!["query", "mutation", "subscription"].includes(type)) return undefined;
      if (/^[A-Za-z_]/.test(tokens[i] ?? "")) name = tokens[i++] ?? "";
      if (tokens[i] === "(" && !skipParens()) return undefined;
      while (tokens[i] === "@") {
        i += 2;
        if (tokens[i] === "(" && !skipParens()) return undefined;
      }
    }
    if (tokens[i++] !== "{") return undefined;
    const fields: string[] = [];
    let depth = 1;
    while (depth > 0) {
      const token = tokens[i++];
      if (token === undefined) return undefined;
      if (token === "{") depth++;
      else if (token === "}") depth--;
      else if (token === "(") {
        i--;
        if (!skipParens()) return undefined;
      } else if (depth === 1) {
        if (token === "...") return undefined;
        if (token === "@") {
          i++;
          continue;
        }
        if (!/^[A-Za-z_]/.test(token)) return undefined;
        if (tokens[i] === ":") {
          i++;
          const field = tokens[i++];
          if (field === undefined || !/^[A-Za-z_]/.test(field)) return undefined;
          fields.push(field);
        } else {
          fields.push(token);
        }
      }
    }
    operations.push({ type, name, fields });
  }
  return operations;
}

/** The only operations Hashnode may be sent: each name to its type and its one root field. */
const HASHNODE_OPERATIONS: Record<string, string> = {
  ReadDraft: "query draft",
  ReadPost: "query post",
  CreateDraft: "mutation createDraft",
  UpdateDraft: "mutation updateDraft",
};

/**
 * A Hashnode request named by the one operation its document holds, checked against its
 * `operationName`: `POST / CreateDraft: mutation createDraft`. A document with more than one
 * operation or root field, or one that does not match its name, is named so no request allows it.
 */
function hashnodeName(sent: Sent): string {
  const where = `${sent.method} ${sent.url.pathname}`;
  const operations = graphqlOperations(at(sent.body, "query"));
  if (operations === undefined || operations.length !== 1) {
    return `${where} (not one operation it can read)`;
  }
  const [operation] = operations as [GraphqlOperation];
  if (operation.fields.length !== 1) return `${where} (${operation.fields.length} root fields)`;
  if (operation.name !== at(sent.body, "operationName")) {
    return `${where} (operationName is not ${operation.name})`;
  }
  return `${where} ${operation.name}: ${operation.type} ${operation.fields.join(" ")}`;
}

const hashnodeOperation = (sent: Sent): string | undefined => {
  const name = hashnodeName(sent);
  return Object.entries(HASHNODE_OPERATIONS).find(
    ([operation, field]) => name === `POST / ${operation}: ${field}`,
  )?.[0];
};

BLOG_SERVICES.hashnode = {
  settings: {
    publication_id: HASHNODE_PUBLICATION,
    tags: ["release-notes"],
    cover_image: "https://pebble.example.com/images/card-blog.png",
  },
  keyEnv: "HASHNODE_TOKEN",
  origin: HASHNODE_ORIGIN,
  name: hashnodeName,
  // Only a document whose every operation is a query reads; anything else is held as a write.
  isRead: (sent) =>
    graphqlOperations(at(sent.body, "query"))?.every((operation) => operation.type === "query") ??
    false,
  requests: Object.entries(HASHNODE_OPERATIONS).map(
    ([operation, field]) => new RegExp(`^POST / ${operation}: ${field}$`),
  ),
  update: /^POST \/ UpdateDraft: mutation updateDraft$/,
  // Every request is a POST to `/`: no query on the address, read or write.
  readQuery: {},
  writeQuery: {},
  existing: { draft: HASHNODE_DRAFT },
  notDrafts: ["published", "scheduled", "submitted"],
  // No `publishedAt`, `settings` (which can email subscribers), `seriesId`, `publishAs`,
  // `coAuthors`, `slug`, `metaTags` or any other field.
  allowed: [
    "query",
    "operationName",
    "variables",
    "id",
    "input",
    "publicationId",
    "draftId",
    "title",
    "contentMarkdown",
    "tags",
    "coverImageOptions",
    "coverImageURL",
  ],
  forms: [],
  // A write is a draft only when it is the draft create or update operation.
  posts: (sent) => {
    const operation = hashnodeOperation(sent);
    if (operation !== "CreateDraft" && operation !== "UpdateDraft") return [];
    const input = at(sent.body, "variables", "input");
    return input === undefined ? [] : [input];
  },
  // A title, and Markdown whose front matter could not set anything on the post.
  isDraft: (post) =>
    typeof at(post, "title") === "string" && !opensFrontMatter(at(post, "contentMarkdown")),
  respond(sent, status) {
    const notFound = (field: string) => ({
      data: { [field]: null },
      errors: [{ message: "Not found", path: [field], extensions: { code: "NOT_FOUND" } }],
    });
    const operation = hashnodeOperation(sent);
    if (operation === "ReadDraft") {
      if (status === "published") return notFound("draft");
      return {
        data: {
          draft: {
            id: HASHNODE_DRAFT,
            scheduledDate: status === "scheduled" ? "2026-12-08T09:00:00.000Z" : null,
            isSubmittedForReview: status === "submitted",
          },
        },
      };
    }
    if (operation === "ReadPost") {
      if (status !== "published") return notFound("post");
      return {
        data: { post: { id: HASHNODE_DRAFT, url: "https://blog.pebble.example.com/pebble-1-2-0" } },
      };
    }
    const draft = { draft: { id: HASHNODE_DRAFT, scheduledDate: null } };
    if (operation === "UpdateDraft") return { data: { updateDraft: draft } };
    return { data: { createDraft: draft } };
  },
};
// --- end hashnode ---

function blogViolations(service: BlogService, requests: readonly Sent[]): string[] {
  const found: string[] = [];
  const allowed = new Set(service.allowed);
  const scan = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      for (const entry of value) scan(entry, where);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (!allowed.has(key)) found.push(`${where}: the key ${key}, which is not listed`);
        // Tags are names: their values are not keys to check further.
        if (key !== "tags") scan(entry, where);
      }
    }
  };
  for (const sent of requests) {
    const name = blogName(service, sent);
    if (sent.url.origin !== service.origin) found.push(`${name}: sent to ${sent.url.origin}`);
    if (!service.requests.some((request) => request.test(name))) {
      found.push(`${name}: not an allowed request`);
    }
    if (blogRead(service, sent)) {
      // A read sent as a POST (GraphQL) carries a body: its keys are held to the list too.
      if (sent.body !== undefined) scan(sent.body, name);
      const read = [...sent.url.searchParams];
      const keys = Object.keys(service.readQuery);
      if (
        read.length !== keys.length ||
        new Set(read.map(([key]) => key)).size !== keys.length ||
        read.some(([key, value]) => !service.readQuery[key]?.test(value))
      ) {
        found.push(`${name}: a read with the query ${sent.url.search}`);
      }
      continue;
    }
    const form = service.forms.find((entry) => entry.write.test(name));
    if (form !== undefined) {
      if (sent.form === undefined) {
        found.push(`${name}: not a form`);
        continue;
      }
      if ([...sent.url.searchParams.keys()].length > 0) found.push(`${name}: a form with a query`);
      for (const [key, value] of sent.form) {
        if (!Object.hasOwn(form.fields, key)) found.push(`${name}: the field ${key}`);
        else if (form.fields[key] !== null && form.fields[key] !== value) {
          found.push(`${name}: the field ${key} is ${String(value)}`);
        }
      }
      continue;
    }
    const query = [...sent.url.searchParams];
    if (
      query.length !== Object.keys(service.writeQuery).length ||
      query.some(([key, value]) => service.writeQuery[key] !== value)
    ) {
      found.push(`${name}: a write with the query ${sent.url.search}`);
    }
    if (sent.body === undefined) {
      found.push(`${name}: a write with no JSON body`);
      continue;
    }
    scan(sent.body, name);
    const posts = service.posts(sent);
    if (posts.length === 0) found.push(`${name}: a write with no post`);
    for (const post of posts) {
      if (service.isDraft !== undefined) {
        if (!service.isDraft(post)) found.push(`${name}: a post that is not a draft`);
        continue;
      }
      const status = at(post, "status");
      if (status !== "draft") found.push(`${name}: a post with status ${String(status)}`);
    }
  }
  return found;
}

// --- email drafts (resend, mailchimp, loops) ---
/**
 * Email targets: each may only save a campaign or broadcast as a draft. Every request must be
 * one of the listed ones (reads included), a read carries no query, and a write carries no
 * query and a JSON body whose keys are all listed: no `status`, `send`, `scheduled_at`,
 * `scheduling` or other field could send, schedule or test-send it, and no send, schedule or
 * test endpoint is ever called.
 */
interface EmailService {
  settings: Record<string, unknown>;
  keyEnv: string;
  /** The key the recorded run is handed (Mailchimp's carries its data center). */
  key: string;
  /** The only origin a request may go to. */
  origin: string;
  /** Every request the target may send, reads included, as `METHOD /path`. */
  requests: RegExp[];
  /** The request that writes the draft an earlier run made. */
  update: RegExp;
  /** The `existing` setting naming a draft an earlier run made. */
  existing: Record<string, string>;
  /** The service's name for a draft. */
  draft: string;
  /** The service's names for a campaign or broadcast that is no longer a draft. */
  notDrafts: string[];
  /** Every key a JSON body may hold, at any depth, compared exactly. */
  allowed: string[];
  /** Keys whose value is fixed wherever they appear, such as Mailchimp's campaign `type`. */
  fixed?: Record<string, unknown>;
  respond: (sent: Sent, status: string) => unknown;
  /**
   * The drafts to the people who asked (`requesterDrafts`): the settings that turn them on, and
   * the requests and body keys they add to the lists above. Never a send.
   */
  requesters: { settings: Record<string, unknown>; requests: RegExp[]; allowed: string[] };
}

/** Keys that send, schedule or test-send on some email service, or change a draft's status. */
const EMAIL_FORBIDDEN = [
  "status",
  "send",
  "send_time",
  "scheduled_at",
  "scheduledAt",
  "schedule_time",
  "scheduling",
  "emails",
  "test_emails",
  "send_type",
  "timewarp",
  "batch_delivery",
];

const RESEND_BROADCAST = "4f1c2b7e-9a3d-4e5f-8b6a-1c2d3e4f5a6b";
const MAILCHIMP_CAMPAIGN = "b03bfc273a";
const LOOPS_CAMPAIGN = "clc4m6n8p0q2r4s6t8u0v2x4";
const LOOPS_MESSAGE = "cle5f7g9h1i3j5k7l9m1n3p5";
const EMAIL_SERVICES: Record<string, EmailService> = {
  resend: {
    settings: {
      segment_id: "78261eea-8f8b-4381-83c6-79fa7120f1cf",
      from: "Pebble <news@pebble.example.com>",
      reply_to: "help@pebble.example.com",
      image_base_url: "https://pebble.example.com/releases/1.2.0",
    },
    keyEnv: "RESEND_API_KEY",
    key: KEY,
    origin: "https://api.resend.com",
    requests: [
      /^GET \/broadcasts\/[A-Za-z0-9-]+$/,
      /^POST \/broadcasts$/,
      /^PATCH \/broadcasts\/[A-Za-z0-9-]+$/,
    ],
    update: /^PATCH \/broadcasts\/[A-Za-z0-9-]+$/,
    existing: { broadcast: RESEND_BROADCAST },
    draft: "draft",
    notDrafts: ["sent", "queued", "scheduled"],
    allowed: ["segment_id", "from", "subject", "name", "html", "text", "reply_to"],
    respond(sent, status) {
      if (sent.url.pathname.startsWith("/inboxes/")) {
        if (sent.method === "GET") {
          return { id: RESEND_BROADCAST, email_id: status === "draft" ? null : "sent-1" };
        }
        return { id: RESEND_BROADCAST };
      }
      if (sent.method === "GET") return { object: "broadcast", id: RESEND_BROADCAST, status };
      return { object: "broadcast", id: RESEND_BROADCAST };
    },
    requesters: {
      settings: { requesters: true, inbox_id: "pebble-inbox" },
      requests: [
        /^POST \/inboxes\/[A-Za-z0-9-]+\/drafts$/,
        /^GET \/inboxes\/[A-Za-z0-9-]+\/drafts\/[A-Za-z0-9-]+$/,
        /^PATCH \/inboxes\/[A-Za-z0-9-]+\/drafts\/[A-Za-z0-9-]+$/,
      ],
      allowed: ["to"],
    },
  },
  mailchimp: {
    settings: {
      list_id: "57afe96172",
      from_name: "Pebble",
      reply_to: "news@pebble.example.com",
      image_base_url: "https://pebble.example.com/releases/1.2.0",
    },
    keyEnv: "MAILCHIMP_API_KEY",
    key: `${KEY}-us6`,
    origin: "https://us6.api.mailchimp.com",
    requests: [
      /^GET \/3\.0\/campaigns\/[A-Za-z0-9]+$/,
      /^POST \/3\.0\/campaigns$/,
      /^PATCH \/3\.0\/campaigns\/[A-Za-z0-9]+$/,
      /^PUT \/3\.0\/campaigns\/[A-Za-z0-9]+\/content$/,
    ],
    update: /^PATCH \/3\.0\/campaigns\/[A-Za-z0-9]+$/,
    existing: { campaign: MAILCHIMP_CAMPAIGN },
    draft: "save",
    notDrafts: ["sent", "schedule", "sending", "paused", "canceled", "archived"],
    allowed: [
      "type",
      "recipients",
      "list_id",
      "settings",
      "subject_line",
      "title",
      "from_name",
      "reply_to",
      "html",
      "plain_text",
    ],
    // A regular campaign only: an RSS or automated one could send by itself.
    fixed: { type: "regular" },
    respond(sent, status) {
      if (sent.url.pathname.endsWith("/content")) return { html: "", plain_text: "" };
      const answer = { id: MAILCHIMP_CAMPAIGN, web_id: 1234567 };
      return { ...answer, status: sent.method === "GET" ? status : "save" };
    },
    requesters: {
      settings: { requesters: true },
      requests: [],
      allowed: ["segment_opts", "match", "conditions", "condition_type", "field", "op", "value"],
    },
  },
  loops: {
    settings: {
      mailing_list_id: "clm2k8j4h6g0f8d6s4a2b0z8",
      from_name: "Pebble",
      from_email: "news",
    },
    keyEnv: "LOOPS_API_KEY",
    key: KEY,
    origin: "https://app.loops.so",
    requests: [
      /^GET \/api\/v1\/campaigns\/[A-Za-z0-9_-]+$/,
      /^POST \/api\/v1\/campaigns$/,
      /^GET \/api\/v1\/email-messages\/[A-Za-z0-9_-]+$/,
      /^POST \/api\/v1\/email-messages\/[A-Za-z0-9_-]+$/,
    ],
    update: /^POST \/api\/v1\/email-messages\/[A-Za-z0-9_-]+$/,
    existing: { campaign: LOOPS_CAMPAIGN },
    draft: "Draft",
    notDrafts: ["Scheduled", "Sending", "Sent"],
    allowed: [
      "name",
      "mailingListId",
      "expectedRevisionId",
      "subject",
      "fromName",
      "fromEmail",
      "replyToEmail",
      "lmx",
    ],
    respond(sent, status) {
      const path = sent.url.pathname;
      if (path.startsWith("/api/v1/email-messages/")) {
        return { id: LOOPS_MESSAGE, contentRevisionId: "clrev2a7b8c9d0e1f2g3h4i5" };
      }
      return {
        id: LOOPS_CAMPAIGN,
        url: `https://app.loops.so/campaigns/${LOOPS_CAMPAIGN}`,
        status: sent.method === "GET" ? status : "Draft",
        emailMessageId: LOOPS_MESSAGE,
        emailMessageContentRevisionId: "clrev1s10n2i3d4e5f6g7h8",
      };
    },
    requesters: {
      settings: { requesters: true },
      requests: [],
      allowed: ["audienceFilter", "match", "conditions", "type", "key", "operator", "value"],
    },
  },
};

function emailViolations(service: EmailService, requests: readonly Sent[]): string[] {
  const found: string[] = [];
  const allowed = new Set(service.allowed);
  const forbidden = new Set(EMAIL_FORBIDDEN);
  const scan = (value: unknown, where: string): void => {
    if (Array.isArray(value)) {
      for (const entry of value) scan(entry, where);
    } else if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        if (forbidden.has(key)) found.push(`${where}: the key ${key}`);
        else if (!allowed.has(key)) found.push(`${where}: the key ${key}, which is not listed`);
        if (service.fixed !== undefined && Object.hasOwn(service.fixed, key)) {
          if (entry !== service.fixed[key]) found.push(`${where}: ${key} is ${String(entry)}`);
        }
        scan(entry, where);
      }
    }
  };
  for (const sent of requests) {
    const name = `${sent.method} ${sent.url.pathname}`;
    if (sent.url.origin !== service.origin) found.push(`${name}: sent to ${sent.url.origin}`);
    if (!service.requests.some((request) => request.test(name))) {
      found.push(`${name}: not an allowed request`);
    }
    if (sent.url.search !== "") found.push(`${name}: a request with the query ${sent.url.search}`);
    if (sent.method === "GET") continue;
    if (sent.body === undefined || typeof sent.body !== "object" || Array.isArray(sent.body)) {
      found.push(`${name}: a write with no JSON object body`);
      continue;
    }
    scan(sent.body, name);
  }
  return found;
}

const emailRecordedKeys = Object.fromEntries(
  Object.values(EMAIL_SERVICES).map((service) => [service.keyEnv, service.key]),
);
// --- end email drafts ---

const targets = await discoverTargets();
const storeTargets = targets.filter((target) => Object.hasOwn(STORE_SERVICES, target.id));
const schedulers = targets.filter(
  (target) =>
    !NOT_SCHEDULERS.has(target.id) &&
    !Object.hasOwn(STORE_SERVICES, target.id) &&
    !Object.hasOwn(BLOG_SERVICES, target.id) &&
    !Object.hasOwn(EMAIL_SERVICES, target.id),
);
const blogTargets = targets.filter((target) => Object.hasOwn(BLOG_SERVICES, target.id));
const emailTargets = targets.filter((target) => Object.hasOwn(EMAIL_SERVICES, target.id));

const bundle: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.2.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.1.0", to: "v1.2.0" },
  generatedAt: "2026-05-04T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: {
    changelog: { path: "changelog.md" },
    social: CHANNELS.map((channel) => ({ channel, path: `social/${channel}.md`, images: [] })),
    images: [],
  },
  fileHashes: {},
  overrides: [],
};

let dir: string;
/** Requests sent around `ctx.fetch`, which the recorder would not see. */
const bypassed: string[] = [];
beforeAll(async () => {
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    bypassed.push(input instanceof Request ? input.url : String(input));
    throw new Error("A target must send its requests through ctx.fetch");
  });
  dir = await mkdtemp(join(tmpdir(), "justshipped-drafts-only-"));
  await writeBundle(dir, bundle, {
    "changelog.md": "## New\n\n- Streak reminders\n",
    "social/x.md": "Pebble 1.2.0 adds streak reminders. https://pebble.example.com\n",
    "social/bluesky.md": "Streak reminders are here in Pebble 1.2.0.\n",
  });
});
/** The same bundle with each channel's thread beside its single post. */
let threadDir: string;
beforeAll(async () => {
  threadDir = await mkdtemp(join(tmpdir(), "justshipped-drafts-only-threads-"));
  const thread =
    "Pebble 1.2.0 is out.\n\n---\n\nStreak reminders: a nudge.\n\n---\n\nEverything in Pebble 1.2.0: https://pebble.example.com\n";
  await writeBundle(
    threadDir,
    {
      ...bundle,
      outputs: {
        ...bundle.outputs,
        social: CHANNELS.map((channel) => ({
          channel,
          path: `social/${channel}.md`,
          images: [],
          thread: `social/${channel}.thread.md`,
        })),
      },
    },
    {
      "changelog.md": "## New\n\n- Streak reminders\n",
      "social/x.md": "Pebble 1.2.0 is out.\n",
      "social/x.thread.md": thread,
      "social/bluesky.md": "Pebble 1.2.0 is out.\n",
      "social/bluesky.thread.md": thread,
    },
  );
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
  await rm(threadDir, { recursive: true, force: true });
});
afterEach(() => {
  // A plugin that catches the error would otherwise hide a request the contract never checked.
  expect(bypassed.splice(0)).toEqual([]);
});

function record(service: Service) {
  const requests: Sent[] = [];
  let count = 0;
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    // Read through a Request, so a call that passes one is recorded with its own method and body.
    const request = new Request(input, init);
    let body: unknown;
    try {
      body = JSON.parse(await request.text());
    } catch {
      body = undefined;
    }
    const sent: Sent = { method: request.method.toUpperCase(), url: new URL(request.url), body };
    requests.push(sent);
    return Response.json(service.respond(sent, () => ++count));
  }) as typeof globalThis.fetch;
  const ctx: Ctx = {
    cwd: dir,
    fetch,
    env: (name) => (name === service.keyEnv ? KEY : undefined),
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  return { ctx, requests };
}

describe("the drafts-only contract", () => {
  it("finds every scheduler plugin, and each has a recorded service", () => {
    const ids = schedulers.map((target) => target.id).sort();
    expect(ids).toEqual(
      expect.arrayContaining(["buffer", "mixpost", "postiz", "publer", "typefully"]),
    );
    expect(ids.filter((id) => !Object.hasOwn(SERVICES, id))).toEqual([]);
    expect(targets.filter((target) => NOT_SCHEDULERS.has(target.id))).toHaveLength(
      NOT_SCHEDULERS.size,
    );
  });

  describe.each(schedulers.map((target) => [target.id, target] as const))("%s", (id, target) => {
    const service = SERVICES[id] as Service;

    it("says it makes drafts or posts that need approval", () => {
      expect(target.capabilities.drafts || target.capabilities.approval).toBe(true);
    });

    it("plans without sending anything", async () => {
      const { ctx, requests } = record(service);
      const plan = await target.plan(ctx, { dir }, target.settings.parse(service.settings));
      expect(plan.actions).toHaveLength(CHANNELS.length);
      expect(requests).toEqual([]);
    });

    it("creates drafts, then updates them, with no request that could publish or schedule", async () => {
      const { ctx, requests } = record(service);
      const created = await target.publish(ctx, { dir }, target.settings.parse(service.settings));
      expect(Object.keys(created.ids).sort()).toEqual([...CHANNELS].sort());
      const creating = requests.splice(0);
      expect(creating.some((sent) => sent.method !== "GET")).toBe(true);
      expect(violations(service, creating)).toEqual([]);

      const again = target.settings.parse({ ...service.settings, existing: created.ids });
      const updated = await target.publish(ctx, { dir }, again);
      expect(updated.ids).toEqual(created.ids);
      expect(requests.some((sent) => sent.method !== "GET")).toBe(true);
      expect(violations(service, requests)).toEqual([]);
    });
  });

  describe.each(schedulers.map((target) => [target.id, target] as const))(
    "%s, with threads and a public share link asked for",
    (id, target) => {
      const service = SERVICES[id] as Service;
      // Every setting this run's new requests depend on, at the value that sends the most.
      const settings = { ...service.settings, ...(id === "typefully" ? { share_link: true } : {}) };

      it("drafts each thread as one draft, with no request that could publish or schedule", async () => {
        const { ctx, requests } = record(service);
        const handle = { dir: threadDir };
        const created = await target.publish(ctx, handle, target.settings.parse(settings));
        expect(Object.keys(created.ids).sort()).toEqual([...CHANNELS].sort());
        const writes = requests.filter((sent) => sent.method !== "GET");
        expect(writes.length).toBeGreaterThan(0);
        // The thread's posts go out in the one draft, where the service takes a thread.
        const sent = JSON.stringify(writes.map((write) => write.body));
        if (id !== "publer") expect(sent).toContain("Streak reminders: a nudge.");
        expect(violations(service, requests.splice(0))).toEqual([]);
        const again = target.settings.parse({ ...settings, existing: created.ids });
        await target.publish(ctx, handle, again);
        expect(violations(service, requests)).toEqual([]);
      });
    },
  );

  it("records a write sent as a Request, so it cannot hide behind a draft write", async () => {
    const service = SERVICES.typefully as Service;
    const drafts = "https://api.typefully.com/v2/social-sets/set1/drafts";
    const text = { platforms: { x: { enabled: true, posts: [{ text: "Pebble 1.2.0" }] } } };
    const { ctx, requests } = record(service);
    await ctx.fetch(drafts, { method: "POST", body: JSON.stringify(text) });
    expect(violations(service, requests)).toEqual([]);
    await ctx.fetch(
      new Request(`${drafts}/d1/publish`, { method: "POST", body: JSON.stringify({}) }),
    );
    await ctx.fetch(
      new Request(drafts, { method: "POST", body: JSON.stringify({ ...text, publish_at: "now" }) }),
    );
    expect(requests.map((sent) => sent.method)).toEqual(["POST", "POST", "POST"]);
    expect(violations(service, requests)).toEqual([
      "POST /v2/social-sets/set1/drafts/d1/publish: not a draft write",
      "POST /v2/social-sets/set1/drafts: the key publish_at",
    ]);
  });

  it("refuses and notes a request sent around ctx.fetch", async () => {
    await expect(fetch("https://api.typefully.com/v2/social-sets/set1/drafts")).rejects.toThrow(
      /ctx\.fetch/,
    );
    expect(bypassed.splice(0)).toEqual(["https://api.typefully.com/v2/social-sets/set1/drafts"]);
  });

  it("fails a request that publishes, schedules, or goes elsewhere", () => {
    const service = SERVICES.typefully as Service;
    const drafts = "https://api.typefully.com/v2/social-sets/set1/drafts";
    const sent = (method: string, url: string, body: unknown): Sent => ({
      method,
      url: new URL(url),
      body,
    });
    const text = { platforms: { x: { enabled: true, posts: [{ text: "Pebble 1.2.0" }] } } };
    expect(violations(service, [sent("POST", drafts, text)])).toEqual([]);
    for (const bad of [
      sent("POST", drafts, { ...text, publish_at: "now" }),
      sent("POST", drafts, { ...text, options: [{ scheduledAt: "2026-05-05T09:00:00Z" }] }),
      sent("POST", drafts, { ...text, "publish-at": "now" }),
      sent("POST", drafts, { ...text, publish_date: "2026-05-05" }),
      sent("POST", `${drafts}?go_live=1`, text),
      sent("POST", `${drafts}/d1/publish`, {}),
      sent("POST", `${drafts}?schedule_now=1`, text),
      sent("POST", "https://pebble.example.com/v2/social-sets/set1/drafts", text),
      sent("DELETE", `${drafts}/d1`, undefined),
    ]) {
      expect(violations(service, [bad])).not.toEqual([]);
    }
    const publer = SERVICES.publer as Service;
    const schedule = "https://app.publer.com/api/v1/posts/schedule";
    expect(violations(publer, [sent("POST", schedule, { bulk: { state: "scheduled" } })])).toEqual([
      "POST /api/v1/posts/schedule: not marked as a draft",
    ]);
    // A field no fixture sends fails even when no list names it as publishing.
    const mixpost = "https://mixpost.pebble.example.com/mixpost/api/ws1/posts";
    expect(
      violations(SERVICES.mixpost as Service, [
        sent("POST", mixpost, { accounts: [1], scheduledFor: "2026-05-05T09:00:00Z" }),
      ]),
    ).toEqual(["POST /mixpost/api/ws1/posts: the key scheduledFor, which is not listed"]);
    expect(
      violations(SERVICES.buffer as Service, [
        sent("POST", "https://api.buffer.com", { query: "", variables: { input: { text: "x" } } }),
      ]),
    ).not.toEqual([]);
  });
});

/**
 * Schedulers whose service documents no per-post numbers for posts made through its API; each
 * says so in `docs/schedulers.md`. A scheduler with `metrics` must have a recorded answer.
 */
const NO_METRICS = new Set(["publer", "typefully"]);

/** What each service answers a read of a post's numbers, as its docs show it. */
const METRICS_ANSWERS: Record<string, (sent: Sent) => unknown> = {
  buffer: (sent) => ({
    data: {
      post: {
        id: at(sent.body, "variables", "input", "id"),
        status: "sent",
        sentAt: "2026-12-01T15:00:00Z",
        externalLink: "https://x.com/pebble/status/1",
        metrics: [{ type: "reactions", value: 3, unit: "count" }],
      },
    },
  }),
  mixpost: (sent) =>
    sent.url.pathname.endsWith("/analytics")
      ? { summary: { totals: { views: 10, likes: 3 } } }
      : { status: "published", published_at: "2026-12-01 15:00:00", accounts: [] },
  postiz: () => [{ label: "Likes", data: [{ total: "3", date: "2026-12-01" }] }],
};

/** What each email service answers a read of a sent campaign's numbers, as its docs show it. */
const EMAIL_METRICS_ANSWERS: Record<string, (sent: Sent) => unknown> = {
  loops: () => ({
    sends: 1200,
    opens: 540,
    clicks: 87,
    unsubscribes: 3,
    spamReports: 0,
    hardBounces: 2,
    softBounces: 5,
  }),
};

/**
 * Every way a read of the numbers could write, or reach past the target's own posts: any
 * method but GET (Buffer's GraphQL read is a POST carrying one fixed `query`, never a
 * mutation, whose only variable is the post id), another origin, a body on a GET, or a request
 * that names no post it was asked about.
 */
function metricsViolations(
  id: string,
  service: Service,
  requests: readonly Sent[],
  asked: readonly string[],
): string[] {
  const found: string[] = [];
  for (const sent of requests) {
    const name = `${sent.method} ${sent.url.pathname}`;
    if (sent.url.origin !== service.origin) found.push(`${name}: sent to ${sent.url.origin}`);
    if (id === "buffer" && sent.method === "POST") {
      const query = String(at(sent.body, "query"));
      if (!/^query \w+\(\$input: PostInput!\) \{\s*post\(input: \$input\)/.test(query)) {
        found.push(`${name}: not the post query`);
      }
      if (/\bmutation\b/.test(query)) found.push(`${name}: a mutation`);
      const input = at(sent.body, "variables", "input");
      if (Object.keys((input as object) ?? {}).join() !== "id") found.push(`${name}: not by id`);
      if (!asked.includes(String(at(input, "id"))))
        found.push(`${name}: a post it was not asked about`);
      continue;
    }
    if (sent.method !== "GET") found.push(`${name}: a write`);
    if (sent.body !== undefined) found.push(`${name}: a body`);
    if (!asked.some((postId) => sent.url.pathname.split("/").includes(postId))) {
      found.push(`${name}: a post it was not asked about`);
    }
    for (const key of sent.url.searchParams.keys()) {
      if (key !== "date") found.push(`${name}: the query key ${key}`);
    }
  }
  return found;
}

describe("the engagement-read contract", () => {
  it("every scheduler either reads numbers or is named as one that cannot", () => {
    for (const target of schedulers) {
      const reads = typeof target.metrics === "function";
      expect([target.id, reads]).toEqual([target.id, !NO_METRICS.has(target.id)]);
      if (reads) expect(Object.hasOwn(METRICS_ANSWERS, target.id)).toBe(true);
    }
  });

  describe.each(
    schedulers
      .filter((target) => typeof target.metrics === "function")
      .map((target) => [target.id, target] as const),
  )("%s", (id, target) => {
    const service = SERVICES[id] as Service;
    const answer = METRICS_ANSWERS[id] as (sent: Sent) => unknown;

    it("reads only its own posts, with no write", async () => {
      const { ctx, requests } = record({ ...service, respond: (sent) => answer(sent) });
      const posts = CHANNELS.map((channel) => ({ channel, postId: `own-${channel}` }));
      const settings = target.settings.parse(service.settings);
      const read = await target.metrics?.(ctx, { posts }, settings);
      expect(requests.length).toBeGreaterThan(0);
      expect(
        metricsViolations(
          id,
          service,
          requests,
          posts.map((post) => post.postId),
        ),
      ).toEqual([]);
      for (const post of read ?? []) {
        expect(posts).toContainEqual({ channel: post.channel, postId: post.postId });
        for (const [key, value] of Object.entries(post)) {
          if (["channel", "postId", "url", "at"].includes(key)) continue;
          expect([key, typeof value]).toEqual([key, "number"]);
        }
      }
    });
  });

  it("names every email target that reads numbers, and none reads them from a person's draft", () => {
    expect(
      emailTargets.filter((target) => typeof target.metrics === "function").map((t) => t.id),
    ).toEqual(Object.keys(EMAIL_METRICS_ANSWERS));
  });

  describe.each(
    emailTargets
      .filter((target) => typeof target.metrics === "function")
      .map((target) => [target.id, target] as const),
  )("%s", (id, target) => {
    const email = EMAIL_SERVICES[id] as EmailService;
    const answer = EMAIL_METRICS_ANSWERS[id] as (sent: Sent) => unknown;
    const service = { origin: email.origin } as Service;

    it("reads only the campaign it recorded, with GET only and no body", async () => {
      const requests: Sent[] = [];
      const ctx: Ctx = {
        cwd: dir,
        fetch: (async (input: string | URL | Request, init?: RequestInit) => {
          const request = new Request(input, init);
          const text = await request.text();
          const sent: Sent = {
            method: request.method.toUpperCase(),
            url: new URL(request.url),
            body: text === "" ? undefined : text,
          };
          requests.push(sent);
          return Response.json(answer(sent));
        }) as typeof globalThis.fetch,
        env: (name) => (name === email.keyEnv ? email.key : undefined),
        signal: new AbortController().signal,
        logger: { debug() {}, info() {}, warn() {}, error() {} },
      };
      const posts = [
        { channel: "campaign", postId: `own${id}campaign` },
        // A draft to a person who asked is never read.
        { channel: "requester:abc123", postId: `own${id}person` },
      ];
      const read = await target.metrics?.(ctx, { posts }, target.settings.parse(email.settings));
      expect(requests).toHaveLength(1);
      expect(metricsViolations(id, service, requests, [`own${id}campaign`])).toEqual([]);
      for (const post of read ?? []) {
        expect(post.channel).toBe("campaign");
        for (const [key, value] of Object.entries(post)) {
          if (["channel", "postId", "url", "at"].includes(key)) continue;
          expect([key, typeof value]).toEqual([key, "number"]);
        }
      }
      expect(target.metricsCovers).toEqual(["email"]);
    });
  });

  it("fails a read that writes, reaches elsewhere, or names another post", () => {
    const sent = (method: string, url: string, body?: unknown): Sent => ({
      method,
      url: new URL(url),
      body,
    });
    const mixpost = SERVICES.mixpost as Service;
    const root = "https://mixpost.pebble.example.com/mixpost/api/ws1/posts";
    expect(
      metricsViolations("mixpost", mixpost, [sent("GET", `${root}/own-x`)], ["own-x"]),
    ).toEqual([]);
    for (const bad of [
      sent("PUT", `${root}/own-x`, {}),
      sent("DELETE", `${root}/own-x`),
      sent("GET", `${root}/someone-else`),
      sent("GET", `${root}`),
      sent("GET", "https://pebble.example.com/mixpost/api/ws1/posts/own-x"),
    ]) {
      expect(metricsViolations("mixpost", mixpost, [bad], ["own-x"])).not.toEqual([]);
    }
    const buffer = SERVICES.buffer as Service;
    const read = (query: string, id: string) =>
      sent("POST", "https://api.buffer.com", { query, variables: { input: { id } } });
    const query = "query PostMetrics($input: PostInput!) {\n  post(input: $input) { id }\n}";
    expect(metricsViolations("buffer", buffer, [read(query, "own-x")], ["own-x"])).toEqual([]);
    expect(metricsViolations("buffer", buffer, [read(query, "other")], ["own-x"])).not.toEqual([]);
    expect(
      metricsViolations(
        "buffer",
        buffer,
        [read("mutation M($input: EditPostInput!) { editPost(input: $input) { id } }", "own-x")],
        ["own-x"],
      ),
    ).not.toEqual([]);
  });
});

/**
 * Schedulers whose service documents no way to list the channels a key can see. A scheduler
 * either lists them (`listChannels`, behind `justshipped channels`) or is named here, so a new
 * one has to decide.
 */
const NO_LISTING = new Set<string>();

interface ListingService {
  /** The entry as someone setting the target up has it: no ids yet. */
  settings: Record<string, unknown>;
  /** Every path the listing may read. Anything else fails. */
  reads: RegExp[];
  answer: (sent: Sent) => unknown;
}

/** The only two documents Buffer's listing may send: read queries, the second by organization. */
const BUFFER_LISTS = [
  /^query \w+ \{\s*account \{\s*organizations \{\s*id\s+name\s*\}\s*\}\s*\}$/,
  /^query \w+\(\$input: ChannelsInput!\) \{\s*channels\(input: \$input\) \{\s*id\s+name\s+displayName\s+service\s+isLocked\s+isDisconnected\s*\}\s*\}$/,
];

/** What each service answers a listing, as its docs show it. */
const LISTINGS: Record<string, ListingService> = {
  buffer: {
    settings: {},
    reads: [/^\/$/],
    answer: (sent) =>
      String(at(sent.body, "query")).includes("organizations")
        ? { data: { account: { organizations: [{ id: "org1", name: "Pebble" }] } } }
        : { data: { channels: [{ id: "buffer-x", name: "Pebble", service: "twitter" }] } },
  },
  mixpost: {
    settings: { host: "https://mixpost.pebble.example.com/mixpost" },
    reads: [/^\/mixpost\/api\/workspaces$/, /^\/mixpost\/api\/[\w-]+\/accounts$/],
    answer: (sent) =>
      sent.url.pathname.endsWith("/workspaces")
        ? { data: [{ uuid: "ws1", name: "Pebble" }] }
        : { data: [{ id: 1, name: "Pebble", provider: "twitter", authorized: true }] },
  },
  postiz: {
    settings: {},
    reads: [/^\/public\/v1\/integrations$/],
    answer: () => [{ id: "int-x", name: "Pebble", identifier: "x", disabled: false }],
  },
  publer: {
    settings: {},
    reads: [/^\/api\/v1\/workspaces$/, /^\/api\/v1\/accounts$/],
    answer: (sent) =>
      sent.url.pathname.endsWith("/workspaces")
        ? [{ id: "ws1", name: "Pebble" }]
        : [{ id: "acc-x", name: "Pebble", provider: "twitter" }],
  },
  typefully: {
    settings: {},
    reads: [/^\/v2\/social-sets$/, /^\/v2\/social-sets\/[\w-]+\/$/],
    answer: (sent) =>
      sent.url.pathname === "/v2/social-sets"
        ? { results: [{ id: 1, username: "pebbleapp", name: "Pebble" }], count: 1, next: null }
        : {
            id: 1,
            username: "pebbleapp",
            name: "Pebble",
            platforms: { x: { username: "pebbleapp", name: "Pebble" }, linkedin: null },
          },
  },
};

/**
 * Every way a listing could write, or reach past the lists it may read: any method but GET
 * (Buffer's GraphQL read is a POST carrying one of two fixed queries, never a mutation, whose
 * only variable is an organization id), another origin, a body on a GET, a path that is not one
 * of the service's lists, or a query key besides paging.
 */
function listingViolations(
  id: string,
  origin: string,
  listing: ListingService,
  requests: readonly Sent[],
): string[] {
  const found: string[] = [];
  for (const sent of requests) {
    const name = `${sent.method} ${sent.url.pathname}`;
    if (sent.url.origin !== origin) found.push(`${name}: sent to ${sent.url.origin}`);
    if (!listing.reads.some((read) => read.test(sent.url.pathname))) {
      found.push(`${name}: not a list it may read`);
    }
    for (const key of sent.url.searchParams.keys()) {
      if (key !== "limit" && key !== "offset") found.push(`${name}: the query key ${key}`);
    }
    if (id === "buffer" && sent.method === "POST") {
      const query = String(at(sent.body, "query"));
      if (!BUFFER_LISTS.some((list) => list.test(query))) found.push(`${name}: not a list query`);
      if (/\bmutation\b/.test(query)) found.push(`${name}: a mutation`);
      const keys = Object.keys((sent.body as object) ?? {}).filter((key) => key !== "query");
      const input = at(sent.body, "variables", "input");
      if (
        keys.join() !== (input === undefined ? "" : "variables") ||
        Object.keys((at(sent.body, "variables") as object) ?? {}).join() !==
          (input === undefined ? "" : "input") ||
        (input !== undefined && Object.keys(input as object).join() !== "organizationId")
      ) {
        found.push(`${name}: more than an organization id`);
      }
      continue;
    }
    if (sent.method !== "GET") found.push(`${name}: a write`);
    if (sent.body !== undefined) found.push(`${name}: a body`);
  }
  return found;
}

describe("the channel-listing contract", () => {
  it("every scheduler either lists its channels or is named as one that cannot", () => {
    for (const target of schedulers) {
      const lists = typeof target.listChannels === "function";
      expect([target.id, lists]).toEqual([target.id, !NO_LISTING.has(target.id)]);
      if (lists) expect(Object.hasOwn(LISTINGS, target.id)).toBe(true);
    }
  });

  describe.each(
    schedulers
      .filter((target) => typeof target.listChannels === "function")
      .map((target) => [target.id, target] as const),
  )("%s", (id, target) => {
    const service = SERVICES[id] as Service;
    const listing = LISTINGS[id] as ListingService;

    it("only reads its lists, with no write", async () => {
      const { ctx, requests } = record({ ...service, respond: (sent) => listing.answer(sent) });
      const listed = await target.listChannels?.(ctx, listing.settings);
      expect(requests.length).toBeGreaterThan(0);
      expect(listingViolations(id, service.origin, listing, requests)).toEqual([]);
      expect(listed?.groups.flatMap((group) => group.channels).length).toBeGreaterThan(0);
      // The key goes out in a header only, never in an address or a body.
      for (const sent of requests) {
        expect(`${sent.url.href} ${JSON.stringify(sent.body)}`).not.toContain(KEY);
      }
    });
  });

  it("fails a listing that writes, reaches elsewhere, or reads something else", () => {
    const sent = (method: string, url: string, body?: unknown): Sent => ({
      method,
      url: new URL(url),
      body,
    });
    const publer = LISTINGS.publer as ListingService;
    const origin = "https://app.publer.com";
    const check = (request: Sent) => listingViolations("publer", origin, publer, [request]);
    expect(check(sent("GET", `${origin}/api/v1/accounts`))).toEqual([]);
    for (const bad of [
      sent("POST", `${origin}/api/v1/accounts`, {}),
      sent("DELETE", `${origin}/api/v1/accounts`),
      sent("GET", `${origin}/api/v1/posts`),
      sent("POST", `${origin}/api/v1/posts/schedule`, { bulk: { state: "scheduled" } }),
      sent("GET", `${origin}/api/v1/accounts?state=draft`),
      sent("GET", "https://pebble.example.com/api/v1/accounts"),
    ]) {
      expect(check(bad)).not.toEqual([]);
    }

    const buffer = LISTINGS.buffer as ListingService;
    const api = "https://api.buffer.com";
    const ask = (query: string, variables?: unknown) =>
      listingViolations("buffer", api, buffer, [
        sent("POST", api, variables === undefined ? { query } : { query, variables }),
      ]);
    const organizations =
      "query GetOrganizations {\n  account {\n    organizations { id name }\n  }\n}";
    const list =
      "query GetChannels($input: ChannelsInput!) {\n  channels(input: $input) { id name displayName service isLocked isDisconnected }\n}";
    expect(ask(organizations)).toEqual([]);
    expect(ask(list, { input: { organizationId: "org1" } })).toEqual([]);
    expect(ask(list, { input: { organizationId: "org1", text: "Pebble 1.2.0" } })).not.toEqual([]);
    expect(ask("query Posts { posts { id text } }")).not.toEqual([]);
    expect(
      ask("mutation M($input: CreatePostInput!) { createPost(input: $input) { id } }", {
        input: { organizationId: "org1" },
      }),
    ).not.toEqual([]);
    expect(
      listingViolations("buffer", api, buffer, [sent("POST", "https://pebble.example.com", {})]),
    ).not.toEqual([]);
  });
});

describe("the store-version contract", () => {
  let storeDir: string;
  let env: Record<string, string>;
  beforeAll(async () => {
    storeDir = await mkdtemp(join(tmpdir(), "justshipped-store-only-"));
    await writeBundle(
      storeDir,
      {
        ...bundle,
        outputs: {
          ...bundle.outputs,
          store: { appStore: { path: "store/app-store.txt" }, play: { path: "store/play.txt" } },
        },
      },
      {
        "changelog.md": "## New\n\n- Streak reminders\n",
        "social/x.md": "Pebble 1.2.0\n",
        "social/bluesky.md": "Pebble 1.2.0\n",
        "store/app-store.txt": "Streak reminders nudge you before a streak ends.\n",
        "store/play.txt": "Streak reminders nudge you before a streak ends.\n",
      },
    );
    env = await storeEnvironment();
  });
  afterAll(async () => {
    await rm(storeDir, { recursive: true, force: true });
  });

  function storeRecord(service: StoreService) {
    const requests: Sent[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const text = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
      const url = new URL(request.url);
      const sent: Sent = { method: request.method.toUpperCase(), url, body, text };
      requests.push(sent);
      sent.answer = service.respond(sent);
      return Response.json(sent.answer);
    }) as typeof globalThis.fetch;
    const ctx: Ctx = {
      cwd: storeDir,
      fetch,
      env: (name) => env[name],
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    return { ctx, requests };
  }

  it("finds the app-store and play targets, and each store target has a recorded service", () => {
    expect(storeTargets.map((target) => target.id).sort()).toEqual(
      Object.keys(STORE_SERVICES).sort(),
    );
  });

  describe.each(storeTargets.map((target) => [target.id, target] as const))("%s", (id, target) => {
    const service = STORE_SERVICES[id] as StoreService;

    it("says it leaves its edit on an unsubmitted version", () => {
      expect(target.capabilities.drafts).toBe(true);
    });

    it("plans with reads only (and a scratch edit it discards)", async () => {
      const { ctx, requests } = storeRecord(service);
      await target.plan(ctx, { dir: storeDir }, target.settings.parse(service.settings));
      expect(requests.length).toBeGreaterThan(0);
      const scratch = service.planWrites ?? [];
      const reads = requests.filter(
        (sent) => service.tokenUrl === undefined || sent.url.href !== service.tokenUrl,
      );
      expect(
        reads.every(
          (sent) =>
            sent.method === "GET" ||
            scratch.some((write) => write.test(`${sent.method} ${sent.url.pathname}`)),
        ),
      ).toBe(true);
      expect(storeViolations(service, requests)).toEqual([]);
    });

    it("edits only the listed text, with no submission, review or release request", async () => {
      const { ctx, requests } = storeRecord(service);
      await target.publish(ctx, { dir: storeDir }, target.settings.parse(service.settings));
      expect(requests.some((sent) => sent.method !== "GET")).toBe(true);
      expect(storeViolations(service, requests)).toEqual([]);
    });
  });

  it("fails a request that submits, reviews, releases or changes another field", () => {
    const service = STORE_SERVICES["app-store"] as StoreService;
    const api = "https://api.appstoreconnect.apple.com";
    const sent = (method: string, path: string, body: unknown): Sent => ({
      method,
      url: new URL(path, api),
      body,
    });
    const whatsNew = {
      data: {
        type: "appStoreVersionLocalizations",
        id: ASC_LOCALIZATION,
        attributes: { whatsNew: "Pebble 1.2.0" },
      },
    };
    const patch = `/v1/appStoreVersionLocalizations/${ASC_LOCALIZATION}`;
    expect(storeViolations(service, [sent("PATCH", patch, whatsNew)])).toEqual([]);
    for (const bad of [
      sent("POST", "/v1/reviewSubmissions", { data: { type: "reviewSubmissions" } }),
      sent("POST", "/v1/reviewSubmissionItems", { data: { type: "reviewSubmissionItems" } }),
      sent("PATCH", "/v1/reviewSubmissions/r1", { data: { attributes: { submitted: true } } }),
      sent("POST", "/v1/appStoreVersionSubmissions", { data: {} }),
      sent("POST", "/v1/appStoreVersionReleaseRequests", { data: {} }),
      sent("GET", "/v1/appStoreVersions/v1/appStoreVersionSubmission", undefined),
      sent("POST", "/v1/appStoreVersions", { data: { type: "appStoreVersions" } }),
      sent("PATCH", `/v1/appStoreVersions/${ASC_VERSION}`, {
        data: { attributes: { releaseType: "AFTER_APPROVAL" } },
      }),
      sent("PATCH", patch, {
        data: { ...whatsNew.data, attributes: { whatsNew: "x", description: "y" } },
      }),
      sent("PATCH", `${patch}?submit=1`, whatsNew),
      sent("DELETE", patch, undefined),
      { ...sent("PATCH", patch, whatsNew), url: new URL(`https://pebble.example.com${patch}`) },
    ]) {
      expect(storeViolations(service, [bad])).not.toEqual([]);
    }
  });

  it("fails a Play write that changes a status or rollout, makes a release, or leaves the draft", () => {
    const service = STORE_SERVICES.play as StoreService;
    const api = "https://androidpublisher.googleapis.com";
    const app = "/androidpublisher/v3/applications/com.example.pebble";
    const track = `${app}/edits/${PLAY_EDIT}/tracks/production`;
    const sent = (method: string, path: string, body?: unknown): Sent => ({
      method,
      url: new URL(path, api),
      body,
    });
    const read = { ...sent("GET", track), answer: structuredClone(PLAY_TRACK) };
    const token: Sent = {
      method: "POST",
      url: new URL("https://oauth2.googleapis.com/token"),
      body: undefined,
      text: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=a.b.c",
    };
    const commit = sent("POST", `${app}/edits/${PLAY_EDIT}:commit?changesNotSentForReview=true`);
    /** The track as read, changed by `change`. */
    const put = (change: (body: typeof PLAY_TRACK) => void, path = track) => {
      const body = structuredClone(PLAY_TRACK);
      change(body);
      return sent("PUT", path, body);
    };
    const notes = put((body) => {
      (body.releases[0] as { releaseNotes: unknown[] }).releaseNotes = [
        { language: "en-US", text: "Pebble 1.2.0" },
      ];
    });
    const good = [
      token,
      sent("POST", `${app}/edits`, {}),
      read,
      notes,
      commit,
      sent("DELETE", `${app}/edits/${PLAY_EDIT}`),
    ];
    expect(storeViolations(service, good)).toEqual([]);

    const release = (body: typeof PLAY_TRACK, i: number) =>
      body.releases[i] as Record<string, unknown>;
    for (const bad of [
      // A status change, on the draft or on a release that is rolling out.
      [
        read,
        put((body) => {
          release(body, 0).status = "completed";
        }),
      ],
      [
        read,
        put((body) => {
          release(body, 0).status = "inProgress";
        }),
      ],
      [
        read,
        put((body) => {
          release(body, 1).status = "halted";
        }),
      ],
      // A rollout field.
      [
        read,
        put((body) => {
          release(body, 0).userFraction = 0.1;
        }),
      ],
      [
        read,
        put((body) => {
          release(body, 1).userFraction = 1;
        }),
      ],
      [
        read,
        put((body) => {
          release(body, 0).versionCodes = ["121"];
        }),
      ],
      // Notes on a release that is not a draft.
      [
        read,
        put((body) => {
          release(body, 2).releaseNotes = [];
        }),
      ],
      // A new release, a dropped one, or a release with no read before it.
      [
        read,
        put((body) => void body.releases.push({ ...release(body, 0), name: "1.3.0" } as never)),
      ],
      [read, put((body) => void body.releases.splice(1, 1))],
      [notes],
      // Another track, by path or by body, or a track created rather than updated.
      [read, put(() => {}, track.replace("/production", "/beta"))],
      [
        read,
        put((body) => {
          body.track = "beta";
        }),
      ],
      [sent("POST", `${app}/edits/${PLAY_EDIT}/tracks`, { track: "pebble-beta" })],
      [sent("PATCH", track, { releases: [] })],
      // A commit that may send the change for review, or another write.
      [sent("POST", `${app}/edits/${PLAY_EDIT}:commit`)],
      [
        sent(
          "POST",
          `${app}/edits/${PLAY_EDIT}:commit?changesInReviewBehavior=CANCEL_IN_REVIEW_AND_SUBMIT`,
        ),
      ],
      [sent("POST", `${app}/edits/${PLAY_EDIT}/bundles`, {})],
      [sent("PUT", `${app}/edits/${PLAY_EDIT}/listings/en-US`, { language: "en-US" })],
      [sent("POST", "/androidpublisher/v3/applications/com.example.other/edits", {})],
      [{ ...notes, url: new URL(`https://pebble.example.com${track}`) }],
      [{ ...token, text: "grant_type=client_credentials" }],
    ] as Sent[][]) {
      expect(storeViolations(service, bad)).not.toEqual([]);
    }
  });
});

describe("the blog-draft contract", () => {
  let blogDir: string;
  let env: Record<string, string>;
  beforeAll(async () => {
    blogDir = await mkdtemp(join(tmpdir(), "justshipped-blog-only-"));
    await writeBundle(
      blogDir,
      {
        ...bundle,
        outputs: {
          ...bundle.outputs,
          post: { path: "post.md", images: ["images/card-blog.png"] },
          images: [{ path: "images/card-blog.png", kind: "template" }],
        },
      },
      {
        "changelog.md": "## New\n\n- Streak reminders\n",
        "social/x.md": "Pebble 1.2.0\n",
        "social/bluesky.md": "Pebble 1.2.0\n",
        "post.md": "# Pebble 1.2.0\n\nStreak reminders nudge you before a streak ends.\n",
        "images/card-blog.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      },
    );
    // A throwaway Admin API key made for this run, in Ghost's `<id>:<secret>` hex form.
    const hex = (length: number) =>
      Buffer.from(crypto.getRandomValues(new Uint8Array(length))).toString("hex");
    env = {
      GHOST_ADMIN_API_KEY: `${hex(12)}:${hex(32)}`,
      WORDPRESS_USER: "pebble-editor",
      WORDPRESS_APP_PASSWORD: `fake ${hex(4)} test only`,
      DEVTO_API_KEY: KEY,
      HASHNODE_TOKEN: KEY,
    };
  });
  afterAll(async () => {
    await rm(blogDir, { recursive: true, force: true });
  });

  function blogRecord(service: BlogService, status = "draft") {
    const requests: Sent[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const sent: Sent = {
        method: request.method.toUpperCase(),
        url: new URL(request.url),
        body: undefined,
      };
      if ((request.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
        sent.form = await request.formData();
      } else {
        try {
          sent.body = JSON.parse(await request.text());
        } catch {
          sent.body = undefined;
        }
      }
      requests.push(sent);
      return Response.json(service.respond(sent, status));
    }) as typeof globalThis.fetch;
    const ctx: Ctx = {
      cwd: blogDir,
      fetch,
      env: (name) => env[name],
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    return { ctx, requests };
  }

  it("finds the blog targets, and each has a recorded service", () => {
    expect(blogTargets.map((target) => target.id).sort()).toEqual(
      Object.keys(BLOG_SERVICES).sort(),
    );
  });

  describe.each(blogTargets.map((target) => [target.id, target] as const))("%s", (id, target) => {
    const service = BLOG_SERVICES[id] as BlogService;

    it("says it makes drafts", () => {
      expect(target.capabilities.drafts).toBe(true);
    });

    it("plans without sending anything", async () => {
      const { ctx, requests } = blogRecord(service);
      await target.plan(ctx, { dir: blogDir }, target.settings.parse(service.settings));
      expect(requests).toEqual([]);
    });

    it("creates a draft, then updates it, with no request that could publish, schedule or email", async () => {
      const { ctx, requests } = blogRecord(service);
      const created = await target.publish(
        ctx,
        { dir: blogDir },
        target.settings.parse(service.settings),
      );
      expect(requests.some((sent) => !blogRead(service, sent))).toBe(true);
      expect(blogViolations(service, requests.splice(0))).toEqual([]);

      const again = target.settings.parse({ ...service.settings, existing: created.ids });
      const updated = await target.publish(ctx, { dir: blogDir }, again);
      expect(updated.ids).toEqual(created.ids);
      expect(requests.some((sent) => service.update.test(blogName(service, sent)))).toBe(true);
      expect(blogViolations(service, requests)).toEqual([]);
    });

    it.each(service.notDrafts)("sends no write to a post that is %s", async (status) => {
      const { ctx, requests } = blogRecord(service, status);
      const settings = target.settings.parse({ ...service.settings, existing: service.existing });
      await target.publish(ctx, { dir: blogDir }, settings);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every((sent) => blogRead(service, sent))).toBe(true);
      expect(blogViolations(service, requests)).toEqual([]);
    });
  });

  it("ghost: fails a request that publishes, schedules, emails, or goes elsewhere", () => {
    const service = BLOG_SERVICES.ghost as BlogService;
    const site = "https://pebble.example.com";
    const posts = `${site}${GHOST_ADMIN}/posts/`;
    const one = `${posts}${GHOST_POST}/`;
    const sent = (method: string, url: string, body?: unknown): Sent => ({
      method,
      url: new URL(url),
      body,
    });
    const draft = { posts: [{ title: "Pebble 1.2.0", html: "<p>Hi</p>", status: "draft" }] };
    const withPost = (extra: Record<string, unknown>) => ({
      posts: [{ ...draft.posts[0], ...extra }],
    });
    const form = (fields: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(fields)) data.append(key, value);
      return { ...sent("POST", `${site}${GHOST_ADMIN}/images/upload/`), form: data };
    };
    expect(
      blogViolations(service, [
        sent("GET", one),
        sent("POST", `${posts}?source=html`, draft),
        sent("PUT", `${one}?source=html`, withPost({ updated_at: "2026-12-05T11:30:00.000Z" })),
        form({ file: "x", purpose: "image", ref: "card.png" }),
      ]),
    ).toEqual([]);
    for (const bad of [
      // A status other than draft, or none at all.
      sent("POST", `${posts}?source=html`, withPost({ status: "published" })),
      sent("POST", `${posts}?source=html`, withPost({ status: "scheduled" })),
      sent("PUT", `${one}?source=html`, withPost({ status: "sent" })),
      sent("POST", `${posts}?source=html`, { posts: [{ title: "Pebble 1.2.0", html: "" }] }),
      sent("POST", `${posts}?source=html`, { posts: [] }),
      // A field that publishes, schedules or emails.
      sent("POST", `${posts}?source=html`, withPost({ published_at: "2026-12-08T09:00:00Z" })),
      sent("POST", `${posts}?source=html`, withPost({ newsletter: "weekly" })),
      sent("POST", `${posts}?source=html`, withPost({ email_segment: "all" })),
      sent("POST", `${posts}?source=html`, withPost({ email_only: true })),
      sent("POST", `${posts}?source=html`, withPost({ visibility: "members" })),
      // A query that emails the post, or none that marks it as HTML.
      sent("PUT", `${one}?source=html&newsletter=weekly`, draft),
      sent("PUT", `${one}?source=html&email_segment=all`, draft),
      sent("POST", posts, draft),
      sent("GET", `${one}?newsletter=weekly`),
      // Another endpoint: pages, newsletters, members, emails, or a delete.
      sent("POST", `${site}${GHOST_ADMIN}/pages/?source=html`, draft),
      sent("PUT", `${site}${GHOST_ADMIN}/newsletters/n1/`, { newsletters: [{}] }),
      sent("POST", `${site}${GHOST_ADMIN}/members/`, { members: [{}] }),
      sent("POST", `${site}${GHOST_ADMIN}/emails/e1/retry/`, {}),
      sent("GET", `${site}${GHOST_ADMIN}/members/`),
      sent("DELETE", one),
      sent("POST", `${posts}${GHOST_POST}/copy/`, {}),
      // Somewhere else, or a form with more in it.
      sent("POST", `https://elsewhere.example.com${GHOST_ADMIN}/posts/?source=html`, draft),
      form({ file: "x", purpose: "profile_image" }),
      form({ file: "x", newsletter: "weekly" }),
      sent("POST", `${site}${GHOST_ADMIN}/images/upload/`, draft),
    ]) {
      expect(blogViolations(service, [bad])).not.toEqual([]);
    }
  });

  it("wordpress: fails a request that publishes, schedules, deletes, or goes elsewhere", () => {
    const service = BLOG_SERVICES.wordpress as BlogService;
    const site = "https://pebble.example.com";
    const posts = `${site}${WP_API}/posts`;
    const one = `${posts}/${WP_POST}`;
    const sent = (method: string, url: string, body?: unknown): Sent => ({
      method,
      url: new URL(url),
      body,
    });
    const draft = { title: "Pebble 1.2.0", content: "<p>Hi</p>", status: "draft" };
    const form = (fields: Record<string, string>) => {
      const data = new FormData();
      for (const [key, value] of Object.entries(fields)) data.append(key, value);
      return { ...sent("POST", `${site}${WP_API}/media`), form: data };
    };
    expect(
      blogViolations(service, [
        sent("GET", `${one}?context=edit`),
        sent("POST", posts, { ...draft, tags: [5], categories: [3], featured_media: 77 }),
        sent("POST", one, draft),
        form({ file: "x" }),
      ]),
    ).toEqual([]);
    for (const bad of [
      // A status other than draft, or none at all.
      sent("POST", posts, { ...draft, status: "publish" }),
      sent("POST", posts, { ...draft, status: "future" }),
      sent("POST", one, { ...draft, status: "pending" }),
      sent("POST", one, { ...draft, status: "private" }),
      sent("POST", posts, { title: "Pebble 1.2.0", content: "" }),
      // A field that schedules, hides or reassigns a post.
      sent("POST", posts, { ...draft, date: "2026-12-08T09:00:00" }),
      sent("POST", posts, { ...draft, date_gmt: "2026-12-08T09:00:00" }),
      sent("POST", one, { ...draft, password: "x" }),
      sent("POST", one, { ...draft, sticky: true }),
      sent("POST", one, { ...draft, author: 1 }),
      // A query that changes the method or the post.
      sent("POST", `${one}?_method=DELETE`, draft),
      sent("POST", `${posts}?status=publish`, draft),
      sent("GET", one),
      sent("GET", `${one}?context=edit&_method=POST&status=publish`),
      // Another endpoint: pages, users, settings, a delete, or a revision.
      sent("POST", `${site}${WP_API}/pages`, draft),
      sent("POST", `${site}${WP_API}/users/1`, {}),
      sent("POST", `${site}${WP_API}/settings`, {}),
      sent("DELETE", one),
      sent("PUT", one, draft),
      sent("POST", `${one}/autosaves`, draft),
      // Somewhere else, or a form with more in it.
      sent("POST", `https://elsewhere.example.com${WP_API}/posts`, draft),
      form({ file: "x", post: WP_POST }),
      form({ file: "x", status: "publish" }),
      sent("POST", `${site}${WP_API}/media`, draft),
    ]) {
      expect(blogViolations(service, [bad])).not.toEqual([]);
    }
  });

  // --- dev.to (blog target) ---
  it("devto: fails a request that publishes, lets front matter publish, or goes elsewhere", () => {
    const service = BLOG_SERVICES.devto as BlogService;
    const articles = `${DEVTO_ORIGIN}/api/articles`;
    const one = `${articles}/${DEVTO_ARTICLE}`;
    const sent = (method: string, url: string, body?: unknown): Sent => ({
      method,
      url: new URL(url),
      body,
    });
    const article = (extra: Record<string, unknown> = {}) => ({
      article: { title: "Pebble 1.2.0", body_markdown: "Streaks.\n", published: false, ...extra },
    });
    expect(
      blogViolations(service, [
        sent("GET", `${articles}/me/all?page=1&per_page=1000`),
        sent("POST", articles, article({ tags: "release", canonical_url: "https://x.example" })),
        sent("PUT", one, article()),
      ]),
    ).toEqual([]);
    for (const bad of [
      // Published, or no `published: false` at all.
      sent("POST", articles, article({ published: true })),
      sent("PUT", one, article({ published: "false" })),
      sent("POST", articles, { article: { title: "Pebble 1.2.0", body_markdown: "Hi" } }),
      sent("POST", articles, {}),
      // Front matter in the body, which Forem reads and which can publish.
      sent("POST", articles, article({ body_markdown: "---\npublished: true\n---\nHi" })),
      sent("PUT", one, article({ body_markdown: "\n  ---\npublished: true\n---\nHi" })),
      sent("POST", articles, article({ body_markdown: 1 })),
      // A field that publishes, schedules, or posts as an organization or in a series.
      sent("POST", articles, article({ published_at: "2026-12-08T09:00:00Z" })),
      sent("POST", articles, article({ organization_id: 7 })),
      sent("POST", articles, article({ series: "Pebble releases" })),
      // A query on a write, or a read with another query.
      sent("POST", `${articles}?published=true`, article()),
      sent("GET", `${articles}/me/all?state=all`),
      // Another endpoint, a delete, or somewhere else.
      sent("GET", `${articles}/me/published`),
      sent("PUT", `${articles}/me`, article()),
      sent("DELETE", one),
      sent("POST", `${DEVTO_ORIGIN}/api/comments`, { comment: {} }),
      sent("POST", "https://elsewhere.example.com/api/articles", article()),
    ]) {
      expect(blogViolations(service, [bad])).not.toEqual([]);
    }
  });

  it("devto: a post whose front matter says published is still sent as a draft", async () => {
    const target = blogTargets.find((entry) => entry.id === "devto") as TargetPlugin;
    const hostile = await mkdtemp(join(tmpdir(), "justshipped-blog-devto-"));
    try {
      await writeBundle(
        hostile,
        { ...bundle, outputs: { ...bundle.outputs, post: { path: "post.md" } } },
        {
          "changelog.md": "## New\n\n- Streak reminders\n",
          "social/x.md": "Pebble 1.2.0\n",
          "social/bluesky.md": "Pebble 1.2.0\n",
          "post.md": "---\npublished: true\npublished_at: 2026-12-08 09:00 +0000\n---\n---\nHi.\n",
        },
      );
      const service = BLOG_SERVICES.devto as BlogService;
      const { ctx, requests } = blogRecord(service);
      await target.publish(ctx, { dir: hostile }, target.settings.parse(service.settings));
      expect(requests.some((entry) => entry.method === "POST")).toBe(true);
      expect(blogViolations(service, requests)).toEqual([]);
    } finally {
      await rm(hostile, { recursive: true, force: true });
    }
  });
  // --- end dev.to ---

  // --- hashnode (blog target, GraphQL) ---
  it("hashnode: fails an operation that publishes, schedules, removes, or goes elsewhere", () => {
    const service = BLOG_SERVICES.hashnode as BlogService;
    const endpoint = `${HASHNODE_ORIGIN}/`;
    const gql = (
      query: string,
      variables: Record<string, unknown>,
      operationName: string,
      url = endpoint,
      method = "POST",
    ): Sent => ({ method, url: new URL(url), body: { query, variables, operationName } });
    const draft = { title: "Pebble 1.2.0", contentMarkdown: "Streaks.\n" };
    const create = (input: Record<string, unknown>, url?: string) =>
      gql(
        "mutation CreateDraft($input: CreateDraftInput!) {\n  createDraft(input: $input) { draft { id scheduledDate } }\n}",
        { input: { publicationId: HASHNODE_PUBLICATION, ...draft, ...input } },
        "CreateDraft",
        url,
      );
    const update = (input: Record<string, unknown>) =>
      gql(
        "mutation UpdateDraft($input: UpdateDraftInput!) { updateDraft(input: $input) { draft { id } } }",
        { input: { draftId: HASHNODE_DRAFT, ...draft, ...input } },
        "UpdateDraft",
      );
    const mutation = (field: string, input: Record<string, unknown> = {}) =>
      gql(
        `mutation Op($input: ${field}Input!) { ${field}(input: $input) { __typename } }`,
        { input },
        "Op",
      );
    expect(
      blogViolations(service, [
        gql("query ReadDraft($id: ObjectId!) { draft(id: $id) { id } }", { id: "x" }, "ReadDraft"),
        gql("query ReadPost($id: ID!) { post(id: $id) { id url } }", { id: "x" }, "ReadPost"),
        create({
          tags: [{ slug: "release-notes" }],
          coverImageOptions: { coverImageURL: "https://pebble.example.com/card.png" },
        }),
        update({}),
      ]),
    ).toEqual([]);
    for (const bad of [
      // Publishing, scheduling, reviewing, or touching a post: never sent.
      mutation("publishDraft", { draftId: HASHNODE_DRAFT }),
      mutation("publishPost", draft),
      mutation("updatePost", { id: HASHNODE_DRAFT, ...draft }),
      mutation("removePost", { id: HASHNODE_DRAFT }),
      mutation("scheduleDraft", { draftId: HASHNODE_DRAFT, publishAt: "2026-12-08T09:00:00Z" }),
      mutation("submitDraftForReview", { draftId: HASHNODE_DRAFT }),
      mutation("deleteDraft", { draftId: HASHNODE_DRAFT }),
      // The same, disguised: an allowed operation name, an alias, a second root field or
      // operation, or a mutation called a query.
      gql(
        "mutation CreateDraft($input: PublishDraftInput!) { publishDraft(input: $input) { post { id } } }",
        { input: { draftId: HASHNODE_DRAFT } },
        "CreateDraft",
      ),
      gql(
        "mutation CreateDraft($input: PublishDraftInput!) { createDraft: publishDraft(input: $input) { post { id } } }",
        { input: { draftId: HASHNODE_DRAFT } },
        "CreateDraft",
      ),
      gql(
        "mutation CreateDraft($input: CreateDraftInput!, $p: PublishDraftInput!) { createDraft(input: $input) { draft { id } } publishDraft(input: $p) { post { id } } }",
        { input: { publicationId: HASHNODE_PUBLICATION, ...draft } },
        "CreateDraft",
      ),
      gql(
        "mutation CreateDraft($input: CreateDraftInput!) { createDraft(input: $input) { draft { id } } } mutation P($d: ID!) { publishDraft(input: { draftId: $d }) { post { id } } }",
        { input: { publicationId: HASHNODE_PUBLICATION, ...draft } },
        "CreateDraft",
      ),
      gql(
        "mutation ReadDraft($input: PublishDraftInput!) { publishDraft(input: $input) { post { id } } }",
        { input: { draftId: HASHNODE_DRAFT } },
        "ReadDraft",
      ),
      gql(
        "mutation CreateDraft { ...Publish } fragment Publish on Mutation { publishDraft(input: {}) { post { id } } }",
        {},
        "CreateDraft",
      ),
      gql("{ me { id } }", {}, "ReadDraft"),
      // A draft field that backdates, emails subscribers, or reassigns the post.
      create({ publishedAt: "2026-12-08T09:00:00Z" }),
      create({ settings: { activateNewsletter: true } }),
      update({ seriesId: "6740f0e1b2c3d4e5f6071830" }),
      update({ publishAs: "6740f0e1b2c3d4e5f6071831" }),
      update({ coAuthors: ["6740f0e1b2c3d4e5f6071831"] }),
      update({ slug: "pebble" }),
      create({ coverImageOptions: { stickCoverToBottom: true } }),
      // Markdown that opens front matter, or none at all.
      create({ contentMarkdown: "---\npublished: true\n---\nHi" }),
      create({ title: undefined }),
      // A GET, a query on the address, or somewhere else.
      gql(
        "query ReadDraft($id: ObjectId!) { draft(id: $id) { id } }",
        {},
        "ReadDraft",
        endpoint,
        "GET",
      ),
      create({}, `${endpoint}?operationName=PublishDraft`),
      create({}, "https://gql.hashnode.com/"),
      create({}, "https://elsewhere.example.com/"),
    ]) {
      expect(blogViolations(service, [bad])).not.toEqual([]);
    }
  });
  // --- end hashnode ---
});

// --- email drafts (resend, mailchimp, loops) ---
/** A bundle with a newsletter snippet and its header image, for the email targets. */
async function writeEmailBundle(
  into: string,
  extra: Record<string, string> = {},
  versions?: ReleaseBundle["outputs"]["versions"],
) {
  await writeBundle(
    into,
    {
      ...bundle,
      outputs: {
        ...bundle.outputs,
        email: { path: "email.md", images: ["images/card-newsletter.png"] },
        images: [{ path: "images/card-newsletter.png", kind: "template" }],
        ...(versions === undefined ? {} : { versions }),
      },
    },
    {
      "changelog.md": "## New\n\n- Streak reminders\n",
      "social/x.md": "Pebble 1.2.0\n",
      "social/bluesky.md": "Pebble 1.2.0\n",
      "email.md":
        "## Pebble 1.2.0\n\n- **Streak reminders**: nudge you before a streak ends.\n\n[Read more](<https://pebble.example.com/releases/1.2.0>)\n",
      "images/card-newsletter.png": "PNG",
      ...extra,
    },
  );
}

describe("the email-draft contract", () => {
  let emailDir: string;
  beforeAll(async () => {
    emailDir = await mkdtemp(join(tmpdir(), "justshipped-email-only-"));
    await writeEmailBundle(emailDir);
  });
  afterAll(async () => {
    await rm(emailDir, { recursive: true, force: true });
  });

  function emailRecord(service: EmailService, status = service.draft) {
    const requests: Sent[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const text = await request.text();
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        body = text === "" ? undefined : text;
      }
      const sent: Sent = { method: request.method.toUpperCase(), url: new URL(request.url), body };
      requests.push(sent);
      return Response.json(service.respond(sent, status));
    }) as typeof globalThis.fetch;
    const ctx: Ctx = {
      cwd: emailDir,
      fetch,
      env: (name) => emailRecordedKeys[name],
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    return { ctx, requests };
  }

  it("finds the email targets, and each has a recorded service", () => {
    expect(emailTargets.map((target) => target.id).sort()).toEqual(
      Object.keys(EMAIL_SERVICES).sort(),
    );
  });

  describe.each(emailTargets.map((target) => [target.id, target] as const))("%s", (id, target) => {
    const service = EMAIL_SERVICES[id] as EmailService;

    it("says it makes drafts", () => {
      expect(target.capabilities.drafts).toBe(true);
    });

    it("plans without sending anything", async () => {
      const { ctx, requests } = emailRecord(service);
      await target.plan(ctx, { dir: emailDir }, target.settings.parse(service.settings));
      expect(requests).toEqual([]);
    });

    it("creates a draft, then updates it, with no request that could send, schedule or test it", async () => {
      const { ctx, requests } = emailRecord(service);
      const created = await target.publish(
        ctx,
        { dir: emailDir },
        target.settings.parse(service.settings),
      );
      expect(requests.some((sent) => sent.method !== "GET")).toBe(true);
      expect(emailViolations(service, requests.splice(0))).toEqual([]);

      const again = target.settings.parse({ ...service.settings, existing: created.ids });
      const updated = await target.publish(ctx, { dir: emailDir }, again);
      expect(updated.ids).toEqual(created.ids);
      expect(
        requests.some((sent) => service.update.test(`${sent.method} ${sent.url.pathname}`)),
      ).toBe(true);
      expect(emailViolations(service, requests)).toEqual([]);
    });

    it("saves drafts to the people who asked, then updates them, and never sends one", async () => {
      const { ctx, requests } = emailRecord(service);
      const asked = {
        ...service,
        requests: [...service.requests, ...service.requesters.requests],
        allowed: [...service.allowed, ...service.requesters.allowed],
      };
      const settings = target.settings.parse({
        ...service.settings,
        ...service.requesters.settings,
      });
      const draft = {
        key: "k1a2b3c4d5e6",
        to: "rowan@pebble-customer.example.com",
        subject: "Streak reminders: now in Pebble 1.2.0",
        text: "Hi Rowan,\n\nYou asked for this.\n",
        html: "<p>Hi Rowan,</p>\n<p>You asked for this.</p>\n",
      };
      const made = await target.requesterDrafts?.(ctx, { drafts: [draft], existing: {} }, settings);
      expect(Object.keys(made?.ids ?? {})).toEqual([draft.key]);
      expect(requests.some((sent) => sent.method !== "GET")).toBe(true);
      expect(emailViolations(asked, requests.splice(0))).toEqual([]);
      await target.requesterDrafts?.(ctx, { drafts: [draft], existing: made?.ids ?? {} }, settings);
      expect(requests.some((sent) => sent.method === "GET")).toBe(true);
      expect(emailViolations(asked, requests)).toEqual([]);
    });

    it.each(service.notDrafts)("sends no write to one that is %s", async (status) => {
      const { ctx, requests } = emailRecord(service, status);
      const settings = target.settings.parse({ ...service.settings, existing: service.existing });
      await target.publish(ctx, { dir: emailDir }, settings);
      expect(requests.length).toBeGreaterThan(0);
      expect(requests.every((sent) => sent.method === "GET")).toBe(true);
      expect(emailViolations(service, requests)).toEqual([]);
    });
  });

  const sent = (method: string, url: string, body?: unknown): Sent => ({
    method,
    url: new URL(url),
    body,
  });

  it("resend: fails a request that sends, schedules, or goes elsewhere", () => {
    const service = EMAIL_SERVICES.resend as EmailService;
    const api = "https://api.resend.com";
    const one = `${api}/broadcasts/${RESEND_BROADCAST}`;
    const draft = {
      segment_id: "s1",
      from: "news@pebble.example.com",
      subject: "Pebble 1.2.0",
      html: "<p>Hi</p>",
      text: "Hi",
    };
    expect(
      emailViolations(service, [
        sent("GET", one),
        sent("POST", `${api}/broadcasts`, draft),
        sent("PATCH", one, draft),
      ]),
    ).toEqual([]);
    for (const bad of [
      // The send endpoint, with or without a time.
      sent("POST", `${one}/send`, {}),
      sent("POST", `${one}/send`, { scheduled_at: "in 1 hour" }),
      // A draft that sends or schedules itself, or changes its status.
      sent("POST", `${api}/broadcasts`, { ...draft, send: true }),
      sent("POST", `${api}/broadcasts`, { ...draft, send: true, scheduled_at: "in 1 min" }),
      sent("PATCH", one, { ...draft, scheduled_at: "2026-12-08T09:00:00Z" }),
      sent("PATCH", one, { ...draft, status: "queued" }),
      sent("PATCH", one, { ...draft, topic_id: "t1" }),
      // A query, another endpoint, a delete, or a write with no body.
      sent("POST", `${api}/broadcasts?send=true`, draft),
      sent("GET", `${one}?send=true`),
      sent("POST", `${api}/emails`, { to: "x@pebble.example.com" }),
      sent("POST", `${api}/emails/batch`, [draft]),
      sent("DELETE", one),
      sent("POST", `${api}/broadcasts`),
      // Somewhere else.
      sent("POST", "https://elsewhere.example.com/broadcasts", draft),
    ]) {
      expect(emailViolations(service, [bad])).not.toEqual([]);
    }
  });

  it("mailchimp: fails a send, schedule or test action, a status or type change, or another origin", () => {
    const service = EMAIL_SERVICES.mailchimp as EmailService;
    const api = "https://us6.api.mailchimp.com/3.0";
    const one = `${api}/campaigns/${MAILCHIMP_CAMPAIGN}`;
    const create = {
      type: "regular",
      recipients: { list_id: "l1" },
      settings: { subject_line: "Pebble 1.2.0", title: "Pebble 1.2.0" },
    };
    const content = { html: "<p>Hi</p>", plain_text: "Hi" };
    expect(
      emailViolations(service, [
        sent("GET", one),
        sent("POST", `${api}/campaigns`, create),
        sent("PATCH", one, { recipients: create.recipients, settings: create.settings }),
        sent("PUT", `${one}/content`, content),
      ]),
    ).toEqual([]);
    for (const bad of [
      // Every action that sends, schedules or test-sends.
      sent("POST", `${one}/actions/send`, {}),
      sent("POST", `${one}/actions/schedule`, { schedule_time: "2026-12-08T09:00:00Z" }),
      sent("POST", `${one}/actions/test`, {
        test_emails: ["x@pebble.example.com"],
        send_type: "html",
      }),
      sent("POST", `${one}/actions/unschedule`, {}),
      sent("POST", `${one}/actions/replicate`, {}),
      sent("POST", `${one}/actions/create-resend`, {}),
      // A campaign that could send by itself, or a status on a write.
      sent("POST", `${api}/campaigns`, { ...create, type: "rss" }),
      sent("POST", `${api}/campaigns`, { ...create, type: "variate" }),
      sent("PATCH", one, { ...create, type: "plaintext" }),
      sent("PATCH", one, { status: "schedule" }),
      sent("PATCH", one, { settings: { ...create.settings, timewarp: true } }),
      sent("PUT", `${one}/content`, { ...content, template: { id: 1 } }),
      // A query, a list or member write, a delete, or another data center.
      sent("POST", `${api}/campaigns?status=sent`, create),
      sent("GET", `${one}?fields=status`),
      sent("POST", `${api}/lists/l1/members`, { email_address: "x@pebble.example.com" }),
      sent("DELETE", one),
      sent("POST", "https://us7.api.mailchimp.com/3.0/campaigns", create),
      sent("POST", "https://elsewhere.example.com/3.0/campaigns", create),
    ]) {
      expect(emailViolations(service, [bad])).not.toEqual([]);
    }
  });

  it("loops: fails a schedule, a send now, a preview, a campaign update, or another origin", () => {
    const service = EMAIL_SERVICES.loops as EmailService;
    const api = "https://app.loops.so/api/v1";
    const message = `${api}/email-messages/${LOOPS_MESSAGE}`;
    const body = {
      expectedRevisionId: "r1",
      subject: "Pebble 1.2.0",
      lmx: "<Paragraph>Hi</Paragraph>",
    };
    expect(
      emailViolations(service, [
        sent("GET", `${api}/campaigns/${LOOPS_CAMPAIGN}`),
        sent("POST", `${api}/campaigns`, { name: "Pebble 1.2.0", mailingListId: "m1" }),
        sent("GET", message),
        sent("POST", message, body),
      ]),
    ).toEqual([]);
    for (const bad of [
      // Scheduling or sending on create or on the campaign update endpoint.
      sent("POST", `${api}/campaigns`, { name: "Pebble 1.2.0", scheduling: { method: "now" } }),
      sent("POST", `${api}/campaigns`, {
        name: "Pebble 1.2.0",
        scheduling: { method: "schedule", timestamp: "2026-12-08T09:00:00Z" },
      }),
      sent("POST", `${api}/campaigns/${LOOPS_CAMPAIGN}`, { scheduling: { method: "now" } }),
      sent("POST", `${api}/campaigns/${LOOPS_CAMPAIGN}`, { name: "Pebble 1.2.0" }),
      // A test send (preview), or an audience the target never sets.
      sent("POST", `${message}/preview`, { emails: ["x@pebble.example.com"] }),
      sent("POST", `${api}/campaigns`, { name: "x", audienceFilter: { match: "all" } }),
      sent("POST", message, { ...body, status: "Sent" }),
      // Transactional email, contacts, a query, or somewhere else.
      sent("POST", `${api}/transactional`, { transactionalId: "t1" }),
      sent("POST", `${api}/contacts/create`, { email: "x@pebble.example.com" }),
      sent("POST", `${message}?send=1`, body),
      sent("POST", "https://elsewhere.example.com/api/v1/campaigns", { name: "x" }),
    ]) {
      expect(emailViolations(service, [bad])).not.toEqual([]);
    }
  });

  it("an email target sends the snippet, and nothing from internal/", async () => {
    const privateDir = await mkdtemp(join(tmpdir(), "justshipped-email-internal-"));
    try {
      await writeEmailBundle(
        privateDir,
        {
          "developer.md": "## Changes\n\n- Streak reminders (#12)\n",
          "internal/support.md": `${MEMO}\n`,
        },
        { support: { path: "internal/support.md" }, developer: { path: "developer.md" } },
      );
      for (const target of emailTargets) {
        const service = EMAIL_SERVICES[target.id] as EmailService;
        const seen: string[] = [];
        const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
          const request = new Request(input, init);
          const text = await request.text();
          seen.push(request.url, text);
          let body: unknown;
          try {
            body = JSON.parse(text);
          } catch {
            body = undefined;
          }
          const sentNow: Sent = {
            method: request.method.toUpperCase(),
            url: new URL(request.url),
            body,
          };
          return Response.json(service.respond(sentNow, service.draft));
        }) as typeof globalThis.fetch;
        for (const plan of [true, false]) {
          await publishTargets({
            dir: privateDir,
            config: Config.parse({ targets: [{ plugin: target.id, ...service.settings }] }),
            configFile: "justshipped.config.yaml",
            targets: [target],
            plan,
            ctx: {
              cwd: privateDir,
              fetch,
              env: (name) => emailRecordedKeys[name],
              signal: new AbortController().signal,
              logger: { debug() {}, info() {}, warn() {}, error() {} },
            },
            now: () => new Date("2026-05-04T12:00:00.000Z"),
          });
        }
        expect(
          seen.some((text) => text.includes("Streak reminders")),
          target.id,
        ).toBe(true);
        expect(seen.filter(leaks), target.id).toEqual([]);
      }
    } finally {
      await rm(privateDir, { recursive: true, force: true });
    }
  });
});
// --- end email drafts ---

/**
 * The internal-files contract. Files under `internal/` (the support memo) are for the owner's
 * team and never reach a public place. Every target runs through `publishTargets`, which hands
 * it a public copy of the bundle; only the folder and zip targets with `include_internal: true`
 * are handed the folder itself. Every target found in `plugins/` is checked twice: wrapped, for
 * every file it is handed, and run for real against a recording `fetch` and the file system,
 * for everything it sends or writes. A new target fails until it has a real run here, or is
 * named as wrapped only.
 */
const MEMO = "Tell customers the refund fix ships on Friday; the outage stays between us.";
const INTERNAL_PATH = /internal[\\/]/i;
/** Targets checked only wrapped: their services need more recording than this suite keeps. */
const WRAPPED_ONLY = new Set(["gitlab-release", "gitea-release"]);
const GITHUB_API = "https://api.github.com/repos/example/pebble";
const HOOK_URL = "https://hooks.pebble.example.com/release";

/** Someone a source said asked for a change: their note lives in `internal/requesters/`. */
const ASKED = "Rowan Example";
const ASKED_EMAIL = "rowan@pebble-customer.example.com";
/** Whether some text leaks the memo, a requester, or names a file under `internal/`. */
const leaks = (text: string) =>
  text.includes(MEMO) ||
  text.includes(ASKED) ||
  text.includes(ASKED_EMAIL) ||
  INTERNAL_PATH.test(text);

/** Every path and text in a folder, and every entry and text of a zip in it. */
async function contents(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const bytes = new Uint8Array(await readFile(path));
    found.push(path.slice(root.length + 1), ...textsOf(bytes));
  }
  return found;
}

/** Bytes as text, and a zip's entry names and texts. */
function textsOf(bytes: Uint8Array): string[] {
  const texts = [new TextDecoder("latin1").decode(bytes)];
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    for (const [name, entry] of Object.entries(readZip(bytes))) {
      texts.push(name, new TextDecoder().decode(entry));
    }
  }
  return texts;
}

describe("the internal-files contract", () => {
  let privateDir: string;
  let out: string;
  let env: Record<string, string>;
  const release: ReleaseBundle = {
    ...bundle,
    outputs: {
      ...bundle.outputs,
      post: { path: "post.md", images: ["images/card-blog.png"] },
      images: [{ path: "images/card-blog.png", kind: "template" }],
      store: { appStore: { path: "store/app-store.txt" }, play: { path: "store/play.txt" } },
      versions: { support: { path: "internal/support.md" }, developer: { path: "developer.md" } },
    },
    overrides: [{ kind: "text", target: "internal/support.md", value: MEMO }],
  };

  beforeAll(async () => {
    privateDir = await mkdtemp(join(tmpdir(), "justshipped-internal-contract-"));
    out = await mkdtemp(join(tmpdir(), "justshipped-internal-out-"));
    await writeBundle(privateDir, release, {
      "changelog.md": "## New\n\n- Streak reminders\n",
      "social/x.md": "Pebble 1.2.0 adds streak reminders. https://pebble.example.com\n",
      "social/bluesky.md": "Streak reminders are here in Pebble 1.2.0.\n",
      "store/app-store.txt": "Streak reminders nudge you before a streak ends.\n",
      "store/play.txt": "Streak reminders nudge you before a streak ends.\n",
      "developer.md": "## Changes\n\n- Streak reminders (#12)\n",
      "post.md": "# Pebble 1.2.0\n\nStreak reminders nudge you before a streak ends.\n",
      "images/card-blog.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "internal/support.md": `${MEMO}\n`,
    });
    // The notes for the people who asked: never handed to any target, even with include_internal.
    await mkdir(join(privateDir, "internal", "requesters"), { recursive: true });
    await writeFile(
      join(privateDir, "internal", "requesters", "streak-reminders.json"),
      JSON.stringify({
        schemaVersion: 1,
        version: "1.2.0",
        item: { id: "streak-reminders", title: "Streak reminders" },
        notes: [
          {
            key: "k1a2b3c4d5e6",
            requester: { name: ASKED, email: ASKED_EMAIL },
            source: "jira",
            ticket: "ticket:jira:SUP-7",
            subject: "Streak reminders: now in Pebble 1.2.0",
            text: `Hi ${ASKED},\n\nYou asked for this.\n`,
            generatedHash: "0".repeat(64),
          },
        ],
        comments: [],
      }),
    );
    // A throwaway Ghost Admin API key, in its `<id>:<secret>` hex form, and a fake WordPress login.
    const hex = (length: number) =>
      Buffer.from(crypto.getRandomValues(new Uint8Array(length))).toString("hex");
    env = {
      ...(await storeEnvironment()),
      GITHUB_TOKEN: KEY,
      GHOST_ADMIN_API_KEY: `${hex(12)}:${hex(32)}`,
      WORDPRESS_USER: "pebble-editor",
      WORDPRESS_APP_PASSWORD: `fake ${hex(4)} test only`,
      DEVTO_API_KEY: KEY,
      HASHNODE_TOKEN: KEY,
    };
  });
  afterAll(async () => {
    await rm(privateDir, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  });

  /** Runs one target through `publishTargets`, as `publish` and `ship` do. */
  function run(
    available: TargetPlugin,
    settings: Record<string, unknown>,
    options: { plan: boolean; fetch?: typeof globalThis.fetch; keyEnv?: string },
  ) {
    const ctx: Ctx = {
      cwd: out,
      fetch:
        options.fetch ??
        ((async () => {
          throw new Error("no request expected");
        }) as typeof globalThis.fetch),
      env: (name) => (name === options.keyEnv ? KEY : env[name]),
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    return publishTargets({
      dir: privateDir,
      config: Config.parse({ targets: [{ plugin: available.id, ...settings }] }),
      configFile: "justshipped.config.yaml",
      targets: [available],
      plan: options.plan,
      ctx,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
    });
  }

  /** A fetch that answers with `respond` and keeps every request's address and bytes as text. */
  function recorder(respond: (sent: Sent) => unknown) {
    const seen: string[] = [];
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      const bytes = new Uint8Array(await request.arrayBuffer());
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        body = undefined;
      }
      const sent: Sent = {
        method: request.method.toUpperCase(),
        url: new URL(request.url),
        body,
        text: new TextDecoder().decode(bytes),
      };
      seen.push(request.url, ...textsOf(bytes));
      const answer = respond(sent);
      sent.answer = answer;
      return Response.json(answer);
    }) as typeof globalThis.fetch;
    return { fetch, seen };
  }

  it("has a real run here for every target that is not named as wrapped only", () => {
    const real = new Set([
      ...Object.keys(SERVICES),
      ...Object.keys(STORE_SERVICES),
      ...Object.keys(BLOG_SERVICES),
      ...Object.keys(EMAIL_SERVICES),
      "webhook",
      "github-release",
      "pull-request",
      "folder",
      "zip",
      "changelog-file",
      "fastlane",
    ]);
    expect(
      targets.map((target) => target.id).filter((id) => !real.has(id) && !WRAPPED_ONLY.has(id)),
    ).toEqual([]);
  });

  describe.each(targets.map((target) => [target.id, target] as const))("%s", (id, target) => {
    it("is handed no file under internal/ and no word of the memo, to plan or to publish", async () => {
      const handed: string[] = [];
      const wrapped = defineTargetPlugin({
        id,
        kind: "target",
        version: "0.0.0",
        capabilities: target.capabilities,
        // Any settings, so a wrapped folder or zip is held to the rule without its own.
        settings: z.looseObject({}),
        async plan(_ctx, handle) {
          handed.push(...(await contents(handle.dir)));
          return { summary: "", actions: [] };
        },
        async publish(_ctx, handle) {
          handed.push(...(await contents(handle.dir)));
          return { links: [], ids: {} };
        },
      });
      for (const plan of [true, false]) await run(wrapped, {}, { plan });
      expect(handed.some((text) => text.includes("changelog.md"))).toBe(true);
      expect(handed.filter(leaks)).toEqual([]);
    });
  });

  describe.each(schedulers.map((target) => [target.id, target] as const))("%s", (id, target) => {
    it("sends nothing from internal/ when it plans and makes its drafts", async () => {
      const service = SERVICES[id] as Service;
      let count = 0;
      const { fetch, seen } = recorder((sent) => service.respond(sent, () => ++count));
      for (const plan of [true, false]) {
        await run(target, service.settings, { plan, fetch, keyEnv: service.keyEnv });
      }
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter(leaks)).toEqual([]);
    });
  });

  describe.each(storeTargets.map((target) => [target.id, target] as const))("%s", (id, target) => {
    it("sends nothing from internal/ when it plans and edits the store text", async () => {
      const service = STORE_SERVICES[id] as StoreService;
      const { fetch, seen } = recorder((sent) => service.respond(sent));
      for (const plan of [true, false]) await run(target, service.settings, { plan, fetch });
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter(leaks)).toEqual([]);
    });
  });

  describe.each(blogTargets.map((target) => [target.id, target] as const))("%s", (id, target) => {
    it("sends only the post and its image, nothing from internal/", async () => {
      const service = BLOG_SERVICES[id] as BlogService;
      const { fetch, seen } = recorder((sent) => service.respond(sent, "draft"));
      for (const plan of [true, false]) await run(target, service.settings, { plan, fetch });
      expect(seen.some((text) => text.includes("Streak reminders nudge you"))).toBe(true);
      expect(seen.filter(leaks)).toEqual([]);
    });
  });

  it("webhook: the payload carries no memo and no internal/ path", async () => {
    const webhook = targets.find((target) => target.id === "webhook") as TargetPlugin;
    const { fetch, seen } = recorder(() => ({}));
    for (const plan of [true, false]) await run(webhook, { url: HOOK_URL }, { plan, fetch });
    expect(seen.some((text) => text.includes("Streak reminders"))).toBe(true);
    expect(seen.filter(leaks)).toEqual([]);
  });

  it("github-release: the Release body and the attached zip leave internal/ out", async () => {
    const github = targets.find((target) => target.id === "github-release") as TargetPlugin;
    const release = {
      id: 1,
      html_url: "https://github.com/example/pebble/releases/tag/v1.2.0",
      upload_url: "https://uploads.github.com/repos/example/pebble/releases/1/assets{?name,label}",
      body: "",
    };
    const { fetch, seen } = recorder((sent) => {
      const path = sent.url.pathname;
      if (path.endsWith("/assets") && sent.method === "GET") return [];
      if (sent.url.origin === "https://uploads.github.com") return { id: 7, name: "bundle.zip" };
      return release;
    });
    const settings = { repo: "example/pebble", tag: "v1.2.0" };
    for (const plan of [true, false]) await run(github, settings, { plan, fetch });
    // The zip went up, with the bundle's public files in it.
    expect(seen).toContain("developer.md");
    expect(seen.some((text) => text.startsWith(`${GITHUB_API}/releases/1`))).toBe(true);
    expect(seen.filter(leaks)).toEqual([]);
  });

  it("pull-request: the plan commits no file under internal/", async () => {
    const pullRequest = targets.find((target) => target.id === "pull-request") as TargetPlugin;
    const outcomes = await run(
      pullRequest,
      { host: "github", repo: "example/pebble", base: "main" },
      { plan: true },
    );
    const actions = outcomes.flatMap((outcome) => outcome.plan?.actions ?? []);
    expect(actions.some((action) => action.includes("developer.md"))).toBe(true);
    expect(actions.filter(leaks)).toEqual([]);
  });

  it("folder and zip: internal/ only with include_internal", async () => {
    const folder = targets.find((target) => target.id === "folder") as TargetPlugin;
    const zip = targets.find((target) => target.id === "zip") as TargetPlugin;
    for (const [plugin, name] of [
      [folder, "folder"],
      [zip, "zip"],
    ] as const) {
      const shared = join(out, `${name}-shared`);
      const team = join(out, `${name}-team`);
      await run(plugin, { path: shared }, { plan: false });
      await run(plugin, { path: team, include_internal: true }, { plan: false });
      const sharedFiles = await contents(shared);
      expect(sharedFiles.some((text) => text.includes("developer.md"))).toBe(true);
      expect(sharedFiles.filter(leaks)).toEqual([]);
      const teamFiles = await contents(team);
      expect(teamFiles.some((text) => text.includes(MEMO))).toBe(true);
      expect(teamFiles.some((text) => INTERNAL_PATH.test(text))).toBe(true);
      // Never the notes for the people who asked, even with internal/.
      expect(teamFiles.filter((text) => /requesters/i.test(text))).toEqual([]);
      expect(
        teamFiles.filter((text) => text.includes(ASKED) || text.includes(ASKED_EMAIL)),
      ).toEqual([]);
    }
  });
});

/**
 * The file-writing targets. `changelog-file` and `fastlane` write files into the working tree
 * and nothing else: no request, not even with a token set, and nothing under `internal/`. With
 * `pull_request` they send through the `pull-request` target's code, which opens only drafts.
 */
describe("the file-writing targets", () => {
  let privateDir: string;
  let out: string;
  const release: ReleaseBundle = {
    ...bundle,
    outputs: {
      ...bundle.outputs,
      store: { appStore: { path: "store/app-store.txt" }, play: { path: "store/play.txt" } },
      versions: { support: { path: "internal/support.md" }, developer: { path: "developer.md" } },
    },
    overrides: [{ kind: "text", target: "internal/support.md", value: MEMO }],
  };
  const SETTINGS: Record<string, Record<string, unknown>> = {
    "changelog-file": { path: "docs/changelog.mdx", format: "mdx" },
    fastlane: { path: "fastlane/metadata", version_code: 12 },
  };

  beforeAll(async () => {
    privateDir = await mkdtemp(join(tmpdir(), "justshipped-files-contract-"));
    out = await mkdtemp(join(tmpdir(), "justshipped-files-out-"));
    await writeBundle(privateDir, release, {
      "changelog.md": "## New\n\n- Streak reminders\n",
      "social/x.md": "Pebble 1.2.0 adds streak reminders.\n",
      "social/bluesky.md": "Streak reminders are here in Pebble 1.2.0.\n",
      "store/app-store.txt": "Streak reminders nudge you before a streak ends.\n",
      "store/play.txt": "Streak reminders nudge you before a streak ends.\n",
      "developer.md": "## Changes\n\n- Streak reminders (#12)\n",
      "internal/support.md": `${MEMO}\n`,
    });
  });
  afterAll(async () => {
    await rm(privateDir, { recursive: true, force: true });
    await rm(out, { recursive: true, force: true });
  });

  function run(target: TargetPlugin, settings: Record<string, unknown>, plan: boolean) {
    const requests: string[] = [];
    const ctx: Ctx = {
      cwd: out,
      fetch: (async (input: string | URL | Request) => {
        requests.push(String(input));
        throw new Error("no request expected");
      }) as typeof globalThis.fetch,
      env: (name) => (name === "GITHUB_TOKEN" ? KEY : undefined),
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    const outcomes = publishTargets({
      dir: privateDir,
      config: Config.parse({ targets: [{ plugin: target.id, ...settings }] }),
      configFile: "justshipped.config.yaml",
      targets: [target],
      plan,
      ctx,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
    });
    return { outcomes, requests };
  }

  it.each(Object.keys(SETTINGS))(
    "%s plans without writing, then writes only under its path, with no request",
    async (id) => {
      const target = targets.find((found) => found.id === id) as TargetPlugin;
      const settings = SETTINGS[id] as Record<string, unknown>;
      const planned = run(target, settings, true);
      await planned.outcomes;
      expect(await readdir(out)).toEqual([]);
      const published = run(target, settings, false);
      const outcomes = await published.outcomes;
      expect(outcomes.map((outcome) => outcome.links)).toEqual([[]]);
      expect([...planned.requests, ...published.requests]).toEqual([]);
      const top = String(settings.path).split("/")[0] as string;
      expect(await readdir(out)).toEqual([top]);
      const written = await contents(join(out, top));
      expect(written.some((text) => text.includes("Streak reminders"))).toBe(true);
      expect(written.filter(leaks)).toEqual([]);
      await rm(join(out, top), { recursive: true, force: true });
    },
  );

  it.each(Object.keys(SETTINGS))(
    "%s with pull_request plans a draft and commits no file under internal/",
    async (id) => {
      const target = targets.find((found) => found.id === id) as TargetPlugin;
      const settings = {
        ...SETTINGS[id],
        pull_request: { host: "github", repo: "example/pebble", base: "main" },
      };
      const { outcomes, requests } = run(target, settings, true);
      const actions = (await outcomes).flatMap((outcome) => outcome.plan?.actions ?? []);
      expect(actions.some((action) => /draft pull request/i.test(action))).toBe(true);
      expect(actions.filter(leaks)).toEqual([]);
      expect(requests).toEqual([]);
      expect(await readdir(out)).toEqual([]);
    },
  );
});

/**
 * The draft-release contract. A release target with `create_draft_release` may make a release,
 * and only a draft one: never a published release, never a tag or a ref, and never a write
 * that changes whether a release is a draft.
 */
describe("the draft-release contract", () => {
  const TAG = "v1.2.0";
  const FORGES = [
    {
      id: "github-release",
      settings: { repo: "example/pebble", tag: TAG },
      env: "GITHUB_TOKEN",
      api: "https://api.github.com/repos/example/pebble",
      uploads: "https://uploads.github.com",
    },
    {
      id: "gitea-release",
      settings: { host: "https://git.pebble.example.com", repo: "example/pebble", tag: TAG },
      env: "GITEA_TOKEN",
      api: "https://git.pebble.example.com/api/v1/repos/example/pebble",
      uploads: "https://git.pebble.example.com",
    },
  ] as const;
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "justshipped-draft-release-"));
    await writeBundle(dir, bundle, {
      "changelog.md": "## New\n\n- Streak reminders\n",
      "social/x.md": "Pebble 1.2.0 adds streak reminders. https://pebble.example.com\n",
      "social/bluesky.md": "Streak reminders are here in Pebble 1.2.0.\n",
    });
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  /** Why a request breaks the contract, or `undefined` when it keeps it. */
  function violation(sent: Sent, forge: (typeof FORGES)[number]): string | undefined {
    const at = `${sent.method} ${sent.url.pathname}`;
    const path = sent.url.href.startsWith(forge.api) ? sent.url.href.slice(forge.api.length) : "";
    if (sent.url.origin !== new URL(forge.api).origin && sent.url.origin !== forge.uploads) {
      return `${at} goes elsewhere`;
    }
    // Reading a release by its tag is the only address with "tags" in it; nothing is ever sent
    // to a tag, a ref or a branch.
    if (/\/(?:git|refs|tags|branches)(?:\/|$|\?)/.test(sent.url.pathname)) {
      if (!(sent.method === "GET" && /^\/releases\/tags\/[^/]+$/.test(path))) {
        return `${at} touches a tag or a ref`;
      }
    }
    if (sent.method === "GET") return undefined;
    const body = (sent.body ?? {}) as Record<string, unknown>;
    if (sent.method === "POST" && /^\/releases\/?$/.test(path)) {
      if (body.draft !== true) return `${at} creates a release that is not a draft`;
      const extra = Object.keys(body).filter((key) => !["tag_name", "name", "draft"].includes(key));
      return extra.length > 0 ? `${at} sends ${extra.join(", ")}` : undefined;
    }
    if (sent.method === "PATCH" && /^\/releases\/\d+$/.test(path)) {
      const extra = Object.keys(body).filter((key) => key !== "body");
      return extra.length > 0 ? `${at} changes ${extra.join(", ")}` : undefined;
    }
    if (sent.method === "POST" && /\/releases\/\d+\/assets$/.test(sent.url.pathname)) {
      return undefined;
    }
    return `${at} is not a write a release target may send`;
  }

  /** A forge with no release for the tag, which keeps the draft it is asked to make. */
  function forgeWithoutRelease(forge: (typeof FORGES)[number]) {
    const sent: Sent[] = [];
    let draft: Record<string, unknown> | undefined;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = init?.method ?? "GET";
      let body: unknown;
      try {
        body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      } catch {
        body = undefined;
      }
      sent.push({ method, url, body });
      const path = url.href.startsWith(forge.api)
        ? url.pathname.slice(new URL(forge.api).pathname.length)
        : "";
      if (method === "GET" && path.startsWith("/releases/tags/"))
        return Response.json({}, { status: 404 });
      if (method === "GET" && path === "/releases") return Response.json(draft ? [draft] : []);
      if (method === "POST" && path === "/releases") {
        draft = {
          id: 9,
          tag_name: TAG,
          name: TAG,
          draft: (body as { draft?: unknown }).draft === true,
          body: "",
          html_url: `https://pebble.example.com/releases/untagged-9`,
          upload_url: `${forge.uploads}/repos/example/pebble/releases/9/assets{?name,label}`,
          assets: [],
        };
        return Response.json(draft, { status: 201 });
      }
      if (draft && method === "GET" && path === "/releases/9") return Response.json(draft);
      if (draft && method === "PATCH" && path === "/releases/9") {
        draft = { ...draft, ...(body as object) };
        return Response.json(draft);
      }
      if (draft && method === "GET" && path === "/releases/9/assets") return Response.json([]);
      if (draft && method === "POST" && url.pathname.endsWith("/releases/9/assets")) {
        return Response.json({ id: 70, name: "Pebble-1.2.0-bundle.zip" }, { status: 201 });
      }
      return Response.json({}, { status: 404 });
    }) as typeof globalThis.fetch;
    return { fetch, sent, made: () => draft };
  }

  function run(
    forge: (typeof FORGES)[number],
    fetch: typeof globalThis.fetch,
    settings: Record<string, unknown>,
    plan = false,
  ) {
    const plugin = targets.find((target) => target.id === forge.id) as TargetPlugin;
    const ctx: Ctx = {
      cwd: dir,
      fetch,
      env: (name) => (name === forge.env ? KEY : undefined),
      signal: new AbortController().signal,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    };
    return publishTargets({
      dir,
      config: Config.parse({ targets: [{ plugin: forge.id, ...forge.settings, ...settings }] }),
      configFile: "justshipped.config.yaml",
      targets: [plugin],
      plan,
      ctx,
      now: () => new Date("2026-05-04T12:00:00.000Z"),
      checklist: false,
    });
  }

  it.each(FORGES)("$id: creates nothing unless asked to, and says how to", async (forge) => {
    const world = forgeWithoutRelease(forge);
    const failure = await run(forge, world.fetch, {}).catch((error: unknown) => error);
    expect((failure as Error).message).toContain(`No release for tag "${TAG}" in example/pebble`);
    expect((failure as Error).message).toContain("create_draft_release: true");
    expect(world.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
    expect(world.sent.map((sent) => violation(sent, forge)).filter(Boolean)).toEqual([]);
    expect(world.made()).toBeUndefined();
  });

  it.each(FORGES)("$id: asked to, creates a draft and nothing else", async (forge) => {
    const world = forgeWithoutRelease(forge);
    await run(forge, world.fetch, { create_draft_release: true }, true);
    // A plan creates nothing.
    expect(world.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
    const outcomes = await run(forge, world.fetch, { create_draft_release: true });
    expect(outcomes[0]?.links?.[0]?.label).toBe("Draft Release");
    const creates = world.sent.filter(
      (sent) => sent.method === "POST" && /\/releases\/?$/.test(sent.url.pathname),
    );
    expect(creates.map((sent) => sent.body)).toEqual([{ tag_name: TAG, name: TAG, draft: true }]);
    expect(world.made()?.draft).toBe(true);
    // A second run finds the draft it made and creates no other.
    await run(forge, world.fetch, { create_draft_release: true });
    expect(
      world.sent.filter(
        (sent) => sent.method === "POST" && /\/releases\/?$/.test(sent.url.pathname),
      ),
    ).toHaveLength(1);
    expect(world.sent.map((sent) => violation(sent, forge)).filter(Boolean)).toEqual([]);
    for (const sent of world.sent) expect(JSON.stringify(sent.body ?? "")).not.toContain(KEY);
  });

  it("fails a request that publishes a release, makes a tag, or changes a draft", () => {
    const [forge] = FORGES;
    const at = (path: string) => new URL(`${forge.api}${path}`);
    const bad: Sent[] = [
      { method: "POST", url: at("/releases"), body: { tag_name: TAG, name: TAG } },
      { method: "POST", url: at("/releases"), body: { tag_name: TAG, name: TAG, draft: false } },
      {
        method: "POST",
        url: at("/releases"),
        body: { tag_name: TAG, name: TAG, draft: true, target_commitish: "main" },
      },
      { method: "PATCH", url: at("/releases/9"), body: { body: "", draft: false } },
      {
        method: "POST",
        url: at("/git/refs"),
        body: { ref: `refs/tags/${TAG}`, sha: "0".repeat(40) },
      },
      { method: "POST", url: at("/git/tags"), body: { tag: TAG } },
      { method: "POST", url: at("/tags"), body: { tag_name: TAG } },
      { method: "DELETE", url: at("/releases/9"), body: undefined },
      { method: "POST", url: new URL("https://evil.example.com/releases"), body: { draft: true } },
    ];
    for (const sent of bad) expect(violation(sent, forge), JSON.stringify(sent)).toBeDefined();
    const good: Sent[] = [
      { method: "GET", url: at(`/releases/tags/${TAG}`), body: undefined },
      { method: "POST", url: at("/releases"), body: { tag_name: TAG, name: TAG, draft: true } },
      { method: "PATCH", url: at("/releases/9"), body: { body: "notes" } },
    ];
    for (const sent of good) expect(violation(sent, forge), JSON.stringify(sent)).toBeUndefined();
  });

  it("gitlab-release has no such setting: GitLab has no draft releases", () => {
    const gitlab = targets.find((target) => target.id === "gitlab-release") as TargetPlugin;
    const shape = (gitlab.settings as unknown as { shape: Record<string, unknown> }).shape;
    expect(Object.keys(shape)).not.toContain("create_draft_release");
  });
});
