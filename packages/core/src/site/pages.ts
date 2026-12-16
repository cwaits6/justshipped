// SPDX-License-Identifier: Apache-2.0
// The changelog site's pages and stylesheet. Every text is escaped here, every link is relative
// (except in 404.html, which a host serves at any path), and a page loads nothing but the site's
// own stylesheet, fonts and pictures, and on an index the site's own search script: no other
// host, no inline script or style.
import { escapeHtml } from "./html";

/** One shown item: words a person reviewed, still escaped when written. */
export interface PageItem {
  title: string;
  summary: string;
  kind: "new" | "improved" | "fixed";
  /** The `app.areas` ids it touches, for `whats-new.json` and the index's search filters. */
  areas?: string[] | undefined;
}

/** One release as a page in one language. */
export interface PageRelease {
  app: string;
  version: string;
  /** `YYYY-MM-DD`. */
  date: string;
  prerelease: boolean;
  /** The release's folder under `releases/`. */
  folder: string;
  items: PageItem[];
  /** The notes as HTML from `markdownToHtml`, or `undefined` to list the items instead. */
  notesHtml: string | undefined;
  /** The picture's file name beside the page, when there is one. */
  image: string | undefined;
}

/** A language of the site, and where its pages are from the site's root. */
export interface PageLanguage {
  tag: string;
  /** `""` for the first language, else `<tag>/`. */
  prefix: string;
  /** Versions this language has a page for. */
  versions: ReadonlySet<string>;
}

export interface PageContext {
  app: string;
  lang: PageLanguage;
  languages: readonly PageLanguage[];
  /** Whether `assets/logo.<ext>` was copied, and its file name. */
  logo: string | undefined;
  /** The search box and filters on the index, when on (`outputs.site.search`). */
  search?: PageSearch | undefined;
}

/** What the index's search script needs, written as data the page does not show. */
export interface PageSearch {
  /** The filters to offer, in order. */
  filters: readonly ("area" | "version" | "month")[];
  /** Each `app.areas` id and the name a person reads, in the config's order. */
  areas: readonly { id: string; name: string }[];
}

/** Brand values the stylesheet reads, checked before they get here. */
export interface SiteBrand {
  /** `#rgb` or `#rrggbb`. */
  ink: string;
  paper: string;
  accent: string;
  /** Font files copied under `assets/fonts/`, by role. */
  fonts: { heading?: string | undefined; body?: string | undefined };
}

// Only the site's own files: the stylesheet, its fonts and the pictures beside the pages.
const CSP =
  "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";
// An index with search also runs the site's own script file, and nothing that parses text as
// HTML: still no inline script, no eval and no connection to anywhere.
const SEARCH_CSP = `${CSP}; script-src 'self'; require-trusted-types-for 'script'`;

/** The site's policy for a page that runs one of its own script files, or none. */
export function pagePolicy(script: boolean): string {
  return script ? SEARCH_CSP : CSP;
}

/** Where the search script lands in the site. */
export const SEARCH_PATH = "assets/search.js";

/** `../` repeated to climb from a page `depth` folders below the site's root. */
function up(depth: number): string {
  return "../".repeat(depth);
}

/** A date such as `4 May 2026` in the page's language, else the ISO date. */
export function longDate(date: string, tag: string): string {
  try {
    return new Intl.DateTimeFormat(tag, { dateStyle: "long", timeZone: "UTC" }).format(
      new Date(`${date}T00:00:00Z`),
    );
  } catch {
    return date;
  }
}

/** A language's own name for itself, such as `Français`, else its tag. */
export function languageName(tag: string): string {
  try {
    const name = new Intl.DisplayNames([tag], { type: "language" }).of(tag);
    if (name === undefined || name === "") return tag;
    return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
  } catch {
    return tag;
  }
}

export interface ShellOptions {
  title: string;
  /** From this page to the site's root: `""`, `../`, or an absolute base path for 404.html. */
  root: string;
  /** From this page to its language's index folder. */
  home: string;
  /** Language links: from this page to the same page (or the index) in each language. */
  languageLinks: { tag: string; href: string; current: boolean }[];
  main: string;
  /** Load the site's search script. */
  search?: boolean | undefined;
  /**
   * A page that is not one of the site's own (the launch kit): its stylesheet and script (paths
   * from the root), no feed links, its own footer, and a `noindex` for any crawler. The policy
   * stays the site's.
   */
  own?:
    | {
        stylesheet: string;
        script?: string | undefined;
        /** Footer HTML, already escaped. */
        footer: string;
      }
    | undefined;
}

