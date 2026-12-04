// SPDX-License-Identifier: Apache-2.0
// "Find my brand": looks through the project for the app's logo, colors and fonts, shows each
// with where it was found, and fills the brand settings the person picks. Nothing is saved
// until Settings is saved.
import { useState } from "react";
import { type BrandFont, type FoundBrand, findBrand } from "../api.js";
import { PaletteIcon } from "../icons.js";
import { type Announce, errorMessage } from "../util.js";
import { isPlain, type Plain } from "./schema.js";

/** The brand settings, in the order Settings shows them, with the names it shows. */
const FIELDS = [
  { key: "logo", label: "Logo" },
  { key: "colors.primary", label: "Primary color" },
  { key: "colors.accent", label: "Accent color" },
  { key: "colors.ink", label: "Ink (background)" },
  { key: "colors.paper", label: "Paper (text)" },
  { key: "fonts.heading", label: "Heading font" },
  { key: "fonts.body", label: "Body font" },
] as const;

type Key = (typeof FIELDS)[number]["key"];
type Value = string | BrandFont;

interface Item {
  key: Key;
  label: string;
  value: Value;
  /** Where it came from, in plain words. */
  source: string;
}

function foundValue(found: FoundBrand, key: Key): Value | undefined {
  if (key === "logo") return found.logo;
  const [group, name] = key.split(".") as ["colors" | "fonts", string];
  return (found[group] as Record<string, Value | undefined>)[name];
}

function itemsOf(found: FoundBrand): Item[] {
  return FIELDS.flatMap(({ key, label }) => {
    const value = foundValue(found, key);
    if (value === undefined) return [];
    const evidence = found.evidence[key];
    const file = evidence?.file;
    const source =
      file === undefined
        ? "Made to go with your other colors, so text on it is easy to read"
        : file === value && evidence !== undefined
          ? // The file is the value itself (a logo): say what kind of file it is instead.
            `${evidence.note} in your project`
          : `Found in ${file}`;
    return [{ key, label, value, source }];
  });
}

function valueAt(brand: Plain, key: Key): unknown {
  let node: unknown = brand;
  for (const part of key.split(".")) node = isPlain(node) ? node[part] : undefined;
  return node;
}

function withValue(brand: Plain, key: Key, value: Value): Plain {
  const [first, second] = key.split(".") as [string, string | undefined];
  if (second === undefined) return { ...brand, [first]: value };
  const group = isPlain(brand[first]) ? (brand[first] as Plain) : {};
  return { ...brand, [first]: { ...group, [second]: value } };
}

function same(current: unknown, value: Value): boolean {
  if (typeof value === "string") {
    return typeof current === "string" && current.toLowerCase() === value.toLowerCase();
  }
  return isPlain(current) && current.file === value.file && current.name === value.name;
}

function shown(value: Value): string {
  return typeof value === "string" ? value : value.name;
}

interface Props {
  /** The brand settings as they are in the form now. */
  value: Plain;
  onChange: (next: Plain) => void;
  announce: Announce;
}

type State =
  | { step: "idle" }
  | { step: "looking" }
  | { step: "failed"; message: string }
  | { step: "found"; found: FoundBrand };

export function BrandFinder({ value, onChange, announce }: Props) {
  const [state, setState] = useState<State>({ step: "idle" });

  async function look() {
    setState({ step: "looking" });
    try {
      const found = await findBrand();
      setState({ step: "found", found });
      const count = itemsOf(found).length;
      announce(
        count === 0
          ? "Nothing found in your project."
          : `Found ${count === 1 ? "1 thing" : `${count} things`} in your project.`,
      );
    } catch (caught) {
      setState({ step: "failed", message: errorMessage(caught) });
    }
  }

  const items = state.step === "found" ? itemsOf(state.found) : [];
  const unused = items.filter((item) => !same(valueAt(value, item.key), item.value));

  function use(picked: Item[]) {
    let next = value;
    for (const item of picked) next = withValue(next, item.key, item.value);
    onChange(next);
    announce(
      picked.length === 1
        ? `${picked[0]?.label} filled in. Save settings to keep it.`
        : `${picked.length} brand settings filled in. Save settings to keep them.`,
    );
  }

  return (
    <div className="brand-finder">
      <div className="brand-finder-head">
        <p>Let Just Shipped look through your project for your logo, colors and fonts.</p>
        <button type="button" onClick={() => void look()} disabled={state.step === "looking"}>
          <PaletteIcon />
          {state.step === "looking" ? "Looking…" : "Find my brand"}
        </button>
      </div>

      {state.step === "failed" && (
        <p className="error" role="alert">
          Could not look through your project: {state.message}
        </p>
      )}

      {state.step === "found" && items.length === 0 && (
        <p className="empty">Nothing found in your project. Add your logo and colors below.</p>
      )}

      {state.step === "found" && items.length > 0 && (
        <>
          <div className="brand-finder-bar">
            <p className="hint">Nothing is saved until you save settings.</p>
            <button
              type="button"
              className="sm"
              disabled={unused.length === 0}
              onClick={() => use(unused)}
            >
              Use all
            </button>
          </div>
          <ul className="brand-found" aria-label="Found in your project">
            {items.map((item) => {
              const inUse = !unused.includes(item);
              return (
                <li key={item.key}>
                  <Sample item={item} preview={state.found.logoPreview} />
                  <div className="brand-found-text">
                    <p>
                      <b>{item.label}</b>{" "}
                      <span className="brand-found-value">{shown(item.value)}</span>
                    </p>
                    <p className="hint">{item.source}</p>
                  </div>
                  {inUse ? (
                    <span className="badge">In use</span>
                  ) : (
                    <button
                      type="button"
                      className="sm"
                      aria-label={`Use this ${item.label.toLowerCase()}`}
                      onClick={() => use([item])}
                    >
                      Use this
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}

      {state.step === "found" && state.found.notes.length > 0 && (
        <div className="brand-finder-notes">
          <p className="hint">Also found, but images cannot use it as it is:</p>
          <ul>
            {state.found.notes.map((note) => (
              <li key={note} className="hint">
                {note}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** A swatch for a color, the logo itself, or a sample for a font. */
function Sample({ item, preview }: { item: Item; preview: string | undefined }) {
  if (item.key === "logo") {
    return (
      <span className="brand-sample" aria-hidden="true">
        {preview?.startsWith("data:image/") ? <img src={preview} alt="" /> : null}
      </span>
    );
  }
  if (typeof item.value === "string") {
    return (
      <span
        className="brand-sample brand-swatch"
        style={{ background: item.value }}
        aria-hidden="true"
      />
    );
  }
  return (
    <span className="brand-sample brand-font" aria-hidden="true">
      Aa
    </span>
  );
}
