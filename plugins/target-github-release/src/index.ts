// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { bundleFolderName, insideBundle, readBundle, zipBundle } from "@justshipped/core";
import {
  imageAssets,
  MAX_PUBLIC_IMAGES,
  publicImagePaths,
  readReleaseImages,
} from "@justshipped/core/public-images";
import {
  DEFAULT_DEVELOPER_NOTES_TITLE,
  MERGE_LAYOUTS,
  mergeReleaseBody,
  renderReleaseBody,
} from "@justshipped/core/release-body";
import {
  type Ctx,
  defineTargetPlugin,
  type ReleaseBundle,
  type UploadedImages,
} from "@justshipped/sdk";
import { z } from "zod";
import {
  type Asset,
  createDraftRelease,
  deleteAsset,
  findDraftByTag,
  findReleaseById,
  findReleaseByTag,
  type GitHubClient,
  isPublicRepository,
  listAssets,
  missingRelease,
  type Release,
  renameAsset,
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
  merge_layout: z
    .enum(MERGE_LAYOUTS)
    .default("append")
    .describe(
      "How merge mode lays out a body that holds a release tool's notes: append (default) puts ours after them, collapse folds them into a closed <details> block above ours, public_first puts ours first and them after.",
    ),
  developer_notes_title: z
    .string()
    .min(1)
    .max(200)
    .default(DEFAULT_DEVELOPER_NOTES_TITLE)
    .describe("The title of the collapsed block of the collapse merge layout."),
  credits_maintainers_only: z
    .enum(["skip", "always"])
    .default("skip")
    .describe(
      "outputs.credits.maintainers_only, passed by the caller: skip leaves the credits line out when everyone it would thank is a known owner or maintainer.",
    ),
  create_draft_release: z
    .boolean()
    .default(false)
    .describe(
      "Create a draft release when the tag has none. A draft only: never a published release, never a tag.",
    ),
  image_assets: z
    .boolean()
    .default(false)
    .describe(
      "Upload the release's social, blog and newsletter images as assets of the Release, so targets that take an image only by address can link them. Turned on by outputs.images.public: release.",
    ),
  /** `release`: the id of the release an earlier run wrote to, looked up when the tag has none. */
  existing: z.record(z.string(), z.string()).default({}),
});
type Settings = z.infer<typeof GitHubReleaseSettings>;

/**
 * Writes the Release body and attaches the bundle zip. It updates a release that already
 * exists; with `create_draft_release` it makes a draft when the tag has none. Publishing a
 * release and making a tag stay the owner's.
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
    const release = await findRelease(ctx, client, tag, settings);
    if (release === undefined) {
      if (client.token === undefined) {
        // A draft is listed only to a token that may write, which `publish` has and this may not.
        ctx.logger.warn(
          `${settings.token_env} is not set, so a draft release for ${tag} cannot be seen: publish may find and update one.`,
        );
      }
      if (!settings.create_draft_release) throw missingRelease(client, tag);
      const actions = ["create a draft Release (new)", `write the Release body (${settings.mode})`];
      if (settings.attach_zip) actions.push(`upload ${assetName(bundle)} (new)`);
      if (settings.image_assets) actions.push(...imageActions(bundle, [], true));
      return { summary: `Create a draft release ${settings.repo} ${tag}`, actions };
    }
    const actions = [`update the Release body (${settings.mode})`];
    const assets =
      settings.attach_zip || settings.image_assets ? await listAssets(ctx, client, release.id) : [];
    if (settings.attach_zip) {
      const name = assetName(bundle);
      const exists = assets.some((asset) => asset.name === name);
      actions.push(exists ? `replace ${name}` : `upload ${name} (new)`);
    }
    if (settings.image_assets) {
      actions.push(
        ...imageActions(
          bundle,
          assets.map((asset) => asset.name),
          release.draft === true,
        ),
      );
    }
    const what = release.draft === true ? "draft release" : "release";
    return { summary: `Update the ${what} ${settings.repo} ${tag}`, actions };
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
      {
        credits: settings.credits,
        internalAuthors: settings.internal_authors,
        maintainersOnly: settings.credits_maintainers_only,
      },
    );
    // Built before any write, so a bundle that can't be zipped changes nothing.
    const zip = settings.attach_zip ? await zipBundle(handle.dir) : undefined;
    const pictures = settings.image_assets
      ? await readReleaseImages(handle.dir, bundle, (message) => ctx.logger.warn(message))
      : undefined;

    const tag = settings.tag ?? `v${bundle.version}`;
    let release = await findRelease(ctx, client, tag, settings);
    if (release === undefined) {
      if (!settings.create_draft_release) throw missingRelease(client, tag);
      release = await createDraftRelease(ctx, client, tag);
    }
    const updated = await updateReleaseBody(
      ctx,
      client,
      release.id,
      mergeReleaseBody(release.body, ours, settings.mode, {
        layout: settings.merge_layout,
        developerNotesTitle: settings.developer_notes_title,
      }),
    );
    const ids: Record<string, string> = { release: String(release.id) };
    const assets =
      zip !== undefined || pictures !== undefined ? await listAssets(ctx, client, release.id) : [];
    if (zip !== undefined) {
      const saved = await replaceAsset(ctx, client, release, assets, assetName(bundle), zip);
      ids.asset = String(saved.id);
    }
    let images: UploadedImages | undefined;
    if (pictures !== undefined) {
      const urls: Record<string, string> = {};
      for (const picture of pictures) {
        const saved = await replaceAsset(
          ctx,
          client,
          release,
          assets,
          picture.name,
          picture.bytes,
          picture.type,
        );
        if (typeof saved.browser_download_url === "string") {
          urls[picture.path] = saved.browser_download_url;
        }
      }
      // A draft's assets answer only to a login, and their address changes when the draft is
      // published, so none is handed on.
      if (updated.draft === true) images = { urls: {}, unavailable: "draft" };
      else if (pictures.length === 0) images = { urls: {} };
      else {
        const open = await isPublicRepository(ctx, client);
        images =
          open === true
            ? { urls }
            : { urls: {}, unavailable: open === false ? "private" : "unknown" };
      }
    }
    const label = updated.draft === true ? "Draft Release" : "Release";
    return {
      links: [{ label, url: updated.html_url }],
      ids,
      ...(images === undefined ? {} : { images }),
    };
  },
});

/**
 * The release to write to, or `undefined` when the tag has none: the one the forge names for the
 * tag, else the one an earlier run recorded (a draft is not found by tag), else a draft with
 * the tag in the release list. Reads only. With `create_draft_release` off, a draft that cannot
 * be looked for is no release, so the answer names the command; with it on, a failed look is an
 * error, since creating then could make a second draft.
 */
