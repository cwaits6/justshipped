// SPDX-License-Identifier: Apache-2.0
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Change, type Item, ReleaseBundle, WhatsNew } from "@justshipped/sdk";
import { XMLParser } from "fast-xml-parser";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle";
import { siteImageUrls } from "../outputs/public-images";
import { escapeHtml, markdownToHtml } from "./html";
import { SEARCH_PATH } from "./pages";
import {
  buildSite,
  SITE_MANIFEST,
  SiteError,
  type SiteOptions,
  WIDGET_PATH,
  writeSite,
} from "./site";

const MEMO = "Tell support the sync rework ships behind the beta flag.";
const SECURITY_TITLE = "fix(auth): stop leaking the sync token in logs";
const EMBARGO_TITLE = "feat: Pebble for the wrist, under wraps";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function change(id: string, title: string, extra: Partial<Change["classification"]> = {}): Change {
  return {
    id,
    source: "git",
    title,
    labels: [],
    paths: [],
    breaking: false,
    linked: [],
    hints: { prNumbers: [], ticketRefs: [] },
    classification: {
      audience: "public",
      kind: "new",
      importance: 3,
      decidedBy: "rule",
      reason: "A test change.",
      security: false,
      embargoed: false,
      excluded: false,
      ...extra,
    },
    folded: false,
  };
}

function item(id: string, title: string, changeIds: string[], audience = "public"): Item {
  return {
    id,
    title,
    summary: `${title}, now in Pebble.`,
    kind: "new",
    importance: 3,
    audience,
    changeIds,
  };
}

interface Fixture {
  version: string;
  generatedAt: string;
  changes: Change[];
  items: Item[];
  changelog: string;
  prerelease?: boolean;
  files?: Record<string, string | Uint8Array<ArrayBuffer>>;
  outputs?: Partial<ReleaseBundle["outputs"]>;
  french?: { changelog: string; items: { id: string; title: string; summary: string }[] };
  app?: string;
}

async function writeRelease(bundleDir: string, fixture: Fixture): Promise<string> {
  const dir = join(bundleDir, fixture.version);
  const bundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app: fixture.app ?? "Pebble",
    version: fixture.version,
    prerelease: fixture.prerelease ?? false,
    languages: fixture.french ? ["en", "fr"] : ["en"],
    range: { from: null, to: fixture.version },
    generatedAt: fixture.generatedAt,
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: fixture.changes,
    items: fixture.items,
    genericLine: null,
    outputs: { changelog: { path: "changelog.md" }, ...fixture.outputs },
    ...(fixture.french
      ? {
          translations: {
            fr: {
              items: fixture.french.items,
              outputs: { changelog: { path: "fr/changelog.md" } },
            },
          },
        }
      : {}),
  });
  await writeBundle(dir, bundle, {
    "changelog.md": fixture.changelog,
    ...(fixture.french ? { "fr/changelog.md": fixture.french.changelog } : {}),
    ...fixture.files,
  });
  return dir;
}

