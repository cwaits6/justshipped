// SPDX-License-Identifier: Apache-2.0
// **New release**: the first run of a release, started here instead of a terminal. The version
// and range the tool detects are filled in and can be changed. With a model set up, the page can
// estimate the cost first, and it always asks before the run starts.
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import {
  ApiError,
  estimateNewRelease,
  type NewReleaseDraft,
  type NewReleaseEstimate,
  type NewReleaseRequest,
  newReleaseDraft,
  newReleaseStatus,
  startNewRelease,
} from "./api.js";
import { type Announce, errorMessage } from "./util.js";

/** How often the page asks how the run is going. */
const POLL_MS = 1000;

const VERSION = /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/^~+-]{0,199}$/;

function money(usd: number): string {
  return usd < 0.01 ? "under $0.01" : `$${usd.toFixed(2)}`;
}

export function costText(cost: NewReleaseEstimate["cost"]): string {
  if (cost === null) return "The cost is not known: a model it would call has no known price.";
  return cost.high < 0.01
    ? "About under $0.01."
    : `About ${money(cost.low)} to ${money(cost.high)}.`;
}

interface Props {
  announce: Announce;
  /** Called with the version made, once its bundle is written, while the page is open. */
  onMade: (version: string) => void;
  /** Called when a release is made after the page was left: the list changed, nothing opens. */
  onMadeElsewhere?: (version: string) => void;
}

