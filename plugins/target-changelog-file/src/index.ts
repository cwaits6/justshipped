// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { insideBundle, readBundle } from "@justshipped/core";
import {
  checkPullRequest,
  hostLabel,
  PullRequestConnection,
  PullRequestExisting,
  PullRequestTitle,
  renderBody,
  repoPath,
  safeVersion,
  sendPullRequest,
} from "@justshipped/plugin-target-pull-request";
import { type BundleHandle, defineTargetPlugin, type ReleaseBundle } from "@justshipped/sdk";
import { z } from "zod";
import { fileHead, hasEntry, mergeEntry, oneLine, renderEntry } from "./entry";
import { escapeMdx } from "./mdx";
import { confinedFile, readNoFollow, writeNoFollow } from "./paths";

export { fileHead, markers, mergeEntry, renderEntry } from "./entry";
export { escapeMdx } from "./mdx";

const OneLine = z
  .string()
  .min(1)
  .max(300)
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused
  .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), { message: "must be one line" });

const ChangelogFileSettings = z.object({
  /**
   * The changelog file. Without `pull_request`, a path in the working tree, relative to the
   * working directory, that must stay in the repository and outside the bundle. With it, a path
   * in the pull request's repository.
   */
  path: z.string().min(1),
  /** `md` writes the entry as it is; `mdx` escapes it so nothing in it runs in a docs build. */
  format: z.enum(["md", "mdx"]).default("md"),
  /** Where a version's first entry goes: before the other entries (`top`) or after them (`bottom`). */
  position: z.enum(["top", "bottom"]).default("top"),
  /** The entry's heading line. `{version}`, `{date}` (the release's, `YYYY-MM-DD`) and `{app}` are filled in. */
  heading: OneLine.default("## {version} ({date})"),
  /**
   * Front matter written as YAML only when the file is created, never added to a file that is
   * already there. String values take the same placeholders as `heading`.
   */
  front_matter: z
    .record(
      z.string().regex(/^[A-Za-z_][\w-]*$/, "Expected a plain front matter key"),
      z.union([z.string().max(1000), z.number(), z.boolean()]),
    )
    .optional(),
  /** A line written under the front matter only when the file is created, such as `# Changelog`. */
  title: OneLine.optional(),
  /** Which of the bundle's languages to write. Defaults to its first. */
  language: z.string().min(1).optional(),
  /**
   * Send the file as a draft pull request instead of writing it to the working tree: the file
   * is read from the base branch, the entry merged in, and the result committed to `branch`,
   * with every check the `pull-request` target makes.
   */
  pull_request: PullRequestConnection.extend({
    /** Branch the file is committed to. `{version}` is the bundle's version. */
    branch: z.string().min(1).default("justshipped/changelog/{version}"),
    /** The commit message and pull request title, one line. */
    title: PullRequestTitle.optional(),
    /** The pull request description. Defaults to the changelog and the classification table. */
    body: z.string().min(1).max(60_000).optional(),
  }).optional(),
  /** What an earlier pull request run made, from `published.json`. Used only with `pull_request`. */
  existing: PullRequestExisting,
});
type Settings = z.infer<typeof ChangelogFileSettings>;

interface Entry {
  bundle: ReleaseBundle;
  /** The changelog's text in the chosen language. */
  changelog: string;
  /** The entry between its markers. */
  entry: string;
  /** What a file this target creates starts with. */
  head: string;
}

/**
 * Keeps a rolling changelog file in a docs site: each release's entry goes into one Markdown or
 * MDX file between markers, and a re-run for the same version replaces it. Writes the working
 * tree, or with `pull_request` sends the file as a draft pull request; never anything else.
 */
