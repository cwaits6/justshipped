// SPDX-License-Identifier: Apache-2.0
// Recorded demos: a person's flow (goto, click, fill, wait, scroll) run on the preview with
// the demo account while the browser records a video. Every request any page of the browser
// context makes to another origin (popups included) is refused, a redirect is never followed
// off the origin, and the run stops at a step limit and a time limit.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DemoStep, DemoSteps, MAX_DEMO_MS } from "@justshipped/sdk";
import type { BrowserLike, ContextLike, PageLike, RouteLike } from "./load";
import { isRefusal, type Login, logIn, originOf } from "./login";
import { checkNotProduction, routeUrl } from "./safety";

export interface RecordInput {
  /** The preview, already checked. Every `goto` is a path on it. */
  base: URL;
  steps: readonly DemoStep[];
  /** The video's size: the clip's. The page is laid out at half of it, drawn at twice. */
  size: { width: number; height: number };
  maxMs: number;
  login?: Login | undefined;
  site: string | undefined;
  allowProduction: boolean;
  /** Makes the folder the video is written to. Tests pass their own. */
  tempDir?: () => Promise<string>;
}

export interface Recorded {
  webm: Uint8Array;
  durationMs: number;
  focus?: { x: number; y: number } | undefined;
}

/** One step may take this long; the library waits without limit by default. */
const STEP_TIMEOUT_MS = 10_000;
/** A scroll is given this long to settle before the next step. */
const SCROLL_SETTLE_MS = 300;
const MAX_REDIRECTS = 5;
/**
 * What a wait or a scroll cut at the time limit leaves of it, for the step's own end (the load
 * and origin checks), so a cut wait finishes the flow instead of failing it.
 */
const END_MARGIN_MS = 500;
/** The most bytes a recording may be read back as. */
const MAX_WEBM_BYTES = 50 * 1024 * 1024;
const LEFT = "Refusing to record the demo: a page left the preview's origin, so it was stopped.";

/**
 * Runs the steps on the preview and returns the video. The demo account logs in first in a
 * context of its own that is not recorded; its cookies are handed to the recording. The caller
 * redacts what this throws.
 */
