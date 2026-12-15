// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const Asset = z.object({
  id: z.number().int(),
  name: z.string(),
  /** Where the attachment is downloaded from. Of a draft's, an address only a login opens. */
  browser_download_url: z.string().nullish(),
});
export type Asset = z.infer<typeof Asset>;

const Release = z.object({
  id: z.number().int(),
  html_url: z.url(),
  body: z.string().nullish(),
  tag_name: z.string().nullish(),
  draft: z.boolean().nullish(),
  assets: z
    .array(Asset)
    .nullish()
    .transform((assets) => assets ?? []),
});
export type Release = z.infer<typeof Release>;

export interface GiteaClient {
  /** API root without a trailing slash, such as `https://git.pebble.example.com/api/v1`. */
  apiUrl: string;
  owner: string;
  repo: string;
  /** Undefined means unauthenticated. Never logged or put in an error. */
  token: string | undefined;
  /** Name of the env var the token comes from, for error messages. */
  tokenEnv: string;
}

type RequestCtx = Pick<Ctx, "fetch" | "signal">;

function repoUrl(client: GiteaClient): string {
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
  client: GiteaClient,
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
  client: GiteaClient,
  releaseId: string,
): Promise<Release | undefined> {
  if (!/^[1-9]\d{0,17}$/.test(releaseId)) return undefined;
  const url = `${repoUrl(client)}/releases/${releaseId}`;
  const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
  if (response.status === 404) return undefined;
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
}

const LIST_PER_PAGE = 50;
/** Drafts are few and listed first; a draft further down than this is not looked for. */
const LIST_MAX_PAGES = 3;

/**
 * A draft release for the tag, from the release list: the by-tag address does not answer for a
 * draft. A list the token may not read (404) holds none.
 */
export async function findDraftByTag(
  ctx: RequestCtx,
  client: GiteaClient,
  tag: string,
): Promise<Release | undefined> {
  assertTagName(tag);
  for (let page = 1; page <= LIST_MAX_PAGES; page++) {
    const url = `${repoUrl(client)}/releases?draft=true&limit=${LIST_PER_PAGE}&page=${page}`;
    const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
    if (response.status === 404) return undefined;
    if (!response.ok) throw requestError(response, url, client);
    const batch = z.array(Release).parse(await response.json());
    const found = batch.find((release) => release.draft === true && release.tag_name === tag);
    if (found !== undefined) return found;
    // An instance may cap a page below what was asked, so only an empty page ends the list.
    if (batch.length === 0) return undefined;
  }
  return undefined;
}

/**
 * Creates a draft release for the tag: `draft: true`, the tag's name and a title, nothing else.
 * No tag or ref is written: the forge makes the tag only when a person publishes the draft.
 */
export async function createDraftRelease(
  ctx: RequestCtx,
  client: GiteaClient,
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
      "Gitea answered with a release that is not a draft; nothing more was written to it.",
    );
  }
  return created;
}

/** A tag that can stand in a command a person copies: no quoting needed, never an option. */
const COMMAND_SAFE_TAG = /^[A-Za-z0-9._/+-]{1,128}$/;

/** Why there is nothing to write to, and the command that makes it. */
export function missingRelease(client: GiteaClient, tag: string): Error {
  const shown = COMMAND_SAFE_TAG.test(tag) && !tag.startsWith("-") ? tag : "<tag>";
  return new Error(
    `No release for tag ${JSON.stringify(tag)} in ${client.owner}/${client.repo}. Create it with: tea release create --tag ${shown} --draft (or set create_draft_release: true on this target).`,
  );
}

/** Sends `body` and nothing else, so the release's draft and prerelease state stay as they are. */
export async function updateReleaseBody(
  ctx: RequestCtx,
  client: GiteaClient,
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

/**
 * Every attachment on the release. The list call takes no page parameters; the release's own
 * embedded list is added in, so a same-named attachment either one shows is found and replaced.
 */
export async function listAssets(
  ctx: RequestCtx,
  client: GiteaClient,
  release: Release,
): Promise<Asset[]> {
  const url = `${repoUrl(client)}/releases/${release.id}/assets`;
  const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
  if (!response.ok) throw requestError(response, url, client);
  const byId = new Map<number, Asset>();
  // The list is the later read, so its name wins for an attachment both show.
  for (const asset of [...release.assets, ...z.array(Asset).parse(await response.json())]) {
    byId.set(asset.id, asset);
  }
  return [...byId.values()];
}

export async function deleteAsset(
  ctx: RequestCtx,
  client: GiteaClient,
  releaseId: number,
  assetId: number,
): Promise<void> {
  const url = `${repoUrl(client)}/releases/${releaseId}/assets/${assetId}`;
  const response = await ctx.fetch(url, {
    method: "DELETE",
    headers: headersFor(client),
    signal: ctx.signal,
  });
  // Already gone is the state we want.
  if (!response.ok && response.status !== 404) throw requestError(response, url, client);
}

/**
 * The address is built from the configured host, never from an address in a response, so the
 * token only goes to the configured instance.
 */
export async function uploadAsset(
  ctx: RequestCtx,
  client: GiteaClient,
  releaseId: number,
  name: string,
  bytes: Uint8Array,
  type = "application/zip",
): Promise<Asset> {
  const url = `${repoUrl(client)}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
  const form = new FormData();
  form.set("attachment", new Blob([new Uint8Array(bytes)], { type }), name);
  // No Content-Type header: fetch writes the multipart boundary itself.
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: headersFor(client),
    body: form,
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Asset.parse(await response.json());
}

/**
 * Where a release's attachment is downloaded by its name. The address the API answers with
 * names the attachment's own id, which a re-run replaces; this one stays the same.
 */
export function assetDownloadUrl(client: GiteaClient, tag: string, name: string): string {
  const web = client.apiUrl.replace(/\/api\/v1$/, "");
  const part = encodeURIComponent;
  return `${web}/${part(client.owner)}/${part(client.repo)}/releases/download/${part(tag)}/${part(name)}`;
}

const Repository = z.object({ private: z.boolean(), internal: z.boolean().optional() });

/**
 * Whether anyone can load the repository's Release attachments without a login. `undefined`
 * when the repository could not be read, which is not taken for public. A repository that is
 * not private but whose owner is (`internal`) answers only to a login too.
 */
export async function isPublicRepository(
  ctx: RequestCtx,
  client: GiteaClient,
): Promise<boolean | undefined> {
  try {
    const response = await ctx.fetch(repoUrl(client), {
      headers: headersFor(client),
      signal: ctx.signal,
    });
    if (!response.ok) return undefined;
    const parsed = Repository.safeParse(await response.json());
    return parsed.success ? !parsed.data.private && parsed.data.internal !== true : undefined;
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return undefined;
  }
}

function headersFor(client: GiteaClient): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "justshipped",
  };
  if (client.token !== undefined) headers.Authorization = `token ${client.token}`;
  return headers;
}

/** Built from the status and request path only: never from headers, which carry the token. */
function requestError(response: Response, url: string, client: GiteaClient): Error {
  const { status } = response;
  const hint =
    status === 401
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : status === 403 || status === 404
        ? ` Check the repo and host settings and that the token in ${client.tokenEnv} can write releases.`
        : status === 413
          ? " The file is larger than the instance allows for an attachment."
          : "";
  return new Error(`Gitea request failed with HTTP ${status} for ${new URL(url).pathname}.${hint}`);
}
