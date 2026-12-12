// SPDX-License-Identifier: Apache-2.0
// A file a person edited is kept as they left it, so it does not follow the release. This
// panel lists what the open file does not mention, and what it may still mention although the
// release no longer lists it. Titles are collected text: everything here is rendered as text.
import { useEffect, useId, useState } from "react";
import { type EditedFile, getEditedFiles } from "../api.js";

/**
 * How the open file differs from the release's items, read again whenever `refresh` changes
 * (a save, a reset or a rewrite). Undefined when the file is not behind, or cannot be read.
 */
export function useEditedFile(version: string, path: string, enabled: boolean, refresh: unknown) {
  // Kept with the file it was read for, so another file's list is never shown while this
  // file's is being read.
  const [loaded, setLoaded] = useState<{
    version: string;
    path: string;
    gap: EditedFile | undefined;
  }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `refresh` is a refresh signal only.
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
        setLoaded({ version, path, gap });
      })
      .catch(() => {
        // The list is a help: without it the screen shows none, never an old one.
        if (current) setLoaded(undefined);
      });
    return () => {
      current = false;
    };
  }, [version, path, enabled, refresh]);
  return enabled && loaded?.version === version && loaded.path === path ? loaded.gap : undefined;
}

export function MissingItems({ gap }: { gap: EditedFile | undefined }) {
  const headingId = useId();
  const missingId = useId();
  const goneId = useId();
  if (gap === undefined) return null;
  const gone = gap.gone.length + gap.withheld;
  if (gap.missing.length === 0 && gone === 0) return null;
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
        <p className="muted small">
          Bring the text up to date yourself, or reset it to have it written again.
        </p>
      </div>
    </section>
  );
}
