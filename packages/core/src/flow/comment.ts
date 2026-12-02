// SPDX-License-Identifier: Apache-2.0
import type { ReleaseBundle } from "@justshipped/sdk";

/** First line of the preview comment; `upsertComment` finds the comment by it. */
export const PREVIEW_MARKER = "<!-- justshipped:preview -->";
const CHECKLIST_START = "<!-- justshipped:regenerate -->";
const CHECKLIST_END = "<!-- /justshipped:regenerate -->";

/** GitHub rejects a comment over 65,536 characters; this leaves room to spare. */
const BODY_MAX = 60_000;
const CHANGELOG_MAX = 20_000;
const SNIPPET_MAX = 4_000;
const TABLE_ROWS_MAX = 100;
const KEPT_MAX = 15_000;
const OMITTED = "_Left out to keep this comment short. See the bundle branch._";
/** A file name that can sit in a code span on a checklist line and be read back unchanged. */
const CHECKLIST_FILE = /^[A-Za-z0-9._@+/-]+$/;

export interface PreviewCost {
  /** Estimated cost of the run in US dollars. */
  usd: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface PreviewCommentOptions {
  /** Bundle-relative paths of files kept because a person edited them. */
  kept: readonly string[];
  /** Null or absent when no AI was used. */
  cost?: PreviewCost | null;
  /** The bundle branch, `justshipped/<version>`. */
  branch: string;
  /** `owner/name`. */
  repo: string;
  /** Text of the bundle's output files by bundle-relative path; `ReleaseBundle` holds only paths. */
  files?: Readonly<Record<string, string>>;
}

/**
 * The sticky preview comment for the release PR. Text from the bundle is written from commit
 * and PR text, so it is untrusted: it cannot forge the marker or the checklist, close a
 * collapsed section, or mention anyone.
 */
export function renderPreviewComment(
  bundle: ReleaseBundle,
  options: PreviewCommentOptions,
): string {
  if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(options.repo)) {
    throw new Error("repo must be owner/name");
  }
  const { changes } = bundle;
  const count = (test: (change: ReleaseBundle["changes"][number]) => boolean) =>
    changes.filter(test).length;
  const fileText = (path: string | undefined) =>
    path === undefined ? undefined : options.files?.[path];

  const head = [
    PREVIEW_MARKER,
    `## Release preview: ${inline(bundle.app)} ${inline(bundle.version)}${bundle.prerelease ? " (pre-release)" : ""}`,
    [
      `**${changes.length}** changes became **${bundle.items.length}** items:`,
      `${count((c) => c.classification.audience === "public")} public,`,
      `${count((c) => c.classification.audience === "internal")} internal,`,
      `${count((c) => c.folded)} folded,`,
      `${count((c) => c.classification.security)} security,`,
      `${count((c) => c.classification.excluded)} excluded.`,
    ].join(" "),
  ];

  const sections: string[] = [];
  const changelog = fileText(bundle.outputs.changelog.path);
  sections.push(
    `### Changelog\n\n${changelog === undefined ? "_Not shown here. See the bundle branch._" : block(changelog, CHANGELOG_MAX)}`,
  );
  const snippets: [string, string | undefined][] = [
    ...bundle.outputs.social.map((post): [string, string | undefined] => [
      `Social post: ${post.channel}`,
      fileText(post.path),
    ]),
    ["App Store text", fileText(bundle.outputs.store?.appStore?.path)],
    ["Play Store text", fileText(bundle.outputs.store?.play?.path)],
  ];
  for (const [title, snippet] of snippets) {
    if (snippet === undefined) continue;
    sections.push(
      `<details>\n<summary>${inline(title)}</summary>\n\n${block(snippet, SNIPPET_MAX)}\n\n</details>`,
    );
  }
  if (changes.length > 0) {
    const rows = changes.slice(0, TABLE_ROWS_MAX).map((change) => {
      const { audience, importance, decidedBy } = change.classification;
      return `| ${inline(audience)} | ${importance} | ${decidedBy} | ${inline(change.title)} |`;
    });
    const more =
      changes.length > rows.length ? `\n\nAnd ${changes.length - rows.length} more changes.` : "";
    sections.push(
      `<details>\n<summary>Classification</summary>\n\n| Audience | Importance | Decided by | Title |\n| --- | --- | --- | --- |\n${rows.join("\n")}${more}\n\n</details>`,
    );
  }

