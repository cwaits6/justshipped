// SPDX-License-Identifier: Apache-2.0
// The clip frames never cut words off: long text is drawn whole, at a smaller size.
import { describe, expect, it } from "vitest";
import { defaultTemplateSources } from "./assets";
import { compileTemplate, type TemplateBrand } from "./template";

const BRAND: TemplateBrand = {
  colors: { ink: "#111214", paper: "#f4f4f2", accent: "#3ddc97", primary: "#3ddc97" },
  fonts: { heading: "JetBrains Mono", body: "Inter" },
};

interface Node {
  type: string;
  props: Record<string, unknown> & { children?: unknown; style?: Record<string, unknown> };
}

/** Every element and string in a rendered tree, depth first. */
function* walk(node: unknown): Generator<Node | string> {
  if (typeof node === "string") yield node;
  else if (Array.isArray(node)) for (const child of node) yield* walk(child);
  else if (node && typeof node === "object" && "type" in node) {
    yield node as Node;
    yield* walk((node as Node).props.children);
  }
}

function draw(id: string, fields: Record<string, string>, width: number, height: number) {
  const template = compileTemplate(defaultTemplateSources[id] as string, `${id}.tsx`);
  const items = [...walk(template.render({ fields, brand: BRAND, width, height }))];
  const elements = items.filter((item): item is Node => typeof item !== "string");
  const field = (name: string) => {
    const element = elements.find((item) => item.props["data-field"] === name);
    if (!element) throw new Error(`${id} draws no ${name}`);
    return {
      text: [...walk(element.props.children)].join(""),
      size: element.props.style?.fontSize,
    };
  };
  return { elements, texts: items.filter((item) => typeof item === "string"), field };
}

const SHORT_TITLE = "Streak reminders";
const SHORT_SUMMARY = "Travel without your habits pinging you at 3 a.m.";
const LONG_TITLE =
  "Streaks that forgive a missed day, reminders that follow your time zone, and a calmer home";
const LONG_SUMMARY = [
  "Pebble now keeps your streak alive when you skip a single day, so one busy evening no longer",
  "wipes out months of progress. Reminders move with you when you travel and arrive at the local",
  "time you picked, not the time back home. The home screen groups habits by morning, afternoon",
  "and evening, and the weekly chart shows which days you tend to miss so you can plan around them.",
].join(" ");

/** Each frame, the field its headline is drawn in, and its fields with a short or a long text. */
const FRAMES: Record<
  string,
  { headline: string; fields: (long: boolean) => Record<string, string> }
> = {
  "clip-item": {
    headline: "title",
    fields: (long) => ({
      title: long ? LONG_TITLE : SHORT_TITLE,
      summary: long ? LONG_SUMMARY : SHORT_SUMMARY,
      position: "2 of 3",
      app: "Pebble",
    }),
  },
  "clip-title": {
    headline: "title",
    fields: (long) => ({
      app: "Pebble",
      version: "v2.4.0",
      title: long ? LONG_TITLE : SHORT_TITLE,
    }),
  },
  "clip-outro": {
    headline: "cta",
    fields: (long) => ({
      app: "Pebble",
      version: "v2.4.0",
      site: "pebble.example.com",
      cta: long ? `${LONG_TITLE}. ${LONG_SUMMARY}` : "Get Pebble v2.4.0",
    }),
  },
};

describe("clip frame text", () => {
  it("uses a long title and summary", () => {
    expect(LONG_TITLE.length).toBeGreaterThanOrEqual(90);
    expect(LONG_SUMMARY.length).toBeGreaterThanOrEqual(370);
  });

  for (const [id, frame] of Object.entries(FRAMES)) {
    for (const [width, height] of [
      [1080, 1920],
      [1080, 1080],
    ] as const) {
      it(`${id} at ${width}x${height} draws every word, smaller for long text`, () => {
        const short = draw(id, frame.fields(false), width, height);
        const long = draw(id, frame.fields(true), width, height);
        for (const drawn of [short, long]) {
          for (const element of drawn.elements) {
            expect(element.props.style ?? {}).not.toHaveProperty("lineClamp");
          }
          expect(drawn.texts.join("")).not.toContain("…");
        }
        const fields = frame.fields(true);
        for (const name of ["title", "summary", "cta"]) {
          if (fields[name] !== undefined) expect(long.field(name).text).toBe(fields[name]);
        }
        const full = short.field(frame.headline).size as number;
        const fitted = long.field(frame.headline).size as number;
        expect(fitted).toBeLessThan(full);
        // Never below the readable minimum: 40% of the full size.
        expect(fitted).toBeGreaterThanOrEqual(full * 0.4 - 0.001);
        if (id === "clip-item") {
          const summary = long.field("summary").size as number;
          expect(summary).toBeLessThan(short.field("summary").size as number);
          expect(summary).toBeGreaterThanOrEqual((short.field("summary").size as number) * 0.4);
        }
      });
    }
  }

  it("keeps whole words, with no ellipsis, when text is too long for any readable size", () => {
    const endless = "Pebble remembers every habit you ever tracked ".repeat(80).trim();
    const { field } = draw("clip-item", { title: SHORT_TITLE, summary: endless }, 1080, 1080);
    const { text } = field("summary");
    expect(text.length).toBeLessThan(endless.length);
    expect(endless.startsWith(text)).toBe(true);
    expect(endless[text.length]).toBe(" ");
    expect(text).not.toContain("…");
  });

  it("keeps a caption title with no spaces inside its band, cut to the letters that fit", () => {
    const unspaced = "習慣".repeat(250);
    for (const [width, height] of [
      [1080, 1920],
      [1080, 1080],
    ] as const) {
      const { text, size } = draw("clip-caption", { title: unspaced }, width, height).field(
        "title",
      );
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThan(unspaced.length);
      expect(unspaced.startsWith(text)).toBe(true);
      expect(text).not.toContain("…");
      // The estimate: a wide letter takes a full em, on lines 1.12 high, inside the band.
      const lines = Math.ceil((text.length * (size as number)) / (width - (2 * 64 * width) / 1080));
      const band = height * (height > width * 1.2 ? 0.22 : 0.26);
      expect(lines * (size as number) * 1.12).toBeLessThanOrEqual(band);
    }
  });

  it("draws a frame for a ~20k-character summary with no sentence end in well under a second", () => {
    const huge = "Pebble remembers every habit you ever tracked ".repeat(440).trim();
    expect(huge.length).toBeGreaterThan(20_000);
    for (const [width, height] of [
      [1080, 1920],
      [1080, 1080],
    ] as const) {
      const started = performance.now();
      const { field } = draw("clip-item", { title: LONG_TITLE, summary: huge }, width, height);
      expect(performance.now() - started).toBeLessThan(500);
      const { text } = field("summary");
      expect(huge.startsWith(text)).toBe(true);
      expect(huge[text.length]).toBe(" ");
    }
  });

  it("wraps the screenshot caption instead of cutting it to one line", () => {
    const caption = `${LONG_TITLE} ${LONG_TITLE}`;
    const { elements, texts } = draw(
      "screenshot-frame",
      { image: "data:image/png;base64,AA==", caption },
      1280,
      800,
    );
    for (const element of elements)
      expect(element.props.style ?? {}).not.toHaveProperty("lineClamp");
    expect(texts).toContain(caption);
  });
});
