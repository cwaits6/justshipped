// SPDX-License-Identifier: Apache-2.0
import type { Ctx, RenderJob } from "@justshipped/sdk";
import { describe, expect, it } from "vitest";
import { createPlaywrightRenderer, playwrightRenderer } from "./index";
import { type BrowserLike, launchBrowser, type PageLike, type RouteLike } from "./load";

const PREVIEW = "https://preview.pebble.example.com";
const SITE = "https://pebble.example.com";
const EMAIL = "demo@pebble.example.com";
const PASSWORD = "correct-horse-battery";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

interface FakeOptions {
  /** Where each `goto` lands, when not where it was sent. */
  redirect?: (url: string) => string;
  fill?: (selector: string, value: string) => void;
}

/** A browser object that records what was asked of it. No browser is started. */
function fakeBrowser(options: FakeOptions = {}) {
  const calls: string[] = [];
  const contexts: unknown[] = [];
  const timeouts: number[] = [];
  let at = "about:blank";
  let closed = 0;
  let handler: ((route: RouteLike) => Promise<void>) | undefined;
  const page: PageLike = {
    async route(_url, added) {
      handler = added;
    },
    async goto(url) {
      calls.push(`goto ${url}`);
      const location = options.redirect?.(url) ?? url;
      if (handler === undefined) {
        at = location;
        return;
      }
      // As in the browser, the handler is shown the navigation but not what a redirect asks for.
      let outcome = "";
      await handler({
        request: () => ({
          url: () => url,
          isNavigationRequest: () => true,
          frame: () => ({ parentFrame: () => null }),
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
      if (outcome === "aborted") throw new Error(`page.goto: net::ERR_BLOCKED_BY_CLIENT at ${url}`);
      // A continued navigation follows its redirect, which is what the handler must not allow.
      at = outcome === "continued" ? location : url;
    },
    async fill(selector, value) {
      options.fill?.(selector, value);
      calls.push(`fill ${selector} ${value}`);
    },
    async press(selector, key) {
      calls.push(`press ${selector} ${key}`);
    },
    async waitForLoadState() {},
    url: () => at,
    async screenshot() {
      calls.push(`screenshot ${at}`);
      return PNG;
    },
  };
  const browser: BrowserLike = {
    async newContext(context) {
      contexts.push(context);
      return {
        setDefaultTimeout: (timeout) => void timeouts.push(timeout),
        newPage: async () => page,
      };
    },
    async close() {
      closed++;
    },
  };
  return { browser, calls, contexts, timeouts, closed: () => closed };
}

function ctxWith(env: Record<string, string>, logged: string[] = []): Ctx {
  const log = (message: string) => void logged.push(message);
  return {
    cwd: "/repo",
    fetch: () => Promise.reject(new Error("no network in tests")),
    env: (name) => env[name],
    signal: new AbortController().signal,
    logger: { debug: log, info: log, warn: log, error: log },
  };
}

const ENV = { PREVIEW_URL: PREVIEW, DEMO_EMAIL: EMAIL, DEMO_PASSWORD: PASSWORD };
const job = (route: string, site: string | undefined = SITE): RenderJob => ({
  template: "screenshot",
  fields: { route, ...(site === undefined ? {} : { site }) },
  width: 1280,
  height: 800,
});
const settings = (extra: object = {}) =>
  playwrightRenderer.settings.parse({ base_url_env: "PREVIEW_URL", ...extra });
const LOGIN = {
  login: { url_path: "/login", email_env: "DEMO_EMAIL", password_env: "DEMO_PASSWORD" },
};

describe("the playwright renderer", () => {
  it("captures the route at 1280x800 and 2x by default", async () => {
    const fake = fakeBrowser();
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    const result = await renderer.render(ctxWith(ENV), job("/habits/weekly"), settings());
    expect(result.files).toEqual([{ path: "screenshot.png", bytes: PNG }]);
    expect(fake.contexts).toEqual([
      { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, serviceWorkers: "block" },
    ]);
    // The library's own default is to wait without limit.
    expect(fake.timeouts).toEqual([30_000]);
    expect(fake.calls).toEqual([
      `goto ${PREVIEW}/habits/weekly`,
      `screenshot ${PREVIEW}/habits/weekly`,
    ]);
    expect(fake.closed()).toBe(1);
  });

  it("logs in first with the credentials the settings name", async () => {
    const fake = fakeBrowser();
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await renderer.render(ctxWith(ENV), job("/habits/weekly"), settings(LOGIN));
    expect(fake.calls).toEqual([
      `goto ${PREVIEW}/login`,
      `fill input[type="email"], input[name="email"] ${EMAIL}`,
      `fill input[type="password"] ${PASSWORD}`,
      'press input[type="password"] Enter',
      `goto ${PREVIEW}/habits/weekly`,
      `screenshot ${PREVIEW}/habits/weekly`,
    ]);
  });

  it("types no credential into a login page on another origin", async () => {
    const fake = fakeBrowser({
      redirect: (url) => url.replace(PREVIEW, "https://login.example.com"),
    });
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await expect(
      renderer.render(ctxWith(ENV), job("/habits/weekly"), settings(LOGIN)),
    ).rejects.toThrow(/login page left the preview's origin/);
    expect(fake.calls.some((call) => call.startsWith("fill"))).toBe(false);
    expect(fake.closed()).toBe(1);
  });

  it("is unavailable when login.url_path is not a plain path", async () => {
    const renderer = createPlaywrightRenderer({ launch: async () => fakeBrowser().browser });
    const run = renderer.render(
      ctxWith(ENV),
      job("/habits"),
      settings({ login: { ...LOGIN.login, url_path: "//login" } }),
    );
    await expect(run).rejects.toMatchObject({ name: "ScreenshotsUnavailable" });
    await expect(run).rejects.toThrow(/login\.url_path/);
  });

  it("refuses the production origin before a browser is started", async () => {
    let launched = 0;
    const renderer = createPlaywrightRenderer({
      launch: async () => {
        launched++;
        return fakeBrowser().browser;
      },
    });
    const run = renderer.render(
      ctxWith({ ...ENV, PREVIEW_URL: `${SITE}/` }),
      job("/habits/weekly"),
      settings(),
    );
    await expect(run).rejects.toMatchObject({ name: "ScreenshotsUnavailable" });
    await expect(run).rejects.toThrow(/production/);
    expect(launched).toBe(0);
  });

  it("refuses a preview that redirects to production, and closes the browser", async () => {
    const fake = fakeBrowser({ redirect: (url) => url.replace(PREVIEW, SITE) });
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await expect(renderer.render(ctxWith(ENV), job("/habits/weekly"), settings())).rejects.toThrow(
      /production/,
    );
    expect(fake.calls.some((call) => call.startsWith("screenshot"))).toBe(false);
    expect(fake.closed()).toBe(1);
  });

  it("refuses a route that redirects off the preview, without opening where it leads", async () => {
    const elsewhere = "http://127.0.0.1:8080/private";
    const fake = fakeBrowser({ redirect: () => elsewhere });
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await expect(renderer.render(ctxWith(ENV), job("/habits/weekly"), settings())).rejects.toThrow(
      /route left the preview's origin/,
    );
    expect(fake.calls).toEqual([`goto ${PREVIEW}/habits/weekly`]);
    expect(fake.closed()).toBe(1);
  });

  it("follows a redirect that stays on the preview", async () => {
    const fake = fakeBrowser({
      redirect: (url) => (url.endsWith("/habits") ? `${url}/weekly` : url),
    });
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await renderer.render(ctxWith(ENV), job("/habits"), settings());
    expect(fake.calls).toEqual([
      `goto ${PREVIEW}/habits`,
      `goto ${PREVIEW}/habits/weekly`,
      `screenshot ${PREVIEW}/habits/weekly`,
    ]);
  });

  it("gives up on a route that keeps redirecting", async () => {
    const fake = fakeBrowser({ redirect: (url) => `${url}a` });
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await expect(renderer.render(ctxWith(ENV), job("/habits"), settings())).rejects.toThrow(
      /too many redirects/,
    );
    expect(fake.calls.some((call) => call.startsWith("screenshot"))).toBe(false);
  });

  it("captures production with allow_production", async () => {
    const fake = fakeBrowser();
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    await renderer.render(
      ctxWith({ ...ENV, PREVIEW_URL: SITE }),
      job("/habits/weekly"),
      settings({ allow_production: true }),
    );
    expect(fake.calls).toContain(`screenshot ${SITE}/habits/weekly`);
  });

  it.each(["https://pebble.example.com/habits", "//pebble.example.com/habits", "habits"])(
    "refuses the route %j",
    async (route) => {
      let launched = 0;
      const renderer = createPlaywrightRenderer({
        launch: async () => {
          launched++;
          return fakeBrowser().browser;
        },
      });
      await expect(renderer.render(ctxWith(ENV), job(route), settings())).rejects.toThrow(
        /must be a path/,
      );
      expect(launched).toBe(0);
    },
  );

  it("never repeats a credential in an error or a log line", async () => {
    const logged: string[] = [];
    const fake = fakeBrowser({
      fill: (_selector, value) => {
        throw new Error(`page.fill: Timeout\nCall log:\n  - fill("${value}") as ${EMAIL}`);
      },
    });
    const renderer = createPlaywrightRenderer({ launch: async () => fake.browser });
    const error = await renderer
      .render(ctxWith(ENV, logged), job("/habits/weekly"), settings(LOGIN))
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const text = `${String(error)} ${String((error as Error).cause ?? "")} ${logged.join(" ")}`;
    expect(text).toContain("Logging in on the preview failed");
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(EMAIL);
    expect(fake.closed()).toBe(1);
  });

  it("redacts credentials and the preview's path from a navigation error", async () => {
    const base = `${PREVIEW}/pr-12`;
    const browser = fakeBrowser().browser;
    const renderer = createPlaywrightRenderer({
      launch: async () => ({
        ...browser,
        newContext: async () => ({
          setDefaultTimeout() {},
          newPage: async () => {
            const page = await (await browser.newContext()).newPage();
            return {
              ...page,
              goto: async (url: string) => {
                if (!url.endsWith("/login")) throw new Error(`net::ERR at ${url} (${PASSWORD})`);
                await page.goto(url);
              },
            };
          },
        }),
      }),
    });
    const error = await renderer
      .render(ctxWith({ ...ENV, PREVIEW_URL: base }), job("/habits"), settings(LOGIN))
      .catch((caught: unknown) => caught);
    expect(String(error)).toContain(`${PREVIEW}/habits`);
    expect(String(error)).not.toContain("pr-12");
    expect(String(error)).not.toContain(PASSWORD);
  });

  it("is unavailable, by variable name only, when a variable is not set", async () => {
    const renderer = createPlaywrightRenderer({ launch: async () => fakeBrowser().browser });
    await expect(renderer.render(ctxWith({}), job("/habits"), settings())).rejects.toThrow(
      /PREVIEW_URL is not set/,
    );
    const run = renderer.render(ctxWith({ PREVIEW_URL: PREVIEW }), job("/habits"), settings(LOGIN));
    await expect(run).rejects.toMatchObject({ name: "ScreenshotsUnavailable" });
    await expect(run).rejects.toThrow(/DEMO_EMAIL is not set/);
  });
});

describe("launchBrowser", () => {
  it("says how to install the package when it cannot be imported", async () => {
    const run = launchBrowser("/nowhere/pebble", () => Promise.reject(new Error("not found")));
    await expect(run).rejects.toMatchObject({ name: "ScreenshotsUnavailable" });
    await expect(run).rejects.toThrow(/npm install playwright-core/);
  });

  it("says how to install the browser when it cannot be started", async () => {
    const run = launchBrowser("/nowhere/pebble", async () => ({
      chromium: {
        launch: () => Promise.reject(new Error("Executable doesn't exist at /home/pebble/.cache")),
      },
    }));
    await expect(run).rejects.toMatchObject({ name: "ScreenshotsUnavailable" });
    await expect(run).rejects.toThrow(/playwright-core install chromium/);
    await expect(run).rejects.not.toThrow(/\.cache/);
  });

  it("starts the browser the package exports", async () => {
    const browser = fakeBrowser().browser;
    expect(
      await launchBrowser("/nowhere", async () => ({
        default: { chromium: { launch: async () => browser } },
      })),
    ).toBe(browser);
  });
});
