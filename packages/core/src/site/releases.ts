// SPDX-License-Identifier: Apache-2.0
// `justshipped site --from-releases`: the bundle zips attached to the forge's Releases, for a
// repository that keeps no bundle. Each zip is downloaded within a size cap, unpacked by
// `extractBundleZip` into a folder of its own under a temporary folder, and used only when
// what came out is a bundle of this app. Listings and zips are untrusted: nothing in them
// names a folder or reaches a message unchecked, and the token goes to the API's origin only.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "@justshipped/sdk";
import { readBundle } from "../bundle/bundle";
import { type Forge, type GitRunner, resolveForge } from "../flow";
import { extractBundleZip, MAX_ZIP_BYTES, ZipError } from "./unzip";

const BUNDLE_ZIP = /-bundle\.zip$/i;
const PER_PAGE = 100;
const MAX_REDIRECTS = 3;

export interface ReleaseBundlesOptions {
  config: Config;
  /** The app whose bundles are wanted; a zip of another app is left out. */
  app: string;
  env: (name: string) => string | undefined;
  fetch: typeof fetch;
  git: GitRunner;
  /** A new, empty folder: each zip is unpacked into a sub-folder of it. */
  into: string;
  /** How many of the newest releases are looked at. */
  limit: number;
  warn: (message: string) => void;
  signal?: AbortSignal | undefined;
}

export interface ReleaseBundles {
  /** The folders bundles were unpacked into, newest release first. */
  dirs: string[];
  /** How many releases were looked at. */
  releases: number;
  /** Where they were listed, for messages: the forge's name and the repository. */
  from: string;
}

interface Asset {
  /** The address the zip is downloaded from. */
  url: string;
  /** Sent with the download when it goes to the API's own origin. */
  accept?: string;
}

/**
 * Downloads and unpacks the bundle zip of each of the newest releases. A release with no
 * `*-bundle.zip` is passed over; a zip that cannot be downloaded, breaks a zip rule, or does
 * not hold a bundle of this app is left out with one warning. Fails when the forge cannot be
 * told or its listing cannot be read.
 */
export async function fetchReleaseBundles(options: ReleaseBundlesOptions): Promise<ReleaseBundles> {
  const { config, env, git, warn } = options;
  const forge = await resolveForge({ config, env, git });
  if (forge === undefined) {
    throw new Error(
      "Cannot tell where this repository's Releases are. Add a github-release, gitlab-release or gitea-release target with its repository (and host or api_url, as https), or run where the forge's own CI variables are set.",
    );
  }
  const token = env(forge.tokenEnv) || undefined;
  const label = { github: "GitHub", gitlab: "GitLab", gitea: "Gitea" }[forge.kind];
  const client: Client = { forge, token, fetch: options.fetch, signal: options.signal, label };
  const assets = await listAssets(client, options.limit);

  const dirs: string[] = [];
  const versions = new Set<string>();
  for (const [index, asset] of assets.zips.entries()) {
    // Named by its place in the listing, never by text from the forge.
    const dir = join(options.into, String(index));
    try {
      const bytes = await download(client, asset);
      await mkdir(dir, { recursive: false });
      await extractBundleZip(bytes, dir);
      const bundle = await readBundle(dir).catch(() => {
        throw new ZipError("it does not hold a release bundle");
      });
      if (bundle.app !== options.app) throw new ZipError("it holds the bundle of another app");
      // Newest first: an older release carrying the same version is a copy.
      if (versions.has(bundle.version)) continue;
      versions.add(bundle.version);
      dirs.push(dir);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      const reason =
        error instanceof ZipError || error instanceof DownloadError
          ? error.message
          : "it could not be read";
      warn(
        `Release ${index + 1} of ${assets.releases}: its bundle zip was left out, because ${reason}.`,
      );
    }
  }
  return { dirs, releases: assets.releases, from: `${label} Releases of ${forge.repo}` };
}

class DownloadError extends Error {}

interface Client {
  forge: Forge;
  token: string | undefined;
  fetch: typeof fetch;
  signal: AbortSignal | undefined;
  label: string;
}

function headers(client: Client, accept: string): Record<string, string> {
  const { forge, token } = client;
  const base: Record<string, string> = { Accept: accept, "User-Agent": "justshipped" };
  if (forge.kind === "github") base["X-GitHub-Api-Version"] = "2022-11-28";
  if (token === undefined) return base;
  if (forge.kind === "github") base.Authorization = `Bearer ${token}`;
  else if (forge.kind === "gitea") base.Authorization = `token ${token}`;
  // A CI job token has its own header; every other token kind goes in `PRIVATE-TOKEN`.
  else base[forge.tokenEnv === "CI_JOB_TOKEN" ? "JOB-TOKEN" : "PRIVATE-TOKEN"] = token;
  return base;
}

