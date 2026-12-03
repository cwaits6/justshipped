// SPDX-License-Identifier: Apache-2.0
import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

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
  allowedHosts?: readonly string[] | undefined;
}

/**
 * Refuses a request whose `Host` or `Origin` is not the studio's own. A page on another site
 * can make the browser call a local server (through a DNS name it re-points at 127.0.0.1, or
 * a cross-site form or fetch); in both cases one of these headers names the other site.
 */
export function hostGuard(options: GuardOptions): MiddlewareHandler {
  const names = new Set(LOOPBACK_NAMES);
  names.add(bracketed(options.host));
  for (const name of options.allowedHosts ?? []) names.add(bracketed(name));
  const allowed = (value: string, scheme: string): boolean => {
    const parsed = hostAndPort(value, scheme);
    if (parsed === undefined || !names.has(parsed.hostname)) return false;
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

/** Requires the password on every request, as HTTP Basic (any user name) or a bearer token. */
export function passwordGuard(password: string): MiddlewareHandler {
  const expected = digest(password);
  // Digests have one length, so the comparison's timing does not depend on the guess.
  const matches = (given: string) => timingSafeEqual(digest(given), expected);
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    // Everything after the scheme is the credential: a bearer password may hold spaces.
    const [, scheme = "", value = ""] = /^(\S+)\s+(.*)$/.exec(header.trim()) ?? [];
    let ok = false;
    if (scheme.toLowerCase() === "bearer") {
      ok = matches(value);
    } else if (scheme.toLowerCase() === "basic") {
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
