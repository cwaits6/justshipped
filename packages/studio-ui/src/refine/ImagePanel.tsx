// SPDX-License-Identifier: Apache-2.0
// The image's design and words. The designs it was offered in are drawn as thumbnails to pick
// from; the words redraw the preview as they are typed. Nothing is saved until "Update image":
// then the choice and the words go in the small file beside the image, kept when the kit is
// made again, and the image is drawn anew with no AI.
import { useEffect, useId, useRef, useState } from "react";
import { type ImagePreview, previewImage, putFile, render } from "../api.js";
import { sidecarOf } from "../kit/pieces.js";
import { type Announce, errorMessage } from "../util.js";
import {
  CHOICE_FIELDS,
  describeDesign,
  fieldLabel,
  MAIN_FIELDS,
  readDetails,
  sameFields,
  wordsOf,
} from "./imageDetails.js";

/** How long typing pauses before the preview is drawn again. */
const TYPING_PAUSE_MS = 300;

interface Props {
  version: string;
  image: string;
  sidecar: string | undefined;
  stale: boolean;
  onChanged: () => Promise<void> | void;
  /** Called after the image was drawn again, so its preview loads the new file. */
  onRendered: () => void;
  /** The image as it would look now, drawn as the person picks and types; undefined when saved. */
  onLive?: (preview: ImagePreview | undefined) => void;
  /** A field the person clicked on the preview: its box takes the focus. */
  focusRequest?: { field: string; count: number } | undefined;
  announce: Announce;
}

