// SPDX-License-Identifier: Apache-2.0
// "Is it ready?": rules that tell the owner what is missing from a release's launch before it
// ships. A check, not a writer: nothing here changes the bundle, and no model is called, so it
// runs in CI for free. The CLI's `check`, the preview comment and the studio's kit all show the
// list `checkReadiness` returns.
import { readFile } from "node:fs/promises";
import { type Config, EnvVarName, type Plugin, type ReleaseBundle } from "@justshipped/sdk";
import picomatch from "picomatch";
import { KEY_ENV, KNOWN_SECRET_ENV } from "../ai/select";
import { isInternalPath } from "../bundle/internal";
import { insideBundle } from "../bundle/links";
import { looksLikeSecret } from "../bundle/secrets";
import { acceptedClaimsPath, acceptedSet, readAccepted } from "../claims/accepted";
import { editedFileGaps, gapSentence } from "../generate/edited";
import { compareItems } from "../generate/group";
import { readRecordedImageUrls } from "../generate/published";
import { GITHUB_RELEASE_TARGET } from "../generate/ship";
import { isMisplaced, nestedSentence, nestedSettings } from "../generate/target-settings";
import { rulesWrittenFiles } from "../generate/unchanged";
import { LAUNCH_PARTS, type LaunchChannel, launchFiles, launchPartLabel } from "../outputs/launch";
import { SOCIAL_LIMITS, STORE_LIMITS } from "../outputs/limits";
import {
  IMAGES_PUBLIC_SETTING,
  type ImageAddressGap,
  imageAddressGaps,
  publicImagePaths,
} from "../outputs/public-images";
import { graphemeLength } from "../outputs/text";
import { parseThread, postsOverLimit } from "../outputs/thread";
import { openUnsure } from "../review/lists";
import { channelName, reviewPieces, reviewStatus } from "../review/reviews";
import { normalizeSentence } from "../write/claims";
import { listItems } from "../write/item-overrides";

/** Every finding's id. Fixed: scripts and CI may match on them; never rename one. */
export const FINDING_IDS = [
  "written-without-model",
  "top-item-no-screenshot",
  "top-item-no-image",
  "unchecked-claims",
  "destination-credentials",
  "destination-settings",
  "store-over-limit",
  "social-over-limit",
  "launch-over-limit",
  "docs-may-need-update",
  "prerelease-announced",
  "pieces-not-approved",
  "edited-file-missing-items",
  "approvals-not-shared",
  "edited-file-old-item-name",
  "item-rename-not-applied",
  "images-no-public-address",
  "unsure-entries",
  "social-thread-over-limit",
] as const;

export type FindingId = (typeof FINDING_IDS)[number];

/** An error stops `check --strict`; a warning is for a person to weigh. */
export type FindingSeverity = "error" | "warning";

export interface Finding {
  id: FindingId;
  severity: FindingSeverity;
  /** One plain sentence. It may quote bundle text (an item's title), so show it as text only. */
  message: string;
  /** Where to fix it: a bundle file, a config key, or a place in the pull request. */
  where: string;
}

/** What `check` knows about one configured destination (`targets[n]`) without loading it. */
export interface TargetReadiness {
  /** `targets[<n>]`. */
  where: string;
  /** The entry's `id`, else its plugin's name. */
  name: string;
  /** Variables a `*_env` setting names (its default included) that are unset or empty. Names only. */
  missing: string[];
  /** Settings problems, as `doctor` reports them. */
  issues: string[];
}

export interface ReadinessInput {
  bundle: ReleaseBundle;
  config: Config;
  /**
   * Text of the bundle's files by bundle-relative path: the social posts, the store text and
   * each file a flagged sentence is in. A file left out is not checked for its length.
   */
  files: Readonly<Record<string, string>>;
  /** Ids of the pieces a person approved whose content has not changed since. */
  approved: ReadonlySet<string>;
  targets: readonly TargetReadiness[];
  /**
   * The accepted-claims file's sentences, in their compared form: a flagged sentence among
   * them is no longer to check, even before the next `generate` records it.
   */
  accepted?: ReadonlySet<string> | undefined;
  /**
   * `check --strict`: a file a person edited that is behind the release's items is an error,
   * not a warning.
   */
  strict?: boolean | undefined;
  /**
   * Paths of the CI workflows that run `ship`, when the caller read them. Left out, nothing is
   * said about approvals reaching CI. Each path is shown as it is: give only safe names.
   */
  shipWorkflows?: readonly string[];
  /**
   * The configured targets that take images by public address only while nothing gives the
   * images one (`imageAddressGaps`). Left out, nothing is said about image addresses.
   */
  imageGaps?: readonly ImageAddressGap[];
}

