// SPDX-License-Identifier: Apache-2.0
// Settings → Image templates: the layouts the images are drawn with. A built-in look can be
// duplicated into the project as a template to change without code; templates written in
// code are listed and changed in their files.
import type { TemplateSpec } from "@justshipped/sdk";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { type ImagePreview, listTemplates, previewTemplate, type TemplatesStatus } from "../api.js";
import { routeHref } from "../routes.js";
import { errorMessage } from "../util.js";

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** A name not yet taken, from a starter's id. */
function freeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
}

/** Why a name cannot be used, in plain words; undefined when it can. */
export function nameProblem(name: string, taken: ReadonlySet<string>): string | undefined {
  if (!NAME.test(name)) return "Use lowercase letters, digits and dashes, such as launch-card.";
  if (taken.has(name)) return "A template already has this name.";
  return undefined;
}

export function TemplatesScreen() {
  const [status, setStatus] = useState<TemplatesStatus>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      setStatus(await listTemplates());
      setError(undefined);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  if (!status) {
    return (
      <div className="page templates">
        <h1>Image templates</h1>
        {error ? (
          <p className="error">
            Could not load the templates: {error}{" "}
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : (
          <p>Loading…</p>
        )}
      </div>
    );
  }

  const taken = new Set([
    ...status.builtIn,
    ...status.templates.flatMap((entry) =>
      entry.path.startsWith(`${status.folder}/`)
        ? [entry.path.slice(status.folder.length + 1).replace(/\.template\.json$/, "")]
        : [],
    ),
  ]);
  return (
    <div className="page templates">
      <p>
        <a className="back" href={routeHref({ view: "settings" })}>
          ← Settings
        </a>
      </p>
      <h1>Image templates</h1>
      <p className="sub">
        The layouts your images are drawn with. Change one here without code: it is saved in your
        project, in the <code>{status.folder}</code> folder, and drawn with your brand kit.
      </p>
      {!status.supported && (
        <p className="warning">
          The image renderer set up here cannot draw these templates, so they cannot be previewed or
          changed here.
        </p>
      )}

      <section aria-labelledby="templates-yours">
        <h2 id="templates-yours">Your templates</h2>
        {status.templates.length === 0 ? (
          <p className="empty">None yet. Duplicate a built-in look below to make one.</p>
        ) : (
          <ul className="template-list">
            {status.templates.map((entry) => (
              <li key={entry.path}>
                <div className="template-list-text">
                  <b>{entry.title ?? entry.path.split("/").pop()}</b>
                  <code className="small">{entry.path}</code>
                  {entry.kind === "code" && (
                    <span className="muted small">Written in code: change it in its file.</span>
                  )}
                  {entry.problem && <span className="warning small">{entry.problem}</span>}
                </div>
                <span className={`chip${entry.listed ? " ready" : ""}`}>
                  {entry.main ? "New images use it" : entry.listed ? "In use" : "Not in use yet"}
                </span>
                {entry.name !== undefined && status.supported && (
                  <a
                    className="btn sm"
                    href={routeHref({ view: "template", name: entry.name })}
                    aria-label={`Edit ${entry.title ?? entry.name}`}
                  >
                    Edit
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {status.supported && status.starters.length > 0 && (
        <section aria-labelledby="templates-starters">
          <h2 id="templates-starters">Start from a built-in look</h2>
          <p className="hint">
            Duplicate one to make your own copy. The built-in templates stay as they are.
          </p>
          <ul className="starter-grid">
            {status.starters.map((starter) => (
              <Starter key={starter.id} starter={starter} taken={taken} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Starter({ starter, taken }: { starter: TemplateSpec; taken: ReadonlySet<string> }) {
  const [thumb, setThumb] = useState<ImagePreview>();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState(() => freeName(`my-${starter.id}`, taken));
  const [problem, setProblem] = useState<string>();
  const id = useId();

  useEffect(() => {
    let current = true;
    previewTemplate({ spec: starter, width: 1080, height: 1080 })
      .then((preview) => {
        if (current) setThumb(preview);
      })
      .catch(() => {
        // The name and description still say what it is.
      });
    return () => {
      current = false;
    };
  }, [starter]);

  function duplicate(event: FormEvent) {
    event.preventDefault();
    const issue = nameProblem(name, taken);
    setProblem(issue);
    if (issue !== undefined) return;
    window.location.hash = routeHref({ view: "template", name, from: starter.id });
  }

  return (
    <li className="starter">
      <div className="starter-thumb">
        {thumb ? (
          <img src={thumb.src} alt={`The ${starter.name} look`} />
        ) : (
          <span aria-hidden="true" />
        )}
      </div>
      <b>{starter.name}</b>
      {naming ? (
        <form className="starter-name" onSubmit={duplicate} noValidate>
          <label htmlFor={`${id}-name`}>Name for your copy</label>
          <input
            id={`${id}-name`}
            value={name}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => setName(event.target.value.trim().toLowerCase())}
            // biome-ignore lint/a11y/noAutofocus: the field appears because the person asked for it
            autoFocus
          />
          {problem && (
            <p id={`${id}-problem`} className="error small">
              {problem}
            </p>
          )}
          <div className="starter-actions">
            <button type="submit" className="primary sm">
              Duplicate
            </button>
            <button type="button" className="ghost sm" onClick={() => setNaming(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" className="sm" onClick={() => setNaming(true)}>
          Duplicate {starter.name}
        </button>
      )}
    </li>
  );
}
