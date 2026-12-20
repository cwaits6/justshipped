// SPDX-License-Identifier: Apache-2.0
// Declarative templates: a `TemplateSpec` (data, never code) turned into the element tree
// Satori draws. Nothing in a spec is evaluated: every value is checked by the SDK's schema and
// read from fixed tables here. Colors are the brand's, fonts the brand's heading or body font,
// and the one path a spec may hold, a picture inside the repository, goes through the same
// confinement as a template file before it is read and reaches Satori as a data URL.
import { Buffer } from "node:buffer";
import { readFile, stat } from "node:fs/promises";
import {
  type BrandToken,
  type SpecBackground,
  type SpecLayout,
  specFields,
  TEMPLATE_SPEC_SUFFIX,
  type TemplateSpec,
  TemplateSpec as TemplateSpecSchema,
  type TextSlot,
} from "@justshipped/sdk";
import { z } from "zod";
import type { TemplateElement } from "./h";
import { confinedPath } from "./paths";
import type { Template, TemplateBrand, TemplateProps } from "./template";
import { BODY_EM, clampWords, clipLines, HEADING_EM } from "./word-clamp";

/** The largest spec file read: a spec is a few kilobytes. */
const MAX_SPEC_BYTES = 256 * 1024;
/** The largest picture a spec may name. */
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;
/** What an uppercase slot adds to a letter's width: capitals' extra width and its letter spacing. */
const UPPERCASE_EM = 0.25;
/** Words past this many characters are not drawn: no layout shows more. */
const MAX_SLOT_CHARS = 2000;

export const isSpecPath = (template: string) =>
  template.toLowerCase().endsWith(TEMPLATE_SPEC_SUFFIX);

/** Checks a spec from a file or a job, with the schema's message when it is refused. */
export function parseSpec(value: unknown, what: string): TemplateSpec {
  const parsed = TemplateSpecSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`${what} is not a valid template: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** Reads `templates/<name>.template.json` (or any spec path inside the repository). */
export async function readSpecFile(cwd: string, template: string): Promise<TemplateSpec> {
  const file = await confinedPath(cwd, template, "Template");
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_SPEC_BYTES) {
    throw new Error(`Template ${template} must be a file of at most ${MAX_SPEC_BYTES} bytes`);
  }
  let json: unknown;
  try {
    json = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new Error(`Template ${template} is not valid JSON`);
  }
  return parseSpec(json, `Template ${template}`);
}

const PICTURE_TYPES: [RegExp, string, (bytes: Uint8Array) => boolean][] = [
  [/\.png$/i, "image/png", (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  [/\.jpe?g$/i, "image/jpeg", (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
];

/**
 * Reads every picture a spec names, through the repository's path checks, as data URLs keyed
 * by path. A picture that is missing, too large, outside the repository or not what its name
 * says fails the render.
 */
export async function specPictures(
  cwd: string,
  spec: TemplateSpec,
): Promise<Record<string, string>> {
  const pictures: Record<string, string> = {};
  for (const layout of Object.values(spec.layouts)) {
    const background = layout.background;
    if (background.type !== "image" || Object.hasOwn(pictures, background.path)) continue;
    const kind = PICTURE_TYPES.find(([pattern]) => pattern.test(background.path));
    if (kind === undefined) throw new Error("Template picture must be a PNG or JPEG");
    const file = await confinedPath(cwd, background.path, "Template picture");
    const info = await stat(file);
    if (!info.isFile() || info.size > MAX_PICTURE_BYTES) {
      throw new Error(`Template picture ${background.path} must be a file of at most 15 MiB`);
    }
    const bytes = new Uint8Array(await readFile(file));
    if (!kind[2](bytes)) {
      throw new Error(`Template picture ${background.path} is not a ${kind[1]} file`);
    }
    pictures[background.path] = `data:${kind[1]};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  return pictures;
}

/** A spec as a template the renderer draws like any other. */
export function specTemplate(spec: TemplateSpec, pictures: Record<string, string>): Template {
  return {
    meta: {
      id: spec.id,
      width: spec.width,
      height: spec.height,
      fields: specFields(spec),
      responsive: spec.responsive,
    },
    render: (props) => drawSpec(spec, pictures, props),
  };
}

/** The layout a size uses: the same thresholds as the shipped templates. */
export function shapeOf(width: number, height: number): keyof TemplateSpec["layouts"] {
  const ratio = width / height;
  return ratio >= 1.4 ? "wide" : ratio <= 0.9 ? "tall" : "square";
}

const PADDING = { tight: 48, normal: 80, roomy: 120 } as const;
const GAP = { tight: 10, normal: 22, roomy: 40 } as const;
const MARK = { small: 40, medium: 56, large: 80 } as const;
const ALIGN = { start: "flex-start", center: "center", end: "flex-end" } as const;
const TEXT_ALIGN = { start: "left", center: "center", end: "right" } as const;

