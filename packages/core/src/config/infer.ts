// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { AppConfig, type Config } from "@justshipped/sdk";
import type { Nodes, Root } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";
import { frontmatterFromMarkdown } from "mdast-util-frontmatter";
import { gfmFromMarkdown } from "mdast-util-gfm";
import { frontmatter, type Options } from "micromark-extension-frontmatter";
import { gfm } from "micromark-extension-gfm";

export interface InferredValue {
  /** Dotted config path, e.g. `app.name`. */
  path: string;
  value: unknown;
  /** Where the value came from, e.g. `package.json name` or `default`. */
  source: string;
  /** Set when the config holds the key with a blank value, which reads as unset. */
  blank?: true;
}

type ReleaseTool = NonNullable<Config["release"]["tool"]>;

export const DEFAULT_AUDIENCE =
  "People who use this app. Not developers. Use plain words and short sentences.";
/** The most of a README paragraph kept as `app.description`: it is collected text. */
const DESCRIPTION_MAX = 300;
const README_NAMES = ["README.md", "readme.md", "Readme.md", "README"];

interface RepoFacts {
  files: string[];
  packageJson: Record<string, unknown> | undefined;
  readme: { file: string; text: string } | undefined;
}

/**
 * Fills the values `config` leaves unset from the repo at `cwd`, in place. A value the config
 * sets is never replaced, and every filled value is recorded with its source.
 */
export async function applyInference(
  config: Config,
  cwd: string,
): Promise<{ inferred: InferredValue[]; warnings: string[] }> {
  const repo = await readRepoFacts(cwd);
  const inferred: InferredValue[] = [];
  const warnings: string[] = [];
  const record = <T>(path: string, found: { value: T; source: string }): T => {
    inferred.push({ path, ...found });
    return found.value;
  };

  if (config.app.name === undefined) {
    config.app.name = record("app.name", await inferName(repo, cwd));
  }
  if (config.app.site === undefined) {
    const site = inferSite(repo);
    if (site) config.app.site = record("app.site", site);
  }
  // The README says what the app is, not who reads the notes, so it never fills the audience.
  // A blank audience (what `init` writes, to be filled in) reads as unset.
  if (config.app.audience === undefined || config.app.audience.trim() === "") {
    const blank = config.app.audience !== undefined;
    config.app.audience = DEFAULT_AUDIENCE;
    inferred.push({
      path: "app.audience",
      value: DEFAULT_AUDIENCE,
      source: "default",
      ...(blank ? { blank: true as const } : {}),
    });
  }
  if (config.app.description === undefined) {
    const description = inferDescription(repo);
    if (description) config.app.description = record("app.description", description);
  }
  if (config.release.tool === undefined) {
    config.release.tool = record("release.tool", inferReleaseTool(repo));
  }
  if (repo.packageJson?.workspaces !== undefined && config.release.tag_pattern === undefined) {
    warnings.push(
      "package.json declares workspaces but release.tag_pattern is not set. Set it (for example `web@*` or `api/v*`) so this app only reads its own tags.",
    );
  }
  return { inferred, warnings };
}

async function readRepoFacts(cwd: string): Promise<RepoFacts> {
  const files = await readdir(cwd);
  const packageJson = await readPackageJson(cwd, files);
  const readme = await readReadme(cwd, files);
  return { files, packageJson, readme };
}

/** An unreadable README (a directory, no permission) is treated as no README. */
async function readReadme(cwd: string, files: string[]): Promise<RepoFacts["readme"]> {
  const file = README_NAMES.find((name) => files.includes(name));
  if (!file) return undefined;
  try {
    return { file, text: await readFile(join(cwd, file), "utf8") };
  } catch {
    return undefined;
  }
}

