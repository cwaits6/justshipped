// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { AppConfig, type Config } from "@justshipped/sdk";

export interface InferredValue {
  /** Dotted config path, e.g. `app.name`. */
  path: string;
  value: unknown;
  /** Where the value came from, e.g. `package.json name` or `default`. */
  source: string;
}

type ReleaseTool = NonNullable<Config["release"]["tool"]>;

export const DEFAULT_AUDIENCE =
  "People who use this app. Not developers. Use plain words and short sentences.";
const AUDIENCE_MAX = 300;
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
  if (config.app.audience === undefined) {
    config.app.audience = record("app.audience", inferAudience(repo));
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

function inferAudience(repo: RepoFacts): { value: string; source: string } {
  const paragraph = repo.readme && firstParagraph(repo.readme.text);
  if (repo.readme && paragraph) {
    return { value: capAtWord(paragraph, AUDIENCE_MAX), source: `${repo.readme.file} paragraph` };
  }
  return { value: DEFAULT_AUDIENCE, source: "default" };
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

/** The first H1, skipping HTML blocks (through the next blank line, as CommonMark ends them). */
/**
 * The start of an HTML block: a tag, closing tag, comment, declaration or processing
 * instruction. An autolink such as `<https://pebble.example.com>` is not one.
 */
const HTML_BLOCK_START = /^ {0,3}<(?:[A-Za-z][A-Za-z0-9-]*(?=[\s/>]|$)|\/[A-Za-z]|[!?])/;

function firstHeading(markdown: string): string | undefined {
  let inHtml = false;
  // Plain text lines since the last blank line: the content of a setext heading (`Pebble` over `===`).
  const text: string[] = [];
  for (const line of markdownLines(markdown)) {
    if (!line.trim()) {
      inHtml = false;
      text.length = 0;
      continue;
    }
    if (inHtml) continue;
    if (HTML_BLOCK_START.test(line)) {
      inHtml = true;
      continue;
    }
    const match = /^ {0,3}#\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (match?.[1]) return match[1];
    if (/^ {0,3}=+\s*$/.test(line) && text.length) return text.join(" ");
    // Only a line that can start a paragraph opens a candidate; indented code can't, though
    // an indented line can continue one already open.
    if (/^ {0,3}(`{3,}|~{3,}|[-*+>]|#|\d+[.)])/.test(line)) text.length = 0;
    else if (text.length || !/^( {4}|\t)/.test(line)) text.push(line.trim());
  }
  return undefined;
}

/**
 * The first paragraph of prose, skipping headings (ATX and setext), badges, HTML blocks (through
 * the next blank line, as CommonMark ends them), lists and quotes (with their continuation lines),
 * indented code, tables, and thematic breaks.
 */
const BLOCK_START = /^(#|>|[-*+]\s|\d+[.)]\s|```|~~~|<)/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$/;

function firstParagraph(markdown: string): string | undefined {
  const paragraph: string[] = [];
  let inHtml = false;
  let inList = false;
  let inCode = false;
  let inTable = false;
  let afterBlank = true;
  const lines = [...markdownLines(markdown)];
  for (const [i, line] of lines.entries()) {
    const text = line.trim();
    if (!text) {
      inHtml = false;
      inTable = false;
      afterBlank = true;
      if (paragraph.length) break;
      continue;
    }
    const startsBlock = afterBlank;
    afterBlank = false;
    if (inHtml) continue;
    // A list or quote goes on through lazy continuation lines and indented lines after a blank.
    if (inList) {
      if (!startsBlock || /^\s/.test(line)) continue;
      inList = false;
    }
    // Four spaces or a tab start indented code, which can't interrupt a paragraph; it runs on
    // while lines stay indented.
    const indented = /^( {4}|\t)/.test(line);
    if (indented && (startsBlock || inCode)) {
      inCode = true;
      continue;
    }
    inCode = false;
    // A GFM table needs no leading pipe: a row with a pipe over a delimiter row starts one,
    // and it runs to the next blank line. A lone line with a pipe is still prose.
    // A table ends at a blank line or at the start of another block (a heading, list, quote,
    // fence or HTML); that line is then handled as usual.
    if (inTable && !BLOCK_START.test(text)) continue;
    inTable = false;
    if (text.includes("|") && TABLE_DELIMITER.test(lines[i + 1] ?? "")) {
      if (paragraph.length) break;
      inTable = true;
      continue;
    }
    if (/^(=+|-+)$/.test(text) && paragraph.length) {
      paragraph.length = 0;
      continue;
    }
    if (/^([-*_])(\s*\1){2,}$/.test(text)) {
      if (paragraph.length) break;
      continue;
    }
    if (/^(#|!\[|\[!\[|<|>|[-*+]\s|\d+[.)]\s|\||```|~~~)/.test(text)) {
      if (paragraph.length) break;
      inHtml = HTML_BLOCK_START.test(text);
      inList = /^(>|[-*+]\s|\d+[.)]\s)/.test(text);
      continue;
    }
    paragraph.push(text);
  }
  return paragraph.length ? paragraph.join(" ") : undefined;
}

/**
 * Lines outside leading front matter, fenced code blocks, and HTML comments. Fence markers are
 * kept so callers can skip them; a line inside a comment, or holding only complete comments, comes
 * through blank, which ends a paragraph, and text after a comment's close on the same line is kept.
 */
function* markdownLines(markdown: string): Generator<string> {
  let fence: string | undefined;
  let inComment = false;
  for (let line of withoutFrontMatter(markdown.split(/\r?\n/))) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = undefined;
      continue;
    }
    if (inComment) {
      const end = line.indexOf("-->");
      if (end === -1) {
        yield "";
        continue;
      }
      inComment = false;
      line = line.slice(end + 3);
    }
    // Comments can open anywhere on a line, including after visible text, whose prefix stays.
    let removed = false;
    // A comment that opens the line takes its indentation with it, as before.
    const opensLine = line.trimStart().startsWith("<!--");
    for (let start = line.indexOf("<!--"); start !== -1; start = line.indexOf("<!--")) {
      removed = true;
      const end = line.indexOf("-->", start + 4);
      if (end === -1) {
        line = line.slice(0, start);
        inComment = true;
        break;
      }
      line = `${line.slice(0, start)}${line.slice(end + 3)}`;
    }
    if (removed && !line.trim()) {
      yield "";
      continue;
    }
    if (removed) line = opensLine ? line.trim() : line.trimEnd();
    fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    yield line;
  }
}

function withoutFrontMatter(lines: string[]): string[] {
  if (lines[0]?.trim() !== "---") return lines;
  const end = lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)$/.test(line.trim()));
  return end === -1 ? lines : lines.slice(end + 1);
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
