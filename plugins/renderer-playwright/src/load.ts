// SPDX-License-Identifier: Apache-2.0
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** A request the page is about to make, held until it is answered. */
export interface RouteLike {
  request(): {
    url(): string;
    isNavigationRequest(): boolean;
    frame(): { parentFrame(): unknown };
  };
  fetch(options?: { maxRedirects?: number }): Promise<FetchedLike>;
  fulfill(
    options: { response: FetchedLike } | { status: number; contentType: string; body: string },
  ): Promise<void>;
  abort(): Promise<void>;
  continue(): Promise<void>;
}

export interface FetchedLike {
  status(): number;
  headers(): Record<string, string>;
}

/** The parts of a browser page this plugin uses. The library's own types are not imported. */
export interface PageLike {
  route(url: string, handler: (route: RouteLike) => Promise<void>): Promise<void>;
  goto(url: string, options?: { waitUntil?: "load" | "networkidle" }): Promise<unknown>;
  fill(selector: string, value: string): Promise<void>;
  press(selector: string, key: string): Promise<void>;
  waitForLoadState(state?: "load" | "networkidle"): Promise<void>;
  url(): string;
  screenshot(options?: { type?: "png" }): Promise<Uint8Array>;
}

export interface ContextLike {
  setDefaultTimeout(timeout: number): void;
  newPage(): Promise<PageLike>;
}

export interface BrowserLike {
  newContext(options?: {
    viewport?: { width: number; height: number };
    deviceScaleFactor?: number;
    serviceWorkers?: "allow" | "block";
  }): Promise<ContextLike>;
  close(): Promise<void>;
}

/** Screenshots cannot be taken on this machine or with this config at all, whatever the route. */
export class ScreenshotsUnavailableError extends Error {
  override name = "ScreenshotsUnavailable";
}

const PACKAGE = "playwright-core";

export type ImportModule = (specifier: string) => Promise<unknown>;

interface BrowserType {
  launch(): Promise<BrowserLike>;
}

function chromiumOf(loaded: unknown): BrowserType | undefined {
  const module = loaded as { chromium?: BrowserType; default?: { chromium?: BrowserType } } | null;
  const chromium = module?.chromium ?? module?.default?.chromium;
  return typeof chromium?.launch === "function" ? chromium : undefined;
}

/**
 * Starts Chromium through the optional browser library. The specifier is a variable, so a
 * bundler leaves the import for run time and the CLI builds without the package. It is looked
 * up from this program first and then from the project's own `node_modules`.
 */
export async function launchBrowser(
  cwd: string,
  importModule: ImportModule = (specifier) => import(specifier),
): Promise<BrowserLike> {
  const name = PACKAGE;
  let chromium: BrowserType | undefined;
  try {
    chromium = chromiumOf(await importModule(name));
  } catch {
    try {
      const file = createRequire(join(cwd, "package.json")).resolve(name);
      chromium = chromiumOf(await importModule(pathToFileURL(file).href));
    } catch {
      chromium = undefined;
    }
  }
  if (chromium === undefined) {
    throw new ScreenshotsUnavailableError(
      `Screenshots need the optional package ${PACKAGE}, which is not installed. Install it in this project (npm install ${PACKAGE}) and a browser (npx ${PACKAGE} install chromium).`,
    );
  }
  try {
    return await chromium.launch();
  } catch {
    // The library's message holds local paths and a banner; the cause is nearly always this.
    throw new ScreenshotsUnavailableError(
      `The browser for screenshots could not be started. Install it with: npx ${PACKAGE} install chromium`,
    );
  }
}
