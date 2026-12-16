// SPDX-License-Identifier: Apache-2.0

import { lstat, readFile } from "node:fs/promises";
import type {
  Change,
  Config,
  Ctx,
  Item,
  ReleaseBundle,
  RendererPlugin,
  RenderJob,
} from "@justshipped/sdk";
import { linkOnBundlePath, safeJoin } from "../bundle";
import { sanitizeScreenshotPath, screenshotLine } from "../collect/screenshot";
import { ConfigError } from "../config";
import { screenshotAltText } from "../outputs/alt-text";
import { isPng, pngDataUrl } from "./backdrops";
import { rendererSettings, type VisualsRenderer } from "./visuals";

/** A run takes at most this many screenshots: each one starts a browser. */
export const MAX_SCREENSHOTS = 5;
const MIN_MODEL_IMPORTANCE = 3;
export const FORGE_CHANGE = /^(?:pr:github|pr:gitea|mr:gitlab):/;
const FRAME_TEMPLATE = "screenshot-frame";
const FRAME_SIZE = { width: 1280, height: 800 };
/** The name of the error a screenshot renderer throws when no capture can work in this run. */
export const UNAVAILABLE = "ScreenshotsUnavailable";

type ImageEntry = ReleaseBundle["outputs"]["images"][number];

/** `images/screenshot-<n>.png`, where captures go, and nothing else. */
const SCREENSHOT_PATH = /^images\/screenshot-[1-9][0-9]?\.png$/;
/** The largest capture a card draws. */
export const MAX_SCREENSHOT_BYTES = 25 * 1024 * 1024;

/** Whether `rel` names a capture a card may show: `images/screenshot-<n>.png`. */
export function isScreenshotPath(rel: string): boolean {
  return SCREENSHOT_PATH.test(rel);
}

/**
 * A capture as the data URL a render job carries, or `undefined` when it cannot be drawn: the
 * path must be `images/screenshot-<n>.png`, taken from the captures this run made (`pending`)
 * or from the bundle folder `dir`, with no part of the path a link, a file of at most
 * `MAX_SCREENSHOT_BYTES` that is a PNG.
 */
