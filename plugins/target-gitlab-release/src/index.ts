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
  assertTagName,
  createLink,
  deleteLink,
  type GitLabClient,
  getReleaseByTag,
  isPublicProject,
  type Link,
  type LinkInput,
  listLinks,
  type Release,
  updateDescription,
  updateLink,
  uploadPackageFile,
} from "./api";

/** The generic package every bundle zip is stored under, one package version per release. */
const PACKAGE_NAME = "justshipped-bundle";

const GitLabReleaseSettings = z.object({
  /** Project path with its groups (`example/pebble`), or the numeric project id. */
  project: z
    .string()
    .regex(
      /^(?:\d+|[\w.-]+(?:\/[\w.-]+)+)$/,
      "Expected a project path such as group/name, or an id",
    )
    // `.` and `..` would be resolved away in the request path.
    .refine((project) => project.split("/").every((part) => !/^\.+$/.test(part)), {
      message: "Expected a project path such as group/name, or an id",
    }),
  /** Where GitLab is served; a self-managed install uses its own address. */
  host: z
    .url()
    .refine((value) => {
      // A refinement runs even when the value is not a URL at all.
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      // The token and the zip are sent here. A bare `?` or `#` parses as no query or fragment,
      // yet would swallow the API path appended to the address, so the characters are refused.
      return url.protocol === "https:" && !/[?#]/.test(value) && !url.username && !url.password;
    }, "Expected an https address with no query, fragment, or credentials")
    .default("https://gitlab.com"),
  /** Name of the env var holding a token that can write releases and packages. */
  token_env: z.string().min(1).default("GITLAB_TOKEN"),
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
      "outputs.credits.maintainers_only: skip leaves the credits line out when everyone it would thank is a known owner or maintainer.",
    ),
  image_assets: z
    .boolean()
    .default(false)
    .describe(
      "Upload the release's social, blog and newsletter images as assets of the Release, so targets that take an image only by address can link them. Turned on by outputs.images.public: release.",
    ),
});
type Settings = z.infer<typeof GitLabReleaseSettings>;

/**
 * Writes the Release description and attaches the bundle zip as a release link. It only ever
 * updates a release that already exists: creating and publishing releases is the owner's.
 */