const NOT_A_NAME =
  "a setting ending _env must hold the name of an environment variable, not its value";

function isEnvName(value: string): boolean {
  return EnvVarName.safeParse(value).success && !looksLikeSecret(value);
}

/** The `*_env` defaults of a plugin whose settings did not parse as a whole. */
function envDefaults(plugin: Plugin): Record<string, unknown> {
  const defaults: Record<string, unknown> = {};
  const shape = (plugin.settings as { shape?: Record<string, { safeParse(v: unknown): unknown }> })
    .shape;
  for (const [key, schema] of Object.entries(shape ?? {})) {
    if (!key.endsWith("_env")) continue;
    const parsed = schema.safeParse(undefined) as { success: boolean; data?: unknown };
    if (parsed.success && typeof parsed.data === "string") defaults[key] = parsed.data;
  }
  return defaults;
}

/** Every string under a key ending `_env` in `value`, at any depth. */
/**
 * Every variable whose value a model session removes from a message it shows: the provider
 * keys, the well-known tokens, and each one a `*_env` setting of the config names.
 */
export function secretEnvNames(config: Config): string[] {
  return [...new Set([...Object.values(KEY_ENV), ...KNOWN_SECRET_ENV, ...envSettings(config)])];
}

export function envSettings(value: unknown): string[] {
  const found: string[] = [];
  // YAML aliases can make the graph cyclic; walk each object once.
  const seen = new WeakSet<object>();
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key.endsWith("_env") && typeof child === "string") found.push(child);
      else visit(child);
    }
  };
  visit(value);
  return found;
}

/**
 * Whether each configured destination could run: its settings parse (as `doctor` checks them,
 * the GitHub Release target's `repo` being filled at run time) and every variable its `*_env`
 * settings name is set. A destination that is not first-party is not loaded, so only its own
 * `*_env` settings are looked at. Reads the environment for presence only: no value leaves.
 */
export function targetReadiness(
  config: Config,
  plugins: readonly Plugin[],
  getEnv: (name: string) => string | undefined,
): TargetReadiness[] {
  return config.targets.map((entry, index) => {
    const where = `targets[${index}]`;
    const { plugin: name, id, ...settings } = entry;
    const plugin = plugins.find(
      (candidate) => candidate.kind === "target" && candidate.id === name,
    );
    const issues: string[] = [];
    let values: unknown = settings;
    if (plugin !== undefined) {
      const parsed = plugin.settings.safeParse(settings);
      // Settings under a `settings:` key are said as `publish` and `doctor` say them, in place
      // of the schema errors the nesting causes.
      const nested = nestedSettings(plugin, settings, parsed);
      if (nested !== undefined) issues.push(`${where}: ${nestedSentence(nested)}`);
      if (parsed.success) {
        values = parsed.data;
      } else {
        for (const issue of parsed.error.issues) {
          if (isMisplaced(settings, nested, issue)) continue;
          const [key] = issue.path;
          const filled =
            name === GITHUB_RELEASE_TARGET &&
            issue.path.length === 1 &&
            key === "repo" &&
            settings.repo === undefined;
          if (!filled)
            issues.push(`${where}.${issue.path.join(".") || "(settings)"}: ${issue.message}`);
        }
        values = { ...envDefaults(plugin), ...settings };
      }
    }
    const missing: string[] = [];
    for (const value of envSettings(values)) {
      if (!isEnvName(value)) {
        if (!issues.includes(`${where}: ${NOT_A_NAME}`)) issues.push(`${where}: ${NOT_A_NAME}`);
      } else if ((getEnv(value) ?? "") === "" && !missing.includes(value)) {
        missing.push(value);
      }
    }
    return { where, name: typeof id === "string" && id !== "" ? id : name, missing, issues };
  });
}

/** How many rules-written files the finding names before it counts the rest. */
const RULES_WRITTEN_SHOWN = 3;

/** A sentence's count: "1 sentence", "3 sentences". */
function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
}

/** Text as it would be sent: leading and trailing whitespace is not posted. */
function length(text: string): number {
  return graphemeLength(text.trim());
}

