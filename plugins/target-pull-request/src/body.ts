// SPDX-License-Identifier: Apache-2.0
import { isListed } from "@justshipped/core";
import type { ReleaseBundle } from "@justshipped/sdk";

/** First line of the description, so a person can tell the tool wrote it. */
export const BODY_MARKER = "<!-- justshipped:pull-request -->";

/** GitHub rejects a description over 65,536 characters; this leaves room to spare. */
const BODY_MAX = 60_000;
const CHANGELOG_MAX = 30_000;
const TABLE_ROWS_MAX = 100;
const TITLE_MAX = 200;
const OMITTED = "_Left out to keep this description short. See the files in this pull request._";

/** One line naming the release, used as the commit message and the pull request title. */
export function releaseTitle(bundle: ReleaseBundle): string {
  const name = `${bundle.app} ${bundle.version}`.replace(/\s+/g, " ").trim();
  return `docs: release notes for ${name}`.slice(0, TITLE_MAX);
}

/**
 * The pull request description: the changelog and the classification table. The pull request
 * may be read by more people than the source repository, so the table lists only changes a
 * public page may list, and the rest only as one count. Bundle text is written from commit and
 * PR text, so it is untrusted: it cannot forge the marker, swallow the rest of the description,
 * or mention anyone.
 */
export function renderBody(bundle: ReleaseBundle, changelog: string | undefined): string {
  const head = [
    BODY_MARKER,
    `## Release notes: ${inline(bundle.app)} ${inline(bundle.version)}${bundle.prerelease ? " (pre-release)" : ""}`,
  ];
  const sections = [
    `### Changelog\n\n${changelog === undefined ? "_Not found in the bundle._" : block(changelog, CHANGELOG_MAX)}`,
  ];
  const listed = bundle.changes.filter(
    (change) => isListed(change) && !change.classification.embargoed,
  );
  const hidden = bundle.changes.length - listed.length;
  const notListed =
    hidden === 0
      ? ""
      : `\n\n${hidden} other ${hidden === 1 ? "change is" : "changes are"} not listed here.`;
  if (listed.length > 0) {
    const rows = listed.slice(0, TABLE_ROWS_MAX).map((change) => {
      const { importance, decidedBy } = change.classification;
      return `| ${importance} | ${decidedBy} | ${inline(change.title)} |`;
    });
    const rest = listed.length - rows.length;
    const more = rest > 0 ? `\n\nAnd ${rest} more changes.` : "";
    sections.push(
      `### Classification\n\n| Importance | Decided by | Title |\n| --- | --- | --- |\n${rows.join("\n")}${more}${notListed}`,
    );
  } else if (hidden > 0) {
    sections.push(notListed.trim());
  }
  const tail = "This is a draft. Review the files, then mark it ready.";
  const body = () => [...head, ...sections, tail].join("\n\n");
  for (let last = sections.length - 1; last >= 0 && body().length > BODY_MAX; last--) {
    sections[last] = OMITTED;
  }
  return `${body()}\n`;
}

/** Multi-line bundle text, kept as Markdown but unable to break out of where it is placed. */
function block(value: string, max: number): string {
  const cut =
    value.length > max
      ? `${closeFences(value.slice(0, max))}\n\n_Cut short. See the files in this pull request._`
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

/** Bundle text for a table cell or a heading: one line, no markup. */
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
      // Raw HTML blocks that run to their closing tag would swallow the rest of the description.
      .replace(/<(\/?)(details|summary|pre|script|style|textarea)/gi, "&lt;$1$2")
      // A zero-width space keeps `@name` from notifying anyone.
      .replace(/@(?=[A-Za-z0-9])/g, "@​")
      // GitLab runs a line that starts with `/` as a quick action (`/ready`, `/merge`, `/assign`)
      // when a description is created or edited; a zero-width space keeps it plain text.
      .replace(/^([ \t>]*)\//gm, "$1\u200b/")
  );
}
