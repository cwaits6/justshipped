// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readBundle, zipBundle } from "../bundle";
import type { GitRunner } from "../flow";
import { writeTestBundle } from "../testing/bundle";
import { fetchReleaseBundles } from "./releases";
import { MAX_ZIP_BYTES } from "./unzip";

const TOKEN = "pebble-test-token-value";

let root: string;
let into: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-releases-test-"));
  into = await mkdtemp(join(root, "into-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** No `origin` to read: the forge comes from the config or the environment. */
const noGit: GitRunner = async () => {
  throw new Error("no git here");
};

async function zipOf(version: string, app = "Pebble"): Promise<Uint8Array> {
  const dir = join(root, `bundle-${app}-${version}`);
  await writeTestBundle(dir, { version, app });
  return zipBundle(dir);
}

interface Sent {
  url: string;
  headers: Headers;
}

/** A fetch that answers from a table of address to response, and records what was sent. */
function fakeFetch(routes: Record<string, () => Response>) {
  const sent: Sent[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, headers: new Headers(init?.headers) });
    expect(init?.redirect === "manual" || url.includes("/releases?")).toBe(true);
    const route = routes[url];
    return route === undefined ? new Response("{}", { status: 404 }) : route();
  }) as typeof globalThis.fetch;
  return { fetch, sent };
}

const bytes = (data: Uint8Array) => () => new Response(data as Uint8Array<ArrayBuffer>);
const json = (value: unknown) => () => Response.json(value);

function run(
  targets: unknown[],
  fetch: typeof globalThis.fetch,
  env: Record<string, string> = {},
  limit = 100,
) {
  const warnings: string[] = [];
  return fetchReleaseBundles({
    config: Config.parse({ app: { name: "Pebble" }, targets }),
    app: "Pebble",
    env: (name) => env[name],
    fetch,
    git: noGit,
    into,
    limit,
    warn: (message) => warnings.push(message),
  }).then((result) => ({ ...result, warnings }));
}

const versions = (dirs: string[]) =>
  Promise.all(dirs.map(async (dir) => (await readBundle(dir)).version));