/** The page around `main`: head, header with logo and languages, footer. */
export function pageShell(ctx: PageContext, options: ShellOptions): string {
  return shell(ctx, options);
}

function shell(ctx: PageContext, options: ShellOptions): string {
  const { root, home } = options;
  const logo =
    ctx.logo === undefined
      ? ""
      : `<img class="logo" src="${escapeHtml(`${root}assets/${ctx.logo}`)}" alt="" width="32" height="32">`;
  const languages =
    options.languageLinks.length < 2
      ? ""
      : `<nav class="languages" aria-label="Languages"><ul>${options.languageLinks
          .map((link) =>
            link.current
              ? `<li><a href="${escapeHtml(link.href)}" lang="${escapeHtml(link.tag)}" aria-current="page">${escapeHtml(languageName(link.tag))}</a></li>`
              : `<li><a href="${escapeHtml(link.href)}" lang="${escapeHtml(link.tag)}" hreflang="${escapeHtml(link.tag)}">${escapeHtml(languageName(link.tag))}</a></li>`,
          )
          .join("")}</ul></nav>`;
  return `<!doctype html>
<html lang="${escapeHtml(ctx.lang.tag)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${options.own === undefined ? siteHead(ctx, options) : ownHead(options, options.own)}</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="site-header">
<a class="home" href="${escapeHtml(`${home}index.html`)}">${logo}<span>${escapeHtml(ctx.app)}</span></a>
${languages}
</header>
<main id="main">
${options.main}
</main>
<footer class="site-footer">
${
  options.own === undefined
    ? `<a href="${escapeHtml(`${home}feed.xml`)}">Atom feed</a>
<a href="${escapeHtml(`${home}whats-new.json`)}">whats-new.json</a>`
    : options.own.footer
}
</footer>
</body>
</html>
`;
}

function siteHead(ctx: PageContext, options: ShellOptions): string {
  const { root, home } = options;
  return `<meta http-equiv="Content-Security-Policy" content="${options.search ? SEARCH_CSP : CSP}">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(options.title)}</title>
<link rel="stylesheet" href="${escapeHtml(`${root}assets/site.css`)}">
<link rel="alternate" type="application/atom+xml" title="${escapeHtml(ctx.app)}" href="${escapeHtml(`${home}feed.xml`)}">
${options.search ? `<script src="${escapeHtml(`${root}${SEARCH_PATH}`)}" defer></script>\n` : ""}`;
}

function ownHead(options: ShellOptions, own: NonNullable<ShellOptions["own"]>): string {
  const { root } = options;
  return `<meta http-equiv="Content-Security-Policy" content="${pagePolicy(own.script !== undefined)}">
<meta name="referrer" content="no-referrer">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(options.title)}</title>
<link rel="stylesheet" href="${escapeHtml(`${root}${own.stylesheet}`)}">
${own.script === undefined ? "" : `<script src="${escapeHtml(`${root}${own.script}`)}" defer></script>\n`}`;
}

/** ` data-areas="..."` for the search script, when the index has search. */
function areasAttribute(item: PageItem, search: boolean): string {
  if (!search || item.areas === undefined || item.areas.length === 0) return "";
  return ` data-areas="${escapeHtml(item.areas.join(" "))}"`;
}

function itemList(items: readonly PageItem[], search = false): string {
  if (items.length === 0) return "";
  return `<ul class="items">\n${items
    .map((item) =>
      item.summary.trim() === ""
        ? `<li${areasAttribute(item, search)}><strong>${escapeHtml(item.title)}</strong></li>`
        : `<li${areasAttribute(item, search)}><strong>${escapeHtml(item.title)}</strong><span class="summary">${escapeHtml(item.summary)}</span></li>`,
    )
    .join("\n")}\n</ul>`;
}

function meta(release: PageRelease, tag: string): string {
  const badge = release.prerelease ? ` <span class="badge">Pre-release</span>` : "";
  return `<p class="meta"><time datetime="${escapeHtml(release.date)}">${escapeHtml(longDate(release.date, tag))}</time>${badge}</p>`;
}

function releaseTitle(release: PageRelease): string {
  return `${release.app} ${release.version}`;
}

