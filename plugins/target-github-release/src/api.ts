// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const Asset = z.object({ id: z.number().int(), name: z.string() });
export type Asset = z.infer<typeof Asset>;

const Release = z.object({
  id: z.number().int(),
  html_url: z.url(),
  upload_url: z.string(),
  body: z.string().nullish(),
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

export async function getReleaseByTag(
  ctx: RequestCtx,
  client: GitHubClient,
  tag: string,
): Promise<Release> {
  assertTagName(tag);
  const url = `${repoUrl(client)}/releases/tags/${encodeURIComponent(tag)}`;
  const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
  if (response.status === 404) {
    throw new Error(
      `No published release for tag ${JSON.stringify(tag)} in ${client.owner}/${client.repo}. Publish the release first; Just Shipped never creates one.`,
    );
  }
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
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

export async function uploadAsset(
  ctx: RequestCtx,
  client: GitHubClient,
  release: Release,
  name: string,
  bytes: Uint8Array,
): Promise<Asset> {
  const url = uploadUrl(client, release, name);
  const response = await ctx.fetch(url, {
    method: "POST",
    headers: { ...headersFor(client), "Content-Type": "application/zip" },
    body: new Uint8Array(bytes),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Asset.parse(await response.json());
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
