// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contrast } from "./color";
import { detectBrand, MAX_TEXT_BYTES, withoutComments, withoutXmlComments } from "./detect";
import { logoDataUrl } from "./preview";
import { repoReader } from "./repo";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "justshipped-brand-"));
  dirs.push(dir);
  return dir;
}

/** The first bytes of a PNG of the given size: enough for its header to be read. */
function png(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

async function repo(files: Record<string, string | Uint8Array>): Promise<string> {
  const dir = await tempDir();
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="5"/></svg>';

describe("detectBrand", () => {
  it("finds a web app's logo, colors and fonts, each with where it came from", async () => {
    const cwd = await repo({
      "package.json": '{ "name": "pebble" }',
      "README.md": [
        '<p align="center"><img src="https://img.shields.io/badge/x-y-green" alt=""></p>',
        "![Pebble](docs/images/hero.png)",
        "",
        "# Pebble",
      ].join("\n"),
      "docs/images/hero.png": png(1200, 600),
      "public/brand/logo.svg": SVG,
      "public/favicon.svg": SVG,
      "public/icons/icon-192.png": png(192, 192),
      "public/icons/icon-512.png": png(512, 512),
      "public/manifest.webmanifest": JSON.stringify({
        name: "Pebble",
        theme_color: "#ffffff",
        background_color: "#fffdf8",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192" },
          { src: "/icons/icon-512.png", sizes: "512x512" },
        ],
      }),
      "src/styles/globals.css": [
        '@import url("https://fonts.googleapis.com/css2?family=Fraunces:wght@600&display=swap");',
        "@font-face { font-family: 'Pebble Sans'; src: url('../fonts/PebbleSans-Regular.woff2') format('woff2'), url('../fonts/PebbleSans-Regular.ttf') format('truetype'); font-weight: 400; }",
        ":root {",
        "  /* The brand. */",
        "  --brand: #6c4cf5;",
        "  --accent: hsl(28 92% 55%);",
        "  --background: #fffdf8;",
        "  --foreground: var(--pebble-ink);",
        "  --pebble-ink: #17151f;",
        "}",
        ".dark { --brand: #a594ff; --background: #0d0c12; }",
        "body { font-family: 'Pebble Sans', system-ui, sans-serif; }",
        "h1, h2 { font-family: Fraunces, serif; }",
      ].join("\n"),
      "src/fonts/PebbleSans-Regular.woff2": "woff2",
      "src/fonts/PebbleSans-Regular.ttf": "ttf",
      "src/fonts/PebbleSans-Bold.ttf": "ttf",
      "node_modules/some-lib/logo.svg": SVG,
      "node_modules/some-lib/theme.css": ":root { --brand: #ff0000; }",
    });

    const found = await detectBrand(cwd);
    expect(found.logo).toBe("public/brand/logo.svg");
    expect(found.evidence.logo).toEqual({ file: "public/brand/logo.svg", note: "A logo file" });
    expect(found.colors).toEqual({
      primary: "#6c4cf5",
      // The violet reads better on the light background than on the dark text color, so the
      // light one is the image background.
      ink: "#fffdf8",
      paper: "#17151f",
    });
    expect(found.evidence["colors.primary"]).toEqual({
      file: "src/styles/globals.css",
      note: "--brand in the light theme",
    });
    expect(found.evidence["colors.ink"]?.file).toBe("src/styles/globals.css");
    expect(contrast(found.colors.ink as string, found.colors.paper as string)).toBeGreaterThan(4.5);
    expect(found.fonts.body).toEqual({
      file: "src/fonts/PebbleSans-Regular.ttf",
      name: "Pebble Sans",
    });
    // The heading font is named but only loaded from the web, so it is reported, and the body
    // font stands in for it.
    expect(found.fonts.heading).toEqual(found.fonts.body);
    expect(found.evidence["fonts.heading"]?.note).toMatch(/also used for headings/);
    expect(found.notes.join("\n")).toMatch(/heading font "Fraunces".*TTF or OTF/);
    // The orange accent is hard to read on the light background, so it is left out and said so.
    expect(found.evidence["colors.accent"]).toBeUndefined();
    expect(found.notes.join("\n")).toMatch(
      /accent color #[0-9a-f]{6} \(from src\/styles\/globals\.css\) has a contrast of .*left out/,
    );
  });

  it("reads a Tailwind config as text and a theme-color meta tag", async () => {
    const cwd = await repo({
      "index.html":
        '<!doctype html><meta name="theme-color" content="#0e7c66" media="(prefers-color-scheme: light)"><meta name="theme-color" content="#000" media="(prefers-color-scheme: dark)">',
      "tailwind.config.js": [
        "// require('child_process') is never run: the file is only read.",
        "module.exports = { theme: { extend: {",
        "  colors: { brand: { 50: '#eefdf8', 500: '#12a37f', 600: '#0e7c66' }, accent: '#f59e0b' },",
        "  fontFamily: { sans: ['Inter', 'sans-serif'] },",
        "} } };",
      ].join("\n"),
    });
    const found = await detectBrand(cwd);
    expect(found.colors.primary).toBe("#12a37f");
    expect(found.evidence["colors.primary"]).toEqual({
      file: "tailwind.config.js",
      note: "brand 500 in the Tailwind config",
    });
    expect(found.colors.accent).toBe("#f59e0b");
    expect(found.notes.join("\n")).toMatch(/"Inter".*no font file in the repository/);
  });

  it("finds an iOS app's icon and accent color", async () => {
    const set = "ios/Pebble/Assets.xcassets";
    const cwd = await repo({
      [`${set}/AppIcon.appiconset/Contents.json`]: "{}",
      [`${set}/AppIcon.appiconset/Icon-60@2x.png`]: png(120, 120),
      [`${set}/AppIcon.appiconset/Icon-1024.png`]: png(1024, 1024),
      [`${set}/AppIcon.appiconset/Icon-76.png`]: png(76, 76),
      [`${set}/AccentColor.colorset/Contents.json`]: JSON.stringify({
        colors: [
          {
            appearances: [{ appearance: "luminosity", value: "dark" }],
            color: {
              "color-space": "srgb",
              components: { red: "1.000", green: "1.000", blue: "1.000", alpha: "1.000" },
            },
            idiom: "universal",
          },
          {
            color: {
              "color-space": "srgb",
              components: { red: "0x2E", green: "0x7D", blue: "0xF6", alpha: "1.000" },
            },
            idiom: "universal",
          },
        ],
      }),
    });
    const found = await detectBrand(cwd);
    expect(found.logo).toBe(`${set}/AppIcon.appiconset/Icon-1024.png`);
    expect(found.evidence.logo?.note).toBe("The largest iOS app icon");
    expect(found.colors.primary).toBe("#2e7df6");
    expect(found.evidence["colors.primary"]).toEqual({
      file: `${set}/AccentColor.colorset/Contents.json`,
      note: "AccentColor in the iOS asset catalog",
    });
    // Only a primary was found: ink and paper are derived from it and say so.
    expect(found.evidence["colors.ink"]).toEqual({
      note: "Derived from the primary color, so text on it meets WCAG AA contrast",
    });
    expect(contrast(found.colors.ink as string, found.colors.paper as string)).toBeGreaterThan(4.5);
  });

  it("finds an Android app's launcher icon and theme colors", async () => {
    const res = "android/app/src/main/res";
    const cwd = await repo({
      [`${res}/mipmap-mdpi/ic_launcher.png`]: png(48, 48),
      [`${res}/mipmap-xxxhdpi/ic_launcher.png`]: png(192, 192),
      [`${res}/mipmap-xxxhdpi/ic_launcher_round.png`]: png(192, 192),
      [`${res}/values/colors.xml`]: [
        "<resources>",
        '  <color name="pebble_violet">#FF6C4CF5</color>',
        '  <color name="pebble_orange">#FF9A3412</color>',
        "</resources>",
      ].join("\n"),
      [`${res}/values/themes.xml`]: [
        "<resources>",
        '  <style name="Theme.Pebble" parent="Theme.Material3.DayNight">',
        '    <item name="colorPrimary">@color/pebble_violet</item>',
        '    <item name="colorSecondary">@color/pebble_orange</item>',
        "  </style>",
        "</resources>",
      ].join("\n"),
      [`${res}/values-night/themes.xml`]:
        '<resources><item name="colorPrimary">#FFFFFFFF</item></resources>',
    });
    const found = await detectBrand(cwd);
    expect(found.logo).toBe(`${res}/mipmap-xxxhdpi/ic_launcher.png`);
    expect(found.colors.primary).toBe("#6c4cf5");
    expect(found.evidence["colors.primary"]).toEqual({
      file: `${res}/values/themes.xml`,
      note: "colorPrimary in the Android resources",
    });
    expect(found.colors.accent).toBe("#9a3412");
  });

  it("finds nothing in a repository with no brand", async () => {
    const cwd = await repo({ "README.md": "# Pebble\n\nA habit tracker.\n", "src/index.ts": "" });
    expect(await detectBrand(cwd)).toEqual({ colors: {}, fonts: {}, evidence: {}, notes: [] });
  });

  it("never follows a symbolic link out of the repository", async () => {
    const outside = await repo({
      "logo.svg": SVG,
      "theme.css": ":root { --brand: #ff0000; }",
      "manifest.json": '{ "theme_color": "#ff0000" }',
    });
    const cwd = await repo({ "README.md": "![logo](brand/logo.svg)\n" });
    await mkdir(join(cwd, "brand"));
    await symlink(join(outside, "logo.svg"), join(cwd, "brand", "logo.svg"));
    await symlink(outside, join(cwd, "public"));
    await symlink(join(outside, "theme.css"), join(cwd, "theme.css"));
    const found = await detectBrand(cwd);
    expect(found).toEqual({ colors: {}, fonts: {}, evidence: {}, notes: [] });
    // A direct read through a link is refused too.
    const reader = repoReader(cwd);
    expect(await reader.read("brand/logo.svg", 1024)).toBeUndefined();
    expect(await reader.read("public/logo.svg", 1024)).toBeUndefined();
    expect(await reader.read("../logo.svg", 1024)).toBeUndefined();
    expect(await logoDataUrl(cwd, "brand/logo.svg")).toBeUndefined();
  });

  it("skips a file larger than its cap", async () => {
    const padding = "x".repeat(MAX_TEXT_BYTES);
    const cwd = await repo({
      "src/app.css": `:root { --brand: #6c4cf5; }\n/* ${padding} */`,
      "public/manifest.json": JSON.stringify({ theme_color: "#0e7c66", padding }),
    });
    const found = await detectBrand(cwd);
    expect(found.colors.primary).toBeUndefined();
  });

  it("reads a large stylesheet with an unclosed comment quickly", async () => {
    const big = `:root { --brand: #6c4cf5; }\n/* never closed ${"a * b / c /* ".repeat(20_000)}`;
    const xml = `<resources><color name="colorPrimary">#6c4cf5</color><!-- ${"<!-- x ".repeat(20_000)}`;
    expect(big.length).toBeLessThan(MAX_TEXT_BYTES);
    expect(withoutComments(big)).toBe(":root { --brand: #6c4cf5; }\n ");
    expect(withoutXmlComments(xml)).toBe('<resources><color name="colorPrimary">#6c4cf5</color> ');
    expect(withoutComments("a { b: url(http://x/y); } // gone\nc")).toBe(
      "a { b: url(http://x/y); } \nc",
    );
    const cwd = await repo({
      "src/app.css": big,
      "android/app/src/main/res/values/colors.xml": xml,
    });
    const started = performance.now();
    const found = await detectBrand(cwd);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(found.colors.primary).toBe("#6c4cf5");
  });

  it("reports a font that is only here as WOFF2", async () => {
    const cwd = await repo({
      "src/app.css": [
        "@font-face { font-family: Onest; src: url(./fonts/Onest-Regular.woff2) format('woff2'); }",
        "body { font-family: Onest, sans-serif; }",
      ].join("\n"),
      "src/fonts/Onest-Regular.woff2": "woff2",
    });
    const found = await detectBrand(cwd);
    expect(found.fonts).toEqual({});
    expect(found.notes).toEqual([
      'The body font "Onest" (named in src/app.css) is only here as WOFF2 (src/fonts/Onest-Regular.woff2). Images need a TTF, OTF or WOFF file of it.',
    ]);
  });

  it("ranks a logo named after the app over another product's logo", async () => {
    const cwd = await repo({
      "assets/github-logo.svg": SVG,
      "assets/pebble-logo.png": png(400, 400),
    });
    const found = await detectBrand(cwd, { appName: "Pebble" });
    expect(found.logo).toBe("assets/pebble-logo.png");
  });

  describe("light and dark versions of one logo", () => {
    /** A two-color wordmark: its name in `word`, its mark in the brand's clay. */
    const wordmark = (word: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><path fill="${word}" d="M0 0h300v100H0z"/><path fill="#b85c38" d="M300 0h100v100H300z"/></svg>`;
    const css = (background: string, foreground: string) =>
      `:root { --brand: #b85c38; --background: ${background}; --foreground: ${foreground}; }`;

    it("picks the version that shows on a light background", async () => {
      const cwd = await repo({
        "app/globals.css": css("#f4eee2", "#2a211a"),
        "public/brand/pebble-wordmark.svg": wordmark("#2a211a"),
        "public/brand/pebble-wordmark-dark.svg": wordmark("#f4eee2"),
      });
      const found = await detectBrand(cwd, { appName: "Pebble" });
      expect(found.colors.ink).toBe("#f4eee2");
      expect(found.logo).toBe("public/brand/pebble-wordmark.svg");
    });

    it("picks the version that shows on a dark background", async () => {
      const cwd = await repo({
        "app/globals.css": css("#14110e", "#f4eee2"),
        "public/brand/pebble-wordmark.svg": wordmark("#2a211a"),
        "public/brand/pebble-wordmark-dark.svg": wordmark("#f4eee2"),
      });
      const found = await detectBrand(cwd, { appName: "Pebble" });
      expect(found.colors.ink).toBe("#14110e");
      expect(found.logo).toBe("public/brand/pebble-wordmark-dark.svg");
    });

    it("goes by the file name for a picture", async () => {
      const cwd = await repo({
        "app/globals.css": css("#f4eee2", "#2a211a"),
        "brand/logo-on-dark.png": png(400, 100),
        "brand/logo.png": png(400, 100),
      });
      expect((await detectBrand(cwd)).logo).toBe("brand/logo.png");
    });

    it("reads a bare dark or light in a picture's name", async () => {
      const cwd = await repo({
        "app/globals.css": css("#f4eee2", "#2a211a"),
        "brand/logo-dark.png": png(800, 200),
        "brand/logo.png": png(400, 100),
      });
      expect((await detectBrand(cwd)).logo).toBe("brand/logo.png");
    });

    it("reads black and white by name in an SVG", async () => {
      const mark = (fill: string) =>
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><path fill="${fill}" d="M0 0h400v100H0z"/></svg>`;
      const cwd = await repo({
        "app/globals.css": css("#f4eee2", "#2a211a"),
        "brand/logo.svg": mark("white"),
        "brand/logo-night.svg": mark("black"),
      });
      expect((await detectBrand(cwd)).logo).toBe("brand/logo-night.svg");
    });

    it("leaves out colors in an SVG comment", async () => {
      const commented = wordmark("#2a211a").replace(
        "<path",
        '<!-- <path fill="#f4eee2" d="M0 0h1v1H0z"/> --><path',
      );
      const cwd = await repo({
        "app/globals.css": css("#f4eee2", "#2a211a"),
        "public/brand/pebble-wordmark.svg": commented,
        "public/brand/pebble-wordmark-dark.svg": wordmark("#e8e0d0"),
      });
      const found = await detectBrand(cwd, { appName: "Pebble" });
      expect(found.logo).toBe("public/brand/pebble-wordmark.svg");
    });

    it("leaves a logo with no other version alone, even with a white part", async () => {
      const tile =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect fill="#b85c38" width="10" height="10"/><path fill="#ffffff" d="M2 2h6v6H2z"/></svg>';
      const cwd = await repo({
        "app/globals.css": css("#f4eee2", "#2a211a"),
        "brand/logo.svg": tile,
      });
      expect((await detectBrand(cwd)).logo).toBe("brand/logo.svg");
    });
  });

  it("gives a found logo as a data URL", async () => {
    const cwd = await repo({ "brand/logo.svg": SVG });
    expect(await logoDataUrl(cwd, "brand/logo.svg")).toBe(
      `data:image/svg+xml;base64,${Buffer.from(SVG).toString("base64")}`,
    );
    expect(await logoDataUrl(cwd, "brand/missing.svg")).toBeUndefined();
  });
});
