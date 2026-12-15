// SPDX-License-Identifier: Apache-2.0
// A file a person edited is kept as they left it, so it does not follow the release. This
// panel lists what the open file does not mention, and what it may still mention although the
// release no longer lists it. Titles are collected text: everything here is rendered as text.
import { useCallback, useEffect, useId, useState } from "react";
import { type EditedFile, getEditedFiles } from "../api.js";

export interface EditedFileState {
  /** Undefined when the file is not behind, or the list is not read yet. */
  gap: EditedFile | undefined;
  /** True when the list could not be read, so nobody takes silence for "not behind". */
  failed: boolean;
  retry: () => void;
}

/**
 * How the open file differs from the release's items, read again whenever `refresh` changes
 * (a save, a reset or a rewrite).
 */
export function useEditedFile(
  version: string,
  path: string,
  enabled: boolean,
  refresh: unknown,
): EditedFileState {
  // Kept with the file it was read for, so another file's list is never shown while this
  // file's is being read.
  const [loaded, setLoaded] = useState<{
    version: string;
    path: string;
    gap: EditedFile | undefined;
    failed: boolean;
  }>();
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` and `attempt` are refresh signals only.
  useEffect(() => {
    if (!enabled) {
      setLoaded(undefined);
      return;
    }
    let current = true;
    Promise.resolve()
      .then(() => getEditedFiles(version))
      .then((result: { files: EditedFile[] } | undefined) => {
        if (!current) return;
        const key = path.toLowerCase();
        const gap = result?.files.find((entry) => entry.file.toLowerCase() === key);
        setLoaded({ version, path, gap, failed: false });
      })
      .catch(() => {
        // Never an old list, and never the reason: it may quote collected text.
        if (current) setLoaded({ version, path, gap: undefined, failed: true });
      });
    return () => {
      current = false;
    };
  }, [version, path, enabled, refresh, attempt]);
  const mine = enabled && loaded?.version === version && loaded.path === path ? loaded : undefined;
  return { gap: mine?.gap, failed: mine?.failed === true, retry };
}

export function MissingItems({ gap, failed, retry }: EditedFileState) {
  const headingId = useId();
  const missingId = useId();
  const goneId = useId();
  const renamedId = useId();
  if (failed) {
    return (
      <p className="error">
        Could not check whether this file is behind the release.{" "}
        <button type="button" onClick={retry}>
          Try again
        </button>
      </p>
    );
  }
  if (gap === undefined) return null;
  const gone = gap.gone.length + gap.withheld;
  const renamed = gap.renamed ?? [];
  if (gap.missing.length === 0 && gone === 0 && renamed.length === 0) return null;
  return (
    <section className="panel gaps" aria-labelledby={headingId}>
      <div className="panel-h">
        <h2 id={headingId}>Behind the release</h2>
      </div>
      <div className="panel-b">
        <p className="muted small">
          This file was edited by hand, so it is kept as it is when the release changes. Nothing
          stops you from sharing.
        </p>
        {gap.missing.length > 0 && (
          <>
            <h3 id={missingId}>Items in this release that this file does not mention</h3>
            <ul aria-labelledby={missingId}>
              {gap.missing.map((item) => (
                <li key={item.id}>{item.title}</li>
              ))}
            </ul>
          </>
        )}
        {gone > 0 && (
          <>
            <h3 id={goneId}>
              Items this file may still mention that the release no longer lists on their own
            </h3>
            <ul aria-labelledby={goneId}>
              {gap.gone.map((item) => (
                <li key={item.id}>{item.title}</li>
              ))}
              {gap.withheld > 0 && (
                <li className="muted">
                  {gap.withheld === 1
                    ? "1 item that is not named here"
                    : `${gap.withheld} items that are not named here`}
                </li>
              )}
            </ul>
          </>
        )}
        {renamed.length > 0 && (
          <>
            <h3 id={renamedId}>Items you renamed that this file still calls by the old name</h3>
            <ul aria-labelledby={renamedId}>
              {renamed.map((item) => (
                <li key={item.id}>
                  “{item.from}” is now “{item.to}”
                </li>
              ))}
            </ul>
          </>
        )}
        <p className="muted small">
          Bring the text up to date yourself, or reset it to have it written again.
        </p>
      </div>
    </section>
  );
}
