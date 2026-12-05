// SPDX-License-Identifier: Apache-2.0
// Copies the user-facing pages of docs/ into content/docs for Fumadocs. docs/ stays the only
// source: this runs before every dev and build, and its output is gitignored.
//
// For each page it lifts the "# Title" line into front matter, takes the first plain paragraph as
// the description, and rewrites links: links between synced pages become site routes, and links
// to anything else in the repository point at GitHub.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, posix } from "node:path";
import { fileURLToPath } from "node:url";

const app = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = join(app, "..", "..");
const out = join(app, "content", "docs");
const blob = "https://github.com/cwaits6/justshipped/blob/main/";
const tree = "https://github.com/cwaits6/justshipped/tree/main/";

// Page order and sections. The first page is the docs home. Pages for contributors
// (decisions.md, eval.md) stay on GitHub.
const sections = [
  ["Start", ["getting-started", "outputs", "release-flow", "faq"]],
  ["Run it", ["action", "ci", "gitlab", "studio", "mcp", "site"]],
  ["Send it", ["targets", "schedulers", "webhook"]],
  ["Configure and extend", ["config", "plugins", "security"]],
];
const home = sections[0][1][0];
const pages = sections.flatMap(([, names]) => names);
const slugOf = (name) => (name === home ? "index" : name);
const routeOf = (name) => (name === home ? "/" : `/${name}`);

function rewriteLink(href) {
  if (/^([a-z]+:|#|\/)/i.test(href)) return href;
  const [path, hash = ""] = href.split("#");
  const anchor = hash ? `#${hash}` : "";
  const doc = /^(?:\.\/)?([a-z0-9-]+)\.md$/i.exec(path);
  if (doc && pages.includes(doc[1])) return `${routeOf(doc[1])}${anchor}`;
  const target = posix.normalize(posix.join("docs", path));
  if (target.startsWith("..")) return href;
  return `${path.endsWith("/") ? tree : blob}${target}${anchor}`;
}

const plain = (text) =>
  text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[`*_]/g, "")
    .replace(/\s+/g, " ")
    .trim();

function convert(name) {
  const source = readFileSync(join(repo, "docs", `${name}.md`), "utf8");
  const lines = source.split("\n");
  const h1 = lines.findIndex((line) => line.startsWith("# "));
  const title = h1 >= 0 ? lines[h1].slice(2).trim() : name;
  let body = (h1 >= 0 ? lines.slice(h1 + 1) : lines).join("\n").replace(/^\n+/, "");

  // The first plain paragraph becomes the description, shown under the title, so it leaves the body.
  const [first = "", ...rest] = body.split(/\n\s*\n/);
  const isProse = /^[A-Za-z`[*]/.test(first) && !/\n[-*|]/.test(first);
  const description = isProse ? plain(first) : "";
  if (isProse) body = rest.join("\n\n");

  // Rewrite links outside fenced code blocks only.
  body = body
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/\]\(<?([^)\s>]+)>?\)/g, (_, href) => `](${rewriteLink(href)})`),
    )
    .join("");

  const front = [`title: ${JSON.stringify(title)}`];
  if (description) front.push(`description: ${JSON.stringify(description)}`);
  return `---\n${front.join("\n")}\n---\n\n${body}`;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const name of pages) writeFileSync(join(out, `${slugOf(name)}.md`), convert(name));
const meta = {
  title: "Docs",
  pages: sections.flatMap(([label, names]) => [`---${label}---`, ...names.map(slugOf)]),
};
writeFileSync(join(out, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);

// The landing page's self-hosted fonts, so the docs make no third-party requests either.
const fonts = join(app, "fonts");
mkdirSync(fonts, { recursive: true });
for (const file of [
  "Inter-Regular.woff2",
  "Inter-Bold.woff2",
  "JetBrainsMono-Regular.woff2",
  "JetBrainsMono-Bold.woff2",
]) {
  copyFileSync(normalize(join(app, "..", "assets", "fonts", file)), join(fonts, file));
}

console.log(`synced ${pages.length} pages from docs/`);
