// SPDX-License-Identifier: Apache-2.0
// Everything about the public address of a release's images: which bundle files travel, the
// asset name and the site path of each, the checks an address must pass, and the one resolver
// every target that takes an image only by address calls. A target never builds an address
// itself. Imported as `@justshipped/core/public-images`.
import { extname } from "node:path";
import type {
  Config,
  ImagesUnavailable,
  PublicImages,
  ReleaseBundle,
  TargetPlugin,
} from "@justshipped/sdk";
import { z } from "zod";
import { isInternalPath } from "../bundle/internal";
import { readInsideBundle } from "../bundle/links";
import { bundleFolderName } from "../bundle/paths";
import { looksLikeSecret } from "../bundle/secrets";

/** The config key that says where images get a public address. */
export const IMAGES_PUBLIC_SETTING = "outputs.images.public";

/** The first-party forge Release targets, which can hold the images as assets. */
export const RELEASE_TARGET_IDS: ReadonlySet<string> = new Set([
  "github-release",
  "gitlab-release",
  "gitea-release",
]);

/** The picture types that travel, by extension. */
export const PUBLIC_IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

/** The most images one release is given an address for; the rest are counted, never silent. */
export const MAX_PUBLIC_IMAGES = 100;

/**
 * Where the app serves the bundle's files, so an image can be linked from there: an https
 * address with no query, fragment or credentials. Nothing is uploaded.
 */
export const ImageBaseUrl = z.string().refine(
  (value) => {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" && !url.search && !url.hash && !url.username && !url.password
      );
    } catch {
      return false;
    }
  },
  { message: "must be an https address with no query, fragment or credentials" },
);

/**
 * An image's address under a base address: the base's path with the image's bundle path
 * appended, each part encoded. A query on the base stays where it is.
 */