function socialLimit(channel: string): number | undefined {
  const key = channel.toLowerCase();
  return Object.hasOwn(SOCIAL_LIMITS, key)
    ? SOCIAL_LIMITS[key as keyof typeof SOCIAL_LIMITS]
    : undefined;
}

const LAUNCH_SITE_NAMES: Readonly<Record<LaunchChannel, string>> = {
  "product-hunt": "Product Hunt",
  "hacker-news": "Hacker News",
  reddit: "Reddit",
};

/** Every language's outputs: the first language's, then each translation's. */
function everyOutputs(bundle: ReleaseBundle): ReleaseBundle["outputs"][] {
  return [bundle.outputs, ...Object.values(bundle.translations ?? {}).map((t) => t.outputs)];
}

/** "Streak levels" for a message: one line, cut short. */
function quoted(title: string): string {
  const line = title.replace(/\s+/g, " ").trim();
  return `“${line.length > 80 ? `${line.slice(0, 79)}…` : line}”`;
}

/**
 * The findings for one release, in a fixed order: text written without the model, images,
 * sentences to check, destinations, lengths, docs, the pre-release, then approvals that cannot
 * reach CI. Pure: the caller reads the files and the reviews.
 */
/**
 * How many flagged sentences each file still holds for a person to check: not backed by any
 * change, not accepted, still in the file, and in a piece nobody has approved since.
 */
export function flaggedSentences(
  input: Pick<ReadinessInput, "bundle" | "config" | "files" | "approved" | "accepted">,
): Map<string, number> {
  const { bundle, config, files, approved } = input;
  const pieces = reviewPieces(bundle.outputs, bundle.translations, {
    feed: config.review.feed_approval,
  });
  const flagged = new Map<string, number>();
  // With the check off, flags an earlier run recorded are not to check either.
  for (const claim of config.claims.level === "off" ? [] : (bundle.claims ?? [])) {
    if (claim.status !== "unsupported" || isInternalPath(claim.file)) continue;
    if (input.accepted?.has(normalizeSentence(claim.text))) continue;
    const text = files[claim.file];
    // A sentence a person already took out of the file has been looked at.
    if (text !== undefined && claim.text !== "" && !text.includes(claim.text)) continue;
    const piece = pieces.find((candidate) => candidate.files.includes(claim.file));
    if (piece !== undefined && approved.has(piece.id)) continue;
    flagged.set(claim.file, (flagged.get(claim.file) ?? 0) + 1);
  }
  return flagged;
}

