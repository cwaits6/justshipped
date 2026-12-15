// SPDX-License-Identifier: Apache-2.0
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeBundle } from "@justshipped/core";
import { type Ctx, type ReleaseBundle, WebhookPayload } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { signBody, webhookTarget } from "./index";

// Made up per run: a test needs no fixed signing key, and none belongs in the repo.
const SECRET = `pebble-webhook-secret-${randomUUID()}`;
const HOOK = "https://hooks.example.com/catch/pebble-hook-path";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const pebble: ReleaseBundle = {
  schemaVersion: 1,
  app: "Pebble",
  version: "1.4.0",
  prerelease: false,
  languages: ["en"],
  range: { from: "v1.3.0", to: "v1.4.0" },
  generatedAt: "2026-11-30T12:00:00.000Z",
  generator: { name: "justshipped", version: "0.0.0" },
  model: null,
  changes: [],
  items: [],
  genericLine: null,
  securityLine: null,
  outputs: {
    changelog: { path: "changelog.md" },
    social: [{ channel: "x", path: "social/x.md", images: ["images/card one.png"] }],
    images: [{ path: "images/card one.png", kind: "template" }],
  },
  fileHashes: {},
  overrides: [],
};
const CHANGELOG = "## New\n\n- Streak reminders — never miss a day.\n";

interface Sent {
  url: string;
  headers: Headers;
  body: Uint8Array;
}

let root: string;
let dir: string;
let logged: string[];
let sent: Sent[];

function ctxFor(env: Record<string, string> = { PEBBLE_HOOK_SECRET: SECRET }, status = 200): Ctx {
  const log = (message: string) => void logged.push(message);
  const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    sent.push({
      url: String(input),
      headers: new Headers(init.headers),
      body: init.body as Uint8Array,
    });
    return new Response(null, { status });
  }) as typeof globalThis.fetch;
  return {
    logger: { debug: log, info: log, warn: log, error: log },
    fetch,
    env: (name) => env[name],
    cwd: root,
    signal: new AbortController().signal,
  };
}

function settings(overrides: Record<string, unknown> = {}) {
  return webhookTarget.settings.parse({
    url: HOOK,
    secret_env: "PEBBLE_HOOK_SECRET",
    ...overrides,
  });
}

