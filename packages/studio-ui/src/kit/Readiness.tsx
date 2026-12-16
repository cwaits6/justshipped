// SPDX-License-Identifier: Apache-2.0
// "Is it ready?": what is missing from the launch, the same list `justshipped check` prints
// and the preview comment shows. A check only: nothing here changes the release.
import { useEffect, useState } from "react";
import { type Finding, getReadiness } from "../api.js";
import { AlertIcon, CheckIcon } from "../icons.js";

/**
 * Loads the findings for a release, again whenever `files` changes (an edit can fix one).
 * Undefined until they are read, or when they could not be.
 */
export function useReadiness(version: string, enabled: boolean, files: unknown) {
  const [findings, setFindings] = useState<Finding[]>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: `files` is a refresh signal only.
  useEffect(() => {
    if (!enabled) {
      setFindings(undefined);
      return;
    }
    let current = true;
    Promise.resolve()
      .then(() => getReadiness(version))
      .then((loaded: { findings: Finding[] } | undefined) => {
        if (current) setFindings(loaded?.findings);
      })
      .catch(() => {
        // The list is a help: without it the kit shows none, never an old one.
        if (current) setFindings(undefined);
      });
    return () => {
      current = false;
    };
  }, [version, enabled, files]);
  return findings;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The list. With `onRetry`, the finding for files written by rules offers to ask the model
 * again for those files only; the rest of the kit stays as it is.
 */
export function ReadinessList({
  findings,
  onRetry,
}: {
  findings: readonly Finding[];
  onRetry?: (() => Promise<void>) | undefined;
}) {
  const [retrying, setRetrying] = useState(false);
  const [retryNote, setRetryNote] = useState<string>();
  const retry = async () => {
    if (onRetry === undefined) return;
    setRetrying(true);
    setRetryNote(undefined);
    try {
      await onRetry();
      setRetryNote("Asked the model again for the files the rules wrote.");
    } catch (error) {
      setRetryNote(
        `Could not try again: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      setRetrying(false);
    }
  };
  const errors = findings.filter((finding) => finding.severity === "error").length;
  const warnings = findings.length - errors;
  return (
    <section className="readiness" aria-labelledby="readiness-h">
      <h2 id="readiness-h">Is it ready?</h2>
      {findings.length === 0 ? (
        <p className="safe">
          <CheckIcon />
          Nothing is missing from this launch.
        </p>
      ) : (
        <>
          <p className="sub">
            {[
              errors > 0 ? plural(errors, "thing to fix", "things to fix") : "",
              warnings > 0 ? plural(warnings, "thing to look at", "things to look at") : "",
            ]
              .filter(Boolean)
              .join(" and ")}
            . Nothing is fixed for you.
          </p>
          <ul aria-label="What is missing">
            {findings.map((finding, index) => (
              <li
                // Ids repeat (one per file or item); the order is fixed.
                // biome-ignore lint/suspicious/noArrayIndexKey: the list is read whole each time.
                key={`${finding.id}-${index}`}
                className={`finding ${finding.severity}`}
                data-finding={finding.id}
              >
                <AlertIcon />
                <span>
                  <b>{finding.severity === "error" ? "Fix" : "Look"}:</b> {finding.message}{" "}
                  <span className="where">Where: {finding.where}</span>
                  {finding.id === "written-without-model" && onRetry !== undefined && (
                    <>
                      {" "}
                      <button type="button" disabled={retrying} onClick={() => void retry()}>
                        {retrying ? "Trying the model again..." : "Try the model again"}
                      </button>
                      {retryNote !== undefined && (
                        <span className="sub" role="status">
                          {" "}
                          {retryNote}
                        </span>
                      )}
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
