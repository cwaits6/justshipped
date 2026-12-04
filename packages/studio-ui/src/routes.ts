// SPDX-License-Identifier: Apache-2.0
// The view is read from the URL hash; there is no router library.

export type Route =
  | { view: "home" }
  | { view: "settings"; section?: string }
  | { view: "kit"; version: string }
  | { view: "refine"; version: string; piece: string }
  | { view: "review"; version: string };

function decode(part: string): string | undefined {
  try {
    return decodeURIComponent(part);
  } catch {
    // A malformed percent escape names nothing.
    return undefined;
  }
}

/**
 * The route for a hash. The tab routes of the earlier studio (`sorting`, `changelog`,
 * `social`, `export`) lead to the screen that does that job now.
 */
export function parseRoute(hash: string): Route {
  const [, section, rawVersion, sub, rawPiece] = hash.replace(/^#/, "").split("/");
  if (section === "settings") {
    const named = rawVersion ? decode(rawVersion) : undefined;
    return named ? { view: "settings", section: named } : { view: "settings" };
  }
  if (section !== "releases" || !rawVersion) return { view: "home" };
  const version = decode(rawVersion);
  if (version === undefined) return { view: "home" };
  if (sub === "review" || sub === "sorting") return { view: "review", version };
  if (sub === "changelog") return { view: "refine", version, piece: "changelog" };
  if (sub === "refine" && rawPiece) {
    const piece = decode(rawPiece);
    if (piece) return { view: "refine", version, piece };
  }
  return { view: "kit", version };
}

export function routeHref(route: Route): string {
  switch (route.view) {
    case "home":
      return "#/";
    case "settings":
      return route.section ? `#/settings/${encodeURIComponent(route.section)}` : "#/settings";
    case "kit":
      return `#/releases/${encodeURIComponent(route.version)}`;
    case "review":
      return `#/releases/${encodeURIComponent(route.version)}/review`;
    case "refine":
      return `#/releases/${encodeURIComponent(route.version)}/refine/${encodeURIComponent(route.piece)}`;
  }
}

export const kitHref = (version: string) => routeHref({ view: "kit", version });
export const reviewHref = (version: string) => routeHref({ view: "review", version });
export const refineHref = (version: string, piece: string) =>
  routeHref({ view: "refine", version, piece });