export function joinImageUrl(base: string, path: string): string {
  const url = new URL(base);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${path.split("/").map(encodeURIComponent).join("/")}`;
  return url.href;
}

/** A plain relative path of a picture inside the bundle, out of `internal/`. */
export function isPublicImagePath(path: string): boolean {
  const parts = path.split("/");
  return (
    Object.hasOwn(PUBLIC_IMAGE_TYPES, extname(path).toLowerCase()) &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    !path.includes("\0") &&
    parts.every((part) => part !== "" && part !== "." && part !== "..") &&
    !isInternalPath(path)
  );
}

/**
 * The images that travel with a release's drafts, from the bundle's own file list only: every
 * language's social images, blog post images and newsletter header. Screenshots and backdrops
 * no piece names are left out. Sorted, each once.
 */
export function publicImagePaths(
  bundle: Pick<ReleaseBundle, "outputs" | "translations">,
): string[] {
  const paths = new Set<string>();
  const every = [bundle.outputs, ...Object.values(bundle.translations ?? {}).map((t) => t.outputs)];
  for (const outputs of every) {
    const named = [
      ...outputs.social.flatMap((post) => post.images),
      ...(outputs.post?.images ?? []),
      ...(outputs.email?.images ?? []),
    ];
    for (const path of named) if (isPublicImagePath(path)) paths.add(path);
  }
  return [...paths].sort();
}

/**
 * The name an image has as a Release asset: its bundle path flattened and kept to characters
 * every forge stores unchanged (`images/social-x.png` → `images-social-x.png`), so the name
 * looked for on a re-run is the name uploaded.
 */
export function imageAssetName(path: string): string {
  const name = path
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[.-]+/, "");
  return name === "" ? "image" : name;
}

/**
 * Each path with its asset name. Two paths that would get one name cannot both be assets: the
 * first in sorted order keeps it and the others are `dropped`, the same ones on every run.
 */
export function imageAssets(paths: readonly string[]): {
  assets: { path: string; name: string }[];
  dropped: string[];
} {
  const taken = new Set<string>();
  const assets: { path: string; name: string }[] = [];
  const dropped: string[] = [];
  for (const path of [...new Set(paths)].sort()) {
    const name = imageAssetName(path);
    // Compared without case: a forge may store names that way.
    const key = name.toLowerCase();
    if (taken.has(key)) {
      dropped.push(path);
      continue;
    }
    taken.add(key);
    assets.push({ path, name });
  }
  return { assets, dropped };
}

export interface ReleaseImage {
  /** The image's bundle path. */
  path: string;
  /** Its asset name. */
  name: string;
  /** Its media type. */
  type: string;
  bytes: Uint8Array<ArrayBuffer>;
}

/**
 * The release's images as a forge Release target uploads them, read inside the bundle and
 * through no symlink. An image that cannot be read is left out and named to `warn`, as is
 * everything past the cap and a path whose asset name is taken.
 */
export async function readReleaseImages(
  dir: string,
  bundle: Pick<ReleaseBundle, "outputs" | "translations">,
  warn: (message: string) => void = () => {},
): Promise<ReleaseImage[]> {
  const { assets, dropped } = imageAssets(publicImagePaths(bundle));
  if (dropped.length > 0) {
    warn(
      `${dropped.length} image(s) are not uploaded because another image has the same asset name: ${dropped.join(", ")}`,
    );
  }
  if (assets.length > MAX_PUBLIC_IMAGES) {
    warn(
      `Only the first ${MAX_PUBLIC_IMAGES} of ${assets.length} images are uploaded as Release assets.`,
    );
  }
  const images: ReleaseImage[] = [];
  for (const { path, name } of assets.slice(0, MAX_PUBLIC_IMAGES)) {
    try {
      images.push({
        path,
        name,
        type: PUBLIC_IMAGE_TYPES[extname(path).toLowerCase()] as string,
        bytes: await readInsideBundle(dir, path),
      });
    } catch (error) {
      warn(
        `The image ${path} is not uploaded: ${error instanceof Error ? error.message : "it could not be read"}`,
      );
    }
  }
  return images;
}

/**
 * An address safe to hand to another service as a public image: https, no credentials, no
 * query or fragment (where a signed address keeps its token), nothing shaped like a secret.
 * Applied to every address a forge returns and every one read back from `published.json`.
 */
export function safePublicAddress(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2000) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  if (url.search !== "" || url.hash !== "" || /[?#]/.test(value)) return undefined;
  if (looksLikeSecret(value) || looksLikeSecret(decoded(value))) return undefined;
  return url.href;
}

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** A record of bundle path to address with only the entries safe to hand on. */
export function safeImageUrls(value: unknown): Record<string, string> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const urls: Record<string, string> = {};
  for (const [path, address] of Object.entries(value)) {
    const url = safePublicAddress(address);
    if (url !== undefined && isPublicImagePath(path) && !looksLikeSecret(path)) urls[path] = url;
  }
  return urls;
}

/** The site's address as an https folder, or `undefined` when it cannot hold a public image. */
function httpsFolder(siteUrl: string | undefined): string | undefined {
  if (siteUrl === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(siteUrl);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
  url.search = "";
  url.hash = "";
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
}

/** Where `justshipped site` puts a release's image, relative to the site's folder. */
export function siteImagePath(version: string, path: string): string {
  return `releases/${bundleFolderName(version)}/${path}`;
}

/**
 * The address each image has on the changelog site once it is built and deployed:
 * `outputs.site.url` plus `releases/<version folder>/<bundle path>`. `undefined` when the
 * site's address is not an https one. Nothing is fetched.
 */
export function siteImageUrls(
  siteUrl: string | undefined,
  version: string,
  paths: readonly string[],
): Record<string, string> | undefined {
  const base = httpsFolder(siteUrl);
  if (base === undefined) return undefined;
  const urls: Record<string, string> = {};
  for (const path of paths) {
    if (!isPublicImagePath(path)) continue;
    const url = safePublicAddress(joinImageUrl(base, siteImagePath(version, path)));
    if (url !== undefined) urls[path] = url;
  }
  return urls;
}

/**
 * Whether the release's images are linked from the changelog site: `outputs.images.public` is
 * `site`, `outputs.site.url` is an https address and the bundle has an image to link. `bundle`
 * is left out for a roundup, which has none.
 */
export function hasSiteImages(
  config: Config,
  bundle: { version: string; paths: readonly string[] } | undefined,
): boolean {
  if (config.outputs.images.public !== "site" || bundle === undefined) return false;
  const urls = siteImageUrls(config.outputs.site.url, bundle.version, bundle.paths);
  return urls !== undefined && Object.keys(urls).length > 0;
}

/** Why a Release's assets cannot be linked, as the sentence later targets and the run show. */
export function unavailableSentence(reason: ImagesUnavailable): string {
  switch (reason) {
    case "draft":
      return `The Release is still a draft, and a draft's assets have no public address: publish the Release, then run \`justshipped publish\` again so the drafts get their images (${IMAGES_PUBLIC_SETTING}: release).`;
    case "private":
      return `The repository is not public (on GitLab: the project, or its package registry), so its Release assets cannot be loaded without a login: set ${IMAGES_PUBLIC_SETTING} to site, or image_base_url on the target.`;
    default:
      return `Whether the repository is public could not be read, so its Release assets are not linked: set ${IMAGES_PUBLIC_SETTING} to site, or image_base_url on the target.`;
  }
}