export async function record(browser: BrowserLike, input: RecordInput): Promise<Recorded> {
  const parsed = DemoSteps.safeParse(input.steps);
  if (!parsed.success) throw new Error("The flow's steps are not valid, so it was not recorded.");
  const steps = parsed.data;
  const maxMs = Math.min(Math.max(1000, Math.floor(input.maxMs)), MAX_DEMO_MS);
  const origin = input.base.origin;
  const viewport = {
    width: Math.max(1, Math.round(input.size.width / 2)),
    height: Math.max(1, Math.round(input.size.height / 2)),
  };
  // Every goto is turned into an address before anything starts: a bad one fails the flow.
  const addresses = steps.map((step) =>
    "goto" in step ? routeUrl(input.base, step.goto) : undefined,
  );
  const guard = (address: string) => checkNotProduction(address, input.site, input.allowProduction);

  let storageState: unknown;
  if (input.login !== undefined) {
    const context = await newContext(browser, { viewport });
    try {
      const page = await context.newPage();
      const held = await holdToOrigin(context, page, origin);
      await logIn(
        page,
        input.login,
        () => guard(page.url()),
        () => settle(page, held, STEP_TIMEOUT_MS),
      );
      await settle(page, held, STEP_TIMEOUT_MS);
      held.refuseIfLeft(page.url());
      storageState = await context.storageState?.();
    } finally {
      await context.close?.().catch(() => {});
    }
  }

  const dir = await (input.tempDir ?? (() => mkdtemp(join(tmpdir(), "justshipped-demo-"))))();
  try {
    const context = await newContext(browser, {
      viewport,
      recordVideo: { dir, size: { ...input.size } },
      ...(storageState === undefined ? {} : { storageState }),
    });
    let page: PageLike | undefined;
    let focus: Recorded["focus"];
    let started = 0;
    let stopped = 0;
    try {
      page = await context.newPage();
      started = Date.now();
      const held = await holdToOrigin(context, page, origin);
      const deadline = started + maxMs;
      const left = () => deadline - Date.now();
      const open = page;
      const run = async () => {
        if (!("goto" in (steps[0] ?? {}))) {
          await open.goto(routeUrl(input.base, "/"), {
            waitUntil: "load",
            timeout: STEP_TIMEOUT_MS,
          });
          await settle(open, held, STEP_TIMEOUT_MS);
          held.refuseIfLeft(open.url());
          guard(open.url());
        }
        for (const [index, step] of steps.entries()) {
          const timeout = Math.max(1, Math.min(STEP_TIMEOUT_MS, left()));
          const touched = await runStep(open, step, addresses[index], timeout, left).catch(
            (error: unknown) => {
              // A page refused for leaving the origin says so, not what the library said.
              held.refuseIfLeft(undefined);
              throw error;
            },
          );
          if (touched !== undefined) focus = touched;
          await settle(open, held, timeout);
          held.refuseIfLeft(open.url());
          guard(open.url());
        }
      };
      await withDeadline(run(), maxMs, () => context.close?.().catch(() => {}));
    } catch (error) {
      if (isRefusal(error)) throw error;
      throw new Error(`Recording the demo failed: ${firstLine(error)}`);
    } finally {
      stopped = Date.now();
      // Closing the context finishes the video file.
      await context.close?.().catch(() => {});
    }
    const video = page?.video?.();
    if (video === undefined || video === null) throw new Error("The browser recorded no video.");
    const file = await video.path();
    const webm = new Uint8Array(await readFile(file));
    if (webm.byteLength === 0) throw new Error("The browser recorded an empty video.");
    if (webm.byteLength > MAX_WEBM_BYTES) throw new Error("The recording is over 50 MiB.");
    return {
      webm,
      durationMs: Math.min(maxMs, Math.max(500, Math.round(stopped - started))),
      ...(focus === undefined ? {} : { focus }),
    };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function newContext(
  browser: BrowserLike,
  options: Parameters<BrowserLike["newContext"]>[0],
): Promise<ContextLike> {
  const context = await browser.newContext({
    deviceScaleFactor: 2,
    // A request a service worker answers is not shown to the handler that holds the origin.
    serviceWorkers: "block",
    ...options,
  });
  context.setDefaultTimeout(STEP_TIMEOUT_MS);
  return context;
}

/** Runs one step; answers the focus when it touched an element. */
async function runStep(
  page: PageLike,
  step: DemoStep,
  address: string | undefined,
  timeout: number,
  left: () => number,
): Promise<{ x: number; y: number } | undefined> {
  if ("goto" in step) {
    if (address === undefined) throw new Error("no address");
    await page.goto(address, { waitUntil: "load", timeout });
    return undefined;
  }
  if ("wait" in step) {
    await pause(page, Math.max(0, Math.min(step.wait, left() - END_MARGIN_MS)));
    return undefined;
  }
  if ("scroll" in step) {
    if (page.mouse === undefined) throw new Error("the browser cannot scroll");
    await page.mouse.wheel(0, step.scroll);
    await pause(page, Math.min(SCROLL_SETTLE_MS, Math.max(0, left() - END_MARGIN_MS)));
    return undefined;
  }
  if (page.locator === undefined) throw new Error("the browser cannot find elements");
  const selector = "click" in step ? step.click : step.fill.selector;
  const element = page.locator(selector).first();
  // Scrolled into view as the click would, and measured before it is touched: a click may
  // open another page.
  await element.scrollIntoViewIfNeeded?.({ timeout });
  const box = await element.boundingBox({ timeout });
  if ("click" in step) await element.click({ timeout });
  else await element.fill(step.fill.value, { timeout });
  return box === null ? undefined : focusOf(page, box);
}

/** The centre of `box` as 0 to 1 of the viewport. */
export function focusOf(
  page: Pick<PageLike, "viewportSize">,
  box: { x: number; y: number; width: number; height: number },
): { x: number; y: number } | undefined {
  const size = page.viewportSize?.();
  if (size === undefined || size === null || size.width <= 0 || size.height <= 0) return undefined;
  const clamp = (n: number) => Math.min(1, Math.max(0, n));
  const x = clamp((box.x + box.width / 2) / size.width);
  const y = clamp((box.y + box.height / 2) / size.height);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

async function pause(page: PageLike, ms: number): Promise<void> {
  if (ms <= 0) return;
  if (page.waitForTimeout !== undefined) await page.waitForTimeout(ms);
  else await new Promise((done) => setTimeout(done, ms));
}

interface Held {
  /** A same-origin redirect of the last top-level navigation, to open as a navigation. */
  takeNext(): string | undefined;
  refuseIfLeft(address: string | undefined): void;
}

/**
 * Holds every request of every page in the context to the preview's origin, a popup's from its
 * first: one to another origin is refused before it is sent (and a page's own navigation there
 * stops the run), a same-origin request is fetched without following a redirect, a
 * subresource's or a popup's redirect is refused, and a top-level navigation's redirect on the
 * origin of `page` is left for `settle` to open as a navigation of its own. WebSockets to
 * another origin are closed.
 */
async function holdToOrigin(context: ContextLike, page: PageLike, origin: string): Promise<Held> {
  if (context.route === undefined)
    throw new Error("the browser cannot hold its pages to the preview");
  let leftFor: string | undefined;
  let next: string | undefined;
  await context.route("**/*", async (route: RouteLike) => {
    const request = route.request();
    // A popup's first navigation has no frame yet, and the library throws when asked for it.
    let frame: ReturnType<typeof request.frame> | undefined;
    try {
      frame = request.frame();
    } catch {
      frame = undefined;
    }
    const topLevel =
      request.isNavigationRequest() && (frame === undefined || frame.parentFrame() === null);
    const own = frame !== undefined && (frame.page?.() ?? page) === page;
    try {
      const url = request.url();
      if (originOf(url) !== origin) {
        if (topLevel) leftFor = url;
        return await route.abort();
      }
      const response = await route.fetch({ maxRedirects: 0 });
      const status = response.status();
      const location = status >= 300 && status < 400 ? response.headers().location : undefined;
      if (location === undefined) return await route.fulfill({ response });
      const target = new URL(location, url).href;
      if (!topLevel || !own) return await route.abort();
      if (originOf(target) !== origin) {
        leftFor = target;
        return await route.abort();
      }
      // An empty page, not an abort: the browser's error page would interrupt the next navigation.
      next = target;
      await route.fulfill({ status: 200, contentType: "text/html", body: "" });
    } catch {
      await route.abort().catch(() => {});
    }
  });
  await context.routeWebSocket?.(/.*/, (ws) => {
    if (originOf(ws.url().replace(/^ws/, "http")) === origin) return ws.connectToServer();
    return ws.close().catch(() => {});
  });
  return {
    takeNext() {
      const value = next;
      next = undefined;
      return value;
    },
    refuseIfLeft(address) {
      if (leftFor !== undefined) throw new Error(LEFT);
      if (address !== undefined && address !== "about:blank" && originOf(address) !== origin) {
        throw new Error(LEFT);
      }
    },
  };
}

/** Waits for the page to load and opens any same-origin redirect it was given, five at most. */
async function settle(page: PageLike, held: Held, timeout: number): Promise<void> {
  for (let hop = 0; ; hop++) {
    await page.waitForLoadState("load", { timeout }).catch(() => {});
    held.refuseIfLeft(undefined);
    const next = held.takeNext();
    if (next === undefined) return;
    if (hop === MAX_REDIRECTS) throw new Error("too many redirects");
    await page.goto(next, { waitUntil: "load", timeout });
  }
}

/** `work`, or a failure when it runs past `ms`; `stop` is called then to end what it waits on. */
async function withDeadline(work: Promise<void>, ms: number, stop: () => unknown): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      stop();
      reject(new Error(`the flow ran past ${Math.round(ms / 1000)} seconds`));
    }, ms);
  });
  try {
    await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
    // The flow's own failure after the deadline is not reported twice.
    work.catch(() => {});
  }
}

function firstLine(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split("\n")[0] ?? "";
}