function payloadOf(request: Sent | undefined): WebhookPayload {
  return WebhookPayload.parse(JSON.parse(new TextDecoder().decode(request?.body)));
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "justshipped-webhook-")));
  dir = join(root, "bundle");
  logged = [];
  sent = [];
  await writeBundle(dir, pebble, {
    "changelog.md": CHANGELOG,
    "social/x.md": "Pebble 1.4.0 is out.\n",
    "images/card one.png": PNG,
  });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("signBody", () => {
  it("matches the RFC 4231 test case 2 vector", async () => {
    const body = new TextEncoder().encode("what do ya want for nothing?");
    expect(await signBody("Jefe", body)).toBe(
      "sha256=5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });
});

describe("webhook target", () => {
  it("posts one payload that matches the contract, signed over the raw body", async () => {
    const result = await webhookTarget.publish(ctxFor(), { dir }, settings());
    expect(sent).toHaveLength(1);
    const request = sent[0] as Sent;
    expect(request.url).toBe(HOOK);
    expect(request.headers.get("content-type")).toBe("application/json");

    const expected = createHmac("sha256", SECRET).update(request.body).digest("hex");
    expect(request.headers.get("x-justshipped-signature")).toBe(`sha256=${expected}`);

    const payload = payloadOf(request);
    expect(payload).toMatchObject({ schemaVersion: 1, event: "release", app: "Pebble" });
    expect(payload.release.version).toBe("1.4.0");
    expect(payload.files).toEqual([
      { path: "changelog.md", text: CHANGELOG },
      { path: "social/x.md", text: "Pebble 1.4.0 is out.\n" },
    ]);
    expect(payload.images).toEqual([]);
    expect(request.headers.get("idempotency-key")).toBe("justshipped-Pebble-1.4.0");
    expect(payload.idempotencyKey).toBe("justshipped-Pebble-1.4.0");
    expect(result).toEqual({ links: [], ids: { idempotencyKey: "justshipped-Pebble-1.4.0" } });
  });

  it("never sends the Slack or Discord copy, which a person pastes by hand", async () => {
    const withChat: ReleaseBundle = {
      ...pebble,
      outputs: {
        ...pebble.outputs,
        chat: { slack: { path: "chat/slack.md" }, discord: { path: "chat/discord.md" } },
      },
    };
    await writeBundle(dir, withChat, {
      "changelog.md": CHANGELOG,
      "social/x.md": "Pebble 1.4.0 is out.\n",
      "chat/slack.md": "*Pebble 1.4.0 is out*\n",
      "chat/discord.md": "## Pebble 1.4.0 is out\n",
      "images/card one.png": PNG,
    });
    await webhookTarget.publish(ctxFor(), { dir }, settings());
    const payload = payloadOf(sent[0]);
    expect(payload.files.map((file) => file.path)).toEqual(["changelog.md", "social/x.md"]);
  });

  it("sends the same idempotency key and body on a re-run", async () => {
    await webhookTarget.publish(ctxFor(), { dir }, settings());
    await webhookTarget.publish(ctxFor(), { dir }, settings());
    expect(sent[1]?.headers.get("idempotency-key")).toBe(sent[0]?.headers.get("idempotency-key"));
    expect(sent[1]?.body).toEqual(sent[0]?.body);
  });

  it("never puts the secret in the request, the logs, the plan, or an error", async () => {
    const plan = await webhookTarget.plan(ctxFor(), { dir }, settings());
    await webhookTarget.publish(ctxFor(), { dir }, settings());
    const failed = await webhookTarget
      .publish(ctxFor({ PEBBLE_HOOK_SECRET: SECRET }, 500), { dir }, settings())
      .catch((e: Error) => e);
    expect((failed as Error).message).toBe("The webhook at https://hooks.example.com answered 500");
    const unset = await webhookTarget
      .publish(ctxFor({}), { dir }, settings())
      .catch((e: Error) => e);
    expect((unset as Error).message).toContain("set the PEBBLE_HOOK_SECRET environment variable");
    // Nothing is sent unsigned when a secret was asked for.
    expect(sent).toHaveLength(2);

    const seen = [
      JSON.stringify(plan),
      ...logged,
      (failed as Error).message,
      (unset as Error).message,
      ...sent.flatMap((request) => [
        request.url,
        new TextDecoder().decode(request.body),
        ...[...request.headers].map(([name, value]) => `${name}: ${value}`),
      ]),
    ].join("\n");
    expect(seen).not.toContain(SECRET);
    // The hook's path is a credential too: logs, the plan, and errors name the origin only.
    expect([JSON.stringify(plan), ...logged, (failed as Error).message].join("\n")).not.toContain(
      "pebble-hook-path",
    );
    expect(logged.length).toBeGreaterThan(0);
  });

  it("reads the URL from url_env and sends unsigned when no secret is configured", async () => {
    const env = { PEBBLE_HOOK_URL: HOOK };
    const fromEnv = webhookTarget.settings.parse({ url_env: "PEBBLE_HOOK_URL" });
    await webhookTarget.publish(ctxFor(env), { dir }, fromEnv);
    expect(sent[0]?.url).toBe(HOOK);
    expect(sent[0]?.headers.has("x-justshipped-signature")).toBe(false);
    await expect(webhookTarget.publish(ctxFor({}), { dir }, fromEnv)).rejects.toThrow(
      "set the PEBBLE_HOOK_URL environment variable",
    );
    await expect(
      webhookTarget.publish(
        ctxFor({ PEBBLE_HOOK_URL: "http://hooks.example.com/x" }),
        { dir },
        fromEnv,
      ),
    ).rejects.toThrow("must hold an https URL");
  });

  it("sends images as URLs or base64 by setting", async () => {
    await webhookTarget.publish(
      ctxFor(),
      { dir },
      settings({ images: "url", image_base_url: "https://pebble.example.com/releases/1.4.0/" }),
    );
    expect(payloadOf(sent[0]).images).toEqual([
      {
        path: "images/card one.png",
        kind: "template",
        url: "https://pebble.example.com/releases/1.4.0/images/card%20one.png",
      },
    ]);
    await webhookTarget.publish(
      ctxFor(),
      { dir },
      settings({ images: "url", image_base_url: "https://pebble.example.com/releases?download=1" }),
    );
    expect(payloadOf(sent[1]).images[0]?.url).toBe(
      "https://pebble.example.com/releases/images/card%20one.png?download=1",
    );
    sent.length = 0;
    await webhookTarget.publish(ctxFor(), { dir }, settings({ images: "base64" }));
    expect(payloadOf(sent[0]).images).toEqual([
      {
        path: "images/card one.png",
        kind: "template",
        base64: Buffer.from(PNG).toString("base64"),
        mediaType: "image/png",
      },
    ]);
  });

  it("refuses settings with no URL, two URLs or credentials", () => {
    const parse = (value: unknown) => webhookTarget.settings.safeParse(value).success;
    expect(parse({})).toBe(false);
    expect(parse({ url: HOOK, url_env: "PEBBLE_HOOK_URL" })).toBe(false);
    expect(parse({ url: "https://river:pw@hooks.example.com/" })).toBe(false);
    expect(parse({ url: "file:///etc/hosts" })).toBe(false);
    expect(parse({ url: "http://hooks.example.com/catch" })).toBe(false);
    expect(parse({ url: "http://localhost:8787/catch" })).toBe(true);
    expect(parse({ url: "http://127.0.0.1:8787/catch" })).toBe(true);
    expect(parse({ url: "http://[::1]:8787/catch" })).toBe(true);
    expect(parse({ url: HOOK, secret_env: "not a name" })).toBe(false);
    // Whether `images: "url"` has an address depends on outputs.images.public, which the
    // settings cannot see: it is checked when the target runs.
    expect(parse({ url: HOOK, images: "url" })).toBe(true);
  });

  it("refuses a bundle file that is a symlink to somewhere else", async () => {
    await writeFile(join(root, "outside.md"), "private notes\n");
    await rm(join(dir, "social", "x.md"));
    await symlink(join(root, "outside.md"), join(dir, "social", "x.md"));
    await expect(webhookTarget.publish(ctxFor(), { dir }, settings())).rejects.toThrow("symlink");
    expect(sent).toHaveLength(0);
  });
});

describe("images: url and the images' public address", () => {
  const CARD = "images/card one.png";
  const fromRelease = {
    from: "release" as const,
    urls: {
      [CARD]: "https://github.com/example/pebble/releases/download/v1.4.0/images-card-one.png",
    },
  };

  it("with no address from anywhere, says which settings give one and sends nothing", async () => {
    const message =
      'images: "url" needs image_base_url, or outputs.images.public set to release or site';
    await expect(
      webhookTarget.publish(ctxFor(), { dir }, settings({ images: "url" })),
    ).rejects.toThrow(message);
    await expect(
      webhookTarget.plan(ctxFor(), { dir }, settings({ images: "url" })),
    ).rejects.toThrow(message);
    expect(sent).toEqual([]);
  });

  it("release and site: sends the address the host handed over", async () => {
    await webhookTarget.publish(
      ctxFor(),
      { dir, images: fromRelease },
      settings({ images: "url" }),
    );
    expect(payloadOf(sent[0]).images).toEqual([
      { path: CARD, kind: "template", url: fromRelease.urls[CARD] },
    ]);
    const site = {
      from: "site" as const,
      pending: true,
      urls: { [CARD]: "https://pebble.example.com/releases/1.4.0/images/card%20one.png" },
    };
    await webhookTarget.publish(ctxFor(), { dir, images: site }, settings({ images: "url" }));
    expect(payloadOf(sent[1]).images[0]?.url).toBe(site.urls[CARD]);
    // One request each, to the hook: the image addresses are never fetched.
    expect(sent.map((request) => request.url)).toEqual([HOOK, HOOK]);
  });

  it("an explicit image_base_url wins", async () => {
    await webhookTarget.publish(
      ctxFor(),
      { dir, images: fromRelease },
      settings({ images: "url", image_base_url: "https://cdn.pebble.example.com/1.4.0" }),
    );
    expect(payloadOf(sent[0]).images[0]?.url).toBe(
      "https://cdn.pebble.example.com/1.4.0/images/card%20one.png",
    );
  });

  it("an image with no address is sent without a url, and the reason is said", async () => {
    const why = "The Release is still a draft, and a draft's assets have no public address.";
    await webhookTarget.publish(
      ctxFor(),
      { dir, images: { from: "release", urls: {}, missing: why } },
      settings({ images: "url" }),
    );
    expect(payloadOf(sent[0]).images).toEqual([{ path: CARD, kind: "template" }]);
    expect(logged).toContain(`webhook: 1 image(s) are sent without a url (${CARD}). ${why}`);
  });
});
