// SPDX-License-Identifier: Apache-2.0
// The image cards never end a word with "…" in the middle of it: text that runs past its lines
// is cut at a whole word instead of by character.
import { describe, expect, it } from "vitest";
import { defaultTemplateSources } from "./assets";
import { specTemplate } from "./spec";
import { starterSpecs } from "./starters";
import { compileTemplate, type Template, type TemplateBrand } from "./template";
import { BODY_EM, clampWords, clipLines, HEADING_EM } from "./word-clamp";

const BRAND: TemplateBrand = {
  colors: { ink: "#111214", paper: "#f4f4f2", accent: "#3ddc97", primary: "#3ddc97" },
  fonts: { heading: "JetBrains Mono", body: "Inter" },
};

interface Node {
  type: string;
  props: Record<string, unknown> & { children?: unknown; style?: Record<string, unknown> };
}

function* walk(node: unknown): Generator<Node | string> {
  if (typeof node === "string") yield node;
  else if (Array.isArray(node)) for (const child of node) yield* walk(child);
  else if (node && typeof node === "object" && "type" in node) {
    yield node as Node;
    yield* walk((node as Node).props.children);
  }
}

const SUMMARY =
  "Save each shipped bundle to a branch so your site and roundup can still find it, or build the site straight from your Releases.";
const LONG_SUMMARY = `${SUMMARY} ${SUMMARY} ${SUMMARY}`;
const LONG_TITLE =
  "Streaks that forgive a missed day, reminders that follow your time zone, and a calmer home screen for everyone";

const SIZES = [
  [1200, 630],
  [1080, 1080],
  [1080, 1920],
] as const;

/** Only a one-line version number may still use Satori's clamp: it has no words to cut. */
function noClamp(item: Node) {
  const clamp = item.props.style?.lineClamp;
  expect(clamp === undefined || clamp === 1).toBe(true);
}

/** Whether `text` (ending in "…") is `source` cut after a whole word, less its trailing punctuation. */
function endsOnWord(source: string, text: string) {
  const kept = text.slice(0, -1);
  return source.startsWith(kept) && /^[,;:.\-–—!?]*(\s|$)/.test(source.slice(kept.length));
}

/** Each data-field's text, with whether it was cut: it must be a whole-word prefix of its source. */
function expectWholeWords(
  template: Template,
  fields: Record<string, string>,
  w: number,
  h: number,
) {
  const tree = template.render({ fields, brand: BRAND, width: w, height: h });
  let cut = 0;
  for (const item of walk(tree)) {
    if (typeof item === "string") continue;
    noClamp(item);
    const name = item.props["data-field"];
    if (typeof name !== "string" || fields[name] === undefined) continue;
    const text = [...walk(item.props.children)].join("");
    if (!text.endsWith("…")) {
      expect(text).toBe(fields[name]);
      continue;
    }
    cut++;
    expect(endsOnWord(fields[name] as string, text)).toBe(true);
  }
  return cut;
}

function builtin(id: string): Template {
  return compileTemplate(defaultTemplateSources[id] as string, `${id}.tsx`);
}

describe("clampWords", () => {
  it("leaves text that fits alone", () => {
    expect(clampWords("Streak reminders", 30, 600, 2, BODY_EM)).toBe("Streak reminders");
  });

  it("cuts at a whole word and adds an ellipsis", () => {
    const text = clampWords(SUMMARY, 22, 480, 2, BODY_EM);
    expect(text.endsWith("…")).toBe(true);
    expect(endsOnWord(SUMMARY, text)).toBe(true);
    expect(text).not.toMatch(/[,;:.\s]…$/);
  });

  it("keeps only the letters that fit of a single word wider than the room", () => {
    const text = clampWords("Supercalifragilisticexpialidocious", 40, 200, 1, HEADING_EM);
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBeLessThan(10);
  });

  it("gives a height clip, never a character clamp", () => {
    expect(clipLines(3, 20, 1.5)).toEqual({ maxHeight: 90, overflow: "hidden" });
  });
});

