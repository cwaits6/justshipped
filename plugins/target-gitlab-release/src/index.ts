// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { bundleFolderName, readBundle, safeJoin, zipBundle } from "@justshipped/core";
import { mergeReleaseBody, renderReleaseBody } from "@justshipped/core/release-body";
import { type Ctx, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import {
  assertTagName,
  createLink,
  deleteLink,
  type GitLabClient,
  getReleaseByTag,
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
    if (settings.attach_zip) {
      const { name } = zipFile(bundle);
      const links = await listLinks(ctx, client, tag);
      const exists = links.some((link) => link.name === name);
      actions.push(exists ? `replace ${name}` : `upload ${name} (new)`);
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
      { credits: settings.credits, internalAuthors: settings.internal_authors },
    );
    // Built before any write, so a bundle that can't be zipped changes nothing.
    const zip = settings.attach_zip ? await zipBundle(handle.dir) : undefined;
    const file = zipFile(bundle);

    const release = await getReleaseByTag(ctx, client, tag);
    const updated = await updateDescription(
      ctx,
      client,
      tag,
      mergeReleaseBody(release.description, ours, settings.mode),
    );
    const ids: Record<string, string> = { release: tag };
    if (zip !== undefined) {
      const url = await uploadPackageFile(ctx, client, file, zip);
      const link = { name: file.name, url };
      const [first, ...extra] = (await listLinks(ctx, client, tag)).filter(
        (existing) => existing.name === file.name,
      );
      for (const duplicate of extra) await deleteLink(ctx, client, tag, duplicate.id);
      const saved =
        first === undefined
          ? await createLink(ctx, client, tag, link)
          : await updateLink(ctx, client, tag, first.id, link);
      ids.link = String(saved.id);
    }
    return { links: [{ label: "Release", url: pageUrl(updated, settings, tag) }], ids };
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
  const path = safeJoin(dir, rel);
  const real = await realpath(path);
  if (relative(resolve(dir), path) !== relative(await realpath(dir), real)) {
    throw new Error("Refusing the bundle's changelog: it passes through a symlink");
  }
  return readFile(real, "utf8");
}
