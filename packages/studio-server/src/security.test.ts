// SPDX-License-Identifier: Apache-2.0
import { mkdir, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Config } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createStudioApp } from "./app";
import { StudioStartError } from "./errors";
import { isLoopbackHost } from "./security";
import { json, type TestStudio, testStudio, VERSION } from "./test-helpers";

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

  it("asks for no password on loopback when none is set", async () => {
    studio = await testStudio();
    expect((await studio.app.request("/api/bundles")).status).toBe(200);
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
