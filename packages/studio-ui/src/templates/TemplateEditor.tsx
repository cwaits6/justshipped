// SPDX-License-Identifier: Apache-2.0
// The visual template editor: a declarative template's words, look and spacing, with a live
// preview at each platform's size. Nothing is saved until the person reviews the exact change
// to the file and saves it. Colors, fonts and the logo come from the brand kit; here a person
// picks which of them each part uses.
import type {
  BrandToken,
  SpecBackground,
  SpecLayout,
  TemplateSpec,
  TextSlot,
} from "@justshipped/sdk";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ApiError,
  getTemplate,
  type ImagePreview,
  listTemplates,
  previewTemplate,
  saveTemplate,
  type TemplatesStatus,
} from "../api.js";
import { routeHref } from "../routes.js";
import { type Announce, errorMessage } from "../util.js";
import {
  COLOR_LABELS,
  changedLines,
  FIELD_LABELS,
  fieldLabel,
  newSlot,
  REGION_LABELS,
  SHAPES,
  type Shape,
  shapeOf,
  slotLabel,
  specText,
  withLayout,
} from "./spec.js";

/** How long changes pause before the preview is drawn again. */
const PAUSE_MS = 300;
const TOKENS: BrandToken[] = ["ink", "paper", "accent", "primary"];
const PICTURE_PATH =
  /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*\.(?:png|jpe?g)$/i;

interface Props {
  name: string;
  /** The starter a new template is copied from. */
  from?: string;
  announce: Announce;
}

interface Loaded {
  status: TemplatesStatus;
  /** The file's text as it was opened; null for a template not saved yet. */
  base: string | null;
  basedOn?: string;
}

function titleOf(name: string): string {
  const words = name.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(Number.isFinite(value) ? value : min)));

/** Problems the server would refuse, said at the control before a preview is asked for. */
function specProblems(spec: TemplateSpec): string[] {
  const problems: string[] = [];
  if (spec.name.trim() === "" || spec.name.length > 60) {
    problems.push("The template needs a name of at most 60 characters.");
  }
  for (const { key, label } of SHAPES) {
    const layout = spec.layouts[key];
    if (layout.slots.length === 0)
      problems.push(`The ${label.toLowerCase()} layout shows no words.`);
    for (const slot of layout.slots) {
      if (slot.text !== undefined && (slot.text.trim() === "" || slot.text.length > 80)) {
        problems.push(`Fixed words in the ${label.toLowerCase()} layout need 1 to 80 characters.`);
      }
    }
    if (layout.background.type === "image" && !PICTURE_PATH.test(layout.background.path)) {
      problems.push(
        `The picture for the ${label.toLowerCase()} layout must be a .png or .jpg file in your project, such as brand/background.png.`,
      );
    }
  }
  return [...new Set(problems)];
}

