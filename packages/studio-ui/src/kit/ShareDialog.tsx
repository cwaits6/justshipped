// SPDX-License-Identifier: Apache-2.0
// Share: each configured place makes its own plan, and gets the release only when the person
// says so. Each place says what sharing does there; only places that make drafts or copies are
// picked to start with, so nothing people can see changes without a deliberate choice.
import { useEffect, useId, useRef, useState } from "react";
import { getConfig, getPlan, type PublishResult, publish, push, type TargetPlan } from "../api.js";
import { type Announce, errorMessage, httpUrl } from "../util.js";

const PLACE_NAMES: Record<string, string> = {
  "github-release": "GitHub Release",
  "gitlab-release": "GitLab Release",
  "gitea-release": "Gitea Release",
  "forgejo-release": "Forgejo Release",
  "pull-request": "Pull request",
  typefully: "Typefully",
  buffer: "Buffer",
  webhook: "Webhook",
  folder: "Folder",
  zip: "Zip file",
};

/** What sharing does at a place, and whether it changes what people can already see. */
interface Effect {
  text: string;
  live: boolean;
}

const SCHEDULERS = new Set(["typefully", "buffer"]);
const RELEASES = new Set(["github-release", "gitlab-release", "gitea-release", "forgejo-release"]);

export function effectOf(plugin: string): Effect {
  if (SCHEDULERS.has(plugin)) {
    return { text: "Saves the posts as drafts. You publish them there.", live: false };
  }
  if (RELEASES.has(plugin)) {
    return {
      text: "Updates the Release's notes and zip. Live at once if the Release is already published.",
      live: true,
    };
  }
  if (plugin === "folder" || plugin === "zip") {
    return { text: "Copies the files to a folder on this computer.", live: false };
  }
  if (plugin === "pull-request") {
    return { text: "Adds the notes to the pull request, where its readers see them.", live: true };
  }
  if (plugin === "webhook") {
    return { text: "Sends the notes to your web address, which may publish them.", live: true };
  }
  return { text: "Sends the release there. Check what that place does with it.", live: true };
}

interface Place {
  id: string;
  name: string;
  effect: Effect;
}

/**
 * Publishes running now, by version and place, kept outside the dialog: closing and opening it
 * again never starts a second publish to a place that is still being published.
 */
const running = new Set<string>();
const runKey = (version: string, id: string) => `${version}\u0000${id}`;

export function isSharing(version: string): boolean {
  return [...running].some((key) => key.startsWith(`${version}\u0000`));
}

