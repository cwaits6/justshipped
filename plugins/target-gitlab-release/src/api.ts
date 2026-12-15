// SPDX-License-Identifier: Apache-2.0
import type { Ctx } from "@justshipped/sdk";
import { z } from "zod";

const Release = z.object({
  tag_name: z.string(),
  description: z.string().nullish(),
  _links: z.object({ self: z.string().nullish() }).nullish(),
});
export type Release = z.infer<typeof Release>;

const Link = z.object({ id: z.number().int(), name: z.string(), url: z.string() });
export type Link = z.infer<typeof Link>;

export interface GitLabClient {
  /** API root without a trailing slash, such as `https://gitlab.com/api/v4`. */
  apiUrl: string;
  /** Project path (`example/pebble`) or numeric id. */
  project: string;
  /** Undefined means unauthenticated. Never logged or put in an error. */
  token: string | undefined;
  /** Name of the env var the token comes from, for error messages and the header choice. */
  tokenEnv: string;
}

type RequestCtx = Pick<Ctx, "fetch" | "signal">;

function projectUrl(client: GitLabClient): string {
  return `${client.apiUrl}/projects/${encodeURIComponent(client.project)}`;
}

function releaseUrl(client: GitLabClient, tag: string): string {
  assertTagName(tag);
  return `${projectUrl(client)}/releases/${encodeURIComponent(tag)}`;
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
  client: GitLabClient,
  tag: string,
): Promise<Release> {
  const url = releaseUrl(client, tag);
  const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
  if (response.status === 404) {
    // No quoting needed and never an option, so the command can be copied as it stands.
    const shown = /^[A-Za-z0-9._/+-]{1,128}$/.test(tag) && !tag.startsWith("-") ? tag : "<tag>";
    throw new Error(
      `No release for tag ${JSON.stringify(tag)} in ${client.project}. Create it with: glab release create ${shown}`,
    );
  }
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
}

