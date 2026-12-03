// SPDX-License-Identifier: Apache-2.0
import type { BrowserLike, PageLike } from "./load";
import { checkNotProduction } from "./safety";

export interface CaptureInput {
  /** The address to capture, already checked. */
  url: string;
  viewport: { width: number; height: number; scale: number };
  login?: { url: string; email: string; password: string } | undefined;
  /** The production site, which no page of the capture may be on. */
  site: string | undefined;
  allowProduction: boolean;
}

const EMAIL_FIELD = 'input[type="email"], input[name="email"]';
const PASSWORD_FIELD = 'input[type="password"]';
/** The library waits without limit by default, and a preview that keeps polling is never idle. */
const STEP_TIMEOUT_MS = 30_000;

/**
 * Opens a page, logs in when asked, and returns a PNG of the route. The caller redacts what
 * this throws.
 */
export async function capture(browser: BrowserLike, input: CaptureInput): Promise<Uint8Array> {
  const { width, height, scale } = input.viewport;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
    // A request a service worker answers is not shown to the handler that holds the origin.
    serviceWorkers: "block",
  });
  context.setDefaultTimeout(STEP_TIMEOUT_MS);
  const page = await context.newPage();
  // A preview that redirects to production is refused like a production URL.
  const guard = () => checkNotProduction(page.url(), input.site, input.allowProduction);
  if (input.login !== undefined) {
    const { url, email, password } = input.login;
    try {
      await page.goto(url, { waitUntil: "load" });
      guard();
      // The demo account is typed only into the preview: a login page elsewhere gets nothing.
      if (originOf(page.url()) !== originOf(url)) {
        throw new Error(
          "Refusing to take screenshots: the login page left the preview's origin, so the demo account was not typed in.",
        );
      }
      await page.fill(EMAIL_FIELD, email);
      await page.fill(PASSWORD_FIELD, password);
      await page.press(PASSWORD_FIELD, "Enter");
      await page.waitForLoadState("networkidle");
    } catch (error) {
      if (isRefusal(error)) throw error;
      // The library's call log quotes the values it filled, so none of its text is kept.
      throw new Error("Logging in on the preview failed.");
    }
    guard();
  }
  await openOnOrigin(page, input);
  guard();
  try {
    return await page.screenshot({ type: "png" });
  } catch (error) {
    throw new Error(`Taking the screenshot failed: ${firstLine(error)}`);
  }
}

const MAX_REDIRECTS = 5;

/**
 * Opens the route with the page's own navigations held to the preview's origin: the route may
 * come from a pull request body, and a redirect on the preview must not lead the browser to
 * another address. A request handler is not shown the requests a redirect makes, so each
 * navigation is fetched without following its redirect, and a redirect that stays on the origin
 * is opened as a navigation of its own.
 */
async function openOnOrigin(page: PageLike, input: CaptureInput): Promise<void> {
  const origin = originOf(input.url);
  let leftFor: string | undefined;
  let next: string | undefined;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (!request.isNavigationRequest() || request.frame().parentFrame() !== null) {
      return route.continue();
    }
    try {
      let target = request.url();
      if (originOf(target) === origin) {
        const response = await route.fetch({ maxRedirects: 0 });
        const status = response.status();
        const location = status >= 300 && status < 400 ? response.headers().location : undefined;
        if (location === undefined) return await route.fulfill({ response });
        target = new URL(location, target).href;
      }
      if (originOf(target) !== origin) {
        leftFor = target;
        return await route.abort();
      }
      // An empty page, not an abort: the browser's error page would interrupt the next navigation.
      next = target;
      await route.fulfill({ status: 200, contentType: "text/html", body: "" });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  const refuseIfLeft = (address: string | undefined) => {
    if (address === undefined || originOf(address) === origin) return;
    checkNotProduction(address, input.site, input.allowProduction);
    throw new Error(
      "Refusing to take screenshots: the route left the preview's origin, so nothing was captured.",
    );
  };
  let target = input.url;
  for (let hop = 0; ; hop++) {
    next = undefined;
    try {
      await page.goto(target, { waitUntil: "networkidle" });
    } catch (error) {
      refuseIfLeft(leftFor);
      throw new Error(`Opening the route failed: ${firstLine(error)}`);
    }
    refuseIfLeft(leftFor);
    if (next === undefined) break;
    if (hop === MAX_REDIRECTS) throw new Error("Opening the route failed: too many redirects.");
    target = next;
  }
  refuseIfLeft(page.url());
}

function isRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Refusing to take screenshots");
}

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? "";
}