  const tail: string[] = [];
  if (options.kept.length > 0) {
    // The checklist is never dropped to save room, so it has a budget of its own.
    const lines: string[] = [];
    let length = 0;
    for (const file of options.kept) {
      const line = CHECKLIST_FILE.test(file)
        ? `- [ ] Regenerate \`${file}\``
        : `- ${inline(file)} (edit it on the bundle branch)`;
      length += line.length + 1;
      if (length > KEPT_MAX) break;
      lines.push(line);
    }
    const unlisted = options.kept.length - lines.length;
    const more = unlisted > 0 ? `\n\nAnd ${unlisted} more kept files. See the bundle branch.` : "";
    tail.push(
      `### Kept because a person edited them\n\nTick a box to have that file written again on the next run.\n\n${CHECKLIST_START}\n${lines.join("\n")}\n${CHECKLIST_END}${more}`,
    );
  }
  tail.push(costLine(options.cost));
  const branchUrl = `https://github.com/${options.repo}/tree/${options.branch
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  tail.push(`Edit the bundle on [\`${inline(options.branch)}\`](${branchUrl}).`);

  const body = () => [...head, ...sections, ...tail].join("\n\n");
  for (let last = sections.length - 1; last >= 0 && body().length > BODY_MAX; last--) {
    sections[last] = OMITTED;
  }
  return `${body()}\n`;
}

/** The files whose "Regenerate" boxes are ticked in a preview comment body. */
export function parseRegenerateChecklist(body: string): string[] {
  const start = body.indexOf(CHECKLIST_START);
  const end = body.indexOf(CHECKLIST_END, start);
  if (start === -1 || end === -1) return [];
  const files: string[] = [];
  for (const line of body.slice(start + CHECKLIST_START.length, end).split(/\r?\n/)) {
    const file = /^\s*[-*] \[[xX]\] Regenerate `([^`]+)`\s*$/.exec(line)?.[1];
    if (file !== undefined && CHECKLIST_FILE.test(file) && !files.includes(file)) files.push(file);
  }
  return files;
}

function costLine(cost: PreviewCost | null | undefined): string {
  if (cost === null || cost === undefined) return "Estimated cost: none (no AI was used).";
  const tokens =
    cost.inputTokens === undefined || cost.outputTokens === undefined
      ? ""
      : ` (${cost.inputTokens} input and ${cost.outputTokens} output tokens)`;
  return `Estimated cost: $${cost.usd.toFixed(cost.usd < 1 ? 4 : 2)}${tokens}.`;
}

/** Multi-line bundle text, kept as Markdown but unable to break out of where it is placed. */
function block(value: string, max: number): string {
  const cut =
    value.length > max ? `${value.slice(0, max)}\n\n_Cut short. See the bundle branch._` : value;
  return neutralise(cut).trim();
}

/** Bundle text for a table cell, a heading or a summary: one line, no markup. */
function inline(value: string): string {
  return neutralise(value.replace(/&/g, "&amp;"))
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/`/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function neutralise(value: string): string {
  return (
    value
      .replace(/<!--/g, "&lt;!--")
      .replace(/-->/g, "--&gt;")
      .replace(/<(\/?)(details|summary)/gi, "&lt;$1$2")
      // A zero-width space keeps `@name` from notifying anyone.
      .replace(/@(?=[A-Za-z0-9])/g, "@​")
  );
}
