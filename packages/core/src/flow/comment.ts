// SPDX-License-Identifier: Apache-2.0
import { type ReleaseBundle, UNSURE_SENTENCES } from "@justshipped/sdk";
import { isInternalPath } from "../bundle/internal";
import { shellOption } from "../range/hint";
import type { InferredVersion } from "../range/infer";
import type { Finding } from "../readiness/readiness";
import { mayBeNamed, openLeftOut, openUnsure } from "../review/lists";

/** First line of the preview comment; `upsertComment` finds the comment by it. */
export const PREVIEW_MARKER = "<!-- justshipped:preview -->";
const CHECKLIST_START = "<!-- justshipped:regenerate -->";
/** A full commit id of the bundle branch, as the preview comment announces it. */
const REVISION_SHA = /^[0-9a-f]{40,64}$/;
/** The approve command's grammar takes at most this many piece names on a line. */
const COMMAND_PIECES_MAX = 32;
const COMMAND_PIECE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * The hidden line after the marker that says which bundle revision the comment shows. Only
 * the line right after `PREVIEW_MARKER` counts, so bundle text further down cannot forge it.
 */
export function revisionMarker(sha: string): string {
  if (!REVISION_SHA.test(sha)) throw new Error("A bundle revision is a full commit id.");
  return `<!-- justshipped:bundle ${sha} -->`;
}

/** The bundle revision a preview comment's body announces, or `undefined`. */
export function announcedRevision(body: string): string | undefined {
  const match =
    /^<!-- justshipped:preview -->\n\n<!-- justshipped:bundle ([0-9a-f]{40,64}) -->\n/.exec(body);
  return match?.[1];
}

/** The short form of a revision a person types after `@`. */
export function shortRevision(sha: string): string {
  return sha.slice(0, 7);
}
const CHECKLIST_END = "<!-- /justshipped:regenerate -->";

/** GitHub rejects a comment over 65,536 characters; this leaves room to spare. */
const BODY_MAX = 60_000;
const CHANGELOG_MAX = 20_000;
const SNIPPET_MAX = 4_000;
const TABLE_ROWS_MAX = 100;
const KEPT_MAX = 15_000;
/** Kept files noted as behind the release; the "Is it ready?" list has every one. */
const BEHIND_MAX = 20;
/** Flagged sentences listed in the comment; the rest are counted. */
const CLAIMS_MAX = 30;
/** Characters of rows one of the two review lists may take, whatever its row limit. */
const LIST_MAX = 6_000;
const LIST_TITLE_MAX = 80;
const OMITTED = "_Left out to keep this comment short. See the bundle branch._";
/** A file name that can sit in a code span on a checklist line and be read back unchanged. */
const CHECKLIST_CHARS = /^[A-Za-z0-9._@+/-]+$/;

export interface PreviewCost {
  /** Estimated cost of the run in US dollars. */
  usd: number;
  /** The figure is what the provider's own CLI reported, not the tool's estimate. */
  reported?: boolean;
  inputTokens?: number;
  outputTokens?: number;
}

