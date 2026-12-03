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
let base: string;
/** Requests for the route that carried the session cookie. */
let signedIn = 0;

beforeAll(async () => {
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
    if (req.url === "/habits/weekly") {
      if (!(req.headers.cookie ?? "").includes(SESSION)) return html(401, page("Sign in first"));
      signedIn++;
      return html(200, WEEKLY);
    }
    return html(200, page("Pebble"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise((done) => server?.close(done));
});

it("logs in and captures a route of a local site in Chromium", async () => {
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
  const { files } = await playwrightRenderer.render(
    ctx,
    {
      template: "screenshot",
      fields: { route: "/habits/weekly", site: "https://pebble.example.com" },
      width: 1280,
      height: 800,
    },
    settings,
  );
  const bytes = Buffer.from(files[0]?.bytes ?? []);
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  // IHDR: width and height, 1280x800 at 2x.
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([2560, 1600]);
  expect(signedIn).toBe(1);
});