export function readinessFindings(input: ReadinessInput): Finding[] {
  const { bundle, config, files, approved } = input;
  const findings: Finding[] = [];

  // Files the rules wrote although a model was set up: a call failed and the fallback was on,
  // or the token cap was reached. A file a person edited since is theirs, not the rules'.
  const byRules = bundle.model === null ? [] : rulesWrittenFiles(bundle);
  if (byRules.length > 0) {
    // The preview comment shows this message and is public: a file under `internal/` is
    // counted, never named.
    const named = byRules.filter((path) => !isInternalPath(path)).slice(0, RULES_WRITTEN_SHOWN);
    const rest = byRules.length - named.length;
    const list =
      named.length === 0 ? "" : `: ${named.join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`;
    findings.push({
      id: "written-without-model",
      severity: "warning",
      message: `${count(byRules.length, "file was", "files were")} written by rules, not by the model, because a model call failed or the token cap was reached${list}.`,
      where: "Run `justshipped generate --retry-fallbacks` once the model works",
    });
  }

  // The item the launch leads with: the most important one readers see.
  const shown = bundle.items.filter((item) => item.audience === "public");
  const [top] = [...shown].sort(compareItems);
  if (top !== undefined) {
    const images = bundle.outputs.images.filter((image) => image.itemId === top.id);
    if (config.outputs.screenshots !== undefined) {
      if (!images.some((image) => image.kind === "screenshot")) {
        findings.push({
          id: "top-item-no-screenshot",
          severity: "warning",
          message: `The top item, ${quoted(top.title)}, has no screenshot.`,
          where: 'A "screenshot: /path" line in the body of the item\'s pull request',
        });
      }
    } else if (config.outputs.images.enabled && images.length === 0) {
      findings.push({
        id: "top-item-no-image",
        severity: "warning",
        message: `The top item, ${quoted(top.title)}, has no image.`,
        where: "The studio's kit: pick an image design that features it",
      });
    }
  }

  // Sentences no change backs, in a piece nobody has approved since it was checked.
  const pieces = reviewPieces(bundle.outputs, bundle.translations, {
    feed: config.review.feed_approval,
  });
  const piece = (file: string) =>
    pieces.find((candidate) => candidate.files.includes(file))?.id ?? "<piece>";
  for (const [file, n] of flaggedSentences(input)) {
    findings.push({
      id: "unchecked-claims",
      severity: "warning",
      message: `${count(n, "sentence", "sentences")} in ${file} ${n === 1 ? "is" : "are"} not backed by any change, and nobody has approved ${n === 1 ? "it" : "them"} yet.`,
      where: `${file}. When you have checked ${n === 1 ? "it" : "them"}: "justshipped review approve ${piece(file)}", or "justshipped claims add" for a sentence that is true in every release`,
    });
  }

  // Close calls the run recorded and nobody has decided since. A count only: the message is
  // shown in the public preview comment.
  if (config.review.unsure.check) {
    const unsure = openUnsure(bundle).length;
    if (unsure > 0) {
      findings.push({
        id: "unsure-entries",
        severity: "warning",
        message: `${count(unsure, "entry is", "entries are")} a close call: the tool was unsure how to classify or word ${unsure === 1 ? "it" : "them"}.`,
        where:
          "The studio's \"What's in this release\" screen, or `unsure` in release.json. Move the ones that sit in the wrong place",
      });
    }
  }

  // A file a person edited is kept whole, so items merged since never reached it, and an item
  // since removed or bundled into the small fixes is still in it.
  for (const gap of editedFileGaps(bundle)) {
    const internal = isInternalPath(gap.file);
    // A kept file that still calls a renamed item by its old title is its own finding, never
    // an error: the file is the person's, and only they can say which name it should carry.
    if (gap.renamed.length > 0) {
      findings.push({
        id: "edited-file-old-item-name",
        severity: "warning",
        message: gapSentence({ ...gap, missing: [], gone: [], withheld: 0 }),
        where: `${internal ? "That file" : gap.file}: change the name there by hand, or write the file again`,
      });
    }
    if (gap.missing.length + gap.gone.length + gap.withheld === 0) continue;
    gap.renamed = [];
    findings.push({
      id: "edited-file-missing-items",
      severity: input.strict === true ? "error" : "warning",
      message: gapSentence(gap),
      where: `${internal ? "That file" : gap.file}: bring it up to date by hand, or write it again${
        gap.missing.length > 0 &&
        gap.file.toLowerCase() === bundle.outputs.changelog.path.toLowerCase()
          ? " (`justshipped generate --edited-files append` adds the new items to it when it can tell where they go)"
          : ""
      }`,
    });
  }

  // A rename on record that the files do not carry: no run since the edit, `review.item_renames`
  // is `mark`, or its changes are not listed on their own now.
  const renames = listItems(bundle);
  // The preview comment is public: a rename with no listed item may be waiting because its
  // changes are now security, embargoed or excluded, so it is counted, never named.
  const notApplied = [
    ...renames.items.flatMap((item) => (item.pending === undefined ? [] : [item.pending.title])),
    ...renames.unplaced.map(({ override, reason }) =>
      reason === "merged" ? override.title : undefined,
    ),
  ];
  if (notApplied.length > 0) {
    const n = notApplied.length;
    const named = notApplied.flatMap((title) => (title === undefined ? [] : [`“${title}”`]));
    findings.push({
      id: "item-rename-not-applied",
      severity: "warning",
      message: `${count(n, "item rename is", "item renames are")} on record and not in the files yet${named.length > 0 ? `: ${named.slice(0, 3).join(", ")}${named.length > 3 ? ` and ${named.length - 3} more` : ""}` : ""}.`,
      where:
        "`justshipped generate` writes the pieces with the person's words (with `--item-renames rewrite` when `review.item_renames` is `mark`); `justshipped item list` shows each one",
    });
  }

  for (const target of input.targets) {
    if (target.issues.length > 0) {
      const [first] = target.issues;
      const more = target.issues.length > 1 ? ` (and ${target.issues.length - 1} more)` : "";
      findings.push({
        id: "destination-settings",
        severity: "error",
        message: `${target.name} cannot share this release because its settings are not valid (${first}${more}).`,
        where: `${target.where} in the config`,
      });
    }
    if (target.missing.length > 0) {
      const names = target.missing.join(", ");
      findings.push({
        id: "destination-credentials",
        severity: "error",
        message: `${target.name} cannot share this release: ${names} ${target.missing.length === 1 ? "is" : "are"} not set.`,
        where: `The environment (CI secrets) for ${target.where} in the config`,
      });
    }
  }

  for (const outputs of everyOutputs(bundle)) {
    const stores = [
      ["App Store", outputs.store?.appStore?.path, STORE_LIMITS.app_store],
      ["Google Play", outputs.store?.play?.path, STORE_LIMITS.play],
    ] as const;
    for (const [store, path, limit] of stores) {
      const text = path === undefined ? undefined : files[path];
      if (path === undefined || text === undefined || length(text) <= limit) continue;
      findings.push({
        id: "store-over-limit",
        severity: "error",
        message: `The ${store} text is ${count(length(text), "character", "characters")}; ${store} allows ${limit.toLocaleString("en")}.`,
        where: path,
      });
    }
  }
  for (const outputs of everyOutputs(bundle)) {
    for (const post of outputs.social) {
      const limit = socialLimit(post.channel);
      const text = files[post.path];
      if (limit === undefined || text === undefined || length(text) <= limit) continue;
      findings.push({
        id: "social-over-limit",
        severity: "error",
        message: `The ${channelName(post.channel)} post is ${count(length(text), "character", "characters")}; ${channelName(post.channel)} allows ${limit.toLocaleString("en")}.`,
        where: post.path,
      });
    }
  }

  // A thread's posts are each held to the channel's limit; a person's edit can push one over.
  for (const outputs of everyOutputs(bundle)) {
    for (const post of outputs.social) {
      const limit = socialLimit(post.channel);
      const text = post.thread === undefined ? undefined : files[post.thread];
      if (limit === undefined || text === undefined || post.thread === undefined) continue;
      const over = postsOverLimit(parseThread(text), limit);
      if (over.length === 0) continue;
      const name = channelName(post.channel);
      findings.push({
        id: "social-thread-over-limit",
        severity: "error",
        message: `${over.length === 1 ? "Post" : "Posts"} ${over.join(", ")} of the ${name} thread ${over.length === 1 ? "is" : "are"} over ${name}'s limit of ${limit.toLocaleString("en")} characters.`,
        where: post.thread,
      });
    }
  }

  // Launch copy is pasted by hand, but a part over its site's limit is refused by the site's form
  // just the same. A part the site documents no limit for (a first comment) is not measured.
  for (const outputs of everyOutputs(bundle)) {
    for (const file of launchFiles(outputs.launch)) {
      const limit = LAUNCH_PARTS[file.channel].find((spec) => spec.part === file.part)?.limit;
      const text = files[file.path];
      if (limit === undefined || text === undefined || length(text) <= limit) continue;
      const site = LAUNCH_SITE_NAMES[file.channel];
      findings.push({
        id: "launch-over-limit",
        severity: "error",
        message: `The ${launchPartLabel(file)} is ${count(length(text), "character", "characters")}; ${site} allows ${limit.toLocaleString("en")}.`,
        where: file.path,
      });
    }
  }

  const docsPaths = config.release.docs_paths;
  const docsChanged = bundle.changes.some((change) =>
    change.paths.some((path) => path === "docs" || path.startsWith("docs/")),
  );
  if (docsPaths.length > 0 && !docsChanged) {
    const matches = picomatch(
      docsPaths.flatMap((path) => [path, `${path.replace(/\/+$/, "")}/**`]),
      { dot: true },
    );
    const byId = new Map(bundle.changes.map((change) => [change.id, change]));
    for (const item of shown) {
      const touched = item.changeIds.some((id) =>
        (byId.get(id)?.paths ?? []).some((path) => matches(path)),
      );
      if (!touched) continue;
      findings.push({
        id: "docs-may-need-update",
        severity: "warning",
        message: `${quoted(item.title)} changes paths listed in release.docs_paths, and no file under docs/ changed in this release: docs may need an update.`,
        where: "docs/",
      });
    }
  }

  if (bundle.prerelease) {
    const social = bundle.outputs.social.length > 0;
    const store =
      bundle.outputs.store?.appStore !== undefined || bundle.outputs.store?.play !== undefined;
    if (social || store) {
      const what =
        social && store ? "social posts and store text" : social ? "social posts" : "store text";
      findings.push({
        id: "prerelease-announced",
        severity: "warning",
        message: `This is a pre-release, and it still has ${what} that would be shared.`,
        where: "release.prerelease in the config",
      });
    }
  }

  // With `review.require_approval`, publish and ship send approved pieces only: said before
  // the run, so nobody learns from a partial send that most of the kit was not approved.
  if (config.review.require_approval) {
    const waiting = pieces.filter((piece) => !approved.has(piece.id));
    if (waiting.length > 0) {
      findings.push({
        id: "pieces-not-approved",
        severity: "warning",
        message: `${waiting.length} of ${count(pieces.length, "piece is", "pieces are")} not approved, so publish and ship will hold ${waiting.length === 1 ? "it" : "them"} back: ${waiting.map((piece) => piece.label).join(", ")}.`,
        where: "reviews.json, or the studio's Review screen",
      });
    }
  }
  // Approvals are kept on the computer they were made on unless they are shared on the bundle
  // branch, so a ship in CI that sends approved pieces only would send nothing.
  const ships = input.shipWorkflows ?? [];
  if (config.review.require_approval && !config.review.share_on_branch && ships.length > 0) {
    const [first] = ships;
    const more = ships.length > 1 ? ` (and ${ships.length - 1} more)` : "";
    findings.push({
      id: "approvals-not-shared",
      severity: "error",
      message: `review.require_approval is on and ${first}${more} runs ship in CI, but review.share_on_branch is off: approvals stay on the reviewer's computer, so CI sends nothing.`,
      where:
        "review.share_on_branch: true in the config (approvals then travel with the bundle branch), or publish from the computer where the pieces were approved",
    });
  }
  // A target that takes images by address only, with no address for them to have: its drafts
  // would go out without the images this release has.
  if (publicImagePaths(bundle).length > 0) {
    for (const gap of input.imageGaps ?? []) {
      findings.push({
        id: "images-no-public-address",
        severity: "warning",
        message: gap.message,
        where: `${IMAGES_PUBLIC_SETTING} in the config, or ${gap.where}`,
      });
    }
  }
  return findings;
}