export interface PreviewCommentOptions {
  /** Bundle-relative paths of files kept because a person edited them. */
  kept: readonly string[];
  /**
   * Kept files that are behind the release's items: how many items each does not mention and
   * how many it still mentions that the release no longer lists on their own. Counts only
   * here; the "Is it ready?" list names the items.
   */
  behind?: readonly {
    file: string;
    missing: readonly unknown[];
    gone: readonly unknown[];
    withheld: number;
  }[];
  /** Null or absent when no AI was used. */
  cost?: PreviewCost | null;
  /** The bundle branch, `justshipped/<version>`. */
  branch: string;
  /** `owner/name`. */
  repo: string;
  /** Text of the bundle's output files by bundle-relative path; `ReleaseBundle` holds only paths. */
  files?: Readonly<Record<string, string>>;
  /** What `justshipped check` finds missing from the launch; no section when absent. */
  findings?: readonly Finding[];
  /**
   * What the findings can block, from the config, for the "Is it ready?" advice: the ship's
   * check (`publish.check`), the commit status (`review.status`) and how pieces are approved
   * on the pull request (`review.pull_request`). Absent: nothing is said to block.
   */
  gates?: PreviewGates | undefined;
  /**
   * Set when this run wrote files by rules because the model call failed: the comment says so
   * above everything else, with the redacted cause.
   */
  rulesOnly?: { cause: string } | undefined;
  /**
   * The "Left out" and "Unsure" lists, from the bundle's own record. A list left out here is
   * not shown; with neither, the comment is what it was before the lists existed.
   */
  lists?:
    | {
        leftOut?: { maxRows: number } | undefined;
        unsure?: { maxRows: number } | undefined;
      }
    | undefined;
  /**
   * How the team starts the CLI (`npx justshipped`), from the config. When given, the last line
   * also names the command that opens this bundle in the studio. Left out: no command.
   */
  studioCommand?: string | undefined;
  /**
   * The `--config` path the preview ran with, when it had one. The studio command names it too,
   * so the studio opens the bundle folder this preview wrote.
   */
  studioConfig?: string | undefined;
  /**
   * The bundle branch's commit this comment shows, as a full id: announced in a hidden line
   * after the marker, and as `rev=<short>` in the approve command. Left out in a rehearsal.
   */
  revision?: string | undefined;
  /**
   * Set when `preview` worked the version out from the commits: a line under the heading says
   * so and from what.
   */
  inferred?: InferredVersion | undefined;
  /**
   * `review.change_table`. `nested` (the default) lists the commits and tickets a pull or merge
   * request covers under it; `flat` lists every change as a row of its own.
   */
  changeTable?: "nested" | "flat" | undefined;
  /**
   * The workflow run's address, when the run also builds the launch kit page as an artifact
   * (the action's `launch-kit` input): a line links its artifacts. Built from the CI's own run
   * values by `launchKitLink`, never from collected text, and shown only when it is one.
   */
  kitLink?: string | undefined;
}

/** A workflow run's artifacts on a GitHub host: `https://<host>/<owner>/<repo>/actions/runs/<id>#artifacts`. */
const RUN_ARTIFACTS =
  /^https:\/\/[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::\d{1,5})?\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\/[A-Za-z0-9._-]+\/actions\/runs\/\d{1,20}#artifacts$/;

/**
 * The link to this workflow run's artifacts, when the run builds the launch kit
 * (`JUSTSHIPPED_LAUNCH_KIT` is `true`): from GitHub's own `GITHUB_SERVER_URL`,
 * `GITHUB_REPOSITORY` and `GITHUB_RUN_ID` only. `undefined` when it is off or any value is not
 * the shape GitHub gives.
 */
export function launchKitLink(env: (name: string) => string | undefined): string | undefined {
  if (env("JUSTSHIPPED_LAUNCH_KIT") !== "true") return undefined;
  const server = env("GITHUB_SERVER_URL")?.replace(/\/+$/, "");
  const repo = env("GITHUB_REPOSITORY");
  const run = env("GITHUB_RUN_ID");
  if (server === undefined || repo === undefined || run === undefined) return undefined;
  const link = `${server}/${repo}/actions/runs/${run}#artifacts`;
  return RUN_ARTIFACTS.test(link) && !repo.split("/").includes("..") ? link : undefined;
}

export interface PreviewGates {
  ship?: "off" | "errors" | "warnings" | undefined;
  /**
   * The errors `ship` finds, which checks with `strict`: a file a person edited that is behind
   * the release is an error there. Left out, the findings' own count is used.
   */
  shipErrors?: number | undefined;
  status?: { context: string; failOn: "errors" | "warnings" } | undefined;
  approveComment?: boolean | undefined;
  approveReview?: "off" | "all" | "named" | undefined;
  /** The ids of the pieces to approve (those that follow no other), for a ready command. */
  pieces?: readonly string[] | undefined;
  /**
   * `review.pull_request.require_revision`: only a line that names the revision approves, so
   * a review without one is not offered.
   */
  requireRevision?: boolean | undefined;
}

/** What `review.studio_command.run` may be: plain words, so it is safe in a code span. */
const RUN_COMMAND = /^[A-Za-z0-9@._/-]+(?: [A-Za-z0-9@._/-]+){0,3}$/;
/** A `--config` path the comment may name: one plain word that cannot be read as an option. */
const CONFIG_PATH = /^[A-Za-z0-9@._/][A-Za-z0-9@._/-]*$/;

