// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const Asset = z.object({ id: z.number().int(), name: z.string() });
export type Asset = z.infer<typeof Asset>;

const Release = z.object({
  id: z.number().int(),
  html_url: z.url(),
  body: z.string().nullish(),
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

export async function getReleaseByTag(
  ctx: RequestCtx,
  client: GiteaClient,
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
): Promise<Asset> {
  const url = `${repoUrl(client)}/releases/${releaseId}/assets?name=${encodeURIComponent(name)}`;
  const form = new FormData();
  form.set("attachment", new Blob([new Uint8Array(bytes)], { type: "application/zip" }), name);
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
          ? " The bundle zip is larger than the instance allows for an attachment."
          : "";
  return new Error(`Gitea request failed with HTTP ${status} for ${new URL(url).pathname}.${hint}`);
}