async function findRelease(
  ctx: Ctx,
  client: GitHubClient,
  tag: string,
  settings: Settings,
): Promise<Release | undefined> {
  const byTag = await findReleaseByTag(ctx, client, tag);
  if (byTag !== undefined) return byTag;
  const draft = async () => {
    const recorded = settings.existing.release;
    if (recorded !== undefined) {
      const earlier = await findReleaseById(ctx, client, recorded);
      if (earlier !== undefined && earlier.tag_name === tag) return earlier;
    }
    return findDraftByTag(ctx, client, tag);
  };
  if (settings.create_draft_release) return draft();
  return draft().catch((error: unknown) => {
    if (ctx.signal.aborted) throw error;
    // Said, so a refused token or a server error is not read as a tag with no release.
    ctx.logger.warn(
      `Could not look for a draft release: ${error instanceof Error ? error.message : "unknown error"}`,
    );
    return undefined;
  });
}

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

/** The name a replacement is uploaded under until the asset it replaces is gone. */
function uploadName(name: string): string {
  return `justshipped-upload-${name}`;
}

/**
 * Puts `bytes` on the release as `name`. With no asset of the name yet, it uploads under the
 * name. Otherwise it uploads under a temporary name first, and only once that upload has
 * succeeded deletes the earlier asset and renames the new one: GitHub refuses a second asset
 * of a name, and a failed upload must not take down an address an earlier run handed on.
 * A temporary asset an earlier run left behind is removed, so a re-run repairs a failed
 * rename.
 */
async function replaceAsset(
  ctx: Ctx,
  client: GitHubClient,
  release: Release,
  assets: readonly Asset[],
  name: string,
  bytes: Uint8Array,
  type?: string,
): Promise<Asset> {
  const temporary = uploadName(name);
  const earlier = assets.filter((asset) => asset.name === name);
  const leftover = assets.filter((asset) => asset.name === temporary);
  if (earlier.length === 0) {
    const saved = await uploadAsset(ctx, client, release, name, bytes, type);
    for (const asset of leftover) await deleteAsset(ctx, client, asset.id);
    return saved;
  }
  for (const asset of leftover) await deleteAsset(ctx, client, asset.id);
  const uploaded = await uploadAsset(ctx, client, release, temporary, bytes, type);
  for (const asset of earlier) await deleteAsset(ctx, client, asset.id);
  try {
    return await renameAsset(ctx, client, uploaded.id, name);
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    const reason = error instanceof Error ? error.message : "unknown error";
    throw new Error(
      `The new ${name} was uploaded as ${temporary} and the earlier ${name} removed, but renaming it failed: ${reason} Run publish again: it replaces ${temporary} and uploads ${name}.`,
    );
  }
}

/**
 * `<app>-<version>-bundle.zip`, kept to characters GitHub stores unchanged, so the name
 * looked for on a re-run is the name uploaded.
 */
function assetName(bundle: ReleaseBundle): string {
  const part = (text: string) => bundleFolderName(text).replace(/[^A-Za-z0-9._-]/g, "-");
  return `${part(bundle.app)}-${part(bundle.version)}-bundle.zip`;
}

/** What a plan says about the image assets: how many are new, how many replace one of the name. */
function imageActions(
  bundle: ReleaseBundle,
  existing: readonly string[],
  draft: boolean,
): string[] {
  // The cap is the one the upload keeps to.
  const assets = imageAssets(publicImagePaths(bundle)).assets.slice(0, MAX_PUBLIC_IMAGES);
  if (assets.length === 0) return ["no images to upload as assets"];
  const replaced = assets.filter((asset) => existing.includes(asset.name)).length;
  const actions = [
    `upload ${assets.length} image asset(s) (${assets.length - replaced} new, ${replaced} replaced)`,
  ];
  if (draft) {
    actions.push(
      "the Release is a draft, so its image assets have no public address until it is published",
    );
  }
  return actions;
}

/** The path comes from `release.json`; a symlink on it could put an outside file in a public body. */
async function readChangelog(dir: string, rel: string): Promise<string> {
  return readFile(await insideBundle(dir, rel), "utf8");
}