type Bucket = "public" | "internal" | "folded" | "security" | "excluded";
type Change = ReleaseBundle["changes"][number];

/** A forge pull request (`pr:github:12`) or GitLab merge request (`mr:gitlab:12`). */
const REQUEST_ID = /^(?:pr|mr):/;
/** What a request can cover: its commits, and the tickets and issues they or it reference. */
const COVERABLE_ID = /^(?:commit|ticket|issue):/;

/**
 * The changes in bundle order, each commit, ticket or issue linked to a pull or merge request
 * in the bundle moved under the first such request in bundle order. Every change appears once.
 */
export function nestCovered(changes: readonly Change[]): { change: Change; children: Change[] }[] {
  const requests = new Map<string, { change: Change; children: Change[]; position: number }>();
  for (const [position, change] of changes.entries()) {
    if (REQUEST_ID.test(change.id) && !requests.has(change.id)) {
      requests.set(change.id, { change, children: [], position });
    }
  }
  const groups: { change: Change; children: Change[] }[] = [];
  for (const change of changes) {
    const request = REQUEST_ID.test(change.id) ? requests.get(change.id) : undefined;
    if (request?.change === change) {
      groups.push({ change: request.change, children: request.children });
      continue;
    }
    let parent: { change: Change; children: Change[]; position: number } | undefined;
    if (COVERABLE_ID.test(change.id)) {
      for (const id of change.linked) {
        const found = requests.get(id);
        if (found !== undefined && (parent === undefined || found.position < parent.position)) {
          parent = found;
        }
      }
    }
    if (parent === undefined) groups.push({ change, children: [] });
    else parent.children.push(change);
  }
  return groups;
}

/**
 * The one count a change falls in, so the counts add up to the number of changes. An excluded
 * change keeps its audience, and a security change is also public, so order matters.
 */
