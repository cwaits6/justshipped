// SPDX-License-Identifier: Apache-2.0
// What the `pull-request` target `outputs.docs.target` names is given to open the docs pull
// request: only the edited pages, each committed at its own path in the repository, on a branch
// of its own, with a description naming the items each edit came from.
import { lstat, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Config, ReleaseBundle, TargetPlugin } from "@justshipped/sdk";
import { readBundle } from "../bundle/bundle";
import { sha256Hex } from "../bundle/hash";
import { linkOnBundlePath } from "../bundle/links";
import { ConfigError } from "../config";
import { docsRoot, underDocsPaths } from "./pages";
import { docsUpdatePath } from "./write";

/** The first-party target that opens the docs pull request. */
export const DOCS_TARGET_PLUGIN = "pull-request";
/** The branch the docs pull request is opened from, unless the target's entry sets another. */
export const DOCS_BRANCH = "justshipped/docs/{version}";

const TITLE_MAX = 200;
const BODY_MAX = 60_000;
const MARKER = "<!-- justshipped:pull-request -->";

type Settings = Record<string, unknown>;

export type DocsTargetRun =
  /** Run the target with these settings: `defaults` under the config entry, `overrides` over it. */
  | { kind: "run"; defaults: Settings; overrides: Settings; warnings: string[] }
  /** Nothing to send: no page survived. */
  | { kind: "nothing"; reason: string; warnings: string[] };

/** Text for a table cell: one line, no markup, no mention, no quick action. */
function inline(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .replace(/[*_[\]]/g, (char) => `\\${char}`)
    .replace(/@(?=[A-Za-z0-9])/g, "@​")
    .replace(/\s+/g, " ")
    .replace(/^\//, "​/")
    .trim();
}

/** The pull request's title and description for the pages kept. */
export function docsPullRequestText(
  bundle: ReleaseBundle,
  pages: readonly { path: string; itemIds: readonly string[] }[],
): { title: string; body: string } {
  const name = `${bundle.app} ${bundle.version}`.replace(/\s+/g, " ").trim();
  const title = `docs: update the docs for ${name}`.slice(0, TITLE_MAX);
  const titles = new Map(bundle.items.map((item) => [item.id, item.title]));
  const rows = pages.map((page) => {
    const items = page.itemIds
      .map((id) => titles.get(id))
      .filter((itemTitle): itemTitle is string => itemTitle !== undefined)
      .map(inline);
    return `| ${inline(page.path)} | ${items.length > 0 ? items.join("<br>") : "—"} |`;
  });
  const head = [
    MARKER,
    `## Docs updates: ${inline(name)}`,
    "Proposed edits to the docs for what changed in this release, made by the model and checked to change prose only. Each page lists the release items its edit came from.",
  ];
  const tail = "This is a draft. Review each edit, then mark it ready.";
  let shown = rows.length;
  const body = () =>
    [
      ...head,
      `| Page | From |\n| --- | --- |\n${rows.slice(0, shown).join("\n")}${shown < rows.length ? `\n\nAnd ${rows.length - shown} more pages.` : ""}`,
      tail,
    ].join("\n\n");
  while (shown > 0 && body().length > BODY_MAX) shown--;
  return { title, body: `${body()}\n` };
}

async function repoFileHash(cwd: string, path: string): Promise<string | undefined> {
  const segments = docsRoot(path);
  if (segments === undefined || segments.length === 0) return undefined;
  let at = resolve(cwd);
  for (const segment of segments) {
    at = join(at, segment);
    const stat = await lstat(at).catch(() => undefined);
    if (stat === undefined || stat.isSymbolicLink()) return undefined;
  }
  const bytes = await readFile(at).catch(() => undefined);
  return bytes === undefined ? undefined : sha256Hex(new Uint8Array(bytes));
}

/**
 * The docs pages of `bundle` that may be sent, each checked again, since `release.json` can be
 * edited by hand: its path a plain relative path under `outputs.docs.paths`, its bundle file
 * `docs-updates/<path>` and present (through no symbolic link), and the page in the checkout at
 * `cwd` still the one the edit was made from.
 */
export async function docsPagesToSend(input: {
  dir: string;
  bundle: ReleaseBundle;
  cwd: string;
  paths: readonly string[];
}): Promise<{
  pages: { path: string; file: string; itemIds: string[]; base: string }[];
  warnings: string[];
}> {
  const pages: { path: string; file: string; itemIds: string[]; base: string }[] = [];
  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const page of input.bundle.outputs.docs?.pages ?? []) {
    const shown = JSON.stringify(page.path);
    if (!underDocsPaths(page.path, input.paths) || page.file !== docsUpdatePath(page.path)) {
      warnings.push(
        `Docs page ${shown} is not under outputs.docs.paths or does not match its bundle file, so it was left out.`,
      );
      continue;
    }
    const folded = page.path.toLowerCase();
    if (seen.has(folded)) continue;
    seen.add(folded);
    const linked = await linkOnBundlePath(input.dir, page.file).catch(() => true);
    const present =
      !linked &&
      (await lstat(join(input.dir, ...page.file.split("/"))).then(
        (stat) => stat.isFile(),
        () => false,
      ));
    if (!present) {
      warnings.push(
        `The edit of docs page ${shown} is missing from the bundle, so it was left out.`,
      );
      continue;
    }
    const current = await repoFileHash(input.cwd, page.path);
    if (current === undefined) {
      warnings.push(
        `Docs page ${shown} is no longer in the repository here, so its edit was left out.`,
      );
      continue;
    }
    if (current !== page.base) {
      warnings.push(
        `Docs page ${shown} changed since its edit was made, so the edit was left out. Generate the bundle again to make a new one.`,
      );
      continue;
    }
    pages.push({ path: page.path, file: page.file, itemIds: page.itemIds, base: page.base });
  }
  return { pages, warnings };
}

