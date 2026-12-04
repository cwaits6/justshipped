// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { afterAll, beforeAll, expect, test } from "vitest";

const TEXT = new Set([".html", ".js", ".css", ".svg", ".json", ".map", ".txt"]);

/**
 * URLs that are text, never requests: XML namespace names (SVG, React DOM, and the metadata
 * namespace in the brand logos), the bare scheme the Markdown parser puts in front of `www.`
 * links, and addresses that libraries print in error messages.
 */
const ALLOWED = [
  /^http:\/\/www\.w3\.org\/(1999\/xhtml|1999\/xlink|2000\/svg|1998\/Math\/MathML|XML\/1998\/namespace|2000\/xmlns\/)$/,
  /^http:\/\/c2pa\.org\/manifest$/,
  /^http:\/\/$/,
  /^https:\/\/react\.dev\/errors\/$/,
  /^https:\/\/github\.com\/syntax-tree\/hast-util-to-jsx-runtime$/,
];

let outDir: string;
let files: string[];

beforeAll(async () => {
  outDir = mkdtempSync(join(tmpdir(), "studio-ui-"));
  // The test runner sets NODE_ENV to "test", which would bundle React's development build.
  const nodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({
      configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
      mode: "production",
      build: { outDir, emptyOutDir: true },
      logLevel: "silent",
    });
  } finally {
    process.env.NODE_ENV = nodeEnv;
  }
  files = readdirSync(outDir, { recursive: true, encoding: "utf8" });
}, 120_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

test("the build is a static page with its fonts and icon beside it", () => {
  expect(files).toContain("index.html");
  expect(files.filter((file) => file.endsWith(".woff2"))).toHaveLength(4);
  const html = readFileSync(join(outDir, "index.html"), "utf8");
  const refs = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1] as string);
  expect(refs.length).toBeGreaterThanOrEqual(3);
  for (const ref of refs) expect(ref).toMatch(/^(\.\/|data:)/);
  expect(html).toMatch(/rel="icon"/);
});

test("no built file names an external URL", () => {
  const found: string[] = [];
  for (const file of files) {
    if (!TEXT.has(extname(file))) continue;
    const text = readFileSync(join(outDir, file), "utf8");
    // Absolute http(s) URLs, and protocol-relative ones where a URL can start.
    for (const match of text.matchAll(
      /https?:\/\/[^\s"'`<>)\\]*|(?<=["'(=])\/\/[a-z0-9][^\s"'`<>)]*/gi,
    )) {
      if (!ALLOWED.some((allowed) => allowed.test(match[0]))) found.push(`${file}: ${match[0]}`);
    }
  }
  expect(found).toEqual([]);
});
