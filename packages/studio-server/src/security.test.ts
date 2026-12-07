// SPDX-License-Identifier: Apache-2.0
import { mkdir, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createStudioApp } from "./app";
import { StudioStartError } from "./errors";
import { isLoopbackHost } from "./security";
import { json, TEST_TOKEN, type TestStudio, testStudio, VERSION } from "./test-helpers";

let studio: TestStudio | undefined;
afterEach(async () => {
  await studio?.cleanup();
  studio = undefined;
});

const basic = (password: string) => `Basic ${btoa(`pebble:${password}`)}`;

describe("starting", () => {
  it("refuses a non-loopback host with no password", () => {
    const start = (password?: string) =>
      createStudioApp({
        cwd: "/repo",
        config: Config.parse({}),
        plugins: [],
        assets: {},
        host: "0.0.0.0",
        password,
      });
    expect(() => start()).toThrow(StudioStartError);
    expect(() => start("")).toThrow(StudioStartError);
    expect(() => start("open sesame")).not.toThrow();
  });

  it("knows loopback addresses", () => {
    for (const host of ["127.0.0.1", "127.8.0.1", "localhost", "::1", "[::1]"]) {
      expect(isLoopbackHost(host)).toBe(true);
    }
    for (const host of ["0.0.0.0", "192.168.1.20", "pebble.example.com", "::"]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
  });
});

describe("password", () => {
  it("answers 401 without the right password and 200 with it, on every route", async () => {
    studio = await testStudio({ host: "0.0.0.0", password: "open sesame" });
    const get = (path: string, authorization?: string) =>
      studio?.app.request(path, { headers: authorization ? { authorization } : {} });

    const none = await get("/api/bundles");
    expect(none?.status).toBe(401);
    expect(none?.headers.get("www-authenticate")).toMatch(/^Basic /);
    expect((await get("/api/bundles", basic("wrong")))?.status).toBe(401);
    expect((await get("/api/bundles", "Bearer wrong"))?.status).toBe(401);
    expect((await get("/", basic("wrong")))?.status).toBe(401);

    expect((await get("/api/bundles", basic("open sesame")))?.status).toBe(200);
    expect((await get("/api/bundles", "Bearer open sesame"))?.status).toBe(200);
    expect((await get("/", basic("open sesame")))?.status).toBe(200);
  });

  it("puts no session token in play when a password is set", async () => {
    studio = await testStudio({ host: "0.0.0.0", password: "open sesame", token: undefined });
    const page = await studio.rawApp.request(`/?token=${TEST_TOKEN}`, {
      headers: { authorization: "Bearer open sesame" },
    });
    expect(page.status).toBe(200);
    expect(page.headers.get("set-cookie")).toBeNull();
    const api = await studio.rawApp.request("/api/bundles", {
      headers: { authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(api.status).toBe(401);
  });
});

describe("session token", () => {
  const cookieOf = (response: Response) => response.headers.get("set-cookie") ?? "";

  it("refuses to start with neither a password nor a session token", () => {
    const start = (token?: string) =>
      createStudioApp({ cwd: "/repo", config: Config.parse({}), plugins: [], assets: {}, token });
    expect(() => start()).toThrow(StudioStartError);
    expect(() => start("")).toThrow(StudioStartError);
    expect(() => start(TEST_TOKEN)).not.toThrow();
  });

  it("answers 401 on loopback to an API request with no session token", async () => {
    studio = await testStudio();
    for (const path of ["/api/bundles", "/api/config", "/api", `/api/bundles/${VERSION}`]) {
      const response = await studio.rawApp.request(path);
      expect(response.status, path).toBe(401);
      // No browser password prompt: the studio link is the way in.
      expect(response.headers.get("www-authenticate"), path).toBeNull();
    }
    const patch = await studio.rawApp.request("/api/config", json("PATCH", { app: { name: "x" } }));
    expect(patch.status).toBe(401);
    // The UI's own files hold no data and load without it.
    expect((await studio.rawApp.request("/")).status).toBe(200);
  });

  it("trades the token in the link for a cookie and sends the browser to the clean address", async () => {
    studio = await testStudio({ port: 4680 });
    const host = { host: "127.0.0.1:4680" };
    const opened = await studio.rawApp.request(`/?token=${TEST_TOKEN}`, { headers: host });
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toBe("/");
    expect(opened.headers.get("cache-control")).toBe("no-store");
    const cookie = cookieOf(opened);
    expect(cookie).toMatch(new RegExp(`^justshipped-studio-4680=${TEST_TOKEN};`));
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=Strict/);
    expect(cookie).toMatch(/; Path=\//);

    const deep = await studio.rawApp.request(`/releases/1.1.0?keep=1&token=${TEST_TOKEN}`, {
      headers: host,
    });
    expect(deep.status).toBe(303);
    expect(deep.headers.get("location")).toBe("/releases/1.1.0?keep=1");
  });

  it("keeps the redirect on the studio for a path that starts with two slashes", async () => {
    studio = await testStudio({ port: 4680 });
    const host = { host: "127.0.0.1:4680" };
    for (const path of [
      "//pebble.example.com/x",
      "/\\pebble.example.com/x",
      "///pebble.example.com/x",
    ]) {
      const response = await studio.rawApp.request(
        `http://127.0.0.1:4680${path}?token=${TEST_TOKEN}`,
        { headers: host },
      );
      expect(response.status, path).toBe(303);
      expect(response.headers.get("location"), path).toBe("/pebble.example.com/x");
    }
  });

  it("trades a token posted by the launch file for a cookie", async () => {
    let sessions = 0;
    const launches: (string | undefined)[] = [];
    studio = await testStudio({
      port: 4680,
      onSession: (launch) => {
        sessions += 1;
        launches.push(launch);
      },
    });
    const post = (token: string, headers: Record<string, string> = {}, launch?: string) =>
      studio?.rawApp.request("http://127.0.0.1:4680/session", {
        method: "POST",
        headers: {
          host: "127.0.0.1:4680",
          "content-type": "application/x-www-form-urlencoded",
          ...headers,
        },
        body: new URLSearchParams(launch === undefined ? { token } : { token, launch }).toString(),
      });
    // A file opened from disk: the browser sends `Origin: null` and calls it cross-site.
    const fromFile = { origin: "null", "sec-fetch-site": "cross-site" };
    const wrong = await post("wrong", fromFile);
    expect(wrong?.status).toBe(401);
    expect(wrong?.headers.get("set-cookie")).toBeNull();
    expect(sessions).toBe(0);

    const opened = await post(TEST_TOKEN, fromFile);
    expect(opened?.status).toBe(303);
    expect(opened?.headers.get("location")).toBe("/");
    expect(opened?.headers.get("cache-control")).toBe("no-store");
    expect(cookieOf(opened as Response)).toMatch(
      new RegExp(`^justshipped-studio-4680=${TEST_TOKEN}; Path=/; HttpOnly; SameSite=Strict`),
    );
    expect(sessions).toBe(1);
    // The launch id the form posted reaches the caller, so it can remove that file alone.
    expect((await post(TEST_TOKEN, fromFile, "launch-2"))?.status).toBe(303);
    expect(launches).toEqual([undefined, "launch-2"]);

    // Another site's page still cannot post here, and `null` opens nothing else.
    expect((await post(TEST_TOKEN, { origin: "https://evil.example.com" }))?.status).toBe(403);
    const api = await studio.rawApp.request("/api/bundles", {
      method: "POST",
      headers: { host: "127.0.0.1:4680", origin: "null", authorization: `Bearer ${TEST_TOKEN}` },
    });
    expect(api.status).toBe(403);
    // A body far larger than a token is refused before it is read.
    expect((await post("x".repeat(8192), fromFile))?.status).toBe(413);
  });

  it("accepts the session as the cookie or as a bearer token", async () => {
    studio = await testStudio();
    const get = (headers: Record<string, string>) =>
      studio?.rawApp.request("/api/bundles", { headers });
    expect((await get({ cookie: `justshipped-studio=${TEST_TOKEN}` }))?.status).toBe(200);
    expect((await get({ authorization: `Bearer ${TEST_TOKEN}` }))?.status).toBe(200);
  });

  it("refuses a wrong token in the link, the cookie and the bearer header", async () => {
    studio = await testStudio();
    const get = (headers: Record<string, string>) =>
      studio?.rawApp.request("/api/bundles", { headers });
    expect((await get({ cookie: "justshipped-studio=wrong" }))?.status).toBe(401);
    expect((await get({ cookie: `justshipped-studio-9999=${TEST_TOKEN}` }))?.status).toBe(401);
    expect((await get({ authorization: "Bearer wrong" }))?.status).toBe(401);
    expect((await get({ authorization: `Basic ${btoa(`pebble:${TEST_TOKEN}`)}` }))?.status).toBe(
      401,
    );
    const link = await studio.rawApp.request("/?token=wrong");
    expect(link.status).toBe(401);
    expect(link.headers.get("set-cookie")).toBeNull();
  });
});

describe("framing", () => {
  it("tells the browser not to show the studio inside another page", async () => {
    studio = await testStudio({ port: 4680 });
    const host = { host: "127.0.0.1:4680" };
    const responses = [
      await studio.rawApp.request("/", { headers: host }),
      await studio.rawApp.request("/releases/1.1.0/review", {
        headers: { ...host, "sec-fetch-site": "cross-site", "sec-fetch-dest": "iframe" },
      }),
      await studio.app.request("/api/bundles", { headers: host }),
      await studio.rawApp.request("/api/bundles", { headers: host }),
      await studio.app.request("/api/bundles", { headers: { host: "evil.example.com" } }),
      await studio.rawApp.request(`/?token=${TEST_TOKEN}`, { headers: host }),
    ];
    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 401, 403, 303]);
    for (const response of responses) {
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
    const file = await studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
      headers: host,
    });
    expect(file.headers.get("content-security-policy")).toBe(
      "default-src 'none'; sandbox; frame-ancestors 'none'",
    );
  });
});

describe("Host and Origin", () => {
  it("refuses a foreign Origin", async () => {
    studio = await testStudio({ port: 4680 });
    const request = (origin: string) =>
      studio?.app.request("/api/bundles", { headers: { host: "127.0.0.1:4680", origin } });
    expect((await request("https://evil.example.com"))?.status).toBe(403);
    expect((await request("http://127.0.0.1:9999"))?.status).toBe(403);
    expect((await request("null"))?.status).toBe(403);
    expect((await request("http://127.0.0.1:4680"))?.status).toBe(200);
    expect((await request("http://localhost:4680"))?.status).toBe(200);
  });

  it("refuses an Origin on another port when no port is given", async () => {
    studio = await testStudio();
    const request = (host: string, origin: string) =>
      studio?.app.request("/api/bundles", { headers: { host, origin } });
    expect((await request("127.0.0.1:4680", "http://localhost:9999"))?.status).toBe(403);
    expect((await request("127.0.0.1:4680", "http://localhost"))?.status).toBe(403);
    expect((await request("127.0.0.1:4680", "http://localhost:4680"))?.status).toBe(200);
    // Behind a proxy that ends TLS, `Host` has no port and means the Origin's default.
    expect((await request("localhost", "https://localhost"))?.status).toBe(200);
  });

  it("reads an Origin's port under the Origin's own scheme", async () => {
    studio = await testStudio({ port: 443 });
    const request = (origin: string) =>
      studio?.app.request("/api/bundles", { headers: { host: "localhost:443", origin } });
    expect((await request("https://localhost:80"))?.status).toBe(403);
    expect((await request("http://localhost"))?.status).toBe(403);
    expect((await request("https://localhost"))?.status).toBe(200);
  });

  it("accepts the loopback address it is bound to", async () => {
    studio = await testStudio({ host: "127.0.0.2" });
    const request = (host: string) => studio?.app.request("/api/bundles", { headers: { host } });
    expect((await request("127.0.0.2:4680"))?.status).toBe(200);
    expect((await request("127.0.0.3:4680"))?.status).toBe(403);
  });

  it("refuses a foreign Host, which is what a re-pointed DNS name sends", async () => {
    studio = await testStudio();
    const request = (host: string) => studio?.app.request("/api/bundles", { headers: { host } });
    expect((await request("evil.example.com"))?.status).toBe(403);
    expect((await request("127.0.0.1.evil.example.com:4680"))?.status).toBe(403);
    expect((await request("localhost:4680"))?.status).toBe(200);
    expect((await request("[::1]:4680"))?.status).toBe(200);
  });

  it("accepts its own name on a non-loopback host", async () => {
    studio = await testStudio({
      host: "0.0.0.0",
      password: "open sesame",
      allowedHosts: ["studio.pebble.example.com"],
    });
    const request = (host: string) =>
      studio?.app.request("/api/bundles", {
        headers: { host, authorization: "Bearer open sesame" },
      });
    expect((await request("studio.pebble.example.com"))?.status).toBe(200);
    expect((await request("other.example.com"))?.status).toBe(403);
  });

  it("reads a Host with no port as the proxy's 443 for a name given with :443", async () => {
    studio = await testStudio({
      port: 4800,
      allowedHosts: ["studio.pebble.example.com:443", "plain.pebble.example.com:80"],
    });
    const request = (host: string, origin?: string) =>
      studio?.app.request("/api/bundles", {
        headers: origin === undefined ? { host } : { host, origin },
      });
    const proxy = "https://studio.pebble.example.com";
    expect((await request("studio.pebble.example.com"))?.status).toBe(200);
    expect((await request("studio.pebble.example.com", proxy))?.status).toBe(200);
    expect((await request("studio.pebble.example.com:443"))?.status).toBe(200);
    expect((await request("studio.pebble.example.com:80"))?.status).toBe(403);
    expect((await request("studio.pebble.example.com:8443"))?.status).toBe(403);
    // The Origin still has to name the port given: a plain-HTTP page is not the proxy's.
    expect(
      (await request("studio.pebble.example.com", "http://studio.pebble.example.com"))?.status,
    ).toBe(403);
    expect((await request("plain.pebble.example.com"))?.status).toBe(200);
    expect((await request("plain.pebble.example.com:8080"))?.status).toBe(403);
  });

  it("accepts a TLS proxy's name it is told of, on the proxy's port", async () => {
    studio = await testStudio({
      port: 4800,
      allowedHosts: ["studio.pebble.example.com", "review.pebble.example.com:8443"],
    });
    const request = (host: string, origin?: string) =>
      studio?.app.request("/api/bundles", {
        headers: origin === undefined ? { host } : { host, origin },
      });
    const proxy = "https://studio.pebble.example.com";
    expect((await request("studio.pebble.example.com", proxy))?.status).toBe(200);
    expect((await request("studio.pebble.example.com:443"))?.status).toBe(200);
    expect((await request("studio.pebble.example.com:80"))?.status).toBe(200);
    // A proxy that passes the studio's own address on keeps the browser's Origin.
    expect((await request("127.0.0.1:4800", proxy))?.status).toBe(200);
    // A name given with a port matches that port only.
    expect((await request("review.pebble.example.com:8443"))?.status).toBe(200);
    expect(
      (await request("127.0.0.1:4800", "https://review.pebble.example.com:8443"))?.status,
    ).toBe(200);
    expect((await request("review.pebble.example.com"))?.status).toBe(403);
    expect((await request("127.0.0.1:4800", "https://review.pebble.example.com"))?.status).toBe(
      403,
    );
    // Loopback names still need the studio's own port.
    expect((await request("127.0.0.1:9999"))?.status).toBe(403);
    expect((await request("127.0.0.1:4800", "http://localhost:9999"))?.status).toBe(403);
  });
});

describe("bundle paths", () => {
  it("refuses a path that would leave the bundle", async () => {
    studio = await testStudio();
    await writeFile(join(studio.cwd, "secret.txt"), "outside the bundle");
    await symlink(join(studio.cwd, "secret.txt"), join(studio.dir, "link.txt"));
    const files = `/api/bundles/${VERSION}/files`;
    for (const path of [
      `${files}/..%2F..%2Fsecret.txt`,
      `${files}/social/..%2F..%2F..%2Fsecret.txt`,
      `${files}/..%5C..%5Csecret.txt`,
      `${files}/link.txt`,
    ]) {
      const read = await studio.app.request(path);
      expect(read.status, path).toBe(400);
      const write = await studio.app.request(path, { method: "PUT", body: "x" });
      expect([400, 404], path).toContain(write.status);
    }
    // Dot segments are resolved by the URL itself, so this never reaches a bundle route.
    expect((await studio.app.request(`${files}/../../../secret.txt`)).status).toBe(404);
    expect((await studio.app.request("/api/bundles/..%2F..")).status).toBe(404);
  });
});

describe("cross-site requests and body size", () => {
  it("refuses an API request the browser marks as from another site", async () => {
    studio = await testStudio();
    const request = (site: string) =>
      studio?.app.request(`/api/bundles/${VERSION}/files/changelog.md`, {
        headers: { "sec-fetch-site": site },
      });
    expect((await request("cross-site"))?.status).toBe(403);
    expect((await request("same-site"))?.status).toBe(403);
    expect((await request("same-origin"))?.status).toBe(200);
    expect((await request("none"))?.status).toBe(200);
    // A link from another site still opens the UI itself.
    const page = await studio.app.request("/", { headers: { "sec-fetch-site": "cross-site" } });
    expect(page.status).toBe(200);
  });

  it("refuses a request body over the limit before reading it all", async () => {
    studio = await testStudio();
    const big = "x".repeat(5 * 1024 * 1024);
    const put = await studio.app.request(`/api/bundles/${VERSION}/files/changelog.md`, {
      method: "PUT",
      body: big,
    });
    expect(put.status).toBe(413);
    const patch = await studio.app.request(
      `/api/bundles/${VERSION}/overrides`,
      json("PATCH", { add: [{ kind: "text", target: "post.md", value: big }] }),
    );
    expect(patch.status).toBe(413);
  });
});

describe("bundle folders", () => {
  it("refuses a version folder that is a symlink", async () => {
    studio = await testStudio();
    const outside = `${studio.cwd}/elsewhere`;
    await mkdir(outside);
    await rename(studio.dir, join(outside, VERSION));
    await symlink(join(outside, VERSION), studio.dir);
    const read = await studio.app.request(`/api/bundles/${VERSION}`);
    expect(read.status).toBe(400);
    const write = await studio.app.request(`/api/bundles/${VERSION}/files/post.md`, {
      method: "PUT",
      body: "changed",
    });
    expect(write.status).toBe(400);
  });
});
