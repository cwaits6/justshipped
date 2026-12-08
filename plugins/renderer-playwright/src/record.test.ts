// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Ctx, DemoJob, DemoStep } from "@justshipped/sdk";
import { afterEach, describe, expect, it } from "vitest";
import { createPlaywrightRenderer } from "./index";
import type { BrowserLike, PageLike, RouteLike } from "./load";
import { focusOf } from "./record";

const PREVIEW = "https://preview.pebble.example.com/pr-12";
const SITE = "https://pebble.example.com";
const EMAIL = "demo@pebble.example.com";
const PASSWORD = "correct-horse-battery";
const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);

interface FakeOptions {
  /** Where each `goto` lands, when not where it was sent. */
  redirect?: (url: string) => string;
  /** Requests the page makes after each goto, as the page's own subresources. */
  subresources?: string[];
  /** Thrown by `click` or `fill`. */
  fail?: string;
  /** How long `click` takes. */
  clickMs?: number;
  /** Where a popup that `click` opens goes. */
  popup?: string;
}

const folders: string[] = [];
afterEach(async () => {
  for (const dir of folders.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A browser that records what was asked of it and writes a fake video. No browser is started. */
function fakeBrowser(options: FakeOptions = {}) {
  const calls: string[] = [];
  const contexts: Record<string, unknown>[] = [];
  const requests: { url: string; outcome: string }[] = [];
  let closedContexts = 0;
  type Handler = (route: RouteLike) => Promise<void>;
  const newPage = (
    context: Record<string, unknown>,
    handler: () => Handler | undefined,
    popup: () => Promise<PageLike>,
  ): PageLike => {
    let at = "about:blank";
    const send = async (url: string, navigation: boolean, location = url) => {
      let outcome = "";
      await handler()?.({
        request: () => ({
          url: () => url,
          isNavigationRequest: () => navigation,
          frame: () => ({ parentFrame: () => null, page: () => page }),
        }),
        async fetch() {
          const redirected = location !== url;
          return {
            status: () => (redirected ? 302 : 200),
            headers: (): Record<string, string> => (redirected ? { location } : {}),
          };
        },
        async fulfill(answer) {
          outcome = "response" in answer ? "fulfilled" : "answered empty";
        },
        async abort() {
          outcome = "aborted";
        },
        async continue() {
          outcome = "continued";
        },
      });
      requests.push({ url, outcome });
      return outcome;
    };
    const video = context.recordVideo as { dir: string } | undefined;
    const page: PageLike = {
      async route() {
        throw new Error("a demo holds the whole context, not one page");
      },
      async goto(url) {
        calls.push(`goto ${url}`);
        const outcome = await send(url, true, options.redirect?.(url) ?? url);
        if (outcome === "aborted") throw new Error(`page.goto: net::ERR_BLOCKED_BY_CLIENT`);
        at = url;
        for (const sub of options.subresources ?? []) await send(sub, false);
      },
      async fill(selector, value) {
        calls.push(`login fill ${selector} ${value}`);
      },
      async press(selector, key) {
        calls.push(`press ${selector} ${key}`);
      },
      async waitForLoadState() {},
      url: () => at,
      async screenshot() {
        return new Uint8Array();
      },
      locator(selector) {
        return {
          first: () => ({
            async scrollIntoViewIfNeeded() {
              calls.push(`into view ${selector}`);
            },
            async boundingBox() {
              return { x: 100, y: 300, width: 200, height: 40 };
            },
            async click() {
              if (options.clickMs) await new Promise((done) => setTimeout(done, options.clickMs));
              if (options.fail) throw new Error(options.fail);
              calls.push(`click ${selector}`);
              if (options.popup !== undefined) {
                const opened = await popup();
                await opened.goto(options.popup).catch(() => {});
              }
            },
            async fill(value) {
              if (options.fail) throw new Error(options.fail);
              calls.push(`fill ${selector} ${value}`);
            },
          }),
        };
      },
      mouse: {
        async wheel(_x, y) {
          calls.push(`scroll ${y}`);
        },
      },
      async waitForTimeout(ms) {
        calls.push(`wait ${ms}`);
      },
      viewportSize: () => context.viewport as { width: number; height: number },
      video: () =>
        video === undefined
          ? null
          : {
              async path() {
                const file = join(video.dir, "page.webm");
                await mkdir(video.dir, { recursive: true });
                await writeFile(file, WEBM);
                return file;
              },
            },
    };
    return page;
  };
  const browser: BrowserLike = {
    async newContext(context = {}) {
      contexts.push(context);
      let handler: Handler | undefined;
      const open = async (): Promise<PageLike> => newPage(context, () => handler, open);
      return {
        setDefaultTimeout() {},
        newPage: open,
        async route(_url, added) {
          handler = added;
        },
        async routeWebSocket() {},
        storageState: async () => ({ cookies: [{ name: "session" }] }),
        async close() {
          closedContexts++;
        },
      };
    },
    async close() {},
  };
  return { browser, calls, contexts, requests, closedContexts: () => closedContexts };
}

const ENV = { PREVIEW_URL: PREVIEW, DEMO_EMAIL: EMAIL, DEMO_PASSWORD: PASSWORD };

function ctxWith(env: Record<string, string>): Ctx {
  return {
    cwd: "/repo",
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: (name) => env[name],
    signal: new AbortController().signal,
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  };
}

async function run(
  steps: DemoStep[],
  options: FakeOptions = {},
  over: Partial<DemoJob> = {},
  env: Record<string, string> = ENV,
) {
  const fake = fakeBrowser(options);
  let made: string | undefined;
  const renderer = createPlaywrightRenderer({
    launch: async () => fake.browser,
    tempDir: async () => {
      made = await mkdtemp(join(tmpdir(), "demo-test-"));
      folders.push(made);
      return made;
    },
  });
  const settings = renderer.settings.parse({
    base_url_env: "PREVIEW_URL",
    login: { url_path: "/login", email_env: "DEMO_EMAIL", password_env: "DEMO_PASSWORD" },
  });
  const record = renderer.record;
  if (record === undefined) throw new Error("no record");
  const job: DemoJob = { steps, width: 1080, height: 1920, maxMs: 8000, site: SITE, ...over };
  const result = record(ctxWith(env), job, settings);
  return { fake, result, folder: () => made };
}

describe("recording a demo", () => {
  it("logs in unrecorded, then runs the steps in order on the preview and returns the WebM", async () => {
    const { fake, result, folder } = await run([
      { goto: "/habits" },
      { fill: { selector: 'input[name="name"]', value: "Drink water" } },
      { wait: 400 },
      { click: "role=button[name='Add habit']" },
      { scroll: 300 },
    ]);
    const recorded = await result;
    expect(recorded.webm).toEqual(WEBM);
    expect(recorded.durationMs).toBeGreaterThanOrEqual(500);
    expect(recorded.durationMs).toBeLessThanOrEqual(8000);
    expect(fake.calls).toEqual([
      `goto ${PREVIEW}/login`,
      `login fill input[type="email"], input[name="email"] ${EMAIL}`,
      `login fill input[type="password"] ${PASSWORD}`,
      'press input[type="password"] Enter',
      `goto ${PREVIEW}/habits`,
      'into view input[name="name"]',
      'fill input[name="name"] Drink water',
      "wait 400",
      "into view role=button[name='Add habit']",
      "click role=button[name='Add habit']",
      "scroll 300",
      "wait 300",
    ]);
    // The login context records nothing; the recording gets its cookies, at the clip's size.
    expect(fake.contexts[0]).not.toHaveProperty("recordVideo");
    expect(fake.contexts[1]).toMatchObject({
      viewport: { width: 540, height: 960 },
      deviceScaleFactor: 2,
      serviceWorkers: "block",
      recordVideo: { size: { width: 1080, height: 1920 } },
      storageState: { cookies: [{ name: "session" }] },
    });
    expect(fake.closedContexts()).toBeGreaterThanOrEqual(2);
    // The temp folder is gone.
    const dir = folder();
    expect(dir).toBeDefined();
    await expect(readdir(dir as string)).rejects.toThrow();
  });

  it("answers the centre of the last element touched as the focus", async () => {
    const { result } = await run([{ goto: "/habits" }, { click: "#add" }]);
    // The box 100,300 200x40 in a 540x960 viewport.
    expect((await result).focus).toEqual({ x: 200 / 540, y: 320 / 960 });
    expect(
      focusOf(
        { viewportSize: () => ({ width: 100, height: 100 }) },
        {
          x: 150,
          y: -50,
          width: 10,
          height: 10,
        },
      ),
    ).toEqual({ x: 1, y: 0 });
    expect(
      focusOf({ viewportSize: () => null }, { x: 0, y: 0, width: 1, height: 1 }),
    ).toBeUndefined();
  });

  it("refuses every request to another origin before it is sent", async () => {
    const { fake, result } = await run([{ goto: "/habits" }], {
      subresources: [
        "https://tracker.example.net/pixel.gif",
        "https://preview.pebble.example.com/app.js",
      ],
    });
    await result;
    expect(fake.requests).toContainEqual({
      url: "https://tracker.example.net/pixel.gif",
      outcome: "aborted",
    });
    expect(fake.requests).toContainEqual({
      url: "https://preview.pebble.example.com/app.js",
      outcome: "fulfilled",
    });
  });

  it("stops a flow whose page is redirected off the preview, before the other address is asked", async () => {
    const { fake, result } = await run([{ goto: "/away" }], {
      redirect: (url) => (url.endsWith("/away") ? "https://elsewhere.example.net/" : url),
    });
    await expect(result).rejects.toThrow(/left the preview's origin/);
    expect(fake.requests.some((request) => request.url.includes("elsewhere"))).toBe(false);
  });

  it("stops a flow when a popup it opens goes to another origin", async () => {
    const { fake, result } = await run([{ goto: "/habits" }, { click: "#help" }], {
      popup: "https://elsewhere.example.net/help",
    });
    await expect(result).rejects.toThrow(/left the preview's origin/);
    expect(fake.requests).toContainEqual({
      url: "https://elsewhere.example.net/help",
      outcome: "aborted",
    });
  });

  it("follows a same-origin redirect of the login page before typing in", async () => {
    const { fake, result } = await run([{ goto: "/habits" }], {
      redirect: (url) => (url.endsWith("/login") ? `${PREVIEW}/sign-in` : url),
    });
    await result;
    expect(fake.calls.slice(0, 3)).toEqual([
      `goto ${PREVIEW}/login`,
      `goto ${PREVIEW}/sign-in`,
      `login fill input[type="email"], input[name="email"] ${EMAIL}`,
    ]);
  });

  it("cuts a wait to the time limit, leaving the step room to finish", async () => {
    const { fake, result } = await run([{ goto: "/habits" }, { wait: 5000 }], {}, { maxMs: 1000 });
    expect((await result).durationMs).toBeLessThanOrEqual(1000);
    const wait = fake.calls.find((call) => call.startsWith("wait "));
    expect(Number(wait?.slice(5))).toBeLessThanOrEqual(500);
  });

  it("refuses a goto that is not a path on the preview, before the browser starts", async () => {
    for (const goto of [
      "//evil.example.net/x",
      "https://evil.example.net/",
      "/a/../b",
      "/%2e%2e/x",
    ]) {
      const { fake, result } = await run([{ goto }]);
      await expect(result).rejects.toThrow();
      expect(fake.calls.filter((call) => call.includes("evil"))).toEqual([]);
    }
  });

  it("refuses more steps than the limit and selectors of other engines", async () => {
    const many = Array.from({ length: 13 }, () => ({ wait: 1 }));
    await expect((await run(many)).result).rejects.toThrow(/steps are not valid/);
    for (const click of ["internal:text=x", "xpath=//a", "//a", "_react=App", "javascript=1"]) {
      await expect((await run([{ click }])).result).rejects.toThrow(/steps are not valid/);
    }
  });

  it("fails a flow past its time limit", async () => {
    const { result } = await run(
      [{ goto: "/habits" }, { click: "#slow" }],
      { clickMs: 3000 },
      {
        maxMs: 1000,
      },
    );
    await expect(result).rejects.toThrow(/ran past 1 seconds/);
  });

  it("names no typed value, login secret or preview path in an error", async () => {
    const { result } = await run(
      [{ goto: "/habits" }, { fill: { selector: "#name", value: "Drink water" } }],
      { fail: `fill "Drink water" for ${EMAIL} on ${PREVIEW}/habits failed` },
    );
    const error = (await result.then(
      () => new Error("recorded"),
      (caught: unknown) => caught as Error,
    )) as Error;
    expect(error.message).toMatch(/^Recording the demo failed/);
    expect(error.message).not.toContain("Drink water");
    expect(error.message).not.toContain(EMAIL);
    expect(error.message).not.toContain("/pr-12");
  });

  it("is unavailable without the preview URL", async () => {
    const { result } = await run([{ goto: "/" }], {}, {}, {});
    await expect(result).rejects.toMatchObject({
      name: "ScreenshotsUnavailable",
      message: expect.stringMatching(/no demos were recorded/),
    });
  });
});
