// SPDX-License-Identifier: Apache-2.0
import { access, readFile, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { buildFixtureRepo, type FixtureRepo } from "@justshipped/core/testing";
import { defineRendererPlugin } from "@justshipped/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { type RunEnv, run } from "./run";
import {
  PLAIN_HTTP_WARNING,
  type RunningStudio,
  type StudioEnv,
  startStudio,
  studioCommand,
} from "./studio";
import { uiAssets } from "./ui-assets";

const CONFIG = `app:
  name: Pebble
  site: https://pebble.example.com
outputs:
  social: { channels: [bluesky] }
targets:
  - plugin: zip
    path: out
`;
const ASSETS = { "index.html": new TextEncoder().encode("<!doctype html><title>Studio</title>") };

let repo: FixtureRepo | undefined;
let studio: RunningStudio | undefined;
afterEach(async () => {
  await studio?.close();
  studio = undefined;
  await repo?.cleanup();
  repo = undefined;
});

async function world(values: Record<string, string> = {}) {
  repo = await buildFixtureRepo("v-tags");
  await writeFile(join(repo.dir, "justshipped.config.yaml"), CONFIG);
  const opened: string[] = [];
  const env: StudioEnv = {
    cwd: repo.dir,
    now: () => new Date("2026-05-04T12:00:00.000Z"),
    // The studio is reached over the loopback address only; nothing else may be fetched.
    fetch: () => Promise.reject(new Error("no network in tests")),
    getEnv: (name) => values[name],
    assets: ASSETS,
    opener: (url) => opened.push(url),
  };
  const generate = () => run(["generate", "--no-ai", "--to", "v1.1.0"], env as RunEnv);
  return { dir: repo.dir, env, opened, generate };
}

/** `fetch` with the running studio's session token as a bearer token. */
function withToken(running: RunningStudio): typeof fetch {
  const token = new URL(running.url).searchParams.get("token") ?? "";
  return (input, init) => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${token}`);
    return fetch(input, { ...init, headers });
  };
}

/** Posts a launch file's form the way a browser does when the page is opened from disk. */
async function postLaunchFile(file: string): Promise<Response> {
  const page = await readFile(file, "utf8");
  const action = /<form id="open" method="post" action="([^"]+)">/.exec(page)?.[1] ?? "";
  const fields = new URLSearchParams();
  for (const [, name, value] of page.matchAll(/name="([^"]+)" value="([^"]+)"/g)) {
    fields.set(name ?? "", value ?? "");
  }
  return fetch(action, {
    method: "POST",
    redirect: "manual",
    headers: {
      origin: "null",
      "sec-fetch-site": "cross-site",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: fields.toString(),
  });
}

/** Sends `request` as raw bytes over a TCP socket and resolves with the status line. */
function rawStatus(port: number, request: string): Promise<string> {
  return new Promise((done, failed) => {
    const socket = connect({ host: "127.0.0.1", port }, () => socket.write(request));
    let answer = "";
    socket.on("data", (chunk) => {
      answer += chunk.toString("utf8");
      if (answer.includes("\r\n")) {
        socket.destroy();
        done(answer.slice(0, answer.indexOf("\r\n")));
      }
    });
    socket.once("error", failed);
  });
}

describe("justshipped studio", () => {
  it("keeps an override and an edit made through the running studio when generate runs again", async () => {
    const w = await world();
    expect(await w.generate()).toMatchObject({ code: 0, stderr: "" });
    const bundle = join(w.dir, "releases", "1.1.0");
    const release = async () => JSON.parse(await readFile(join(bundle, "release.json"), "utf8"));
    const first = await release();
    const change = first.changes.find(
      (candidate: { classification: { excluded: boolean; audience: string } }) =>
        !candidate.classification.excluded && candidate.classification.audience === "public",
    );
    const changelog = await readFile(join(bundle, "changelog.md"), "utf8");

    studio = await startStudio({ port: 0 }, w.env);
    expect(studio.address).toBe(`http://127.0.0.1:${studio.port}/`);
    expect(await (await fetch(studio.address)).text()).toContain("<title>Studio</title>");
    const send = withToken(studio);
    const api = `${studio.address}api/bundles/1.1.0`;
    const exclude = { kind: "exclude", changeId: change.id };
    const patched = await send(`${api}/overrides`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ add: [exclude] }),
    });
    expect(patched.status).toBe(204);
    const edited = `${changelog}\nThanks for using Pebble.\n`;
    const put = await send(`${api}/files/changelog.md`, { method: "PUT", body: edited });
    expect(put.status).toBe(204);
    // Every bundled plugin reaches the studio: the configured target plans, the renderer draws.
    const plan = await send(`${api}/targets/zip/plan`);
    expect(plan.status).toBe(200);
    expect((await send(`${api}/render`, { method: "POST" })).status).toBe(204);
    const plugins = (await (await send(`${studio.address}api/plugins`)).json()) as {
      kind: string;
    }[];
    expect(new Set(plugins.map((plugin) => plugin.kind))).toEqual(
      new Set(["source", "model", "renderer", "target", "image", "video", "voice"]),
    );

    const again = await w.generate();
    expect(again).toMatchObject({ code: 0, stderr: "" });
    expect(again.stdout).toContain("Kept a person's edits in");
    const second = await release();
    expect(second.overrides).toEqual([
      exclude,
      {
        kind: "text",
        target: "changelog.md",
        value: edited,
        generated: changelog,
        covers: expect.any(Array),
      },
    ]);
    expect(
      second.changes.find((candidate: { id: string }) => candidate.id === change.id).classification,
    ).toMatchObject({ excluded: true, decidedBy: "human" });
    expect(await readFile(join(bundle, "changelog.md"), "utf8")).toBe(edited);
    expect(second.outputs.images.map((image: { path: string }) => image.path)).toEqual([
      "images/feature-card-bluesky.png",
    ]);
  });

  it("hands the studio the renderer generate draws with, so Regenerate all redraws the images", async () => {
    const w = await world();
    const drawn: string[] = [];
    const env: StudioEnv = {
      ...w.env,
      renderer: {
        plugin: defineRendererPlugin({
          id: "fake",
          kind: "renderer",
          version: "0.0.0",
          settings: z.object({}),
          render: async (_ctx, job) => {
            drawn.push(job.template);
            const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
            return { files: [{ path: "image.png", bytes: new Uint8Array(png) }] };
          },
        }),
      },
    };
    expect(await run(["generate", "--no-ai", "--to", "v1.1.0"], env as RunEnv)).toMatchObject({
      code: 0,
    });
    const once = drawn.length;
    expect(once).toBeGreaterThan(0);

    studio = await startStudio({ port: 0 }, env);
    const all = await withToken(studio)(`${studio.address}api/bundles/1.1.0/regenerate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "all" }),
    });
    expect(all.status).toBe(204);
    expect(drawn).toHaveLength(once * 2);
  });

  it("hands the studio the screenshot renderers generate uses, and no other renderer", async () => {
    const w = await world();
    await writeFile(
      join(w.dir, "justshipped.config.yaml"),
      CONFIG.replace("outputs:\n", "outputs:\n  screenshots: { plugin: shots }\n"),
    );
    expect(await w.generate()).toMatchObject({ code: 0 });
    const matched: string[] = [];
    const shots = defineRendererPlugin({
      id: "shots",
      kind: "renderer",
      version: "0.0.0",
      settings: z.object({}).transform((settings) => {
        matched.push("shots");
        return settings;
      }),
      render: async () => ({ files: [] }),
    });
    studio = await startStudio({ port: 0 }, { ...w.env, screenshots: [shots] });
    const all = await withToken(studio)(`${studio.address}api/bundles/1.1.0/regenerate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ target: "all" }),
    });
    expect(all.status).toBe(204);
    expect(matched).toEqual(["shots"]);
  });

  it("needs this start's session token for the API, and trades the printed link for a cookie", async () => {
    const w = await world();
    studio = await startStudio({ port: 0 }, w.env);
    const token = /\?token=([A-Za-z0-9_-]{43})$/.exec(studio.url)?.[1];
    expect(token).toBeDefined();
    expect(studio.url).toBe(`${studio.address}?token=${token}`);
    const api = `${studio.address}api/bundles`;

    expect((await fetch(api)).status).toBe(401);
    expect((await fetch(api, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    // A client that sends nothing but the Host header is refused too.
    const host = `127.0.0.1:${studio.port}`;
    expect(
      await rawStatus(
        studio.port,
        `GET /api/bundles HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`,
      ),
    ).toBe("HTTP/1.1 401 Unauthorized");
    expect((await fetch(api, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);

    const link = await fetch(studio.url, { redirect: "manual" });
    expect(link.status).toBe(303);
    expect(link.headers.get("location")).toBe("/");
    const cookie = (link.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toBe(`justshipped-studio-${studio.port}=${token}`);
    expect((await fetch(api, { headers: { cookie } })).status).toBe(200);

    // Each start makes its own token.
    const first = studio;
    studio = await startStudio({ port: 0 }, w.env);
    expect(new URL(studio.url).searchParams.get("token")).not.toBe(token);
    await first.close();
  });

  it("lets a TLS proxy's name reach the studio when it is allowed", async () => {
    const w = await world();
    const stop = new AbortController();
    let printed = "";
    const done = studioCommand(["--port", "0", "--allowed-host", "studio.pebble.example.com"], {
      ...w.env,
      signal: stop.signal,
      write: (text) => {
        printed += text;
      },
    });
    await vi.waitFor(() => expect(printed).toContain("Studio is running at"));
    const url = new URL(/http:\/\/\S+/.exec(printed)?.[0] ?? "");
    const token = url.searchParams.get("token") ?? "";
    const status = (origin: string) =>
      rawStatus(
        Number(url.port),
        `GET /api/bundles HTTP/1.1\r\nHost: ${url.host}\r\nOrigin: ${origin}\r\nAuthorization: Bearer ${token}\r\nConnection: close\r\n\r\n`,
      );
    expect(await status("https://studio.pebble.example.com")).toBe("HTTP/1.1 200 OK");
    expect(await status("https://other.pebble.example.com")).toBe("HTTP/1.1 403 Forbidden");
    expect(printed).not.toContain(PLAIN_HTTP_WARNING);
    stop.abort();
    expect((await done).code).toBe(0);
  });

  it("warns that a studio listening beyond this computer speaks plain HTTP", async () => {
    const w = await world({ STUDIO_PASSWORD: "pebble-studio-pass" });
    const stop = new AbortController();
    let printed = "";
    const result = await studioCommand(["--host", "0.0.0.0", "--port", "0"], {
      ...w.env,
      signal: stop.signal,
      write: (text) => {
        printed += text;
        stop.abort();
      },
    });
    expect(result.code).toBe(0);
    expect(printed).toContain(PLAIN_HTTP_WARNING);
    expect(printed).toContain("TLS");
    // With a password, the link carries no token.
    expect(printed).not.toContain("token=");
  });

  it("opens the browser only when asked, and never when CI is true", async () => {
    const w = await world();
    studio = await startStudio({ port: 0 }, w.env);
    expect(studio.opened).toBe(false);
    await studio.close();
    studio = await startStudio({ port: 0, open: true }, { ...w.env, CI: "true" });
    expect(w.opened).toEqual([]);
    await studio.close();
    studio = await startStudio({ port: 0, open: true }, w.env);
    expect(w.opened).toHaveLength(1);
  });

  it("hands the opener a private launch file, never the token, and the file opens the studio", async () => {
    const w = await world();
    studio = await startStudio({ port: 0, open: true }, w.env);
    const token = new URL(studio.url).searchParams.get("token") ?? "";
    expect(token).toHaveLength(43);
    const [opened] = w.opened;
    expect(opened).toMatch(/^file:\/\//);
    expect(opened).not.toContain(token);
    expect(opened).not.toContain("token");

    const file = fileURLToPath(opened ?? "");
    if (process.platform !== "win32") {
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect((await stat(dirname(file))).mode & 0o777).toBe(0o700);
    }
    const page = await readFile(file, "utf8");
    const action = /<form id="open" method="post" action="([^"]+)">/.exec(page)?.[1];
    expect(action).toBe(`${studio.address}session`);
    const posted = /name="token" value="([^"]+)"/.exec(page)?.[1];
    expect(posted).toBe(token);
    expect(page).toMatch(/name="launch" value="[0-9a-f-]{36}"/);

    // What the browser sends when the page posts its form from disk.
    const exchange = await postLaunchFile(file);
    expect(exchange.status).toBe(303);
    expect(exchange.headers.get("location")).toBe("/");
    const cookie = (exchange.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie).toBe(`justshipped-studio-${studio.port}=${token}`);
    expect((await fetch(`${studio.address}api/bundles`, { headers: { cookie } })).status).toBe(200);
    // Used once, the launch file is removed.
    await vi.waitFor(() => expect(access(dirname(file))).rejects.toThrow());
  });

  it("removes only the launch file that was used, so a second tab still opens", async () => {
    const w = await world();
    studio = await startStudio({ port: 0 }, w.env);
    await studio.open();
    await studio.open();
    const [first, second] = w.opened.map((url) => fileURLToPath(url));
    expect(first).not.toBe(second);

    expect((await postLaunchFile(first ?? "")).status).toBe(303);
    await vi.waitFor(() => expect(access(dirname(first ?? ""))).rejects.toThrow());
    // The second launch file was not used yet: it is still there and still opens the studio.
    await access(second ?? "");
    // The printed link's trade names no launch file, so it removes none.
    expect((await fetch(studio.url, { redirect: "manual" })).status).toBe(303);
    await access(second ?? "");
    expect((await postLaunchFile(second ?? "")).status).toBe(303);
    await vi.waitFor(() => expect(access(dirname(second ?? ""))).rejects.toThrow());
  });

  it("keeps the studio running when the browser launch fails, and reports it as not opened", async () => {
    const w = await world();
    studio = await startStudio(
      { port: 0, open: true },
      {
        ...w.env,
        opener: (url) => {
          w.opened.push(url);
          throw new Error("no opener here");
        },
      },
    );
    expect(studio.opened).toBe(false);
    const api = `${studio.address}api/bundles`;
    expect(
      (
        await fetch(api, {
          headers: { authorization: `Bearer ${new URL(studio.url).searchParams.get("token")}` },
        })
      ).status,
    ).toBe(200);
    // The launch file written before the failure goes when the studio stops.
    const file = fileURLToPath(w.opened[0] ?? "");
    await studio.close();
    studio = undefined;
    await expect(access(dirname(file))).rejects.toThrow();
  });

  it("removes a launch file nobody opened when the studio stops", async () => {
    const w = await world();
    studio = await startStudio({ port: 0 }, w.env);
    await studio.open();
    const file = fileURLToPath(w.opened[0] ?? "");
    await access(file);
    await studio.close();
    studio = undefined;
    await expect(access(dirname(file))).rejects.toThrow();
  });

  it("prints the URL, and stops when told to", async () => {
    const w = await world();
    const stop = new AbortController();
    let printed = "";
    const done = studioCommand(["--port", "0"], {
      ...w.env,
      signal: stop.signal,
      write: (text) => {
        printed += text;
        stop.abort();
      },
    });
    expect(await done).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(printed).toMatch(
      /Studio is running at http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]{43}\n/,
    );
    expect(printed).not.toContain(PLAIN_HTTP_WARNING);
  });

  it("needs a password to listen beyond this computer, and asks for one on every request", async () => {
    const w = await world();
    const refused = await studioCommand(["--host", "0.0.0.0", "--port", "0"], w.env);
    expect(refused.code).not.toBe(0);
    expect(refused.stderr).toContain("STUDIO_PASSWORD");

    const locked = await world({ STUDIO_PASSWORD: "pebble-studio-pass" });
    studio = await startStudio({ port: 0 }, locked.env);
    expect((await fetch(studio.url)).status).toBe(401);
    const allowed = await fetch(studio.url, {
      headers: { authorization: "Bearer pebble-studio-pass" },
    });
    expect(allowed.status).toBe(200);
  });

  it("refuses a bad option and a port that is taken", async () => {
    const w = await world();
    expect((await studioCommand(["--port", "pebble"], w.env)).stderr).toContain("--port");
    expect((await studioCommand(["--nope"], w.env)).code).not.toBe(0);
    studio = await startStudio({ port: 0 }, w.env);
    const taken = await studioCommand(["--port", String(studio.port)], w.env);
    expect(taken.code).not.toBe(0);
    expect(taken.stderr).toContain("already in use");
  });
});

describe("uiAssets", () => {
  it("decodes the files a build embedded", async () => {
    const assets = await uiAssets({
      "index.html": Buffer.from("<p>Pebble</p>").toString("base64"),
    });
    expect(new TextDecoder().decode(assets["index.html"])).toBe("<p>Pebble</p>");
  });
});