describe("fetchReleaseBundles", () => {
  it("reads the bundle zips of GitHub Releases, sending the token to the API only", async () => {
    const api = "https://api.github.com/repos/example/pebble";
    const storage = "https://objects.pebble.example.com/asset-501";
    const { fetch, sent } = fakeFetch({
      [`${api}/releases?per_page=100&limit=100&page=1`]: json([
        { id: 2, draft: true, assets: [{ id: 999, name: "Pebble-1.4.0-bundle.zip" }] },
        {
          id: 1,
          draft: false,
          assets: [
            { id: 500, name: "pebble-macos.dmg" },
            { id: 501, name: "Pebble-1.3.0-bundle.zip" },
          ],
        },
        { id: 0, draft: false, assets: [{ id: 400, name: "Pebble-1.2.0-bundle.zip" }] },
        { id: -1, draft: false, assets: [] },
      ]),
      [`${api}/releases/assets/501`]: () =>
        new Response(null, { status: 302, headers: { location: storage } }),
      [storage]: bytes(await zipOf("1.3.0")),
      [`${api}/releases/assets/400`]: bytes(await zipOf("1.2.0")),
    });

    const result = await run([{ plugin: "github-release", repo: "example/pebble" }], fetch, {
      GITHUB_TOKEN: TOKEN,
    });

    expect(await versions(result.dirs)).toEqual(["1.3.0", "1.2.0"]);
    expect(result).toMatchObject({
      releases: 4,
      from: "GitHub Releases of example/pebble",
      warnings: [],
    });
    const at = (url: string) => sent.find((request) => request.url === url)?.headers;
    expect(at(`${api}/releases/assets/501`)?.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(at(`${api}/releases/assets/501`)?.get("accept")).toBe("application/octet-stream");
    // The redirect leaves the API's origin: the token does not follow it.
    expect(at(storage)?.get("authorization")).toBeNull();
    expect(sent.some((request) => request.url.includes("/assets/999"))).toBe(false);
    // Each zip lands in a folder named by its place in the listing, not by the forge's text.
    expect((await readdir(into)).sort()).toEqual(["0", "1"]);
  });

  it("reads GitLab release links, with the token in GitLab's header", async () => {
    const api = "https://gitlab.pebble.example.com/api/v4/projects/example%2Fpebble";
    const link = `${api}/packages/generic/justshipped-bundle/1.3.0/Pebble-1.3.0-bundle.zip`;
    const elsewhere = "https://files.pebble.example.com/Pebble-1.2.0-bundle.zip";
    const { fetch, sent } = fakeFetch({
      [`${api}/releases?per_page=100&limit=100&page=1`]: json([
        { tag_name: "v1.3.0", assets: { links: [{ name: "Pebble-1.3.0-bundle.zip", url: link }] } },
        {
          tag_name: "v1.2.0",
          assets: { links: [{ name: "Pebble-1.2.0-bundle.zip", url: elsewhere }] },
        },
        { tag_name: "v9.0.0", upcoming_release: true, assets: { links: [] } },
      ]),
      [link]: bytes(await zipOf("1.3.0")),
      [elsewhere]: bytes(await zipOf("1.2.0")),
    });

    const result = await run(
      [
        {
          plugin: "gitlab-release",
          project: "example/pebble",
          host: "https://gitlab.pebble.example.com",
        },
      ],
      fetch,
      { GITLAB_TOKEN: TOKEN },
    );

    expect(await versions(result.dirs)).toEqual(["1.3.0", "1.2.0"]);
    const at = (url: string) => sent.find((request) => request.url === url)?.headers;
    expect(at(link)?.get("private-token")).toBe(TOKEN);
    expect(at(elsewhere)?.get("private-token")).toBeNull();
    expect(at(elsewhere)?.get("authorization")).toBeNull();
  });

  it("reads Gitea release attachments, page after page", async () => {
    const api = "https://git.pebble.example.com/api/v1/repos/example/pebble";
    const download = (version: string) => `https://git.pebble.example.com/attachments/${version}`;
    const { fetch, sent } = fakeFetch({
      // The server caps its pages at one release.
      [`${api}/releases?per_page=100&limit=100&page=1`]: json([
        {
          id: 3,
          assets: [
            { id: 31, name: "Pebble-1.3.0-bundle.zip", browser_download_url: download("a") },
          ],
        },
      ]),
      [`${api}/releases?per_page=100&limit=100&page=2`]: json([
        {
          id: 2,
          assets: [
            { id: 21, name: "Pebble-1.2.0-bundle.zip", browser_download_url: download("b") },
          ],
        },
      ]),
      [`${api}/releases?per_page=100&limit=100&page=3`]: json([]),
      [download("a")]: bytes(await zipOf("1.3.0")),
      [download("b")]: bytes(await zipOf("1.2.0")),
    });

    const result = await run(
      [
        {
          plugin: "gitea-release",
          repo: "example/pebble",
          host: "https://git.pebble.example.com",
        },
      ],
      fetch,
      { GITEA_TOKEN: TOKEN },
    );

    expect(await versions(result.dirs)).toEqual(["1.3.0", "1.2.0"]);
    expect(
      sent.find((request) => request.url === download("a"))?.headers.get("authorization"),
    ).toBe(`token ${TOKEN}`);
  });

  it("works without a token, and looks at no more releases than the limit", async () => {
    const api = "https://api.github.com/repos/example/pebble";
    const { fetch, sent } = fakeFetch({
      [`${api}/releases?per_page=100&limit=100&page=1`]: json([
        { assets: [{ id: 1, name: "Pebble-1.3.0-bundle.zip" }] },
        { assets: [{ id: 2, name: "Pebble-1.2.0-bundle.zip" }] },
      ]),
      [`${api}/releases/assets/1`]: bytes(await zipOf("1.3.0")),
      [`${api}/releases/assets/2`]: bytes(await zipOf("1.2.0")),
    });

    const result = await run([], fetch, { GITHUB_REPOSITORY: "example/pebble" }, 1);

    expect(await versions(result.dirs)).toEqual(["1.3.0"]);
    expect(result.releases).toBe(1);
    expect(sent.every((request) => request.headers.get("authorization") === null)).toBe(true);
  });

  it("leaves out what is not a bundle of this app, with a warning each", async () => {
    const api = "https://api.github.com/repos/example/pebble";
    const asset = (id: number) => ({ assets: [{ id, name: `Pebble-${id}-bundle.zip` }] });
    const { zipSync, strToU8 } = await import("fflate");
    const { fetch } = fakeFetch({
      [`${api}/releases?per_page=100&limit=100&page=1`]: json([1, 2, 3, 4, 5, 6, 7].map(asset)),
      [`${api}/releases/assets/1`]: bytes(await zipOf("1.3.0")),
      [`${api}/releases/assets/2`]: bytes(strToU8("<html>Sign in</html>".repeat(4))),
      [`${api}/releases/assets/3`]: bytes(zipSync({ "changelog.md": strToU8("No manifest.\n") })),
      [`${api}/releases/assets/4`]: bytes(await zipOf("1.1.0", "Boulder")),
      [`${api}/releases/assets/5`]: () => new Response("{}", { status: 500 }),
      [`${api}/releases/assets/6`]: bytes(zipSync({ "../release.json": strToU8("{}") })),
      // The same version again, on an older release: the newer copy is the one used.
      [`${api}/releases/assets/7`]: bytes(await zipOf("1.3.0")),
    });

    const result = await run([{ plugin: "github-release", repo: "example/pebble" }], fetch);

    expect(await versions(result.dirs)).toEqual(["1.3.0"]);
    expect(result.warnings).toEqual([
      "Release 2 of 7: its bundle zip was left out, because it is not a zip file.",
      "Release 3 of 7: its bundle zip was left out, because it does not hold a release bundle.",
      "Release 4 of 7: its bundle zip was left out, because it holds the bundle of another app.",
      "Release 5 of 7: its bundle zip was left out, because its download failed with 500.",
      "Release 6 of 7: its bundle zip was left out, because it has a file name that could land outside its folder.",
    ]);
    // Each zip is unpacked into a numbered folder of `into`: "../release.json" would land beside them.
    expect((await readdir(into)).filter((name) => !/^\d+$/.test(name))).toEqual([]);
    expect((await readdir(root)).filter((name) => name === "release.json")).toEqual([]);
  });

  it("refuses a download that is not https, redirects without end, or is too large", async () => {
    const api = "https://api.github.com/repos/example/pebble";
    const asset = (id: number) => ({ assets: [{ id, name: `Pebble-${id}-bundle.zip` }] });
    const loop = `${api}/releases/assets/2`;
    const { fetch, sent } = fakeFetch({
      [`${api}/releases?per_page=100&limit=100&page=1`]: json([1, 2, 3, 4].map(asset)),
      [`${api}/releases/assets/1`]: () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://files.pebble.example.com/b.zip" },
        }),
      [loop]: () => new Response(null, { status: 302, headers: { location: loop } }),
      [`${api}/releases/assets/3`]: () =>
        new Response("x", { headers: { "content-length": String(MAX_ZIP_BYTES + 1) } }),
      [`${api}/releases/assets/4`]: () =>
        new Response(
          new ReadableStream<Uint8Array<ArrayBuffer>>({
            // No declared length, and it never ends on its own.
            pull(controller) {
              controller.enqueue(new Uint8Array(8 * 1024 * 1024));
            },
          }),
        ),
    });

    const result = await run([{ plugin: "github-release", repo: "example/pebble" }], fetch, {
      GITHUB_TOKEN: TOKEN,
    });

    expect(result.dirs).toEqual([]);
    expect(result.warnings.map((warning) => warning.replace(/^.*because /, ""))).toEqual([
      "its address is not a plain https address.",
      "its download was redirected too many times.",
      "it is larger than 64 MiB.",
      "it is larger than 64 MiB.",
    ]);
    expect(sent.some((request) => request.url.startsWith("http://"))).toBe(false);
    expect(result.warnings.join("\n")).not.toContain(TOKEN);
  });

  it("fails when the listing cannot be read, naming the status and the variable only", async () => {
    const { fetch } = fakeFetch({});
    await expect(
      run([{ plugin: "github-release", repo: "example/pebble" }], fetch, { GITHUB_TOKEN: TOKEN }),
    ).rejects.toThrow(
      "GitHub GET /repos/example/pebble/releases failed with 404. Set GITHUB_TOKEN to a token that can read the repository's releases",
    );
  });

  it("fails when nothing says which forge, or its address is not https", async () => {
    const { fetch, sent } = fakeFetch({});
    await expect(run([], fetch)).rejects.toThrow(
      /Cannot tell where this repository's Releases are/,
    );
    await expect(
      run(
        [
          {
            plugin: "gitea-release",
            repo: "example/pebble",
            host: "http://git.pebble.example.com",
          },
        ],
        fetch,
        { GITEA_TOKEN: TOKEN },
      ),
    ).rejects.toThrow(/Cannot tell where this repository's Releases are/);
    expect(sent).toEqual([]);
  });
});
