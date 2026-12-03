// SPDX-License-Identifier: Apache-2.0
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Ctx } from "@justshipped/sdk";
import { afterAll, beforeAll, expect, it } from "vitest";
import { playwrightRenderer } from "../index";

const EMAIL = "demo@pebble.example.com";
const PASSWORD = "pebble-demo-password";
const SESSION = "session=pebble-demo";

const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Pebble</title></head><body style="margin:0;font-family:sans-serif">${body}</body></html>`;
const LOGIN = page(
  '<form method="post" action="/login"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>',
);
const WEEKLY = page(
  '<main style="background:#0b6;height:100vh"><h1>Your week in Pebble</h1></main>',
);

let server: Server;
let other: Server;
let base: string;
/** Requests that reached the second server, which stands for an address off the preview. */
let reachedOther = 0;
/** Requests for the route that carried the session cookie. */
let signedIn = 0;
/** Requests for the route that carried the cookie the redirect to it set. */
let viaRedirect = 0;

beforeAll(async () => {
  other = createServer((_req, res) => {
    reachedOther++;
    res.end("private");
  });
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  // The same computer under another name is another origin.
  const otherBase = `http://localhost:${(other.address() as AddressInfo).port}`;
  server = createServer((req, res) => {
    const html = (status: number, text: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(text);
    };
    if (req.method === "POST" && req.url === "/login") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        const form = new URLSearchParams(body);
        const ok = form.get("email") === EMAIL && form.get("password") === PASSWORD;
        if (ok) html(303, "", { location: "/", "set-cookie": `${SESSION}; Path=/; HttpOnly` });
        else html(401, page("Wrong email or password"));
      });
      return;
    }
    if (req.url === "/login") return html(200, LOGIN);
    if (req.url === "/habits") {
      return html(302, "", { location: "/habits/weekly", "set-cookie": "via=habits; Path=/" });
    }
    if (req.url === "/away") return html(302, "", { location: `${otherBase}/private` });
    if (req.url === "/away-later") return html(302, "", { location: "/away" });
    if (req.url === "/away-by-script") {
      return html(200, page(`<script>location.href = "${otherBase}/private"</script>`));
    }
    if (req.url === "/habits/weekly") {
      if (!(req.headers.cookie ?? "").includes(SESSION)) return html(401, page("Sign in first"));
      signedIn++;
      if ((req.headers.cookie ?? "").includes("via=habits")) viaRedirect++;
      return html(200, WEEKLY);
    }
    return html(200, page("Pebble"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((done) => server?.close(done));
  await new Promise((done) => other?.close(done));
});

function render(route: string) {
  const env: Record<string, string> = {
    PREVIEW_URL: base,
    DEMO_EMAIL: EMAIL,
    DEMO_PASSWORD: PASSWORD,
  };
  const ctx: Ctx = {
    cwd: process.cwd(),
    fetch: () => Promise.reject(new Error("the capture does not fetch")),
    env: (name) => env[name],
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const settings = playwrightRenderer.settings.parse({
    base_url_env: "PREVIEW_URL",
    login: { url_path: "/login", email_env: "DEMO_EMAIL", password_env: "DEMO_PASSWORD" },
  });
  return playwrightRenderer.render(
    ctx,
    {
      template: "screenshot",
      fields: { route, site: "https://pebble.example.com" },
      width: 1280,
      height: 800,
    },
    settings,
  );
}

it("logs in and captures a route of a local site in Chromium", async () => {
  const { files } = await render("/habits/weekly");
  const bytes = Buffer.from(files[0]?.bytes ?? []);
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  // IHDR: width and height, 1280x800 at 2x.
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([2560, 1600]);
  expect(signedIn).toBe(1);
});

it("follows a redirect that stays on the preview", async () => {
  const before = signedIn;
  const { files } = await render("/habits");
  expect(
    Buffer.from(files[0]?.bytes ?? [])
      .subarray(1, 4)
      .toString(),
  ).toBe("PNG");
  expect(signedIn).toBe(before + 1);
  expect(viaRedirect).toBe(1);
});

it.each(["/away", "/away-later", "/away-by-script"])(
  "refuses %s, which leaves the preview, without a request to where it leads",
  async (route) => {
    await expect(render(route)).rejects.toThrow(/route left the preview's origin/);
    expect(reachedOther).toBe(0);
  },
);
