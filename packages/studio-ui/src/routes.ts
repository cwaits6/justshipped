// SPDX-License-Identifier: Apache-2.0
// The view is read from the URL hash; there is no router library.
import { roundupKey, roundupName } from "./roundup.js";

/** `version` is a release's version, or a roundup's key (`roundup:<name>`). */
export type Route =
  | { view: "home" }
  /** **New release**: the first run of a release, started from the studio. */
  | { view: "new" }
  | { view: "settings"; section?: string }
  | { view: "kit"; version: string }
  | { view: "refine"; version: string; piece: string }
  | { view: "review"; version: string }
  | { view: "templates" }
  /** One declarative template; `from` names the starter a new one is copied from. */
  | { view: "template"; name: string; from?: string };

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
  if (section === "new") return { view: "new" };
  if (section === "settings") {
    const named = rawVersion ? decode(rawVersion) : undefined;
    return named ? { view: "settings", section: named } : { view: "settings" };
  }
  if (section === "templates") {
    const name = rawVersion ? decode(rawVersion) : undefined;
    if (!name) return { view: "templates" };
    const from = sub === "from" && rawPiece ? decode(rawPiece) : undefined;
    return from ? { view: "template", name, from } : { view: "template", name };
  }
  if ((section !== "releases" && section !== "roundups") || !rawVersion) return { view: "home" };
  const decoded = decode(rawVersion);
  if (decoded === undefined || decoded === "") return { view: "home" };
  if (section === "roundups") {
    // A roundup has a kit and pieces to refine; it has no changes to review.
    const version = roundupKey(decoded);
    const piece = sub === "refine" && rawPiece ? decode(rawPiece) : undefined;
    return piece ? { view: "refine", version, piece } : { view: "kit", version };
  }
  const version = decoded;
  if (sub === "review" || sub === "sorting") return { view: "review", version };
  if (sub === "changelog") return { view: "refine", version, piece: "changelog" };
  if (sub === "refine" && rawPiece) {
    const piece = decode(rawPiece);
    if (piece) return { view: "refine", version, piece };
  }
  return { view: "kit", version };
}

export function routeHref(route: Route): string {
  const roundup = "version" in route ? roundupName(route.version) : undefined;
  if (roundup !== undefined) {
    const at = `#/roundups/${encodeURIComponent(roundup)}`;
    return route.view === "refine" ? `${at}/refine/${encodeURIComponent(route.piece)}` : at;
  }
  switch (route.view) {
    case "home":
      return "#/";
    case "new":
      return "#/new";
    case "settings":
      return route.section ? `#/settings/${encodeURIComponent(route.section)}` : "#/settings";
    case "templates":
      return "#/templates";
    case "template":
      return `#/templates/${encodeURIComponent(route.name)}${route.from ? `/from/${encodeURIComponent(route.from)}` : ""}`;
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
