// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { extname } from "node:path";
import { readBundle, readInsideBundle } from "@justshipped/core";
import { IMAGES_PUBLIC_SETTING, resolvePublicImage } from "@justshipped/core/public-images";
import {
  type BundleHandle,
  type Ctx,
  defineTargetPlugin,
  EnvVarName,
  type ReleaseBundle,
  WEBHOOK_IDEMPOTENCY_HEADER,
  WEBHOOK_SIGNATURE_HEADER,
  type WebhookImage,
  type WebhookPayload,
} from "@justshipped/sdk";
import { z } from "zod";
import { signBody } from "./sign";

export { signBody } from "./sign";

function isPlainHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where the body may go: `https`, or plain `http` only to this machine. The body holds the
 * whole release, internal changes too, and the signature does not hide it on the wire.
 */
function isHookUrl(value: string): boolean {
  if (!isPlainHttpUrl(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" || LOOPBACK.has(url.hostname);
}
const HOOK_URL_RULE = "Expected an https URL (or http to localhost) with no credentials in it";

const WebhookSettings = z
  .object({
    /** Where to POST. Use `url_env` instead when the URL itself is a secret. */
    url: z.string().refine(isHookUrl, HOOK_URL_RULE).optional(),
    /** Name of the env var holding the URL. */
    url_env: EnvVarName.optional(),
    /** Name of the env var holding the signing secret. With none, the request is unsigned. */
    secret_env: EnvVarName.optional(),
    /**
     * How images travel: left out, as URLs (under `image_base_url`, else where
     * `outputs.images.public` gives them an address), or inline as base64.
     */
    images: z.enum(["none", "url", "base64"]).default("none"),
    /** Where the bundle's images are served from; each URL is this plus the bundle path. */
    image_base_url: z
      .string()
      .refine(isPlainHttpUrl, "Expected an http(s) URL with no credentials in it")
      .optional(),
  })
  .refine((s) => (s.url === undefined) !== (s.url_env === undefined), {
    message: "Set exactly one of url and url_env",
    path: ["url"],
  });
type Settings = z.infer<typeof WebhookSettings>;

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/**
 * Posts `release.json` and the bundle's text outputs as one JSON body, signed over the exact
 * bytes sent. The contract is `WebhookPayload` in the SDK.
 */
export const webhookTarget = defineTargetPlugin({
  id: "webhook",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "url", channels: [] },
  settings: WebhookSettings,
  async plan(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const url = endpoint(ctx, settings);
    return {
      summary: `POST the bundle to ${url.origin}`,
      actions: [
        `send release.json and ${textPaths(bundle).length} text file(s)`,
        `images: ${settings.images} (${bundle.outputs.images.length})`,
        ...addressNotes(settings, handle, bundle.outputs.images),
        settings.secret_env === undefined
          ? "unsigned (no secret_env)"
          : `signed with the secret in ${settings.secret_env}`,
      ],
    };
  },
  async publish(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const url = endpoint(ctx, settings);
    let secret: string | undefined;
    if (settings.secret_env !== undefined) {
      secret = ctx.env(settings.secret_env) || undefined;
      if (secret === undefined) {
        throw new Error(
          `Signing the webhook needs a secret: set the ${settings.secret_env} environment variable.`,
        );
      }
    }

    const idempotencyKey = `justshipped-${encodeURIComponent(bundle.app)}-${encodeURIComponent(bundle.version)}`;
    const files: WebhookPayload["files"] = [];
    for (const path of textPaths(bundle)) {
      files.push({
        path,
        text: new TextDecoder().decode(await readInsideBundle(handle.dir, path)),
      });
    }
    const images: WebhookImage[] = [];
    for (const note of addressNotes(settings, handle, bundle.outputs.images)) {
      ctx.logger.warn(`webhook: ${note}`);
    }
    if (settings.images !== "none") {
      for (const image of bundle.outputs.images) {
        const entry: WebhookImage = { path: image.path, kind: image.kind };
        if (image.itemId !== undefined) entry.itemId = image.itemId;
        if (settings.images === "url") {
          const found = addressOf(settings, handle, image.path);
          // An image with no public address is listed without `url`, never with a made-up one.
          if ("url" in found) entry.url = found.url;
        } else {
          entry.base64 = Buffer.from(await readInsideBundle(handle.dir, image.path)).toString(
            "base64",
          );
          entry.mediaType =
            MEDIA_TYPES[extname(image.path).toLowerCase()] ?? "application/octet-stream";
        }
        images.push(entry);
      }
    }
    const payload: WebhookPayload = {
      schemaVersion: 1,
      event: "release",
      app: bundle.app,
      version: bundle.version,
      idempotencyKey,
      release: bundle,
      files,
      images,
    };

    // Serialized once: the signature covers these bytes and no others.
    const body = new TextEncoder().encode(JSON.stringify(payload));
    const headers: Record<string, string> = {
      "content-type": "application/json",
      [WEBHOOK_IDEMPOTENCY_HEADER]: idempotencyKey,
    };
    if (secret !== undefined) headers[WEBHOOK_SIGNATURE_HEADER] = await signBody(secret, body);

    // Only the origin is ever named: the path and query of a hook URL are often the credential.
    ctx.logger.info(`webhook: POST ${body.byteLength} bytes to ${url.origin}`);
    let response: Response;
    try {
      response = await ctx.fetch(url, {
        method: "POST",
        headers,
        body,
        // A redirect would send the body to a URL nobody checked.
        redirect: "error",
        signal: ctx.signal,
      });
    } catch (error) {
      if (ctx.signal.aborted) throw error;
      // The original message may quote the full URL.
      throw new Error(`The webhook request to ${url.origin} failed`);
    }
    if (!response.ok) {
      throw new Error(`The webhook at ${url.origin} answered ${response.status}`);
    }
    return { links: [], ids: { idempotencyKey } };
  },
});

function endpoint(ctx: Ctx, settings: Settings): URL {
  if (settings.url !== undefined) return new URL(settings.url);
  const name = settings.url_env as string;
  const value = ctx.env(name);
  if (!value) throw new Error(`The webhook needs a URL: set the ${name} environment variable.`);
  if (!isHookUrl(value)) {
    throw new Error(
      `The ${name} environment variable must hold an https URL (or http to localhost) with no credentials`,
    );
  }
  return new URL(value);
}

/** The text outputs `release.json` names, in a fixed order, each once. */
function textPaths(bundle: ReleaseBundle): string[] {
  const o = bundle.outputs;
  const paths = [
    o.changelog.path,
    o.post?.path,
    ...o.social.map((post) => post.path),
    o.store?.appStore?.path,
    o.store?.play?.path,
    o.feed?.json?.path,
    o.feed?.rss?.path,
    o.email?.path,
    // The support memo is never here: a target is handed the bundle without `internal/`.
    // Nor is the Slack and Discord copy (`outputs.chat`) or the launch copy (`outputs.launch`):
    // a person pastes it by hand, and no target sends it anywhere.
    o.versions?.developer?.path,
  ].filter((path): path is string => path !== undefined);
  return [...new Set(paths)];
}

function addressOf(settings: Settings, handle: BundleHandle, path: string) {
  return resolvePublicImage({
    explicitBase: settings.image_base_url,
    images: handle.images,
    path,
  });
}

/**
 * What to say about images sent by address that have none, one line per reason. `images: url`
 * with no address from anywhere is an error, as it was when the settings refused it.
 */
function addressNotes(
  settings: Settings,
  handle: BundleHandle,
  images: readonly { path: string }[],
): string[] {
  if (settings.images !== "url") return [];
  if (settings.image_base_url === undefined && handle.images === undefined) {
    throw new Error(
      `images: "url" needs image_base_url, or ${IMAGES_PUBLIC_SETTING} set to release or site`,
    );
  }
  const without = new Map<string, string[]>();
  for (const image of images) {
    const found = addressOf(settings, handle, image.path);
    if ("missing" in found && !found.planned) {
      without.set(found.missing, [...(without.get(found.missing) ?? []), image.path]);
    }
  }
  return [...without].map(
    ([why, paths]) =>
      `${paths.length} image(s) are sent without a url (${paths.join(", ")}). ${why}`,
  );
}