export interface CheckReadinessOptions {
  /** The bundle folder. */
  dir: string;
  bundle: ReleaseBundle;
  config: Config;
  /** The plugins the config's destinations may name; others are not loaded. */
  plugins: readonly Plugin[];
  /** Presence only: a value is never copied. */
  env: (name: string) => string | undefined;
  /**
   * Where the accepted-claims file is looked for: the repo and the config file (absolute, or
   * relative to `cwd`). Left out, no sentence counts as accepted. `warn` hears when the file
   * is there but cannot be used.
   */
  acceptedFrom?:
    | { cwd: string; configFile?: string | undefined; warn?: (message: string) => void }
    | undefined;
  /** `check --strict`: a file a person edited that is behind the release is an error. */
  strict?: boolean | undefined;
  /** Paths of the CI workflows that run `ship`. Left out, approvals reaching CI is not checked. */
  shipWorkflows?: readonly string[];
  /**
   * The ids (`id`, else `plugin`) of the destinations this run sends to, as `publish --to`
   * names them. Left out or empty, every configured destination is checked.
   */
  targetIds?: readonly string[] | undefined;
}

/**
 * The bundle files the rules read: social posts, store text, launch copy and files with a
 * flagged sentence.
 */
function filesToRead(bundle: ReleaseBundle): string[] {
  const paths = new Set<string>();
  for (const outputs of everyOutputs(bundle)) {
    for (const post of outputs.social) paths.add(post.path);
    for (const post of outputs.social) if (post.thread !== undefined) paths.add(post.thread);
    if (outputs.store?.appStore) paths.add(outputs.store.appStore.path);
    if (outputs.store?.play) paths.add(outputs.store.play.path);
    for (const file of launchFiles(outputs.launch)) paths.add(file.path);
  }
  for (const claim of bundle.claims ?? []) {
    if (claim.status === "unsupported" && !isInternalPath(claim.file)) paths.add(claim.file);
  }
  return [...paths];
}

