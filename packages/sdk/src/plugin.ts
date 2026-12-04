// SPDX-License-Identifier: Apache-2.0
import type { z } from "zod";
import type { CollectedChange } from "./schemas/release.js";

/** Plugin interfaces. Plugins must use web-standard APIs only: no Bun-specific APIs. */

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface Ctx {
  logger: Logger;
  /** The fetch to use for every request, so tests can inject a recording one. It retries a 429 (any method) or a 503 (GET, HEAD, PUT, DELETE, OPTIONS only) up to three times, honoring `Retry-After` (waits over a minute are not made: the response comes back), and a network error for GET, HEAD, PUT, DELETE and OPTIONS. A streamed body is never sent twice. */
  fetch: typeof fetch;
  /** Reads an env var by name. Values must never be logged or written to a bundle. */
  env(name: string): string | undefined;
  cwd: string;
  signal: AbortSignal;
}

export interface Range {
  from: string | null;
  to: string;
}

export interface Usage {
  input: number;
  output: number;
}

export type PluginKind = "source" | "model" | "renderer" | "target" | "image";

export interface PluginBase<S extends z.ZodType> {
  id: string;
  kind: PluginKind;
  version: string;
  /** The studio draws a settings form from this schema's JSON Schema. */
  settings: S;
}

export interface SourcePlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "source";
  collect(ctx: Ctx, range: Range, settings: z.infer<S>): Promise<CollectedChange[]>;
}

export interface ModelRequest<T> {
  model: string;
  system: string;
  prompt: string;
  schema?: z.ZodType<T>;
}

export interface ModelPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "model";
  complete<T>(
    ctx: Ctx,
    req: ModelRequest<T>,
    settings: z.infer<S>,
  ): Promise<{ text?: string; object?: T; usage: Usage }>;
}

export interface RenderJob {
  template: string;
  fields: Record<string, string>;
  width: number;
  height: number;
  /**
   * A picture drawn full-bleed behind the template's content, as a `data:image/png;base64,`
   * URL. The core reads it from the bundle's `images/backdrops/` folder and nowhere else; it is
   * never part of the sidecar's fields. A template that does not draw one ignores it.
   */
  backdrop?: string | undefined;
}

/**
 * Where one field's text was drawn, in pixels of the image. A template marks the element that
 * shows a field, so a preview can point at it; a renderer that cannot tell leaves them out.
 */
export interface RenderRegion {
  field: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RendererPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "renderer";
  render(
    ctx: Ctx,
    job: RenderJob,
    settings: z.infer<S>,
  ): Promise<{ files: { path: string; bytes: Uint8Array }[]; regions?: RenderRegion[] }>;
}

export interface BundleHandle {
  dir: string;
}

export interface TargetCapabilities {
  /** Can create an unpublished draft a person reviews in the destination tool. */
  drafts: boolean;
  /** Can place a post in a "needs approval" state. */
  approval: boolean;
  media: "upload" | "url" | "none";
  channels: string[];
}

export interface TargetPlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "target";
  capabilities: TargetCapabilities;
  plan(
    ctx: Ctx,
    bundle: BundleHandle,
    settings: z.infer<S>,
  ): Promise<{ summary: string; actions: string[] }>;
  publish(
    ctx: Ctx,
    bundle: BundleHandle,
    settings: z.infer<S>,
  ): Promise<{ links: { label: string; url: string }[]; ids: Record<string, string> }>;
}

/** What an image model is asked to paint: a picture with no words in it, at about this size. */
export interface ImageRequest {
  /** The whole prompt sent to the provider. Never holds collected text. */
  prompt: string;
  /** The size the picture is wanted at. A plugin asks its provider for the nearest size it supports. */
  width: number;
  height: number;
}

export interface ImageUsage {
  /** Pictures made by the call. */
  images: number;
  /** Tokens, for a provider that bills images by token. */
  input?: number | undefined;
  output?: number | undefined;
}

export interface ImageResult {
  /** The picture as PNG bytes, at the size the provider made it; the renderer crops and scales it. */
  png: Uint8Array;
  width: number;
  height: number;
  /** The model that made it, for the record. */
  model: string;
  usage: ImageUsage;
}

/**
 * Paints a picture from a prompt with an image model: the backdrop behind a template's words.
 * Optional: a run uses one only when `outputs.images.backdrop` names it. A provider error must
 * be rebuilt as plain text that names no key, header or request body.
 */
export interface ImagePlugin<S extends z.ZodType = z.ZodType> extends PluginBase<S> {
  kind: "image";
  generate(ctx: Ctx, req: ImageRequest, settings: z.infer<S>): Promise<ImageResult>;
}

export type Plugin = SourcePlugin | ModelPlugin | RendererPlugin | TargetPlugin | ImagePlugin;

/*
 * Identity helpers that infer the settings schema once and type every callback's
 * `settings` parameter from it, e.g. `settings: z.object({ repo: z.string() })` makes
 * `settings.repo` a string inside `collect`.
 */
export function defineSourcePlugin<S extends z.ZodType, const E extends object>(
  plugin: SourcePlugin<S> & E,
): SourcePlugin<S> & E {
  return plugin;
}
export function defineModelPlugin<S extends z.ZodType, const E extends object>(
  plugin: ModelPlugin<S> & E,
): ModelPlugin<S> & E {
  return plugin;
}
export function defineRendererPlugin<S extends z.ZodType, const E extends object>(
  plugin: RendererPlugin<S> & E,
): RendererPlugin<S> & E {
  return plugin;
}
export function defineTargetPlugin<S extends z.ZodType, const E extends object>(
  plugin: TargetPlugin<S> & E,
): TargetPlugin<S> & E {
  return plugin;
}
export function defineImagePlugin<S extends z.ZodType, const E extends object>(
  plugin: ImagePlugin<S> & E,
): ImagePlugin<S> & E {
  return plugin;
}
