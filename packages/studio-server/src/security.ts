// SPDX-License-Identifier: Apache-2.0
import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";

const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];

/** True for `localhost`, `::1` and any `127.x.x.x` address. */
export function isLoopbackHost(host: string): boolean {
  const name = host.toLowerCase();
  return (
    name === "localhost" || name === "::1" || name === "[::1]" || /^127(\.\d{1,3}){3}$/.test(name)
  );
}

function hostAndPort(
  value: string,
  scheme: string,
): { hostname: string; port: string } | undefined {
  // A Host header is `name[:port]` and nothing else.
  if (value === "" || /[/\\@?#\s]/.test(value)) return undefined;
  const https = scheme === "https:";
  try {
    // Parsed under its own scheme: a URL drops only that scheme's default port.
    const url = new URL(`${https ? "https" : "http"}://${value}`);
    return { hostname: url.hostname.toLowerCase(), port: url.port || (https ? "443" : "80") };
  } catch {
    return undefined;
  }
}

export interface GuardOptions {
  host: string;
  port?: number | undefined;
  /** `name` matches that name on any port; `name:port` on that port only. */
  allowedHosts?: readonly string[] | undefined;
}

/** An `allowedHosts` entry as a bracketed name and an optional port. */
function allowedEntry(entry: string): { name: string; port: string | undefined } {
  const value = entry.trim().toLowerCase();
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(value);
  if (match === null) return { name: bracketed(value), port: undefined };
  return { name: bracketed(match[1] as string), port: match[2] };
}

/**
 * Refuses a request whose `Host` or `Origin` is not the studio's own. A page on another site
 * can make the browser call a local server (through a DNS name it re-points at 127.0.0.1, or
 * a cross-site form or fetch); in both cases one of these headers names the other site.
 */
export function hostGuard(options: GuardOptions): MiddlewareHandler {
  // Other servers on this computer share these names, so only the studio's port is theirs.
  const own = new Set(LOOPBACK_NAMES);
  own.add(bracketed(options.host));
  // A name the person allowed, such as a TLS proxy's, is reached on the proxy's port.
  const anyPort = new Set<string>();
  const onPort = new Set<string>();
  for (const entry of options.allowedHosts ?? []) {
    const { name, port } = allowedEntry(entry);
    if (port === undefined) anyPort.add(name);
    else onPort.add(`${name}:${Number(port)}`);
  }
  const allowed = (value: string, scheme: string): boolean => {
    const parsed = hostAndPort(value, scheme);
    if (parsed === undefined) return false;
    if (anyPort.has(parsed.hostname)) return true;
    if (onPort.has(`${parsed.hostname}:${Number(parsed.port)}`)) return true;
    if (!own.has(parsed.hostname)) return false;
    return options.port === undefined || parsed.port === String(options.port);
  };
  // Another server on this computer has an allowed name too; only its port tells it apart.
  // `Host` is read under the Origin's scheme: with no port it means that scheme's default.
  const samePort = (host: string, origin: URL): boolean =>
    hostAndPort(host, origin.protocol)?.port === hostAndPort(origin.host, origin.protocol)?.port;
  return async (c, next) => {
    const url = new URL(c.req.url);
    const host = c.req.header("host") ?? url.host;
    if (!allowed(host, url.protocol)) {
      return c.json({ error: "This address is not the studio's own." }, 403);
    }
    const origin = c.req.header("origin");
    if (origin !== undefined) {
      let ok = false;
      try {
        const from = new URL(origin);
        ok =
          /^https?:$/.test(from.protocol) &&
          allowed(from.host, from.protocol) &&
          (options.port !== undefined || samePort(host, from));
      } catch {
        ok = false;
      }
      if (!ok) return c.json({ error: "Requests from another site are refused." }, 403);
    }
    return next();
  };
}

/**
 * Refuses an API request the browser marks as made by another site. A cross-site `<img>`,
 * `<script>` or `<link>` sends no `Origin`, so this is what keeps such a request from reading
 * bundle text through a page the person has open. Clients that are not browsers send no
 * `Sec-Fetch-Site` and are judged by the other checks.
 */
export function crossSiteGuard(): MiddlewareHandler {
  return async (c, next) => {
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin" && site !== "none") {
      return c.json({ error: "Requests from another site are refused." }, 403);
    }
    return next();
  };
}

function bracketed(host: string): string {
  const name = host.toLowerCase();
  return name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/** Compares `given` with a secret in constant time: digests have one length. */
function matcher(secret: string): (given: string) => boolean {
  const expected = digest(secret);
  return (given) => timingSafeEqual(digest(given), expected);
}

/** `Authorization`'s scheme, lowercased, and everything after it. */
function authorization(header: string | undefined): { scheme: string; value: string } {
  // Everything after the scheme is the credential: a bearer password may hold spaces.
  const [, scheme = "", value = ""] = /^(\S+)\s+(.*)$/.exec((header ?? "").trim()) ?? [];
  return { scheme: scheme.toLowerCase(), value };
}

/** Requires the password on every request, as HTTP Basic (any user name) or a bearer token. */
export function passwordGuard(password: string): MiddlewareHandler {
  const matches = matcher(password);
  return async (c, next) => {
    const { scheme, value } = authorization(c.req.header("authorization"));
    let ok = false;
    if (scheme === "bearer") {
      ok = matches(value);
    } else if (scheme === "basic") {
      try {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(
          Uint8Array.from(atob(value), (ch) => ch.charCodeAt(0)),
        );
        const colon = decoded.indexOf(":");
        ok = colon !== -1 && matches(decoded.slice(colon + 1));
      } catch {
        ok = false;
      }
    }
    if (!ok) {
      c.header("WWW-Authenticate", 'Basic realm="Just Shipped studio", charset="UTF-8"');
      return c.json({ error: "A password is required." }, 401);
    }
    return next();
  };
}

/**
 * The session cookie's name. Cookies are not kept apart by port, so two studios on one
 * computer would overwrite each other's under one name.
 */
export function sessionCookieName(port: number | undefined): string {
  return port === undefined ? "justshipped-studio" : `justshipped-studio-${port}`;
}

/**
 * Trades the session token in the link the CLI prints (`?token=`) for an HttpOnly,
 * SameSite=Strict cookie, then sends the browser to the same address without the token, so
 * it does not stay in the address bar or the history.
 */
export function tokenExchange(token: string, cookieName: string): MiddlewareHandler {
  const matches = matcher(token);
  return async (c, next) => {
    const url = new URL(c.req.url);
    const given = url.searchParams.get("token");
    if (given === null || (c.req.method !== "GET" && c.req.method !== "HEAD")) return next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    if (!matches(given)) {
      return c.json(
        { error: 'That studio link is not valid. Open the link "justshipped studio" printed.' },
        401,
      );
    }
    url.searchParams.delete("token");
    c.header("Set-Cookie", `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Strict`);
    return c.redirect(`${url.pathname}${url.search}`, 303);
  };
}

/** Requires the session token on every request: the cookie the link set, or a bearer token. */
export function sessionGuard(token: string, cookieName: string): MiddlewareHandler {
  const matches = matcher(token);
  return async (c, next) => {
    const { scheme, value } = authorization(c.req.header("authorization"));
    const cookie = getCookie(c, cookieName);
    const ok = (scheme === "bearer" && matches(value)) || (cookie !== undefined && matches(cookie));
    if (!ok) {
      return c.json({ error: 'Open the studio with the link "justshipped studio" printed.' }, 401);
    }
    return next();
  };
}

/** Keeps every studio page and answer out of another site's frame. */
export function frameGuard(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const set = (headers: Headers) => {
      const policy = headers.get("content-security-policy");
      headers.set(
        "content-security-policy",
        policy === null || policy === ""
          ? "frame-ancestors 'none'"
          : `${policy}; frame-ancestors 'none'`,
      );
      headers.set("x-frame-options", "DENY");
    };
    try {
      set(c.res.headers);
    } catch {
      // A response whose headers cannot change is copied first.
      const copy = new Response(c.res.body, c.res);
      set(copy.headers);
      c.res = copy;
    }
  };
}
