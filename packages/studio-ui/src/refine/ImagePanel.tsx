// SPDX-License-Identifier: Apache-2.0
// The words on an image. They live in the small file beside it, which records how the image
// was drawn; saving them and drawing the image again needs no AI.
import { useEffect, useId, useState } from "react";
import { putFile, render } from "../api.js";
import { sidecarOf } from "../kit/pieces.js";
import { type Announce, errorMessage } from "../util.js";

const LABELS: Record<string, string> = {
  title: "Headline",
  headline: "Headline",
  summary: "Supporting line",
  subtitle: "Supporting line",
  version: "Version",
  app: "App name",
  cta: "Call to action",
};

function label(key: string): string {
  const known = LABELS[key.toLowerCase()];
  if (known) return known;
  const words = key
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface Details {
  raw: Record<string, unknown>;
  fields: Record<string, string>;
}

/** The image's details, or undefined when the file is missing or not as expected. */
export function readDetails(text: string | undefined): Details | undefined {
  if (text === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
    const { fields } = raw as { fields?: unknown };
    if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return undefined;
    const strings = Object.entries(fields).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    return { raw: raw as Record<string, unknown>, fields: Object.fromEntries(strings) };
  } catch {
    return undefined;
  }
}

function sameFields(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => a[key] === b[key]);
}

interface Props {
  version: string;
  image: string;
  sidecar: string | undefined;
  stale: boolean;
  onChanged: () => Promise<void> | void;
  /** Called after the image was drawn again, so its preview loads the new file. */
  onRendered: () => void;
  announce: Announce;
}

export function ImagePanel({
  version,
  image,
  sidecar,
  stale,
  onChanged,
  onRendered,
  announce,
}: Props) {
  const details = readDetails(sidecar);
  const [fields, setFields] = useState(details?.fields ?? {});
  // The saved words the form started from; new saved words replace the form's only when it
  // holds no newer typing.
  const [base, setBase] = useState(sidecar);
  useEffect(() => {
    if (sidecar === base) return;
    const before = readDetails(base)?.fields ?? {};
    const after = readDetails(sidecar)?.fields ?? {};
    setFields((current) => (sameFields(current, before) ? after : current));
    setBase(sidecar);
  }, [sidecar, base]);
  const [busy, setBusy] = useState(false);
  const heading = useId();
  const baseId = useId();
  const dirty =
    details !== undefined &&
    Object.entries(fields).some(([key, value]) => details.fields[key] !== value);

  async function update() {
    if (!details) return;
    setBusy(true);
    try {
      const next = { ...details.raw, fields: { ...(details.raw.fields as object), ...fields } };
      await putFile(version, sidecarOf(image), `${JSON.stringify(next, null, 2)}\n`);
      await render(version);
      onRendered();
      announce("Updated the image.");
      await onChanged();
    } catch (error) {
      announce(`Could not update the image: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby={heading}>
      <div className="panel-h">
        <h2 id={heading}>Edit this image</h2>
      </div>
      <div className="panel-b">
        {details === undefined ? (
          <p className="muted">This image has no words that can be changed here.</p>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void update();
            }}
          >
            {Object.entries(fields).map(([key, value]) => {
              const id = `${baseId}-${key}`;
              const long = (details.fields[key] ?? value).length > 60;
              return (
                <div className="field" key={key}>
                  <label htmlFor={id}>{label(key)}</label>
                  {long ? (
                    <textarea
                      id={id}
                      rows={3}
                      value={value}
                      onChange={(event) =>
                        setFields((current) => ({ ...current, [key]: event.target.value }))
                      }
                    />
                  ) : (
                    <input
                      id={id}
                      type="text"
                      value={value}
                      onChange={(event) =>
                        setFields((current) => ({ ...current, [key]: event.target.value }))
                      }
                    />
                  )}
                </div>
              );
            })}
            <div className="panel-actions">
              <span className="muted small">
                {dirty ? "Not drawn yet" : "Kept when the kit is made again"}
              </span>
              <button type="submit" disabled={busy || stale || !dirty}>
                {busy ? "Drawing…" : "Update image"}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
