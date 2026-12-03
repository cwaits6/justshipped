// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { bundleFolderName, readBundle, safeJoin, zipBundle } from "@justshipped/core";
import { mergeReleaseBody, renderReleaseBody } from "@justshipped/core/release-body";
import { type Ctx, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import {
  deleteAsset,
  type GitHubClient,
  getReleaseByTag,
  listAssets,
  updateReleaseBody,
  uploadAsset,
} from "./api";

const GitHubReleaseSettings = z.object({
  /** `owner/name`. */
  repo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name")
    // `.` and `..` would be resolved away in the request path.
    .refine((repo) => repo.split("/").every((part) => !/^\.+$/.test(part)), "Expected owner/name"),
  /** Name of the env var holding a token that can write releases. */
  token_env: z.string().min(1).default("GITHUB_TOKEN"),
  /** API root; a GitHub Enterprise server uses `https://<host>/api/v3`. */
  api_url: z
    .url()
    .refine((value) => {
      // A refinement runs even when the value is not a URL at all.
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      // The token is sent here, and uploads must be https too. A bare `?` or `#` parses as no
      // query or fragment, yet would swallow the API path appended to the address, so the
      // characters themselves are refused.
      return url.protocol === "https:" && !/[?#]/.test(value) && !url.username && !url.password;
    }, "Expected an https API root with no query, fragment, or credentials")
    .default("https://api.github.com"),
  /** The release's tag. The caller passes the real one; the default is `v<version>`. */
  tag: z.string().min(1).optional(),
  attach_zip: z.boolean().default(true),
  /** `merge` keeps a release tool's notes; `replace` writes only ours. */
  mode: z.enum(["replace", "merge"]).default("merge"),
  /** `outputs.credits.release_body`, passed by the caller. */
  credits: z.boolean().default(true),
  /** `rules.internal_authors`, passed by the caller. */
  internal_authors: z.array(z.string()).default([]),
});
type Settings = z.infer<typeof GitHubReleaseSettings>;

/**
 * Writes the Release body and attaches the bundle zip. It only ever updates a release that
 * already exists: creating and publishing releases is the owner's.
 */
export const githubReleaseTarget = defineTargetPlugin({
  id: "github-release",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "upload", channels: [] },
  settings: GitHubReleaseSettings,
  async plan(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const client = clientFor(ctx, settings);
    const tag = settings.tag ?? `v${bundle.version}`;
    const release = await getReleaseByTag(ctx, client, tag);
    const actions = [`update the Release body (${settings.mode})`];
    if (settings.attach_zip) {
      const name = assetName(bundle);
      const assets = await listAssets(ctx, client, release.id);
      const exists = assets.some((asset) => asset.name === name);
      actions.push(exists ? `replace ${name}` : `upload ${name} (new)`);
    }
    return { summary: `Update the release ${settings.repo} ${tag}`, actions };
  },
  async publish(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const client = clientFor(ctx, settings);
    if (client.token === undefined) {
      throw new Error(
        `Writing a release needs a token: set the ${settings.token_env} environment variable.`,
      );
    }
    const path = bundle.outputs.changelog.path;
    const ours = renderReleaseBody(
      bundle,
      { [path]: await readChangelog(handle.dir, path) },
      { credits: settings.credits, internalAuthors: settings.internal_authors },
    );
    // Built before any write, so a bundle that can't be zipped changes nothing.
    const zip = settings.attach_zip ? await zipBundle(handle.dir) : undefined;

    const tag = settings.tag ?? `v${bundle.version}`;
    const release = await getReleaseByTag(ctx, client, tag);
    const updated = await updateReleaseBody(
      ctx,
      client,
      release.id,
      mergeReleaseBody(release.body, ours, settings.mode),
    );
    const ids: Record<string, string> = { release: String(release.id) };
    if (zip !== undefined) {
      const name = assetName(bundle);
      const assets = await listAssets(ctx, client, release.id);
      for (const asset of assets.filter((asset) => asset.name === name)) {
        await deleteAsset(ctx, client, asset.id);
      }
      ids.asset = String((await uploadAsset(ctx, client, release, name, zip)).id);
    }
    return { links: [{ label: "Release", url: updated.html_url }], ids };
  },
});

function clientFor(ctx: Ctx, settings: Settings): GitHubClient {
  const [owner = "", repo = ""] = settings.repo.split("/");
  return {
    apiUrl: settings.api_url.replace(/\/+$/, ""),
    owner,
    repo,
    token: ctx.env(settings.token_env) || undefined,
    tokenEnv: settings.token_env,
  };
}

/**
 * `<app>-<version>-bundle.zip`, kept to characters GitHub stores unchanged, so the name
 * looked for on a re-run is the name uploaded.
 */
function assetName(bundle: ReleaseBundle): string {
  const part = (text: string) => bundleFolderName(text).replace(/[^A-Za-z0-9._-]/g, "-");
  return `${part(bundle.app)}-${part(bundle.version)}-bundle.zip`;
}

/** The path comes from `release.json`; a symlink on it could put an outside file in a public body. */
async function readChangelog(dir: string, rel: string): Promise<string> {
  const path = safeJoin(dir, rel);
  const real = await realpath(path);
  if (relative(resolve(dir), path) !== relative(await realpath(dir), real)) {
    throw new Error("Refusing the bundle's changelog: it passes through a symlink");
  }
  return readFile(real, "utf8");
}
