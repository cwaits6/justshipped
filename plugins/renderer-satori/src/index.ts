// SPDX-License-Identifier: Apache-2.0
import { Buffer } from "node:buffer";
import { BrandConfig, defineRendererPlugin, type RenderJob } from "@justshipped/sdk";
import { z } from "zod";
import { fonts } from "./assets";
import { resolveBrand } from "./brand";
import { aspectOf } from "./image-size";
import { type FieldRegion, renderPng } from "./render";
import { parseSpec, specPictures, specTemplate } from "./spec";
import { starterSpecs } from "./starters";
import { defaultTemplateIds, loadTemplate } from "./template";

export { isSpecPath, parseSpec, shapeOf, specTemplate } from "./spec";
export { starterSpecs } from "./starters";
export {
  compileTemplate,
  defaultTemplateIds,
  defaultTemplates,
  type Template,
  type TemplateBrand,
  type TemplateMeta,
  type TemplateProps,
  templateMeta,
} from "./template";

const SatoriSettings = z.object({
  /** The app's `brand` config. Without it, images use Just Shipped's own look. */
  brand: BrandConfig.optional(),
});
export type SatoriSettings = z.infer<typeof SatoriSettings>;

const MAX_SIDE = 8192;
const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;

/** A screenshot's width over its height, read from its PNG header. */
function screenshotAspect(url: string): number | undefined {
  const head = Buffer.from(url.slice(url.indexOf(",") + 1, url.indexOf(",") + 1 + 64), "base64");
  return aspectOf(new Uint8Array(head), "image/png");
}

function checkSize(job: RenderJob): void {
  for (const side of [job.width, job.height]) {
    if (!Number.isInteger(side) || side < 1 || side > MAX_SIDE) {
      throw new Error(
        `Image size must be whole pixels from 1 to ${MAX_SIDE}, got ${job.width}x${job.height}`,
      );
    }
  }
}

/** Renders a template plus text fields into a PNG. */
export const satoriRenderer = defineRendererPlugin({
  id: "satori",
  kind: "renderer",
  version: "0.0.0",
  settings: SatoriSettings,
  // Draws `*.template.json` files and `RenderJob.spec`. The clip and screenshot templates are
  // drawn by other stages, so only the image templates are offered to build on.
  templateSpecs: {
    builtIn: defaultTemplateIds.filter((id) => id === "feature-card" || id === "release-summary"),
    starters: starterSpecs(),
  },
  async render(ctx, job, settings) {
    checkSize(job);
    if (
      job.backdrop !== undefined &&
      !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(job.backdrop)
    ) {
      throw new Error("A picture behind the words must be a PNG data URL");
    }
    if (job.screenshot !== undefined && !PNG_DATA_URL.test(job.screenshot)) {
      throw new Error("A screenshot must be a PNG data URL");
    }
    // An unsaved spec the studio previews is checked as a file's would be, and drawn instead.
    const template =
      job.spec === undefined
        ? await loadTemplate(ctx.cwd, job.template)
        : await (async () => {
            const spec = parseSpec(job.spec, "The template");
            return specTemplate(spec, await specPictures(ctx.cwd, spec));
          })();
    const brand = await resolveBrand(ctx.cwd, settings.brand);
    const element = template.render({
      fields: job.fields,
      brand: brand.props,
      width: job.width,
      height: job.height,
      ...(job.backdrop === undefined ? {} : { backdrop: job.backdrop }),
      // Only a template that lists `screenshot` in its meta.fields gets one.
      ...(job.screenshot === undefined || !template.meta.fields.includes("screenshot")
        ? {}
        : { screenshot: job.screenshot, screenshotAspect: screenshotAspect(job.screenshot) }),
    });
    const regions: FieldRegion[] = [];
    const missing: string[] = [];
    const bytes = await renderPng(
      element,
      job.width,
      job.height,
      [...brand.fonts, ...fonts(), ...brand.fallback],
      regions,
      missing,
    );
    const points = codePoints(missing);
    if (points.length > 0) {
      ctx.logger.warn(
        `satori: no font has ${points.join(", ")}, so the ${template.meta.id} image draws ${points.length === 1 ? "it" : "them"} as the missing glyph. Add a font that has ${points.length === 1 ? "it" : "them"} to brand.fonts.fallback.`,
      );
    }
    return { files: [{ path: `${template.meta.id}.png`, bytes }], regions };
  },
});

/** At most this many characters are named in the missing-glyph warning. */
const MAX_NAMED = 8;

/**
 * The characters of text no font covers, as `U+65E5` code points: never the text itself, which
 * may come from the model or from collected changes.
 */
function codePoints(segments: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const segment of segments) {
    for (const char of segment) {
      if (/\s/u.test(char)) continue;
      seen.add(`U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`);
    }
  }
  const named = [...seen];
  return named.length > MAX_NAMED
    ? [...named.slice(0, MAX_NAMED), `${named.length - MAX_NAMED} more`]
    : named;
}

export interface RenderSidecar {
  template: string;
  fields: Record<string, string>;
  width: number;
  height: number;
  /** Changes when the brand's colors, fonts or logo change, so stale images can be found. */
  brandHash: string;
}

/**
 * The sidecar JSON written next to an image: enough to render it again without the AI.
 * `cwd` is only read when `settings.brand` names font or logo files.
 */
export async function renderSidecar(
  job: RenderJob,
  settings: SatoriSettings = {},
  cwd = ".",
): Promise<RenderSidecar> {
  const brand = await resolveBrand(cwd, settings.brand);
  return {
    template: job.template,
    fields: { ...job.fields },
    width: job.width,
    height: job.height,
    brandHash: brand.hash,
  };
}
