// SPDX-License-Identifier: Apache-2.0
import { join } from "node:path";
import { graphemeLength, readBundle, readStoreTexts, STORE_LIMITS } from "@justshipped/core";
import {
  checkPullRequest,
  hostLabel,
  PullRequestConnection,
  PullRequestExisting,
  PullRequestTitle,
  repoPath,
  safeVersion,
  sendPullRequest,
} from "@justshipped/plugin-target-pull-request";
import { type BundleHandle, type Ctx, defineTargetPlugin, EnvVarName } from "@justshipped/sdk";
import { z } from "zod";
import { defaultLocale, listedLocale, type Store } from "./locales";
import { confinedFile, writeNoFollow } from "./paths";

export { APP_STORE_LOCALES, defaultLocale, listedLocale, PLAY_LOCALES } from "./locales";

const LocaleCode = z
  .string()
  .regex(/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/, "Expected a store locale code such as en-US");

/** A path below the metadata folder: relative, with no `..` part. */
const SubPath = z
  .string()
  .min(1)
  .refine(
    (value) => {
      try {
        repoPath(value);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Expected a relative folder with no .. part" },
  );

/** The largest version code Google Play accepts. */
const MAX_VERSION_CODE = 2_100_000_000;

const FastlaneSettings = z
  .object({
    /**
     * fastlane's metadata folder. Without `pull_request`, a path in the working tree, relative
     * to the working directory, that must stay in the repository and outside the bundle. With
     * it, a path in the pull request's repository.
     */
    path: z.string().min(1).default("fastlane/metadata"),
    /** The folder under `path` that holds supply's (Google Play) metadata. */
    android_dir: SubPath.default("android"),
    /** Which stores' text to write. */
    stores: z
      .array(z.enum(["app_store", "play"]))
      .min(1)
      .default(["app_store", "play"]),
    /**
     * A bundle language → the locale code each store's folder uses. Wins over the locale the
     * bundle records (`outputs.store.locales`) and the built-in defaults.
     */
    locales: z
      .record(
        z.string().min(1),
        z.object({ app_store: LocaleCode.optional(), play: LocaleCode.optional() }),
      )
      .default({}),
    /** The Play version code the changelog file is named after. */
    version_code: z.number().int().positive().max(MAX_VERSION_CODE).optional(),
    /** The env var holding the Play version code, for a code only the build knows. */
    version_code_env: EnvVarName.optional(),
    /**
     * Send the files as a draft pull request instead of writing them to the working tree, with
     * every check the `pull-request` target makes.
     */
    pull_request: PullRequestConnection.extend({
      /** Branch the files are committed to. `{version}` is the bundle's version. */
      branch: z.string().min(1).default("justshipped/fastlane/{version}"),
      /** The commit message and pull request title, one line. */
      title: PullRequestTitle.optional(),
      /** The pull request description. */
      body: z.string().min(1).max(60_000).optional(),
    }).optional(),
    /** What an earlier pull request run made, from `published.json`. Used only with `pull_request`. */
    existing: PullRequestExisting,
  })
  .refine(
    (settings) => !(settings.version_code !== undefined && settings.version_code_env !== undefined),
    {
      message: "Set version_code or version_code_env, not both",
    },
  );
type Settings = z.infer<typeof FastlaneSettings>;

const STORE_NAMES: Record<Store, string> = { app_store: "App Store", play: "Google Play" };
const BUNDLE_KEYS = { app_store: "appStore", play: "play" } as const;

/** One file to write, relative to the metadata folder. */
interface MetadataFile {
  path: string;
  text: string;
}

interface Layout {
  files: MetadataFile[];
  /** Why something was not written, one line each. */
  notes: string[];
  /** Per store: how many files, or why none. */
  ids: Record<string, string>;
}

/**
 * Writes the bundle's App Store and Google Play text into fastlane's metadata folders, one
 * file per language under each store's own locale code: `<path>/<locale>/release_notes.txt`
 * for deliver and `<path>/<android_dir>/<locale>/changelogs/<version code>.txt` for supply.
 * Every text is checked against its store's limit before anything is written. Nothing is
 * uploaded or submitted: the team's own fastlane lane does that.
 */
export const fastlaneTarget = defineTargetPlugin({
  id: "fastlane",
  kind: "target",
  version: "0.0.0",
  capabilities: { drafts: false, approval: false, media: "none", channels: [] },
  settings: FastlaneSettings,

  async plan(ctx, handle, settings) {
    const layout = await metadataFiles(ctx, handle, settings);
    if (settings.pull_request !== undefined) {
      const pr = settings.pull_request;
      const root = repoPath(settings.path);
      const bundle = await readBundle(handle.dir);
      // The checks publish makes before any request, so a plan never promises what it refuses.
      const { branch } = checkPullRequest(pr, branchFor(pr.branch, bundle.version));
      const into = pr.base ?? "the default branch";
      if (layout.files.length === 0) {
        return {
          summary: `No pull request on ${hostLabel(pr.host)} ${pr.repo}: there is no store text to send`,
          actions: [...layout.notes],
        };
      }
      return {
        summary: `Draft pull request on ${hostLabel(pr.host)} ${pr.repo}: fastlane metadata, ${branch} into ${into}`,
        actions: [
          ...layout.notes,
          `Commit ${layout.files.length} files to ${branch}, creating it from ${into} if it is missing; an existing branch is used only when it still points at the commit this target recorded`,
          ...layout.files.map((file) => `Write ${root}/${file.path}`),
          "Open a draft pull request, or update the description of the draft it opened earlier",
        ],
      };
    }
    const { dir, targets } = await confinedTargets(ctx, handle, settings, layout);
    return {
      summary: `Write store text to fastlane's metadata in ${dir}`,
      actions: [...layout.notes, ...targets.map((target) => `Write ${target}`)],
    };
  },

  async publish(ctx, handle, settings) {
    // Every text is read and checked first, so a text over its limit writes nothing.
    const layout = await metadataFiles(ctx, handle, settings);
    for (const note of layout.notes) ctx.logger.warn(`fastlane: ${note}`);
    if (settings.pull_request !== undefined) {
      const pr = settings.pull_request;
      const root = repoPath(settings.path);
      // Every store skipped, each with its reason in the ids: there is nothing to commit.
      if (layout.files.length === 0) {
        return {
          links: [],
          ids: { ...layout.ids },
          skipped:
            "No pull request was opened or updated: every store was skipped, so there was nothing to commit.",
        };
      }
      const bundle = await readBundle(handle.dir);
      const name = `${bundle.app} ${bundle.version}`.replace(/\s+/g, " ").trim();
      const encoder = new TextEncoder();
      const result = await sendPullRequest(
        ctx,
        { ...pr, existing: settings.existing },
        {
          bundle,
          branch: branchFor(pr.branch, bundle.version),
          title: pr.title ?? `chore: store text for ${name}`.slice(0, 200),
          body:
            pr.body ??
            `Store text for ${name} in fastlane's metadata folders, written by Just Shipped.\n\n${layout.files.map((file) => `- \`${root}/${file.path}\``).join("\n")}\n\nThis is a draft. Review the files, then mark it ready. Nothing was uploaded to a store.\n`,
          files: layout.files.map((file) => ({
            path: `${root}/${file.path}`,
            bytes: encoder.encode(file.text),
          })),
        },
      );
      // A delivery the pull request checks refused says why, and is not reported as sent.
      return {
        links: result.links,
        ids: { ...layout.ids, ...result.ids },
        ...(result.skipped === undefined ? {} : { skipped: result.skipped }),
      };
    }
    const { dir, targets } = await confinedTargets(ctx, handle, settings, layout);
    for (const [index, file] of layout.files.entries()) {
      await writeNoFollow(targets[index] as string, file.text);
    }
    ctx.logger.info(`fastlane: wrote ${layout.files.length} file(s) to ${dir}`);
    return { links: [], ids: { path: dir, ...layout.ids } };
  },
});

/** The pull request's branch, `{version}` filled in with the version as a branch may hold it. */
function branchFor(template: string, version: string): string {
  return template.replaceAll("{version}", () => safeVersion(version));
}

/** The metadata folder and every file's path in it, each checked to stay in the repository. */
async function confinedTargets(
  ctx: Ctx,
  handle: BundleHandle,
  settings: Settings,
  layout: Layout,
): Promise<{ dir: string; targets: string[] }> {
  const dir = await confinedFile(ctx, handle, settings.path, "path");
  const targets: string[] = [];
  for (const file of layout.files) {
    targets.push(await confinedFile(ctx, handle, join(dir, file.path), "path"));
  }
  return { dir, targets };
}

/** The version code, or why there is none. The env var's value is never put in a message. */
function versionCode(ctx: Ctx, settings: Settings): { code?: number; missing?: string } {
  if (settings.version_code !== undefined) return { code: settings.version_code };
  const name = settings.version_code_env;
  if (name === undefined)
    return { missing: "no version code (set version_code or version_code_env)" };
  const value = ctx.env(name)?.trim();
  if (value === undefined || value === "")
    return { missing: `no version code (${name} is not set)` };
  const code = /^\d{1,10}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(code) || code < 1 || code > MAX_VERSION_CODE) {
    throw new Error(
      `${name} is not a Play version code (a whole number from 1 to ${MAX_VERSION_CODE})`,
    );
  }
  return { code };
}

/** Every file to write, each text checked against its store's limit, with notes on what is not written. */
async function metadataFiles(ctx: Ctx, handle: BundleHandle, settings: Settings): Promise<Layout> {
  const layout: Layout = { files: [], notes: [], ids: {} };
  const android = repoPath(settings.android_dir);
  for (const store of settings.stores) {
    let code: number | undefined;
    if (store === "play") {
      const found = versionCode(ctx, settings);
      if (found.code === undefined) {
        const why = found.missing as string;
        layout.notes.push(`The Google Play file is not written: ${why}`);
        layout.ids.play = `skipped: ${why}`;
        continue;
      }
      code = found.code;
    }
    const { texts } = await readStoreTexts(handle.dir, BUNDLE_KEYS[store]);
    if (texts.length === 0) {
      const why = `the bundle has no ${STORE_NAMES[store]} text (outputs.store)`;
      layout.notes.push(`No ${STORE_NAMES[store]} file is written: ${why}`);
      layout.ids[store] = `skipped: ${why}`;
      continue;
    }
    const seen = new Map<string, string>();
    let count = 0;
    for (const entry of texts) {
      const set = Object.hasOwn(settings.locales, entry.language)
        ? settings.locales[entry.language]?.[store]
        : undefined;
      const chosen = set ?? entry.locale ?? defaultLocale(store, entry.language);
      if (chosen === undefined) {
        layout.notes.push(
          `The ${entry.language} ${STORE_NAMES[store]} text is not written: no locale is known for it (set locales.${entry.language}.${store})`,
        );
        continue;
      }
      if (!LocaleCode.safeParse(chosen).success) {
        throw new Error(
          `${store}: ${JSON.stringify(chosen)} for the ${entry.language} text is not a locale code`,
        );
      }
      // fastlane refuses a folder its store does not list, and a folder named in another case is
      // the same folder on a case-insensitive disk: the store's own spelling is used and compared.
      const locale = listedLocale(store, chosen);
      if (locale === undefined) {
        throw new Error(
          `${store}: ${chosen} for the ${entry.language} text is not a locale ${STORE_NAMES[store]} lists in fastlane; set locales.${entry.language}.${store}`,
        );
      }
      const other = seen.get(locale);
      if (other !== undefined) {
        throw new Error(
          `${store}: the ${other} and ${entry.language} texts both go to ${locale}; set locales to tell them apart`,
        );
      }
      seen.set(locale, entry.language);
      if (entry.text === "")
        throw new Error(`${store}: the ${entry.language} text (${entry.path}) is empty`);
      const length = graphemeLength(entry.text);
      const limit = STORE_LIMITS[store];
      if (length > limit) {
        throw new Error(
          `${store}: the ${entry.language} text (${locale}) is ${length} characters; ${STORE_NAMES[store]} allows ${limit}`,
        );
      }
      layout.files.push({
        path:
          store === "app_store"
            ? `${locale}/release_notes.txt`
            : `${android}/${locale}/changelogs/${code}.txt`,
        text: entry.text,
      });
      count++;
    }
    layout.ids[store] = `${count} file(s)`;
  }
  return layout;
}
