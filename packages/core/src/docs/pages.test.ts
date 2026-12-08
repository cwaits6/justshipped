// SPDX-License-Identifier: Apache-2.0
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { docsRoot, listDocsPages, underDocsPaths } from "./pages";

let root: string;
let repo: string;

async function put(path: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), text);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "justshipped-docs-pages-"));
  repo = join(root, "repo");
  await put("repo/docs/guide/reminders.md", "# Reminders\n");
  await put("repo/docs/guide/streaks.mdx", "# Streaks\n");
  await put("repo/docs/guide/notes.txt", "Not a page.\n");
  await put("repo/docs/.drafts/hidden.md", "# Hidden\n");
  await put("repo/docs/node_modules/pkg/readme.md", "# Dependency\n");
  await put("repo/src/app.md", "# Not docs\n");
  await put("outside/secret.md", "# Outside the repository\n");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("listDocsPages", () => {
  it("lists the Markdown and MDX pages under the docs paths, by repository path", async () => {
    const { pages, warnings } = await listDocsPages(repo, ["docs"]);
    expect(pages.map((page) => [page.path, page.mdx])).toEqual([
      ["docs/guide/reminders.md", false],
      ["docs/guide/streaks.mdx", true],
    ]);
    expect(warnings).toEqual([]);
  });

  it.each([["../outside"], ["/etc"], ["docs/../../outside"], [".git"]])(
    "refuses the docs path %s",
    async (path) => {
      const { pages, warnings } = await listDocsPages(repo, [path]);
      expect(pages).toEqual([]);
      expect(warnings).toHaveLength(1);
    },
  );

  it("never follows a symbolic link, to a folder or a page outside the repository", async () => {
    await symlink(join(root, "outside"), join(repo, "docs", "linked"));
    await symlink(join(root, "outside", "secret.md"), join(repo, "docs", "guide", "secret.md"));
    await symlink(join(root, "outside"), join(repo, "linked-docs"));
    const listed = await listDocsPages(repo, ["docs"]);
    expect(listed.pages.map((page) => page.path)).not.toContain("docs/linked/secret.md");
    expect(listed.pages.map((page) => page.path)).not.toContain("docs/guide/secret.md");
    const through = await listDocsPages(repo, ["linked-docs"]);
    expect(through.pages).toEqual([]);
    expect(through.warnings[0]).toMatch(/symbolic link/);
  });

  it("leaves out excluded pages and pages that hold a credential", async () => {
    await put("repo/docs/secrets/keys.md", "# Keys\n");
    await put(
      "repo/docs/guide/tokens.md",
      "# Tokens\n\nUse ghp_0123456789abcdefghijABCDEFGHIJ012345 to sign in.\n",
    );
    const { pages, warnings } = await listDocsPages(repo, ["docs"], {
      exclude: ["**/secrets/**"],
    });
    const paths = pages.map((page) => page.path);
    expect(paths).not.toContain("docs/secrets/keys.md");
    expect(paths).not.toContain("docs/guide/tokens.md");
    expect(warnings.join("\n")).toMatch(/docs\/guide\/tokens\.md.*credential/);
  });

  it("takes a single page as a docs path", async () => {
    const { pages } = await listDocsPages(repo, ["docs/guide/reminders.md"]);
    expect(pages.map((page) => page.path)).toEqual(["docs/guide/reminders.md"]);
  });
});

describe("docsRoot and underDocsPaths", () => {
  it("accepts only plain relative paths under a docs path", () => {
    expect(docsRoot("./docs/guide")).toEqual(["docs", "guide"]);
    expect(docsRoot("../docs")).toBeUndefined();
    // `{version}` would be replaced in the path the pull request commits to.
    expect(docsRoot("docs/{version}.md")).toBeUndefined();
    expect(underDocsPaths("docs/{version}.md", ["docs"])).toBe(false);
    expect(underDocsPaths("docs/guide/reminders.md", ["docs"])).toBe(true);
    expect(underDocsPaths("docs/../src/app.md", ["docs"])).toBe(false);
    expect(underDocsPaths("../docs/x.md", ["docs"])).toBe(false);
    expect(underDocsPaths("/docs/x.md", ["docs"])).toBe(false);
    expect(underDocsPaths("documents/x.md", ["docs"])).toBe(false);
    expect(underDocsPaths("src/app.md", ["docs"])).toBe(false);
  });
});