export function ImagePanel({
  version,
  image,
  sidecar,
  stale,
  onChanged,
  onRendered,
  onLive,
  focusRequest,
  announce,
}: Props) {
  const details = readDetails(sidecar);
  const [design, setDesign] = useState(details?.variation);
  const [fields, setFields] = useState(() => wordsOf(details?.fields ?? {}));
  // The saved file the form started from. New saved words replace the form's only when it
  // holds no newer typing.
  const [base, setBase] = useState(sidecar);
  useEffect(() => {
    if (sidecar === base) return;
    const before = readDetails(base);
    const after = readDetails(sidecar);
    setFields((current) =>
      sameFields(current, wordsOf(before?.fields ?? {})) ? wordsOf(after?.fields ?? {}) : current,
    );
    setDesign((current) => (current === before?.variation ? after?.variation : current));
    setBase(sidecar);
  }, [sidecar, base]);
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | undefined>(undefined);
  const [thumbs, setThumbs] = useState<Record<number, string | "error">>({});
  const heading = useId();
  const baseId = useId();
  const fieldId = (key: string) => `${baseId}-${key}`;

  const variations = details?.variations ?? [];
  const chosen = design === undefined ? undefined : variations[design];
  const designChanged = design !== details?.variation;
  const template = chosen && designChanged ? chosen.template : (details?.template ?? "");
  // What would be saved: the chosen design's choices, with the words as typed.
  const target = {
    ...(chosen && designChanged ? chosen.fields : (details?.fields ?? {})),
    ...fields,
  };
  const dirty =
    details !== undefined &&
    (designChanged || template !== details.template || !sameFields(target, details.fields));

  // Thumbnails of every design, drawn once per saved file.
  const thumbKey = `${image}\n${sidecar ?? ""}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: redrawn when the saved file changes
  useEffect(() => {
    if (variations.length === 0) return;
    let live = true;
    setThumbs({});
    void (async () => {
      for (const index of variations.keys()) {
        try {
          const drawn = await previewImage(version, { image, variation: index });
          if (live) setThumbs((current) => ({ ...current, [index]: drawn.src }));
        } catch {
          if (live) setThumbs((current) => ({ ...current, [index]: "error" }));
        }
      }
    })();
    return () => {
      live = false;
    };
  }, [thumbKey, version]);

  // The live preview: drawn again a moment after the design or the words change.
  const liveKey = JSON.stringify([image, design, designChanged, fields, sidecar]);
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: redrawn when what is drawn changes
  useEffect(() => {
    if (details === undefined) return;
    let live = true;
    const wait = first.current ? 0 : TYPING_PAUSE_MS;
    first.current = false;
    const timer = setTimeout(() => {
      void previewImage(version, {
        image,
        ...(designChanged && design !== undefined ? { variation: design } : {}),
        fields,
      })
        .then((drawn) => {
          if (!live) return;
          setPreviewError(undefined);
          onLiveRef.current?.(drawn);
        })
        .catch((error: unknown) => {
          // The saved image stays in view, with a word on why.
          if (!live) return;
          setPreviewError(errorMessage(error));
          onLiveRef.current?.(undefined);
        });
    }, wait);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [liveKey, version]);
  useEffect(() => () => onLiveRef.current?.(undefined), []);

  // A click on the words in the preview puts the cursor in their box.
  useEffect(() => {
    if (focusRequest === undefined) return;
    const element = document.getElementById(`${baseId}-${focusRequest.field}`);
    if (element instanceof HTMLElement) {
      if (element.closest("details") instanceof HTMLDetailsElement) {
        (element.closest("details") as HTMLDetailsElement).open = true;
      }
      element.focus();
    }
  }, [focusRequest, baseId]);

  function pick(index: number) {
    const variation = variations[index];
    if (variation === undefined) return;
    setDesign(index);
    // Back to the saved design: its saved words, edits included.
    setFields(wordsOf(index === details?.variation ? details.fields : variation.fields));
  }

  async function update() {
    if (!details) return;
    setBusy(true);
    try {
      const next = {
        ...details.raw,
        template,
        fields: target,
        ...(design === undefined ? {} : { variation: design }),
      };
      await putFile(version, sidecarOf(image), `${JSON.stringify(next, null, 2)}\n`);
      await render(version, [image]);
      onRendered();
      announce("Updated the image.");
      await onChanged();
    } catch (error) {
      announce(`Could not update the image: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setDesign(details?.variation);
    setFields(wordsOf(details?.fields ?? {}));
  }

  const keys = Object.keys(fields).filter((key) => !CHOICE_FIELDS.has(key));
  const main = keys.filter((key) => MAIN_FIELDS.includes(key));
  const more = keys.filter((key) => !MAIN_FIELDS.includes(key));
  const box = (key: string) => {
    const value = fields[key] ?? "";
    const long = (details?.fields[key] ?? value).length > 60;
    const change = (text: string) => setFields((current) => ({ ...current, [key]: text }));
    return (
      <div className="field" key={key}>
        <label htmlFor={fieldId(key)}>{fieldLabel(key)}</label>
        {long ? (
          <textarea
            id={fieldId(key)}
            readOnly={busy}
            rows={3}
            value={value}
            onChange={(event) => change(event.target.value)}
          />
        ) : (
          <input
            id={fieldId(key)}
            readOnly={busy}
            type="text"
            value={value}
            onChange={(event) => change(event.target.value)}
          />
        )}
      </div>
    );
  };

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
            {variations.length > 0 && (
              <fieldset className="designs">
                <legend>Designs</legend>
                <div className="design-strip">
                  {variations.map((variation, index) => {
                    const thumb = thumbs[index];
                    const name = `Design ${index + 1}: ${describeDesign(variation)}`;
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: designs are identified by their position
                      <label className="design" key={index}>
                        <input
                          type="radio"
                          className="visually-hidden"
                          name={`${baseId}-design`}
                          checked={design === index}
                          disabled={busy}
                          onChange={() => pick(index)}
                          aria-label={name}
                        />
                        <span className="design-thumb">
                          {thumb === undefined ? (
                            <span className="design-wait">Drawing…</span>
                          ) : thumb === "error" ? (
                            <span className="design-wait">Could not draw</span>
                          ) : (
                            <img src={thumb} alt="" />
                          )}
                        </span>
                        <span className="design-name" aria-hidden="true">
                          {describeDesign(variation)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>
            )}
            {main.map(box)}
            {more.length > 0 && (
              <details className="more-words">
                <summary>More words on the image</summary>
                {more.map(box)}
              </details>
            )}
            {previewError === undefined ? (
              <p className="muted small">Click the words on the image to edit them here.</p>
            ) : (
              <p className="error small" role="status">
                The preview could not be drawn: {previewError}
              </p>
            )}
            <div className="panel-actions">
              <span className="muted small">
                {dirty ? "Not saved yet" : "Kept when the kit is made again"}
              </span>
              {dirty && (
                <button type="button" className="ghost sm" onClick={reset}>
                  Undo
                </button>
              )}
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