function humanize(name: string): string {
  const words = name.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The plugin's own name, with the person's id in front when they gave one. */
function placeName(plugin: string, id: string): string {
  const base = PLACE_NAMES[plugin] ?? humanize(plugin);
  return id === plugin ? base : `${humanize(id)} (${base})`;
}

interface Props {
  version: string;
  title: string;
  onClose: () => void;
  onShared: () => void;
  /** Told when a share starts and ends, so the dialog stays open while one runs. */
  onBusy?: (busy: boolean) => void;
  /** A roundup has no release branch to push to, and some places cannot take one. */
  roundup?: boolean;
  announce: Announce;
}

export function ShareDialog({
  version,
  title,
  onClose,
  onShared,
  onBusy,
  roundup = false,
  announce,
}: Props) {
  const [places, setPlaces] = useState<Place[]>();
  const [loadError, setLoadError] = useState<string>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusyState] = useState(() => isSharing(version));
  const setBusy = (next: boolean) => {
    setBusyState(next);
    onBusy?.(next);
  };
  const [results, setResults] = useState<Record<string, PublishResult | ShareFailure>>({});
  // Places that said they cannot take this kit: never picked.
  const [unavailable, setUnavailable] = useState<ReadonlySet<string>>(new Set());
  const [commit, setCommit] = useState<string>();
  const [pushWarnings, setPushWarnings] = useState<string[]>([]);
  const heading = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    getConfig()
      .then((config) => {
        if (!current) return;
        const loaded = config.targets.map((target) => {
          const id = target.id ?? target.plugin;
          return { id, name: placeName(target.plugin, id), effect: effectOf(target.plugin) };
        });
        setPlaces(loaded);
        // Places that change what people already see are picked only on purpose.
        setChosen(new Set(loaded.filter((place) => !place.effect.live).map((place) => place.id)));
      })
      .catch((error: unknown) => {
        if (current) setLoadError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, []);

  useEffect(() => {
    box.current?.querySelector<HTMLElement>("h2")?.focus();
  }, []);

  // A button pressed to share or push is disabled while it runs, and a disabled button can drop
  // the focus to the page. When the run ends, focus comes back into the dialog, so Escape and
  // the keyboard keep working in it.
  useEffect(() => {
    if (busy) return;
    const inside = box.current?.contains(document.activeElement) ?? false;
    if (!inside) box.current?.querySelector<HTMLElement>("h2")?.focus();
  }, [busy]);

  async function share() {
    if (isSharing(version)) return;
    const picked = (places ?? []).filter(
      (place) => chosen.has(place.id) && !unavailable.has(place.id),
    );
    for (const place of picked) running.add(runKey(version, place.id));
    setBusy(true);
    let done = 0;
    try {
      for (const place of picked) {
        try {
          const result = await publish(version, place.id);
          setResults((current) => ({ ...current, [place.id]: result }));
          done++;
        } catch (error) {
          const failure: ShareFailure = {
            error: errorMessage(error),
            warnings: warningsOf(error),
          };
          setResults((current) => ({ ...current, [place.id]: failure }));
        } finally {
          running.delete(runKey(version, place.id));
        }
      }
    } finally {
      for (const place of picked) running.delete(runKey(version, place.id));
      setBusy(false);
    }
    if (done > 0) onShared();
    announce(
      done === 0
        ? "Nothing was shared."
        : `Shared to ${done} ${done === 1 ? "place" : "places"}. Open each one to publish it there.`,
    );
  }

  async function pushEdits() {
    setBusy(true);
    try {
      const result = await push(version);
      setCommit(result.commit);
      const warnings = result.warnings ?? [];
      setPushWarnings(warnings);
      announce(["Saved your edits to the release branch.", ...warnings].join(" "));
    } catch (error) {
      announce(`Could not push: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  const count =
    places?.filter((place) => chosen.has(place.id) && !unavailable.has(place.id)).length ?? 0;

  return (
    <div
      ref={box}
      className="pop"
      role="dialog"
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <h2 id={heading} tabIndex={-1}>
        Share {title}
      </h2>
      <p className="muted">Each place says what sharing does there. Pick the ones you want.</p>
      {loadError && <p className="error">Could not load your places to share: {loadError}</p>}
      {!places && !loadError && <p className="muted">Loading…</p>}
      {places?.length === 0 && (
        <p className="muted">
          No places to share to yet. Add one under Settings, or download the zip.
        </p>
      )}
      {places && places.length > 0 && (
        <ul className="dests">
          {places.map((place) => (
            <PlaceRow
              key={place.id}
              version={version}
              place={place}
              checked={chosen.has(place.id) && !unavailable.has(place.id)}
              disabled={busy}
              result={results[place.id]}
              onUnavailable={() => setUnavailable((current) => new Set([...current, place.id]))}
              onToggle={(on) =>
                setChosen((current) => {
                  const next = new Set(current);
                  if (on) next.add(place.id);
                  else next.delete(place.id);
                  return next;
                })
              }
            />
          ))}
        </ul>
      )}
      <div className="pop-row">
        <small className="muted" aria-live="polite">
          {busy
            ? "Sharing… keep this open until it is done."
            : "Social posts are only ever drafts. Places marked Live change what people see."}
        </small>
        <button
          type="button"
          className="primary"
          disabled={busy || count === 0}
          onClick={() => void share()}
        >
          {count === 0 ? "Pick a place" : `Share to ${count} ${count === 1 ? "place" : "places"}`}
        </button>
      </div>
      {!roundup && (
        <div className="pop-push">
          <div>
            <b>Push your edits</b>
            <span className="muted">
              Save them to the release branch, so the release PR has them.
            </span>
            {commit && (
              <span>
                Pushed commit <code>{commit}</code>.
              </span>
            )}
            {pushWarnings.map((warning) => (
              <span key={warning} className="warning">
                {warning}
              </span>
            ))}
          </div>
          <button type="button" className="sm" disabled={busy} onClick={() => void pushEdits()}>
            Push to release
          </button>
        </div>
      )}
      <button type="button" className="ghost sm pop-close" disabled={busy} onClick={onClose}>
        Close
      </button>
    </div>
  );
}

/** A place that could not be shared to: why, and the notes it gave (a docs page left out). */
interface ShareFailure {
  error: string;
  warnings: string[];
}

/** The plain-text notes an API error carries (`ApiError.warnings`), or none. */
function warningsOf(error: unknown): string[] {
  const list = (error as { warnings?: unknown } | null)?.warnings;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

interface RowProps {
  version: string;
  place: Place;
  checked: boolean;
  disabled: boolean;
  result: PublishResult | ShareFailure | undefined;
  onToggle: (on: boolean) => void;
  /** Told when the place says it cannot take this kit. */
  onUnavailable: () => void;
}

function PlaceRow({
  version,
  place,
  checked,
  disabled,
  result,
  onToggle,
  onUnavailable,
}: RowProps) {
  const [plan, setPlan] = useState<TargetPlan>();
  const [planError, setPlanError] = useState<string>();
  const id = useId();
  const unavailableRef = useRef(onUnavailable);
  unavailableRef.current = onUnavailable;

  useEffect(() => {
    let current = true;
    getPlan(version, place.id)
      .then((loaded) => {
        if (!current) return;
        setPlan(loaded);
        if (loaded.unavailable !== undefined) unavailableRef.current();
      })
      .catch((error: unknown) => {
        if (current) setPlanError(errorMessage(error));
      });
    return () => {
      current = false;
    };
  }, [version, place.id]);

  return (
    <li className="dest">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled || plan?.unavailable !== undefined}
        onChange={(event) => onToggle(event.target.checked)}
        aria-describedby={`${id}-effect ${id}-plan`}
      />
      <div>
        <label htmlFor={id}>
          <b>{place.name}</b>
          {plan?.unavailable !== undefined ? (
            <span className="chip">Not available</span>
          ) : (
            place.effect.live && <span className="chip look live">Live</span>
          )}
        </label>
        <p id={`${id}-effect`} className="effect">
          {plan?.unavailable ?? place.effect.text}
        </p>
        <div id={`${id}-plan`} className="muted">
          {planError && <span className="error">Could not check this place: {planError}</span>}
          {!plan && !planError && "Checking…"}
          {plan && plan.unavailable === undefined && (
            <>
              <span>{plan.summary}</span>
              {plan.actions.length > 0 && (
                <ul className="dest-actions">
                  {plan.actions.map((action) => (
                    <li key={action}>{action}</li>
                  ))}
                </ul>
              )}
            </>
          )}
        </div>
        {result !== undefined && "error" in result && (
          <p className="error">Could not share: {result.error}</p>
        )}
        {result !== undefined && !("error" in result) && (
          <ul className="dest-links" aria-label={`Links from ${place.name}`}>
            {result.links.map((link) => {
              const url = httpUrl(link.url);
              return (
                <li key={`${link.label} ${link.url}`}>
                  {url ? (
                    <a href={url} target="_blank" rel="noreferrer noopener">
                      {link.label}
                    </a>
                  ) : (
                    `${link.label}: ${link.url}`
                  )}
                </li>
              );
            })}
            {result.links.length === 0 && <li>Done.</li>}
          </ul>
        )}
        {result !== undefined &&
          (result.warnings ?? []).map((warning) => (
            // Shown as text, never as markup.
            <p key={warning} className="warning">
              {warning}
            </p>
          ))}
      </div>
    </li>
  );
}