export type ResolvedImage =
  | {
      url: string;
      /** `setting`: the target's own explicit address. */
      from: "setting" | "release" | "site";
      /** The address may not answer yet (the site is deployed after the drafts are made). */
      pending: boolean;
    }
  | {
      /** Why the image has no public address, as one sentence that names what to set. */
      missing: string;
      /** A plan only: a real run will have the address, so this is not a problem to report. */
      planned: boolean;
    };

export interface ResolvePublicImageInput {
  /** The target's own `image_base_url`, which always wins. */
  explicitBase?: string | undefined;
  /** The handle's `images`, as the host set it. */
  images?: PublicImages | undefined;
  /** The image's bundle path, from the bundle's own file list. */
  path: string;
  /** The target setting that gives an explicit address, for the sentence. */
  setting?: string | undefined;
}

/**
 * The public address of one bundle image for a target that takes an address only. The
 * target's explicit base address wins; else the address `outputs.images.public` gave it; else
 * a sentence saying why there is none and which setting gives one.
 */
export function resolvePublicImage(input: ResolvePublicImageInput): ResolvedImage {
  const { explicitBase, images, path } = input;
  const setting = input.setting ?? "image_base_url";
  if (!isPublicImagePath(path)) {
    return { missing: `${path} is not a picture inside the bundle.`, planned: false };
  }
  if (explicitBase !== undefined) {
    return { url: joinImageUrl(explicitBase, path), from: "setting", pending: false };
  }
  if (images === undefined) {
    return {
      missing: `No public address for ${path}: set ${IMAGES_PUBLIC_SETTING} to release or site, or ${setting} on this target.`,
      planned: false,
    };
  }
  const url = safePublicAddress(images.urls[path]);
  if (url !== undefined) return { url, from: images.from, pending: images.pending === true };
  if (images.planned === true) {
    return {
      missing: `${path} gets its address from the Release target earlier in this run.`,
      planned: true,
    };
  }
  if (images.missing !== undefined) return { missing: images.missing, planned: false };
  return {
    missing:
      images.from === "release"
        ? `${path} is not among the image assets of the Release (the social, blog and newsletter images are): set ${setting} on this target.`
        : `${path} is not among the images copied to the site (the social, blog and newsletter images are): set ${setting} on this target.`,
    planned: false,
  };
}

/** How one first-party target takes an image by address. */
interface AddressOnly {
  /** The setting that gives it an explicit address. */
  setting: string;
  /** Whether the entry, as written in the config, takes images by address at all. */
  applies?: (entry: Readonly<Record<string, unknown>>) => boolean;
}

/** The first-party targets that carry an image only by its public address. */
export const ADDRESS_ONLY_TARGETS: Readonly<Record<string, AddressOnly>> = {
  buffer: { setting: "image_base_url" },
  resend: { setting: "image_base_url" },
  mailchimp: { setting: "image_base_url" },
  webhook: { setting: "image_base_url", applies: (entry) => entry.images === "url" },
  devto: { setting: "main_image" },
  hashnode: { setting: "cover_image" },
};

type TargetEntry = Config["targets"][number];

/**
 * The setting a configured target would take its images' address from when it has no
 * explicit one, or `undefined` when it does not depend on `outputs.images.public`: it takes
 * no image by address, or its own setting is set. Another plugin counts only when it is
 * known to take images by address (`capabilities.media: "url"`).
 */