describe("built-in templates end text on a whole word", () => {
  const cases: [string, Record<string, string>][] = [
    ["panel", {}],
    ["poster", { variant: "poster" }],
    ["minimal", { variant: "minimal" }],
    ["poster", { variant: "poster", emphasis: "bold" }],
  ];
  for (const [name, extra] of cases) {
    for (const [w, h] of SIZES) {
      it(`feature-card ${name}${extra.emphasis ? " (bold)" : ""} at ${w}x${h}`, () => {
        const fields = {
          title: LONG_TITLE,
          summary: LONG_SUMMARY,
          version: "v2.4.0",
          app: "Pebble",
          ...extra,
        };
        expect(expectWholeWords(builtin("feature-card"), fields, w, h)).toBeGreaterThan(0);
      });
    }
  }

  it("cuts the reported summary on a whole word, as a poster at 1200x630", () => {
    const fields = {
      title: "Bundles on a branch",
      summary: SUMMARY,
      app: "Pebble",
      version: "v2",
      variant: "poster",
    };
    const tree = builtin("feature-card").render({ fields, brand: BRAND, width: 1200, height: 630 });
    const summary = [...walk(tree)].find(
      (item): item is Node => typeof item !== "string" && item.props["data-field"] === "summary",
    );
    const text = [...walk(summary?.props.children)].join("");
    expect(text.endsWith("…")).toBe(true);
    expect(text).not.toMatch(/straigh…$/);
    expect(endsOnWord(SUMMARY, text)).toBe(true);
  });

  it("draws short text exactly as given, with no height clip needed", () => {
    const fields = {
      title: "Streak reminders",
      summary: "Calmer mornings.",
      version: "v1",
      app: "Pebble",
    };
    expect(expectWholeWords(builtin("feature-card"), fields, 1080, 1080)).toBe(0);
    expect(expectWholeWords(builtin("release-summary"), fields, 1200, 675)).toBe(0);
  });

  it("feature-card with a screenshot", () => {
    for (const [w, h] of SIZES) {
      for (const aspect of [0.46, 1.6]) {
        const tree = builtin("feature-card").render({
          fields: { title: LONG_TITLE, summary: LONG_SUMMARY, app: "Pebble", version: "v2" },
          brand: BRAND,
          width: w,
          height: h,
          screenshot: "data:image/png;base64,AA==",
          screenshotAspect: aspect,
        });
        for (const item of walk(tree)) {
          if (typeof item === "string") continue;
          noClamp(item);
          const name = item.props["data-field"];
          if (name !== "title" && name !== "summary") continue;
          const text = [...walk(item.props.children)].join("");
          const source = name === "title" ? LONG_TITLE : LONG_SUMMARY;
          if (text.endsWith("…")) expect(endsOnWord(source, text)).toBe(true);
          else expect(text).toBe(source);
        }
      }
    }
  });

  const RELEASE = {
    app: "Pebble",
    version: "v2.4.0",
    title: LONG_TITLE,
    summary: LONG_SUMMARY,
    item1: LONG_SUMMARY,
    item2: LONG_TITLE,
    item3: LONG_SUMMARY,
  };
  for (const variant of ["list", "spotlight", "cards"]) {
    for (const bold of [false, true]) {
      for (const [w, h] of [
        [1200, 675],
        [1080, 1080],
        [1080, 1920],
      ] as const) {
        it(`release-summary ${variant}${bold ? " (bold)" : ""} at ${w}x${h}`, () => {
          const fields = { ...RELEASE, variant, ...(bold ? { emphasis: "bold" } : {}) };
          expect(expectWholeWords(builtin("release-summary"), fields, w, h)).toBeGreaterThan(0);
          // Without items the list shows the title and summary.
          const bare = { ...fields, item1: "", item2: "", item3: "" };
          expectWholeWords(builtin("release-summary"), bare, w, h);
        });
      }
    }
  }

  it("screenshot-frame draws its caption without a character clamp", () => {
    const tree = builtin("screenshot-frame").render({
      fields: { image: "data:image/png;base64,AA==", caption: LONG_SUMMARY },
      brand: BRAND,
      width: 1280,
      height: 800,
    });
    for (const item of walk(tree)) {
      if (typeof item !== "string") noClamp(item);
    }
  });
});

describe("custom specs end text on a whole word", () => {
  for (const spec of starterSpecs()) {
    for (const [w, h] of SIZES) {
      it(`${spec.id} at ${w}x${h}`, () => {
        const template = specTemplate(spec, {});
        const fields = {
          title: LONG_TITLE,
          summary: LONG_SUMMARY,
          version: "v2.4.0",
          app: "Pebble",
        };
        expectWholeWords(template, fields, w, h);
      });
    }
  }

  it("allows for wider capitals and letter spacing in an uppercase slot", () => {
    const [card] = starterSpecs();
    if (card === undefined) throw new Error("no starter");
    const drawn = (uppercase: boolean) => {
      const slot = {
        field: "summary",
        region: "top",
        font: "body",
        size: 30,
        weight: "regular",
        color: "paper",
        maxLines: 2,
        uppercase,
      } as const;
      const layouts = Object.fromEntries(
        Object.entries(card.layouts).map(([shape, layout]) => [
          shape,
          { ...layout, slots: [slot] },
        ]),
      ) as typeof card.layouts;
      const template = specTemplate({ ...card, layouts }, {});
      const fields = { summary: LONG_SUMMARY };
      const tree = template.render({ fields, brand: BRAND, width: 1080, height: 1080 });
      const node = [...walk(tree)].find(
        (item): item is Node => typeof item !== "string" && item.props["data-field"] === "summary",
      );
      return [...walk(node?.props.children)].join("");
    };
    const upper = drawn(true);
    const plain = drawn(false);
    expect(upper.endsWith("…")).toBe(true);
    expect(endsOnWord(LONG_SUMMARY, upper)).toBe(true);
    expect(upper.length).toBeLessThan(plain.length);
  });
});
