// SPDX-License-Identifier: Apache-2.0
// Settings → Image templates: the templates a release's images are drawn with, and the editor
// for declarative ones (`templates/<name>.template.json`). A declarative template is data the
// renderer reads, never code: every value is checked against the SDK's `TemplateSpec` here,
// before it is drawn or written, and again by the renderer when it draws. The studio writes
// only inside the repository's `templates/` folder, never through a symlink, and only when the
// person saves; a preview saves nothing.
import { Buffer } from "node:buffer";
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  brand as defaultBrand,
  EMAIL_IMAGE_SIZE,
  IMAGE_SIZES,
  isBackdropPath,
  POST_IMAGE_SIZE,
  safeJoin,
  withBackdrop,
} from "@justshipped/core";
import {
  type RendererPlugin,
  type RenderJob,
  TEMPLATE_SPEC_SUFFIX,
  TemplateSpec,
} from "@justshipped/sdk";
import { z } from "zod";
import { bundleFile, holdsSecret, listBundles, locateBundle } from "./bundles";
import { configFile, patchConfig } from "./config";
import { HttpError } from "./errors";
import { brandFileStamps, drawing, type ImagePreview, recall, remember, Sidecar } from "./preview";
import type { Studio } from "./studio";

/** The folder, relative to the repository, the studio saves templates in. */
export const TEMPLATES_FOLDER = "templates";
/** A template's name: its file is `templates/<name>.template.json`. */
const TEMPLATE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** The most template files listed. */
const MAX_LISTED = 200;
/** The largest template file read. */
const MAX_SPEC_BYTES = 256 * 1024;
const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;

/** Words to preview a template with when the project has no release with an image yet. */
const PLACEHOLDER_WORDS: Record<string, string> = {
  title: "Your headline goes here",
  summary: "A supporting line that says what changed and why it matters.",
  version: "1.0.0",
  item1: "The first thing that is new",
  item2: "The second thing that is new",
  item3: "The third thing that is new",
};

export const TemplateName = z
  .string()
  .regex(TEMPLATE_NAME, "must be lowercase letters, digits and dashes, such as launch-card");

export const TemplatePreviewRequest = z.strictObject({
  spec: TemplateSpec,
  width: z.number().int().min(200).max(4096),
  height: z.number().int().min(200).max(4096),
});
export type TemplatePreviewRequest = z.infer<typeof TemplatePreviewRequest>;

export const SaveTemplateRequest = z.strictObject({
  spec: TemplateSpec,
  /**
   * The file's text the person reviewed the change against, `null` for a new file. A file that
   * changed since is not overwritten.
   */
  base: z.string().max(MAX_SPEC_BYTES).nullable(),
  /** Also list it in `outputs.social.image_templates`, so new images can use it. */
  addToConfig: z.boolean().optional(),
  /** List it first: the template new images are drawn with. */
  main: z.boolean().optional(),
});
export type SaveTemplateRequest = z.infer<typeof SaveTemplateRequest>;

export interface TemplateEntry {
  /** The name to open it by in the editor; absent for one the editor cannot open. */
  name?: string;
  /** Relative to the repository. */
  path: string;
  kind: "spec" | "code";
  /** What the template calls itself, for a spec that can be read. */
  title?: string;
  /** Listed in `outputs.social.image_templates`. */
  listed: boolean;
  /** The first listed: new images are drawn with it. */
  main: boolean;
  /** Why a spec cannot be opened, in plain words. */
  problem?: string;
}

export interface TemplateSize {
  key: string;
  label: string;
  width: number;
  height: number;
}

export interface TemplatesStatus {
  folder: string;
  /** The renderer draws declarative templates. Without it, nothing here can be previewed. */
  supported: boolean;
  builtIn: string[];
  /** Specs to start a new template from (the studio's **Duplicate**). */
  starters: TemplateSpec[];
  templates: TemplateEntry[];
  sizes: TemplateSize[];
  /** The brand the templates draw with: values only, set in Settings → Brand. */
  brand: {
    colors: { ink: string; paper: string; accent: string; primary: string };
    fonts: { heading: string; body: string };
    logo: boolean;
  };
}

export interface TemplateFile {
  name: string;
  path: string;
  spec: TemplateSpec;
  /** The file's text as it is, so the person can see exactly what a save changes. */
  text: string;
}

