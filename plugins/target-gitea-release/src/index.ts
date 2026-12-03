// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { bundleFolderName, readBundle, safeJoin, zipBundle } from "@justshipped/core";
import { mergeReleaseBody, renderReleaseBody } from "@justshipped/core/release-body";
import { type Ctx, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import {
  deleteAsset,
  type GiteaClient,
  getReleaseByTag,
  listAssets,
  updateReleaseBody,
  uploadAsset,
} from "./api";

const GiteaReleaseSettings = z.object({
  /** `owner/name`. */
  repo: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/name")
    // `.` and `..` would be resolved away in the request path.
    .refine((repo) => repo.split("/").every((part) => !/^\.+$/.test(part)), "Expected owner/name"),
  /**
   * Address of the Gitea or Forgejo instance, such as `https://codeberg.org`. An instance served
   * under a subpath keeps its path. The API is used at `<host>/api/v1`.
   */
  host: z.url().refine((value) => {
    // A refinement runs even when the value is not a URL at all.
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    // The token is sent here. A bare `?` or `#` parses as no query or fragment, yet would
    // swallow the API path appended to the address, so the characters themselves are refused.
    return (
      url.protocol === "https:" && !/[?#]/.test(value) && url.username === "" && url.password === ""
    );
  }, "Expected an https address with no query, fragment, or credentials"),
  /** Name of the env var holding a token that can write releases. */
  token_env: z.string().min(1).default("GITEA_TOKEN"),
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
type Settings = z.infer<typeof GiteaReleaseSettings>;

/**
 * Writes the Release body and attaches the bundle zip. It only ever updates a release that
 * already exists: creating and publishing releases is the owner's.
 */
export const giteaReleaseTarget = defineTargetPlugin({
  id: "gitea-release",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "upload", channels: [] },
  settings: GiteaReleaseSettings,
  async plan(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const client = clientFor(ctx, settings);
    const tag = settings.tag ?? `v${bundle.version}`;
    const release = await getReleaseByTag(ctx, client, tag);
    const actions = [`update the Release body (${settings.mode})`];
    if (settings.attach_zip) {
      const name = assetName(bundle);
      const assets = await listAssets(ctx, client, release);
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
      const previous = (await listAssets(ctx, client, release)).filter(
        (asset) => asset.name === name,
      );
      // Uploaded first: the server accepts a second attachment of a name, and a refused upload
      // then leaves the download that was there.
      ids.asset = String((await uploadAsset(ctx, client, release.id, name, zip)).id);
      for (const asset of previous) await deleteAsset(ctx, client, release.id, asset.id);
    }
    return { links: [{ label: "Release", url: updated.html_url }], ids };
  },
});

function clientFor(ctx: Ctx, settings: Settings): GiteaClient {
  const [owner = "", repo = ""] = settings.repo.split("/");
  return {
    apiUrl: `${settings.host.replace(/\/+$/, "")}/api/v1`,
    owner,
    repo,
    token: ctx.env(settings.token_env) || undefined,
    tokenEnv: settings.token_env,
  };
}

/**
 * `<app>-<version>-bundle.zip`, kept to characters the server stores unchanged, so the name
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