export function TemplateEditor({ name, from, announce }: Props) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [loadError, setLoadError] = useState<string>();
  const [spec, setSpec] = useState<TemplateSpec>();
  const [sizeKey, setSizeKey] = useState("square");
  const [selected, setSelected] = useState(0);
  const [preview, setPreview] = useState<ImagePreview>();
  const [previewError, setPreviewError] = useState<string>();
  const [reviewing, setReviewing] = useState(false);
  const [listIt, setListIt] = useState(true);
  const [main, setMain] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string>();
  const reviewHeading = useRef<HTMLHeadingElement>(null);
  const slotHeading = useRef<HTMLLegendElement>(null);

  const load = useCallback(async () => {
    try {
      const status = await listTemplates();
      if (from !== undefined) {
        const starter = status.starters.find((candidate) => candidate.id === from);
        if (starter === undefined) throw new Error("There is no built-in look by that name.");
        const exists = await getTemplate(name).then(
          () => true,
          (error: unknown) => !(error instanceof ApiError && error.status === 404),
        );
        if (exists) throw new Error(`A template named ${name} already exists. Open it instead.`);
        setSpec({ ...structuredClone(starter), id: name, name: titleOf(name) });
        setLoaded({ status, base: null, ...(starter.basedOn ? { basedOn: starter.name } : {}) });
      } else {
        const file = await getTemplate(name);
        setSpec({ ...file.spec, id: name });
        setLoaded({ status, base: file.text });
      }
      setLoadError(undefined);
    } catch (caught) {
      setLoadError(errorMessage(caught));
    }
  }, [name, from]);
  useEffect(() => {
    void load();
  }, [load]);

  const size = loaded?.status.sizes.find((candidate) => candidate.key === sizeKey) ??
    loaded?.status.sizes[0] ?? { key: "square", label: "Square", width: 1080, height: 1080 };
  const drawn =
    spec === undefined || spec.responsive
      ? { width: size.width, height: size.height }
      : { width: spec.width, height: spec.height };
  const shape: Shape = shapeOf(drawn.width, drawn.height);
  const problems = useMemo(() => (spec ? specProblems(spec) : []), [spec]);

  // The preview follows every change after a short pause; a change made meanwhile wins.
  useEffect(() => {
    if (spec === undefined || problems.length > 0) return;
    let current = true;
    const timer = setTimeout(() => {
      previewTemplate({ spec, width: drawn.width, height: drawn.height })
        .then((next) => {
          if (!current) return;
          setPreview(next);
          setPreviewError(undefined);
        })
        .catch((error: unknown) => {
          if (current) setPreviewError(errorMessage(error));
        });
    }, PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [spec, drawn.width, drawn.height, problems.length]);

  if (spec === undefined || loaded === undefined) {
    return (
      <div className="page">
        <p>
          <a className="back" href={routeHref({ view: "templates" })}>
            ← Image templates
          </a>
        </p>
        {loadError ? (
          <p className="error">
            Could not open this template: {loadError}{" "}
            {from === undefined && (
              <button type="button" onClick={() => void load()}>
                Try again
              </button>
            )}
          </p>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </div>
    );
  }

  const { status } = loaded;
  const path = `${status.folder}/${name}.template.json`;
  const text = specText(spec);
  const dirty = text !== (loaded.base ?? "");
  const layout = spec.layouts[shape];
  const slot = layout.slots[Math.min(selected, layout.slots.length - 1)];
  const slotIndex = Math.min(selected, layout.slots.length - 1);
  const entry = status.templates.find((candidate) => candidate.path === path);
  const shapeSizes = status.sizes
    .filter((candidate) => shapeOf(candidate.width, candidate.height) === shape)
    .map((candidate) => candidate.label)
    .join(", ");

  const change = (next: TemplateSpec) => {
    setSpec(next);
    setReviewing(false);
    setSaveError(undefined);
  };
  const changeLayout = (edit: (current: SpecLayout) => SpecLayout) =>
    change(withLayout(spec, shape, edit));
  const changeSlot = (patch: Partial<TextSlot>) =>
    changeLayout((current) => ({
      ...current,
      slots: current.slots.map((other, index) => {
        if (index !== slotIndex) return other;
        const next = { ...other, ...patch };
        // A slot draws a field or fixed words, never both.
        if ("field" in patch && patch.field !== undefined) delete next.text;
        if ("text" in patch && patch.text !== undefined) delete next.field;
        return next;
      }),
    }));
  const moveSlot = (index: number, by: -1 | 1) =>
    changeLayout((current) => {
      const slots = [...current.slots];
      const [moved] = slots.splice(index, 1);
      if (moved === undefined) return current;
      slots.splice(index + by, 0, moved);
      return { ...current, slots };
    });

  function selectField(field: string) {
    const index = layout.slots.findIndex((candidate) => candidate.field === field);
    if (index < 0) return;
    setSelected(index);
    // The slot's settings take the focus, so the keyboard follows the click.
    requestAnimationFrame(() =>
      slotHeading.current?.parentElement?.querySelector("select")?.focus(),
    );
  }

  async function save() {
    if (!spec || saving) return;
    setSaving(true);
    setSaveError(undefined);
    try {
      const saved = await saveTemplate(name, {
        spec,
        base: loaded?.base ?? null,
        ...(listIt && !entry?.listed ? { addToConfig: true } : {}),
        ...(main && !entry?.main ? { main: true } : {}),
      });
      announce(
        saved.config
          ? `Saved ${saved.path} and listed it in ${saved.config}.`
          : `Saved ${saved.path}.`,
      );
      setReviewing(false);
      if (from !== undefined) {
        window.location.hash = routeHref({ view: "template", name });
        return;
      }
      const refreshed = await listTemplates().catch(() => status);
      setLoaded({ ...loaded, base: text, status: refreshed });
    } catch (caught) {
      setSaveError(errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="refine-screen template-editor">
      <div className="page">
        <p>
          <a className="back" href={routeHref({ view: "templates" })}>
            ← Image templates
          </a>
        </p>
        <div className="titlebar">
          <h1>{spec.name || titleOf(name)}</h1>
          <span className="ctx">
            <code>{path}</code>
            {loaded.basedOn ? ` · a copy of ${loaded.basedOn}` : ""}
          </span>
        </div>

        <div className="work">
          <section className="stage" aria-label="Preview">
            <div className="stage-top">
              {spec.responsive ? (
                <fieldset className="seg size-switch">
                  <legend className="visually-hidden">Preview size</legend>
                  {status.sizes.map((candidate) => (
                    <button
                      key={candidate.key}
                      type="button"
                      aria-pressed={candidate.key === size.key}
                      title={`${candidate.width} × ${candidate.height}`}
                      onClick={() => setSizeKey(candidate.key)}
                    >
                      {candidate.label}
                    </button>
                  ))}
                </fieldset>
              ) : (
                <span className="lbl">
                  Drawn at its own size everywhere: {spec.width} × {spec.height}
                </span>
              )}
            </div>
            <div className="stage-body">
              <div
                className="tpl-preview"
                style={{ aspectRatio: `${drawn.width} / ${drawn.height}` }}
              >
                {preview && (
                  <>
                    <img
                      src={preview.src}
                      alt={`Preview of ${spec.name} at ${preview.width} × ${preview.height}`}
                    />
                    {preview.regions.map((region) => (
                      <button
                        key={region.field}
                        type="button"
                        className="pv-hot"
                        aria-label={`Change the ${fieldLabel(region.field).toLowerCase()}`}
                        title={`Change the ${fieldLabel(region.field).toLowerCase()}`}
                        style={{
                          left: `${(region.x / preview.width) * 100}%`,
                          top: `${(region.y / preview.height) * 100}%`,
                          width: `${(region.width / preview.width) * 100}%`,
                          height: `${(region.height / preview.height) * 100}%`,
                        }}
                        onClick={() => selectField(region.field)}
                      />
                    ))}
                  </>
                )}
              </div>
              <p className="hint tpl-caption">
                {drawn.width} × {drawn.height}, the {shape} layout. Drawn with words from your
                newest release and your brand kit.
              </p>
              {previewError && (
                <p className="error" role="alert">
                  The preview could not be drawn: {previewError}
                </p>
              )}
              {problems.length > 0 && (
                <div className="warning" role="status">
                  {problems.map((problem) => (
                    <p key={problem}>{problem}</p>
                  ))}
                </div>
              )}
            </div>
          </section>

          <div className="side">
            {reviewing && (
              <ReviewPanel
                headingRef={reviewHeading}
                path={path}
                before={loaded.base}
                after={text}
                listed={entry?.listed ?? false}
                isMain={entry?.main ?? false}
                listIt={listIt}
                onListIt={setListIt}
                main={main}
                onMain={setMain}
                saving={saving}
                error={saveError}
                onSave={() => void save()}
                onCancel={() => setReviewing(false)}
              />
            )}

            <Panel title="Words">
              <p className="hint">
                You are changing the <b>{shape}</b> layout{shapeSizes ? ` (${shapeSizes})` : ""}.
                Pick another size above to change its layout.
              </p>
              <ol className="slot-list" aria-label={`Words in the ${shape} layout, in order`}>
                {layout.slots.map((candidate, index) => (
                  <li
                    // biome-ignore lint/suspicious/noArrayIndexKey: a slot has no id; order is its identity
                    key={index}
                    className={index === slotIndex ? "on" : undefined}
                  >
                    <button
                      type="button"
                      className="slot-pick"
                      aria-pressed={index === slotIndex}
                      onClick={() => setSelected(index)}
                    >
                      <b>{slotLabel(candidate)}</b>
                      <small>
                        {REGION_LABELS[candidate.region]} · {candidate.size}px
                      </small>
                    </button>
                    <span className="slot-tools">
                      <button
                        type="button"
                        className="ghost sm"
                        disabled={index === 0}
                        aria-label={`Move ${slotLabel(candidate)} up`}
                        onClick={() => {
                          moveSlot(index, -1);
                          setSelected(index - 1);
                        }}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="ghost sm"
                        disabled={index === layout.slots.length - 1}
                        aria-label={`Move ${slotLabel(candidate)} down`}
                        onClick={() => {
                          moveSlot(index, 1);
                          setSelected(index + 1);
                        }}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="ghost sm"
                        disabled={layout.slots.length === 1}
                        aria-label={`Remove ${slotLabel(candidate)}`}
                        onClick={() => {
                          changeLayout((current) => ({
                            ...current,
                            slots: current.slots.filter((_, at) => at !== index),
                          }));
                          setSelected(Math.max(0, index - 1));
                        }}
                      >
                        Remove
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
              <AddSlot
                full={layout.slots.length >= 8}
                onAdd={(field) => {
                  changeLayout((current) => ({
                    ...current,
                    slots: [...current.slots, newSlot(field)],
                  }));
                  setSelected(layout.slots.length);
                }}
              />
              {slot && (
                <SlotForm
                  slot={slot}
                  brand={status.brand}
                  legendRef={slotHeading}
                  onChange={changeSlot}
                />
              )}
              <button
                type="button"
                className="sm"
                onClick={() => {
                  change({
                    ...spec,
                    layouts: { wide: layout, square: layout, tall: layout },
                  });
                  announce(`The ${shape} layout is now used for every size.`);
                }}
              >
                Use this layout for every size
              </button>
            </Panel>

            <LookPanel layout={layout} brand={status.brand} onChange={changeLayout} />

            <Panel title="Template">
              <div className="field">
                <label htmlFor="tpl-name">Name shown in the studio</label>
                <input
                  id="tpl-name"
                  type="text"
                  maxLength={60}
                  value={spec.name}
                  onChange={(event) => change({ ...spec, name: event.target.value })}
                />
              </div>
              <label className="field-check">
                <input
                  type="checkbox"
                  checked={spec.responsive}
                  onChange={(event) => change({ ...spec, responsive: event.target.checked })}
                />
                Fit each platform's size
              </label>
              {!spec.responsive && (
                <div className="tpl-row">
                  <NumberField
                    label="Width"
                    value={spec.width}
                    min={200}
                    max={4096}
                    onChange={(width) => change({ ...spec, width })}
                  />
                  <NumberField
                    label="Height"
                    value={spec.height}
                    min={200}
                    max={4096}
                    onChange={(height) => change({ ...spec, height })}
                  />
                </div>
              )}
            </Panel>
          </div>
        </div>
      </div>

      <footer className="refine-foot">
        <span className={`state${dirty ? " dirty" : ""}`}>
          <i aria-hidden="true" />
          {loaded.base === null
            ? "Not saved yet"
            : dirty
              ? "Unsaved changes"
              : "No unsaved changes"}
        </span>
        <button
          type="button"
          className="primary"
          disabled={!dirty || problems.length > 0 || saving}
          onClick={() => {
            setReviewing(true);
            requestAnimationFrame(() => reviewHeading.current?.focus());
          }}
        >
          Review and save
        </button>
      </footer>
    </div>
  );
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="panel" aria-labelledby={id}>
      <div className="panel-h">
        <h2 id={id}>{title}</h2>
      </div>
      <div className="panel-b">{children}</div>
    </section>
  );
}

function NumberField({
  label,
  value,
  min,
  max,
  onChange,
  hint,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
  hint?: string;
}) {
  const id = useId();
  const [draft, setDraft] = useState(String(value));
  // While the person types, the draft is theirs: "1" on the way to "18" is not forced up to the
  // minimum. Only a value in range is passed on; leaving the field (or Enter) clamps the rest.
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(String(value));
  }, [value]);
  const commit = () => {
    const number = Number(draft);
    if (draft.trim() === "" || !Number.isFinite(number)) {
      setDraft(String(value));
      return;
    }
    const clamped = clamp(number, min, max);
    setDraft(String(clamped));
    if (clamped !== value) onChange(clamped);
  };
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        value={draft}
        aria-describedby={`${id}-hint`}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          const number = Number(event.target.value);
          if (
            event.target.value.trim() !== "" &&
            Number.isInteger(number) &&
            number >= min &&
            number <= max
          ) {
            onChange(number);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit();
        }}
        onBlur={() => {
          editing.current = false;
          commit();
        }}
      />
      <p id={`${id}-hint`} className="hint">
        {hint ?? `From ${min} to ${max}.`}
      </p>
    </div>
  );
}

/** A choice among a few options, as pressed buttons: every one reachable with the keyboard. */
function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="tpl-choice">
      <legend>{label}</legend>
      <div className="seg">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

/** One of the brand's colors, each shown as a swatch with its name. */
function ColorChoice({
  label,
  value,
  colors,
  onChange,
}: {
  label: string;
  value: BrandToken;
  colors: TemplatesStatus["brand"]["colors"];
  onChange: (value: BrandToken) => void;
}) {
  const name = useId();
  return (
    <fieldset className="tpl-choice">
      <legend>{label}</legend>
      <div className="swatches">
        {TOKENS.map((token) => (
          <label key={token} className="swatch">
            <input
              type="radio"
              name={name}
              checked={token === value}
              onChange={() => onChange(token)}
            />
            <span
              className="swatch-chip"
              style={{ background: colors[token] }}
              aria-hidden="true"
            />
            {COLOR_LABELS[token]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function AddSlot({ full, onAdd }: { full: boolean; onAdd: (field: string | undefined) => void }) {
  const [choice, setChoice] = useState("title");
  const id = useId();
  return (
    <div className="tpl-add">
      <label htmlFor={id}>Add words</label>
      <select id={id} value={choice} onChange={(event) => setChoice(event.target.value)}>
        {Object.entries(FIELD_LABELS).map(([field, label]) => (
          <option key={field} value={field}>
            {label}
          </option>
        ))}
        <option value="">Fixed words</option>
      </select>
      <button
        type="button"
        className="sm"
        disabled={full}
        onClick={() => onAdd(choice === "" ? undefined : choice)}
      >
        Add
      </button>
      {full && <p className="hint">A layout shows at most 8 runs of words.</p>}
    </div>
  );
}

function SlotForm({
  slot,
  brand,
  legendRef,
  onChange,
}: {
  slot: TextSlot;
  brand: TemplatesStatus["brand"];
  legendRef: RefObject<HTMLLegendElement | null>;
  onChange: (patch: Partial<TextSlot>) => void;
}) {
  const id = useId();
  const showing = slot.field ?? "";
  return (
    <fieldset className="slot-form">
      <legend ref={legendRef}>{slotLabel(slot)}</legend>
      <div className="field">
        <label htmlFor={`${id}-shows`}>Shows</label>
        <select
          id={`${id}-shows`}
          value={showing}
          onChange={(event) =>
            event.target.value === ""
              ? onChange({ text: slot.text ?? "New" })
              : onChange({ field: event.target.value })
          }
        >
          {Object.entries(FIELD_LABELS).map(([field, label]) => (
            <option key={field} value={field}>
              {label}
            </option>
          ))}
          {slot.field !== undefined && !(slot.field in FIELD_LABELS) && (
            <option value={slot.field}>{slot.field}</option>
          )}
          <option value="">Fixed words</option>
        </select>
      </div>
      {slot.text !== undefined && (
        <div className="field">
          <label htmlFor={`${id}-text`}>Fixed words</label>
          <input
            id={`${id}-text`}
            type="text"
            maxLength={80}
            value={slot.text}
            onChange={(event) => onChange({ text: event.target.value })}
          />
        </div>
      )}
      <Choice
        label="Where"
        value={slot.region}
        options={(["top", "middle", "bottom"] as const).map((value) => ({
          value,
          label: REGION_LABELS[value],
        }))}
        onChange={(region) => onChange({ region })}
      />
      <Choice
        label="Font"
        value={slot.font}
        options={[
          { value: "heading", label: `Heading (${brand.fonts.heading})` },
          { value: "body", label: `Body (${brand.fonts.body})` },
        ]}
        onChange={(font) => onChange({ font })}
      />
      <div className="tpl-row">
        <NumberField
          label="Size"
          value={slot.size}
          min={12}
          max={240}
          hint="Pixels on a square image; scaled for other sizes."
          onChange={(size) => onChange({ size })}
        />
        <NumberField
          label="Most lines"
          value={slot.maxLines}
          min={1}
          max={8}
          hint="Longer words end with …"
          onChange={(maxLines) => onChange({ maxLines })}
        />
      </div>
      <ColorChoice
        label="Color"
        value={slot.color}
        colors={brand.colors}
        onChange={(color) => onChange({ color })}
      />
      <Choice
        label="Strength"
        value={String(slot.opacity ?? 1)}
        options={withCurrent(
          [
            { value: "1", label: "Full" },
            { value: "0.85", label: "Softer" },
            { value: "0.7", label: "Muted" },
          ],
          String(slot.opacity ?? 1),
          `${Math.round((slot.opacity ?? 1) * 100)}%`,
        )}
        onChange={(value) => onChange({ opacity: Number(value) })}
      />
      <label className="field-check">
        <input
          type="checkbox"
          checked={slot.weight === "bold"}
          onChange={(event) => onChange({ weight: event.target.checked ? "bold" : "regular" })}
        />
        Bold
      </label>
      <label className="field-check">
        <input
          type="checkbox"
          checked={slot.uppercase === true}
          onChange={(event) => onChange({ uppercase: event.target.checked })}
        />
        Capital letters
      </label>
    </fieldset>
  );
}

/** The options, with the current value added when a file holds one they do not offer. */
function withCurrent(
  options: { value: string; label: string }[],
  current: string,
  label: string,
): { value: string; label: string }[] {
  return options.some((option) => option.value === current)
    ? options
    : [...options, { value: current, label }];
}

const GRADIENTS = [
  { value: "180", label: "Top to bottom" },
  { value: "135", label: "Diagonal" },
  { value: "90", label: "Left to right" },
];

function LookPanel({
  layout,
  brand,
  onChange,
}: {
  layout: SpecLayout;
  brand: TemplatesStatus["brand"];
  onChange: (edit: (current: SpecLayout) => SpecLayout) => void;
}) {
  const id = useId();
  const set = (patch: Partial<SpecLayout>) => onChange((current) => ({ ...current, ...patch }));
  const background = layout.background;
  const base: BrandToken = background.type === "gradient" ? background.from : background.color;
  const setBackground = (next: SpecBackground) => set({ background: next });
  return (
    <Panel title="Look">
      <p className="hint">
        Colors, fonts and the logo come from your{" "}
        <a href={routeHref({ view: "settings", section: "brand" })}>brand kit</a>. Here you pick
        which of them each part uses.
      </p>
      <Choice
        label="Background"
        value={background.type}
        options={[
          { value: "solid", label: "One color" },
          { value: "gradient", label: "Gradient" },
          { value: "image", label: "Picture" },
        ]}
        onChange={(type) =>
          setBackground(
            type === "solid"
              ? { type, color: base }
              : type === "gradient"
                ? { type, from: base, to: "primary", angle: 135 }
                : { type, path: "", color: base, veil: 0.6 },
          )
        }
      />
      {background.type === "solid" && (
        <ColorChoice
          label="Background color"
          value={background.color}
          colors={brand.colors}
          onChange={(color) => setBackground({ ...background, color })}
        />
      )}
      {background.type === "gradient" && (
        <>
          <ColorChoice
            label="From"
            value={background.from}
            colors={brand.colors}
            onChange={(from) => setBackground({ ...background, from })}
          />
          <ColorChoice
            label="To"
            value={background.to}
            colors={brand.colors}
            onChange={(to) => setBackground({ ...background, to })}
          />
          <Choice
            label="Direction"
            value={String(background.angle)}
            options={withCurrent(GRADIENTS, String(background.angle), `${background.angle}°`)}
            onChange={(angle) => setBackground({ ...background, angle: Number(angle) })}
          />
        </>
      )}
      {background.type === "image" && (
        <>
          <div className="field">
            <label htmlFor={`${id}-path`}>Picture file</label>
            <input
              id={`${id}-path`}
              type="text"
              value={background.path}
              placeholder="brand/background.png"
              aria-describedby={`${id}-path-hint`}
              aria-invalid={PICTURE_PATH.test(background.path) ? undefined : true}
              onChange={(event) =>
                setBackground({ ...background, path: event.target.value.trim() })
              }
            />
            <p id={`${id}-path-hint`} className="hint">
              A .png or .jpg file in your project, written from the project's folder. Pictures from
              the web are not used.
            </p>
          </div>
          <ColorChoice
            label="Shade over the picture"
            value={background.color}
            colors={brand.colors}
            onChange={(color) => setBackground({ ...background, color })}
          />
          <Choice
            label="Shade strength"
            value={String(background.veil)}
            options={[
              { value: "0.3", label: "Light" },
              { value: "0.6", label: "Medium" },
              { value: "0.85", label: "Strong" },
            ]}
            onChange={(veil) => setBackground({ ...background, veil: Number(veil) })}
          />
        </>
      )}
      <div>
        <label className="field-check">
          <input
            type="checkbox"
            checked={layout.backdrop}
            aria-describedby={`${id}-backdrop-hint`}
            onChange={(event) => set({ backdrop: event.target.checked })}
          />
          Picture behind the words
        </label>
        <p id={`${id}-backdrop-hint`} className="hint">
          When the release has a picture made by your image model, it goes behind the words, shaded
          so they stay readable.
        </p>
      </div>
      <div className="field">
        <label htmlFor={`${id}-logo`}>Logo</label>
        <select
          id={`${id}-logo`}
          value={layout.logo.position}
          onChange={(event) =>
            set({
              logo: {
                ...layout.logo,
                position: event.target.value as SpecLayout["logo"]["position"],
              },
            })
          }
        >
          <option value="top-start">Top left</option>
          <option value="top-end">Top right</option>
          <option value="bottom-start">Bottom left</option>
          <option value="bottom-end">Bottom right</option>
          <option value="none">No logo</option>
        </select>
      </div>
      {layout.logo.position !== "none" && (
        <>
          <Choice
            label="Logo size"
            value={layout.logo.size}
            options={[
              { value: "small", label: "Small" },
              { value: "medium", label: "Medium" },
              { value: "large", label: "Large" },
            ]}
            onChange={(logoSize) => set({ logo: { ...layout.logo, size: logoSize } })}
          />
          <label className="field-check">
            <input
              type="checkbox"
              checked={layout.logo.withName}
              onChange={(event) =>
                set({ logo: { ...layout.logo, withName: event.target.checked } })
              }
            />
            The app's name beside the logo
          </label>
        </>
      )}
      <Choice
        label="Line up the words"
        value={layout.align}
        options={[
          { value: "start", label: "Left" },
          { value: "center", label: "Center" },
          { value: "end", label: "Right" },
        ]}
        onChange={(align) => set({ align })}
      />
      <Choice
        label="Space around the edges"
        value={layout.padding}
        options={[
          { value: "tight", label: "Tight" },
          { value: "normal", label: "Normal" },
          { value: "roomy", label: "Roomy" },
        ]}
        onChange={(padding) => set({ padding })}
      />
      <Choice
        label="Space between words"
        value={layout.gap}
        options={[
          { value: "tight", label: "Tight" },
          { value: "normal", label: "Normal" },
          { value: "roomy", label: "Roomy" },
        ]}
        onChange={(gap) => set({ gap })}
      />
      <Choice
        label="Accent shape"
        value={layout.decoration}
        options={[
          { value: "none", label: "None" },
          { value: "rule", label: "Line at the bottom" },
          { value: "bar", label: "Bar on the left" },
        ]}
        onChange={(decoration) => set({ decoration })}
      />
    </Panel>
  );
}

const MARKS = { same: " ", added: "+", removed: "−" } as const;
const SPOKEN = { same: "", added: "Added: ", removed: "Removed: " } as const;

function ReviewPanel({
  headingRef,
  path,
  before,
  after,
  listed,
  isMain,
  listIt,
  onListIt,
  main,
  onMain,
  saving,
  error,
  onSave,
  onCancel,
}: {
  headingRef: RefObject<HTMLHeadingElement | null>;
  path: string;
  before: string | null;
  after: string;
  listed: boolean;
  isMain: boolean;
  listIt: boolean;
  onListIt: (value: boolean) => void;
  main: boolean;
  onMain: (value: boolean) => void;
  saving: boolean;
  error: string | undefined;
  onSave: () => void;
  onCancel: () => void;
}) {
  const rows = useMemo(() => changedLines(before ?? "", after), [before, after]);
  const added = rows.filter((row) => row.kind === "added").length;
  const removed = rows.filter((row) => row.kind === "removed").length;
  return (
    <section className="panel review-save" aria-labelledby="tpl-review">
      <div className="panel-h">
        <h2 id="tpl-review" ref={headingRef} tabIndex={-1}>
          Review and save
        </h2>
      </div>
      <div className="panel-b">
        <p>
          {before === null ? "Creates" : "Changes"} one file in your project: <code>{path}</code>
          {before === null
            ? "."
            : ` (${added} ${added === 1 ? "line" : "lines"} added, ${removed} removed).`}
        </p>
        {before !== null && (
          <ol className="voice-diff tpl-diff" aria-label={`Changes to ${path}`}>
            {rows.map((row, index) =>
              row.kind === "gap" ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: the rows are fixed once shown
                <li key={index} className="tpl-diff-gap">
                  {row.count} unchanged {row.count === 1 ? "line" : "lines"}
                </li>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: the rows are fixed once shown
                <li key={index} className={`voice-diff-${row.kind}`}>
                  <span className="voice-diff-mark" aria-hidden="true">
                    {MARKS[row.kind]}
                  </span>
                  {SPOKEN[row.kind] && <span className="visually-hidden">{SPOKEN[row.kind]}</span>}
                  <span>{row.text === "" ? " " : row.text}</span>
                </li>
              ),
            )}
          </ol>
        )}
        {listed ? (
          <p className="muted small">
            Your settings already list it{isMain ? ", and new images use it" : ""}.
          </p>
        ) : (
          <label className="field-check">
            <input
              type="checkbox"
              checked={listIt}
              onChange={(event) => onListIt(event.target.checked)}
            />
            Also list it in your settings file (<code>outputs.social.image_templates</code>), so
            images can use it
          </label>
        )}
        {!isMain && (
          <label className="field-check">
            <input
              type="checkbox"
              checked={main}
              onChange={(event) => onMain(event.target.checked)}
            />
            Draw new images with it first
          </label>
        )}
        <p className="muted small">
          Images already made keep their look until they are drawn again.
        </p>
        {error && (
          <p className="error" role="alert">
            Not saved: {error}
          </p>
        )}
        <div className="panel-actions">
          <button type="button" className="ghost" onClick={onCancel}>
            Keep editing
          </button>
          <button type="button" className="primary" disabled={saving} onClick={onSave}>
            {saving ? "Saving…" : before === null ? "Create the file" : "Save the change"}
          </button>
        </div>
      </div>
    </section>
  );
}