export interface SavedTemplate {
  path: string;
  created: boolean;
  /** The config file, relative to the repository, when the save changed it. */
  config?: string;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** The renderer that draws declarative templates, if any. */
function specRenderer(studio: Studio): RendererPlugin | undefined {
  return studio.renderers.find((renderer) => renderer.templateSpecs !== undefined);
}

export const templatePath = (name: string) => `${TEMPLATES_FOLDER}/${name}${TEMPLATE_SPEC_SUFFIX}`;

function checkName(studio: Studio, name: string): string {
  const parsed = TemplateName.safeParse(name);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "A template's name is lowercase letters, digits and dashes, such as launch-card.",
    );
  }
  if (specRenderer(studio)?.templateSpecs?.builtIn.includes(name)) {
    throw new HttpError(400, "That name belongs to a built-in template. Pick another one.");
  }
  return parsed.data;
}

/** The sizes images are drawn at, each once, named by the places that use it. */
function sizes(): TemplateSize[] {
  const named: [string, { width: number; height: number }][] = [
    ...Object.entries(IMAGE_SIZES),
    ["blog", POST_IMAGE_SIZE],
    ["newsletter", EMAIL_IMAGE_SIZE],
  ];
  const labels: Record<string, string> = {
    x: "X",
    bluesky: "Bluesky",
    mastodon: "Mastodon",
    threads: "Threads",
    linkedin: "LinkedIn",
    instagram: "Instagram",
    facebook: "Facebook",
    producthunt: "Product Hunt",
    blog: "Blog post",
    newsletter: "Newsletter",
  };
  const bySize = new Map<string, TemplateSize>();
  bySize.set("1080x1080", { key: "square", label: "Square", width: 1080, height: 1080 });
  for (const [key, size] of named) {
    const at = `${size.width}x${size.height}`;
    const known = bySize.get(at);
    const label = labels[key] ?? key;
    if (known === undefined) bySize.set(at, { key, label, ...size });
    else known.label = `${known.label}, ${label}`;
  }
  return [...bySize.values()];
}

function brandOf(studio: Studio): TemplatesStatus["brand"] {
  const { brand } = studio.config;
  const accent = brand.colors?.accent ?? brand.colors?.primary ?? defaultBrand.colors.mint;
  return {
    colors: {
      ink: brand.colors?.ink ?? defaultBrand.colors.ink,
      paper: brand.colors?.paper ?? defaultBrand.colors.paper,
      accent,
      primary: brand.colors?.primary ?? accent,
    },
    fonts: {
      heading: brand.fonts?.heading?.name ?? defaultBrand.fonts.mono.family,
      body: brand.fonts?.body?.name ?? defaultBrand.fonts.body.family,
    },
    logo: brand.logo !== undefined,
  };
}

/**
 * A template file in the repository's `templates/` folder: no folder on the way and not the
 * file itself may be a link, so a read or write cannot be carried outside the repository.
 */
async function templateFile(
  studio: Studio,
  rel: string,
): Promise<{ path: string; exists: boolean }> {
  try {
    return await bundleFile(studio.cwd, rel);
  } catch {
    throw new HttpError(
      400,
      "The templates folder or this template is a link or not a file, so the studio does not use it.",
    );
  }
}

async function readSpec(
  studio: Studio,
  rel: string,
): Promise<{ spec: TemplateSpec; text: string }> {
  const file = await templateFile(studio, rel);
  if (!file.exists) throw new HttpError(404, "There is no template by that name.");
  const text = await readFile(file.path, "utf8");
  if (text.length > MAX_SPEC_BYTES) throw new HttpError(400, "This template file is too large.");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new HttpError(400, "This template file is not valid JSON.");
  }
  const parsed = TemplateSpec.safeParse(json);
  if (!parsed.success) {
    throw new HttpError(
      400,
      "This template file has settings the studio cannot read. Fix it in the file, or start a new template.",
    );
  }
  return { spec: parsed.data, text };
}