export function NewRelease({ announce, onMade, onMadeElsewhere }: Props) {
  const [draft, setDraft] = useState<NewReleaseDraft>();
  const [loadError, setLoadError] = useState<string>();
  const [version, setVersion] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [estimate, setEstimate] = useState<NewReleaseEstimate>();
  const [estimating, setEstimating] = useState(false);
  const [running, setRunning] = useState(false);
  const [stage, setStage] = useState<string>();
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const id = useId();
  const live = useRef(true);
  // Counts edits to the version and range, so an estimate asked for before one is dropped.
  const revision = useRef(0);

  useEffect(() => {
    live.current = true;
    newReleaseDraft()
      .then((loaded) => {
        if (!live.current) return;
        setDraft(loaded);
        setVersion(loaded.detected?.version ?? "");
        setFrom(loaded.detected?.from ?? "");
        setTo(loaded.detected?.to ?? "");
      })
      .catch((caught: unknown) => {
        if (live.current) setLoadError(errorMessage(caught));
      });
    return () => {
      live.current = false;
    };
  }, []);

  // While the run goes, its stage is read every second.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      newReleaseStatus()
        .then((status) => {
          if (live.current && status.running) setStage(status.stage);
        })
        .catch(() => {});
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running]);

  function request(): NewReleaseRequest | undefined {
    const errors: Record<string, string> = {};
    const trimmed = { version: version.trim(), from: from.trim(), to: to.trim() };
    if (trimmed.version !== "" && !VERSION.test(trimmed.version)) {
      errors.version = "Give a version such as 1.4.0 or 2.0.0-beta.1.";
    }
    for (const key of ["from", "to"] as const) {
      const ref = trimmed[key];
      if (ref !== "" && (!REF.test(ref) || ref.includes(".."))) {
        errors[key] = "Give a tag, a branch or a commit, such as v1.3.0.";
      }
    }
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) return undefined;
    return {
      ...(trimmed.version === "" ? {} : { version: trimmed.version }),
      ...(trimmed.from === "" ? {} : { from: trimmed.from }),
      ...(trimmed.to === "" ? {} : { to: trimmed.to }),
    };
  }

  // A change to the version or range makes an earlier estimate stale.
  const edit = (set: (value: string) => void) => (value: string) => {
    set(value);
    revision.current += 1;
    setEstimate(undefined);
    setError(undefined);
  };

  async function runEstimate() {
    const asked = request();
    if (asked === undefined || estimating) return;
    const asOf = revision.current;
    setEstimating(true);
    setError(undefined);
    try {
      const made = await estimateNewRelease(asked);
      if (!live.current || revision.current !== asOf) return;
      setEstimate(made);
      announce(costText(made.cost));
    } catch (caught) {
      if (live.current && revision.current === asOf) setError(errorMessage(caught));
    } finally {
      if (live.current) setEstimating(false);
    }
  }

  async function run(event: FormEvent) {
    event.preventDefault();
    const asked = request();
    if (asked === undefined || running) return;
    setRunning(true);
    setStage(undefined);
    setError(undefined);
    try {
      const made = await startNewRelease(asked);
      if (!live.current) {
        onMadeElsewhere?.(made.version);
        return;
      }
      announce(`Made the release ${made.version}.`);
      onMade(made.version);
    } catch (caught) {
      if (!live.current) return;
      setError(errorMessage(caught));
      announce("The release was not made.");
      // A model set up since the page loaded: the server asks for the estimate first. The page
      // offers it at once, then reads the set-up again; the fields keep what was typed.
      if (caught instanceof ApiError && caught.issues.some((issue) => issue.path === "estimate")) {
        setEstimate(undefined);
        setDraft((current) => current && { ...current, model: true, estimate: "always" });
        void newReleaseDraft()
          .then((loaded) => {
            if (live.current) setDraft(loaded);
          })
          .catch(() => {});
      }
    } finally {
      if (live.current) setRunning(false);
    }
  }

  if (draft === undefined) {
    return (
      <div className="page new-release">
        <h1>New release</h1>
        {loadError ? (
          <p className="error">Could not look for the next release: {loadError}</p>
        ) : (
          <p className="muted">Looking for the next release…</p>
        )}
      </div>
    );
  }

  const offersEstimate = draft.model && draft.estimate === "always";
  const field = (
    key: "version" | "from" | "to",
    label: string,
    value: string,
    set: (value: string) => void,
    hint: string,
  ) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <input
        id={`${id}-${key}`}
        value={value}
        disabled={running}
        spellCheck={false}
        aria-invalid={fieldErrors[key] ? true : undefined}
        aria-describedby={`${id}-${key}-hint${fieldErrors[key] ? ` ${id}-${key}-error` : ""}`}
        onChange={(event) => edit(set)(event.target.value)}
      />
      <p id={`${id}-${key}-hint`} className="hint">
        {hint}
      </p>
      {fieldErrors[key] && (
        <p id={`${id}-${key}-error`} className="error">
          {fieldErrors[key]}
        </p>
      )}
    </div>
  );

  return (
    <form className="page new-release" noValidate onSubmit={(event) => void run(event)}>
      <h1>New release</h1>
      <p className="sub">
        Collect the release's changes and write its kit, as <code>justshipped generate</code> does.
        Nothing is shared until you share it.
      </p>
      {draft.problem && <p className="warning">{draft.problem}</p>}
      {field(
        "version",
        "Version",
        version,
        setVersion,
        "Such as 1.4.0. Left empty, the tool works it out from your tags.",
      )}
      {field(
        "from",
        "From",
        from,
        setFrom,
        "The last release's tag. Left empty, the tool finds it.",
      )}
      {field("to", "To", to, setTo, "The tag, branch or commit this release ends at.")}

      {draft.model ? (
        offersEstimate ? (
          <div className="new-release-cost">
            <p className="hint">
              This release is written with your AI model, which may cost money. To see about how
              much first, the studio asks the model to sort and group the changes, as a dry run
              does.
            </p>
            {estimate ? (
              <p role="status">{costText(estimate.cost)}</p>
            ) : (
              <p>
                <button
                  type="button"
                  className="btn"
                  disabled={estimating || running}
                  onClick={() => void runEstimate()}
                >
                  {estimating ? "Estimating…" : "Estimate cost"}
                </button>
              </p>
            )}
          </div>
        ) : (
          <p className="hint">This release is written with your AI model, which may cost money.</p>
        )
      ) : (
        <p className="hint">
          No AI model is set up, so the release is written by rules at no AI cost.
        </p>
      )}

      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {running && (
        <p role="status" className="muted">
          {stage ?? "Starting…"}
        </p>
      )}
      {/* With an estimate on offer, the cost is shown before the run can start. */}
      {(!offersEstimate || estimate !== undefined) && (
        <p>
          <button type="submit" className="primary" disabled={running || estimating}>
            {running
              ? "Making the release…"
              : estimate?.cost
                ? `Generate (${costText(estimate.cost)
                    .replace(/^About /, "about ")
                    .replace(/\.$/, "")})`
                : "Generate"}
          </button>
        </p>
      )}
    </form>
  );
}