export const changelogFileTarget = defineTargetPlugin({
  id: "changelog-file",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "none", channels: [] },
  settings: ChangelogFileSettings,

  async plan(ctx, handle, settings) {
    const { bundle, entry, head } = await entryFor(handle, settings);
    const version = bundle.version;
    if (settings.pull_request !== undefined) {
      const pr = settings.pull_request;
      const path = repoPath(settings.path);
      // The checks publish makes before any request, so a plan never promises what it refuses.
      const { branch } = checkPullRequest(pr, branchFor(pr.branch, version));
      const into = pr.base ?? "the default branch";
      return {
        summary: `Draft pull request on ${hostLabel(pr.host)} ${pr.repo}: the ${version} entry of ${path}, ${branch} into ${into}`,
        actions: [
          `Read ${path} from ${into}, and add the ${version} entry (${settings.position}) or replace the one there`,
          `Commit ${path} to ${branch}, creating it from ${into} if it is missing; an existing branch is used only when it still points at the commit this target recorded`,
          "Open a draft pull request, or update the description of the draft it opened earlier",
        ],
      };
    }
    const file = await confinedFile(ctx, handle, settings.path, "path");
    const existing = await readNoFollow(file);
    // Merged and thrown away, so a file publish would refuse is refused here too.
    mergeEntry(existing, entry, version, {
      format: settings.format,
      position: settings.position,
      head,
    });
    const action =
      existing === undefined
        ? `Create ${file} with the ${version} entry`
        : `${hasEntry(existing, version, settings.format) ? "Replace" : `Add (${settings.position})`} the ${version} entry in ${file}`;
    return { summary: `Write the ${version} changelog entry to ${file}`, actions: [action] };
  },

  async publish(ctx, handle, settings) {
    const made = await entryFor(handle, settings);
    const { bundle, entry, head } = made;
    const merge = (existing: string | undefined) =>
      mergeEntry(existing, entry, bundle.version, {
        format: settings.format,
        position: settings.position,
        head,
      });
    if (settings.pull_request !== undefined) {
      const pr = settings.pull_request;
      const path = repoPath(settings.path);
      const name = oneLine(`${bundle.app} ${bundle.version}`);
      return sendPullRequest(
        ctx,
        { ...pr, existing: settings.existing },
        {
          bundle,
          branch: branchFor(pr.branch, bundle.version),
          title: pr.title ?? `docs: changelog entry for ${name}`.slice(0, 200),
          body: pr.body ?? renderBody(bundle, made.changelog),
          files: async (read) => {
            const bytes = await read(path);
            const existing = bytes === undefined ? undefined : new TextDecoder().decode(bytes);
            return [{ path, bytes: new TextEncoder().encode(merge(existing)) }];
          },
        },
      );
    }
    const file = await confinedFile(ctx, handle, settings.path, "path");
    const existing = await readNoFollow(file);
    // Refused if another publish wrote the file since it was read, rather than drop its entry.
    await writeNoFollow(file, merge(existing), { text: existing });
    ctx.logger.info(`changelog-file: wrote the ${bundle.version} entry to ${file}`);
    return { links: [], ids: { path: file } };
  },
});

/** The pull request's branch, `{version}` filled in with the version as a branch may hold it. */
function branchFor(template: string, version: string): string {
  return template.replaceAll("{version}", () => safeVersion(version));
}

/** The bundle, its changelog in the chosen language, and the entry made from it. */
async function entryFor(handle: BundleHandle, settings: Settings): Promise<Entry> {
  const bundle = await readBundle(handle.dir);
  const language = settings.language ?? bundle.languages[0];
  let path = bundle.outputs.changelog.path;
  if (language !== undefined && language !== bundle.languages[0]) {
    const translation = Object.hasOwn(bundle.translations ?? {}, language)
      ? bundle.translations?.[language]
      : undefined;
    if (translation === undefined) {
      throw new Error(
        `The bundle has no ${JSON.stringify(language)} translation; it has ${bundle.languages.join(", ")}`,
      );
    }
    path = translation.outputs.changelog.path;
  }
  const changelog = await readFile(await insideBundle(handle.dir, path), "utf8");
  const values: Readonly<Record<string, string>> = {
    version: oneLine(bundle.version),
    date: bundle.generatedAt.slice(0, 10),
    app: oneLine(bundle.app),
  };
  // One pass, each value inserted as it is: a `$&` or a `{date}` in the app's name stays text.
  const fill = (template: string) =>
    template.replace(/\{(version|date|app)\}/g, (_match, name: string) => values[name] as string);
  const entry = renderEntry({
    version: bundle.version,
    heading: fill(settings.heading),
    body: changelog,
    format: settings.format,
  });
  const frontMatter = Object.fromEntries(
    Object.entries(settings.front_matter ?? {}).map(([key, value]) => [
      key,
      typeof value === "string" ? fill(value) : value,
    ]),
  );
  const title = settings.title === undefined ? undefined : oneLine(fill(settings.title));
  const head = fileHead({
    frontMatter,
    title: title === undefined || settings.format === "md" ? title : escapeMdx(title),
  });
  return { bundle, changelog, entry, head };
}