/** Every image template: the config's, and the declarative ones in `templates/`. */
export async function listTemplates(studio: Studio): Promise<TemplatesStatus> {
  const renderer = specRenderer(studio);
  const listed = studio.config.outputs.social.image_templates;
  const entries = new Map<string, TemplateEntry>();
  const prefix = `${TEMPLATES_FOLDER}/`;
  let names: string[] = [];
  try {
    const folder = join(studio.cwd, TEMPLATES_FOLDER);
    if (!(await lstat(folder)).isSymbolicLink()) {
      names = (await readdir(folder, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && entry.name.endsWith(TEMPLATE_SPEC_SUFFIX))
        .map((entry) => entry.name)
        .sort()
        .slice(0, MAX_LISTED);
    }
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  for (const file of names) {
    const name = file.slice(0, -TEMPLATE_SPEC_SUFFIX.length);
    const path = `${prefix}${file}`;
    const entry: TemplateEntry = {
      path,
      kind: "spec",
      listed: listed.includes(path),
      main: listed[0] === path,
    };
    if (TEMPLATE_NAME.test(name)) {
      try {
        const { spec } = await readSpec(studio, path);
        entry.name = name;
        entry.title = spec.name;
      } catch (error) {
        entry.problem =
          error instanceof HttpError ? error.message : "This template file cannot be read.";
      }
    } else {
      entry.problem = "Its file name is not a template name the studio can open.";
    }
    entries.set(path, entry);
  }
  for (const [index, path] of listed.entries()) {
    if (entries.has(path)) continue;
    const spec = path.toLowerCase().endsWith(TEMPLATE_SPEC_SUFFIX);
    const code = /\.[jt]sx$/i.test(path);
    if (!spec && !code) continue;
    entries.set(path, {
      path,
      kind: spec ? "spec" : "code",
      listed: true,
      main: index === 0,
      ...(spec ? { problem: "The studio edits templates in the templates folder only." } : {}),
    });
  }
  return {
    folder: TEMPLATES_FOLDER,
    supported: renderer !== undefined,
    builtIn: [...(renderer?.templateSpecs?.builtIn ?? [])],
    starters: structuredClone([...(renderer?.templateSpecs?.starters ?? [])]),
    templates: [...entries.values()],
    sizes: sizes(),
    brand: brandOf(studio),
  };
}

export async function readTemplate(studio: Studio, rawName: string): Promise<TemplateFile> {
  const name = checkName(studio, rawName);
  const path = templatePath(name);
  return { name, path, ...(await readSpec(studio, path)) };
}

/** The text a spec is saved as, so the editor can show the change it makes exactly. */
export function specText(spec: TemplateSpec): string {
  return `${JSON.stringify(spec, null, 2)}\n`;
}

/**
 * Words to preview with: the newest release's first image's, with its picture behind the
 * words, so a template is judged on real content; else plain placeholders.
 */
async function sampleWords(
  studio: Studio,
): Promise<{ fields: Record<string, string>; backdrop?: { dir: string; path: string } }> {
  const fields: Record<string, string> = {
    ...PLACEHOLDER_WORDS,
    app: studio.config.app.name ?? "Your app",
  };
  try {
    const newest = (await listBundles(studio))[0];
    if (newest === undefined) return { fields };
    const { dir, bundle } = await locateBundle(studio, newest.version);
    for (const image of bundle.outputs.images) {
      if (image.kind !== "template" || !image.path.toLowerCase().endsWith(".png")) continue;
      const sidecar = await bundleFile(dir, `${image.path.slice(0, -".png".length)}.json`);
      if (!sidecar.exists) continue;
      const parsed = Sidecar.safeParse(JSON.parse(await readFile(sidecar.path, "utf8")));
      if (!parsed.success) continue;
      for (const [key, value] of Object.entries(parsed.data.fields)) {
        if (FIELD_NAME.test(key) && value.length <= 2000) fields[key] = value;
      }
      const backdrop = parsed.data.backdrop;
      return {
        fields,
        ...(backdrop !== undefined && isBackdropPath(backdrop)
          ? { backdrop: { dir, path: backdrop } }
          : {}),
      };
    }
  } catch {
    // A release that cannot be read is no reason to refuse a preview: placeholders it is.
  }
  return { fields };
}

/** Draws an unsaved template at one size, with sample words. Saves nothing. */
export async function previewTemplate(
  studio: Studio,
  request: TemplatePreviewRequest,
): Promise<ImagePreview> {
  const renderer = specRenderer(studio);
  if (renderer === undefined) {
    throw new HttpError(409, "The image renderer here cannot draw these templates.");
  }
  const sample = await sampleWords(studio);
  if (holdsSecret(JSON.stringify([request.spec, sample.fields]))) {
    throw new HttpError(409, "These words hold text shaped like a secret, so they are not drawn.");
  }
  const plain: RenderJob = {
    template: templatePath(request.spec.id),
    fields: sample.fields,
    width: request.width,
    height: request.height,
    spec: request.spec,
  };
  const withBrand = renderer.settings.safeParse({ brand: studio.config.brand });
  const settings = withBrand.success ? withBrand.data : renderer.settings.parse({});
  // The files the drawing reads are part of the key as they are now (size and change time): a
  // replaced logo, font, background picture or release picture draws anew.
  const pictures = Object.values(request.spec.layouts).flatMap((layout) =>
    layout.background.type === "image" ? [layout.background.path] : [],
  );
  const key = JSON.stringify([
    "template",
    studio.cwd,
    renderer.id,
    settings,
    plain,
    sample.backdrop,
    await brandFileStamps(studio, [
      ...new Set(pictures),
      ...(sample.backdrop === undefined ? [] : [join(sample.backdrop.dir, sample.backdrop.path)]),
    ]),
  ]);
  const known = recall(key);
  if (known !== undefined) return known;
  const job =
    sample.backdrop === undefined
      ? plain
      : await withBackdrop(plain, sample.backdrop.path, {
          dir: sample.backdrop.dir,
          sidecar: "the template preview",
        });
  let rendered: Awaited<ReturnType<RendererPlugin["render"]>>;
  try {
    rendered = await drawing(() => renderer.render(studio.ctx(), job, settings));
  } catch (error) {
    // The renderer's message names the setting at fault (a missing picture, say).
    throw new HttpError(400, `This template cannot be drawn: ${(error as Error).message}`);
  }
  const bytes = rendered.files[0]?.bytes;
  if (bytes === undefined) throw new HttpError(409, "The renderer returned no image.");
  const preview: ImagePreview = {
    src: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
    width: job.width,
    height: job.height,
    regions: (rendered.regions ?? []).filter(
      (region) =>
        FIELD_NAME.test(region.field) &&
        [region.x, region.y, region.width, region.height].every(Number.isFinite),
    ),
  };
  remember(key, preview);
  return preview;
}

/**
 * Writes `templates/<name>.template.json` atomically. Every folder on the way is checked before
 * any is made, so none is made or written through a link.
 */
async function writeTemplateFile(studio: Studio, rel: string, text: string): Promise<void> {
  const root = await realpath(studio.cwd);
  let target: string;
  try {
    target = safeJoin(root, rel);
  } catch {
    throw new HttpError(400, "That is not a path inside the repository.");
  }
  let at = root;
  const segments = relative(root, target).split(/[\\/]/);
  for (const [index, segment] of segments.entries()) {
    at = join(at, segment);
    try {
      const stats = await lstat(at);
      const last = index === segments.length - 1;
      if (stats.isSymbolicLink() || (last ? !stats.isFile() : !stats.isDirectory())) {
        throw new HttpError(
          400,
          "The templates folder or this template is a link or not a file, so the studio does not write it.",
        );
      }
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (isMissing(error)) break;
      throw error;
    }
  }
  await mkdir(join(root, TEMPLATES_FOLDER), { recursive: true });
  const temp = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await writeFile(temp, text, { flag: "wx" });
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

/** Saves a template the person reviewed, and lists it in the config when they asked. */
export async function saveTemplate(
  studio: Studio,
  rawName: string,
  request: SaveTemplateRequest,
): Promise<SavedTemplate> {
  if (specRenderer(studio) === undefined) {
    throw new HttpError(409, "The image renderer here cannot draw these templates.");
  }
  const name = checkName(studio, rawName);
  const path = templatePath(name);
  // The id names the image files, so it follows the file's name.
  const text = specText({ ...request.spec, id: name });
  if (holdsSecret(text)) {
    throw new HttpError(400, "This template holds text shaped like a secret, so it is not saved.");
  }
  const file = await templateFile(studio, path);
  const current = file.exists ? await readFile(file.path, "utf8") : null;
  if (current !== request.base) {
    throw new HttpError(
      409,
      current === null
        ? "This template's file was removed since you opened it. Review the change again."
        : "This template's file changed since you opened it. Review the change again.",
    );
  }
  if (current !== text) await writeTemplateFile(studio, path, text);
  const saved: SavedTemplate = { path, created: current === null };
  if (request.addToConfig === true || request.main === true) {
    const listed = studio.config.outputs.social.image_templates;
    const others = listed.filter((entry) => entry !== path);
    const next =
      request.main === true
        ? [path, ...others]
        : listed.includes(path)
          ? listed
          : [...listed, path];
    if (next.join("\n") !== listed.join("\n")) {
      await patchConfig(studio, { outputs: { social: { image_templates: next } } });
      const { file: config } = await configFile(studio);
      saved.config = relative(studio.cwd, config).split(/[\\/]/).join("/");
    }
  }
  return saved;
}