/**
 * Reads what the rules need from a bundle folder (the text files, the approvals) and returns
 * the findings. Changes nothing. A file that cannot be read is left out of the length checks,
 * and approvals that cannot be read count as none.
 */
export async function checkReadiness(options: CheckReadinessOptions): Promise<Finding[]> {
  const { bundle, config } = options;
  const { files, approved, accepted } = await readForCheck(options);
  // `publish --to`: only the chosen targets' own findings count.
  const selected = (target: string) =>
    !options.targetIds?.length || options.targetIds.includes(target);
  return readinessFindings({
    bundle,
    config,
    files,
    approved,
    accepted,
    targets: targetReadiness(config, options.plugins, options.env).filter((_, index) =>
      selected(config.targets[index]?.id ?? config.targets[index]?.plugin ?? ""),
    ),
    imageGaps: imageAddressGaps(
      config,
      options.plugins.filter((plugin) => plugin.kind === "target"),
      {
        ...(options.targetIds?.length ? { targetIds: options.targetIds } : {}),
        recorded:
          config.outputs.images.public === "release" &&
          // Read as `publish` reads it, so the check and the run agree on what was recorded.
          Object.keys(await readRecordedImageUrls(options.dir)).length > 0,
      },
    ).filter((gap) => selected(gap.target)),
    strict: options.strict,
    ...(options.shipWorkflows === undefined ? {} : { shipWorkflows: options.shipWorkflows }),
  });
}

