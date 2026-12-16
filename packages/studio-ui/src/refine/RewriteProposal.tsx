// SPDX-License-Identifier: Apache-2.0
// A rewrite before it is kept: the old and the new text side by side. Both are bundle or model
// text, so they are shown as plain text only.
import { useState } from "react";
import { ApiError, discardRewrite, keepRewrite, type Proposal } from "../api.js";
import { type Announce, errorMessage } from "../util.js";

/** "Used 1,234 tokens.", or nothing when the model reported none. */
export function tokensLine(tokens: number | undefined): string | undefined {
  if (tokens === undefined || tokens <= 0) return undefined;
  return `Used ${tokens.toLocaleString("en")} ${tokens === 1 ? "token" : "tokens"}.`;
}

interface Props {
  version: string;
  proposal: Proposal;
  /**
   * Told once the proposal is settled; `reload` when the file may have changed, `kept` only when
   * Keep wrote it.
   */
  onDone: (reload: boolean, kept: boolean) => Promise<void> | void;
  announce: Announce;
  /** True when the text may not be written now (out of date, or under review): Keep waits. */
  keepHeld?: boolean;
}

export function RewriteProposal({ version, proposal, onDone, announce, keepHeld = false }: Props) {
  const [busy, setBusy] = useState(false);
  const tokens = tokensLine(proposal.tokens);

  async function settle(keep: boolean) {
    setBusy(true);
    try {
      if (keep) await keepRewrite(version, proposal.id);
      else await discardRewrite(version, proposal.id).catch(() => {});
      announce(keep ? "Kept the rewrite." : "Discarded the rewrite. Nothing was changed.");
      await onDone(keep, keep);
    } catch (error) {
      announce(`Could not keep the rewrite: ${errorMessage(error)}`);
      // Refused (the text changed under it, or the rewrite is no longer held): show the text
      // as it is now. After a dropped connection or a server failure the proposal stays, so
      // Keep can be tried again without another model call.
      if (error instanceof ApiError && error.status >= 400 && error.status < 500) {
        await onDone(true, false);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="proposal" aria-label="Proposed rewrite">
      <div className="proposal-cols">
        <figure aria-label="Before">
          <figcaption>Before</figcaption>
          <pre className="proposal-text">{proposal.before}</pre>
        </figure>
        <figure aria-label="After">
          <figcaption>After</figcaption>
          <pre className="proposal-text">{proposal.after}</pre>
        </figure>
      </div>
      {tokens !== undefined && <p className="muted small">{tokens}</p>}
      <div className="actions">
        <button
          type="button"
          className="primary sm"
          disabled={busy || keepHeld}
          onClick={() => void settle(true)}
        >
          Keep
        </button>
        <button type="button" className="sm" disabled={busy} onClick={() => void settle(false)}>
          Discard
        </button>
      </div>
    </section>
  );
}