function el(type: string, props: Record<string, unknown>, ...children: unknown[]): TemplateElement {
  const kids = children.filter((child) => child !== null && child !== undefined && child !== "");
  return { type, props: { ...props, children: kids.length === 1 ? kids[0] : kids } };
}

/** The sRGB channels of a brand color. Brand colors are hex, checked by the config schema. */
function rgb(hex: string): [number, number, number] {
  let digits = hex.replace("#", "");
  if (digits.length === 3) digits = [...digits].map((d) => d + d).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(digits)) return [0, 0, 0];
  return [0, 2, 4].map((at) => Number.parseInt(digits.slice(at, at + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function tint(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex);
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 255);
  return `#${[r, g, b, a].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

function over(top: number[], alpha: number, under: number[]): number[] {
  return top.map((channel, index) => channel * alpha + (under[index] ?? 0) * (1 - alpha));
}

function luminance(color: number[]): number {
  const [r = 0, g = 0, b = 0] = color.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: number[], b: number[]): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/**
 * The least opacity of `base` over a picture that keeps every text color at WCAG AA (4.5:1),
 * or at the contrast it has on plain `base` when that is lower: the shipped templates' rule.
 */
function veilFor(base: string, texts: [string, number][]): number {
  const plain = rgb(base);
  for (let alpha = 0.5; alpha < 0.97; alpha += 0.01) {
    const passes = [
      [0, 0, 0],
      [255, 255, 255],
    ].every((picture) => {
      const under = over(plain, alpha, picture);
      return texts.every(([color, opacity]) => {
        const text = rgb(color);
        const wanted = Math.min(4.5, contrast(over(text, opacity, plain), plain));
        return contrast(over(text, opacity, under), under) >= wanted - 0.01;
      });
    });
    if (passes) return alpha;
  }
  return 0.97;
}

function baseToken(background: SpecBackground): BrandToken {
  return background.type === "gradient" ? background.from : background.color;
}

function backgroundStyle(
  layout: SpecLayout,
  brand: TemplateBrand,
  pictures: Record<string, string>,
  backdrop: string | undefined,
): Record<string, unknown> {
  const color = (token: BrandToken) => brand.colors[token];
  const { background } = layout;
  const base = color(baseToken(background));
  const own =
    background.type === "gradient"
      ? `linear-gradient(${background.angle}deg, ${color(background.from)}, ${color(background.to)})`
      : undefined;
  // The release's picture, when the layout draws it and the image has one; else the spec's own.
  let picture: string | undefined;
  let veil: string | undefined;
  if (layout.backdrop && backdrop !== undefined) {
    picture = backdrop;
    const texts: [string, number][] = layout.slots.map((slot) => [
      color(slot.color),
      slot.opacity ?? 1,
    ]);
    const light = veilFor(base, texts);
    const deep = Math.min(0.97, light + 0.14);
    veil = `linear-gradient(180deg, ${tint(base, light)}, ${tint(base, deep)})`;
  } else if (background.type === "image") {
    picture = pictures[background.path];
    veil = `linear-gradient(180deg, ${tint(base, background.veil)}, ${tint(base, background.veil)})`;
  }
  if (picture === undefined) {
    return { backgroundColor: base, ...(own === undefined ? {} : { backgroundImage: own }) };
  }
  const layers = [veil as string, `url(${picture})`];
  return {
    backgroundColor: base,
    backgroundImage: layers.join(", "),
    backgroundSize: "100% 100%, cover",
    backgroundPosition: "0px 0px, center",
    backgroundRepeat: "no-repeat",
  };
}

function slotElement(
  slot: TextSlot,
  layout: SpecLayout,
  brand: TemplateBrand,
  fields: Record<string, string>,
  s: number,
  room: number,
): TemplateElement | null {
  const words = (slot.field === undefined ? slot.text : fields[slot.field]) ?? "";
  if (words.trim() === "") return null;
  const size = slot.size * s;
  const heading = slot.font === "heading";
  return el(
    "div",
    {
      ...(slot.field === undefined ? {} : { "data-field": slot.field }),
      style: {
        display: "block",
        width: "100%",
        ...clipLines(slot.maxLines, size, heading ? 1.1 : 1.4),
        wordBreak: "break-word",
        fontFamily: brand.fonts[slot.font],
        fontWeight: slot.weight === "bold" ? 700 : 400,
        fontSize: size,
        lineHeight: heading ? 1.1 : 1.4,
        letterSpacing: heading ? -size * 0.02 : 0,
        textAlign: TEXT_ALIGN[layout.align],
        ...(slot.uppercase ? { textTransform: "uppercase", letterSpacing: size * 0.08 } : {}),
        color: tint(brand.colors[slot.color], slot.opacity ?? 1),
      },
    },
    // Drawn as text: Satori never reads markup or styles out of a string.
    clampWords(
      [...words].slice(0, MAX_SLOT_CHARS).join(""),
      size,
      room,
      slot.maxLines,
      // Capitals are wider than the average letter, and uppercase adds 0.08 em of spacing each.
      (heading ? HEADING_EM : BODY_EM) + (slot.uppercase ? UPPERCASE_EM : 0),
    ),
  );
}

/** Width over height from which a logo counts as a wordmark. */
const WORDMARK_ASPECT = 1.6;

function markElement(
  layout: SpecLayout,
  brand: TemplateBrand,
  fields: Record<string, string>,
  s: number,
): TemplateElement {
  const size = Math.round(MARK[layout.logo.size] * s);
  const base = baseToken(layout.background);
  const app = fields.app ?? "";
  // A logo much wider than it is tall is a wordmark: drawn at its own proportions, and it
  // already spells the app's name, so the name is not set beside it.
  const wordmark = brand.logo !== undefined && (brand.logoAspect ?? 1) >= WORDMARK_ASPECT;
  const mark = brand.logo
    ? el("img", {
        src: brand.logo,
        alt: "",
        width: wordmark ? Math.round(Math.min(size * (brand.logoAspect ?? 1), size * 6)) : size,
        height: size,
        style: { objectFit: "contain" },
      })
    : el(
        "div",
        {
          style: {
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            width: size,
            height: size,
            borderRadius: size * 0.28,
            backgroundColor: base === "accent" ? brand.colors.ink : brand.colors.accent,
            color: base === "accent" ? brand.colors.accent : brand.colors.ink,
            fontFamily: brand.fonts.heading,
            fontWeight: 700,
            fontSize: size * 0.56,
          },
        },
        ([...(app || ">")][0] ?? ">").toUpperCase(),
      );
  const name =
    layout.logo.withName && app !== "" && !wordmark
      ? el(
          "div",
          {
            "data-field": "app",
            style: {
              display: "flex",
              marginLeft: size * 0.34,
              fontFamily: brand.fonts.heading,
              fontWeight: 700,
              fontSize: size * 0.6,
              color: base === "paper" || base === "accent" ? brand.colors.ink : brand.colors.paper,
            },
          },
          [...app].slice(0, 80).join(""),
        )
      : null;
  const end = layout.logo.position.endsWith("-end");
  return el(
    "div",
    { style: { display: "flex", width: "100%", justifyContent: end ? "flex-end" : "flex-start" } },
    el("div", { style: { display: "flex", alignItems: "center" } }, mark, name),
  );
}

function drawSpec(
  spec: TemplateSpec,
  pictures: Record<string, string>,
  { fields, brand, width, height, backdrop }: TemplateProps,
): TemplateElement {
  const layout = spec.layouts[shapeOf(width, height)];
  // One scale for the whole image, from its area: a 1080 square is 1.
  const s = Math.sqrt(width * height) / 1080;
  const pad = Math.round(PADDING[layout.padding] * s);
  const gap = Math.round(GAP[layout.gap] * s);
  const region = (name: TextSlot["region"]) =>
    layout.slots
      .filter((slot) => slot.region === name)
      .map((slot) => slotElement(slot, layout, brand, fields, s, width - pad * 2))
      .filter((slot) => slot !== null);
  const column = (children: unknown[], grow: boolean) =>
    el(
      "div",
      {
        style: {
          display: "flex",
          flexDirection: "column",
          alignItems: ALIGN[layout.align],
          justifyContent: "center",
          width: "100%",
          gap,
          ...(grow ? { flexGrow: 1 } : {}),
        },
      },
      ...children,
    );
  const position = layout.logo.position;
  const mark = position === "none" ? null : markElement(layout, brand, fields, s);
  const top = [...(position.startsWith("top") ? [mark] : []), ...region("top")];
  const bottom = [...region("bottom"), ...(position.startsWith("bottom") ? [mark] : [])];
  const accent = brand.colors.accent;
  const decoration =
    layout.decoration === "rule"
      ? el("div", {
          style: {
            position: "absolute",
            left: 0,
            bottom: 0,
            width: "100%",
            height: Math.max(4, Math.round(10 * s)),
            backgroundColor: accent,
          },
        })
      : layout.decoration === "bar"
        ? el("div", {
            style: {
              position: "absolute",
              left: 0,
              top: 0,
              width: Math.max(6, Math.round(14 * s)),
              height: "100%",
              backgroundColor: accent,
            },
          })
        : null;
  return el(
    "div",
    {
      style: {
        position: "relative",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        boxSizing: "border-box",
        width: "100%",
        height: "100%",
        padding: pad,
        gap,
        overflow: "hidden",
        fontFamily: brand.fonts.body,
        color: brand.colors.paper,
        ...backgroundStyle(layout, brand, pictures, backdrop),
      },
    },
    decoration,
    top.length > 0 ? column(top, false) : null,
    column(region("middle"), true),
    bottom.length > 0 ? column(bottom, false) : null,
  );
}
