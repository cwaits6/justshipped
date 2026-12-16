// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReleaseBundle } from "@justshipped/sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeBundle } from "../bundle";
import { SITE_MANIFEST } from "../site/site";
import { buildKit, KIT_MANIFEST, KitError, type KitOptions, kitPieceKind } from "./kit";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SCRIPT = "// SPDX-License-Identifier: Apache-2.0\n// the copy script\n";
const SECRET = `ghp_${"a1B2c3D4e5".repeat(4)}`;
const MEMO = "Tell support the streak levels ship to everyone on Monday.";

const CHANGELOG = [
  "## What's new in 2.1.0",
  "",
  "<script>alert(1)</script>",
  "",
  'Streak levels <img src=x onerror="alert(1)"> & more.',
  "",
  "- [Read more](https://pebble.example.com/blog/levels)",
  "- [Plain http](http://pebble.example.com/insecure)",
  "- [Bad](javascript:alert(1))",
].join("\n");

async function writePebble(dir: string, extra: Record<string, string | Uint8Array> = {}) {
  const bundle = ReleaseBundle.parse({
    schemaVersion: 1,
    app: "Pebble",
    version: "2.1.0",
    languages: ["en", "fr"],
    range: { from: "v2.0.0", to: "v2.1.0" },
    generatedAt: "2026-05-04T10:00:00.000Z",
    generator: { name: "justshipped", version: "0.0.0" },
    model: null,
    changes: [
      {
        id: "c:a",
        source: "git",
        title: "feat: streak levels",
        classification: {
          audience: "public",
          kind: "new",
          importance: 4,
          decidedBy: "rule",
          reason: "A test change.",
        },
        folded: false,
      },
    ],
    items: [
      {
        id: "i1",
        title: "Streak levels",
        summary: "Keep a habit going and it levels up.",
        kind: "new",
        importance: 4,
        audience: "public",
        changeIds: ["c:a"],
      },
    ],
    genericLine: null,
    outputs: {
      changelog: { path: "changelog.md" },
      post: { path: "post.md", images: ["images/blog.png"] },
      email: { path: "email.md" },
      social: [{ channel: "x", path: "social/x.md", images: ["images/social-x.png"] }],
      images: [
        { path: "images/blog.png", kind: "template" },
        { path: "images/social-x.png", kind: "template" },
        {
          path: "images/screenshot-1.png",
          kind: "screenshot",
          sidecar: "images/screenshot-1.json",
        },
      ],
      store: { appStore: { path: "store/app-store.txt" } },
      chat: { slack: { path: "chat/slack.md" } },
      versions: { support: { path: "internal/support.md" } },
    },
    translations: {
      fr: {
        items: [{ id: "i1", title: "Niveaux de série", summary: "Gardez le rythme." }],
        outputs: {
          changelog: { path: "fr/changelog.md" },
          social: [{ channel: "x", path: "fr/social/x.md", images: [] }],
        },
      },
    },
  });
  await writeBundle(dir, bundle, {
    "changelog.md": CHANGELOG,
    "post.md": "# Streak levels\n\nKeep a habit going.\n",
    "email.md": "Hello from Pebble.\n",
    "social/x.md": "Streak levels are here <b>now</b>! https://pebble.example.com\n",
    "store/app-store.txt": "Streak levels: keep a habit going.\n",
    "chat/slack.md": "*Pebble 2.1.0* is out.\n",
    "internal/support.md": `${MEMO}\n`,
    "fr/changelog.md": "## Nouveautés de 2.1.0\n\n- Niveaux de série\n",
    "fr/social/x.md": "Les niveaux de série sont là.\n",
    "images/blog.png": PNG,
    "images/blog.json": JSON.stringify({ alt: "Pebble's streak levels <b>card</b>" }),
    "images/social-x.png": PNG,
    "images/screenshot-1.png": PNG,
    "images/screenshot-1.json": JSON.stringify({ alt: "The streak screen" }),
  });
  for (const [path, data] of Object.entries(extra)) {
    await mkdir(join(dir, path, ".."), { recursive: true });
    await writeFile(join(dir, path), data);
  }
}