function bucket(change: ReleaseBundle["changes"][number]): Bucket {
  if (change.classification.excluded) return "excluded";
  if (change.classification.security) return "security";
  if (change.classification.audience !== "public") return "internal";
  return change.folded ? "folded" : "public";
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
  const groups =
    options.changeTable === "flat"
      ? changes.map((change) => ({ change, children: [] as Change[] }))
      : nestCovered(changes);
  const carriers = groups.filter((group) => group.children.length > 0).length;

  const head = [
    PREVIEW_MARKER,
    ...(options.revision === undefined ? [] : [revisionMarker(options.revision)]),
    // A provider's message is not ours: shown as plain words, like other untrusted text.
    ...(options.rulesOnly === undefined
      ? []
      : [
          `> **Written by rules only: the model call failed** (${plain(options.rulesOnly.cause.replace(/\.$/, ""))}). Run again once the model works to have this text written by it.`,
        ]),
    `## Release preview: ${inline(bundle.app)} ${inline(bundle.version)}${bundle.prerelease ? " (pre-release)" : ""}`,
    ...(options.inferred === undefined ? [] : [inferredLine(options.inferred)]),
    [
      `**${changes.length}** changes${carriers > 0 ? ` (${carriers} ${carriers === 1 ? "pull request with its" : "pull requests with their"} commits and tickets)` : ""} became **${bundle.items.length}** items:`,
      `${count((c) => bucket(c) === "public")} public,`,
      `${count((c) => bucket(c) === "internal")} internal,`,
      `${count((c) => bucket(c) === "folded")} folded,`,
      `${count((c) => bucket(c) === "security")} security,`,
      `${count((c) => bucket(c) === "excluded")} excluded.`,
    ].join(" "),
  ];

  const sections: string[] = [];
  if (options.findings !== undefined) {
    sections.push(readinessSection(options.findings, options.gates, options.revision));
  }
  const changelog = fileText(bundle.outputs.changelog.path);
  sections.push(
    `### Changelog\n\n${changelog === undefined ? "_Not shown here. See the bundle branch._" : block(changelog, CHANGELOG_MAX)}`,
  );
  // Never a sentence from the team's own files under `internal/`: the comment is public.
  const flagged = (bundle.claims ?? []).filter(
    (claim) => claim.status === "unsupported" && !isInternalPath(claim.file),
  );
  if (flagged.length > 0) {
    // The sentence is bundle text and a model's reason is model output: both are untrusted.
    const lines = flagged
      .slice(0, CLAIMS_MAX)
      .map((claim) =>
        `- ${plain(claim.file)}: “${plain(claim.text)}” ${claim.reason === "" ? "" : `(${plain(claim.reason)})`}`.trimEnd(),
      );
    const more =
      flagged.length > lines.length
        ? `\n\nAnd ${flagged.length - lines.length} more. See \`release.json\`.`
        : "";
    sections.push(
      `### Sentences to check\n\n${flagged.length === 1 ? "This sentence is" : `These ${flagged.length} sentences are`} not backed by any change. Nothing is blocked: check them before the release ships.\n\n${lines.join("\n")}${more}`,
    );
  }
  // Each list is a section of its own and reads nothing from the Classification table below,
  // so that table can change shape without moving them.
  const leftOut = options.lists?.leftOut && leftOutSection(bundle, options.lists.leftOut.maxRows);
  if (leftOut) sections.push(leftOut);
  const unsure = options.lists?.unsure && unsureSection(bundle, options.lists.unsure.maxRows);
  if (unsure) sections.push(unsure);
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
    const row = (change: Change, nested: boolean) => {
      const { audience, importance, decidedBy } = change.classification;
      return `| ${inline(audience)} | ${importance} | ${decidedBy} | ${nested ? "↳ " : ""}${inline(change.title)} |`;
    };
    // The row cap counts rendered rows, nested ones too; the note counts changes not shown.
    const rows: string[] = [];
    for (const group of groups) {
      for (const [index, change] of [group.change, ...group.children].entries()) {
        if (rows.length >= TABLE_ROWS_MAX) break;
        rows.push(row(change, index > 0));
      }
    }
    const more =
      changes.length > rows.length ? `\n\nAnd ${changes.length - rows.length} more changes.` : "";
    sections.push(
      `<details>\n<summary>Classification</summary>\n\n| Audience | Importance | Decided by | Title |\n| --- | --- | --- | --- |\n${rows.join("\n")}${more}\n\n</details>`,
    );
  }

  const tail: string[] = [];
  // The comment is public: the team's own files under `internal/` are never named in it.
  const kept = options.kept.filter((file) => !isInternalPath(file));
  if (kept.length > 0) {
    // The checklist is never dropped to save room, so it has a budget of its own.
    const lines: string[] = [];
    let length = 0;
    for (const file of kept) {
      const line = isChecklistFile(file)
        ? `- [ ] Regenerate \`${file}\``
        : `- ${inline(file)} (edit it on the bundle branch)`;
      length += line.length + 1;
      if (length > KEPT_MAX) break;
      lines.push(line);
    }
    const unlisted = kept.length - lines.length;
    const more = unlisted > 0 ? `\n\nAnd ${unlisted} more kept files. See the bundle branch.` : "";
    // Outside the checklist, so a ticked line still reads back as the file's name alone.
    const behind = (options.behind ?? [])
      .filter((gap) => !isInternalPath(gap.file))
      .flatMap((gap) => {
        const gone = gap.gone.length + gap.withheld;
        const parts = [
          gap.missing.length > 0
            ? `does not mention ${items(gap.missing.length)} new since the edit`
            : "",
          gone > 0
            ? `still mentions ${items(gone)} the release no longer lists on ${gone === 1 ? "its" : "their"} own`
            : "",
        ].filter(Boolean);
        return parts.length === 0 ? [] : [`- ${inline(gap.file)} ${parts.join(" and ")}.`];
      })
      .slice(0, BEHIND_MAX);
    const behindNote =
      behind.length === 0
        ? ""
        : `\n\nA kept file does not change when the release does:\n\n${behind.join("\n")}`;
    tail.push(
      `### Kept because a person edited them\n\nTick a box to have that file written again on the next run.\n\n${CHECKLIST_START}\n${lines.join("\n")}\n${CHECKLIST_END}${more}${behindNote}`,
    );
  }
  tail.push(costLine(options.cost));
  const branchUrl = `https://github.com/${options.repo}/tree/${options.branch
    .split("/")
    .map(encodeURIComponent)
    .join("/")}`;
  // The version is the branch's own name part, which holds only `[A-Za-z0-9._@+-]`: never the
  // detected text as it came, so the command is safe in a code span and in a shell.
  const name = /^justshipped\/([A-Za-z0-9][A-Za-z0-9._@+-]*)$/.exec(options.branch)?.[1];
  // A config path that is not plain leaves the whole command out: without the path the command
  // would open the bundle folder of another config.
  const config =
    options.studioConfig === undefined
      ? ""
      : CONFIG_PATH.test(options.studioConfig)
        ? ` ${shellOption("--config", options.studioConfig)}`
        : undefined;
  const studio =
    options.studioCommand !== undefined &&
    RUN_COMMAND.test(options.studioCommand) &&
    name &&
    config !== undefined
      ? `, or open it in the studio: \`${options.studioCommand} studio --from-branch ${name}${config}\``
      : "";
  tail.push(`Edit the bundle on [\`${inline(options.branch)}\`](${branchUrl})${studio}.`);
  if (options.kitLink !== undefined && RUN_ARTIFACTS.test(options.kitLink)) {
    tail.push(
      `Look it over without running anything: the launch kit page is in [this run's artifacts](${options.kitLink}). It is for the team: the drafts are not public before the release ships.`,
    );
  }

  const body = () => [...head, ...sections, ...tail].join("\n\n");
  for (let last = sections.length - 1; last >= 0 && body().length > BODY_MAX; last--) {
    sections[last] = OMITTED;
  }
  return `${body()}\n`;
}

