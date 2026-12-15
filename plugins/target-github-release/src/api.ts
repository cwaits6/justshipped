// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const Asset = z.object({
  id: z.number().int(),
  name: z.string(),
  /** Where the asset is downloaded from. Of a draft's asset, an address only a login opens. */
  browser_download_url: z.string().nullish(),
});
export type Asset = z.infer<typeof Asset>;

const Release = z.object({
  id: z.number().int(),
  html_url: z.url(),
  upload_url: z.string(),
  body: z.string().nullish(),
  tag_name: z.string().nullish(),
  draft: z.boolean().nullish(),
  assets: z.array(Asset).default([]),
});
export type Release = z.infer<typeof Release>;

export interface GitHubClient {
  /** API root without a trailing slash, such as `https://api.github.com`. */
  apiUrl: string;
  owner: string;
  repo: string;
  /** Undefined means unauthenticated. Never logged or put in an error. */
  token: string | undefined;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

type RequestCtx = Pick<Ctx, "fetch" | "signal">;

function repoUrl(client: GitHubClient): string {
  return `${client.apiUrl}/repos/${encodeURIComponent(client.owner)}/${encodeURIComponent(client.repo)}`;
}

/**
 * Refuses a tag that could not be a git tag, so neither config nor a bundle's version can
 * steer the request path: `..` segments would be resolved away by the URL parser.
 */
export function assertTagName(tag: string): void {
  const bad =
    tag === "" ||
    tag === "@" ||
    tag.includes("..") ||
    tag.includes("//") ||
    tag.includes("@{") ||
    tag.startsWith("/") ||
    tag.endsWith("/") ||
    tag.endsWith(".") ||
    tag.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock")) ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: git refuses these in a ref
    /[\x00-\x20\x7f~^:?*[\\]/.test(tag);
  if (bad) throw new Error(`${JSON.stringify(tag)} is not a valid tag name`);
}

/** The release for the tag, or `undefined` when the tag has none the token can see by tag. */
export async function findReleaseByTag(
  ctx: RequestCtx,
  client: GitHubClient,
  tag: string,
): Promise<Release | undefined> {
  assertTagName(tag);
  const url = `${repoUrl(client)}/releases/tags/${encodeURIComponent(tag)}`;
  const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
  if (response.status === 404) return undefined;
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
}

/** The release with this id, or `undefined` when it is gone. */
export async function findReleaseById(
  ctx: RequestCtx,
  client: GitHubClient,
  releaseId: string,
): Promise<Release | undefined> {
  if (!/^[1-9]\d{0,17}$/.test(releaseId)) return undefined;
  const url = `${repoUrl(client)}/releases/${releaseId}`;
  const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
  if (response.status === 404) return undefined;
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
}

const LIST_PER_PAGE = 100;
/** Drafts are few and listed first; a draft further down than this is not looked for. */
const LIST_MAX_PAGES = 3;

/**
 * A draft release for the tag, from the release list: the by-tag address does not answer for a
 * draft. A list the token may not read (404) holds none.
 */
export async function findDraftByTag(
  ctx: RequestCtx,
  client: GitHubClient,
  tag: string,
): Promise<Release | undefined> {
  assertTagName(tag);
  for (let page = 1; page <= LIST_MAX_PAGES; page++) {
    const url = `${repoUrl(client)}/releases?per_page=${LIST_PER_PAGE}&page=${page}`;
    const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
    if (response.status === 404) return undefined;
    if (!response.ok) throw requestError(response, url, client);
    const batch = z.array(Release).parse(await response.json());
    const found = batch.find((release) => release.draft === true && release.tag_name === tag);
    if (found !== undefined) return found;
    if (batch.length < LIST_PER_PAGE) return undefined;
  }
  return undefined;
}

/**
 * Creates a draft release for the tag: `draft: true`, the tag's name and a title, nothing else.
 * No tag or ref is written: the forge makes the tag only when a person publishes the draft.
 */
export async function createDraftRelease(
  ctx: RequestCtx,
  client: GitHubClient,
  tag: string,
): Promise<Release> {
  assertTagName(tag);
  const url = `${repoUrl(client)}/releases`;
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: { ...headersFor(client), "Content-Type": "application/json" },
    body: JSON.stringify({ tag_name: tag, name: tag, draft: true }),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  const created = Release.parse(await response.json());
  if (created.draft !== true) {
    throw new Error(
      "GitHub answered with a release that is not a draft; nothing more was written to it.",
    );
  }
  return created;
}

/** A tag that can stand in a command a person copies: no quoting needed, never an option. */
const COMMAND_SAFE_TAG = /^[A-Za-z0-9._/+-]{1,128}$/;

/** Why there is nothing to write to, and the command that makes it. */
export function missingRelease(client: GitHubClient, tag: string): Error {
  const shown = COMMAND_SAFE_TAG.test(tag) && !tag.startsWith("-") ? tag : "<tag>";
  return new Error(
    `No release for tag ${JSON.stringify(tag)} in ${client.owner}/${client.repo}. Create it with: gh release create ${shown} --draft (or set create_draft_release: true on this target).`,
  );
}

/** Sends `body` and nothing else, so the release's draft and prerelease state stay as they are. */
export async function updateReleaseBody(
  ctx: RequestCtx,
  client: GitHubClient,
  releaseId: number,
  body: string,
): Promise<Release> {
  const url = `${repoUrl(client)}/releases/${releaseId}`;
  const response = await ctx.fetch(url, {
    method: "PATCH",
    headers: { ...headersFor(client), "Content-Type": "application/json" },
    body: JSON.stringify({ body }),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
}

const PER_PAGE = 100;
/** GitHub allows 1000 assets on a release; a page past that means a server misbehaving. */
const MAX_PAGES = 10;

/**
 * Every asset on the release, page by page. The release object's own `assets` list is not
 * relied on to be complete, so a same-named asset is always found and replaced.
 */
export async function listAssets(
  ctx: RequestCtx,
  client: GitHubClient,
  releaseId: number,
): Promise<Asset[]> {
  const assets: Asset[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${repoUrl(client)}/releases/${releaseId}/assets?per_page=${PER_PAGE}&page=${page}`;
    const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
    if (!response.ok) throw requestError(response, url, client);
    const batch = z.array(Asset).parse(await response.json());
    assets.push(...batch);
    if (batch.length < PER_PAGE) return assets;
  }
  throw new Error(
    `The release lists more than ${PER_PAGE * MAX_PAGES} assets; nothing was changed.`,
  );
}

export async function deleteAsset(
  ctx: RequestCtx,
  client: GitHubClient,
  assetId: number,
): Promise<void> {
  const url = `${repoUrl(client)}/releases/assets/${assetId}`;
  const response = await ctx.fetch(url, {
    method: "DELETE",
    headers: headersFor(client),
    signal: ctx.signal,
  });
  // Already gone is the state we want.
  if (!response.ok && response.status !== 404) throw requestError(response, url, client);
}

/** Renames an asset in place: its id stays, its download address follows the new name. */
export async function renameAsset(
  ctx: RequestCtx,
  client: GitHubClient,
  assetId: number,
  name: string,
): Promise<Asset> {
  const url = `${repoUrl(client)}/releases/assets/${assetId}`;
  const response = await ctx.fetch(url, {
    method: "PATCH",
    headers: { ...headersFor(client), "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Asset.parse(await response.json());
}

export async function uploadAsset(
  ctx: RequestCtx,
  client: GitHubClient,
  release: Release,
  name: string,
  bytes: Uint8Array,
  type = "application/zip",
): Promise<Asset> {
  const url = uploadUrl(client, release, name);
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: { ...headersFor(client), "Content-Type": type },
    body: new Uint8Array(bytes),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Asset.parse(await response.json());
}

const Repository = z.object({ private: z.boolean() });

/**
 * Whether anyone can load the repository's Release assets without a login. `undefined` when
 * the repository could not be read, which is not taken for public.
 */
export async function isPublicRepository(
  ctx: RequestCtx,
  client: GitHubClient,
): Promise<boolean | undefined> {
  try {
    const response = await ctx.fetch(repoUrl(client), {
      headers: headersFor(client),
      signal: ctx.signal,
    });
    if (!response.ok) return undefined;
    const parsed = Repository.safeParse(await response.json());
    return parsed.success ? !parsed.data.private : undefined;
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return undefined;
  }
}

/**
 * The release's upload address, without its URI template part. The token goes only to
 * GitHub's upload host or the configured API's own origin, whatever the response says.
 */
function uploadUrl(client: GitHubClient, release: Release, name: string): string {
  const raw = release.upload_url.replace(/\{[^}]*\}$/, "");
  const url = URL.canParse(raw) ? new URL(raw) : undefined;
  const api = new URL(client.apiUrl);
  const trusted =
    url !== undefined &&
    url.protocol === "https:" &&
    (url.origin === api.origin ||
      (api.hostname === "api.github.com" && url.hostname === "uploads.github.com"));
  if (url === undefined || !trusted) {
    throw new Error(
      "GitHub returned an upload address on an unexpected host; nothing was uploaded.",
    );
  }
  url.search = "";
  url.searchParams.set("name", name);
  return url.toString();
}

function headersFor(client: GitHubClient): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "justshipped",
  };
  if (client.token !== undefined) headers.Authorization = `Bearer ${client.token}`;
  return headers;
}

/** Built from the status and request path only: never from headers, which carry the token. */
function requestError(response: Response, url: string, client: GitHubClient): Error {
  const { status } = response;
  const hint =
    status === 401
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : status === 403 || status === 404
        ? ` Check the repo setting and that the token in ${client.tokenEnv} can write releases.`
        : "";
  return new Error(
    `GitHub request failed with HTTP ${status} for ${new URL(url).pathname}.${hint}`,
  );
}