/** The bundle zip of each published release, newest first as the forge lists them. */
async function listAssets(
  client: Client,
  limit: number,
): Promise<{ zips: Asset[]; releases: number }> {
  const { forge } = client;
  const root =
    forge.kind === "gitlab"
      ? `${forge.apiUrl}/projects/${encodeURIComponent(forge.repo)}`
      : `${forge.apiUrl}/repos/${forge.repo}`;
  const zips: Asset[] = [];
  let releases = 0;
  for (let page = 1; releases < limit; page++) {
    const size = Math.min(PER_PAGE, limit - releases);
    // Gitea names the page size `limit`; it ignores `per_page`, and the others ignore `limit`.
    const url = `${root}/releases?per_page=${PER_PAGE}&limit=${PER_PAGE}&page=${page}`;
    const response = await client.fetch(url, {
      headers: headers(
        client,
        forge.kind === "github" ? "application/vnd.github+json" : "application/json",
      ),
      signal: client.signal ?? null,
    });
    if (!response.ok) {
      // Status and endpoint only: a response body or header could echo the credential.
      throw new Error(
        `${client.label} GET ${new URL(url).pathname} failed with ${response.status}${
          response.status === 401 || response.status === 403 || response.status === 404
            ? `. Set ${forge.tokenEnv} to a token that can read the repository's releases`
            : ""
        }`,
      );
    }
    const batch: unknown = await response.json();
    if (!Array.isArray(batch)) {
      throw new Error(`${client.label} GET ${new URL(url).pathname} did not answer with a list`);
    }
    for (const release of batch.slice(0, size)) {
      releases++;
      const asset = bundleZipOf(client, release, root);
      if (asset !== undefined) zips.push(asset);
    }
    // A Gitea server may cap its pages below what was asked: only an empty page is the end.
    if (batch.length === 0 || (forge.kind !== "gitea" && batch.length < PER_PAGE)) break;
  }
  return { zips, releases };
}

function bundleZipOf(client: Client, release: unknown, root: string): Asset | undefined {
  if (!isRecord(release) || release.draft === true) return undefined;
  if (client.forge.kind === "gitlab") {
    // An upcoming release is not out yet, as a draft is not.
    if (release.upcoming_release === true) return undefined;
    const links = isRecord(release.assets) ? release.assets.links : undefined;
    const link = named(links);
    return typeof link?.url === "string" ? { url: link.url } : undefined;
  }
  const asset = named(release.assets);
  if (asset === undefined) return undefined;
  if (client.forge.kind === "github") {
    return typeof asset.id === "number" && Number.isSafeInteger(asset.id)
      ? { url: `${root}/releases/assets/${asset.id}`, accept: "application/octet-stream" }
      : undefined;
  }
  return typeof asset.browser_download_url === "string"
    ? { url: asset.browser_download_url }
    : undefined;
}

/** The first listed file named `<app>-<version>-bundle.zip`. */
function named(list: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(list)) return undefined;
  return list.find(
    (item): item is Record<string, unknown> =>
      isRecord(item) && typeof item.name === "string" && BUNDLE_ZIP.test(item.name),
  );
}

/**
 * The zip's bytes. The address may be anywhere (the forge lists it, and may redirect to its
 * storage), so each hop must be https, the token is sent only to the API's own origin, and
 * the body is read no further than the size cap.
 */
async function download(client: Client, asset: Asset): Promise<Uint8Array> {
  const api = new URL(client.forge.apiUrl).origin;
  let address = asset.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!URL.canParse(address)) throw new DownloadError("its address is not a URL");
    const url = new URL(address);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
      throw new DownloadError("its address is not a plain https address");
    }
    const accept = asset.accept ?? "application/octet-stream";
    const response = await client.fetch(url.href, {
      headers:
        url.origin === api
          ? headers(client, accept)
          : { Accept: accept, "User-Agent": "justshipped" },
      redirect: "manual",
      signal: client.signal ?? null,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (location === null) throw new DownloadError("its download was redirected nowhere");
      address = new URL(location, url).href;
      continue;
    }
    if (!response.ok) throw new DownloadError(`its download failed with ${response.status}`);
    return readCapped(response);
  }
  throw new DownloadError("its download was redirected too many times");
}

async function readCapped(response: Response): Promise<Uint8Array> {
  const tooLarge = () => new DownloadError(`it is larger than ${MAX_ZIP_BYTES / 1024 / 1024} MiB`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_ZIP_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (response.body === null) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_ZIP_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