/**
 * The pieces with a finding a person has to settle before approving, by piece id, each with
 * why in a few words: a flagged sentence nobody has checked, or a file a person edited that
 * is behind the release's items or still uses an item's old name. Reads only.
 */
export async function openPieceFindings(
  options: Pick<CheckReadinessOptions, "dir" | "bundle" | "config" | "acceptedFrom">,
): Promise<Map<string, string>> {
  const { bundle, config } = options;
  const pieces = reviewPieces(bundle.outputs, bundle.translations, {
    feed: config.review.feed_approval,
  });
  const pieceOf = (file: string) =>
    pieces.find((candidate) =>
      candidate.files.some((own) => own.toLowerCase() === file.toLowerCase()),
    )?.id;
  const flagged = new Map<string, number>();
  for (const [file, n] of flaggedSentences({ bundle, config, ...(await readForCheck(options)) })) {
    const id = pieceOf(file);
    if (id !== undefined) flagged.set(id, (flagged.get(id) ?? 0) + n);
  }
  const edited = new Set<string>();
  for (const gap of editedFileGaps(bundle)) {
    const id = pieceOf(gap.file);
    if (id !== undefined) edited.add(id);
  }
  const held = new Map<string, string>();
  for (const piece of pieces) {
    const reasons = [
      ...(flagged.has(piece.id)
        ? [count(flagged.get(piece.id) ?? 0, "flagged sentence", "flagged sentences")]
        : []),
      ...(edited.has(piece.id) ? ["an edited-file warning"] : []),
    ];
    if (reasons.length > 0) held.set(piece.id, reasons.join(", "));
  }
  return held;
}

/** What the rules read from the bundle folder: the text files, the approvals, the accepted sentences. */
async function readForCheck(
  options: Pick<CheckReadinessOptions, "dir" | "bundle" | "config" | "acceptedFrom">,
): Promise<{
  files: Record<string, string>;
  approved: Set<string>;
  accepted: Set<string> | undefined;
}> {
  const { dir, bundle, config } = options;
  const files: Record<string, string> = {};
  for (const path of filesToRead(bundle)) {
    try {
      files[path] = await readFile(await insideBundle(dir, path), "utf8");
    } catch {
      // Missing or refused: nothing to measure.
    }
  }
  const approved = new Set<string>();
  try {
    const pieces = reviewPieces(bundle.outputs, bundle.translations, {
      feed: config.review.feed_approval,
    });
    for (const status of await reviewStatus(dir, pieces)) {
      if (status.state === "approved") approved.add(status.id);
    }
  } catch {
    // No approvals can be read, so every flagged sentence is still to check.
  }
  let accepted: Set<string> | undefined;
  if (options.acceptedFrom !== undefined && config.claims.level !== "off") {
    const { cwd, configFile, warn } = options.acceptedFrom;
    const read = await readAccepted(cwd, acceptedClaimsPath(cwd, config, configFile));
    if (read.problem !== undefined) warn?.(read.problem);
    accepted = acceptedSet(read.entries);
  }
  return { files, approved, accepted };
}
