// SPDX-License-Identifier: Apache-2.0

const PLACEHOLDER = "https://preview.invalid";
const MAX_LENGTH = 2048;
const LINE = /^[ \t]*screenshot:[ \t]*(\S+)[ \t]*$/im;

/**
 * A screenshot route as a path on the preview, or `undefined` when it is anything else. The
 * value comes from a pull request body or a model, so it is untrusted: it must start with one
 * `/`, carry no scheme, host, backslash, whitespace or control character, no `.` or `..`
 * segment and no encoded `/`, `\` or `.` in its path, and stay on the origin it is resolved
 * against. It is only ever a URL path, never a file path.
 */
export function sanitizeScreenshotPath(value: string): string | undefined {
  if (value.length > MAX_LENGTH || !value.startsWith("/") || value.startsWith("//")) {
    return undefined;
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what is refused.
  if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return undefined;
  if (hasDotOrEncodedSeparator(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value, PLACEHOLDER);
  } catch {
    return undefined;
  }
  // Dot segments can leave a second leading slash (`/a/..//host`), which reads as a host.
  if (url.origin !== PLACEHOLDER || url.pathname.startsWith("//")) return undefined;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Whether the path part of `value` has a `.` or `..` segment, or an encoded `/`, `\` or `.`
 * that a server could decode into one and so reach a path outside the one named.
 */
function hasDotOrEncodedSeparator(value: string): boolean {
  const path = value.split(/[?#]/, 1)[0] ?? "";
  if (/%(?:2f|5c|2e)/i.test(path)) return true;
  return path.split("/").some((segment) => segment === "." || segment === "..");
}

/** The route of the first `screenshot: /path` line in a pull request body, sanitized. */
export function screenshotLine(body: string | undefined): string | undefined {
  const value = LINE.exec(body ?? "")?.[1];
  return value === undefined ? undefined : sanitizeScreenshotPath(value);
}