export async function loadScreenshot(
  dir: string,
  rel: string,
  pending: Readonly<Record<string, Uint8Array>> = {},
): Promise<string | undefined> {
  if (!isScreenshotPath(rel)) return undefined;
  const made = pending[rel];
  if (made !== undefined) {
    // The same limit as a capture read from the bundle, so drawing again from the bundle
    // later shows what this run showed.
    return made.byteLength <= MAX_SCREENSHOT_BYTES && isPng(made) ? pngDataUrl(made) : undefined;
  }
  try {
    const path = safeJoin(dir, rel);
    if (await linkOnBundlePath(dir, rel)) return undefined;
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > MAX_SCREENSHOT_BYTES) return undefined;
    const bytes = new Uint8Array(await readFile(path));
    return isPng(bytes) ? pngDataUrl(bytes) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Decides each item's `screenshot`. A `screenshot: /path` line in the body of one of the
 * item's shown pull or merge requests wins. A route the model set is kept only for an item of
 * importance 3 or higher, and only when it is a plain path; anything else is removed.
 */
export function assignScreenshots(items: readonly Item[], changes: readonly Change[]): Item[] {
  const byId = new Map(changes.map((change) => [change.id, change]));
  return items.map((item) => {
    const { screenshot, ...rest } = item;
    for (const id of item.changeIds) {
      const change = byId.get(id);
      if (change === undefined || !FORGE_CHANGE.test(change.id)) continue;
      const { classification: c } = change;
      if (c.excluded || c.security || c.embargoed) continue;
      const route = screenshotLine(change.body);
      if (route !== undefined) return { ...rest, screenshot: { route } };
    }
    const route =
      screenshot !== undefined && item.importance >= MIN_MODEL_IMPORTANCE
        ? sanitizeScreenshotPath(screenshot.route)
        : undefined;
    if (route === undefined) return rest;
    const note = screenshot?.note;
    return { ...rest, screenshot: { route, ...(note === undefined ? {} : { note }) } };
  });
}

export interface CaptureScreenshotsInput {
  config: Config;
  /** Named in a config error. */
  configFile: string;
  /** The app's name, for the alt text. */
  app: string;
  /** The items a screenshot may be taken for: shown ones only. */
  items: readonly Item[];
  /** The screenshot renderers the CLI bundles, matched to `outputs.screenshots.plugin` by id. */
  renderers: readonly RendererPlugin[];
  /** Draws the frame when the entry sets `frame: true`. */
  frameRenderer: VisualsRenderer | undefined;
  ctx: Ctx;
  dryRun: boolean;
  warn: (message: string) => void;
}

export interface CapturedScreenshots {
  files: Record<string, Uint8Array<ArrayBuffer>>;
  /**
   * Each capture's sidecar (`images/screenshot-<n>.json`) as text: the item it shows, the page
   * captured and its alt text. Text, so a person's edit of the alt text is kept like any other.
   */
  sidecars: Record<string, string>;
  images: ImageEntry[];
  /**
   * Set when this stage already warned that no capture can work in this run (the renderer is
   * missing or unavailable), so a recorded demo does not warn about it a second time.
   */
  unavailable: boolean;
}

/**
 * Takes a screenshot for each item that has a route, as `images/screenshot-<n>.png`. Nothing
 * here can fail the run: a renderer that is missing, cannot start or cannot open a route is a
 * warning and the bundle is written without that image. Only the config entry's own settings
 * being invalid is an error. The route reaches the renderer as a job field and never a path:
 * the file name is a number.
 */
export async function captureScreenshots(
  input: CaptureScreenshotsInput,
): Promise<CapturedScreenshots> {
  const { config, warn } = input;
  const result: CapturedScreenshots = { files: {}, sidecars: {}, images: [], unavailable: false };
  const entry = config.outputs.screenshots;
  if (entry === undefined) return result;
  const { plugin: name, id: _id, ...rest } = entry;
  const plugin = input.renderers.find((candidate) => candidate.id === name);
  if (plugin === undefined) {
    warn(
      `outputs.screenshots names the renderer ${JSON.stringify(name)}, which is not available, so no screenshots were taken.`,
    );
    result.unavailable = true;
    return result;
  }
  const parsed = plugin.settings.safeParse(rest);
  if (!parsed.success) {
    throw new ConfigError(
      input.configFile,
      parsed.error.issues.map(
        (issue) => `outputs.screenshots.${issue.path.join(".") || "(settings)"}: ${issue.message}`,
      ),
    );
  }
  const settings: unknown = parsed.data;
  const frame = (settings as { frame?: unknown } | null)?.frame === true;

  const wanted = input.items.filter((item) => item.screenshot !== undefined);
  if (wanted.length > MAX_SCREENSHOTS) {
    warn(
      `${wanted.length} items have a screenshot route; only the first ${MAX_SCREENSHOTS} were taken.`,
    );
  }
  for (const [index, item] of wanted.slice(0, MAX_SCREENSHOTS).entries()) {
    const path = `images/screenshot-${index + 1}.png`;
    const sidecarPath = `images/screenshot-${index + 1}.json`;
    const listed: ImageEntry = { path, kind: "screenshot", itemId: item.id, sidecar: sidecarPath };
    const route = item.screenshot?.route ?? "";
    const sidecar = `${JSON.stringify(
      {
        kind: "screenshot",
        itemId: item.id,
        route,
        alt: config.outputs.images.alt_text
          ? screenshotAltText({ app: input.app, title: item.title, route })
          : "",
      },
      null,
      2,
    )}\n`;
    if (input.dryRun) {
      // Nothing is launched: the name stands in for the file a real run writes.
      result.files[path] = new Uint8Array();
      result.sidecars[sidecarPath] = sidecar;
      result.images.push(listed);
      continue;
    }
    const job: RenderJob = {
      template: "screenshot",
      fields: {
        route: item.screenshot?.route ?? "",
        ...(config.app.site === undefined ? {} : { site: config.app.site }),
      },
      ...FRAME_SIZE,
    };
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      const rendered = await plugin.render(input.ctx, job, settings as never);
      const first = rendered.files[0]?.bytes;
      if (first === undefined) throw new Error("the renderer returned no image");
      bytes = new Uint8Array(first);
    } catch (error) {
      if (error instanceof Error && error.name === UNAVAILABLE) {
        warn(error.message);
        result.unavailable = true;
        break;
      }
      warn(`The screenshot ${path} was not taken: ${messageOf(error)}`);
      continue;
    }
    if (frame) bytes = await framed(input, path, bytes, item.title);
    result.files[path] = bytes;
    result.sidecars[sidecarPath] = sidecar;
    result.images.push(listed);
  }
  return result;
}

/** The capture inside the frame template, or the capture itself when the frame cannot be drawn. */
async function framed(
  input: CaptureScreenshotsInput,
  path: string,
  bytes: Uint8Array<ArrayBuffer>,
  caption: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const renderer = input.frameRenderer;
  if (renderer === undefined) {
    input.warn(`No renderer is available to frame ${path}; the plain screenshot was kept.`);
    return bytes;
  }
  try {
    const job: RenderJob = {
      template: FRAME_TEMPLATE,
      fields: {
        image: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
        caption,
      },
      ...FRAME_SIZE,
    };
    const rendered = await renderer.plugin.render(
      input.ctx,
      job,
      rendererSettings(renderer.plugin, input.config) as never,
    );
    const first = rendered.files[0]?.bytes;
    if (first === undefined) throw new Error("the renderer returned no image");
    return new Uint8Array(first);
  } catch (error) {
    input.warn(
      `The frame of ${path} was not drawn, so the plain screenshot was kept: ${messageOf(error)}`,
    );
    return bytes;
  }
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