/** The line saying the version was worked out from the commits, and from what. */
function inferredLine(inferred: InferredVersion): string {
  const commits = `${inferred.commits} ${inferred.commits === 1 ? "commit" : "commits"}`;
  if (inferred.from === null) {
    return `Version worked out from ${commits}: no release tag yet, so this is the first release (\`release.infer_version.first\`). Pass \`--version\` to name it.`;
  }
  const counts = [
    `${inferred.features} ${inferred.features === 1 ? "feature" : "features"}`,
    `${inferred.fixes} ${inferred.fixes === 1 ? "fix" : "fixes"}`,
    `${inferred.breaking} breaking ${inferred.breaking === 1 ? "change" : "changes"}`,
  ].join(", ");
  return `Version worked out from ${commits} since ${inline(inferred.from)} (${counts}): a ${inferred.bump} release. Pass \`--version\` to name it.`;
}

/**
 * The rows of a review list within its row limit and its character budget, and a line for the
 * ones not shown. Never a checkbox: `plain` escapes the brackets a title could bring.
 */
function listRows(rows: readonly { title: string; reason: string }[], maxRows: number): string {
  const lines: string[] = [];
  let length = 0;
  for (const row of rows.slice(0, Math.max(0, maxRows))) {
    const words = row.title.replace(/\s+/g, " ").trim();
    const title = plain(
      words.length > LIST_TITLE_MAX ? `${words.slice(0, LIST_TITLE_MAX - 1)}…` : words,
    );
    const reason = plain(row.reason);
    const line = `- ${title || "(no title)"}${reason === "" ? "" : `: ${reason}`}`;
    length += line.length + 1;
    if (length > LIST_MAX) break;
    lines.push(line);
  }
  const rest = rows.length - lines.length;
  return [lines.join("\n"), rest > 0 ? `And ${rest} more. See \`release.json\`.` : ""]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * "Left out": the changes that did not reach the public notes, each with its recorded reason.
 * The comment is public, so a security or embargoed change is counted and never named.
 */
function leftOutSection(bundle: ReleaseBundle, maxRows: number): string | undefined {
  const entries = openLeftOut(bundle);
  if (entries.length === 0) return undefined;
  const named = entries.filter(
    ({ kind, change }) => kind !== "security" && kind !== "embargoed" && mayBeNamed(change),
  );
  const hidden = entries.length - named.length;
  // A title is collected text and a reason may be a model's sentence: both are untrusted.
  const rows = listRows(
    named.map(({ change, reason }) => ({ title: change.title, reason })),
    maxRows,
  );
  const counted =
    hidden === 0
      ? ""
      : `${hidden} security or embargoed ${hidden === 1 ? "change is" : "changes are"} counted here, not named.`;
  return [
    "### Left out",
    `${entries.length === 1 ? "This change" : `These ${entries.length} changes`} did not reach the public notes.`,
    rows,
    counted,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * "Unsure": the changes whose classification or wording is a close call. The reason shown is
 * the fixed sentence for the recorded code, never a model's own words.
 */
function unsureSection(bundle: ReleaseBundle, maxRows: number): string | undefined {
  // The record never holds a security or embargoed change; a hand-edited one still names none.
  const entries = openUnsure(bundle).filter(({ change }) => mayBeNamed(change));
  if (entries.length === 0) return undefined;
  const rows = listRows(
    entries.map(({ change, reason }) => ({
      title: change.title,
      reason: UNSURE_SENTENCES[reason],
    })),
    maxRows,
  );
  return [
    "### Unsure",
    `${entries.length === 1 ? "This entry is" : `These ${entries.length} entries are`} a close call: check where each sits and how it is worded. Nothing is blocked.`,
    rows,
  ].join("\n\n");
}

function items(n: number): string {
  return `${n} ${n === 1 ? "item" : "items"}`;
}

/** The files whose "Regenerate" boxes are ticked in a preview comment body. */
export function parseRegenerateChecklist(body: string): string[] {
  const start = body.indexOf(CHECKLIST_START);
  const end = body.indexOf(CHECKLIST_END, start);
  if (start === -1 || end === -1) return [];
  const files: string[] = [];
  for (const line of body.slice(start + CHECKLIST_START.length, end).split(/\r?\n/)) {
    const file = /^\s*[-*] \[[xX]\] Regenerate `([^`]+)`\s*$/.exec(line)?.[1];
    if (file !== undefined && isChecklistFile(file) && !files.includes(file)) files.push(file);
  }
  return files;
}

/**
 * A bundle-relative path that is safe to hand back: the comment can be edited, so a ticked
 * line must not name a file outside the bundle (`../x`, `/x`) or the bundle folder itself.
 */
function isChecklistFile(file: string): boolean {
  return (
    CHECKLIST_CHARS.test(file) &&
    file.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

/** The "Is it ready?" list: the same findings `justshipped check` prints. */
function readinessSection(
  findings: readonly Finding[],
  gates?: PreviewGates,
  revision?: string,
): string {
  const approve = approveLine(gates, revision);
  if (findings.length === 0) {
    return `### Is it ready?\n\nNothing is missing from this launch.${approve}`;
  }
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.length - errors;
  const counts = [
    errors > 0 ? `${errors} ${errors === 1 ? "error" : "errors"}` : "",
    warnings > 0 ? `${warnings} ${warnings === 1 ? "warning" : "warnings"}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  const advice = blockAdvice(errors, warnings, gates);
  // A message may quote an item's title, which is bundle text: untrusted.
  const lines = findings.map(
    (finding) =>
      `- ${finding.severity === "error" ? "**Error**" : "Warning"} \`${finding.id}\`: ${plain(finding.message)} Fix: ${plain(finding.where)}`,
  );
  return `### Is it ready?\n\n${counts}.${advice}${approve}\n\n${lines.join("\n")}`;
}

/** A status context as it is shown: the config only allows plain words, slashes and dashes. */
function contextSpan(context: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,99}$/.test(context) ? `\`${context}\`` : "the status";
}

