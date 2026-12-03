// SPDX-License-Identifier: Apache-2.0
import type { BrowserLike } from "./load";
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

/**
 * Opens a page, logs in when asked, and returns a PNG of the route. The caller redacts what
 * this throws.
 */
export async function capture(browser: BrowserLike, input: CaptureInput): Promise<Uint8Array> {
  const { width, height, scale } = input.viewport;
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: scale,
  });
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
  try {
    await page.goto(input.url, { waitUntil: "networkidle" });
  } catch (error) {
    throw new Error(`Opening the route failed: ${firstLine(error)}`);
  }
  guard();
  try {
    return await page.screenshot({ type: "png" });
  } catch (error) {
    throw new Error(`Taking the screenshot failed: ${firstLine(error)}`);
  }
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
