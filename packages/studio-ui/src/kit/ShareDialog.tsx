// SPDX-License-Identifier: Apache-2.0
// Share: each configured place makes its own plan, and gets the release only when the person
// says so. Scheduler places make drafts; nothing is posted live from here.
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

interface Place {
  id: string;
  name: string;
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
  announce: Announce;
}

export function ShareDialog({ version, title, onClose, onShared, announce }: Props) {
  const [places, setPlaces] = useState<Place[]>();
  const [loadError, setLoadError] = useState<string>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, PublishResult | string>>({});
  const [commit, setCommit] = useState<string>();
  const heading = useId();
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    getConfig()
      .then((config) => {
        if (!current) return;
        const loaded = config.targets.map((target) => {
          const id = target.id ?? target.plugin;
          return { id, name: placeName(target.plugin, id) };
        });
        setPlaces(loaded);
        setChosen(new Set(loaded.map((place) => place.id)));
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

  async function share() {
    setBusy(true);
    let done = 0;
    for (const place of places ?? []) {
      if (!chosen.has(place.id)) continue;
      try {
        const result = await publish(version, place.id);
        setResults((current) => ({ ...current, [place.id]: result }));
        done++;
      } catch (error) {
        setResults((current) => ({ ...current, [place.id]: errorMessage(error) }));
      }
    }
    setBusy(false);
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
      announce("Saved your edits to the release branch.");
    } catch (error) {
      announce(`Could not push: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  const count = places?.filter((place) => chosen.has(place.id)).length ?? 0;

  return (
    <div
      ref={box}
      className="pop"
      role="dialog"
      aria-labelledby={heading}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <h2 id={heading} tabIndex={-1}>
        Share {title}
      </h2>
      <p className="muted">
        Each place gets a draft or a copy. You publish it there, when you're ready.
      </p>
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
              checked={chosen.has(place.id)}
              result={results[place.id]}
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
        <small className="muted">Nothing is posted live from here.</small>
        <button
          type="button"
          className="primary"
          disabled={busy || count === 0}
          onClick={() => void share()}
        >
          {count === 0 ? "Pick a place" : `Share to ${count} ${count === 1 ? "place" : "places"}`}
        </button>
      </div>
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
        </div>
        <button type="button" className="sm" disabled={busy} onClick={() => void pushEdits()}>
          Push to release
        </button>
      </div>
      <button type="button" className="ghost sm pop-close" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

interface RowProps {
  version: string;
  place: Place;
  checked: boolean;
  result: PublishResult | string | undefined;
  onToggle: (on: boolean) => void;
}

function PlaceRow({ version, place, checked, result, onToggle }: RowProps) {
  const [plan, setPlan] = useState<TargetPlan>();
  const [planError, setPlanError] = useState<string>();
  const id = useId();

  useEffect(() => {
    let current = true;
    getPlan(version, place.id)
      .then((loaded) => {
        if (current) setPlan(loaded);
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
        onChange={(event) => onToggle(event.target.checked)}
        aria-describedby={`${id}-plan`}
      />
      <div>
        <label htmlFor={id}>
          <b>{place.name}</b>
        </label>
        <div id={`${id}-plan`} className="muted">
          {planError && <span className="error">Could not check this place: {planError}</span>}
          {!plan && !planError && "Checking…"}
          {plan && (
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
        {typeof result === "string" && <p className="error">Could not share: {result}</p>}
        {result !== undefined && typeof result !== "string" && (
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
      </div>
    </li>
  );
}