/** Sends `description` and nothing else, so the release's name, date and milestones stay. */
export async function updateDescription(
  ctx: RequestCtx,
  client: GitLabClient,
  tag: string,
  description: string,
): Promise<Release> {
  const url = releaseUrl(client, tag);
  const response = await ctx.fetch(url, {
    method: "PUT",
    headers: { ...headersFor(client), "Content-Type": "application/json" },
    body: JSON.stringify({ description }),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Release.parse(await response.json());
}

const PER_PAGE = 100;
/** Far more links than a release holds; a page past that means a server misbehaving. */
const MAX_PAGES = 10;

/** Every link on the release, page by page, so a same-named link is always found. */
export async function listLinks(
  ctx: RequestCtx,
  client: GitLabClient,
  tag: string,
): Promise<Link[]> {
  const links: Link[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = `${releaseUrl(client, tag)}/assets/links?per_page=${PER_PAGE}&page=${page}`;
    const response = await ctx.fetch(url, { headers: headersFor(client), signal: ctx.signal });
    if (!response.ok) throw requestError(response, url, client);
    const batch = z.array(Link).parse(await response.json());
    links.push(...batch);
    if (batch.length < PER_PAGE) return links;
  }
  throw new Error(
    `The release lists more than ${PER_PAGE * MAX_PAGES} links; nothing was changed.`,
  );
}

/**
 * Stores a file in the project's generic package registry and returns its address, which is
 * built from the configured API root and never from a response.
 */
export async function uploadPackageFile(
  ctx: RequestCtx,
  client: GitLabClient,
  file: { packageName: string; version: string; name: string },
  bytes: Uint8Array,
  type = "application/zip",
): Promise<string> {
  const url = `${projectUrl(client)}/packages/generic/${encodeURIComponent(file.packageName)}/${encodeURIComponent(file.version)}/${encodeURIComponent(file.name)}`;
  const response = await ctx.fetch(url, {
    method: "PUT",
    headers: { ...headersFor(client), "Content-Type": type },
    body: new Uint8Array(bytes),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return url;
}

/** A release link: the bundle zip is a `package`, a picture an `image`. */
export interface LinkInput {
  name: string;
  url: string;
  type?: "package" | "image";
}

export async function createLink(
  ctx: RequestCtx,
  client: GitLabClient,
  tag: string,
  link: LinkInput,
): Promise<Link> {
  const url = `${releaseUrl(client, tag)}/assets/links`;
  return sendLink(ctx, client, "POST", url, link);
}

export async function updateLink(
  ctx: RequestCtx,
  client: GitLabClient,
  tag: string,
  linkId: number,
  link: LinkInput,
): Promise<Link> {
  const url = `${releaseUrl(client, tag)}/assets/links/${linkId}`;
  return sendLink(ctx, client, "PUT", url, link);
}

async function sendLink(
  ctx: RequestCtx,
  client: GitLabClient,
  method: "POST" | "PUT",
  url: string,
  link: LinkInput,
): Promise<Link> {
  const response = await ctx.fetch(url, {
    method,
    headers: { ...headersFor(client), "Content-Type": "application/json" },
    body: JSON.stringify({ name: link.name, url: link.url, link_type: link.type ?? "package" }),
    signal: ctx.signal,
  });
  if (!response.ok) throw requestError(response, url, client);
  return Link.parse(await response.json());
}

export async function deleteLink(
  ctx: RequestCtx,
  client: GitLabClient,
  tag: string,
  linkId: number,
): Promise<void> {
  const url = `${releaseUrl(client, tag)}/assets/links/${linkId}`;
  const response = await ctx.fetch(url, {
    method: "DELETE",
    headers: headersFor(client),
    signal: ctx.signal,
  });
  // Already gone is the state we want.
  if (!response.ok && response.status !== 404) throw requestError(response, url, client);
}

const Project = z.object({
  visibility: z.string(),
  package_registry_access_level: z.string().nullish(),
});

/**
 * Whether anyone can load a file of the project's package registry without a login: the
 * project is public and its registry is not kept to members. `undefined` when the project
 * could not be read, which is not taken for public. A token that may not read the project (a
 * CI job token) is no proof either way, so the project is then asked for without one: an
 * answer to nobody in particular is an answer to anyone.
 */
export async function isPublicProject(
  ctx: RequestCtx,
  client: GitLabClient,
): Promise<boolean | undefined> {
  const read = async (headers: Record<string, string>): Promise<boolean | undefined> => {
    const response = await ctx.fetch(projectUrl(client), { headers, signal: ctx.signal });
    if (!response.ok) return undefined;
    const parsed = Project.safeParse(await response.json());
    if (!parsed.success) return undefined;
    if (parsed.data.visibility !== "public") return false;
    const registry = parsed.data.package_registry_access_level;
    // An answer that does not say how the registry is kept is not taken for public.
    if (registry === undefined || registry === null) return undefined;
    return registry !== "private" && registry !== "disabled";
  };
  try {
    const known = await read(headersFor(client));
    if (known !== undefined || client.token === undefined) return known;
    return (await read(headersFor({ ...client, token: undefined }))) === true ? true : undefined;
  } catch (error) {
    if (ctx.signal.aborted) throw error;
    return undefined;
  }
}

/** A CI job token has its own header; every other token kind goes in `PRIVATE-TOKEN`. */
function headersFor(client: GitLabClient): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "justshipped",
  };
  if (client.token !== undefined) {
    headers[client.tokenEnv === "CI_JOB_TOKEN" ? "JOB-TOKEN" : "PRIVATE-TOKEN"] = client.token;
  }
  return headers;
}

/** Built from the status and request path only: never from headers, which carry the token. */
function requestError(response: Response, url: string, client: GitLabClient): Error {
  const { status } = response;
  const hint =
    status === 401
      ? ` Check the token in the ${client.tokenEnv} environment variable.`
      : status === 403 || status === 404
        ? ` Check the project and host settings and that the token in ${client.tokenEnv} can write releases and packages.`
        : "";
  return new Error(
    `GitLab request failed with HTTP ${status} for ${new URL(url).pathname}.${hint}`,
  );
}