/** What the findings block, by the gates the config turns on. */
function blockAdvice(errors: number, warnings: number, gates?: PreviewGates): string {
  const blocks = (level: "errors" | "warnings" | "off" | undefined, errorCount = errors) =>
    level === "warnings" ? errors + warnings > 0 : level === "errors" ? errorCount > 0 : false;
  const blocked = [
    gates?.status !== undefined && blocks(gates.status.failOn)
      ? `the ${contextSpan(gates.status.context)} status fails, so a branch rule that requires it blocks the merge`
      : "",
    blocks(gates?.ship, gates?.shipErrors ?? errors)
      ? "`ship` stops before it sends anything (`publish.check`)"
      : "",
  ].filter(Boolean);
  if (blocked.length > 0) return ` Blocked: ${blocked.join("; ")}.`;
  return errors > 0
    ? " Fix the errors before the release ships: `justshipped check --strict` fails on them."
    : " Nothing is blocked.";
}

/**
 * How a person with write access approves here, when the config allows it. With the revision
 * this comment shows, the command ends with its `rev=<short sha>`, and a ready command names every
 * piece, so it can be copied as it is.
 */
function approveLine(gates?: PreviewGates, revision?: string): string {
  const required = gates?.requireRevision === true;
  // A rehearsal knows no revision: with one required, the line still shows where it goes.
  const at =
    revision === undefined ? (required ? " rev=<sha>" : "") : ` rev=${shortRevision(revision)}`;
  const pieces = (gates?.pieces ?? []).filter((id) => COMMAND_PIECE.test(id));
  const every =
    revision !== undefined && pieces.length > 0 && pieces.length <= COMMAND_PIECES_MAX
      ? ` (every piece: \`/justshipped approve ${pieces.join(" ")}${at}\`)`
      : "";
  const ways = [
    gates?.approveComment ? `comment \`/justshipped approve <piece>...${at}\`${every}` : "",
    gates?.approveReview === "all" && !required
      ? `approve the pull request (every piece, or the pieces a \`/justshipped approve <piece>...${at}\` line in the review names)`
      : gates?.approveReview === "named" || gates?.approveReview === "all"
        ? `approve the pull request with a \`/justshipped approve <piece>...${at}\` line in the review`
        : "",
  ].filter(Boolean);
  if (ways.length === 0) return "";
  const held =
    revision === undefined
      ? required
        ? " The line has to name the bundle revision (`rev=<sha>`) the preview comment shows."
        : ""
      : ` \`${at.trim()}\` names the bundle revision shown here: an approval counts for this text only.`;
  return ` To approve pieces here, ${ways.join(", or ")}; it needs write access to the repository.${held}`;
}

