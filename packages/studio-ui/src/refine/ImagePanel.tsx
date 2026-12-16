// SPDX-License-Identifier: Apache-2.0
// The image's design and words. The designs it was offered in are drawn as thumbnails to pick
// from; the words redraw the preview as they are typed. Nothing is saved until "Update image":
// then the choice and the words go in the small file beside the image, kept when the kit is
// made again, and the image is drawn anew with no AI. When the image has a picture behind its
// words, it can be turned off and on; with an image model set up, a new picture can be made.
import { useEffect, useId, useRef, useState } from "react";
import {
  type BackdropStatus,
  getBackdrop,
  type ImagePreview,
  makeBackdrop,
  previewImage,
  putFile,
  render,
} from "../api.js";
import { sidecarOf } from "../kit/pieces.js";
import { type Announce, errorMessage } from "../util.js";
import {
  ALT_TEXT_MAX,
  CHOICE_FIELDS,
  describeDesign,
  fieldLabel,
  MAIN_FIELDS,
  readDetails,
  rulesAltText,
  sameFields,
  savedAltText,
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
    setAlt((current) =>
      !typedRef.current && (before === undefined || current === savedAltText(before))
        ? after === undefined
          ? ""
          : savedAltText(after)
        : current,
    );
    setBase(sidecar);
  }, [sidecar, base]);
  // What a screen reader says for the image. Written by rules from the words until a person
  // types their own; a person's own text is kept when the words change.
  const [alt, setAlt] = useState(() => (details === undefined ? "" : savedAltText(details)));
  // Whether the person typed in the alt box, apart from what it holds: text pasted back to the
  // saved alt is still their own.
  const [altTyped, setAltTyped] = useState(false);
  // The same, read when a newer saved file arrives: it leaves the person's typing alone.
  const typedRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | undefined>(undefined);
  // The picture behind the words: whether there is one, whether it is drawn, and making a new one.
  const [picture, setPicture] = useState<BackdropStatus | undefined>(undefined);
  const [pictureOn, setPictureOn] = useState<boolean | undefined>(undefined);
  const [making, setMaking] = useState(false);
  const [makeError, setMakeError] = useState<string | undefined>(undefined);
  const savedOn = typeof details?.raw.backdrop === "string" && details.raw.backdrop !== "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again when the saved file changes
  useEffect(() => {
    let live = true;
    getBackdrop(version, image)
      .then((status) => {
        if (live) setPicture(status);
      })
      .catch(() => {
        if (live) setPicture(undefined);
      });
    return () => {
      live = false;
    };
  }, [version, image, sidecar]);
  // The toggle follows the saved file until the person flips it.
  const showPicture = pictureOn ?? savedOn;
  const pictureChanged = picture?.picture === true && showPicture !== savedOn;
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
  const savedAlt = details === undefined ? "" : savedAltText(details);
  // The rules alt follows the words; a person's own alt stays as they wrote it.
  const typedAlt = details !== undefined && altTyped;
  const followsWords = details !== undefined && savedAlt === rulesAltText(details.fields);
  const untypedAlt = followsWords && details !== undefined ? rulesAltText(target) : savedAlt;
  const nextAlt = typedAlt ? alt : untypedAlt;
  const altChanged = typedAlt && alt !== untypedAlt;
  const dirty =
    details !== undefined &&
    (designChanged ||
      template !== details.template ||
      !sameFields(target, details.fields) ||
      pictureChanged ||
      altChanged);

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
  const liveKey = JSON.stringify([image, design, designChanged, fields, sidecar, pictureChanged]);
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
        ...(pictureChanged ? { backdrop: showPicture } : {}),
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
      const { backdrop: saved, ...rest } = details.raw;
      const path = picture?.path;
      const next = {
        ...rest,
        template,
        fields: target,
        ...(design === undefined ? {} : { variation: design }),
        // Kept as it was when nobody touched it, so a file with no alt still follows the words.
        ...(altChanged || typeof rest.alt === "string" ? { alt: nextAlt } : {}),
        // Turned on here: the image's own picture; left alone: whatever the file named.
        ...(pictureChanged
          ? showPicture && path !== undefined
            ? { backdrop: path }
            : {}
          : saved === undefined
            ? {}
            : { backdrop: saved }),
      };
      await putFile(version, sidecarOf(image), `${JSON.stringify(next, null, 2)}\n`);
      await render(version, [image]);
      setPictureOn(undefined);
      onRendered();
      announce("Updated the image.");
      await onChanged();
      typedRef.current = false;
      setAltTyped(false);
    } catch (error) {
      announce(`Could not update the image: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setDesign(details?.variation);
    setFields(wordsOf(details?.fields ?? {}));
    setAlt(savedAlt);
    typedRef.current = false;
    setAltTyped(false);
    setPictureOn(undefined);
  }

  async function makePicture() {
    setMaking(true);
    setMakeError(undefined);
    announce("Making a new picture…");
    try {
      setPicture(await makeBackdrop(version, image));
      setPictureOn(undefined);
      onRendered();
      announce("Made a new picture behind the words.");
      await onChanged();
    } catch (error) {
      const message = errorMessage(error);
      setMakeError(message);
      announce(`Could not make a picture: ${message}`);
    } finally {
      setMaking(false);
    }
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
            {(picture?.picture || picture?.model) && (
              <fieldset className="picture">
                <legend>Picture</legend>
                {picture.picture && (
                  <div className="make-check">
                    <input
                      id={fieldId("backdrop")}
                      type="checkbox"
                      role="switch"
                      aria-checked={showPicture}
                      checked={showPicture}
                      disabled={making || busy}
                      onChange={(event) => setPictureOn(event.target.checked)}
                    />
                    <label htmlFor={fieldId("backdrop")}>Picture behind the words</label>
                  </div>
                )}
                {picture.model && (
                  <div className="picture-make">
                    <button
                      type="button"
                      className="sm"
                      disabled={making || busy || stale}
                      aria-describedby={fieldId("make-note")}
                      onClick={() => void makePicture()}
                    >
                      {making ? "Making a picture…" : "Make a new picture"}
                    </button>
                    <p id={fieldId("make-note")} className="muted small">
                      Uses your image model, which may cost money.
                    </p>
                    {makeError !== undefined && (
                      <p className="error small" role="alert">
                        {makeError}
                      </p>
                    )}
                  </div>
                )}
              </fieldset>
            )}
            {main.map(box)}
            {more.length > 0 && (
              <details className="more-words">
                <summary>More words on the image</summary>
                {more.map(box)}
              </details>
            )}
            <div className="field">
              <label htmlFor={fieldId("alt")}>Alt text</label>
              <textarea
                id={fieldId("alt")}
                readOnly={busy}
                rows={3}
                value={nextAlt}
                aria-describedby={fieldId("alt-note")}
                // Cut by characters (code points), as the counter counts; a native maxLength
                // counts UTF-16 units and stops an emoji short of the limit.
                onChange={(event) => {
                  setAlt([...event.target.value].slice(0, ALT_TEXT_MAX).join(""));
                  typedRef.current = true;
                  setAltTyped(true);
                }}
              />
              <p id={fieldId("alt-note")} className="muted small">
                What a screen reader says for the image, sent with it where the service takes it.{" "}
                {[...nextAlt].length} of {ALT_TEXT_MAX} characters.
              </p>
            </div>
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
              <button type="submit" disabled={busy || making || stale || !dirty}>
                {busy ? "Drawing…" : "Update image"}
              </button>
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
