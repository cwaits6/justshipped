// SPDX-License-Identifier: Apache-2.0
// Records a configured flow on a small Pebble fixture app with the real Chromium: run by the
// `screenshot-capture` CI job, which installs the browser. Its file name keeps it out of the
// main Vitest run.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Ctx, DemoStep } from "@justshipped/sdk";
import { afterAll, beforeAll, expect, it } from "vitest";
import { playwrightRenderer } from "../index";

const EMAIL = "demo@pebble.example.com";
const PASSWORD = "pebble-demo-password";
const SESSION = "session=pebble-demo";

let server: Server;
let other: Server;
let base: string;
let otherBase: string;
/** Requests that reached the second server, which stands for an address off the preview. */
let reachedOther = 0;
/** Habits the flow made, as the fixture app saw them. */
const made: string[] = [];

const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>Pebble</title></head><body style="margin:0;font-family:sans-serif">${body}</body></html>`;

beforeAll(async () => {
  other = createServer((_req, res) => {
    reachedOther++;
    res.end("tracker");
  });
  await new Promise<void>((done) => other.listen(0, "127.0.0.1", done));
  // The same computer under another name is another origin.
  otherBase = `http://localhost:${(other.address() as AddressInfo).port}`;
  server = createServer((req, res) => {
    const html = (status: number, text: string, headers: Record<string, string> = {}) => {
      res.writeHead(status, { "content-type": "text/html; charset=utf-8", ...headers });
      res.end(text);
    };
    const signedIn = (req.headers.cookie ?? "").includes(SESSION);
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
    if (req.url === "/login") {
      return html(
        200,
        page(
          '<form method="post" action="/login"><input type="email" name="email"><input type="password" name="password"><button>Sign in</button></form>',
        ),
      );
    }
    if (req.method === "POST" && req.url === "/habits") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        made.push(new URLSearchParams(body).get("name") ?? "");
        html(303, "", { location: "/habits" });
      });
      return;
    }
    if (req.url === "/habits") {
      if (!signedIn) return html(302, "", { location: "/login" });
      return html(
        200,
        page(
          `<main style="padding:24px;background:#e8f6ef;min-height:200vh"><h1>Your habits</h1><ul>${made
            .map((name) => `<li>${name.replace(/[<>&]/g, "")}</li>`)
            .join(
              "",
            )}</ul><form method="post" action="/habits"><input name="name" placeholder="New habit"><button data-testid="add-habit">Add habit</button></form><img src="${otherBase}/pixel.gif"><script src="${otherBase}/tracker.js"></script></main>`,
        ),
      );
    }
    if (req.url === "/help") {
      return html(
        200,
        page(`<a id="help" href="${otherBase}/help" target="_blank">Help in a new window</a>`),
      );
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

function recordFlow(steps: DemoStep[], maxMs = 15_000) {
  const env: Record<string, string> = {
    PREVIEW_URL: base,
    DEMO_EMAIL: EMAIL,
    DEMO_PASSWORD: PASSWORD,
  };
  const ctx: Ctx = {
    cwd: process.cwd(),
    fetch: () => Promise.reject(new Error("the recording does not fetch")),
    env: (name) => env[name],
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
  const settings = playwrightRenderer.settings.parse({
    base_url_env: "PREVIEW_URL",
    login: { url_path: "/login", email_env: "DEMO_EMAIL", password_env: "DEMO_PASSWORD" },
  });
  const record = playwrightRenderer.record;
  if (record === undefined) throw new Error("the renderer cannot record");
  return record(
    ctx,
    { steps, width: 1080, height: 1920, maxMs, site: "https://pebble.example.com" },
    settings,
  );
}

it("records the new-habit flow of the Pebble fixture app, logged in, as a WebM", async () => {
  const result = await recordFlow([
    { goto: "/habits" },
    { fill: { selector: 'input[name="name"]', value: "Drink water" } },
    { wait: 300 },
    { click: "data-testid=add-habit" },
    { scroll: 200 },
  ]);
  // A WebM starts with the EBML header.
  expect(Buffer.from(result.webm.subarray(0, 4)).toString("hex")).toBe("1a45dfa3");
  expect(result.webm.byteLength).toBeGreaterThan(1000);
  expect(result.durationMs).toBeGreaterThanOrEqual(500);
  expect(result.durationMs).toBeLessThanOrEqual(15_000);
  // The last element touched was the button.
  expect(result.focus?.x).toBeGreaterThan(0);
  expect(result.focus?.x).toBeLessThan(1);
  expect(result.focus?.y).toBeGreaterThan(0);
  expect(result.focus?.y).toBeLessThan(1);
  expect(made).toEqual(["Drink water"]);
  // The page's image and script on another origin were never requested.
  expect(reachedOther).toBe(0);
});

it("stops a flow whose popup goes to another origin, before the request is sent", async () => {
  const before = reachedOther;
  await expect(recordFlow([{ goto: "/help" }, { click: "#help" }, { wait: 1500 }])).rejects.toThrow(
    /left the preview's origin/,
  );
  expect(reachedOther).toBe(before);
});

it("holds a flow to its time limit", async () => {
  // A wait is cut at the limit.
  const result = await recordFlow([{ goto: "/habits" }, { wait: 5000 }], 2000);
  expect(result.durationMs).toBeLessThanOrEqual(2000);
  // A step still waiting at the limit fails the flow.
  await expect(recordFlow([{ goto: "/habits" }, { click: "#never-there" }], 2000)).rejects.toThrow(
    /^Recording the demo failed/,
  );
});

it("fails a flow whose element is not there, naming no typed value", async () => {
  await expect(
    recordFlow([{ goto: "/habits" }, { fill: { selector: "#missing", value: "secret-ish" } }]),
  ).rejects.toThrow(/^Recording the demo failed/);
  await expect(
    recordFlow([{ goto: "/habits" }, { fill: { selector: "#missing", value: "secret-ish" } }]),
  ).rejects.not.toThrow(/secret-ish/);
});
