// SPDX-License-Identifier: Apache-2.0

const REDACTED = "[redacted]";

/** The preview URL from the environment: `http(s)` and no credentials. Named by origin only. */
export function previewBase(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The preview URL is not a URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("The preview URL must start with http:// or https://.");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("The preview URL must not carry a user name or password.");
  }
  return url;
}

function originOf(value: string): string | undefined {
  try {
    return new URL(value).origin;
  } catch {
    return undefined;
  }
}

/** Refuses an address on the production site's origin, unless production is allowed. */
export function checkNotProduction(
  address: string,
  site: string | undefined,
  allowProduction: boolean,
): void {
  if (allowProduction || site === undefined) return;
  const production = originOf(site);
  if (production !== undefined && originOf(address) === production) {
    throw new Error(
      `Refusing to take screenshots of ${production}: it is the app's production site (app.site). Point the preview URL at a preview deployment, or set allow_production: true.`,
    );
  }
}

/**
 * The address of a route on the preview. The route may come from a pull request body, so it
 * must be a path and nothing else: one leading `/`, no scheme, host, backslash, whitespace or
 * control character, no `.` or `..` segment and no encoded `/`, `\` or `.` (which a server
 * behind the preview's path could decode to leave it), and it must resolve to the preview's
 * own origin.
 */
export function routeUrl(base: URL, route: string): string {
  const refuse = () => new Error("The screenshot route must be a path that starts with one /.");
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
  if (!route.startsWith("/") || route.startsWith("//") || /[\\\s\u0000-\u001f\u007f]/.test(route)) {
    throw refuse();
  }
  if (hasDotOrEncodedSeparator(route)) throw refuse();
  let url: URL;
  try {
    url = new URL(route, base.origin);
  } catch {
    throw refuse();
  }
  if (url.origin !== base.origin || url.pathname.startsWith("//")) throw refuse();
  // The preview may live under a path of its own (`https://host/pr-12`).
  const prefix = base.pathname.replace(/\/+$/, "");
  return `${base.origin}${prefix}${url.pathname}${url.search}${url.hash}`;
}

function hasDotOrEncodedSeparator(route: string): boolean {
  const path = route.split(/[?#]/, 1)[0] ?? "";
  if (/%(?:2f|5c|2e)/i.test(path)) return true;
  return path.split("/").some((segment) => segment === "." || segment === "..");
}

/** `message` with every secret value replaced. Empty values are skipped. */
export function redact(message: string, secrets: readonly (string | undefined)[]): string {
  let text = message;
  // Longest first, so a secret that contains another is replaced whole.
  const values = secrets.filter((value): value is string => value !== undefined && value !== "");
  for (const value of values.sort((a, b) => b.length - a.length)) {
    text = text.replaceAll(value, REDACTED);
  }
  return text;
}