export const gitlabReleaseTarget = defineTargetPlugin({
  id: "gitlab-release",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "upload", channels: [] },
  settings: GitLabReleaseSettings,
  async plan(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const client = clientFor(ctx, settings);
    const tag = tagFor(bundle, settings);
    await getReleaseByTag(ctx, client, tag);
    const actions = [`update the Release description (${settings.mode})`];
    const links =
      settings.attach_zip || settings.image_assets ? await listLinks(ctx, client, tag) : [];
    if (settings.attach_zip) {
      const { name } = zipFile(bundle);
      const exists = links.some((link) => link.name === name);
      actions.push(exists ? `replace ${name}` : `upload ${name} (new)`);
    }
    if (settings.image_assets) {
      // The cap is the one the upload keeps to.
      const assets = imageAssets(publicImagePaths(bundle)).assets.slice(0, MAX_PUBLIC_IMAGES);
      const replaced = assets.filter((asset) =>
        links.some((link) => link.name === asset.name),
      ).length;
      actions.push(
        assets.length === 0
          ? "no images to upload as assets"
          : `upload ${assets.length} image asset(s) (${assets.length - replaced} new, ${replaced} replaced)`,
      );
    }
    return { summary: `Update the release ${settings.project} ${tag}`, actions };
  },
  async publish(ctx, handle, settings) {
    const bundle = await readBundle(handle.dir);
    const client = clientFor(ctx, settings);
    if (client.token === undefined) {
      throw new Error(
        `Writing a release needs a token: set the ${settings.token_env} environment variable.`,
      );
    }
    const tag = tagFor(bundle, settings);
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
    const file = zipFile(bundle);
    const pictures = settings.image_assets
      ? await readReleaseImages(handle.dir, bundle, (message) => ctx.logger.warn(message))
      : undefined;

    const release = await getReleaseByTag(ctx, client, tag);
    const updated = await updateDescription(
      ctx,
      client,
      tag,
      mergeReleaseBody(release.description, ours, settings.mode, {
        layout: settings.merge_layout,
        developerNotesTitle: settings.developer_notes_title,
      }),
    );
    const ids: Record<string, string> = { release: tag };
    // Read once, after the first upload: a refused upload then changes no link.
    let listed: Promise<Link[]> | undefined;
    const existingLinks = () => {
      listed ??= listLinks(ctx, client, tag);
      return listed;
    };
    // One link per name: the first of a name is updated in place, any other removed.
    const saveLink = async (link: LinkInput) => {
      const [first, ...extra] = (await existingLinks()).filter(
        (existing) => existing.name === link.name,
      );
      for (const duplicate of extra) await deleteLink(ctx, client, tag, duplicate.id);
      return first === undefined
        ? createLink(ctx, client, tag, link)
        : updateLink(ctx, client, tag, first.id, link);
    };
    if (zip !== undefined) {
      const url = await uploadPackageFile(ctx, client, file, zip);
      ids.link = String((await saveLink({ name: file.name, url })).id);
    }
    let images: UploadedImages | undefined;
    if (pictures !== undefined) {
      const urls: Record<string, string> = {};
      for (const picture of pictures) {
        // The same package file address on every run, so a re-run replaces the picture.
        const url = await uploadPackageFile(
          ctx,
          client,
          { ...file, name: picture.name },
          picture.bytes,
          picture.type,
        );
        await saveLink({ name: picture.name, url, type: "image" });
        urls[picture.path] = url;
      }
      if (pictures.length === 0) images = { urls: {} };
      else {
        const open = await isPublicProject(ctx, client);
        images =
          open === true
            ? { urls }
            : { urls: {}, unavailable: open === false ? "private" : "unknown" };
      }
    }
    return {
      links: [{ label: "Release", url: pageUrl(updated, settings, tag) }],
      ids,
      ...(images === undefined ? {} : { images }),
    };
  },
});

function clientFor(ctx: Ctx, settings: Settings): GitLabClient {
  return {
    apiUrl: `${hostRoot(settings)}/api/v4`,
    project: settings.project,
    token: ctx.env(settings.token_env) || undefined,
    tokenEnv: settings.token_env,
  };
}

function hostRoot(settings: Settings): string {
  return settings.host.replace(/\/+$/, "");
}

function tagFor(bundle: ReleaseBundle, settings: Settings): string {
  const tag = settings.tag ?? `v${bundle.version}`;
  assertTagName(tag);
  return tag;
}

/**
 * `<app>-<version>-bundle.zip` under package version `<version>`, kept to characters the
 * package registry accepts, so the name looked for on a re-run is the name uploaded.
 */
function zipFile(bundle: ReleaseBundle): { packageName: string; version: string; name: string } {
  const part = (text: string) =>
    bundleFolderName(text)
      .replace(/[^A-Za-z0-9._-]/g, "-")
      .replace(/\.{2,}/g, ".");
  const version = part(bundle.version);
  return {
    packageName: PACKAGE_NAME,
    version,
    name: `${part(bundle.app)}-${version}-bundle.zip`,
  };
}

/** The release's page: the address GitLab reports when it is on the configured host. */
function pageUrl(release: Release, settings: Settings, tag: string): string {
  const reported = release._links?.self;
  const root = hostRoot(settings);
  if (typeof reported === "string" && URL.canParse(reported)) {
    if (new URL(reported).origin === new URL(root).origin) return reported;
  }
  return `${root}/${settings.project}/-/releases/${encodeURIComponent(tag)}`;
}

/** The path comes from `release.json`; a symlink on it could put an outside file in a public body. */
async function readChangelog(dir: string, rel: string): Promise<string> {
  return readFile(await insideBundle(dir, rel), "utf8");
}