/** The language's index: every release it has, newest first, with its items. */
export function indexPage(ctx: PageContext, releases: readonly PageRelease[]): string {
  const depth = ctx.lang.prefix === "" ? 0 : 1;
  const root = up(depth);
  const search = ctx.search !== undefined && releases.length > 0;
  const list =
    releases.length === 0
      ? `<p>No release notes yet.</p>`
      : `<ol class="releases"${search ? ` data-search data-filters="${escapeHtml((ctx.search?.filters ?? []).join(" "))}"` : ""}>\n${releases
          .map(
            (
              release,
            ) => `<li${search ? ` data-version="${escapeHtml(release.version)}" data-month="${escapeHtml(release.date.slice(0, 7))}"` : ""}>
<article>
<h2><a href="releases/${escapeHtml(encodeURIComponent(release.folder))}/index.html">${escapeHtml(releaseTitle(release))}</a></h2>
${meta(release, ctx.lang.tag)}
${itemList(release.items, search)}
</article>
</li>`,
          )
          .join("\n")}\n</ol>${search ? searchAreas(ctx.search?.areas ?? []) : ""}`;
  return shell(ctx, {
    title: `${ctx.app} release notes`,
    root,
    home: "",
    languageLinks: ctx.languages.map((lang) => ({
      tag: lang.tag,
      href: `${root}${lang.prefix}index.html`,
      current: lang.tag === ctx.lang.tag,
    })),
    main: `<h1>${escapeHtml(ctx.app)} release notes</h1>\n${list}`,
    search,
  });
}

/** The areas' names for the area filter, in an inert template no page shows. */
function searchAreas(areas: PageSearch["areas"]): string {
  if (areas.length === 0) return "";
  return `\n<template class="search-areas">${areas
    .map((area) => `<span data-area="${escapeHtml(area.id)}">${escapeHtml(area.name)}</span>`)
    .join("")}</template>`;
}

/** One release's page: its notes as a person left them, or its items. */
export function releasePage(ctx: PageContext, release: PageRelease): string {
  const depth = (ctx.lang.prefix === "" ? 0 : 1) + 2;
  const root = up(depth);
  const image =
    release.image === undefined
      ? ""
      : `<img class="hero" src="${escapeHtml(encodeURIComponent(release.image))}" alt="">\n`;
  const notes = release.notesHtml ?? itemList(release.items);
  const folder = encodeURIComponent(release.folder);
  return shell(ctx, {
    title: releaseTitle(release),
    root,
    home: "../../",
    languageLinks: ctx.languages.map((lang) => ({
      tag: lang.tag,
      href: lang.versions.has(release.version)
        ? `${root}${lang.prefix}releases/${folder}/index.html`
        : `${root}${lang.prefix}index.html`,
      current: lang.tag === ctx.lang.tag,
    })),
    main: `<article class="release">
<p class="back"><a href="../../index.html">All releases</a></p>
<h1>${escapeHtml(releaseTitle(release))}</h1>
${meta(release, ctx.lang.tag)}
${image}<div class="notes">
${notes}
</div>
</article>`,
  });
}

/** The page a host shows for a missing path, so its links start at the base path. */
export function notFoundPage(ctx: PageContext, basePath: string): string {
  return shell(ctx, {
    title: `${ctx.app}: page not found`,
    root: basePath,
    home: basePath,
    languageLinks: [],
    main: `<h1>Page not found</h1>\n<p><a href="${escapeHtml(`${basePath}index.html`)}">See all releases</a></p>`,
  });
}