describe("markdownToHtml", () => {
  it("drops raw HTML and front matter, escapes text and keeps only http(s) links", () => {
    const html = markdownToHtml(
      [
        "---",
        "app: Pebble",
        "---",
        "",
        "# Big",
        "",
        "<script>alert(1)</script>",
        "",
        'Text with <img src=x onerror="alert(1)"> inside & "quotes".',
        "",
        "- [site](https://pebble.example.com/a?b=1&c=2)",
        "- [bad](javascript:alert(1))",
        "- ![a picture](https://tracker.example.com/pixel.png)",
        "- `<b>code</b>`",
        "",
        "| a | b |",
        "| :-- | --: |",
        "| 1 | 2 |",
      ].join("\n"),
    );
    expect(html).not.toMatch(/<script|<img|onerror|javascript:|tracker\.example\.com|app: Pebble/);
    expect(html).toContain("<h2>Big</h2>");
    expect(html).toContain("Text with  inside &amp; &quot;quotes&quot;.");
    expect(html).toContain(
      '<a href="https://pebble.example.com/a?b=1&amp;c=2" rel="noopener noreferrer">site</a>',
    );
    expect(html).toContain("<span>bad</span>");
    expect(html).toContain("<span>a picture</span>");
    expect(html).toContain("<code>&lt;b&gt;code&lt;/b&gt;</code>");
    expect(html).toContain('<th class="align-left">a</th>');
  });

  it("escapes every character HTML gives a meaning to", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>\u0007`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });
});

describe("buildSite", () => {
  let cwd: string;
  let bundleDir: string;
  let warnings: string[];

  const options = (extra: Partial<SiteOptions> = {}): SiteOptions => ({
    cwd,
    widget: "// SPDX-License-Identifier: Apache-2.0\n// the widget\n",
    warn: (message) => warnings.push(message),
    ...extra,
  });
  const read = (path: string) => readFile(join(cwd, "site", path), "utf8");

  async function config(extra: Record<string, unknown> = {}) {
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        brand: { colors: { ink: "#1f2a30", paper: "#f7f3ea", accent: "#f2b84b" } },
        ...extra,
      }),
    );
  }

  async function allSiteText(): Promise<string> {
    const files = await readdir(join(cwd, "site"), { recursive: true, withFileTypes: true });
    const texts = await Promise.all(
      files
        .filter((entry) => entry.isFile())
        .map((entry) => readFile(join(entry.parentPath, entry.name), "utf8")),
    );
    return texts.join("\n");
  }

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-site-"));
    bundleDir = join(cwd, "releases");
    warnings = [];
    await config();
    await writeRelease(bundleDir, {
      version: "1.9.0",
      generatedAt: "2026-04-01T10:00:00.000Z",
      changes: [change("c:old", "feat: calendar view")],
      items: [item("i1", "Calendar view", ["c:old"])],
      changelog: "---\napp: Pebble\n---\n\n## New\n\n- Calendar view\n",
    });
    // A fixture of hostile changelog text, written to a temp folder; nothing renders it here.
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
    await writeRelease(bundleDir, {
      version: "2.0.0",
      generatedAt: "2026-05-04T10:00:00.000Z",
      changes: [
        change("c:a", "feat: streak levels"),
        change("c:sec", SECURITY_TITLE, { security: true }),
        change("c:emb", EMBARGO_TITLE, { embargoed: true, excluded: true }),
        change("c:team", "feat: admin export"),
      ],
      items: [
        item("i1", "Streak levels", ["c:a"]),
        item("i2", "Wrist app", ["c:emb"]),
        item("i3", "Token fix", ["c:sec"]),
        item("i4", "Admin export", ["c:team"], "internal"),
      ],
      changelog: [
        "---",
        "app: Pebble",
        "version: 2.0.0",
        "---",
        "",
        "## New",
        "",
        "- Streak levels <script>alert('x')</script>",
        '- <img src="https://tracker.example.com/p.png" onerror="alert(1)">Notes',
        "- [Read more](https://pebble.example.com/blog/streaks)",
        "",
      ].join("\n"),
      outputs: { post: { path: "post.md", images: ["images/card-blog.png"] } },
      files: {
        "post.md": "# Streak levels\n",
        "images/card-blog.png": PNG,
        "internal/support.md": `# For support\n\n${MEMO}\n`,
      },
    });
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("writes an index, a page per release, the feed, whats-new.json and the widget", async () => {
    const result = await buildSite(options());
    expect(result.dir).toBe(join(cwd, "site"));
    expect(result.files).toEqual(
      [
        ".nojekyll",
        "404.html",
        "assets/site.css",
        "changelog.md",
        "feed.xml",
        "index.html",
        "llms.txt",
        "releases/1.9.0/index.html",
        "releases/2.0.0/image.png",
        "releases/2.0.0/index.html",
        WIDGET_PATH,
        "whats-new.json",
      ].sort(),
    );
    expect(result.releases).toEqual([
      { version: "2.0.0", languages: ["en"] },
      { version: "1.9.0", languages: ["en"] },
    ]);
    const index = await read("index.html");
    // Newest first, with relative links.
    expect(index.indexOf("releases/2.0.0/index.html")).toBeLessThan(
      index.indexOf("releases/1.9.0/index.html"),
    );
    expect(index).toContain('href="assets/site.css"');
    expect(index).toContain('href="feed.xml"');
    expect(index).not.toMatch(/<script|https?:\/\//);
    const page = await read("releases/2.0.0/index.html");
    expect(page).toContain('href="../../assets/site.css"');
    expect(page).toContain('href="../../index.html"');
    expect(page).toContain('<img class="hero" src="image.png" alt="">');
    expect(page).toContain(
      '<a href="https://pebble.example.com/blog/streaks" rel="noopener noreferrer">Read more</a>',
    );
    expect(await readFile(join(cwd, "site", "releases/2.0.0/image.png"))).toEqual(Buffer.from(PNG));
    expect(await read(WIDGET_PATH)).toContain("the widget");
    const manifest = JSON.parse(await read(SITE_MANIFEST));
    expect(manifest.files).toEqual(result.files);
    // The same notes as Markdown, newest first, and an index of them for language models.
    const changelog = await read("changelog.md");
    expect(changelog.startsWith("# Pebble changelog\n")).toBe(true);
    expect(changelog.indexOf("## 2.0.0 (2026-05-04)")).toBeGreaterThan(0);
    expect(changelog.indexOf("## 2.0.0 (2026-05-04)")).toBeLessThan(
      changelog.indexOf("## 1.9.0 (2026-04-01)"),
    );
    expect(changelog).toContain("### New\n\n- Calendar view");
    expect(changelog).toContain("- [Read more](https://pebble.example.com/blog/streaks)");
    expect(changelog).not.toMatch(/<script|<img|onerror|tracker\.example\.com|app: Pebble|omitted/);
    const llms = await read("llms.txt");
    expect(llms.startsWith("# Pebble\n")).toBe(true);
    expect(llms).toContain("- [Changelog](changelog.md)");
    expect(llms).toContain("- [What's new](whats-new.json)");
    expect(llms).not.toMatch(/support|https?:\/\//);
  });

  it("drops raw HTML in changelog text", async () => {
    await buildSite(options());
    const page = await read("releases/2.0.0/index.html");
    expect(page).not.toMatch(/<script|<\/script|onerror|tracker\.example\.com/);
    // The tags go; words between them stay as escaped text.
    expect(page).toContain("<li>Streak levels alert(&#39;x&#39;)</li>");
    expect(page).toContain("Notes");
  });

  it("lists only shown items and never a team file, a hidden change or a private file", async () => {
    await buildSite(options());
    const everything = await allSiteText();
    expect(everything).not.toContain(MEMO);
    expect(everything).not.toMatch(/internal|support\.md|Wrist app|Token fix|Admin export/);
    expect(everything).not.toContain(SECURITY_TITLE);
    expect(everything).not.toContain(EMBARGO_TITLE);
    const feed = WhatsNew.parse(JSON.parse(await read("whats-new.json")));
    expect(feed.entries.map((entry) => entry.version)).toEqual(["2.0.0", "1.9.0"]);
    expect(feed.entries[0]?.items.map((i) => i.title)).toEqual(["Streak levels"]);
    // With no address for the site, entries carry no link.
    expect(feed.entries[0]?.url).toBeUndefined();
  });

  it("links each release in the feeds when the site's address is known", async () => {
    const result = await buildSite(options({ url: "https://pebble.example.com/changelog" }));
    expect(result.url).toBe("https://pebble.example.com/changelog/");
    expect(result.basePath).toBe("/changelog/");
    const feed = WhatsNew.parse(JSON.parse(await read("whats-new.json")));
    expect(feed.entries[0]?.url).toBe("https://pebble.example.com/changelog/releases/2.0.0/");
    const llms = await read("llms.txt");
    expect(llms).toContain("- [Changelog](https://pebble.example.com/changelog/changelog.md)");
    expect(llms).toContain("- [What's new](https://pebble.example.com/changelog/whats-new.json)");
    const atom = new XMLParser({ ignoreAttributes: false }).parse(await read("feed.xml"));
    expect(atom.feed.entry).toHaveLength(2);
    expect(atom.feed.entry[0].link["@_href"]).toBe(
      "https://pebble.example.com/changelog/releases/2.0.0/",
    );
    expect(atom.feed.entry[0].content["#text"]).toBe(
      "- Streak levels: Streak levels, now in Pebble.",
    );
    const notFound = await read("404.html");
    expect(notFound).toContain('href="/changelog/assets/site.css"');
    expect(notFound).toContain('href="/changelog/index.html"');
  });

  it("falls back to / with a warning when the address's path is not plain folders", async () => {
    await config({ outputs: { site: { url: "https://pebble.example.com/my%20notes/" } } });
    const result = await buildSite(options());
    expect(result.url).toBe("https://pebble.example.com/my%20notes/");
    expect(result.basePath).toBe("/");
    expect(warnings.filter((w) => w.includes("base_path"))).toHaveLength(1);
    expect(await read("404.html")).toContain('href="/assets/site.css"');
    // An explicit base path is still held to the strict rule.
    await expect(buildSite(options({ basePath: "/my%20notes/" }))).rejects.toThrow(SiteError);
  });

  it("takes the base path from the config, and refuses one that is not a plain path", async () => {
    await config({ outputs: { site: { base_path: "/notes/" } } });
    const result = await buildSite(options());
    expect(result.basePath).toBe("/notes/");
    await expect(buildSite(options({ basePath: "/../x/" }))).rejects.toThrow(SiteError);
    await expect(buildSite(options({ basePath: "https://x/" }))).rejects.toThrow(SiteError);
    await expect(buildSite(options({ url: "ftp://pebble.example.com/" }))).rejects.toThrow(
      SiteError,
    );
  });

  it("lists a release's shown items instead of notes that may name a change hidden since", async () => {
    await writeRelease(bundleDir, {
      version: "2.1.0",
      generatedAt: "2026-06-01T10:00:00.000Z",
      changes: [
        change("c:x", "feat: streak freeze"),
        { ...change("c:late", "feat: watch faces"), labels: ["release:embargo"] },
      ],
      items: [item("i1", "Streak freeze", ["c:x"]), item("i2", "Watch faces", ["c:late"])],
      changelog: "## New\n\n- Streak freeze\n- Watch faces\n",
    });
    await buildSite(options());
    const page = await read("releases/2.1.0/index.html");
    expect(page).toContain("<strong>Streak freeze</strong>");
    expect(page).not.toContain("Watch faces");
    expect(warnings.join("\n")).toMatch(/2\.1\.0 \(en\) has a change/);
    // The Markdown feed falls back to the same list.
    const changelog = await read("changelog.md");
    expect(changelog).toContain(
      "## 2.1.0 (2026-06-01)\n\n- **Streak freeze**: Streak freeze, now in Pebble.",
    );
    expect(changelog).not.toContain("Watch faces");
  });

  it("writes each language under its folder, leaving out releases not written in it", async () => {
    await config({ outputs: { languages: ["en", "fr"] } });
    await writeRelease(bundleDir, {
      version: "2.1.0",
      generatedAt: "2026-06-01T10:00:00.000Z",
      changes: [change("c:x", "feat: streak freeze")],
      items: [item("i1", "Streak freeze", ["c:x"])],
      changelog: "## New\n\n- Streak freeze\n",
      french: {
        changelog: "## Nouveau\n\n- Pause des séries\n",
        items: [{ id: "i1", title: "Pause des séries", summary: "Une pause." }],
      },
    });
    const result = await buildSite(options());
    expect(result.releases[0]).toEqual({ version: "2.1.0", languages: ["en", "fr"] });
    const fr = await read("fr/index.html");
    expect(fr).toContain('<html lang="fr">');
    expect(fr).toContain('href="releases/2.1.0/index.html"');
    expect(fr).not.toContain("releases/2.0.0/");
    expect(fr).toContain('href="../assets/site.css"');
    expect(fr).toContain('href="../index.html" lang="en" hreflang="en"');
    const page = await read("fr/releases/2.1.0/index.html");
    expect(page).toContain("Pause des séries");
    expect(page).toContain('href="../../../assets/site.css"');
    expect(page).toContain('href="../../../releases/2.1.0/index.html" lang="en"');
    const feed = WhatsNew.parse(JSON.parse(await read("fr/whats-new.json")));
    expect(feed.entries.map((e) => [e.version, e.items[0]?.title])).toEqual([
      ["2.1.0", "Pause des séries"],
    ]);
    expect(existsSync(join(cwd, "site", "fr/feed.xml"))).toBe(true);
    const frChangelog = await read("fr/changelog.md");
    expect(frChangelog).toContain("## 2.1.0 (2026-06-01)\n\n### Nouveau\n\n- Pause des séries");
    expect(frChangelog).not.toContain("2.0.0");
    const llms = await read("llms.txt");
    expect(llms).toContain("- [Changelog (fr)](fr/changelog.md)");
    expect(llms).toContain("- [What's new (fr)](fr/whats-new.json)");
  });

  it("keeps hidden, team-only and requester text out of changelog.md and llms.txt", async () => {
    const REQUESTER = "Requested by dana@pebble.example.com";
    await writeRelease(bundleDir, {
      version: "2.2.0",
      generatedAt: "2026-07-01T10:00:00.000Z",
      changes: [
        { ...change("c:y", "feat: streak calendar export"), author: REQUESTER, body: REQUESTER },
        change("c:sec2", "fix: rotate the leaked sync token", { security: true }),
        change("c:emb2", "feat: secret watch launch", { embargoed: true, excluded: true }),
        change("c:out", "chore: drop the old beta banner", { excluded: true }),
      ],
      items: [
        item("i1", "Calendar export", ["c:y"]),
        item("i2", "Token rotation", ["c:sec2"]),
        item("i3", "Watch launch", ["c:emb2"]),
        item("i4", "Beta banner", ["c:out"]),
      ],
      // Notes that repeat a hidden change are not shown as written: the shown items are.
      changelog: "## New\n\n- Calendar export\n- Rotate the leaked sync token\n",
      outputs: { versions: { support: { path: "internal/support.md" } } },
      files: { "internal/support.md": `# For support\n\n${MEMO}\n` },
    });
    await buildSite(options());
    const feed = `${await read("changelog.md")}\n${await read("llms.txt")}`;
    expect(feed).toContain("- **Calendar export**: Calendar export, now in Pebble.");
    expect(feed).toContain("- Streak levels alert('x')");
    for (const hidden of [
      MEMO,
      REQUESTER,
      SECURITY_TITLE,
      EMBARGO_TITLE,
      "leaked sync token",
      "Token rotation",
      "Watch launch",
      "secret watch",
      "Beta banner",
      "Wrist app",
      "Token fix",
      "Admin export",
    ]) {
      expect(feed, hidden).not.toContain(hidden);
    }
    expect(feed).not.toMatch(/internal|support/i);
    expect(existsSync(join(cwd, "site", "support"))).toBe(false);
  });

  it("publishes the support memos under support/ only when the owner turns it on", async () => {
    await writeRelease(bundleDir, {
      version: "2.1.0",
      generatedAt: "2026-06-01T10:00:00.000Z",
      changes: [change("c:x", "feat: streak freeze")],
      items: [item("i1", "Streak freeze", ["c:x"])],
      changelog: "## New\n\n- Streak freeze\n",
      outputs: { versions: { support: { path: "internal/support.md" } } },
      files: { "internal/support.md": `# For support\n\n${MEMO}\n` },
    });
    await buildSite(options());
    expect(existsSync(join(cwd, "site", "support"))).toBe(false);
    expect(await allSiteText()).not.toContain(MEMO);

    await config({ outputs: { site: { support: true } } });
    const result = await buildSite(options());
    expect(result.files).toContain("support/changelog.md");
    const support = await read("support/changelog.md");
    expect(support.startsWith("# Pebble support notes\n")).toBe(true);
    // Only a release whose memo the bundle records; the heading moves below the release's.
    expect(support).toContain(`## 2.1.0 (2026-06-01)\n\n### For support\n\n${MEMO}`);
    expect(support).not.toContain("## 2.0.0");
    expect(await read("llms.txt")).toContain("- [Support notes](support/changelog.md)");
    // The public feed never holds the memo either way.
    expect(await read("changelog.md")).not.toContain(MEMO);

    // Turned off again, the next build removes it.
    await config();
    const again = await buildSite(options());
    expect(again.removed).toContain("support/changelog.md");
    expect(await read("llms.txt")).not.toContain("support");
  });

  it("leaves out a support memo that repeats a hidden change", async () => {
    await config({ outputs: { site: { support: true } } });
    await writeRelease(bundleDir, {
      version: "2.1.0",
      generatedAt: "2026-06-01T10:00:00.000Z",
      changes: [
        change("c:x", "feat: streak freeze"),
        change("c:sec", SECURITY_TITLE, { security: true }),
      ],
      items: [item("i1", "Streak freeze", ["c:x"])],
      changelog: "## New\n\n- Streak freeze\n",
      outputs: { versions: { support: { path: "internal/support.md" } } },
      files: { "internal/support.md": `# For support\n\nWe ${SECURITY_TITLE.slice(10)}.\n` },
    });
    await buildSite(options());
    expect(await read("support/changelog.md")).not.toContain("leaking");
    expect(warnings.join("\n")).toMatch(/support memo of 2\.1\.0 repeats/);
  });

  it("uses the brand's colors, logo and fonts, copied from inside the repository", async () => {
    await mkdir(join(cwd, "brand"));
    await writeFile(join(cwd, "brand", "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
    await writeFile(join(cwd, "brand", "Body.woff2"), "font");
    await config({
      brand: {
        colors: { ink: "#1f2a30", paper: "#f7f3ea", accent: "#f2b84b" },
        logo: "brand/logo.svg",
        fonts: { body: { file: "brand/Body.woff2", name: 'Body"; } body { color: red' } },
      },
    });
    await buildSite(options());
    const css = await read("assets/site.css");
    expect(css).toContain("--ink: #1f2a30;");
    expect(css).toContain("--accent: #f2b84b;");
    expect(css).toContain('@font-face { font-family: "site-body"; src: url("fonts/body.woff2");');
    // The font's own name never reaches the stylesheet.
    expect(css).not.toContain("color: red");
    expect(await read("assets/fonts/body.woff2")).toBe("font");
    expect(await read("assets/logo.svg")).toContain("<svg");
    expect(await read("index.html")).toContain('src="assets/logo.svg"');

    await config({ brand: { logo: "../outside.png" } });
    await expect(buildSite(options())).rejects.toThrow(/inside the repository/);
  });

  it("refuses a site folder inside the bundle folder or holding it", async () => {
    await expect(buildSite(options({ out: "releases/site" }))).rejects.toThrow(
      /inside the bundle folder/,
    );
    await expect(buildSite(options({ out: "." }))).rejects.toThrow(/bundle folder is inside it/);
  });

  it("refuses a folder of other files, and a linked one", async () => {
    await mkdir(join(cwd, "docs"));
    await writeFile(join(cwd, "docs", "index.html"), "mine");
    await expect(buildSite(options({ out: "docs" }))).rejects.toThrow(/did not write/);
    expect(await readFile(join(cwd, "docs", "index.html"), "utf8")).toBe("mine");

    const elsewhere = await mkdtemp(join(tmpdir(), "justshipped-elsewhere-"));
    try {
      await symlink(elsewhere, join(cwd, "linked"));
      await expect(buildSite(options({ out: "linked" }))).rejects.toThrow(/symlink/);
      expect(await readdir(elsewhere)).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("refuses to write through a symlink inside the site folder", async () => {
    await buildSite(options());
    const elsewhere = await mkdtemp(join(tmpdir(), "justshipped-elsewhere-"));
    try {
      await rm(join(cwd, "site", "assets"), { recursive: true });
      await symlink(elsewhere, join(cwd, "site", "assets"));
      await expect(buildSite(options())).rejects.toThrow(/symlink/);
      expect(await readdir(elsewhere)).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it("resumes after a first build that stopped partway, and cleans up what it left", async () => {
    const out = join(cwd, "site");
    const files = new Map<string, string>([
      ["a.html", "a"],
      ["b/old.html", "old"],
      ["c.html", "c"],
    ]);
    let written = 0;
    const failing = async (path: string, data: string | Uint8Array) => {
      if (++written === 3) throw new Error("disk full");
      await writeFile(path, data);
    };
    await expect(writeSite(out, files, failing)).rejects.toThrow("disk full");
    expect(existsSync(join(out, "b/old.html"))).toBe(true);
    const listed = JSON.parse(await readFile(join(out, SITE_MANIFEST), "utf8"));
    expect(listed.files).toEqual(["a.html", "b/old.html", "c.html"]);

    // The rerun is not refused, and removes the partial build's file it no longer makes.
    await writeFile(join(out, "CNAME"), "pebble.example.com\n");
    const result = await buildSite(options());
    // c.html was never written, so there is nothing of it to remove.
    expect(result.removed).toEqual(["a.html", "b/old.html"]);
    expect(existsSync(join(out, "b"))).toBe(false);
    expect(await read("CNAME")).toBe("pebble.example.com\n");
    expect(JSON.parse(await read(SITE_MANIFEST)).files).toEqual(result.files);
  });

  it("removes what an earlier build wrote and this one does not, and nothing else", async () => {
    await buildSite(options());
    await writeFile(join(cwd, "site", "CNAME"), "pebble.example.com\n");
    await rm(join(bundleDir, "1.9.0"), { recursive: true });
    const result = await buildSite(options());
    expect(result.removed).toEqual(["releases/1.9.0/index.html"]);
    expect(existsSync(join(cwd, "site", "releases", "1.9.0"))).toBe(false);
    expect(await read("CNAME")).toBe("pebble.example.com\n");
  });

  it("leaves out other apps' bundles and roundups", async () => {
    await writeRelease(bundleDir, {
      app: "Other",
      version: "9.9.9",
      generatedAt: "2026-07-01T10:00:00.000Z",
      changes: [change("c:o", "feat: other")],
      items: [item("i1", "Other thing", ["c:o"])],
      changelog: "- Other thing\n",
    });
    await mkdir(join(bundleDir, "roundups", "2026-05"), { recursive: true });
    const result = await buildSite(options());
    expect(result.releases.map((r) => r.version)).toEqual(["2.0.0", "1.9.0"]);
    expect(await allSiteText()).not.toContain("Other thing");
  });

  it("tags whats-new.json items with their areas' roles from the config, and nothing else", async () => {
    const release = {
      version: "2.1.0",
      generatedAt: "2026-10-02T10:00:00.000Z",
      changes: [change("c:t", "feat: team check-ins"), change("c:s", "feat: streak freeze")],
      items: [
        { ...item("i1", "Team check-ins", ["c:t"]), areas: ["teams"] },
        { ...item("i2", "Streak freeze", ["c:s"]), areas: ["streaks", "teams"] },
      ],
      changelog: "## New\n\n- Team check-ins\n- Streak freeze\n",
    };
    const app = { name: "Pebble", site: "https://pebble.example.com" };
    await config({ app: { ...app, areas: { teams: {}, streaks: {} } } });
    await writeRelease(bundleDir, release);
    await buildSite(options());
    const before = {
      feed: await read("feed.xml"),
      index: await read("index.html"),
      page: await read("releases/2.1.0/index.html"),
    };
    expect((await read("whats-new.json")).includes('"roles"')).toBe(false);

    await config({
      app: {
        ...app,
        areas: { teams: { roles: ["coach"] }, streaks: { roles: ["member", "coach"] } },
      },
    });
    await buildSite(options());
    const feed = WhatsNew.parse(JSON.parse(await read("whats-new.json")));
    expect(feed.schemaVersion).toBe(3);
    expect(feed.entries[0]?.items.map(({ title, roles }) => ({ title, roles }))).toEqual([
      { title: "Team check-ins", roles: ["coach"] },
      { title: "Streak freeze", roles: ["coach", "member"] },
    ]);
    // A release without areas carries no roles.
    expect(feed.entries.at(-1)?.items.some((entry) => entry.roles !== undefined)).toBe(false);
    // The pages and feed.xml do not read roles.
    expect(await read("feed.xml")).toBe(before.feed);
    expect(await read("index.html")).toBe(before.index);
    expect(await read("releases/2.1.0/index.html")).toBe(before.page);
  });

  describe("outputs.site.search", () => {
    const SCRIPT = "// SPDX-License-Identifier: Apache-2.0\n// the search\n";
    const PLAIN_CSP =
      "default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'";
    const SEARCH_CSP = `${PLAIN_CSP}; script-src 'self'; require-trusted-types-for 'script'`;
    const cspOf = (html: string) =>
      /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];

    async function withAreas() {
      await config({
        app: {
          name: "Pebble",
          site: "https://pebble.example.com",
          areas: {
            streaks: { name: 'Streaks <b onmouseover="x">' },
            calendar: {},
            sync: { name: "Sync" },
          },
        },
      });
      await writeRelease(bundleDir, {
        version: "2.1.0",
        generatedAt: "2026-10-02T10:00:00.000Z",
        changes: [change("c:s", "feat: streak freeze"), change("c:c", "feat: calendar export")],
        items: [
          { ...item("i1", "Streak freeze", ["c:s"]), areas: ["streaks"] },
          { ...item("i2", "Calendar export", ["c:c"]), areas: ["calendar", "streaks"] },
        ],
        changelog: "## New\n\n- Streak freeze\n- Calendar export\n",
      });
    }

    it("is on by default: each index loads the site's own script under a CSP that allows only it", async () => {
      await withAreas();
      const result = await buildSite(options({ search: SCRIPT }));
      expect(result.files).toContain(SEARCH_PATH);
      expect(await read(SEARCH_PATH)).toBe(SCRIPT);
      const index = await read("index.html");
      expect(cspOf(index)).toBe(SEARCH_CSP);
      expect(index).toContain('<script src="assets/search.js" defer></script>');
      expect(index).toContain(
        '<ol class="releases" data-search data-filters="area version month">',
      );
      expect(index).toContain('<li data-version="2.1.0" data-month="2026-10">');
      expect(index).toContain('<li data-areas="calendar streaks"><strong>Calendar export</strong>');
      // The areas' names, in the config's order and escaped, in a template no page shows.
      expect(index).toContain(
        '<template class="search-areas"><span data-area="streaks">Streaks &lt;b onmouseover=&quot;x&quot;&gt;</span><span data-area="calendar">calendar</span><span data-area="sync">Sync</span></template>',
      );
      // No inline script, no event handler and no style attribute in any page.
      for (const path of result.files.filter((file) => file.endsWith(".html"))) {
        const page = await read(path);
        expect(page, path).not.toMatch(/<script(?![^>]*\bsrc=)|<script[^>]*>[^<]+<\/script>/);
        expect(page, path).not.toMatch(/<[^>]*\s(?:on[a-z]+|style)=/);
      }
      // Release pages and the 404 page load no script and keep the plain policy.
      for (const path of ["releases/2.1.0/index.html", "releases/2.0.0/index.html", "404.html"]) {
        const page = await read(path);
        expect(cspOf(page), path).toBe(PLAIN_CSP);
        expect(page, path).not.toContain("<script");
        expect(page, path).not.toContain("data-search");
      }
    });

    it("loads the script from the site's root in each language's index", async () => {
      await config({ outputs: { languages: ["en", "fr"] } });
      await writeRelease(bundleDir, {
        version: "2.2.0",
        generatedAt: "2026-11-01T10:00:00.000Z",
        changes: [change("c:x", "feat: export")],
        items: [item("i1", "Export", ["c:x"])],
        changelog: "## New\n\n- Export\n",
        french: {
          changelog: "## Nouveau\n\n- Export\n",
          items: [{ id: "i1", title: "Export", summary: "Exporter." }],
        },
      });
      await buildSite(options({ search: SCRIPT }));
      expect(await read("fr/index.html")).toContain(
        '<script src="../assets/search.js" defer></script>',
      );
    });

    it("with search off, writes no script and each page is as it is without search", async () => {
      await withAreas();
      const pages = async (files: string[]) =>
        Object.fromEntries(await Promise.all(files.map(async (file) => [file, await read(file)])));
      const plain = await buildSite(options());
      const before = await pages(plain.files);
      const off = await buildSite(options({ search: SCRIPT, searchEnabled: false }));
      expect(off.files).toEqual(plain.files);
      expect(await pages(off.files)).toEqual(before);
      expect(existsSync(join(cwd, "site", SEARCH_PATH))).toBe(false);

      await config({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        outputs: { site: { search: { enabled: false } } },
      });
      await buildSite(options({ search: SCRIPT }));
      expect(existsSync(join(cwd, "site", SEARCH_PATH))).toBe(false);
      expect(await read("index.html")).not.toMatch(/<script|data-search|<template/);
    });

    it("removes the script on the next build once search is turned off", async () => {
      await buildSite(options({ search: SCRIPT }));
      expect(existsSync(join(cwd, "site", SEARCH_PATH))).toBe(true);
      const result = await buildSite(options({ search: SCRIPT, searchEnabled: false }));
      expect(result.removed).toEqual([SEARCH_PATH]);
    });

    it("turns on for one build over a config that turns it off", async () => {
      await config({ outputs: { site: { search: { enabled: false } } } });
      await buildSite(options({ search: SCRIPT, searchEnabled: true }));
      expect(await read(SEARCH_PATH)).toBe(SCRIPT);
    });

    it("offers only the filters the config lists, in its order", async () => {
      await config({ outputs: { site: { search: { filters: ["month", "area"] } } } });
      await buildSite(options({ search: SCRIPT }));
      expect(await read("index.html")).toContain('data-search data-filters="month area"');
      await config({ outputs: { site: { search: { filters: [] } } } });
      await buildSite(options({ search: SCRIPT }));
      expect(await read("index.html")).toContain('data-search data-filters="">');
    });

    it("reads the same without JavaScript: only data the page does not show is added", async () => {
      await withAreas();
      await buildSite(options());
      const plain = await read("index.html");
      const plainPage = await read("releases/2.1.0/index.html");
      await buildSite(options({ search: SCRIPT }));
      const searched = await read("index.html");
      const stripped = searched
        .replace(`; script-src 'self'; require-trusted-types-for 'script'`, "")
        .replace('<script src="assets/search.js" defer></script>\n', "")
        .replace(/\n<template class="search-areas">.*?<\/template>/s, "")
        .replace(/ data-search| data-(?:filters|version|month|areas)="[^"]*"/g, "");
      expect(stripped).toBe(plain);
      expect(await read("releases/2.1.0/index.html")).toBe(plainPage);
    });

    it("leaves search out of an empty site", async () => {
      await rm(bundleDir, { recursive: true, force: true });
      const result = await buildSite(options({ search: SCRIPT, allowEmpty: true }));
      expect(result.files).not.toContain(SEARCH_PATH);
      expect(await read("index.html")).not.toContain("<script");
    });
  });

  describe("outputs.images.public", () => {
    const X = "images/social-x.png";
    const HEADER = "images/email header.png";
    const LINKED = "images/social-linkedin.png";

    /** A release whose pieces name three images and a screenshot no piece names. */
    async function withImages(): Promise<string> {
      const dir = await writeRelease(bundleDir, {
        version: "2.1.0",
        generatedAt: "2026-06-01T10:00:00.000Z",
        changes: [change("c:r", "feat: reminders")],
        items: [item("i1", "Reminders", ["c:r"])],
        changelog: "## New\n\n- Reminders\n",
        outputs: {
          social: [
            { channel: "x", path: "social/x.md", images: [X] },
            { channel: "linkedin", path: "social/linkedin.md", images: [LINKED, "../outside.png"] },
          ],
          email: { path: "email.md", images: [HEADER] },
          images: [{ path: "images/screenshot-1.png", kind: "screenshot" }],
        },
        files: {
          "social/x.md": "Pebble 2.1.0 is out.\n",
          "social/linkedin.md": "Pebble 2.1.0 is out.\n",
          "email.md": "# Pebble 2.1.0\n",
          [X]: PNG,
          [HEADER]: PNG,
          "images/screenshot-1.png": PNG,
        },
      });
      await writeFile(join(cwd, "outside.png"), "not the bundle's");
      await symlink(join(cwd, "outside.png"), join(dir, LINKED));
      return dir;
    }
    const images = (files: readonly string[]) =>
      files.filter((file) => file.startsWith("releases/2.1.0/") && !file.endsWith("index.html"));

    it("site: copies each release's social, blog and newsletter images to a stable path", async () => {
      await withImages();
      await config({
        outputs: { images: { public: "site" }, site: { url: "https://pebble.example.com" } },
      });
      const result = await buildSite(options());
      expect(images(result.files)).toEqual([
        "releases/2.1.0/images/email header.png",
        "releases/2.1.0/images/social-x.png",
      ]);
      const copied = await readFile(join(cwd, "site", "releases", "2.1.0", X));
      expect(new Uint8Array(copied)).toEqual(PNG);
      // The path is the one the targets link: outputs.site.url plus it.
      expect(siteImageUrls("https://pebble.example.com", "2.1.0", [X])).toEqual({
        [X]: `https://pebble.example.com/releases/2.1.0/${X}`,
      });
      // The blog post's picture of another release is copied under its own path too.
      expect(result.files).toContain("releases/2.0.0/images/card-blog.png");
      expect(result.files).toContain("releases/2.0.0/image.png");
      // A linked file is refused and said; a screenshot no piece names is not copied.
      expect(warnings.filter((line) => line.includes(LINKED))).toHaveLength(1);
      expect(warnings.join("\n")).toContain("is not copied to the site");
      expect(result.files).not.toContain("releases/2.1.0/images/screenshot-1.png");
      expect(await allSiteText()).not.toContain("not the bundle's");
    });

    it("site: counts the images a bundle no longer holds, once per release", async () => {
      const dir = await withImages();
      await rm(join(dir, LINKED));
      await rm(join(dir, X));
      await config({ outputs: { images: { public: "site" } } });
      const result = await buildSite(options());
      expect(images(result.files)).toEqual(["releases/2.1.0/images/email header.png"]);
      expect(warnings.filter((line) => line.includes("are not in its bundle"))).toEqual([
        "2 image(s) of 2.1.0 are not in its bundle, so the site has no copy of them and a draft that links them shows none. Render the images (`justshipped render`) before building the site.",
      ]);
    });

    it("site: an image whose address the page's picture has, or is under, is left out and said", async () => {
      // Only a hand-edited release.json names such paths: the tool's images are under images/.
      await writeRelease(bundleDir, {
        version: "2.1.0",
        generatedAt: "2026-06-01T10:00:00.000Z",
        changes: [change("c:r", "feat: reminders")],
        items: [item("i1", "Reminders", ["c:r"])],
        changelog: "## New\n\n- Reminders\n",
        outputs: {
          post: { path: "post.md", images: ["images/card-blog.png"] },
          social: [{ channel: "x", path: "social/x.md", images: ["image.png", "image.png/x.png"] }],
        },
        files: {
          "post.md": "# Pebble 2.1.0\n",
          "social/x.md": "Pebble 2.1.0 is out.\n",
          "images/card-blog.png": PNG,
          "image.png/x.png": PNG,
        },
      });
      await config({ outputs: { images: { public: "site" } } });
      const result = await buildSite(options());
      expect(images(result.files)).toEqual([
        "releases/2.1.0/image.png",
        "releases/2.1.0/images/card-blog.png",
      ]);
      expect(warnings.filter((line) => line.includes("already at its address"))).toEqual([
        "The image image.png of 2.1.0 is not copied to the site: another file of the release's page is already at its address, so a draft that links it does not show it.",
        "The image image.png/x.png of 2.1.0 is not copied to the site: another file of the release's page is already at its address, so a draft that links it does not show it.",
      ]);
    });

    it.each(["none", "release"])("%s: copies no image, so the site is as before", async (mode) => {
      await withImages();
      const before = await buildSite(options());
      await config({ outputs: { images: { public: mode } } });
      const result = await buildSite(options());
      expect(result.files).toEqual(before.files);
      expect(images(result.files)).toEqual([]);
      expect(result.files).toContain("releases/2.0.0/image.png");
      expect(result.files).not.toContain("releases/2.0.0/images/card-blog.png");
    });
  });
});