async function readPackageJson(
  cwd: string,
  files: string[],
): Promise<Record<string, unknown> | undefined> {
  if (!files.includes("package.json")) return undefined;
  try {
    const parsed: unknown = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

async function inferName(repo: RepoFacts, cwd: string): Promise<{ value: string; source: string }> {
  const pkgName = repo.packageJson?.name;
  const fromPackage = typeof pkgName === "string" && titleCase(pkgName.replace(/^@[^/]*\//, ""));
  if (fromPackage) return { value: fromPackage, source: "package.json name" };
  const heading = repo.readme && firstHeading(repo.readme.text);
  if (repo.readme && heading) return { value: heading, source: `${repo.readme.file} heading` };
  const remote = await gitRemoteRepoName(cwd);
  // A remote such as `example/---` title-cases to nothing; fall through to the folder.
  const fromRemote = remote && titleCase(remote);
  if (fromRemote) return { value: fromRemote, source: "git remote origin" };
  const folder = basename(resolve(cwd));
  const fromFolder = titleCase(folder) || folder;
  if (fromFolder) return { value: fromFolder, source: "folder name" };
  // The filesystem root has no folder name, and app.name must not be empty.
  return { value: "Untitled", source: "default" };
}

function inferSite(repo: RepoFacts): { value: string; source: string } | undefined {
  const homepage = repo.packageJson?.homepage;
  if (typeof homepage !== "string" || !AppConfig.shape.site.safeParse(homepage).success) {
    return undefined;
  }
  return { value: homepage, source: "package.json homepage" };
}

function inferDescription(repo: RepoFacts): { value: string; source: string } | undefined {
  const paragraph = repo.readme && firstParagraph(repo.readme.text);
  if (!repo.readme || !paragraph) return undefined;
  return { value: capAtWord(paragraph, DESCRIPTION_MAX), source: `${repo.readme.file} paragraph` };
}

function inferReleaseTool(repo: RepoFacts): { value: ReleaseTool; source: string } {
  if (repo.files.includes("release-please-config.json")) {
    return { value: "release-please", source: "release-please-config.json" };
  }
  if (repo.files.includes(".changeset")) return { value: "changesets", source: ".changeset/" };
  const releaserc = repo.files.find(
    (file) =>
      /^\.releaserc(\.(json|ya?ml|js|cjs|mjs))?$/.test(file) ||
      /^release\.config\.(js|cjs|mjs)$/.test(file),
  );
  if (releaserc) return { value: "semantic-release", source: releaserc };
  if (repo.packageJson?.release !== undefined) {
    return { value: "semantic-release", source: "package.json release" };
  }
  return { value: "none", source: "default" };
}

/** `pebble-habits` → `Pebble Habits`. */
function titleCase(slug: string): string {
  return slug
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * The README as a CommonMark (plus GFM and front matter) syntax tree, so headings and paragraphs
 * are found the way a renderer finds them: HTML blocks, comments, code, tables, lists, quotes and
 * link reference definitions are their own nodes and never read as prose.
 */
/** YAML front matter closes with `---` or, as YAML allows, `...`. */
const FRONT_MATTER: Options = ["yaml", { type: "yaml", fence: { open: "---", close: "..." } }];

function parseMarkdown(markdown: string): Root {
  return fromMarkdown(markdown, {
    extensions: [gfm(), frontmatter(FRONT_MATTER)],
    mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(FRONT_MATTER)],
  });
}

/** Visible text of inline content. Images (badges) and raw HTML contribute nothing. */
function plainText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "break") return " ";
  if (node.type === "image" || node.type === "imageReference" || node.type === "html") return "";
  if ("children" in node) return node.children.map((child) => plainText(child)).join("");
  return "";
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The text of the first top-level H1 (ATX or setext). */
function firstHeading(markdown: string): string | undefined {
  for (const node of parseMarkdown(markdown).children) {
    if (node.type !== "heading" || node.depth !== 1) continue;
    const text = collapse(plainText(node));
    if (text) return text;
  }
  return undefined;
}

/** The first top-level paragraph with visible text; a paragraph of only badges is skipped. */
function firstParagraph(markdown: string): string | undefined {
  for (const node of parseMarkdown(markdown).children) {
    if (node.type !== "paragraph") continue;
    const text = collapse(plainText(node));
    if (text) return text;
  }
  return undefined;
}

function capAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : text.slice(0, max)).trimEnd();
}

const run = promisify(execFile);

async function gitRemoteRepoName(cwd: string): Promise<string | undefined> {
  try {
    const { stdout } = await run("git", ["remote", "get-url", "origin"], { cwd });
    const match = /([^/:\\]+?)(?:\.git)?\/?$/.exec(stdout.trim());
    return match?.[1];
  } catch {
    return undefined;
  }
}