export function needsPublicImages(
  entry: TargetEntry,
  plugins: readonly Pick<TargetPlugin, "id" | "kind" | "capabilities">[] = [],
): string | undefined {
  const known = Object.hasOwn(ADDRESS_ONLY_TARGETS, entry.plugin)
    ? ADDRESS_ONLY_TARGETS[entry.plugin]
    : undefined;
  if (known === undefined) {
    const plugin = plugins.find((p) => p.kind === "target" && p.id === entry.plugin);
    if (plugin?.capabilities.media !== "url") return undefined;
  } else if (known.applies !== undefined && !known.applies(entry)) {
    return undefined;
  }
  const setting = known?.setting ?? "image_base_url";
  const value = (entry as Record<string, unknown>)[setting];
  return typeof value === "string" && value !== "" ? undefined : setting;
}

export interface ImageAddressGap {
  /** The target's id (`id`, else its plugin's name). */
  target: string;
  /** `targets[<n>]`. */
  where: string;
  /** One sentence naming the setting to change. */
  message: string;
}

/**
 * The configured targets that can only take images by public address while nothing provides
 * one: `outputs.images.public` is `none`, or `site` with no https `outputs.site.url`, or
 * `release` with no forge Release target configured to upload them (one whose own entry says
 * `image_assets: false` uploads none). Reads the config only.
 *
 * Under `release`, with `run.targetIds` (`publish --to`) only the chosen Release targets
 * upload this run. When none of them does, the addresses an earlier run recorded in
 * `published.json` (`run.recorded`) are what `publish` hands the drafts, as it does whatever
 * Release target is configured, so then there is no gap.
 */
export function imageAddressGaps(
  config: Config,
  plugins: readonly Pick<TargetPlugin, "id" | "kind" | "capabilities">[] = [],
  run: { targetIds?: readonly string[] | undefined; recorded?: boolean | undefined } = {},
): ImageAddressGap[] {
  if (!config.outputs.images.enabled) return [];
  const mode = config.outputs.images.public;
  let reason: string;
  let turnedOff = false;
  let notChosen = false;
  if (mode === "none") {
    reason = `${IMAGES_PUBLIC_SETTING} is none`;
  } else if (mode === "site") {
    if (httpsFolder(config.outputs.site.url) !== undefined) return [];
    reason = `${IMAGES_PUBLIC_SETTING} is site but outputs.site.url is not set to an https address`;
  } else {
    const forges = config.targets.filter((target) => RELEASE_TARGET_IDS.has(target.plugin));
    const uploading = forges.filter(
      (target) => (target as Record<string, unknown>).image_assets !== false,
    );
    const chosen = (target: { id?: string | undefined; plugin: string }) =>
      !run.targetIds?.length || run.targetIds.includes(target.id ?? target.plugin);
    if (uploading.some(chosen)) return [];
    notChosen = uploading.length > 0;
    // `publish` hands a target the addresses an earlier run recorded, whatever is configured.
    if (run.recorded) return [];
    turnedOff = !notChosen && forges.length > 0;
    reason = notChosen
      ? `${IMAGES_PUBLIC_SETTING} is release but this run sends to no forge Release target that uploads them, and no earlier run recorded their addresses`
      : turnedOff
        ? `${IMAGES_PUBLIC_SETTING} is release but every forge Release target has image_assets: false`
        : `${IMAGES_PUBLIC_SETTING} is release but no forge Release target (github-release, gitlab-release, gitea-release) is configured`;
  }
  return config.targets.flatMap((entry, index) => {
    const setting = needsPublicImages(entry, plugins);
    if (setting === undefined) return [];
    const target = entry.id ?? entry.plugin;
    const fix =
      mode === "none"
        ? `set ${IMAGES_PUBLIC_SETTING} to release or site, or ${setting} on the target`
        : mode === "site"
          ? `set outputs.site.url, or ${setting} on the target`
          : notChosen
            ? `run the Release target first (or name it in --to), set ${IMAGES_PUBLIC_SETTING} to site, or set ${setting} on the target`
            : `${turnedOff ? "remove image_assets: false from one" : "add one"}, set ${IMAGES_PUBLIC_SETTING} to site, or set ${setting} on the target`;
    return [
      {
        target,
        where: `targets[${index}]`,
        message: `${target} takes images by public address only, and nothing gives this release's images one (${reason}), so its drafts carry no image: ${fix}.`,
      },
    ];
  });
}
