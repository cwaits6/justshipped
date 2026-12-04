// SPDX-License-Identifier: Apache-2.0
import { BrandConfig, defineRendererPlugin, type RenderJob } from "@justshipped/sdk";
import { z } from "zod";
import { fonts } from "./assets";
import { resolveBrand } from "./brand";
import { type FieldRegion, renderPng } from "./render";
import { loadTemplate } from "./template";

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
  async render(ctx, job, settings) {
    checkSize(job);
    if (
      job.backdrop !== undefined &&
      !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(job.backdrop)
    ) {
      throw new Error("A picture behind the words must be a PNG data URL");
    }
    const template = await loadTemplate(ctx.cwd, job.template);
    const brand = await resolveBrand(ctx.cwd, settings.brand);
    const element = template.render({
      fields: job.fields,
      brand: brand.props,
      width: job.width,
      height: job.height,
      ...(job.backdrop === undefined ? {} : { backdrop: job.backdrop }),
    });
    const regions: FieldRegion[] = [];
    const bytes = await renderPng(
      element,
      job.width,
      job.height,
      [...brand.fonts, ...fonts()],
      regions,
    );
    return { files: [{ path: `${template.meta.id}.png`, bytes }], regions };
  },
});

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