describe("buildKit", () => {
  let cwd: string;
  let dir: string;
  let warnings: string[];

  const options = (extra: Partial<KitOptions> = {}): KitOptions => ({
    cwd,
    dir,
    script: SCRIPT,
    targets: [],
    env: () => undefined,
    warn: (message) => warnings.push(message),
    ...extra,
  });
  const read = (path: string, out = "launch-kit") => readFile(join(cwd, out, path), "utf8");

  async function config(extra: Record<string, unknown> = {}) {
    await writeFile(
      join(cwd, "justshipped.config.json"),
      JSON.stringify({
        app: { name: "Pebble", site: "https://pebble.example.com" },
        brand: { colors: { ink: "#1f2a30", paper: "#f7f3ea", accent: "#f2b84b" } },
        outputs: { languages: ["en", "fr"], ...((extra.outputs as object) ?? {}) },
        ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "outputs")),
      }),
    );
  }

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "justshipped-kit-"));
    dir = join(cwd, "releases", "2.1.0");
    warnings = [];
    await config();
    await writePebble(dir);
  });

  afterEach(async () => {
    await rm(cwd, { recursive: true, force: true });
  });

  it("builds every piece, its images, the findings and the checklist into launch-kit/", async () => {
    const result = await buildKit(options());
    expect(result.dir).toBe(join(cwd, "launch-kit"));
    expect(result.languages).toEqual(["en", "fr"]);
    expect(result.pieces.map((piece) => piece.id)).toEqual([
      "social-x",
      "post",
      "email",
      "slack",
      "changelog",
      "app-store",
    ]);
    expect(result.files).toEqual(
      expect.arrayContaining([
        "index.html",
        "fr/index.html",
        "assets/kit.css",
        "assets/kit.js",
        "media/images/blog.png",
        "media/images/social-x.png",
        "media/images/screenshot-1.png",
      ]),
    );
    const html = await read("index.html");
    for (const label of [
      "X post",
      "Blog post",
      "Newsletter",
      "Slack message",
      "Changelog",
      "App Store text",
    ]) {
      expect(html).toContain(`<h2>${label}</h2>`);
    }
    expect(html).toContain("Streak levels: keep a habit going.");
    expect(html).toContain("<h2>Is it ready?</h2>");
    expect(html).toContain("<h2>Launch checklist</h2>");
    expect(html).toContain("To paste or upload by hand");
    expect(html).toContain('<a href="media/images/blog.png" download>Download</a>');
    expect(html).toContain('<img src="media/images/screenshot-1.png" alt="The streak screen"');
    expect(html).toContain('alt="Pebble&#39;s streak levels &lt;b&gt;card&lt;/b&gt;"');
    expect(await readFile(join(cwd, "launch-kit", "media/images/blog.png"))).toEqual(
      Buffer.from(PNG),
    );
    expect(await read(KIT_MANIFEST)).toContain('"generator": "justshipped"');
    // The bundle is not changed: the checklist is built in memory.
    expect(await readdir(dir)).not.toContain("launch-checklist.json");
  });

  it("escapes every text of the bundle and links plain https only", async () => {
    await buildKit(options());
    const html = await read("index.html");
    // As markup nowhere; as words only in the text as written, escaped.
    expect(html).not.toMatch(/<script>|<img src=x|href="javascript:|<b>now<\/b>|<b>card/);
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("are here &lt;b&gt;now&lt;/b&gt;!");
    expect(html).toContain(
      '<a href="https://pebble.example.com/blog/levels" rel="noopener noreferrer">Read more</a>',
    );
    expect(html).toContain("<span>Plain http</span>");
    expect(html).not.toContain('href="http://');
    expect(html).toContain("<span>Bad</span>");
  });

  it("reads without JavaScript, loads nothing from another host and has no form", async () => {
    await buildKit(options());
    const html = await read("index.html");
    // The only script is the kit's own file; the text is already on the page.
    expect(html.match(/<script\b[^>]*>/g)).toEqual(['<script src="assets/kit.js" defer>']);
    expect(html).toContain("Streak levels are here");
    expect(html).not.toMatch(/\shidden[\s>=]|style=/);
    expect(html).not.toMatch(/<form|<input|<button|method=|action=/);
    // Copy buttons are slots the script fills; without it nothing is shown there.
    expect(html).toMatch(
      /<div class="copy" data-copy="text-1-1" data-copy-label="Copy text"><\/div>/,
    );
    for (const [, url] of html.matchAll(/(?:src|href)="([^"]*)"/g)) {
      if (url?.startsWith("https://pebble.example.com/")) continue;
      expect(url).not.toMatch(/^[a-z]+:|^\/\//i);
    }
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(html).toContain("Not public until the release ships");
  });

  it("sets a content security policy as strict as the site's", async () => {
    await buildKit(options());
    const html = await read("index.html");
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; script-src 'self'; require-trusted-types-for 'script'">`,
    );
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    await buildKit(options({ script: undefined }));
    const plain = await read("index.html");
    expect(plain).not.toContain("<script");
    expect(plain).toContain(
      `content="default-src 'none'; img-src 'self'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'"`,
    );
  });

  it("leaves internal/ out by default, and shows it with the setting or the option", async () => {
    await buildKit(options());
    expect(await read("index.html")).not.toContain(MEMO);

    await buildKit(options({ internal: true }));
    const shown = await read("index.html");
    expect(shown).toContain(MEMO);
    expect(shown).toContain("Internal: for the team only");

    await config({ outputs: { kit: { internal: true } } });
    await buildKit(options());
    expect(await read("index.html")).toContain(MEMO);
    await buildKit(options({ internal: false }));
    expect(await read("index.html")).not.toContain(MEMO);
  });

  it("shows only the kinds of piece asked for", async () => {
    await config({ outputs: { kit: { pieces: ["changelog"] } } });
    const result = await buildKit(options());
    expect(result.pieces.map((piece) => piece.id)).toEqual(["changelog"]);
    const html = await read("index.html");
    expect(html).not.toContain("X post");
    // An image of a piece not shown is not shown on its own; a screenshot still is.
    expect(html).not.toContain("social-x.png");
    expect(html).toContain("screenshot-1.png");

    const social = await buildKit(options({ pieces: ["social", "store"] }));
    expect(social.pieces.map((piece) => piece.id)).toEqual(["social-x", "app-store"]);
  });

  it("writes to the configured folder or --out, and never into the changelog site", async () => {
    await config({ outputs: { kit: { out: "review/kit" } } });
    expect((await buildKit(options())).dir).toBe(join(cwd, "review", "kit"));
    expect((await buildKit(options({ out: "other" }))).dir).toBe(join(cwd, "other"));

    await expect(buildKit(options({ out: "site" }))).rejects.toThrow(/changelog site's folder/);
    await expect(buildKit(options({ out: "site/kit" }))).rejects.toThrow(KitError);
    await mkdir(join(cwd, "public"));
    await writeFile(join(cwd, "public", SITE_MANIFEST), "{}");
    await expect(buildKit(options({ out: "public" }))).rejects.toThrow(/changelog site's folder/);
    await expect(buildKit(options({ out: "public/drafts" }))).rejects.toThrow(KitError);
    await expect(buildKit(options({ out: "releases/kit" }))).rejects.toThrow(/bundle folder/);
    await expect(buildKit(options({ out: "." }))).rejects.toThrow(/bundle folder/);
    // A folder of other files is not written over.
    await mkdir(join(cwd, "notes"));
    await writeFile(join(cwd, "notes", "todo.md"), "mine");
    await expect(buildKit(options({ out: "notes" }))).rejects.toThrow(/justshipped kit/);
  });

  it("leaves a piece holding a secret-shaped text off, with a warning naming the piece only", async () => {
    await writeFile(join(dir, "social", "x.md"), `Streak levels ${SECRET}\n`);
    const result = await buildKit(options());
    expect(result.dropped).toEqual(["social-x"]);
    expect(result.pieces.map((piece) => piece.id)).not.toContain("social-x");
    const html = await read("index.html");
    expect(html).not.toContain(SECRET);
    expect(html).toContain(
      "Left off this page because they hold text shaped like a secret: X post",
    );
    expect(html).toContain("<h2>Changelog</h2>");
    expect(warnings.join("\n")).toContain("social-x");
    expect(warnings.join("\n")).not.toContain(SECRET);
  });

  it("shows each language of the bundle, as the site does", async () => {
    await buildKit(options());
    const fr = await read("fr/index.html");
    expect(fr).toContain('<html lang="fr">');
    expect(fr).toContain("Les niveaux de série sont là.");
    expect(fr).toContain('href="../assets/kit.css"');
    expect(fr).toContain('<a href="../index.html" lang="en" hreflang="en">English</a>');
    expect(await read("index.html")).toContain(
      '<a href="fr/index.html" lang="fr" hreflang="fr">Français</a>',
    );
  });

  it("takes images from the bundle's own list only, never through a symlink", async () => {
    const outside = join(cwd, "outside.png");
    await writeFile(outside, PNG);
    await rm(join(dir, "images", "social-x.png"));
    await symlink(outside, join(dir, "images", "social-x.png"));
    await writeFile(join(dir, "images", "unlisted.png"), PNG);
    const result = await buildKit(options());
    expect(result.files).not.toContain("media/images/social-x.png");
    expect(result.files).not.toContain("media/images/unlisted.png");
    expect(warnings.join("\n")).toMatch(/"images\/social-x\.png" .*not copied/);
  });

  it("never copies or shows an image under internal/, in any language, unless asked", async () => {
    const raw = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
    raw.outputs.post.images.push("internal/plan.png");
    raw.outputs.images.push({ path: "Internal/roadmap.png", kind: "screenshot" });
    raw.translations.fr.outputs.social[0].images.push("internal/fr-plan.png");
    raw.translations.fr.outputs.images = [{ path: "internal/fr-roadmap.png", kind: "screenshot" }];
    await writeFile(join(dir, "release.json"), JSON.stringify(raw));
    for (const path of [
      "internal/plan.png",
      "Internal/roadmap.png",
      "internal/fr-plan.png",
      "internal/fr-roadmap.png",
    ]) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), PNG);
    }
    for (const internal of [undefined, true]) {
      const result = await buildKit(options({ internal }));
      expect(result.files.filter((file) => /internal/i.test(file))).toEqual([]);
      for (const page of ["index.html", "fr/index.html"]) {
        expect(await read(page)).not.toMatch(/plan\.png|roadmap\.png/);
      }
    }
  });

  it("copies no image whose listed path leaves the bundle, in any spelling", async () => {
    const outside = join(cwd, "outside.png");
    await writeFile(outside, PNG);
    const raw = JSON.parse(await readFile(join(dir, "release.json"), "utf8"));
    const evil = [
      "../../outside.png",
      "images/../../../outside.png",
      "images\\..\\..\\..\\outside.png",
      outside,
      "%2e%2e/%2e%2e/outside.png",
    ];
    raw.outputs.images.push(...evil.map((path) => ({ path, kind: "screenshot" })));
    await writeFile(join(dir, "release.json"), JSON.stringify(raw));
    const result = await buildKit(options());
    for (const file of result.files) expect(file).not.toMatch(/outside/);
    expect(result.files).toContain("media/images/screenshot-1.png");
    expect(warnings.join("\n")).toContain("outside.png");

    // A warning names a refused path, unless it is shaped like a secret.
    warnings = [];
    raw.outputs.images.push({ path: `/${SECRET}.png`, kind: "screenshot" });
    await writeFile(join(dir, "release.json"), JSON.stringify(raw));
    await expect(buildKit(options())).rejects.toThrow(/shaped like a secret/);
    expect(warnings.join("\n")).toContain("a path shaped like a secret");
    expect(warnings.join("\n")).not.toContain(SECRET);
    expect(await readdir(join(cwd))).not.toContain("media");
  });

  it("fails without writing when the finished page holds a secret that came another way", async () => {
    await config({ app: { name: `Pebble ${SECRET}` } });
    await expect(buildKit(options())).rejects.toThrow(/shaped like a secret/);
    await expect(readdir(join(cwd, "launch-kit"))).rejects.toThrow();
  });

  it("names on each language's page only the pieces left off that page", async () => {
    await writeFile(join(dir, "social", "x.md"), `Streak levels ${SECRET}\n`);
    const result = await buildKit(options());
    expect(result.dropped).toEqual(["social-x"]);
    expect(await read("index.html")).toContain("Left off this page");
    const fr = await read("fr/index.html");
    expect(fr).toContain("Les niveaux de série sont là.");
    expect(fr).not.toContain("Left off this page");
  });

  it("links a checklist line only to a plain https address", async () => {
    await writeFile(
      join(dir, "published.json"),
      JSON.stringify({
        buffer: {
          links: [
            { label: "Draft one", url: "javascript:alert(1)" },
            { label: "Draft two", url: "//evil.example.com/x" },
            { label: "Draft three", url: "http://pebble.example.com/d" },
            { label: "Draft four", url: "https://pebble.example.com/d/4" },
          ],
          ids: {},
        },
      }),
    );
    await buildKit(options());
    const html = await read("index.html");
    expect(html).toContain(
      '<a href="https://pebble.example.com/d/4" rel="noopener noreferrer">Draft four</a>',
    );
    for (const label of ["Draft one", "Draft two", "Draft three"]) {
      expect(html).toContain(`<li>${label}`);
    }
    expect(html).not.toMatch(/href="(?:javascript:|\/\/|http:)/);
  });

  it("names each piece id's kind", () => {
    expect(kitPieceKind("social-bluesky")).toBe("social");
    expect(kitPieceKind("launch-reddit-title")).toBe("launch");
    expect(kitPieceKind("play")).toBe("store");
    expect(kitPieceKind("discord")).toBe("chat");
    expect(kitPieceKind("video")).toBe("video");
    expect(kitPieceKind("developer")).toBe("developer");
  });
});
