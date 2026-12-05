// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * A declarative image template: `templates/<name>.template.json` in the app's repository.
 *
 * It is data only, read by the renderer and never run: no expressions, no code, no URLs. Colors
 * are the brand's own tokens (the hex values live in the `brand` config), fonts are the brand's
 * heading or body font, sizes are clamped, and the only path it may hold is a picture inside the
 * repository, which the renderer reads through its path checks. Text from a release is drawn as
 * text in the slots the template names.
 */

/** The format of the file. A renderer refuses a format it does not know. */
export const TEMPLATE_SPEC_FORMAT = 1;

const Slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "must be lowercase letters, digits and dashes");

/** One of the brand's colors, by its role. The brand config holds the values. */
export const BrandToken = z.enum(["ink", "paper", "accent", "primary"]);
export type BrandToken = z.infer<typeof BrandToken>;

/** A field of the render job, such as `title`: never a path or an expression. */
const SpecField = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/, "must be a field name such as title");

/** Fixed words in the template itself, such as "New in". No control or invisible characters. */
const FixedText = z
  .string()
  .min(1)
  .max(80)
  .regex(
    /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u,
    "must be plain text without control or invisible characters",
  );

/**
 * A picture inside the repository: a relative path of plain segments ending in .png or .jpg.
 * No scheme, no leading slash, no `..`; the renderer also refuses a symlink out of the repo.
 */
export const RepoImagePath = z
  .string()
  .max(240)
  .regex(
    /^[A-Za-z0-9_][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_][A-Za-z0-9._-]*)*\.(?:png|jpe?g)$/i,
    "must be a .png or .jpg path inside the repository, such as brand/background.png",
  );

/** One run of words: a field of the job, or fixed words. */
export const TextSlot = z
  .strictObject({
    /** The job field drawn here: `title`, `summary`, `version`, `app`, ... */
    field: SpecField.optional(),
    /** Fixed words drawn here instead of a field. */
    text: FixedText.optional(),
    /** Where the words sit: the top, the middle (which takes the free space) or the bottom. */
    region: z.enum(["top", "middle", "bottom"]),
    font: z.enum(["heading", "body"]),
    /** In pixels on a 1080 × 1080 image; scaled with the image's area. */
    size: z.number().int().min(12).max(240),
    weight: z.enum(["regular", "bold"]),
    color: BrandToken,
    /** How strongly the color is drawn, from 0.5 (muted) to 1. */
    opacity: z.number().min(0.5).max(1).optional(),
    /** Longer text ends with an ellipsis after this many lines. */
    maxLines: z.number().int().min(1).max(8),
    uppercase: z.boolean().optional(),
  })
  .refine(
    (slot) => (slot.field === undefined) !== (slot.text === undefined),
    "a slot draws either a field or fixed text, not both",
  );
export type TextSlot = z.infer<typeof TextSlot>;

export const SpecBackground = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("solid"), color: BrandToken }),
  z.strictObject({
    type: z.literal("gradient"),
    from: BrandToken,
    to: BrandToken,
    /** Degrees, as in CSS: 180 runs top to bottom. */
    angle: z.number().int().min(0).max(360),
  }),
  z.strictObject({
    type: z.literal("image"),
    /** A picture inside the repository, drawn to cover the image. */
    path: RepoImagePath,
    /** The veil over the picture, in this color, so the words stay readable. */
    color: BrandToken,
    veil: z.number().min(0).max(0.95),
  }),
]);
export type SpecBackground = z.infer<typeof SpecBackground>;

/** How one shape of image (wide, square or tall) is laid out. */
export const SpecLayout = z.strictObject({
  background: SpecBackground,
  /**
   * Draw the image's picture behind the words (`images/backdrops/`) when it has one, under a
   * veil of the background color. Without a picture, the background alone.
   */
  backdrop: z.boolean(),
  padding: z.enum(["tight", "normal", "roomy"]),
  /** Space between runs of words. */
  gap: z.enum(["tight", "normal", "roomy"]),
  align: z.enum(["start", "center", "end"]),
  logo: z.strictObject({
    position: z.enum(["top-start", "top-end", "bottom-start", "bottom-end", "none"]),
    size: z.enum(["small", "medium", "large"]),
    /** The app's name (the `app` field) beside the mark. */
    withName: z.boolean(),
  }),
  /** One accent shape: none, a rule along the bottom edge, or a bar down the start edge. */
  decoration: z.enum(["none", "rule", "bar"]),
  slots: z.array(TextSlot).min(1).max(8),
});
export type SpecLayout = z.infer<typeof SpecLayout>;

export const TemplateSpec = z.strictObject({
  format: z.literal(TEMPLATE_SPEC_FORMAT),
  /** Names the image files, like a code template's `meta.id`. */
  id: Slug,
  /** What the studio calls it. */
  name: z
    .string()
    .min(1)
    .max(60)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, "must be plain text"),
  /** The shipped template it was made from, if any. Shown only. */
  basedOn: Slug.optional(),
  /** Its own size: drawn at this size everywhere unless it is responsive. */
  width: z.number().int().min(200).max(4096),
  height: z.number().int().min(200).max(4096),
  /** Drawn at each platform's size, with the layout for that shape. */
  responsive: z.boolean(),
  /** Wide is 1.4:1 or wider, tall is 0.9:1 or taller, square everything between. */
  layouts: z.strictObject({ wide: SpecLayout, square: SpecLayout, tall: SpecLayout }),
});
export type TemplateSpec = z.infer<typeof TemplateSpec>;

/** The file name ending that marks a declarative template. */
export const TEMPLATE_SPEC_SUFFIX = ".template.json";

/** The fields a spec reads, in the order its layouts first name them. */
export function specFields(spec: TemplateSpec): string[] {
  const fields = new Set<string>();
  for (const layout of [spec.layouts.wide, spec.layouts.square, spec.layouts.tall]) {
    for (const slot of layout.slots) if (slot.field !== undefined) fields.add(slot.field);
    if (layout.logo.position !== "none") fields.add("app");
  }
  return [...fields];
}