const FALLBACK_SANS =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** The site's stylesheet, from the app's brand. Colors are checked hex values; nothing else is the app's text. */
export function siteCss(brand: SiteBrand): string {
  const faces: string[] = [];
  for (const role of ["heading", "body"] as const) {
    const file = brand.fonts[role];
    if (file === undefined) continue;
    faces.push(
      `@font-face { font-family: "site-${role}"; src: url("fonts/${file}"); font-display: swap; }`,
    );
  }
  const body = brand.fonts.body ? `"site-body", ${FALLBACK_SANS}` : FALLBACK_SANS;
  const heading = brand.fonts.heading ? `"site-heading", ${body}` : body;
  return `${faces.join("\n")}${faces.length > 0 ? "\n" : ""}:root {
  --ink: ${brand.ink};
  --paper: ${brand.paper};
  --accent: ${brand.accent};
  --text: var(--ink);
  --background: var(--paper);
  --font-body: ${body};
  --font-heading: ${heading};
  color-scheme: light dark;
}
@media (prefers-color-scheme: dark) {
  :root { --text: var(--paper); --background: var(--ink); }
}
* { box-sizing: border-box; }
html { background: var(--background); color: var(--text); }
body {
  margin: 0 auto;
  max-width: 44rem;
  padding: 1.5rem 1.25rem 3rem;
  font-family: var(--font-body);
  font-size: 1.0625rem;
  line-height: 1.6;
}
h1, h2, h3, h4, h5, h6 { font-family: var(--font-heading); line-height: 1.25; }
h1 { font-size: 2rem; margin: 0.5rem 0 0.25rem; }
h2 { font-size: 1.35rem; margin: 2rem 0 0.5rem; }
a { color: inherit; text-decoration-color: var(--accent); text-decoration-thickness: 0.12em; text-underline-offset: 0.18em; }
a:hover { text-decoration-thickness: 0.2em; }
a:focus-visible, .skip:focus { outline: 3px solid var(--accent); outline-offset: 2px; border-radius: 2px; }
.skip { position: absolute; left: -999rem; }
.skip:focus { left: 1rem; top: 1rem; background: var(--background); padding: 0.5rem 0.75rem; }
.site-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; padding-bottom: 1rem; border-bottom: 4px solid var(--accent); }
.home { display: inline-flex; align-items: center; gap: 0.6rem; font-family: var(--font-heading); font-weight: 700; font-size: 1.15rem; text-decoration: none; }
.logo { width: 2rem; height: 2rem; object-fit: contain; }
.languages ul { display: flex; gap: 0.75rem; list-style: none; margin: 0; padding: 0; font-size: 0.95rem; }
.languages a[aria-current="page"] { font-weight: 700; text-decoration: none; }
.releases { list-style: none; margin: 0; padding: 0; }
.releases > li { padding: 0.25rem 0 1.25rem; border-bottom: 1px solid color-mix(in srgb, var(--text) 15%, transparent); }
.releases h2 a { text-decoration: none; }
.releases h2 a:hover { text-decoration: underline; text-decoration-color: var(--accent); }
.meta { margin: 0 0 0.75rem; opacity: 0.75; font-size: 0.95rem; }
.badge { display: inline-block; margin-left: 0.5rem; padding: 0 0.5rem; border: 1px solid var(--accent); border-radius: 999px; font-size: 0.8rem; }
.items { padding-left: 1.2rem; }
.items li { margin: 0.5rem 0; }
.items .summary { display: block; }
.back { margin: 1.5rem 0 0; font-size: 0.95rem; }
.hero { display: block; width: 100%; height: auto; margin: 1rem 0; border-radius: 0.75rem; }
.notes li { margin: 0.4rem 0; }
.notes pre { overflow-x: auto; padding: 0.75rem; border-radius: 0.5rem; background: color-mix(in srgb, var(--text) 8%, transparent); }
.notes code { font-size: 0.92em; }
.notes blockquote { margin: 1rem 0; padding-left: 1rem; border-left: 4px solid var(--accent); }
.notes table { border-collapse: collapse; }
.notes th, .notes td { padding: 0.3rem 0.6rem; border: 1px solid color-mix(in srgb, var(--text) 20%, transparent); }
.align-center { text-align: center; }
.align-right { text-align: right; }
.search { display: flex; flex-wrap: wrap; align-items: end; gap: 0.75rem; margin: 1.25rem 0 0.5rem; }
.search-field { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.95rem; }
.search-field input { min-width: 14rem; }
.search input, .search select, .search button { font: inherit; color: inherit; background: var(--background); padding: 0.35rem 0.5rem; border: 1px solid color-mix(in srgb, var(--text) 35%, transparent); border-radius: 0.4rem; }
.search button { cursor: pointer; }
.search input:focus-visible, .search select:focus-visible, .search button:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.search-status { margin: 0 0 0.5rem; font-size: 0.95rem; opacity: 0.8; }
[hidden] { display: none !important; }
.site-footer { display: flex; gap: 1.25rem; margin-top: 3rem; padding-top: 1rem; border-top: 1px solid color-mix(in srgb, var(--text) 15%, transparent); font-size: 0.9rem; }
`;
}
