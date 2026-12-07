// SPDX-License-Identifier: Apache-2.0
import type { PageLike } from "./load";

export interface Login {
  url: string;
  email: string;
  password: string;
}

const EMAIL_FIELD = 'input[type="email"], input[name="email"]';
const PASSWORD_FIELD = 'input[type="password"]';

/**
 * Logs the page in with the demo account. The account is typed only into a login page on the
 * login URL's own origin. `guard` runs after the page loads (the production check). What this
 * throws holds none of the browser library's text, which quotes typed values, except a refusal.
 */
export async function logIn(
  page: PageLike,
  login: Login,
  guard: () => void,
  opened?: () => Promise<void>,
): Promise<void> {
  const { url, email, password } = login;
  try {
    await page.goto(url, { waitUntil: "load" });
    // A recorded demo opens a same-origin redirect of the login page here.
    await opened?.();
    guard();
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

export function isRefusal(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith("Refusing to ");
}

export function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}
