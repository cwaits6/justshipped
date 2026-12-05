// SPDX-License-Identifier: Apache-2.0
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import satori from "satori";
import { resvgWasm } from "./assets";
import { isElement } from "./h";

export interface RenderFont {
  name: string;
  weight: 400 | 700;
  style: "normal";
  data: Uint8Array;
}

let ready: Promise<void> | undefined;
/** resvg's WASM may be initialized once per process; every caller shares this promise. */
function resvgReady(): Promise<void> {
  ready ??= initWasm(resvgWasm()).catch((error: unknown) => {
    // Another copy of this module in the same process got there first.
    if (!String((error as Error)?.message).includes("Already initialized")) {
      ready = undefined;
      throw error;
    }
  });
  return ready;
}

// The space and quote sit inside the lookahead: outside it they backtrack to nothing and a
// quoted data URL reads as remote.
const REMOTE_URL = /url\((?!\s*['"]?data:)/i;

const isDataUrl = (value: unknown) => typeof value === "string" && /^data:/i.test(value);

/**
 * Satori fetches any image URL it meets: an `<img>` src, an `<image>` href inside an inline
 * `<svg>`, and a `url()` in a style or `tw` class. Images must come in as data URLs so a render
 * never touches the network, not even for a DNS lookup.
 */
export function assertNoRemoteImages(node: unknown): void {
  if (Array.isArray(node)) {
    for (const child of node) assertNoRemoteImages(child);
    return;
  }
  if (!isElement(node)) return;
  const { src, style, children, href, xlinkHref, tw } = node.props;
  if (node.type === "img" && !isDataUrl(src)) {
    throw new Error("Template images must be data URLs: an <img> src is not one");
  }
  if (
    node.type === "image" &&
    [href, xlinkHref].some((link) => link !== undefined && !isDataUrl(link))
  ) {
    throw new Error("Template images must be data URLs: an <image> href is not one");
  }
  if (typeof tw === "string" && REMOTE_URL.test(tw)) {
    throw new Error("Template images must be data URLs: a tw url() is not one");
  }
  if (typeof style === "object" && style !== null) {
    for (const value of Object.values(style)) {
      if (typeof value === "string" && REMOTE_URL.test(value)) {
        throw new Error("Template images must be data URLs: a style url() is not one");
      }
    }
  }
  assertNoRemoteImages(children);
}

/** Where a field's text was drawn: an element a template marked with `data-field`. */
export interface FieldRegion {
  field: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

export async function renderPng(
  element: unknown,
  width: number,
  height: number,
  fonts: RenderFont[],
  regions?: FieldRegion[],
  /** Collects the text no font covers, which draws as the missing glyph. */
  missing?: string[],
): Promise<Uint8Array> {
  assertNoRemoteImages(element);
  const svg = await satori(element as Parameters<typeof satori>[0], {
    width,
    height,
    fonts: fonts.map((font) => ({ ...font, data: font.data.buffer as ArrayBuffer })),
    // Characters no font covers (emoji, for one) draw as the missing glyph. Nothing is fetched.
    loadAdditionalAsset: async (_code: string, segment: string) => {
      missing?.push(segment);
      return [];
    },
    ...(regions === undefined
      ? {}
      : {
          onNodeDetected: (node: {
            left: number;
            top: number;
            width: number;
            height: number;
            props: Record<string, unknown>;
          }) => {
            const field = node.props?.["data-field"];
            if (typeof field !== "string" || !FIELD_NAME.test(field)) return;
            // The first box drawn for a field is its element; text inside it is reported too.
            if (regions.some((region) => region.field === field)) return;
            regions.push({
              field,
              x: Math.round(node.left),
              y: Math.round(node.top),
              width: Math.round(node.width),
              height: Math.round(node.height),
            });
          },
        }),
  });
  await resvgReady();
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: width } });
  try {
    const image = resvg.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    resvg.free();
  }
}
