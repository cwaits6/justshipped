// SPDX-License-Identifier: Apache-2.0
// The sentences of a piece no change backs, underlined in their line, each with its reason
// shown on hover and on keyboard focus. Everything here is rendered as text.
import { type ReactNode, useId } from "react";
import type { Flag } from "../kit/claims.js";

interface Props {
  /** The saved text the flags were placed in. */
  text: string;
  flags: readonly Flag[];
  /** True while the text being edited differs from the saved text. */
  dirty: boolean;
}

interface FlaggedLine {
  /** Offsets of the line's words, outer space left out. */
  start: number;
  end: number;
  flags: Flag[];
}

/** The lines that hold a flag, each with the flags inside it. */
function flaggedLines(text: string, flags: readonly Flag[]): FlaggedLine[] {
  const lines: FlaggedLine[] = [];
  let start = 0;
  for (const line of text.split("\n")) {
    const end = start + line.length;
    const inside = flags.filter((flag) => flag.start >= start && flag.end <= end);
    if (inside.length > 0) {
      const lead = line.length - line.trimStart().length;
      lines.push({ start: start + lead, end: start + line.trimEnd().length, flags: inside });
    }
    start = end + 1;
  }
  return lines;
}

export function FlaggedSentences({ text, flags, dirty }: Props) {
  const headingId = useId();
  const tipId = useId();
  if (flags.length === 0) return null;
  const lines = flaggedLines(text, flags);

  function segments(line: FlaggedLine): ReactNode[] {
    const parts: ReactNode[] = [];
    let cursor = line.start;
    const { end } = line;
    for (const flag of line.flags) {
      if (flag.start > cursor) parts.push(text.slice(cursor, flag.start));
      const id = `${tipId}-${flag.start}`;
      parts.push(
        <span key={id} className="claim-wrap">
          {/* biome-ignore lint/a11y/noNoninteractiveTabindex: focus shows the reason to keyboard users */}
          <span className="claim" tabIndex={0} aria-describedby={id}>
            {text.slice(flag.start, flag.end)}
          </span>
          <span role="tooltip" id={id} className="claim-tip">
            {flag.reason === "" ? "No change in this release backs this sentence." : flag.reason}
          </span>
        </span>,
      );
      cursor = flag.end;
    }
    if (end > cursor) parts.push(text.slice(cursor, end));
    return parts;
  }

  return (
    <section className="panel claims" aria-labelledby={headingId}>
      <div className="panel-h">
        <h2 id={headingId}>Sentences to check</h2>
      </div>
      <div className="panel-b">
        <p className="muted small">
          {flags.length === 1
            ? "This sentence is not backed by any change in the release."
            : `These ${flags.length} sentences are not backed by any change in the release.`}{" "}
          Point at one or move to it with Tab to see why. Nothing stops you from sharing.
        </p>
        <ul className="claim-lines">
          {lines.map((line) => (
            <li key={line.start}>{segments(line)}</li>
          ))}
        </ul>
        {dirty && (
          <p className="muted small">Checked against the saved text. Save to check again.</p>
        )}
      </div>
    </section>
  );
}