/**
 * How the target `id` runs when it is the one `outputs.docs.target` names, or `undefined` when
 * it is not (or docs updates are off): it must be the first-party `pull-request` target, and it
 * sends the docs edits instead of the bundle. `copy`, `title`, `body` and `docs_bases` win over the config
 * entry, so the config cannot send anything else through it; the branch defaults to
 * `justshipped/docs/{version}`.
 */
export async function docsTargetRun(input: {
  config: Config;
  configFile: string;
  id: string;
  plugin: TargetPlugin;
  /** The first-party target plugins. */
  firstParty: readonly TargetPlugin[];
  /** The bundle folder; `undefined` for a roundup, which has no docs updates. */
  dir: string | undefined;
  /** The repository checkout the pages are compared with. */
  cwd: string;
}): Promise<DocsTargetRun | undefined> {
  const { docs } = input.config.outputs;
  if (!docs.enabled || docs.target !== input.id) return undefined;
  if (input.plugin.id !== DOCS_TARGET_PLUGIN || !input.firstParty.includes(input.plugin)) {
    throw new ConfigError(input.configFile, [
      `outputs.docs.target: the target ${JSON.stringify(input.id)} must be a "${DOCS_TARGET_PLUGIN}" target`,
    ]);
  }
  if (input.dir === undefined) {
    return { kind: "nothing", reason: "A roundup has no docs updates.", warnings: [] };
  }
  const bundle = await readBundle(input.dir);
  const { pages, warnings } = await docsPagesToSend({
    dir: input.dir,
    bundle,
    cwd: input.cwd,
    paths: docs.paths,
  });
  if (pages.length === 0) {
    return {
      kind: "nothing",
      reason: "This bundle has no docs updates to send, so no docs pull request was opened.",
      warnings,
    };
  }
  const { title, body } = docsPullRequestText(bundle, pages);
  return {
    kind: "run",
    defaults: { branch: DOCS_BRANCH },
    overrides: {
      copy: Object.fromEntries(pages.map((page) => [page.file, page.path])),
      title,
      body,
      // The target checks each page on the base branch too, so a newer page is not written over.
      docs_bases: Object.fromEntries(pages.map((page) => [page.path, page.base])),
    },
    warnings,
  };
}
