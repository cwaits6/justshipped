// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { transform } from "sucrase";
import { z } from "zod";
import { defaultTemplateSources } from "./assets";
import { Fragment, h } from "./h";
import { confinedPath } from "./paths";
import { isSpecPath, readSpecFile, specPictures, specTemplate } from "./spec";

/** What a template's default function receives as `brand`. */
export interface TemplateBrand {
  colors: { ink: string; paper: string; accent: string; primary: string };
  /** Font family names, ready for `fontFamily`. */
  fonts: { heading: string; body: string };
  /** The app's logo as a data URL, when the app set one. */
  logo?: string;
  /**
   * The logo's width over its height, when it can be read. A logo much wider than tall (about 1.6
   * and up) is a wordmark that already spells the app's name: draw it at its own proportions and
   * leave the name out beside it.
   */
  logoAspect?: number;
}

export interface TemplateProps {
  fields: Record<string, string>;
  brand: TemplateBrand;
  /** The size the image is drawn at, in pixels, so a template can lay itself out for it. */
  width: number;
  height: number;
  /**
   * A picture to draw full-bleed behind the content, as a PNG data URL, when the image has one.
   * A template that ignores it draws as it always did.
   */
  backdrop?: string | undefined;
  /**
   * A screenshot of the feature the image shows, as a PNG data URL, when it has one, and its
   * width over its height. A template that ignores it draws as it always did.
   */
  screenshot?: string | undefined;
  screenshotAspect?: number | undefined;
}

const TemplateMeta = z.object({
  // The id names the output file, so it stays a plain slug.
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be lowercase letters, digits and dashes"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  fields: z.array(z.string()),
  /**
   * The template reads `width` and `height` and lays itself out for them, so it is drawn at each
   * platform's size. Without it, it is drawn at its own `width` and `height` everywhere.
   */
  responsive: z.boolean().optional(),
  /**
   * The layouts the template draws, chosen with the `variant` field; the first is the default.
   * The art director picks from them, so each is a plain slug.
   */
  variants: z
    .array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/, "must be lowercase letters, digits and dashes"))
    .optional(),
});
export type TemplateMeta = z.infer<typeof TemplateMeta>;

export interface Template {
  meta: TemplateMeta;
  render(props: TemplateProps): unknown;
}

/**
 * Globals a template has no use for: the process, the file system through `require`, and the
 * network. They are shadowed as `undefined` so a template stays a pure function of its props.
 */
const SHADOWED_GLOBALS = [
  "process",
  "Buffer",
  "global",
  "globalThis",
  "self",
  "window",
  "fetch",
  "XMLHttpRequest",
  "WebSocket",
  "EventSource",
  "Bun",
  "Deno",
] as const;

/**
 * Transpiles a template and evaluates it with `h`, `Fragment` and a module shell in scope, with
 * `require` and `import()` refused and the globals in `SHADOWED_GLOBALS` hidden. Templates are
 * trusted code from the app's own repository: the narrow scope keeps them self-contained, it is
 * not a sandbox.
 */
export function compileTemplate(source: string, filename: string): Template {
  let code: string;
  try {
    code = transform(source, {
      transforms: ["typescript", "jsx", "imports"],
      jsxPragma: "h",
      jsxFragmentPragma: "Fragment",
      production: true,
      filePath: filename,
    }).code;
  } catch (error) {
    throw new Error(`Template ${filename} does not parse: ${(error as Error).message}`);
  }
  const module: { exports: Record<string, unknown> } = { exports: {} };
  const noImports = (name: string) => {
    throw new Error(`Template ${filename} imports "${name}": templates cannot import modules`);
  };
  try {
    new Function("h", "Fragment", "exports", "module", "require", ...SHADOWED_GLOBALS, code)(
      h,
      Fragment,
      module.exports,
      module,
      noImports,
    );
  } catch (error) {
    const message = (error as Error).message;
    throw new Error(
      message.startsWith("Template ") ? message : `Template ${filename} failed to load: ${message}`,
    );
  }
  const meta = TemplateMeta.safeParse(module.exports.meta);
  if (!meta.success) {
    throw new Error(
      `Template ${filename} must export meta { id, width, height, fields }: ${z.prettifyError(meta.error)}`,
    );
  }
  const render = module.exports.default;
  if (typeof render !== "function") {
    throw new Error(`Template ${filename} must export a default function`);
  }
  return { meta: meta.data, render: render as Template["render"] };
}

/** The ids of the templates that ship with the renderer. */
export const defaultTemplateIds: readonly string[] = Object.keys(defaultTemplateSources);

const compiledDefaults = new Map<string, Template>();
function loadDefault(id: string): Template {
  let template = compiledDefaults.get(id);
  if (!template) {
    template = compileTemplate(defaultTemplateSources[id] as string, `${id}.tsx`);
    compiledDefaults.set(id, template);
  }
  return template;
}

/** The `meta` of each shipped template, so a caller can build a job at the intended size. */
export function defaultTemplates(): TemplateMeta[] {
  return defaultTemplateIds.map((id) => loadDefault(id).meta);
}

/**
 * `template` is a shipped template id, a `.tsx`/`.jsx` path relative to the repository, or a
 * declarative `.template.json` path, which is read as data and never run.
 */
export async function loadTemplate(cwd: string, template: string): Promise<Template> {
  if (Object.hasOwn(defaultTemplateSources, template)) return loadDefault(template);
  if (isSpecPath(template)) {
    const spec = await readSpecFile(cwd, template);
    return specTemplate(spec, await specPictures(cwd, spec));
  }
  if (!/\.[jt]sx$/.test(template)) {
    throw new Error(
      `Unknown template ${JSON.stringify(template)}: use one of ${defaultTemplateIds.join(", ")}, a .tsx or .jsx path inside the repository, or a .template.json path`,
    );
  }
  const file = await confinedPath(cwd, template, "Template");
  return compileTemplate(await readFile(file, "utf8"), template);
}

/**
 * The `meta` of a shipped template or a template file in the repository, so a caller can tell
 * the size it is drawn at and whether it fits any size.
 */
export async function templateMeta(cwd: string, template: string): Promise<TemplateMeta> {
  return (await loadTemplate(cwd, template)).meta;
}