function costLine(cost: PreviewCost | null | undefined): string {
  if (cost === null || cost === undefined) return "Estimated cost: none (no AI was used).";
  const tokens =
    cost.inputTokens === undefined || cost.outputTokens === undefined
      ? ""
      : ` (${cost.inputTokens} input and ${cost.outputTokens} output tokens)`;
  const label = cost.reported === true ? "Cost, as reported by the CLI" : "Estimated cost";
  return `${label}: $${cost.usd.toFixed(cost.usd < 1 ? 4 : 2)}${tokens}.`;
}

/** Multi-line bundle text, kept as Markdown but unable to break out of where it is placed. */
function block(value: string, max: number): string {
  // An open code fence would turn the rest of the comment, checklist included, into code.
  const cut =
    value.length > max
      ? `${closeFences(value.slice(0, max))}\n\n_Cut short. See the bundle branch._`
      : closeFences(value);
  return neutralise(cut).trim();
}

/** `value` with a closing fence added when it ends inside a fenced code block. */
function closeFences(value: string): string {
  let open: { char: string; length: number } | undefined;
  for (const line of value.split(/\r?\n/)) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence?.[1] === undefined) continue;
    const char = fence[1].charAt(0);
    const length = fence[1].length;
    if (open === undefined) {
      // A backtick fence's info string cannot hold a backtick, so that line is not a fence.
      if (char === "`" && fence[2]?.includes("`")) continue;
      open = { char, length };
    } else if (char === open.char && length >= open.length && fence[2]?.trim() === "") {
      open = undefined;
    }
  }
  return open === undefined ? value : `${value}\n${open.char.repeat(open.length)}`;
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

/**
 * Bundle or model text shown as plain words in a list line: `inline`, with Markdown's
 * emphasis, link and image marks escaped too, so it cannot become a link or styled text.
 */
function plain(value: string): string {
  return inline(value).replace(/[*_[\]()~#!]/g, "\\$&");
}

function neutralise(value: string): string {
  return (
    value
      .replace(/<!--/g, "&lt;!--")
      .replace(/-->/g, "--&gt;")
      // Raw HTML blocks that run to their closing tag would swallow the rest of the comment.
      .replace(/<(\/?)(details|summary|pre|script|style|textarea)/gi, "&lt;$1$2")
      // A zero-width space keeps `@name` from notifying anyone.
      .replace(/@(?=[A-Za-z0-9])/g, "@\u200B")
  );
}
